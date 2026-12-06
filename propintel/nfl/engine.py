"""NFL Monte Carlo engine (spec §3).

Each simulated game draws, in order:

1. A shared game script: home margin ~ Normal(-spread_home, 13.5) and a pace
   factor shared by both teams. Every player in the game reads the same draw,
   so same-game outcomes are correlated (the Lab reads `GameSim.matrix`).
2. Team volume: plays from the total x pace (x small team noise); rush share
   from that team's simulated margin (leaders run). Wind >= 15 mph outdoors
   moves a fraction of dropbacks to runs; domes ignore wind.
3. Per player: active ~ Bernoulli(p_active); carries ~ NegBin(mean =
   carry_share x team rush attempts, size CARRY_DISPERSION); targets ~
   NegBin(mean = target_share x team targets, size TARGET_DISPERSION);
   receptions ~ Binomial(targets, catch rate).
   NegBin is drawn as a Gamma-Poisson mixture: Var = mu + mu^2 / size.
   size=None gives the Poisson limit.
4. Yards: the sum of per-touch gains, so zero touches means exactly zero yards
   (zero inflation is structural, not fitted). Per carry: with probability
   P_LOSS a loss (mean -2 yd), otherwise a lognormal gain, scaled so the mean
   per carry equals shrunk YPC x defense adj x OL-injury penalty; each gain is
   rounded to whole yards. Per catch: lognormal with mean (yards/target ÷
   catch rate) x pass-defense adj x wind factor.

Samples are unconditional: 0 in every sim where the player is inactive.
RNG streams are derived from the seed and each player's (team, name), so
results are deterministic and a player's draws do not depend on roster order.
"""
from __future__ import annotations

import zlib
from dataclasses import dataclass, field
from typing import Iterable, Sequence

import numpy as np

from propintel.core.types import League, Opportunity, Projection
from propintel.nfl.inputs import NflGameContext, NflPlayerInputs
from propintel.nfl.opportunity import TARGETS_PER_DROPBACK, redistribute, rush_share, team_plays
from propintel.nfl.priors import efficiency

MODEL_VERSION = "nfl-sim-1"
STATS = ("rush_att", "rush_yds", "receptions", "rec_yds", "rush_rec_yds")

MARGIN_SD = 13.5  # NFL final-margin SD around the closing spread
PACE_SD = 0.07  # log-sd of the pace factor shared by both teams
TEAM_VOLUME_SD = 0.05  # log-sd of team-specific play-count noise
CARRY_DISPERSION = 8.0  # NegBin size for carries (starting value, to be refit)
TARGET_DISPERSION = 6.0  # NegBin size for targets (starting value, to be refit)
P_LOSS = 0.10  # share of carries that lose yards
LOSS_MEAN = 2.0  # mean yards lost on a losing carry
RUSH_GAIN_SIGMA = 0.95  # lognormal sigma of a positive carry
REC_GAIN_SIGMA = 0.80  # lognormal sigma of a catch
MAX_GAIN = 99.0
OL_PENALTY_PER_INJURY = 0.03  # YPC multiplier lost per starting OL out
OL_PENALTY_FLOOR = 0.85
# Wind (outdoors only): (pass-attempt factor, yards-per-target factor)
WIND_THRESHOLD_MPH = 15.0
WIND_STRONG_MPH = 25.0
WIND_FACTORS = {"calm": (1.0, 1.0), "windy": (0.93, 0.90), "strong": (0.88, 0.82)}


def wind_factors(ctx: NflGameContext) -> tuple[float, float]:
    if ctx.dome or ctx.wind_mph < WIND_THRESHOLD_MPH:
        return WIND_FACTORS["calm"]
    return WIND_FACTORS["strong" if ctx.wind_mph >= WIND_STRONG_MPH else "windy"]


