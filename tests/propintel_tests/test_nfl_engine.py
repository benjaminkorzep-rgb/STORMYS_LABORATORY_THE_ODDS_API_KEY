"""NFL engine (spec §3). Written before propintel/nfl/* (tests before code).

The engine must SIMULATE: P(active) x opportunity x efficiency, negative-binomial
counts, zero-inflated yards, one shared game script per game, weather, shrinkage.
"""
from __future__ import annotations

import math
import pathlib
from datetime import timedelta

import numpy as np
import pytest

from propintel.core.types import League, Projection, Status
from propintel.gates.config import GateConfig
from propintel.gates.pipeline import Mode, evaluate
from propintel.nfl.engine import MODEL_VERSION, STATS, GameSim, simulate_game, simulate_joint
from propintel.nfl.inputs import NflGameContext, NflPlayerInputs
from propintel.nfl.opportunity import redistribute, rush_share, team_plays
from propintel.nfl.priors import POSITION_PRIORS, shrink

from .conftest import T0, quote, stamp

N = 20000


def ctx(**kw) -> NflGameContext:
    base = dict(event_id="evt1", home="Home", away="Away", spread_home=-3.0, total=44.0, wind_mph=5.0,
                dome=False, stamps=(stamp(T0, "weather.gov"),))
    base.update(kw)
    return NflGameContext(**base)


def player(name, team="Home", position="RB", depth_rank=1, **kw) -> NflPlayerInputs:
    base = dict(p_active=1.0, snap_share_l3=0.6, carry_share=0.0, route_participation=0.0, target_share=0.0,
                rz_share=0.0, ypc_obs=4.3, ypc_n=100, ypt_obs=7.0, ypt_n=60, catch_rate=0.7,
                role_change_confirmed=False, stamps=(stamp(T0, "injury-report"),))
    base.update(kw)
    return NflPlayerInputs(player=name, team=team, position=position, depth_rank=depth_rank, **base)


def roster():
    return [
        player("RB1", carry_share=0.60, route_participation=0.45, target_share=0.08, snap_share_l3=0.65),
        player("RB2", depth_rank=2, carry_share=0.25, route_participation=0.20, target_share=0.04,
               snap_share_l3=0.30),
        player("RB3", depth_rank=3, carry_share=0.03, route_participation=0.05, target_share=0.01,
               snap_share_l3=0.05),
        player("QB1", position="QB", carry_share=0.10, snap_share_l3=1.0, ypc_obs=5.0, ypc_n=40),
        player("WR1", position="WR", route_participation=0.95, target_share=0.26, carry_share=0.01,
               ypt_obs=9.0, ypt_n=120, catch_rate=0.65),
        player("WR2", position="WR", depth_rank=2, route_participation=0.85, target_share=0.18,
               ypt_obs=8.0, ypt_n=80, catch_rate=0.63),
        player("TE1", position="TE", route_participation=0.70, target_share=0.15, ypt_obs=7.2, ypt_n=70,
               catch_rate=0.72),
        player("ARB1", team="Away", carry_share=0.65, route_participation=0.40, target_share=0.07),
        player("AWR1", team="Away", position="WR", route_participation=0.92, target_share=0.25,
               ypt_obs=8.5, ypt_n=100, catch_rate=0.64),
    ]


@pytest.fixture(scope="module")
def base_sim() -> GameSim:
    return simulate_joint(ctx(), roster(), n_sims=N, seed=7)


# ---- shape / contract
def test_projections_cover_every_player_and_stat(base_sim):
    projs = base_sim.projections
    assert set(STATS) == {"rush_att", "rush_yds", "receptions", "rec_yds", "rush_rec_yds"}
    for p in roster():
        for s in STATS:
            pr = projs[(p.player, s)]
            assert isinstance(pr, Projection)
            assert pr.league is League.NFL and pr.model_version == MODEL_VERSION == "nfl-sim-1"
            assert len(pr.samples) == N
            assert pr.mean == pytest.approx(float(np.mean(pr.samples)))
            assert pr.p_zero == pytest.approx(float(np.mean(pr.samples == 0)))
            # stamps from both the player and the game context
            sources = {s_.source for s_ in pr.stamps}
            assert {"injury-report", "weather.gov"} <= sources
            assert pr.opportunity.stamps


