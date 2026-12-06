"""Positional efficiency priors and Bayesian shrinkage.

Starting priors, to be refit nightly. The means are rounded league-wide
regular-season rates of recent NFL seasons by position (yards per carry,
receiving yards per target, catch rate); the pseudo-counts reflect how slowly
each rate stabilises (YPC is famously noisy, so it gets a heavy prior). They are
placeholders until the learning job (spec §7) refits them from graded results;
nothing here has been fit by this code yet.
"""
from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class PositionPrior:
    ypc_mean: float  # yards per carry
    ypc_n: float  # prior strength, in pseudo-carries
    ypt_mean: float  # receiving yards per target
    ypt_n: float  # prior strength, in pseudo-targets
    catch_mean: float  # receptions per target
    catch_n: float  # prior strength, in pseudo-targets


# Starting priors, to be refit nightly.
POSITION_PRIORS: dict[str, PositionPrior] = {
    "RB": PositionPrior(ypc_mean=4.3, ypc_n=150, ypt_mean=6.0, ypt_n=50, catch_mean=0.76, catch_n=40),
    "WR": PositionPrior(ypc_mean=6.0, ypc_n=30, ypt_mean=8.3, ypt_n=60, catch_mean=0.63, catch_n=40),
    "TE": PositionPrior(ypc_mean=4.0, ypc_n=20, ypt_mean=7.3, ypt_n=60, catch_mean=0.70, catch_n=40),
    # QB rushing = designed runs + scrambles (kneels excluded upstream).
    "QB": PositionPrior(ypc_mean=5.0, ypc_n=60, ypt_mean=6.5, ypt_n=50, catch_mean=0.60, catch_n=40),
}


def shrink(obs: float, n: float, prior_mean: float, prior_n: float) -> float:
    """Posterior mean of a rate: (obs*n + prior_mean*prior_n) / (n + prior_n).

    With n = 0 (or no observation) this is the prior; as n grows it approaches obs.
    """
    if n < 0 or prior_n < 0:
        raise ValueError("counts cannot be negative")
    if n == 0 or obs is None:
        return float(prior_mean)
    if n + prior_n == 0:
        return float(obs)
    return float((obs * n + prior_mean * prior_n) / (n + prior_n))


def efficiency(position: str, ypc_obs: float, ypc_n: int, ypt_obs: float, ypt_n: int,
               catch_obs: float) -> tuple[float, float, float]:
    """Shrunk (YPC, yards/target, catch rate) for one player.

    Catch rate is shrunk with the observed target count as its sample size.
    """
    p = POSITION_PRIORS[position]
    return (
        shrink(ypc_obs, ypc_n, p.ypc_mean, p.ypc_n),
        shrink(ypt_obs, ypt_n, p.ypt_mean, p.ypt_n),
        shrink(catch_obs, ypt_n, p.catch_mean, p.catch_n),
    )
