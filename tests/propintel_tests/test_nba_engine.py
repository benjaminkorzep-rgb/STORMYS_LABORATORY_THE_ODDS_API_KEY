"""NBA engine (spec §4). Written before propintel/nba/* (spec: tests before code).

Covers: two-stage minutes (DNP-aware plays classifier + minutes regressor trained on
played games only), 240-minute rotation rescale with caps, blowout adjustment, market
minutes blend, usage redistribution 60/40 (+ learnable split), EW rates with Bayesian
shrinkage, ±25% clamp on combined adjustments, Gaussian copula, and the full game sim.
"""
from __future__ import annotations

import pathlib
import re
from datetime import timedelta

import numpy as np
import pytest

from propintel.core.types import League, Status
from propintel.gates.config import GateConfig
from propintel.gates.pipeline import Mode, evaluate
from propintel.nba import adjust, copula, minutes, rates, usage
from propintel.nba.engine import (
    MODEL_VERSION,
    NBA_SIM_STATS,
    GameSim,
    NbaGameContext,
    NbaPlayerInputs,
    run_game_sim,
    simulate_game,
)

from .conftest import T0, quote, stamp

NBA_DIR = pathlib.Path(__file__).resolve().parents[2] / "propintel" / "nba"


# --------------------------------------------------------------------------- minutes: stage 1
def _game_log():
    """Two players on one team, 10 team games. A sat out games 3, 6 and 9 (no box-score row)."""
    rows = []
    for g in range(10):
        rows.append(dict(player="B", team="T", game=f"g{g}", minutes=34.0, p_active_prior=1.0,
                         recent_minutes=34.0, rest_days=1, b2b=0, games_missed=0))
        if g not in (3, 6, 9):
            rows.append(dict(player="A", team="T", game=f"g{g}", minutes=24.0, p_active_prior=0.6,
                             recent_minutes=22.0, rest_days=1, b2b=0, games_missed=1))
    return rows


def test_add_dnp_rows_inserts_zero_minute_rows():
    rows = minutes.add_dnp_rows(_game_log())
    a = [r for r in rows if r["player"] == "A"]
    assert len(a) == 10
    dnp = sorted(r["game"] for r in a if r["minutes"] == 0)
    assert dnp == ["g3", "g6", "g9"]
    assert all(r["played"] is False and r["synthetic_dnp"] for r in a if r["minutes"] == 0)
    assert all(r["played"] is True for r in rows if r["minutes"] > 0)
    assert len([r for r in rows if r["player"] == "B"]) == 10  # nothing invented for B


def test_dnp_rows_remove_survivor_bias_from_plays_classifier():
    biased = minutes.PlaysClassifier().fit_rows(_game_log())
    fixed = minutes.PlaysClassifier().fit_rows(minutes.add_dnp_rows(_game_log()))
    a_feat = dict(p_active_prior=0.6, recent_minutes=22.0, rest_days=1, b2b=0, games_missed=1)
    p_biased = biased.predict_rows([a_feat])[0]
    p_fixed = fixed.predict_rows([a_feat])[0]
    assert p_biased > 0.95  # trained only on games he played: thinks he always plays
    assert p_fixed < 0.85  # 7 of 10 -> well below 1
    assert abs(p_fixed - 0.7) < 0.12
    b_feat = dict(p_active_prior=1.0, recent_minutes=34.0, rest_days=1, b2b=0, games_missed=0)
    assert fixed.predict_rows([b_feat])[0] > p_fixed


def test_plays_classifier_is_l2_logistic_and_learns_direction():
    rng = np.random.default_rng(3)
    n = 3000
    X = np.column_stack([rng.uniform(0.2, 1.0, n), rng.uniform(5, 36, n), rng.integers(0, 4, n),
                         rng.integers(0, 2, n), rng.integers(0, 5, n)]).astype(float)
    logit = -2.0 + 5.0 * X[:, 0] - 0.4 * X[:, 4]
    y = rng.random(n) < 1 / (1 + np.exp(-logit))
    clf = minutes.PlaysClassifier(l2=1.0).fit(X, y)
    p = clf.predict_proba(X)
    assert np.all((p > 0) & (p < 1))
    hi, lo = X.copy()[:1], X.copy()[:1]
    hi[0, 0], lo[0, 0] = 1.0, 0.3
    assert clf.predict_proba(hi)[0] > clf.predict_proba(lo)[0]
    # strong L2 shrinks coefficients toward 0
    tight = minutes.PlaysClassifier(l2=1e5).fit(X, y)
    assert np.abs(tight.coef_).sum() < np.abs(clf.coef_).sum()


