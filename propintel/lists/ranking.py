"""Default ranking (spec §1, §8.10): calibrated edge descending, tiebreak EV.
Never by payout or price. One league per ranking; mixing raises."""
from __future__ import annotations

from typing import Iterable

from propintel.core.types import Evaluation, League, LeagueMixError, Status
from propintel.lists.cap import Dropped, apply_two_line_cap

DEFAULT_TOP_N = 50


def sort_key(ev: Evaluation) -> tuple:
    if ev.edge is None or ev.ev is None:
        raise ValueError(f"cannot rank {ev.quote.player} {ev.quote.stat}: no edge/EV")
    q = ev.quote
    # deterministic tail uses identity only (no price)
    return (-ev.edge, -ev.ev, q.player, q.stat, q.side, q.line, q.event_id, q.book)


def has_feed_stamps(ev: Evaluation) -> bool:
    return bool(ev.input_stamps) and ev.quote.stamp in ev.input_stamps


def _one_league(rows: list[Evaluation], league: League | None) -> League | None:
    leagues = {r.league for r in rows}
    if league is not None:
        leagues.add(league)
    if len(leagues) > 1:
        raise LeagueMixError(f"one ranking per league; got {sorted(l.value for l in leagues)}")
    return next(iter(leagues), None)


def rank(evaluations: Iterable[Evaluation], league: League | None = None) -> list[Evaluation]:
    rows = list(evaluations)
    _one_league(rows, league)
    return sorted(rows, key=sort_key)


def rank_by_league(evaluations: Iterable[Evaluation]) -> dict[League, list[Evaluation]]:
    out: dict[League, list[Evaluation]] = {}
    for e in evaluations:
        out.setdefault(e.league, []).append(e)
    return {lg: rank(rows, lg) for lg, rows in out.items()}


def build_top(evaluations: Iterable[Evaluation], league: League, n: int = DEFAULT_TOP_N
              ) -> tuple[list[Evaluation], list[Dropped]]:
    """QUALIFIED only, feed-stamped, ranked, 2-line cap, first n."""
    rows = list(evaluations)
    _one_league(rows, league)
    dropped: list[Dropped] = []
    eligible = []
    for e in rows:
        if e.status is not Status.QUALIFIED:
            dropped.append(Dropped(e, f"status {e.status.value}: not eligible for a Top list"))
        elif not has_feed_stamps(e):
            dropped.append(Dropped(e, "no feed timestamps: row cannot be linked to its inputs"))
        else:
            eligible.append(e)
    kept, capped = apply_two_line_cap(eligible, sort_key=sort_key)
    dropped += capped
    dropped += [Dropped(e, f"outside top {n}") for e in kept[n:]]
    return kept[:n], dropped