def test_simulate_game_returns_same_projections_as_joint():
    a = simulate_game(ctx(), roster(), n_sims=2000, seed=3)
    b = simulate_joint(ctx(), roster(), n_sims=2000, seed=3).projections
    assert a.keys() == b.keys()
    for k in a:
        np.testing.assert_array_equal(a[k].samples, b[k].samples)


def test_rush_rec_is_sum_and_counts_are_integers(base_sim):
    m = base_sim.matrix
    np.testing.assert_array_equal(m[("RB1", "rush_rec_yds")], m[("RB1", "rush_yds")] + m[("RB1", "rec_yds")])
    for s in ("rush_att", "receptions"):
        x = m[("RB1", s)]
        assert np.all(x >= 0) and np.all(x == np.round(x))
    assert np.all(m[("RB1", "rush_att")][m[("RB1", "rush_att")] == 0] == 0)


# ---- determinism
def test_deterministic_given_seed():
    a = simulate_joint(ctx(), roster(), n_sims=3000, seed=11)
    b = simulate_joint(ctx(), roster(), n_sims=3000, seed=11)
    c = simulate_joint(ctx(), roster(), n_sims=3000, seed=12)
    for k in a.matrix:
        np.testing.assert_array_equal(a.matrix[k], b.matrix[k])
    assert any(not np.array_equal(a.matrix[k], c.matrix[k]) for k in a.matrix)


# ---- counts: Poisson sanity when dispersion -> infinity
def test_poisson_limit_p_zero_carries():
    # Fix the team volume (no pace / script noise) so carries are exactly Poisson.
    rb = player("Low", carry_share=0.03)
    sim = simulate_joint(ctx(), [rb], n_sims=N, seed=5, carry_dispersion=None, volume_noise=False)
    carries = sim.matrix[("Low", "rush_att")]
    target = 0.8
    scale = target / carries.mean()
    rb2 = player("Low", carry_share=0.03 * scale)
    sim2 = simulate_joint(ctx(), [rb2], n_sims=N, seed=5, carry_dispersion=None, volume_noise=False)
    c2 = sim2.matrix[("Low", "rush_att")]
    assert c2.mean() == pytest.approx(0.8, abs=0.03)
    assert float((c2 == 0).mean()) == pytest.approx(math.exp(-0.8), abs=0.03)  # 0.449


def test_negative_binomial_is_overdispersed():
    rb = player("Bell", carry_share=0.6)
    nb = simulate_joint(ctx(), [rb], n_sims=N, seed=1, volume_noise=False).matrix[("Bell", "rush_att")]
    po = simulate_joint(ctx(), [rb], n_sims=N, seed=1, volume_noise=False,
                        carry_dispersion=None).matrix[("Bell", "rush_att")]
    assert po.var() == pytest.approx(po.mean(), rel=0.1)
    assert nb.var() > 1.3 * nb.mean()


# ---- the Wilson scenario: backup RB, ~5% carry share, 12% snaps
def wilson():
    return player("Wilson", depth_rank=2, carry_share=0.05, snap_share_l3=0.12, route_participation=0.08,
                  target_share=0.02, ypc_obs=6.5, ypc_n=8)


def test_wilson_backup_rb_is_rejected_by_opportunity_gate(registry):
    projs = simulate_game(ctx(), [player("Starter", carry_share=0.65), wilson()], n_sims=N, seed=2)
    pr = projs[("Wilson", "rush_yds")]
    o = pr.opportunity
    assert o.projected_carries < 8
    assert o.p_at_least_one_carry < 0.97
    assert o.snap_share_l3 == 0.12
    q = quote(player="Wilson", market="player_rush_yds", line=9.5)
    ev = evaluate(q, pr, GateConfig.default(League.NFL), registry, mode=Mode.LIVE, now=T0 + timedelta(seconds=30))
    assert ev.status is Status.REJECTED and ev.failed_gate.gate == "opportunity"


def test_wilson_yards_are_zero_inflated():
    projs = simulate_game(ctx(), [player("Starter", carry_share=0.65), wilson()], n_sims=N, seed=2)
    pr = projs[("Wilson", "rush_yds")]
    p0_carries = float((projs[("Wilson", "rush_att")].samples == 0).mean())
    assert pr.p_zero >= p0_carries  # zero carries => exactly zero yards (never a smooth density)
    assert pr.p_zero > 0.2
    assert pr.p_zero == pytest.approx(float((pr.samples == 0).mean()))


