"""Injectable clock and timezone helpers. Nothing reads the wall clock directly."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Protocol
from zoneinfo import ZoneInfo

ET = ZoneInfo("America/New_York")
UTC = timezone.utc


class Clock(Protocol):
    def now(self) -> datetime: ...


class SystemClock:
    def now(self) -> datetime:
        return datetime.now(UTC)


@dataclass
class FixedClock:
    """Test clock. advance() moves it forward."""

    current: datetime

    def __post_init__(self) -> None:
        if self.current.tzinfo is None:
            raise ValueError("FixedClock needs an aware datetime")

    def now(self) -> datetime:
        return self.current

    def advance(self, **kw: float) -> datetime:
        self.current = self.current + timedelta(**kw)
        return self.current

    def set(self, dt: datetime) -> None:
        if dt.tzinfo is None:
            raise ValueError("aware datetime required")
        self.current = dt


def at_local(day: datetime | str, hhmm: str, tz: ZoneInfo = ET) -> datetime:
    """Local wall-clock time on a calendar day, e.g. at_local('2026-12-06', '14:00')."""
    if isinstance(day, str):
        y, m, d = (int(x) for x in day.split("-"))
    else:
        if day.tzinfo is None or day.utcoffset() is None:
            raise ValueError("at_local needs an aware datetime (naive times depend on the server zone)")
        local = day.astimezone(tz)
        y, m, d = local.year, local.month, local.day
    hh, mm = (int(x) for x in hhmm.split(":"))
    return datetime(y, m, d, hh, mm, tzinfo=tz)


def parse_iso(s: str) -> datetime:
    dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
    if dt.tzinfo is None:
        raise ValueError(f"timestamp without zone: {s}")
    return dt
