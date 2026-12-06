"""Inputs to the NFL engine: one record per player, one per game.

Every input carries FeedStamps (spec §0.2) so a projection can say where each
number came from and how old it was.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Mapping, Union

from propintel.core.types import FeedStamp

POSITIONS = ("RB", "WR", "TE", "QB")

# A defensive adjustment is a multiplier on the OFFENSE's efficiency (1.0 = average,
# 0.85 = facing a defense that allows 15% less). Either one number applied to both
# offenses, or a mapping {offense team name: multiplier}.
DefAdj = Union[float, Mapping[str, float]]


def _unit(name: str, v: float) -> None:
    if v is None or not 0.0 <= float(v) <= 1.0:
        raise ValueError(f"{name} must be in [0, 1], got {v!r}")


@dataclass(frozen=True)
class NflPlayerInputs:
    player: str
    team: str
    position: str  # RB | WR | TE | QB
    depth_rank: int  # 1 = starter at the position
    p_active: float
    snap_share_l3: float | None  # offensive snap share, last 3 games
    carry_share: float  # share of TEAM rush attempts
    route_participation: float  # routes run / team dropbacks
    target_share: float  # share of TEAM targets
    rz_share: float  # red-zone opportunity share (carried for future TD props)
    ypc_obs: float  # observed yards per carry
    ypc_n: int  # carries observed
    ypt_obs: float  # observed receiving yards per target
    ypt_n: int  # targets observed
    catch_rate: float  # observed receptions / targets
    role_change_confirmed: bool = False
    role_change_pending: bool = False
    role_note: str = ""
    stamps: tuple[FeedStamp, ...] = ()

    def __post_init__(self) -> None:
        if self.position not in POSITIONS:
            raise ValueError(f"position must be one of {POSITIONS}, got {self.position!r}")
        if int(self.depth_rank) < 1:
            raise ValueError("depth_rank starts at 1")
        for name in ("p_active", "carry_share", "route_participation", "target_share", "rz_share", "catch_rate"):
            _unit(name, getattr(self, name))
        if self.snap_share_l3 is not None:
            _unit("snap_share_l3", self.snap_share_l3)
        if self.ypc_n < 0 or self.ypt_n < 0:
            raise ValueError("sample sizes cannot be negative")


@dataclass(frozen=True)
class NflGameContext:
    event_id: str
    home: str
    away: str
    spread_home: float  # negative = home favored (home -3 => spread_home = -3)
    total: float
    wind_mph: float = 0.0
    dome: bool = False
    opp_rush_def_adj: DefAdj = 1.0  # schedule-adjusted, applied to the offense's YPC
    opp_pass_def_adj: DefAdj = 1.0  # schedule-adjusted, applied to the offense's yards/target
    ol_injuries_home: int = 0  # starting offensive linemen out
    ol_injuries_away: int = 0
    teammates_out: frozenset[str] = field(default_factory=frozenset)  # confirmed OUT player names
    stamps: tuple[FeedStamp, ...] = ()

    def __post_init__(self) -> None:
        if self.home == self.away:
            raise ValueError("home and away must differ")
        if self.total <= 0:
            raise ValueError("total must be positive")
        if self.wind_mph < 0 or self.ol_injuries_home < 0 or self.ol_injuries_away < 0:
            raise ValueError("wind and OL injury counts cannot be negative")
        object.__setattr__(self, "teammates_out", frozenset(self.teammates_out))

    def teams(self) -> tuple[str, str]:
        return (self.home, self.away)

    def ol_injuries(self, team: str) -> int:
        return self.ol_injuries_home if team == self.home else self.ol_injuries_away

    @staticmethod
    def _adj(v: DefAdj, team: str) -> float:
        if isinstance(v, Mapping):
            x = float(v.get(team, 1.0))
        else:
            x = float(v)
        if x <= 0:
            raise ValueError("defensive adjustment must be positive")
        return x

    def rush_def_adj(self, offense: str) -> float:
        return self._adj(self.opp_rush_def_adj, offense)

    def pass_def_adj(self, offense: str) -> float:
        return self._adj(self.opp_pass_def_adj, offense)