# ---- availability flows into samples
def test_inactive_probability_flows_into_samples():
    projs = simulate_game(ctx(), [player("Q", carry_share=0.6, p_active=0.5)], n_sims=N, seed=4)
    pr = projs[("Q", "rush_yds")]
    assert pr.p_active == 0.5
    assert pr.p_zero >= 0.5 - 0.015
    carries = projs[("Q", "rush_att")]
    # p_at_least_one_carry is UNCONDITIONAL (includes inactive), projected_carries is GIVEN active.
    assert carries.opportunity.p_at_least_one_carry < 0.52
    assert carries.opportunity.projected_carries > 10
    assert carries.mean == pytest.approx(0.5 * carries.opportunity.projected_carries, rel=0.06)


# ---- teammate out: redistribution
def test_rb1_out_raises_rb2_projected_carries():
    base = simulate_game(ctx(), roster(), n_sims=N, seed=9)
    out = simulate_game(ctx(teammates_out={"RB1"}), roster(), n_sims=N, seed=9)
    b2 = base[("RB2", "rush_att")].opportunity.projected_carries
    o2 = out[("RB2", "rush_att")].opportunity.projected_carries
    o3 = out[("RB3", "rush_att")].opportunity.projected_carries
    b3 = base[("RB3", "rush_att")].opportunity.projected_carries
    assert o2 > b2 + 5
    # next depth rank gets more than proportional share of the vacated work
    assert (o2 - b2) / b2 > (o3 - b3) / b3
    # the out player has no production at all
    assert out[("RB1", "rush_att")].p_active == 0.0
    assert np.all(out[("RB1", "rush_rec_yds")].samples == 0)


def test_redistribution_conserves_share_and_favors_next_up():
    ps = roster()
    new = {p.player: p for p in redistribute(ps, {"RB1"})}
    vacated = 0.60
    gained = (new["RB2"].carry_share - 0.25) + (new["RB3"].carry_share - 0.03)
    assert gained == pytest.approx(vacated)
    assert new["RB1"].carry_share == 0.0 and new["RB1"].p_active == 0.0
    assert new["QB1"].carry_share == 0.10  # carries vacated by an RB stay with the RBs
    tgt_before = sum(p.target_share for p in ps if p.team == "Home")
    tgt_after = sum(p.target_share for p in new.values() if p.team == "Home")
    assert tgt_after == pytest.approx(tgt_before)
    assert new["RB2"].target_share > 0.04
    assert new["AWR1"].target_share == 0.25  # other team untouched


def test_wr1_out_raises_wr2_targets():
    base = simulate_game(ctx(), roster(), n_sims=N, seed=9)
    out = simulate_game(ctx(teammates_out={"WR1"}), roster(), n_sims=N, seed=9)
    assert out[("WR2", "receptions")].mean > base[("WR2", "receptions")].mean * 1.2
    assert out[("WR2", "rec_yds")].opportunity.target_share > 0.18


# ---- weather
def _wr_rec_mean(**kw):
    return simulate_game(ctx(**kw), roster(), n_sims=N, seed=21)[("WR1", "rec_yds")].mean


def test_wind_lowers_receiving_yards_and_dome_ignores_wind():
    calm = _wr_rec_mean(wind_mph=3.0)
    windy = _wr_rec_mean(wind_mph=20.0)
    dome_windy = _wr_rec_mean(wind_mph=20.0, dome=True)
    assert windy < calm * 0.93
    assert dome_windy == pytest.approx(calm, rel=0.02)


def test_wind_below_threshold_does_nothing():
    assert _wr_rec_mean(wind_mph=14.0) == pytest.approx(_wr_rec_mean(wind_mph=3.0), rel=0.02)


# ---- shared game script: correlation within a game
def test_same_game_correlation_via_shared_script(base_sim):
    m = base_sim.matrix
    home_margin = base_sim.margin_home
    assert np.corrcoef(m[("RB1", "rush_yds")], home_margin)[0, 1] > 0.05
    assert np.corrcoef(m[("ARB1", "rush_yds")], home_margin)[0, 1] < -0.05
    assert np.corrcoef(m[("RB1", "rush_att")], m[("RB2", "rush_att")])[0, 1] > 0.02
    # matrix rows aligned: same index = same simulated game
    lens = {len(v) for v in m.values()}
    assert lens == {N} and len(home_margin) == N