# --------------------------------------------------------------------------- minutes: stage 2
def test_minutes_regressor_refuses_zero_minute_rows():
    X = np.array([[30.0, 1.0], [20.0, 0.0], [25.0, 1.0]])
    with pytest.raises(ValueError, match="minutes > 0"):
        minutes.MinutesRegressor().fit(X, np.array([31.0, 0.0, 26.0]))
    with pytest.raises(ValueError):
        minutes.MinutesRegressor().fit_rows(minutes.add_dnp_rows(_game_log()))


def test_minutes_regressor_fits_played_games():
    rng = np.random.default_rng(1)
    n = 500
    recent = rng.uniform(10, 38, n)
    starter = rng.integers(0, 2, n)
    y = 2.0 + 0.9 * recent + 1.5 * starter + rng.normal(0, 1.0, n)
    reg = minutes.MinutesRegressor(alpha=1e-3).fit(np.column_stack([recent, starter]), y)
    pred = reg.predict(np.array([[30.0, 1.0], [12.0, 0.0]]))
    assert abs(pred[0] - (2 + 27 + 1.5)) < 0.6
    assert abs(pred[1] - (2 + 10.8)) < 0.6
    played_only = [r for r in minutes.add_dnp_rows(_game_log()) if r["minutes"] > 0]
    minutes.MinutesRegressor().fit_rows(played_only)  # row helper works on played games


# --------------------------------------------------------------------------- rotation
def _team_minutes():
    return {"s1": 36, "s2": 35, "s3": 33, "s4": 31, "s5": 30, "b1": 22, "b2": 18, "b3": 14, "b4": 8, "dnp": 0}


@pytest.mark.parametrize("ot,cap", [(False, 40.0), (True, 42.0)])
def test_rescale_rotation_sums_to_240_with_cap(ot, cap):
    m = {"star": 44, "s2": 39, "s3": 38, "s4": 34, "s5": 33, "b1": 20, "b2": 15, "b3": 9}
    out = minutes.rescale_rotation(m, overtime_risk=ot)
    assert sum(out.values()) == pytest.approx(240.0, abs=1e-6)
    assert max(out.values()) <= cap + 1e-9
    assert out["star"] == pytest.approx(cap)
    # overflow went to uncapped players, proportionally
    assert out["b1"] / out["b2"] == pytest.approx(20 / 15, rel=1e-9)


def test_rescale_rotation_scales_down_and_keeps_zero():
    out = minutes.rescale_rotation({**_team_minutes(), "b5": 30})
    assert sum(out.values()) == pytest.approx(240.0)
    assert out["dnp"] == 0
    assert max(out.values()) <= 40


def test_rescale_rotation_raises_when_impossible():
    with pytest.raises(ValueError):
        minutes.rescale_rotation({"a": 30, "b": 30, "c": 30, "d": 30, "e": 30})  # 5 x 40 < 240


def test_blowout_cuts_starters_and_feeds_bench():
    m = _team_minutes()
    starters = {"s1", "s2", "s3", "s4", "s5"}
    out = minutes.blowout_adjust(m, starters, spread=-16.5)
    assert sum(out.values()) == pytest.approx(sum(m.values()))
    for s in starters:
        assert out[s] == pytest.approx(m[s] * (1 - minutes.BLOWOUT_STARTER_CUT))
    for b in ("b1", "b2", "b3", "b4"):
        assert out[b] > m[b]
    assert out["dnp"] == 0
    assert minutes.blowout_adjust(m, starters, spread=9.5) == m  # below threshold: untouched
    assert minutes.BLOWOUT_STARTER_CUT == pytest.approx(0.08)
    assert minutes.BLOWOUT_SPREAD == 15


