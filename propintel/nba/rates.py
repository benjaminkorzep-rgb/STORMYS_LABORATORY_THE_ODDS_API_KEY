"""Per-minute rates: exponentially weighted, shrunk to season and career priors (spec §4)."""
from __future__ import annotations

from typing import Sequence

import numpy as np

RATE_STATS = ("pts", "reb", "ast", "fg3m")
DEFAULT_HALF_LIFE = 10.0  # games
DEFAULT_K_SEASON = 250.0  # pseudo-minutes of weight on the season prior
DEFAULT_K_CAREER = 250.0  # pseudo-minutes of weight on the career prior


def ew_rate(stat_totals: Sequence[float], minutes: Sequence[float], half_life: float = DEFAULT_HALF_LIFE
            ) -> tuple[float, float]:
    """Games ordered oldest -> newest. Returns (EW per-minute rate, EW minutes = effective sample)."""
    x = np.asarray(stat_totals, float)
    m = np.asarray(minutes, float)
    n = len(x)
    if n == 0 or m.sum() <= 0:
        return 0.0, 0.0
    w = 0.5 ** ((n - 1 - np.arange(n)) / float(half_life))
    wm = (w * m).sum()
    return float((w * x).sum() / wm), float(wm)


def shrink_rate(ew_rate: float, ew_minutes: float, season_rate: float | None, career_rate: float | None,
                k_season: float = DEFAULT_K_SEASON, k_career: float = DEFAULT_K_CAREER) -> float:
    """Bayesian (pseudo-count) shrinkage: a weighted mean where the observed rate counts
    `ew_minutes` and each prior counts its k pseudo-minutes. Missing priors are skipped."""
    num = ew_minutes * ew_rate
    den = ew_minutes
    for r, k in ((season_rate, k_season), (career_rate, k_career)):
        if r is not None and k > 0:
            num += k * r
            den += k
    return float(num / den) if den > 0 else float(ew_rate)
