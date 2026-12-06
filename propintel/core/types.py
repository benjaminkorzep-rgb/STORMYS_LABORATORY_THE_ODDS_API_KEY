"""Shared types. Every engine, gate, list and the Lab speaks these.

Two leagues never share a model or a ranking: everything that carries a
probability also carries its League, and code that mixes leagues must raise.
"""
from __future__ import annotations

from dataclasses import dataclass, field, replace
from datetime import datetime, timezone
from enum import Enum
from typing import Any


class League(str, Enum):
    NFL = "NFL"
    NBA = "NBA"


class LeagueMixError(ValueError):
    """Raised when NFL and NBA objects meet in one model, list or ranking."""


def require_aware(dt: datetime, name: str = "datetime") -> datetime:
    if dt.tzinfo is None or dt.utcoffset() is None:
        raise ValueError(f"{name} must be timezone-aware (got naive {dt!r})")
    return dt


@dataclass(frozen=True)
class FeedStamp:
    """Provenance for one record: who said it, when we fetched it, when it was true."""

    source: str
    fetched_at: datetime
    as_of: datetime

    def __post_init__(self) -> None:
        require_aware(self.fetched_at, "fetched_at")
        require_aware(self.as_of, "as_of")
        if self.as_of > self.fetched_at:
            # A provider cannot tell us about a moment after we asked.
            raise ValueError("as_of cannot be later than fetched_at")

    def to_dict(self) -> dict[str, str]:
        return {
            "source": self.source,
            "fetched_at": self.fetched_at.astimezone(timezone.utc).isoformat(),
            "as_of": self.as_of.astimezone(timezone.utc).isoformat(),
        }


# Canonical stat names. Odds API market keys map onto these.
MARKET_TO_STAT: dict[str, str] = {
    # NFL
    "player_rush_yds": "rush_yds",
    "player_rush_attempts": "rush_att",
    "player_reception_yds": "rec_yds",
    "player_receptions": "receptions",
    "player_pass_yds": "pass_yds",
    "player_rush_reception_yds": "rush_rec_yds",
    # NBA
    "player_points": "pts",
    "player_rebounds": "reb",
    "player_assists": "ast",
    "player_threes": "fg3m",
    "player_points_rebounds_assists": "pra",
    "player_points_rebounds": "pr",
    "player_points_assists": "pa",
    "player_rebounds_assists": "ra",
}

NFL_RUSH_STATS = {"rush_yds", "rush_att"}
NFL_RECEIVING_STATS = {"rec_yds", "receptions"}
NFL_STATS = NFL_RUSH_STATS | NFL_RECEIVING_STATS | {"pass_yds", "rush_rec_yds"}
NBA_STATS = {"pts", "reb", "ast", "fg3m", "pra", "pr", "pa", "ra"}


def normalize_name(name: str) -> str:
    """Books spell names differently; the 2-line cap and exclusions key on this form."""
    return " ".join(name.split()).casefold()


def check_league_stat(league: "League", stat: str) -> None:
    allowed = NFL_STATS if league is League.NFL else NBA_STATS
    if stat != "*" and stat not in allowed:
        raise LeagueMixError(f"{stat} is not a {league.value} stat")


def stat_for_market(market: str) -> tuple[str, bool]:
    """Return (canonical stat, is_alternate) for an Odds API market key."""
    alt = market.endswith("_alternate")
    base = market[: -len("_alternate")] if alt else market
    if base not in MARKET_TO_STAT:
        raise KeyError(f"unknown market {market!r}")
    return MARKET_TO_STAT[base], alt