def test_market_implied_minutes_and_blend():
    # 20.5 points at 3.2 pts/min per unit usage and 25% usage -> 0.8 ppm -> 25.6 min
    assert minutes.market_implied_minutes(20.5, 0.25, 3.2) == pytest.approx(25.625)
    assert minutes.market_implied_minutes(20.5, 0.25, lambda u: 0.8) == pytest.approx(25.625)
    assert minutes.DEFAULT_MARKET_WEIGHT == pytest.approx(0.3)
    assert minutes.blend_minutes(30.0, 20.0) == pytest.approx(27.0)
    assert minutes.blend_minutes(30.0, 20.0, w=0.5) == pytest.approx(25.0)
    assert minutes.blend_minutes(30.0, None) == 30.0
    with pytest.raises(ValueError):
        minutes.blend_minutes(30.0, 20.0, w=1.5)


# --------------------------------------------------------------------------- usage
def _roster_usage():
    return [
        usage.UsageEntry("pg", "PG", 0.30),
        usage.UsageEntry("sg", "SG", 0.20),
        usage.UsageEntry("sf", "SF", 0.20),
        usage.UsageEntry("pf", "PF", 0.15),
        usage.UsageEntry("c", "C", 0.15),
    ]


def test_redistribute_usage_sixty_forty():
    ros = _roster_usage()
    sitting, mates = ros[0], ros[1:]
    out = usage.redistribute_usage(sitting, mates)
    S = 0.30
    # same position group (guards): only sg -> 60% of S; 40% split over all mates by usage (total 0.70)
    assert out["sg"] == pytest.approx(0.20 + 0.6 * S + 0.4 * S * 0.20 / 0.70)
    assert out["sf"] == pytest.approx(0.20 + 0.4 * S * 0.20 / 0.70)
    assert out["c"] == pytest.approx(0.15 + 0.4 * S * 0.15 / 0.70)
    assert sum(out.values()) == pytest.approx(1.0)  # usage conserved
    assert all(out[m.player] > m.usage for m in mates)  # everyone rises
    assert out["sg"] - 0.20 > out["sf"] - 0.20  # same position gains more


def test_redistribute_usage_no_same_position_goes_to_everyone():
    out = usage.redistribute_usage(usage.UsageEntry("c", "C", 0.2),
                                   [usage.UsageEntry("pg", "PG", 0.5), usage.UsageEntry("sf", "SF", 0.3)])
    assert out["pg"] == pytest.approx(0.5 + 0.2 * 0.5 / 0.8)
    assert sum(out.values()) == pytest.approx(1.0)


def test_fit_split_recovers_weight_from_on_off_data():
    rng = np.random.default_rng(7)
    true_w = 0.6
    obs = []
    for _ in range(200):
        ros = [usage.UsageEntry(f"p{i}", pos, float(u)) for i, (pos, u) in
               enumerate(zip(["PG", "SG", "SF", "PF", "C", "PG"], rng.dirichlet(np.ones(6) * 4)))]
        s = int(rng.integers(0, 6))
        sitting, mates = ros[s], [r for j, r in enumerate(ros) if j != s]
        truth = usage.redistribute_usage(sitting, mates, positional_weight=true_w)
        observed = {k: v + rng.normal(0, 0.004) for k, v in truth.items()}
        obs.append(usage.OnOffObservation(sitting, tuple(mates), observed))
    w = usage.fit_split(obs)
    assert abs(w - true_w) < 0.05


# --------------------------------------------------------------------------- rates
def test_ew_rate_weights_recent_games_more():
    pts = [10, 10, 10, 30]
    mins = [30, 30, 30, 30]
    r_short, eff_short = rates.ew_rate(pts, mins, half_life=1.0)
    r_long, eff_long = rates.ew_rate(pts, mins, half_life=50.0)
    assert r_short > r_long > 10 / 30
    assert eff_short < eff_long <= 120


