"""Box-score CSV loaders (spec §6). Lines beginning with '#' are comments."""
from __future__ import annotations

import csv
from dataclasses import dataclass
from datetime import date, datetime
from pathlib import Path
from typing import Union

from propintel.core.types import FeedStamp


def _rows(path: Union[str, Path]) -> list[dict[str, str]]:
    with open(path, newline="") as f:
        return list(csv.DictReader(line for line in f if not line.lstrip().startswith("#")))


def _int(v: str | None) -> int:
    v = (v or "").strip()
    return int(float(v)) if v else 0


def _opt_float(v: str | None) -> float | None:
    v = (v or "").strip()
    return float(v) if v else None


def _stamp(source: str, fetched_at: datetime, as_of: datetime | None) -> FeedStamp:
    return FeedStamp(source, fetched_at, as_of or fetched_at)


@dataclass(frozen=True)
class NFLBoxRow:
    player: str
    team: str
    season: int
    week: int
    carries: int
    rushing_yards: int
    targets: int
    receptions: int
    receiving_yards: int
    offense_snaps: int
    offense_pct: float | None  # fraction 0–1
    stamp: FeedStamp


def load_nfl_csv(path: Union[str, Path], fetched_at: datetime, as_of: datetime | None = None,
                 source: str = "nflverse:player_stats") -> list[NFLBoxRow]:
    st = _stamp(source, fetched_at, as_of)
    out = []
    for r in _rows(path):
        pct = _opt_float(r.get("offense_pct"))
        if pct is not None and pct > 1.0:
            pct /= 100.0
        out.append(NFLBoxRow(r["player_display_name"].strip(), r["recent_team"].strip(), _int(r["season"]),
                             _int(r["week"]), _int(r.get("carries")), _int(r.get("rushing_yards")),
                             _int(r.get("targets")), _int(r.get("receptions")), _int(r.get("receiving_yards")),
                             _int(r.get("offense_snaps")), pct, st))
    return out


@dataclass(frozen=True)
class NBABoxRow:
    player: str
    team: str
    game_date: date
    minutes: float
    pts: int
    reb: int
    ast: int
    fg3m: int
    dnp: bool
    stamp: FeedStamp


def _minutes(v: str | None) -> float:
    v = (v or "").strip()
    if not v:
        return 0.0
    if ":" in v:
        m, s = v.split(":", 1)
        return int(m) + int(s) / 60.0
    return float(v)


def _date(v: str) -> date:
    v = v.strip()
    for fmt in ("%Y-%m-%d", "%b %d, %Y", "%Y-%m-%dT%H:%M:%S"):
        try:
            return datetime.strptime(v.title() if fmt.startswith("%b") else v, fmt).date()
        except ValueError:
            continue
    raise ValueError(f"bad GAME_DATE {v!r}")


def _flag(v: str | None) -> bool:
    return (v or "").strip().lower() in ("1", "true", "yes", "y", "dnp")


def load_nba_csv(path: Union[str, Path], fetched_at: datetime, as_of: datetime | None = None,
                 source: str = "nba_api:playergamelog") -> list[NBABoxRow]:
    st = _stamp(source, fetched_at, as_of)
    out = []
    for r in _rows(path):
        mins = _minutes(r.get("MIN"))
        dnp = _flag(r.get("DNP")) or mins <= 0
        out.append(NBABoxRow(r["PLAYER_NAME"].strip(), r["TEAM_ABBREVIATION"].strip(), _date(r["GAME_DATE"]),
                             0.0 if dnp else mins, _int(r.get("PTS")), _int(r.get("REB")), _int(r.get("AST")),
                             _int(r.get("FG3M")), dnp, st))
    return out
