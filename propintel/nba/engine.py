"""NBA game simulator (spec §4). Separate from the NFL engine by design (spec §1).

Per simulation:
  plays   ~ Bernoulli(p_plays)
  minutes ~ truncated normal around the player's target minutes (model minutes, blended
            with market-implied minutes, blowout-adjusted, rescaled so the players who
            play in that sim fill 240 with a 40-min cap, 42 in overtime-risk spots);
            the noisy draws are re-filled to 240 so every sim's team minutes sum to 240.
  stat    = per-minute rate (EW, shrunk to season/career) x usage change x clamped
            adjustments (pace, opponent defense by position, rest; product in [0.75, 1.25])
            x minutes, drawn from negative-binomial marginals tied together by a
            Gaussian copula. Combos (PRA, PR, PA, RA) are sums of the same correlated draws.
Samples are unconditional: 0 in sims where the player does not play.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Mapping, Sequence

import numpy as np
from scipy.special import ndtr, ndtri

from propintel.core.types import FeedStamp, League, Opportunity, Projection
from propintel.nba import adjust, copula, minutes as mins, rates, usage as usage_mod

MODEL_VERSION = "nba-sim-1"
BASE_STATS = ("pts", "reb", "ast", "fg3m")
COMBOS = {"pra": ("pts", "reb", "ast"), "pr": ("pts", "reb"), "pa": ("pts", "ast"), "ra": ("reb", "ast")}
NBA_SIM_STATS = BASE_STATS + tuple(COMBOS)
USAGE_STATS = ("pts", "ast", "fg3m")  # stats scaled by a usage change; rebounds are not
# Negative-binomial size per stat (variance = mu + mu^2 / r). Minutes noise adds more on top.
DISPERSION = {"pts": 30.0, "reb": 40.0, "ast": 30.0, "fg3m": 30.0}
# Within-player residual correlation (pts, reb, ast, fg3m) after conditioning on minutes.
DEFAULT_STAT_CORR = np.array([
    [1.00, 0.15, 0.20, 0.60],
    [0.15, 1.00, 0.10, -0.05],
    [0.20, 0.10, 1.00, 0.10],
    [0.60, -0.05, 0.10, 1.00],
])
MINUTES_SD_FRAC = 0.15  # default minutes noise: 15% of target
MIN_MINUTES_IF_PLAYS = 0.5


@dataclass(frozen=True)
class NbaPlayerInputs:
    player: str
    team: str
    position: str
    starter: bool
    p_active: float  # injury-status probability of being active
    recent_minutes: float  # stage-2 model minutes given plays
    ew_rates: Mapping[str, float]  # EW per-minute rates
    ew_minutes: float  # EW minutes behind those rates (sample size for shrinkage)
    season_rates: Mapping[str, float] = field(default_factory=dict)
    career_rates: Mapping[str, float] = field(default_factory=dict)
    usage: float = 0.2
    p_plays: float | None = None  # stage-1 classifier P(plays); defaults to p_active, capped by it
    minutes_sd: float | None = None
    points_line: float | None = None  # market points line, for market-implied minutes
    pts_per_min_at_usage: float | None = None
    stamps: tuple[FeedStamp, ...] = ()


@dataclass(frozen=True)
class NbaGameContext:
    event_id: str
    home: str
    away: str
    spread_home: float  # negative = home favoured
    total: float
    home_b2b: bool = False
    away_b2b: bool = False
    home_rest_days: int | None = 1
    away_rest_days: int | None = 1
    # team -> position -> stat -> multiplier faced by that team's players
    opp_position_defense: Mapping[str, Mapping[str, Mapping[str, float]]] = field(default_factory=dict)
    players_out: tuple[str, ...] = ()
    overtime_risk: bool = False
    stamps: tuple[FeedStamp, ...] = ()
    league_avg_total: float = adjust.LEAGUE_AVG_TOTAL
    market_minutes_weight: float = mins.DEFAULT_MARKET_WEIGHT
    k_season: float = rates.DEFAULT_K_SEASON
    k_career: float = rates.DEFAULT_K_CAREER

    def spread_for(self, team: str) -> float:
        return self.spread_home if team == self.home else -self.spread_home

    def b2b(self, team: str) -> bool:
        return self.home_b2b if team == self.home else self.away_b2b

    def rest(self, team: str) -> int | None:
        return self.home_rest_days if team == self.home else self.away_rest_days


@dataclass
class GameSim:
    """Aligned per-sim matrices (row = sim, column = player) for pricing same-game parlays."""

    ctx: NbaGameContext
    players: list[NbaPlayerInputs]
    plays: np.ndarray  # (n, P) bool
    minutes: np.ndarray  # (n, P)
    values: dict[str, np.ndarray]  # stat -> (n, P)
    usage: dict[str, float]
    projections: dict[tuple[str, str], Projection]

    def index(self, player: str) -> int:
        for i, p in enumerate(self.players):
            if p.player == player:
                return i
        raise KeyError(player)

    def matrix(self, legs: Sequence[tuple[str, str]]) -> np.ndarray:
        return np.column_stack([self.values[st][:, self.index(pl)] for pl, st in legs])

    def joint_prob(self, legs: Sequence[tuple[str, str, str, float]]) -> float:
        hit = np.ones(self.plays.shape[0], bool)
        for pl, st, side, line in legs:
            v = self.values[st][:, self.index(pl)]
            hit &= (v > line) if side == "over" else (v < line)
        return float(hit.mean())


def _validate(ctx: NbaGameContext, players: Sequence[NbaPlayerInputs]) -> None:
    names = [p.player for p in players]
    if len(set(names)) != len(names):
        raise ValueError("duplicate player in inputs")
    for p in players:
        if p.team not in (ctx.home, ctx.away):
            raise ValueError(f"{p.player}: team {p.team!r} is not in {ctx.home} vs {ctx.away}")
        if not 0.0 <= p.p_active <= 1.0:
            raise ValueError(f"{p.player}: p_active must be in [0, 1]")
    if ctx.market_minutes_weight < 0 or ctx.market_minutes_weight > 1:
        raise ValueError("market_minutes_weight must be in [0, 1]")


def _effective_usage(ctx: NbaGameContext, players: Sequence[NbaPlayerInputs]) -> dict[str, float]:
    u = {p.player: p.usage for p in players}
    out = set(ctx.players_out)
    for name in ctx.players_out:
        sitter = next((p for p in players if p.player == name), None)
        if sitter is None:
            continue
        mates = [usage_mod.UsageEntry(p.player, p.position, u[p.player]) for p in players
                 if p.team == sitter.team and p.player not in out]
        new = usage_mod.redistribute_usage(usage_mod.UsageEntry(name, sitter.position, u[name]), mates)
        u.update(new)
    return u


def _trunc_normal(u: np.ndarray, loc: np.ndarray, sd: np.ndarray, lo: float, hi: float) -> np.ndarray:
    a, b = ndtr((lo - loc) / sd), ndtr((hi - loc) / sd)
    p = np.clip(a + u * (b - a), 1e-12, 1 - 1e-12)
    return np.clip(loc + sd * ndtri(p), lo, hi)


def run_game_sim(ctx: NbaGameContext, players: Sequence[NbaPlayerInputs], n_sims: int = 20000, seed: int = 0,
                 residual_corr: np.ndarray | None = None) -> GameSim:
    players = list(players)
    _validate(ctx, players)
    rng = np.random.default_rng(seed)
    P = len(players)
    cap = mins.MINUTES_CAP_OT if ctx.overtime_risk else mins.MINUTES_CAP
    out = set(ctx.players_out)
    eff_usage = _effective_usage(ctx, players)
    notes: dict[str, list[str]] = {p.player: [] for p in players}

    p_plays = np.array([0.0 if p.player in out else
                        min(p.p_active, p.p_plays if p.p_plays is not None else p.p_active) for p in players])

    # ---- target minutes given plays, per team
    target = np.zeros(P)
    blowout = abs(ctx.spread_home) >= mins.BLOWOUT_SPREAD
    for team in (ctx.home, ctx.away):
        idx = [i for i, p in enumerate(players) if p.team == team and p_plays[i] > 0]
        if not idx:
            continue
        m: dict[str, float] = {}
        for i in idx:
            p = players[i]
            base = p.recent_minutes
            if p.points_line is not None and p.pts_per_min_at_usage is not None:
                mkt = mins.market_implied_minutes(p.points_line, eff_usage[p.player], p.pts_per_min_at_usage)
                base = mins.blend_minutes(base, mkt, ctx.market_minutes_weight)
                notes[p.player].append(f"minutes blended with market-implied {mkt:.1f} (w={ctx.market_minutes_weight:g})")
            m[p.player] = base
        if blowout:
            m = mins.blowout_adjust(m, {players[i].player for i in idx if players[i].starter}, ctx.spread_home)
            for i in idx:
                notes[players[i].player].append(
                    f"blowout: |spread| {abs(ctx.spread_home):g} >= {mins.BLOWOUT_SPREAD}, "
                    f"starters -{mins.BLOWOUT_STARTER_CUT:.0%} minutes to bench")
        filled = mins.water_fill(np.array([[m[players[i].player] for i in idx]]), cap)[0]
        target[idx] = filled

    # ---- per-sim plays and minutes (teams refilled to 240 among those who play)
    plays = rng.random((n_sims, P)) < p_plays
    # A team must field enough players to fill 240 minutes under the cap. In the rare sim
    # where too few are drawn to play, the missing players with the highest P(plays) play.
    need = int(np.ceil(mins.TEAM_MINUTES / cap - 1e-9))
    for team in (ctx.home, ctx.away):
        idx = np.array([i for i, p in enumerate(players) if p.team == team and p_plays[i] > 0])
        if len(idx) < need:
            continue
        order = idx[np.argsort(-p_plays[idx], kind="stable")]
        for s in np.nonzero(plays[:, idx].sum(axis=1) < need)[0]:
            for i in order:
                if plays[s, idx].sum() >= need:
                    break
                plays[s, i] = True
    u_min = rng.random((n_sims, P))
    minutes = np.zeros((n_sims, P))
    for team in (ctx.home, ctx.away):
        idx = [i for i, p in enumerate(players) if p.team == team]
        if not idx:
            continue
        T = mins.water_fill(target[idx][None, :] * plays[:, idx], cap)
        sd = np.array([players[i].minutes_sd if players[i].minutes_sd else 0.0 for i in idx])
        sd = np.where(sd > 0, sd, np.maximum(MINUTES_SD_FRAC * T, 1.0))
        noisy = _trunc_normal(u_min[:, idx], np.maximum(T, MIN_MINUTES_IF_PLAYS), sd, MIN_MINUTES_IF_PLAYS, cap)
        noisy = np.where(plays[:, idx], noisy, 0.0)
        minutes[:, idx] = mins.water_fill(noisy, cap)

    # ---- per-minute rates x usage x clamped adjustments
    rate = np.zeros((P, len(BASE_STATS)))
    for i, p in enumerate(players):
        pace = adjust.pace_factor(ctx.total, ctx.spread_for(p.team), ctx.league_avg_total)
        rest = adjust.rest_factor(ctx.rest(p.team), ctx.b2b(p.team))
        umult = eff_usage[p.player] / p.usage if p.usage > 0 else 1.0
        if abs(umult - 1) > 1e-12:
            notes[p.player].append(f"usage {p.usage:.3f} -> {eff_usage[p.player]:.3f} (teammate out)")
        for k, st in enumerate(BASE_STATS):
            ew = p.ew_rates.get(st, p.season_rates.get(st, 0.0))
            r = rates.shrink_rate(ew, p.ew_minutes, p.season_rates.get(st), p.career_rates.get(st),
                                  ctx.k_season, ctx.k_career)
            dfn = adjust.defense_factor(ctx.opp_position_defense.get(p.team), p.position, st)
            raw = pace * dfn * rest
            adj = adjust.combine_adjustments([pace, dfn, rest])
            if abs(adj - raw) > 1e-12:
                notes[p.player].append(f"{st} adjustment {raw:.2f} clamped to {adj:.2f}")
            rate[i, k] = r * adj * (umult if st in USAGE_STATS else 1.0)

    # ---- correlated stat draws (Gaussian copula, NB marginals)
    nb = len(BASE_STATS)
    corr = DEFAULT_STAT_CORR if residual_corr is None else np.asarray(residual_corr, float)
    if corr.shape == (nb, nb):
        U = copula.sample_uniforms(corr, n_sims * P, rng).reshape(n_sims, P, nb)
    elif corr.shape == (nb * P, nb * P):
        U = copula.sample_uniforms(corr, n_sims, rng).reshape(n_sims, P, nb)
    else:
        raise ValueError(f"residual_corr must be {nb}x{nb} or {nb * P}x{nb * P}")
    values: dict[str, np.ndarray] = {}
    for k, st in enumerate(BASE_STATS):
        mu = minutes * rate[:, k][None, :]
        values[st] = np.where(plays, copula.nb_ppf(U[:, :, k], mu, DISPERSION[st]), 0.0)
    for c, parts in COMBOS.items():
        values[c] = sum(values[s] for s in parts)

    # ---- projections
    projections: dict[tuple[str, str], Projection] = {}
    for i, p in enumerate(players):
        pm = plays[:, i]
        proj_min = float(minutes[pm, i].mean()) if pm.any() else 0.0
        stamps = tuple(ctx.stamps) + tuple(p.stamps)
        opp = Opportunity(projected_minutes=proj_min, p_plays=float(p_plays[i]), stamps=stamps)
        p_act = 0.0 if p.player in out else float(p.p_active)
        for st in NBA_SIM_STATS:
            s = values[st][:, i].astype(float)
            projections[(p.player, st)] = Projection(
                league=League.NBA, player=p.player, stat=st, model_version=MODEL_VERSION, p_active=p_act,
                opportunity=opp, samples=s, p_zero=float((s == 0).mean()), mean=float(s.mean()),
                stamps=stamps, notes=tuple(notes[p.player]))
    return GameSim(ctx=ctx, players=players, plays=plays, minutes=minutes, values=values,
                   usage=eff_usage, projections=projections)


def simulate_game(ctx: NbaGameContext, players: Sequence[NbaPlayerInputs], n_sims: int = 20000, seed: int = 0,
                  residual_corr: np.ndarray | None = None) -> dict[tuple[str, str], Projection]:
    return run_game_sim(ctx, players, n_sims=n_sims, seed=seed, residual_corr=residual_corr).projections
