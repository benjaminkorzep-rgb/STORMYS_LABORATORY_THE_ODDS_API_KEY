"""Spec §9: the Wilson backtest must pass before launch.

Case (docs/sources.md §3, §5): Emanuel Wilson (SEA) rush yards OVER ~19.5 vs the Bears,
MNF Mon 2026-11-02; he finished with 0 carries and 0 offensive snaps. Rebuilt using only
data available by Sat 2026-10-31 18:00 ET.

Pass = excluded by the opportunity gate, or shown with projected carries and P(0 carries)
clearly flagged and outside the Top 50.
"""
from __future__ import annotations

from datetime import timedelta

import pytest

from propintel.core.types import League, Status
from propintel.feeds.store import LookaheadError
from propintel.lists.ranking import build_top
from propintel.wilson.replay import CUTOFF, load_case, run_replay


def test_cutoff_is_saturday_6pm_et():
    assert CUTOFF.isoformat() == "2026-10-31T18:00:00-04:00"


def test_loader_drops_everything_published_after_cutoff():
    case = load_case()
    assert all(f.stamp.fetched_at <= CUTOFF for f in case.facts)
    names = {f.key for f in case.excluded}
    assert {"S59", "price_activated_monday", "inactives_monday"} <= names


def test_strict_view_refuses_post_cutoff_facts():
    case = load_case()
    with pytest.raises(LookaheadError):
        case.strict("price_activated_monday")


@pytest.mark.parametrize("include_likely", [True, False])
def test_wilson_replay_passes(include_likely):
    r = run_replay(include_likely=include_likely)
    ev = r.evaluation
    assert ev.quote.player == "Emanuel Wilson" and ev.quote.line == 19.5 and ev.quote.side == "over"
    assert ev.mode == "snapshot" and ev.lock_time == CUTOFF
    # excluded by the opportunity gate, with the reason logged
    assert ev.status is Status.REJECTED and ev.failed_gate.gate == "opportunity"
    assert "role change pending" in ev.failed_gate.reason and "Charbonnet" in ev.failed_gate.reason
    # projected carries and P(0 carries) are shown and flagged
    s = ev.projection_summary
    assert "projected_carries" in s and "p_zero_carries" in s
    assert r.flags and any("P(0 carries)" in f for f in r.flags)
    top, _ = build_top([ev], League.NFL)
    assert top == []
    # every input used is point-in-time
    assert all(st.fetched_at <= CUTOFF for st in ev.input_stamps)


def test_control_old_pipeline_would_have_listed_him():
    """Without role-change detection (the old system), recent usage (20/14/24 carries)
    makes the over look like a strong edge: that is the failure the gate fixes."""
    r = run_replay(detect_role_change=False, assume_proven_calibration=True)
    assert r.evaluation.status is Status.QUALIFIED
    assert r.evaluation.projection_summary["projected_carries"] > 8
    top, _ = build_top([r.evaluation], League.NFL)
    assert len(top) == 1


def test_outcome_recorded_for_grading():
    case = load_case()
    assert case.outcome == {"carries": 0, "off_snaps": 0, "st_snaps": 7}


def test_undesignated_starter_can_pass_rushing_gate():
    """Regression: the 'no designation' prior must leave room for P(>=1 carry) >= 0.97,
    otherwise the Wilson rule silently rejects every NFL rushing prop before inactives."""
    from propintel.feeds.injuries import NFL_P_ACTIVE
    assert NFL_P_ACTIVE["none"] > 0.97
