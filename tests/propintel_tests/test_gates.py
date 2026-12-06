"""Gates run in a fixed order; the first failure removes the prop and logs why.
Written before propintel/gates/pipeline.py (spec: tests before code)."""
from __future__ import annotations

from datetime import timedelta

import numpy as np
import pytest

from propintel.calibration.registry import CalibrationRegistry
from propintel.core.types import League, Opportunity, Status
from propintel.gates.config import GateConfig, GateConfigError
from propintel.gates.pipeline import GATE_ORDER, Mode, evaluate

from .conftest import T0, good_curve, projection, quote


def run(q, p, registry, mode=Mode.LIVE, now=None, lock=None, cfg=None):
    cfg = cfg or GateConfig.default(q.league)
    return evaluate(q, p, cfg, registry, mode=mode, now=now or T0 + timedelta(seconds=30), lock_time=lock)


def test_gate_order_is_fixed():
    assert GATE_ORDER == ("freshness", "availability", "opportunity", "calibration", "edge")


def test_good_prop_qualifies(registry):
    ev = run(quote(price=-110, opp=-110, line=19.5), projection(), registry)
    assert ev.status is Status.QUALIFIED, ev.failed_gate
    assert [g.gate for g in ev.gates] == list(GATE_ORDER)
    assert ev.edge >= 0.03 and ev.ev >= 0.02
    assert ev.prob_low < ev.model_prob < ev.prob_high


# ---- 1. freshness
def test_stale_live_quote_rejected(registry):
    ev = run(quote(), projection(), registry, now=T0 + timedelta(minutes=5, seconds=1))
    assert ev.status is Status.REJECTED and ev.failed_gate.gate == "freshness"
    assert "5" in ev.failed_gate.reason


def test_quote_at_exactly_five_minutes_ok(registry):
    ev = run(quote(), projection(), registry, now=T0 + timedelta(minutes=5))
    assert ev.failed_gate is None or ev.failed_gate.gate != "freshness"


def test_started_game_rejected(registry):
    q = quote(commence=T0 + timedelta(seconds=10))
    ev = run(q, projection(), registry, now=T0 + timedelta(seconds=20))
    assert ev.failed_gate.gate == "freshness" and "started" in ev.failed_gate.reason


def test_snapshot_mode_needs_confirmation_at_lock(registry):
    lock = T0 + timedelta(minutes=2)
    ok = run(quote(), projection(), registry, mode=Mode.SNAPSHOT, now=lock, lock=lock)
    assert ok.failed_gate is None or ok.failed_gate.gate != "freshness"
    old = run(quote(fetched=T0 - timedelta(minutes=20)), projection(), registry, mode=Mode.SNAPSHOT, now=lock, lock=lock)
    assert old.failed_gate.gate == "freshness"
    future = run(quote(fetched=lock + timedelta(seconds=1)), projection(), registry, mode=Mode.SNAPSHOT,
                 now=lock + timedelta(seconds=1), lock=lock)
    assert future.failed_gate.gate == "freshness"


# ---- 2. availability
@pytest.mark.parametrize("league,p,passes", [
    (League.NFL, 0.85, True), (League.NFL, 0.849, False),
    (League.NBA, 0.80, True), (League.NBA, 0.799, False),
])
def test_availability_thresholds(registry, league, p, passes):
    market = "player_rush_yds" if league is League.NFL else "player_points"
    stat = "rush_yds" if league is League.NFL else "pts"
    ev = run(quote(league=league, market=market), projection(league=league, stat=stat, p_active=p), registry)
    failed = ev.failed_gate
    assert (failed is None or failed.gate != "availability") == passes


# ---- 3. opportunity (the Wilson rule)
def wilson_like():
    return Opportunity(projected_carries=0.8, p_at_least_one_carry=0.551, snap_share_l3=0.12)


def test_wilson_rule_rejects_backup_rb(registry):
    # A huge yardage model cannot rescue an expected 0.8 carries.
    p = projection(opp=wilson_like(), samples=np.full(1000, 60.0))
    ev = run(quote(line=19.5), p, registry)
    assert ev.status is Status.REJECTED
    assert ev.failed_gate.gate == "opportunity"
    assert "carries" in ev.failed_gate.reason
    assert ev.failed_gate.metrics["projected_carries"] == 0.8


@pytest.mark.parametrize("field,value", [
    ("projected_carries", 7.9), ("p_at_least_one_carry", 0.969), ("snap_share_l3", 0.34),
])
def test_each_rushing_condition_is_required(registry, field, value):
    base = dict(projected_carries=12, p_at_least_one_carry=0.99, snap_share_l3=0.5)
    base[field] = value
    ev = run(quote(), projection(opp=Opportunity(**base)), registry)
    assert ev.failed_gate.gate == "opportunity"


def test_confirmed_role_change_waives_only_snap_share(registry):
    opp = Opportunity(projected_carries=12, p_at_least_one_carry=0.99, snap_share_l3=0.10, role_change_confirmed=True)
    ev = run(quote(), projection(opp=opp), registry)
    assert ev.failed_gate is None or ev.failed_gate.gate != "opportunity"
    opp2 = Opportunity(projected_carries=6, p_at_least_one_carry=0.99, snap_share_l3=0.10, role_change_confirmed=True)
    assert run(quote(), projection(opp=opp2), registry).failed_gate.gate == "opportunity"