def test_two_game_hot_streak_is_pulled_to_prior():
    ew, eff = rates.ew_rate([36, 34], [32, 31], half_life=10.0)  # ~1.1 pts/min over 2 games
    shrunk = rates.shrink_rate(ew, eff, season_rate=0.55, career_rate=0.50, k_season=300, k_career=300)
    assert ew > 1.0
    prior = (0.55 + 0.50) / 2
    assert shrunk - prior < 0.2 * (ew - prior)  # most of the streak is discounted
    assert shrunk > prior
    # with a big sample the observed rate dominates
    big = rates.shrink_rate(0.9, 3000, season_rate=0.55, career_rate=0.50, k_season=300, k_career=300)
    assert big > 0.8
    # missing career prior is skipped, not treated as zero
    assert rates.shrink_rate(0.9, 0.0, season_rate=0.6, career_rate=None, k_season=300, k_career=300) == \
        pytest.approx(0.6)


# --------------------------------------------------------------------------- adjustments
def test_combine_adjustments_clamped_to_25_percent():
    assert adjust.combine_adjustments([1.6]) == pytest.approx(1.25)
    assert adjust.combine_adjustments([1.25, 1.28]) == pytest.approx(1.25)  # product 1.6
    assert adjust.combine_adjustments([0.5, 0.9]) == pytest.approx(0.75)
    assert adjust.combine_adjustments([1.05, 0.98, 1.02]) == pytest.approx(1.05 * 0.98 * 1.02)
    assert adjust.combine_adjustments([]) == 1.0
    with pytest.raises(ValueError):
        adjust.combine_adjustments([1.1, -0.2])


def test_component_adjustments():
    assert adjust.pace_factor(240.0, 0.0, league_avg_total=228.0) > 1.0
    assert adjust.pace_factor(228.0, 0.0, league_avg_total=228.0) == pytest.approx(1.0)
    fav = adjust.pace_factor(228.0, -8.0, league_avg_total=228.0)
    dog = adjust.pace_factor(228.0, 8.0, league_avg_total=228.0)
    assert fav > 1.0 > dog
    assert adjust.rest_factor(0, b2b=True) < 1.0 <= adjust.rest_factor(2, b2b=False)
    d = {"C": {"reb": 1.1}}
    assert adjust.defense_factor(d, "C", "reb") == pytest.approx(1.1)
    assert adjust.defense_factor(d, "PG", "reb") == 1.0


# --------------------------------------------------------------------------- copula
def test_fit_correlation_recovers_known_correlation():
    rng = np.random.default_rng(11)
    rho = 0.6
    z = rng.multivariate_normal([0, 0], [[1, rho], [rho, 1]], size=20000)
    x = np.column_stack([np.exp(z[:, 0]), z[:, 1] ** 3])  # monotone marginal transforms
    c = copula.fit_correlation(x)
    assert c.shape == (2, 2)
    assert c[0, 0] == pytest.approx(1.0) and c[1, 1] == pytest.approx(1.0)
    assert abs(c[0, 1] - rho) < 0.05


def test_copula_positive_correlation_raises_pra_variance():
    from scipy import stats

    margs = [stats.poisson(22).ppf, stats.poisson(8).ppf, stats.poisson(6).ppf]
    corr = np.array([[1, 0.5, 0.5], [0.5, 1, 0.5], [0.5, 0.5, 1.0]])
    rng = np.random.default_rng(5)
    s = copula.sample(corr, margs, 40000, rng)
    assert s.shape == (40000, 3)
    assert s[:, 0].mean() == pytest.approx(22, abs=0.2)
    indep_var = 22 + 8 + 6
    assert s.sum(axis=1).var() > 1.3 * indep_var
    s0 = copula.sample(np.eye(3), margs, 40000, np.random.default_rng(5))
    assert s0.sum(axis=1).var() == pytest.approx(indep_var, rel=0.05)


def test_copula_sample_is_seeded():
    from scipy import stats

    margs = [stats.poisson(10).ppf, stats.poisson(4).ppf]
    c = np.array([[1, 0.3], [0.3, 1]])
    a = copula.sample(c, margs, 1000, np.random.default_rng(9))
    b = copula.sample(c, margs, 1000, np.random.default_rng(9))
    assert np.array_equal(a, b)


