"""Multiplicative matchup adjustments (spec §4). The PRODUCT is clamped to ±25%."""
from __future__ import annotations

import math
from typing import Iterable, Mapping

LEAGUE_AVG_TOTAL = 228.0
ADJ_MIN, ADJ_MAX = 0.75, 1.25
B2B_PENALTY = 0.97
RESTED_BONUS = 1.01  # 2+ days rest


def pace_factor(total: float, spread_for_team: float = 0.0, league_avg_total: float = LEAGUE_AVG_TOTAL,
                spread_weight: float = 0.5) -> float:
    """Game environment from the total (possessions) and the team's spread (negative = favourite).
    factor = (total - spread_weight * spread) / league average total."""
    return (float(total) - spread_weight * float(spread_for_team)) / league_avg_total


def defense_factor(opp_position_defense: Mapping[str, Mapping[str, float]] | None, position: str,
                   stat: str) -> float:
    if not opp_position_defense:
        return 1.0
    return float(opp_position_defense.get(position, {}).get(stat, 1.0))


def rest_factor(rest_days: int | None, b2b: bool = False) -> float:
    if b2b:
        return B2B_PENALTY
    if rest_days is not None and rest_days >= 2:
        return RESTED_BONUS
    return 1.0


def combine_adjustments(factors: Iterable[float], lo: float = ADJ_MIN, hi: float = ADJ_MAX) -> float:
    p = 1.0
    for f in factors:
        if not (f > 0) or math.isnan(f):
            raise ValueError(f"adjustment factors must be positive, got {f}")
        p *= f
    return min(max(p, lo), hi)
