"""Immutable, hashed lock snapshots (spec §1, §11).

Daily lock: 14:00 local (America/New_York by default, user-settable), covering
games that start strictly after the lock. Sundays with NFL games add an NFL
"early lock" at 11:30 ET covering NFL games that start after 11:30 ET and
before the daily lock (with the ET default: the 1:00 pm games).

A snapshot holds only QUALIFIED rows evaluated in snapshot mode at that lock,
Top 50 per league, 2-line cap applied. It is serialised as canonical JSON
(sorted keys, no whitespace) and identified by its SHA-256.

SnapshotStore writes each lock exactly once (O_EXCL, then chmod read-only),
appends the hash to a separate append-only ledger, and verifies the hash on
every read. There is deliberately no API to change or remove a snapshot.
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Iterable
from zoneinfo import ZoneInfo

from propintel.core.clock import ET, at_local
from propintel.core.types import Evaluation, League, Status, require_aware
from propintel.lists.cap import assert_cap
from propintel.lists.ranking import DEFAULT_TOP_N, build_top

log = logging.getLogger("propintel.lists.snapshot")

DAILY_LOCK_HHMM = "14:00"
NFL_EARLY_LOCK_HHMM = "11:30"  # always Eastern: NFL early kickoffs are scheduled in ET
SNAPSHOT_MODE_TOLERANCE_S = 1.0


class SnapshotImmutableError(RuntimeError):
    """A snapshot for this lock already exists; it can never be rewritten."""


class SnapshotTamperedError(RuntimeError):
    """The stored snapshot no longer matches the hash recorded at write time."""


def canonical_json(obj) -> str:
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)


def _sha(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).isoformat()


# ---------------------------------------------------------------- locks
@dataclass(frozen=True)
class Lock:
    lock_id: str
    kind: str  # "daily" | "nfl_early"
    lock_time: datetime
    leagues: frozenset
    window_end: datetime | None = None  # games must start strictly before this (early lock)

    def __post_init__(self) -> None:
        require_aware(self.lock_time, "lock_time")

    def covers(self, league: League, commence: datetime) -> bool:
        if league not in self.leagues or commence <= self.lock_time:
            return False
        return self.window_end is None or commence < self.window_end

    def to_dict(self) -> dict:
        return {"lock_id": self.lock_id, "kind": self.kind, "lock_time": _iso(self.lock_time),
                "leagues": sorted(l.value for l in self.leagues),
                "window_end": _iso(self.window_end) if self.window_end else None}


def _as_date(day) -> date:
    if isinstance(day, str):
        return date.fromisoformat(day)
    if isinstance(day, datetime):
        return day.date()
    return day


def lock_plan(day, tz: ZoneInfo = ET, nfl_kickoffs: Iterable[datetime] | None = None) -> list[Lock]:
    """Locks for one calendar day (in `tz`), in time order.

    `nfl_kickoffs`: that day's NFL kickoff times; None means unknown, and a
    Sunday is then assumed to have NFL games (the early lock is harmless if empty).
    """
    d = _as_date(day)
    ds = d.isoformat()
    tzname = getattr(tz, "key", str(tz))
    daily_t = at_local(ds, DAILY_LOCK_HHMM, tz)
    daily = Lock(f"{ds}/daily/{DAILY_LOCK_HHMM}/{tzname}", "daily", daily_t,
                 frozenset({League.NFL, League.NBA}))
    locks = [daily]
    if d.weekday() == 6:
        has_nfl = True if nfl_kickoffs is None else any(k.astimezone(ET).date() == d for k in nfl_kickoffs)
        early_t = at_local(ds, NFL_EARLY_LOCK_HHMM, ET)
        if has_nfl and early_t < daily_t:
            locks.insert(0, Lock(f"{ds}/nfl_early/{NFL_EARLY_LOCK_HHMM}/America/New_York", "nfl_early", early_t,
                                 frozenset({League.NFL}), window_end=daily_t))
    return locks


# ---------------------------------------------------------------- build
@dataclass(frozen=True)
class Snapshot:
    lock_id: str
    canonical: str
    sha256: str

    @property
    def body(self) -> dict:
        return json.loads(self.canonical)

    def rows(self, league: League) -> list[dict]:
        return self.body["lists"].get(league.value, [])


def _snapshot_mode_problem(ev: Evaluation, lock: Lock) -> str | None:
    fresh = next((g for g in ev.gates if g.gate == "freshness"), None)
    if fresh is None or not fresh.passed or "gap_s" not in fresh.metrics:
        return "not evaluated in snapshot mode at this lock"
    fetched = ev.quote.stamp.fetched_at
    if fetched > lock.lock_time:
        return "quote fetched after lock time"
    gap = (lock.lock_time - fetched).total_seconds()
    if abs(gap - float(fresh.metrics["gap_s"])) > SNAPSHOT_MODE_TOLERANCE_S:
        return "evaluated in snapshot mode for a different lock time"
    return None


def _row(rank: int, ev: Evaluation) -> dict:
    q = ev.quote
    return {
        "rank": rank, "league": q.league.value, "event_id": q.event_id, "home_team": q.home_team,
        "away_team": q.away_team, "commence_time": _iso(q.commence_time), "player": q.player,
        "market": q.market, "stat": q.stat, "is_alternate": q.is_alternate, "side": q.side, "line": q.line,
        "price": q.price, "opposite_price": q.opposite_price, "book": q.book,
        "quote_stamp": q.stamp.to_dict(), "feed_stamps": [s.to_dict() for s in ev.input_stamps],
        "model_version": ev.model_version, "status": ev.status.value,
        "gates": [{"gate": g.gate, "passed": g.passed, "reason": g.reason} for g in ev.gates],
        "edge": ev.edge, "ev": ev.ev, "model_prob": ev.model_prob, "prob_low": ev.prob_low,
        "prob_high": ev.prob_high, "fair_prob": ev.fair_prob, "calibration_grade": ev.calibration_grade,
    }


def _brief(ev: Evaluation, reason: str) -> dict:
    q = ev.quote
    return {"league": q.league.value, "event_id": q.event_id, "player": q.player, "stat": q.stat,
            "side": q.side, "line": q.line, "book": q.book, "reason": reason}


def build_snapshot(lock: Lock, evaluations: Iterable[Evaluation], now: datetime,
                   n: int = DEFAULT_TOP_N) -> Snapshot:
    require_aware(now, "now")
    if now < lock.lock_time:
        raise ValueError(f"cannot snapshot lock {lock.lock_id} before {lock.lock_time.isoformat()}")
    excluded: list[dict] = []
    eligible: dict[League, list[Evaluation]] = {lg: [] for lg in lock.leagues}
    for ev in evaluations:
        q = ev.quote
        if not lock.covers(q.league, q.commence_time):
            excluded.append(_brief(ev, "game outside this lock's scope"))
        elif ev.status is not Status.QUALIFIED:
            excluded.append(_brief(ev, f"status {ev.status.value}: not eligible"))
        elif (why := _snapshot_mode_problem(ev, lock)) is not None:
            excluded.append(_brief(ev, why))
        else:
            eligible[q.league].append(ev)
    lists: dict[str, list[dict]] = {}
    dropped: list[dict] = []
    for lg in sorted(eligible, key=lambda l: l.value):
        top, d = build_top(eligible[lg], lg, n)
        rows = [_row(i + 1, e) for i, e in enumerate(top)]
        assert_cap(rows)
        lists[lg.value] = rows
        dropped += [_brief(x.evaluation, x.reason) for x in d]
    body = {"lock": lock.to_dict(), "created_at": _iso(now), "lists": lists, "excluded": excluded,
            "dropped": dropped}
    text = canonical_json(body)
    return Snapshot(lock.lock_id, text, _sha(text))


# ---------------------------------------------------------------- store
class SnapshotStore:
    """Write-once snapshot files plus an append-only hash ledger."""

    def __init__(self, root) -> None:
        self.root = Path(root)
        self.dir = self.root / "snapshots"
        self.dir.mkdir(parents=True, exist_ok=True)
        self.ledger_path = self.root / "ledger.jsonl"

    def path_for(self, lock_id: str) -> Path:
        safe = "".join(c if c.isalnum() or c in "-_." else "_" for c in lock_id)
        return self.dir / f"{safe}.json"

    def _ledger(self, lock_id: str) -> list[dict]:
        if not self.ledger_path.exists():
            return []
        out = []
        with open(self.ledger_path, encoding="utf-8") as fh:
            for line in fh:
                if line.strip():
                    rec = json.loads(line)
                    if rec.get("lock_id") == lock_id:
                        out.append(rec)
        return out

    def ledger_hash(self, lock_id: str) -> str | None:
        recs = self._ledger(lock_id)
        return recs[0]["sha256"] if recs else None

    def write(self, snap: Snapshot) -> str:
        if _sha(snap.canonical) != snap.sha256:
            raise SnapshotTamperedError(f"snapshot {snap.lock_id} hash does not match its content")
        path = self.path_for(snap.lock_id)
        if self._ledger(snap.lock_id):
            log.error("REFUSED: snapshot for lock %s already recorded in ledger; locks are immutable", snap.lock_id)
            raise SnapshotImmutableError(f"lock {snap.lock_id} already written")
        try:
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o444)
        except FileExistsError:
            log.error("REFUSED: snapshot file for lock %s already exists; locks are immutable", snap.lock_id)
            raise SnapshotImmutableError(f"lock {snap.lock_id} already written") from None
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(snap.canonical)
            fh.flush()
            os.fsync(fh.fileno())
        os.chmod(path, 0o444)
        rec = canonical_json({"lock_id": snap.lock_id, "sha256": snap.sha256,
                              "written_at": _iso(datetime.now(timezone.utc))})
        with open(self.ledger_path, "a", encoding="utf-8") as fh:
            fh.write(rec + "\n")
            fh.flush()
            os.fsync(fh.fileno())
        log.info("snapshot %s written sha256=%s", snap.lock_id, snap.sha256)
        return snap.sha256

    def read(self, lock_id: str) -> Snapshot:
        recs = self._ledger(lock_id)
        if not recs:
            log.error("snapshot %s has no ledger entry", lock_id)
            raise SnapshotTamperedError(f"no ledger entry for {lock_id}")
        hashes = {r["sha256"] for r in recs}
        if len(hashes) != 1:
            log.error("ledger has conflicting hashes for %s", lock_id)
            raise SnapshotTamperedError(f"conflicting ledger entries for {lock_id}")
        with open(self.path_for(lock_id), encoding="utf-8") as fh:
            text = fh.read()
        got = _sha(text)
        want = hashes.pop()
        if got != want:
            log.error("TAMPERED: snapshot %s sha256 %s != ledger %s", lock_id, got, want)
            raise SnapshotTamperedError(f"snapshot {lock_id} altered on disk")
        return Snapshot(lock_id, text, got)