# --------------------------------------------------------------------------- engine
POS = ["PG", "SG", "SF", "PF", "C", "PG", "SF", "C", "SG"]
MINS = [35, 34, 33, 31, 30, 22, 20, 18, 15]


def _team(team, prefix, out=()):
    ps = []
    for i, (pos, m) in enumerate(zip(POS, MINS)):
        starter = i < 5
        name = f"{prefix}{i}"
        ps.append(NbaPlayerInputs(
            player=name, team=team, position=pos, starter=starter,
            p_active=0.0 if name in out else (0.98 if starter else 0.97),
            recent_minutes=float(m),
            ew_rates={"pts": 0.55 if starter else 0.40, "reb": 0.20, "ast": 0.12, "fg3m": 0.06},
            ew_minutes=400.0,
            season_rates={"pts": 0.52 if starter else 0.38, "reb": 0.19, "ast": 0.11, "fg3m": 0.055},
            career_rates={"pts": 0.50, "reb": 0.19, "ast": 0.11, "fg3m": 0.05},
            usage=0.24 if starter else 0.17,
            stamps=(stamp(T0, "injury-report"),),
        ))
    return ps


def _ctx(spread=-4.0, total=226.0, out=(), ot=False, **kw):
    return NbaGameContext(event_id="nba1", home="HOM", away="AWY", spread_home=spread, total=total,
                          players_out=tuple(out), overtime_risk=ot, stamps=(stamp(T0, "the-odds-api:v4"),), **kw)


def _players(out=()):
    return _team("HOM", "h", out) + _team("AWY", "a", out)


def test_simulate_game_returns_all_stats_for_all_players():
    proj = simulate_game(_ctx(), _players(), n_sims=4000, seed=0)
    assert set(NBA_SIM_STATS) == {"pts", "reb", "ast", "fg3m", "pra", "pr", "pa", "ra"}
    assert len(proj) == 18 * 8
    p = proj[("h0", "pts")]
    assert p.league is League.NBA and p.model_version == MODEL_VERSION == "nba-sim-1"
    assert p.samples.shape == (4000,)
    assert 10 < p.mean < 30
    assert p.opportunity.p_plays == pytest.approx(0.98)
    assert p.opportunity.projected_minutes > 28
    assert any(s.source == "injury-report" for s in p.stamps)
    assert any(s.source == "the-odds-api:v4" for s in p.stamps)


def test_simulated_team_minutes_sum_to_240_and_respect_cap():
    sim = run_game_sim(_ctx(), _players(), n_sims=3000, seed=1)
    for team in ("HOM", "AWY"):
        cols = [i for i, pl in enumerate(sim.players) if pl.team == team]
        tot = sim.minutes[:, cols].sum(axis=1)
        assert np.allclose(tot, 240.0, atol=1e-6)
    assert sim.minutes.max() <= 40.0 + 1e-9
    sim_ot = run_game_sim(_ctx(ot=True), _players(), n_sims=3000, seed=1)
    assert sim_ot.minutes.max() <= 42.0 + 1e-9
    assert sim_ot.minutes.max() > 40.0


def test_samples_unconditional_zero_when_not_playing():
    ps = _players()
    ps[0] = NbaPlayerInputs(**{**ps[0].__dict__, "p_active": 0.5})
    sim = run_game_sim(_ctx(), ps, n_sims=4000, seed=2)
    j = sim.index("h0")
    assert np.all(sim.minutes[~sim.plays[:, j], j] == 0)
    for st in NBA_SIM_STATS:
        assert np.all(sim.values[st][~sim.plays[:, j], j] == 0)
    p = sim.projections[("h0", "pts")]
    assert p.p_zero >= 0.45
    assert p.opportunity.p_plays == pytest.approx(0.5)
    # projected minutes is conditional on playing
    assert p.opportunity.projected_minutes == pytest.approx(sim.minutes[sim.plays[:, j], j].mean())
    assert p.opportunity.projected_minutes > 28


