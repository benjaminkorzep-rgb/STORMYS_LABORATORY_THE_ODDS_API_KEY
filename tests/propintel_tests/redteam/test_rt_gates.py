"""Red team: gate pipeline (spec §0.1, §2, §2.3, §5)."""
from __future__ import annotations

from datetime import timedelta

import numpy as np
import pytest

from propintel.core.types import League, Opportunity, Status
from propintel.gates.config import GateConfig
from propintel.gates.pipeline import Mode, evaluate

from ..conftest import T0, projection, quote

NAN, INF = float("nan"), float("inf")
NOW = T0 + timedelta(seconds=30)


def run(q, p, registry, **kw):
    return evaluate(q, p, GateConfig.default(q.league), registry, mode=Mode.LIVE, now=NOW, **kw)


def nfl_opp(**kw):
    base = dict(projected_carries=14, p_at_least_one_carry=0.995, snap_share_l3=0.55, projected_routes=20,
                target_share=0.15)
    base.update(kw)
    return Opportunity(**base)


# ---------- availability
@pytest.mark.parametrize("pa", [NAN, -0.1, 0.0])
def test_bad_or_low_p_active_rejected(registry, pa):
    ev = run(quote(), projection(p_active=pa), registry)
    assert ev.status is Status.REJECTED and ev.failed_gate.gate == "availability"


@pytest.mark.parametrize("pa", [INF, 1.5])
def test_BUG_impossible_p_active_passes_availability(registry, pa):
    """Spec §2 fail-closed: P(active) outside [0,1] is corrupt input. BUG: inf/1.5 pass the gate."""
    ev = run(quote(), projection(p_active=pa), registry)
    assert ev.status is Status.REJECTED and ev.failed_gate.gate == "availability"


# ---------- opportunity (Wilson rule)
@pytest.mark.parametrize("field", ["projected_carries", "p_at_least_one_carry", "snap_share_l3"])
def test_BUG_nan_rushing_opportunity_passes_gate(registry, field):
    """Spec §2.3 fail-closed: `NaN < threshold` is False, so a NaN carries / P(>=1 carry) / snap share
    sails through the Wilson rule. BUG."""
    ev = run(quote(), projection(opp=nfl_opp(**{field: NAN})), registry)
    assert ev.status is Status.REJECTED and ev.failed_gate.gate == "opportunity"


@pytest.mark.parametrize("field", ["projected_routes", "target_share"])
def test_BUG_nan_receiving_opportunity_passes_gate(registry, field):
    ev = run(quote(market="player_reception_yds"), projection(stat="rec_yds", opp=nfl_opp(**{field: NAN})),
             registry)
    assert ev.status is Status.REJECTED and ev.failed_gate.gate == "opportunity"


@pytest.mark.parametrize("field", ["projected_minutes", "p_plays"])
def test_BUG_nan_nba_minutes_passes_gate(registry, field):
    opp = {"projected_minutes": 32, "p_plays": 0.97, field: NAN}
    ev = run(quote(league=League.NBA, market="player_points"),
             projection(league=League.NBA, stat="pts", opp=Opportunity(**opp)), registry)
    assert ev.status is Status.REJECTED and ev.failed_gate.gate == "opportunity"


def test_BUG_p_one_carry_above_one_passes(registry):
    """P(>=1 carry)=1.7 is not a probability; fail closed. BUG: passes."""
    ev = run(quote(), projection(opp=nfl_opp(p_at_least_one_carry=1.7)), registry)
    assert ev.status is Status.REJECTED and ev.failed_gate.gate == "opportunity"


@pytest.mark.parametrize("field", ["projected_carries", "p_at_least_one_carry"])
def test_none_rushing_fields_fail_closed(registry, field):
    ev = run(quote(), projection(opp=nfl_opp(**{field: None})), registry)
    assert ev.failed_gate.gate == "opportunity"


def test_role_change_does_not_bypass_carries_rule(registry):
    ev = run(quote(), projection(opp=nfl_opp(projected_carries=3, snap_share_l3=None, role_change_confirmed=True)),
             registry)
    assert ev.failed_gate.gate == "opportunity"


def test_role_change_does_not_bypass_p_one_carry(registry):
    ev = run(quote(), projection(opp=nfl_opp(p_at_least_one_carry=0.6, role_change_confirmed=True)), registry)
    assert ev.failed_gate.gate == "opportunity"


def test_backup_rb_cannot_sneak_through_receiving_branch(registry):
    opp = nfl_opp(projected_carries=2, p_at_least_one_carry=0.7, snap_share_l3=0.1, projected_routes=0,
                  target_share=0.0)
    ev = run(quote(market="player_rush_reception_yds"), projection(stat="rush_rec_yds", opp=opp), registry)
    assert ev.failed_gate.gate == "opportunity"


def test_under_on_zero_carry_player_still_gated(registry):
    opp = nfl_opp(projected_carries=0, p_at_least_one_carry=0.2)
    ev = run(quote(side="under"), projection(samples=np.zeros(1000), opp=opp), registry)
    assert ev.failed_gate.gate == "opportunity"


def test_pass_yds_has_no_model_fails_closed(registry):
    ev = run(quote(market="player_pass_yds", line=230.5), projection(stat="pass_yds",
             samples=np.random.default_rng(0).normal(260, 40, 5000)), registry)
    assert ev.status is Status.REJECTED and ev.failed_gate.gate == "opportunity"


# ---------- calibration / edge
def test_nan_samples_never_qualify(registry):
    s = np.r_[np.full(500, np.nan), np.full(500, 80.0)]
    try:
        ev = run(quote(), projection(samples=s), registry)
    except (ValueError, IndexError):
        return
    assert ev.status is not Status.QUALIFIED


def test_one_sided_market_rejected_at_edge(registry):
    ev = run(quote(opp=None), projection(), registry)
    assert ev.status is Status.REJECTED and ev.failed_gate.gate == "edge"


def test_unproven_never_qualified_even_with_huge_edge(registry):
    from propintel.calibration.registry import CalibrationRegistry
    ev = run(quote(), projection(samples=np.full(1000, 90.0)), CalibrationRegistry())
    assert ev.status is Status.UNPROVEN


def test_BUG_proportional_devig_reaches_edge_gate(registry):
    """Spec §5: proportional de-vig is a comparison baseline only; the edge gate never uses it.
    BUG: evaluate(devig_method='proportional') is accepted and qualifies props on it."""
    with pytest.raises(ValueError):
        run(quote(), projection(), registry, devig_method="proportional")


# ---------- identity checks
@pytest.mark.parametrize("player", ["player a", "Player A ", "Player  A"])
def test_mismatched_player_name_refused(registry, player):
    with pytest.raises(ValueError):
        run(quote(), projection(player=player), registry)


def test_mismatched_stat_refused(registry):
    with pytest.raises(ValueError):
        run(quote(), projection(stat="rec_yds"), registry)


def test_gate_order_cannot_be_mutated():
    from propintel.gates import pipeline
    with pytest.raises((TypeError, AttributeError)):
        pipeline.GATE_ORDER[0] = "edge"  # type: ignore[index]