def test_favorite_runs_more():
    fav = simulate_game(ctx(spread_home=-10.0), roster(), n_sims=N, seed=8)
    dog = simulate_game(ctx(spread_home=10.0), roster(), n_sims=N, seed=8)
    assert fav[("RB1", "rush_att")].mean > dog[("RB1", "rush_att")].mean
    assert fav[("WR1", "receptions")].mean < dog[("WR1", "receptions")].mean


def test_margin_distribution(base_sim):
    assert base_sim.margin_home.mean() == pytest.approx(3.0, abs=0.3)
    assert base_sim.margin_home.std() == pytest.approx(13.5, rel=0.05)


def test_joint_probability_differs_from_independence(base_sim):
    legs = [("RB1", "rush_yds", "over", 59.5), ("RB2", "rush_att", "over", 5.5)]
    joint = base_sim.joint_prob(legs)
    m = base_sim.matrix
    p1 = float((m[("RB1", "rush_yds")] > 59.5).mean())
    p2 = float((m[("RB2", "rush_att")] > 5.5).mean())
    assert 0 < joint <= min(p1, p2)
    assert joint == pytest.approx(float(((m[("RB1", "rush_yds")] > 59.5) & (m[("RB2", "rush_att")] > 5.5)).mean()))


def test_team_volume_scales_with_total():
    assert team_plays(52.0) > team_plays(44.0) > team_plays(36.0)
    assert 55 < team_plays(44.0) < 70
    assert rush_share(7.0) > rush_share(0.0) > rush_share(-7.0)


# ---- efficiency
def test_shrinkage_pulls_tiny_sample_to_prior():
    prior = POSITION_PRIORS["RB"]
    s = shrink(12.0, 3, prior.ypc_mean, prior.ypc_n)
    assert prior.ypc_mean < s < prior.ypc_mean + 0.15 * (12.0 - prior.ypc_mean)
    assert shrink(12.0, 0, prior.ypc_mean, prior.ypc_n) == pytest.approx(prior.ypc_mean)
    assert shrink(5.0, 10_000, prior.ypc_mean, prior.ypc_n) == pytest.approx(5.0, abs=0.02)


def test_small_sample_ypc_barely_moves_yards():
    lucky = player("Lucky", carry_share=0.5, ypc_obs=12.0, ypc_n=3)
    normal = player("Lucky", carry_share=0.5, ypc_obs=4.3, ypc_n=3)
    a = simulate_game(ctx(), [lucky], n_sims=N, seed=6)[("Lucky", "rush_yds")].mean
    b = simulate_game(ctx(), [normal], n_sims=N, seed=6)[("Lucky", "rush_yds")].mean
    assert a / b < 1.2


def test_defense_and_ol_injuries_adjust_rushing():
    base = simulate_game(ctx(), roster(), n_sims=N, seed=13)[("RB1", "rush_yds")].mean
    tough = simulate_game(ctx(opp_rush_def_adj={"Home": 0.85}), roster(), n_sims=N, seed=13)[("RB1", "rush_yds")].mean
    ol = simulate_game(ctx(ol_injuries_home=2), roster(), n_sims=N, seed=13)[("RB1", "rush_yds")].mean
    assert tough < base * 0.92
    assert ol < base * 0.98


def test_rushing_yards_can_be_negative_or_zero_with_carries(base_sim):
    m = base_sim.matrix
    car, yds = m[("RB3", "rush_att")], m[("RB3", "rush_yds")]
    assert np.any((car > 0) & (yds <= 0))


def test_input_validation():
    with pytest.raises(ValueError):
        player("X", position="K")
    with pytest.raises(ValueError):
        player("X", p_active=1.2)
    with pytest.raises(ValueError):
        simulate_game(ctx(), [player("X", team="Elsewhere")], n_sims=100)


# ---- two engines, never shared (spec §1)
def test_nfl_package_never_imports_nba():
    root = pathlib.Path(__file__).resolve().parents[2] / "propintel" / "nfl"
    files = list(root.glob("*.py"))
    assert files
    for f in files:
        src = f.read_text()
        assert "propintel.nba" not in src and "from ..nba" not in src and "import nba" not in src, f