def test_combos_are_sums_of_correlated_draws():
    sim = run_game_sim(_ctx(), _players(), n_sims=4000, seed=3)
    v = sim.values
    assert np.array_equal(v["pra"], v["pts"] + v["reb"] + v["ast"])
    assert np.array_equal(v["pr"], v["pts"] + v["reb"])
    assert np.array_equal(v["pa"], v["pts"] + v["ast"])
    assert np.array_equal(v["ra"], v["reb"] + v["ast"])
    j = sim.index("h0")
    pts, reb, ast = v["pts"][:, j], v["reb"][:, j], v["ast"][:, j]
    assert np.corrcoef(pts, reb)[0, 1] > 0.1  # shared minutes + residual copula
    indep = pts.var() + reb.var() + ast.var()
    assert v["pra"][:, j].var() > indep


def test_residual_corr_controls_joint_draws():
    base = run_game_sim(_ctx(), _players(), n_sims=6000, seed=4, residual_corr=np.eye(4))
    strong = run_game_sim(_ctx(), _players(), n_sims=6000, seed=4,
                          residual_corr=np.full((4, 4), 0.7) + 0.3 * np.eye(4))
    j = base.index("h0")
    assert strong.values["pra"][:, j].var() > base.values["pra"][:, j].var()


def test_deterministic_with_seed():
    a = simulate_game(_ctx(), _players(), n_sims=2000, seed=42)
    b = simulate_game(_ctx(), _players(), n_sims=2000, seed=42)
    c = simulate_game(_ctx(), _players(), n_sims=2000, seed=43)
    assert np.array_equal(a[("h1", "pra")].samples, b[("h1", "pra")].samples)
    assert not np.array_equal(a[("h1", "pra")].samples, c[("h1", "pra")].samples)


def test_bench_player_rejected_by_opportunity_gate(registry):
    proj = simulate_game(_ctx(), _players(), n_sims=4000, seed=0)
    bench = proj[("h8", "pts")]
    assert bench.opportunity.projected_minutes < 22
    cfg = GateConfig.default(League.NBA)
    now = T0 + timedelta(seconds=30)
    q = quote(league=League.NBA, player="h8", market="player_points", line=5.5)
    ev = evaluate(q, bench, cfg, registry, mode=Mode.LIVE, now=now)
    assert ev.status is Status.REJECTED and ev.failed_gate.gate == "opportunity"
    starter = proj[("h0", "pts")]
    q2 = quote(league=League.NBA, player="h0", market="player_points", line=round(starter.mean) + 0.5)
    ev2 = evaluate(q2, starter, cfg, registry, mode=Mode.LIVE, now=now)
    assert [g.gate for g in ev2.gates][:3] == ["freshness", "availability", "opportunity"]
    assert all(g.passed for g in ev2.gates[:3])


def test_blowout_spread_cuts_starter_minutes_in_sim():
    close = simulate_game(_ctx(spread=-3.0), _players(), n_sims=3000, seed=5)
    blow = simulate_game(_ctx(spread=-17.0), _players(), n_sims=3000, seed=5)
    s_close = close[("h0", "pts")].opportunity.projected_minutes
    s_blow = blow[("h0", "pts")].opportunity.projected_minutes
    b_close = close[("h7", "pts")].opportunity.projected_minutes
    b_blow = blow[("h7", "pts")].opportunity.projected_minutes
    assert s_blow < s_close - 1.0
    assert b_blow > b_close
    assert any("blowout" in n for n in blow[("h0", "pts")].notes)


