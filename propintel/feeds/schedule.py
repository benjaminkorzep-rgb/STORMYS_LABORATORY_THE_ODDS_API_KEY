"""Refresh cadences per feed (spec §6 table)."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta

from propintel.core.types import require_aware


@dataclass(frozen=True)
class Cadence:
    feed: str
    base: timedelta
    near_game: timedelta | None = None  # used when |kickoff - now| <= window
    window: timedelta = timedelta(hours=3)
    note: str = ""


CADENCES: dict[str, Cadence] = {
    "events": Cadence("events", timedelta(minutes=15), note="event list; free endpoint"),
    "props": Cadence("props", timedelta(minutes=5), note="per-event props, every 5-minute cycle"),
    "injuries": Cadence("injuries", timedelta(minutes=60), timedelta(minutes=5),
                        note="5 min within 3 h of game time (NFL inactives ~90 min pre-kick)"),
    "weather": Cadence("weather", timedelta(minutes=60), timedelta(minutes=15),
                       note="hourly; every 15 min within 3 h of kickoff"),
    "boxscores": Cadence("boxscores", timedelta(days=1), note="nightly, after late games are final"),
}


def interval(feed: str, now: datetime, kickoff: datetime | None = None) -> timedelta:
    c = CADENCES[feed]
    if c.near_game is not None and kickoff is not None:
        require_aware(now, "now")
        require_aware(kickoff, "kickoff")
        if abs(kickoff - now) <= c.window:
            return c.near_game
    return c.base