@dataclass(frozen=True)
class PropQuote:
    """One side of one player prop at one book, as seen by the odds feed."""

    league: League
    event_id: str
    home_team: str
    away_team: str
    commence_time: datetime
    player: str
    market: str
    side: str  # "over" | "under"
    line: float
    price: int  # American odds
    book: str
    stamp: FeedStamp
    opposite_price: int | None = None  # other side, same book, same line

    def __post_init__(self) -> None:
        require_aware(self.commence_time, "commence_time")
        if self.side not in ("over", "under"):
            raise ValueError(f"side must be over/under, got {self.side!r}")
        if self.price == 0 or -100 < self.price < 100:
            raise ValueError(f"invalid American price {self.price}")
        stat, _ = stat_for_market(self.market)
        allowed = NFL_STATS if self.league is League.NFL else NBA_STATS
        if stat not in allowed:
            raise LeagueMixError(f"{stat} is not a {self.league.value} stat")

    @property
    def stat(self) -> str:
        return stat_for_market(self.market)[0]

    @property
    def is_alternate(self) -> bool:
        return stat_for_market(self.market)[1]

    @property
    def prop_type(self) -> tuple[str, str, str]:
        """(league, player, stat): the unit of the 2-line cap."""
        return (self.league.value, normalize_name(self.player), self.stat)

    @property
    def key(self) -> tuple:
        return (self.league.value, self.event_id, self.player, self.stat, self.side, self.line, self.book)

    @property
    def line_key(self) -> tuple:
        """Identity of a line regardless of book/price."""
        return (self.league.value, self.event_id, normalize_name(self.player), self.stat, self.side, self.line)

    def with_stamp(self, stamp: FeedStamp) -> "PropQuote":
        return replace(self, stamp=stamp)


@dataclass(frozen=True)
class GateResult:
    gate: str
    passed: bool
    reason: str
    metrics: dict[str, Any] = field(default_factory=dict)


class Status(str, Enum):
    QUALIFIED = "qualified"  # passed every gate: eligible for Top 50
    UNPROVEN = "unproven"  # calibration gate failed: shown flagged, never in Top 50
    REJECTED = "rejected"  # failed another gate: removed, reason logged


@dataclass(frozen=True)
class Opportunity:
    """Usage inputs the opportunity gate reads. Fields not relevant to a prop stay None."""

    # NFL rushing
    projected_carries: float | None = None
    p_at_least_one_carry: float | None = None
    snap_share_l3: float | None = None
    role_change_confirmed: bool = False
    # A same-position teammate is returning (or the depth chart moved) and no game has
    # confirmed the new role: snap-share history no longer describes the role (spec §0.2).
    role_change_pending: bool = False
    role_note: str = ""
    # NFL receiving
    projected_routes: float | None = None
    target_share: float | None = None
    # NBA
    projected_minutes: float | None = None
    p_plays: float | None = None
    stamps: tuple[FeedStamp, ...] = ()


@dataclass(frozen=True)
class Projection:
    """What an engine says about one (player, stat)."""

    league: League
    player: str
    stat: str
    model_version: str
    p_active: float
    opportunity: Opportunity
    samples: Any  # numpy array of simulated outcomes (0 when inactive)
    p_zero: float  # probability the stat is exactly 0
    mean: float
    stamps: tuple[FeedStamp, ...] = ()
    notes: tuple[str, ...] = ()

    def __post_init__(self) -> None:
        check_league_stat(self.league, self.stat)

    def p_over(self, line: float) -> float:
        import numpy as np

        s = np.asarray(self.samples)
        return float((s > line).mean())

    def p_side(self, side: str, line: float) -> float:
        import numpy as np

        s = np.asarray(self.samples)
        return float((s > line).mean()) if side == "over" else float((s < line).mean())


@dataclass(frozen=True)
class Evaluation:
    """A quote after the gates. This is the row every list and the Lab consume."""

    quote: PropQuote
    status: Status
    gates: tuple[GateResult, ...]
    model_version: str
    model_prob: float | None = None  # calibrated probability of the quoted side
    prob_low: float | None = None
    prob_high: float | None = None
    fair_prob: float | None = None  # no-vig market probability of the quoted side
    edge: float | None = None  # model_prob - fair_prob
    ev: float | None = None  # expected value per 1 unit staked at the offered price
    calibration_grade: str | None = None
    projection_summary: dict[str, Any] = field(default_factory=dict)
    input_stamps: tuple[FeedStamp, ...] = ()
    mode: str | None = None  # "live" | "snapshot": how the freshness gate was run
    lock_time: datetime | None = None  # set in snapshot mode

    @property
    def failed_gate(self) -> GateResult | None:
        for g in self.gates:
            if not g.passed:
                return g
        return None

    @property
    def league(self) -> League:
        return self.quote.league