@dataclass
class GameSim:
    """Raw per-sim matrix for one game. Index i in every array is the same simulated game."""

    ctx: NflGameContext
    n_sims: int
    margin_home: np.ndarray
    team_rush_att: dict[str, np.ndarray]
    team_dropbacks: dict[str, np.ndarray]
    matrix: dict[tuple[str, str], np.ndarray]
    projections: dict[tuple[str, str], Projection] = field(default_factory=dict)

    def joint_prob(self, legs: Sequence[tuple[str, str, str, float]]) -> float:
        """P(all legs hit) for (player, stat, side, line) legs, from the same simulated games."""
        hit = np.ones(self.n_sims, dtype=bool)
        for player, stat, side, line in legs:
            x = self.matrix[(player, stat)]
            if side == "over":
                hit &= x > line
            elif side == "under":
                hit &= x < line
            else:
                raise ValueError(f"side must be over/under, got {side!r}")
        return float(hit.mean())


def _rng(seed: int, *key: str | int) -> np.random.Generator:
    words = [int(seed)] + [k if isinstance(k, int) else zlib.crc32(k.encode()) for k in key]
    return np.random.default_rng(np.random.SeedSequence(words))


def _counts(rng: np.random.Generator, mu: np.ndarray, size: float | None) -> np.ndarray:
    mu = np.maximum(mu, 0.0)
    if size is None:
        return rng.poisson(mu)
    lam = rng.gamma(shape=size, scale=mu / size)
    return rng.poisson(lam)


def _sum_gains(counts: np.ndarray, gains: np.ndarray) -> np.ndarray:
    idx = np.repeat(np.arange(len(counts)), counts)
    return np.bincount(idx, weights=gains, minlength=len(counts))


def _rush_gains(rng: np.random.Generator, k: int, mean: float) -> np.ndarray:
    pos_mean = max((mean + P_LOSS * LOSS_MEAN) / (1 - P_LOSS), 0.5)
    mu = np.log(pos_mean) - RUSH_GAIN_SIGMA ** 2 / 2
    loss = rng.random(k) < P_LOSS
    g = np.where(loss, -rng.gamma(2.0, LOSS_MEAN / 2.0, k), rng.lognormal(mu, RUSH_GAIN_SIGMA, k))
    return np.clip(np.rint(g), -15.0, MAX_GAIN)


def _rec_gains(rng: np.random.Generator, k: int, mean: float) -> np.ndarray:
    mean = max(mean, 0.5)
    mu = np.log(mean) - REC_GAIN_SIGMA ** 2 / 2
    return np.clip(np.rint(rng.lognormal(mu, REC_GAIN_SIGMA, k)), 0.0, MAX_GAIN)


