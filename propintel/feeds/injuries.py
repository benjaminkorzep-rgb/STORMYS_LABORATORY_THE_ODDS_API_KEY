"""Official injury designations → P(active) (spec §6).

STARTING PRIORS ONLY: these numbers are calibrated by the backtest (spec §7/§9) and must be
replaced by fitted values once enough graded games exist.

NFL (game-status report Wed–Fri; inactives list ~90 min before kickoff)
| designation                          | P(active) |
|--------------------------------------|-----------|
| Out (also IR / PUP / suspended)       | 0.00      |
| Doubtful                             | 0.10      |
| Questionable                         | 0.75      |
| no designation (listed or not)       | 0.97      |
| Inactive (90-min list)               | 0.00      |
| Active   (confirmed on 90-min list)  | 1.00      |

NBA (league injury report)
| Out 0.00 | Doubtful 0.10 | Questionable 0.55 | Probable 0.92 | Available 1.00 | not listed 0.97 |
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, Iterable, Mapping

from propintel.core.clock import Clock, parse_iso
from propintel.core.types import FeedStamp, League

from .schedule import interval

NFL_P_ACTIVE: dict[str, float] = {
    "out": 0.0, "injured reserve": 0.0, "ir": 0.0, "pup": 0.0, "suspended": 0.0,
    "doubtful": 0.10, "questionable": 0.75,
    # 0.99 not 0.97: at 0.97 no undesignated RB could ever reach P(>=1 carry) >= 0.97 before
    # inactives, so the rushing gate would reject every prop. Starting prior; the backtest calibrates it.
    "none": 0.99,
    "inactive": 0.0, "active": 1.0,
}
NBA_P_ACTIVE: dict[str, float] = {
    "out": 0.0, "doubtful": 0.10, "questionable": 0.55, "probable": 0.92, "available": 1.0, "none": 0.97,
}
_TABLE = {League.NFL: NFL_P_ACTIVE, League.NBA: NBA_P_ACTIVE}
# Later report types beat earlier ones at equal as_of.
_REPORT_RANK = {"game_status": 0, "injury_report": 0, "inactives": 1}


def _norm(status: str | None) -> str:
    s = (status or "").strip().lower()
    return s if s and s not in ("-", "n/a", "not listed", "no designation") else "none"


def p_active(league: League, status: str | None) -> float:
    s = _norm(status)
    table = _TABLE[league]
    if s not in table:
        raise ValueError(f"unknown {league.value} status {status!r}")
    return table[s]


@dataclass(frozen=True)
class AvailabilityRecord:
    player: str
    team: str
    status: str | None
    p_active: float
    stamp: FeedStamp
    league: League = League.NFL
    report_type: str = "game_status"
    injury: str | None = None


def parse_report(data: Mapping[str, Any], clock: Clock) -> list[AvailabilityRecord]:
    league = League(data["league"])
    rtype = data.get("report_type", "game_status")
    source = data.get("source") or f"{league.value.lower()}:{rtype}"
    stamp = FeedStamp(source, clock.now(), parse_iso(data["as_of"]))  # raises if as_of > now
    return [AvailabilityRecord(e["player"], e["team"], e.get("status"), p_active(league, e.get("status")),
                               stamp, league, rtype, e.get("injury"))
            for e in data.get("entries", [])]


def current_availability(records: Iterable[AvailabilityRecord]) -> dict[tuple[str, str, str], AvailabilityRecord]:
    """Latest record per (league, team, player); the inactives list wins ties."""
    out: dict[tuple[str, str, str], AvailabilityRecord] = {}
    for r in records:
        k = (r.league.value, r.team, r.player)
        cur = out.get(k)
        rank = (r.stamp.as_of, _REPORT_RANK.get(r.report_type, 0))
        if cur is None or rank >= (cur.stamp.as_of, _REPORT_RANK.get(cur.report_type, 0)):
            out[k] = r
    return out


def refresh_interval(now: datetime, kickoff: datetime) -> timedelta:
    """5 min within 3 h of game time, else 60 min."""
    return interval("injuries", now, kickoff)