def test_teammate_out_raises_usage_sixty_forty_and_minutes():
    base = run_game_sim(_ctx(), _players(), n_sims=3000, seed=6)
    out = run_game_sim(_ctx(out=("h0",)), _players(out=("h0",)), n_sims=3000, seed=6)
    # h0 is a PG starter (usage .24). h5 is the backup PG; h2 is an SF starter.
    S = 0.24
    mates = [p for p in _team("HOM", "h") if p.player != "h0"]
    tot = sum(p.usage for p in mates)
    same = [p for p in mates if usage.position_group(p.position) == "G"]
    same_tot = sum(p.usage for p in same)
    exp_h5 = 0.17 + 0.6 * S * 0.17 / same_tot + 0.4 * S * 0.17 / tot
    exp_h2 = 0.24 + 0.4 * S * 0.24 / tot
    assert out.usage["h5"] == pytest.approx(exp_h5)
    assert out.usage["h2"] == pytest.approx(exp_h2)
    assert out.usage["a0"] == pytest.approx(base.usage["a0"])  # other team untouched
    # h0 never plays; teammates absorb his minutes
    j0 = out.index("h0")
    assert not out.plays[:, j0].any()
    assert out.projections[("h0", "pts")].p_active == 0.0
    assert out.projections[("h5", "pts")].opportunity.projected_minutes > \
        base.projections[("h5", "pts")].opportunity.projected_minutes
    assert out.projections[("h5", "pts")].mean > base.projections[("h5", "pts")].mean


def test_clamped_adjustments_noted_and_bounded():
    defense = {"AWY": {pos: {"pts": 1.5, "reb": 1.5, "ast": 1.5, "fg3m": 1.5} for pos in set(POS)}}
    hot = run_game_sim(_ctx(total=250.0, opp_position_defense=defense), _players(), n_sims=3000, seed=7)
    cool = run_game_sim(_ctx(total=226.0), _players(), n_sims=3000, seed=7)
    j = hot.index("a0")
    ratio = hot.values["pts"][:, j].mean() / cool.values["pts"][:, j].mean()
    assert ratio < 1.32  # ~1.25 cap plus sampling / pace noise; never 1.5 x 1.1
    assert ratio > 1.15
    assert any("clamped" in n for n in hot.projections[("a0", "pts")].notes)


def test_market_points_line_blends_minutes():
    ps = _players()
    ps[0] = NbaPlayerInputs(**{**ps[0].__dict__, "points_line": 10.5, "pts_per_min_at_usage": 2.0})
    base = simulate_game(_ctx(), _players(), n_sims=3000, seed=8)
    blended = simulate_game(_ctx(), ps, n_sims=3000, seed=8)
    # market says 10.5 / (0.24 * 2.0) = 21.9 min; blend at w=0.3 pulls h0 down
    assert blended[("h0", "pts")].opportunity.projected_minutes < \
        base[("h0", "pts")].opportunity.projected_minutes - 1.5


def test_gamesim_prices_same_game_parlay():
    sim = run_game_sim(_ctx(), _players(), n_sims=5000, seed=9)
    assert isinstance(sim, GameSim)
    m = sim.matrix([("h0", "pts"), ("h0", "reb"), ("a0", "pts")])
    assert m.shape == (5000, 3)
    l1, l2 = ("h0", "pts", "over", 15.5), ("h0", "pra", "over", 22.5)
    pj = sim.joint_prob([l1, l2])
    p1 = sim.projections[("h0", "pts")].p_over(15.5)
    p2 = sim.projections[("h0", "pra")].p_over(22.5)
    assert pj > p1 * p2  # positively correlated legs
    assert pj <= min(p1, p2) + 1e-12
    assert sim.joint_prob([("h0", "pts", "under", 15.5)]) == \
        pytest.approx(sim.projections[("h0", "pts")].p_side("under", 15.5))


def test_inputs_validated_and_league_kept_separate():
    bad = _players()
    bad[0] = NbaPlayerInputs(**{**bad[0].__dict__, "team": "ZZZ"})
    with pytest.raises(ValueError):
        simulate_game(_ctx(), bad, n_sims=100)
    dup = _players() + [_players()[0]]
    with pytest.raises(ValueError):
        simulate_game(_ctx(), dup, n_sims=100)


def test_nba_package_never_imports_nfl():
    pat = re.compile(r"(propintel\.nfl|from\s+\.\.?nfl|from\s+\.\.\s+import\s+nfl|import\s+nfl)")
    files = sorted(NBA_DIR.glob("*.py"))
    assert files
    for f in files:
        assert not pat.search(f.read_text()), f"{f.name} imports the NFL engine"