def simulate_joint(
    ctx: NflGameContext,
    players: Iterable[NflPlayerInputs],
    n_sims: int = 20000,
    seed: int = 0,
    *,
    carry_dispersion: float | None = CARRY_DISPERSION,
    target_dispersion: float | None = TARGET_DISPERSION,
    volume_noise: bool = True,
) -> GameSim:
    """Simulate one game and keep the aligned per-sim matrix.

    volume_noise=False fixes team volume at its expectation (no pace/team noise,
    rush share at the expected margin); used to test the count model in isolation.
    """
    players = list(players)
    if n_sims < 1:
        raise ValueError("n_sims must be positive")
    names = [p.player for p in players]
    if len(set(names)) != len(names):
        raise ValueError("duplicate player names")
    for p in players:
        if p.team not in ctx.teams():
            raise ValueError(f"{p.player}: team {p.team!r} not in game {ctx.home} vs {ctx.away}")
    players = redistribute(players, ctx.teammates_out)
    vacated = sorted(ctx.teammates_out & set(names))

    g = _rng(seed, "game", ctx.event_id)
    margin_home = g.normal(-ctx.spread_home, MARGIN_SD, n_sims)
    pace = np.exp(g.normal(0.0, PACE_SD, n_sims)) if volume_noise else np.ones(n_sims)
    pass_att_f, ypt_f = wind_factors(ctx)

    rush_att, dropbacks, targets = {}, {}, {}
    for team, sign in ((ctx.home, 1.0), (ctx.away, -1.0)):
        noise = np.exp(g.normal(0.0, TEAM_VOLUME_SD, n_sims)) if volume_noise else np.ones(n_sims)
        plays = team_plays(ctx.total) * pace * noise
        margin = sign * margin_home if volume_noise else np.full(n_sims, -sign * ctx.spread_home)
        ra = plays * rush_share(margin)
        db = plays - ra
        lost = db * (1.0 - pass_att_f)
        rush_att[team], dropbacks[team] = ra + lost, db - lost
        targets[team] = dropbacks[team] * TARGETS_PER_DROPBACK

    matrix: dict[tuple[str, str], np.ndarray] = {}
    projections: dict[tuple[str, str], Projection] = {}
    for p in players:
        r = _rng(seed, "player", p.team, p.player)
        active = r.random(n_sims) < p.p_active
        ypc, ypt, catch = efficiency(p.position, p.ypc_obs, p.ypc_n, p.ypt_obs, p.ypt_n, p.catch_rate)
        ol = max(OL_PENALTY_FLOOR, 1.0 - OL_PENALTY_PER_INJURY * ctx.ol_injuries(p.team))
        ypc_eff = ypc * ctx.rush_def_adj(p.team) * ol
        ypt_eff = ypt * ctx.pass_def_adj(p.team) * ypt_f
        catch = float(np.clip(catch, 0.05, 0.98))

        carries = np.where(active, _counts(r, p.carry_share * rush_att[p.team], carry_dispersion), 0)
        tgts = np.where(active, _counts(r, p.target_share * targets[p.team], target_dispersion), 0)
        recs = r.binomial(tgts, catch)
        rush_yds = _sum_gains(carries, _rush_gains(r, int(carries.sum()), ypc_eff))
        rec_yds = _sum_gains(recs, _rec_gains(r, int(recs.sum()), ypt_eff / catch))

        cols = {
            "rush_att": carries.astype(float), "rush_yds": rush_yds, "receptions": recs.astype(float),
            "rec_yds": rec_yds, "rush_rec_yds": rush_yds + rec_yds,
        }
        stamps = tuple(p.stamps) + tuple(ctx.stamps)
        n_act = int(active.sum())
        opp = Opportunity(
            projected_carries=float(carries[active].mean()) if n_act else 0.0,
            p_at_least_one_carry=float((carries >= 1).mean()),
            snap_share_l3=p.snap_share_l3,
            role_change_confirmed=p.role_change_confirmed,
            role_change_pending=p.role_change_pending,
            role_note=p.role_note,
            projected_routes=float(p.route_participation * dropbacks[p.team].mean()),
            target_share=p.target_share,
            stamps=stamps,
        )
        notes = []
        if pass_att_f < 1.0:
            notes.append(f"wind {ctx.wind_mph:.0f} mph: pass attempts x{pass_att_f}, yards/target x{ypt_f}")
        if vacated:
            notes.append("work redistributed from OUT: " + ", ".join(vacated))
        for s, x in cols.items():
            matrix[(p.player, s)] = x
            projections[(p.player, s)] = Projection(
                league=League.NFL, player=p.player, stat=s, model_version=MODEL_VERSION,
                p_active=float(p.p_active), opportunity=opp, samples=x, p_zero=float((x == 0).mean()),
                mean=float(x.mean()), stamps=stamps, notes=tuple(notes),
            )
    return GameSim(ctx=ctx, n_sims=n_sims, margin_home=margin_home, team_rush_att=rush_att,
                   team_dropbacks=dropbacks, matrix=matrix, projections=projections)


def simulate_game(ctx: NflGameContext, players: Iterable[NflPlayerInputs], n_sims: int = 20000,
                  seed: int = 0, **kw) -> dict[tuple[str, str], Projection]:
    """Projections keyed by (player, stat). See `simulate_joint` for the per-sim matrix."""
    return simulate_joint(ctx, players, n_sims=n_sims, seed=seed, **kw).projections
