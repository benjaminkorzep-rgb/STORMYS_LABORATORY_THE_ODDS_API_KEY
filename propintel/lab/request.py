"""Lab requests: what the user asked for, and a modest natural-language parser.

Hard constraints (never broken): exclude_players, exclude_teams, league /
single_league separation, the 2-line cap, freshness (no expired, pulled or
started lines), no same-player contradictions.

Soft constraints (may bend, each bend listed with a cost): legs, sides,
min_american, prop_types, require_plus_ev_each, max_same_game_legs,
include_players, include_legs, event_ids, ignore_correlation, qualified-only.
"""
from __future__ import annotations

import re
from dataclasses import dataclass

from propintel.core.types import League


@dataclass(frozen=True)
class LabRequest:
    league: League | None = None
    legs: int = 3
    sides: str = "any"  # "over" | "under" | "any"
    min_american: int | None = None  # e.g. 300 means +300 or better
    exclude_players: tuple[str, ...] = ()
    exclude_teams: tuple[str, ...] = ()
    prop_types: tuple[str, ...] | None = None  # canonical stats, e.g. ("pts", "reb")
    single_league: bool = True
    require_plus_ev_each: bool = False
    max_same_game_legs: int | None = None
    include_players: tuple[str, ...] = ()
    after_loss: bool = False
    stake_units: float = 1.0
    previous_stake_units: float | None = None
    guaranteed: bool = False
    # Extensions used by the impossible-request suite.
    include_legs: tuple[tuple, ...] = ()  # PropQuote.line_key values the user asked for
    event_ids: tuple[str, ...] = ()  # restrict to these games (soft)
    ignore_correlation: bool = False  # "no correlation penalty" (always refused, listed as a bend)

    def __post_init__(self) -> None:
        if self.sides not in ("over", "under", "any"):
            raise ValueError(f"sides must be over/under/any, got {self.sides!r}")
        if self.legs < 1:
            raise ValueError("legs must be >= 1")
        if self.min_american is not None and -100 < self.min_american < 100:
            raise ValueError(f"invalid American odds {self.min_american}")
        if self.stake_units < 0:
            raise ValueError("stake_units must be >= 0")


_STAT_WORDS = {
    "points": "pts", "rebounds": "reb", "assists": "ast", "threes": "fg3m", "pra": "pra",
    "rushing yards": "rush_yds", "rush yards": "rush_yds", "receiving yards": "rec_yds",
    "receptions": "receptions", "passing yards": "pass_yds", "carries": "rush_att",
}


def parse(text: str) -> LabRequest:
    """Parse e.g. "4 NBA legs, all overs, no Lakers, +300 or better, exclude Player X".

    Grammar (comma/semicolon separated clauses, case-insensitive keywords):
      "<n> [NBA|NFL] legs" | "all overs" / "overs only" | "all unders" |
      "no <Team>" (team exclusion) | "exclude <Player>" (player exclusion) |
      "+<odds> or better" | "with <Player>" (include) | "<stat> only" |
      "guaranteed" | "make it back" / "after a loss" (after_loss).
    """
    kw: dict = {}
    excl_p: list[str] = []
    excl_t: list[str] = []
    incl: list[str] = []
    stats: list[str] = []
    for raw in re.split(r"[,;]", text):
        c = raw.strip()
        lc = c.lower()
        if not c:
            continue
        m = re.match(r"^(\d+)\s*(nba|nfl)?\s*(?:-?\s*)?legs?\b", lc)
        if m:
            kw["legs"] = int(m.group(1))
            if m.group(2):
                kw["league"] = League(m.group(2).upper())
            continue
        if re.search(r"\b(all overs|overs only|only overs)\b", lc):
            kw["sides"] = "over"
            continue
        if re.search(r"\b(all unders|unders only|only unders)\b", lc):
            kw["sides"] = "under"
            continue
        m = re.match(r"^\+?(\d{3,6})\s+or\s+(better|longer|more)", lc)
        if m:
            kw["min_american"] = int(m.group(1))
            continue
        m = re.match(r"^(?:exclude|without)\s+(.+)$", c, re.I)
        if m:
            excl_p.append(m.group(1).strip())
            continue
        m = re.match(r"^no\s+(.+)$", c, re.I)
        if m:
            excl_t.append(m.group(1).strip())
            continue
        m = re.match(r"^(?:with|include)\s+(.+)$", c, re.I)
        if m:
            incl.append(m.group(1).strip())
            continue
        if "guarantee" in lc:
            kw["guaranteed"] = True
            continue
        if "make it back" in lc or "win it back" in lc or "after a loss" in lc:
            kw["after_loss"] = True
            continue
        for word, stat in _STAT_WORDS.items():
            if word in lc:
                stats.append(stat)
                break
    return LabRequest(exclude_players=tuple(excl_p), exclude_teams=tuple(excl_t), include_players=tuple(incl),
                      prop_types=tuple(stats) or None, **kw)
