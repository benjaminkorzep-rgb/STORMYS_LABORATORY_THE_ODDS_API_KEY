"""Live Top 50 (spec §1, §0.3), refreshed every 5 minutes.

Each cycle:
* every row has a 5-minute TTL; a line the odds feed did not re-confirm this
  cycle (absent, or handed back with an old timestamp) is PURGED, never shown stale;
* lines for games that have started are purged;
* a PULLED line (seen last cycle, missing now, game not started) is logged as
  information (PulledLine) and triggers a re-check of that player's other props;
* the list is QUALIFIED only, 2-line cap, sorted by calibrated edge;
* the purge count is logged every cycle.
Reading the list also enforces the TTL, so no row older than 5 minutes is ever
returned even if a cycle is missed.
"""
from __future__ import annotations

import logging
from dataclasses import dataclass
from datetime import datetime
from typing import Callable, Iterable

from propintel.core.clock import Clock
from propintel.core.types import Evaluation, FeedStamp, League, LeagueMixError, PropQuote
from propintel.core.types import normalize_name
from propintel.lists.cap import Dropped
from propintel.lists.ranking import DEFAULT_TOP_N, build_top

log = logging.getLogger("propintel.lists.live")

LIVE_TTL_S = 300.0


@dataclass(frozen=True)
class LiveRow:
    evaluation: Evaluation
    confirmed_at: datetime  # odds-feed fetched_at that re-confirmed the line
    published_at: datetime

    @property
    def feed_stamps(self) -> tuple[FeedStamp, ...]:
        return self.evaluation.input_stamps

    def age_s(self, now: datetime) -> float:
        return (now - self.confirmed_at).total_seconds()


@dataclass(frozen=True)
class Purge:
    quote: PropQuote
    reason: str


@dataclass(frozen=True)
class PulledLine:
    """A line the book took down before kickoff. Information, not a blank row."""

    quote: PropQuote
    last_seen_at: datetime
    detected_at: datetime
    note: str = "line pulled before game start: re-checking player's other props"


@dataclass(frozen=True)
class CycleReport:
    at: datetime
    league: League
    published: tuple[LiveRow, ...]
    purged: tuple[Purge, ...]
    pulled: tuple[PulledLine, ...]
    rechecked_players: tuple[str, ...]
    dropped_by_cap: tuple[Dropped, ...]
    evaluated: int

    @property
    def purge_count(self) -> int:
        return len(self.purged)


class LiveTop50:
    def __init__(self, league: League, clock: Clock, ttl_s: float = LIVE_TTL_S, n: int = DEFAULT_TOP_N) -> None:
        if not 0 < ttl_s <= LIVE_TTL_S:
            raise ValueError(f"live TTL must be in (0, {LIVE_TTL_S:.0f}] seconds")
        self.league, self.clock, self.ttl_s, self.n = league, clock, ttl_s, n
        self._rows: tuple[LiveRow, ...] = ()
        self._last_seen: dict[tuple, PropQuote] = {}

    def published(self) -> list[LiveRow]:
        now = self.clock.now()
        return [r for r in self._rows
                if r.age_s(now) <= self.ttl_s and now < r.evaluation.quote.commence_time]

    def run_cycle(self, quotes_seen_this_cycle: Iterable[PropQuote],
                  evaluate_fn: Callable[[PropQuote], Evaluation]) -> CycleReport:
        now = self.clock.now()
        seen: dict[tuple, PropQuote] = {}
        for q in quotes_seen_this_cycle:
            if q.league is not self.league:
                raise LeagueMixError(f"{q.league.value} quote fed to the {self.league.value} live list")
            cur = seen.get(q.key)
            if cur is None or q.stamp.fetched_at > cur.stamp.fetched_at:
                seen[q.key] = q

        purged: dict[tuple, Purge] = {}
        live: dict[tuple, PropQuote] = {}
        for k, q in seen.items():
            age = (now - q.stamp.fetched_at).total_seconds()
            if now >= q.commence_time:
                purged[k] = Purge(q, "game started: line purged")
            elif age > self.ttl_s or age < 0:
                purged[k] = Purge(q, f"stale: not re-confirmed this cycle (timestamp {age:.0f}s old)")
            else:
                live[k] = q

        pulled: list[PulledLine] = []
        for k, q in self._last_seen.items():
            if k not in seen and now < q.commence_time:
                pulled.append(PulledLine(q, q.stamp.fetched_at, now))
                log.info("pulled line (information): %s %s %s %s @ %s last seen %s", q.player, q.stat, q.side,
                         q.line, q.book, q.stamp.fetched_at.isoformat())

        for r in self._rows:
            q = r.evaluation.quote
            if q.key not in seen:
                reason = ("game started: line purged" if now >= q.commence_time
                          else "not re-confirmed by odds feed this cycle")
                purged.setdefault(q.key, Purge(q, reason))

        evals: dict[tuple, Evaluation] = {k: evaluate_fn(q) for k, q in live.items()}
        rechecked = sorted({p.quote.player for p in pulled})  # names compared normalised below
        for player in rechecked:
            for k, q in live.items():
                if normalize_name(q.player) == normalize_name(player):
                    evals[k] = evaluate_fn(q)  # re-check: a pull may mean news
        for e in evals.values():
            if e.league is not self.league:
                raise LeagueMixError("evaluate_fn returned an evaluation for another league")

        top, dropped = build_top(evals.values(), self.league, self.n)
        rows = tuple(LiveRow(e, e.quote.stamp.fetched_at, now) for e in top)
        new_keys = {r.evaluation.quote.key for r in rows}
        why = {d.evaluation.quote.key: d.reason for d in dropped}
        for r in self._rows:
            k = r.evaluation.quote.key
            if k not in new_keys and k not in purged:
                fg = evals[k].failed_gate if k in evals else None
                reason = f"failed {fg.gate} gate: {fg.reason}" if fg else why.get(k, "no longer qualifies")
                purged[k] = Purge(r.evaluation.quote, reason)

        self._rows = rows
        self._last_seen = dict(live)
        report = CycleReport(now, self.league, rows, tuple(purged.values()), tuple(pulled), tuple(rechecked),
                             tuple(d for d in dropped if "cap" in d.reason), len(evals))
        log.info("live %s cycle %s: published %d, purged %d, pulled %d, rechecked %s", self.league.value,
                 now.isoformat(), len(rows), report.purge_count, len(pulled), list(rechecked))
        for p in report.purged:
            log.debug("purged %s %s %s %s @ %s: %s", p.quote.player, p.quote.stat, p.quote.side, p.quote.line,
                      p.quote.book, p.reason)
        return report
