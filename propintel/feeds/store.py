"""SQLite feed store: the point-in-time backbone for backtests (spec §0.2, §9).

Every record keeps (kind, key, payload, source, fetched_at, as_of). ``as_of_view(cutoff)``
only ever sees records with fetched_at <= cutoff; ``get_strict`` raises LookaheadError on
any request that could only be answered with data fetched after the cutoff.
"""
from __future__ import annotations

import json
import sqlite3
from dataclasses import dataclass
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any, Union

from propintel.core.types import FeedStamp, require_aware

UTC = timezone.utc


class LookaheadError(LookupError):
    """A read would use information fetched after the point-in-time cutoff."""


@dataclass(frozen=True)
class FeedRecord:
    kind: str
    key: str
    payload: Any
    stamp: FeedStamp


def _us(dt: datetime) -> int:
    require_aware(dt)
    return round(dt.timestamp() * 1_000_000)


def _dt(us: int) -> datetime:
    return datetime.fromtimestamp(us / 1_000_000, tz=UTC)


def _default(o: Any) -> Any:
    if isinstance(o, (datetime, date)):
        return o.isoformat()
    if hasattr(o, "tolist"):
        return o.tolist()
    raise TypeError(f"not JSON serialisable: {type(o).__name__}")


_COLS = "kind, key, payload_json, source, fetched_at_us, as_of_us"


class FeedStore:
    def __init__(self, path: Union[str, Path]) -> None:
        self.path = str(path)
        self._db = sqlite3.connect(self.path)
        self._db.execute(
            "CREATE TABLE IF NOT EXISTS records (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, "
            "key TEXT NOT NULL, payload_json TEXT NOT NULL, source TEXT NOT NULL, "
            "fetched_at_us INTEGER NOT NULL, as_of_us INTEGER NOT NULL, fetched_at TEXT NOT NULL, as_of TEXT NOT NULL)")
        self._db.execute("CREATE INDEX IF NOT EXISTS ix_rec ON records(kind, key, fetched_at_us)")
        self._db.commit()

    def close(self) -> None:
        self._db.close()

    def put(self, kind: str, key: str, payload: Any, stamp: FeedStamp) -> None:
        self._db.execute(
            "INSERT INTO records (kind, key, payload_json, source, fetched_at_us, as_of_us, fetched_at, as_of) "
            "VALUES (?,?,?,?,?,?,?,?)",
            (kind, key, json.dumps(payload, sort_keys=True, default=_default), stamp.source,
             _us(stamp.fetched_at), _us(stamp.as_of),
             stamp.fetched_at.astimezone(UTC).isoformat(), stamp.as_of.astimezone(UTC).isoformat()))
        self._db.commit()

    @staticmethod
    def _rec(row: tuple) -> FeedRecord:
        kind, key, pj, src, f, a = row
        return FeedRecord(kind, key, json.loads(pj), FeedStamp(src, _dt(f), _dt(a)))

    def _query(self, kind: str, key: str, cutoff_us: int | None, newest_first: bool, limit: int | None):
        sql = f"SELECT {_COLS} FROM records WHERE kind=? AND key=?"
        args: list[Any] = [kind, key]
        if cutoff_us is not None:
            sql += " AND fetched_at_us <= ?"
            args.append(cutoff_us)
        order = "DESC" if newest_first else "ASC"
        sql += f" ORDER BY fetched_at_us {order}, id {order}"
        if limit:
            sql += f" LIMIT {int(limit)}"
        return [self._rec(r) for r in self._db.execute(sql, args)]

    def latest(self, kind: str, key: str) -> FeedRecord | None:
        r = self._query(kind, key, None, True, 1)
        return r[0] if r else None

    def history(self, kind: str, key: str) -> list[FeedRecord]:
        return self._query(kind, key, None, False, None)

    def as_of_view(self, cutoff: datetime) -> "PointInTimeView":
        require_aware(cutoff, "cutoff")
        return PointInTimeView(self, cutoff)


class PointInTimeView:
    """Read-only view of the store as it was known at ``cutoff``."""

    def __init__(self, store: FeedStore, cutoff: datetime) -> None:
        self._store = store
        self.cutoff = cutoff
        self._cut = _us(cutoff)

    def get(self, kind: str, key: str) -> FeedRecord | None:
        r = self._store._query(kind, key, self._cut, True, 1)
        return r[0] if r else None

    def history(self, kind: str, key: str) -> list[FeedRecord]:
        return self._store._query(kind, key, self._cut, False, None)

    def get_strict(self, kind: str, key: str, at: datetime | None = None) -> FeedRecord:
        if at is not None:
            require_aware(at, "at")
            if at > self.cutoff:
                raise LookaheadError(f"asked for {kind}/{key} at {at.isoformat()} after cutoff {self.cutoff.isoformat()}")
        lim = _us(at) if at is not None else self._cut
        r = self._store._query(kind, key, lim, True, 1)
        if r:
            return r[0]
        if self._store.latest(kind, key) is not None:
            raise LookaheadError(f"{kind}/{key} only exists in data fetched after the cutoff")
        raise KeyError(f"{kind}/{key}")