def test_missing_opportunity_data_fails_closed(registry):
    ev = run(quote(), projection(opp=Opportunity()), registry)
    assert ev.failed_gate.gate == "opportunity"


@pytest.mark.parametrize("routes,share,passes", [(15, 0.10, True), (14.9, 0.2, False), (25, 0.099, False)])
def test_receiving_rule(registry, routes, share, passes):
    opp = Opportunity(projected_routes=routes, target_share=share)
    ev = run(quote(market="player_reception_yds"), projection(stat="rec_yds", opp=opp), registry)
    assert (ev.failed_gate is None or ev.failed_gate.gate != "opportunity") == passes


@pytest.mark.parametrize("mins,pp,passes", [(22, 0.90, True), (21.9, 0.99, False), (30, 0.89, False)])
def test_nba_minutes_rule(registry, mins, pp, passes):
    opp = Opportunity(projected_minutes=mins, p_plays=pp)
    ev = run(quote(league=League.NBA, market="player_points", line=19.5),
             projection(league=League.NBA, stat="pts", opp=opp), registry)
    assert (ev.failed_gate is None or ev.failed_gate.gate != "opportunity") == passes


# ---- 4. calibration
def test_poor_calibration_marks_unproven(registry):
    reg = CalibrationRegistry()
    reg.add(good_curve(League.NFL, err=0.05))
    ev = run(quote(), projection(), reg)
    assert ev.status is Status.UNPROVEN
    cal = next(g for g in ev.gates if g.gate == "calibration")
    assert not cal.passed and "unproven" in cal.reason


def test_no_calibration_history_is_unproven():
    ev = run(quote(), projection(), CalibrationRegistry())
    assert ev.status is Status.UNPROVEN


def test_thin_bucket_is_unproven():
    reg = CalibrationRegistry()
    reg.add(good_curve(League.NFL, n=20))
    assert run(quote(), projection(), reg).status is Status.UNPROVEN


def test_calibration_never_crosses_leagues():
    reg = CalibrationRegistry()
    reg.add(good_curve(League.NBA))  # only NBA history
    assert run(quote(), projection(), reg).status is Status.UNPROVEN


# ---- 5. edge
def test_small_edge_rejected(registry):
    # model ~ market: no edge
    samples = np.r_[np.full(5000, 25.0), np.full(5000, 10.0)]
    ev = run(quote(), projection(samples=samples), registry)
    assert ev.status is Status.REJECTED and ev.failed_gate.gate == "edge"


def test_one_sided_market_fails_edge(registry):
    ev = run(quote(opp=None), projection(), registry)
    assert ev.failed_gate.gate == "edge" and "two-sided" in ev.failed_gate.reason


def test_edge_uses_no_vig_not_posted(registry):
    ev = run(quote(price=-110, opp=-110), projection(), registry)
    assert abs(ev.fair_prob - 0.5) < 1e-9  # not 0.524


# ---- config: thresholds tunable, gates not removable
def test_config_cannot_disable_a_gate():
    cfg = GateConfig.default(League.NFL)
    with pytest.raises(GateConfigError):
        cfg.tuned(min_carries=0)
    with pytest.raises(GateConfigError):
        cfg.tuned(live_max_age_s=3600)
    with pytest.raises(GateConfigError):
        cfg.tuned(min_edge=0)
    with pytest.raises(GateConfigError):
        cfg.tuned(min_p_one_carry=None)
    assert cfg.tuned(min_carries=9).min_carries == 9


def test_league_config_mismatch_raises(registry):
    with pytest.raises(ValueError):
        evaluate(quote(), projection(), GateConfig.default(League.NBA), registry, mode=Mode.LIVE, now=T0)


def test_every_evaluation_links_feed_timestamps(registry):
    ev = run(quote(), projection(), registry)
    sources = {s.source for s in ev.input_stamps}
    assert "the-odds-api:v4" in sources and "injury-report" in sources


# ---- stale role: a pending, unconfirmed role change voids the snap-share history (spec §0.2)
def test_pending_role_change_rejects_even_with_big_history(registry):
    opp = Opportunity(projected_carries=19, p_at_least_one_carry=0.999, snap_share_l3=0.46,
                      role_change_pending=True, role_note="RB returning from PUP: Teammate X")
    ev = run(quote(), projection(opp=opp), registry)
    assert ev.status is Status.REJECTED and ev.failed_gate.gate == "opportunity"
    assert "role change pending" in ev.failed_gate.reason and "Teammate X" in ev.failed_gate.reason


def test_pending_role_change_also_blocks_receiving(registry):
    opp = Opportunity(projected_routes=25, target_share=0.2, role_change_pending=True, role_note="WR1 returning")
    ev = run(quote(market="player_reception_yds"), projection(stat="rec_yds", opp=opp), registry)
    assert ev.failed_gate.gate == "opportunity"


def test_confirmed_role_change_clears_pending(registry):
    opp = Opportunity(projected_carries=19, p_at_least_one_carry=0.999, snap_share_l3=0.46,
                      role_change_pending=True, role_change_confirmed=True)
    ev = run(quote(), projection(opp=opp), registry)
    assert ev.failed_gate is None or ev.failed_gate.gate != "opportunity"
