"""Base rates by role (spec §8.2) and track records (§8.7).

Every pick shows how often its role has hit historically. A missing base rate
is shown as "base rate unknown — treat as unproven", never left blank.
"""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from propintel.core.types import League

UNKNOWN_BASE_RATE = "base rate unknown — treat as unproven"
SMALL_TRACK_N = 100  # below this a track record is "small sample", not evidence

STAT_LABEL = {
    "rush_yds": "rushing yards", "rush_att": "rushing attempts", "rec_yds": "receiving yards",
    "receptions": "receptions", "pass_yds": "passing yards", "rush_rec_yds": "rush + rec yards",
    "pts": "points", "reb": "rebounds", "ast": "assists", "fg3m": "threes made",
    "pra": "pts + reb + ast", "pr": "pts + reb", "pa": "pts + ast", "ra": "reb + ast",
}


def stat_label(stat: str) -> str:
    return STAT_LABEL.get(stat, stat)


@dataclass(frozen=True)
class BaseRate:
    league: League
    role: str
    stat: str
    side: str
    hits: int
    n: int

    @property
    def hit_rate(self) -> float:
        return self.hits / self.n if self.n else float("nan")

    def describe(self) -> str:
        return f"{self.role} {stat_label(self.stat)} {self.side}s: {self.hit_rate:.0%} hit, n={self.n}"


@dataclass
class BaseRateTable:
    """Keyed by (league, role, stat, side); carries its provenance."""

    source: str
    as_of: str
    rates: dict[tuple[str, str, str, str], BaseRate] = field(default_factory=dict)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "BaseRateTable":
        source, as_of = data.get("source"), data.get("as_of")
        if not source or not as_of:
            raise ValueError("base-rate file needs 'source' and 'as_of'")
        t = cls(source=str(source), as_of=str(as_of))
        for r in data.get("rates", []):
            br = BaseRate(League(r["league"]), r["role"], r["stat"], r["side"], int(r["hits"]), int(r["n"]))
            if br.side not in ("over", "under") or not 0 <= br.hits <= br.n:
                raise ValueError(f"bad base-rate row {r!r}")
            t.rates[(br.league.value, br.role, br.stat, br.side)] = br
        return t

    @classmethod
    def from_json(cls, path: str | Path) -> "BaseRateTable":
        return cls.from_dict(json.loads(Path(path).read_text()))

    def lookup(self, league: League, role: str | None, stat: str, side: str) -> BaseRate | None:
        if not role:
            return None
        return self.rates.get((League(league).value, role, stat, side))

    def describe(self, league: League, role: str | None, stat: str, side: str) -> str:
        r = self.lookup(league, role, stat, side)
        if r is None or r.n == 0:
            return UNKNOWN_BASE_RATE
        return f"{r.describe()} (source: {self.source}, as of {self.as_of})"


def describe_base_rate(table: BaseRateTable | None, league: League, role: str | None, stat: str, side: str) -> str:
    return table.describe(league, role, stat, side) if table is not None else UNKNOWN_BASE_RATE


@dataclass(frozen=True)
class TrackRecord:
    """Graded history for one league / prop type: hit rate, n, ROI, CLV."""

    league: League
    stat: str
    n: int
    hits: int
    roi: float  # profit per unit staked
    clv: float  # mean closing-line value, probability points (0.012 = +1.2 pp)

    def describe(self) -> str:
        head = (f"Track record {self.league.value} {stat_label(self.stat)}: "
                f"{self.hits / self.n:.1%} hit, n={self.n}, ROI {self.roi * 100:+.1f}%, "
                f"CLV {self.clv * 100:+.1f} pp" if self.n else "")
        if self.n < SMALL_TRACK_N:
            return f"{head}. small sample (n={self.n}): not yet evidence either way"
        return head


@dataclass
class TrackRecordBook:
    records: dict[tuple[str, str], TrackRecord] = field(default_factory=dict)

    def add(self, r: TrackRecord) -> None:
        self.records[(r.league.value, r.stat)] = r

    def get(self, league: League, stat: str) -> TrackRecord | None:
        return self.records.get((League(league).value, stat))


def describe_track(book: TrackRecordBook | None, league: League, stat: str) -> str:
    r = book.get(league, stat) if book is not None else None
    if r is None or r.n == 0:
        return f"Track record {League(league).value} {stat_label(stat)}: no track record yet (n=0)"
    return r.describe()
