"""Red team: two engines, never shared (spec §1). Anything mixing leagues raises."""
from __future__ import annotations

import numpy as np
import pytest

from propintel.calibration.registry import CalibrationCurve, CalibrationRegistry
from propintel.core.types import League, LeagueMixError, Opportunity, Projection
from propintel.gates.config import GateConfig
from propintel.gates.pipeline import Mode, evaluate

from ..conftest import T0, good_curve, projection, quote


def test_nfl_stat_on_nba_quote_raises():
    with pytest.raises(LeagueMixError):
        quote(league=League.NBA, market="player_rush_yds")


def test_nba_config_on_nfl_quote_raises(registry):
    with pytest.raises(LeagueMixError):
        evaluate(quote(), projection(), GateConfig.default(League.NBA), registry, mode=Mode.LIVE, now=T0)


def test_nba_projection_on_nfl_quote_raises(registry):
    with pytest.raises(LeagueMixError):
        evaluate(quote(), projection(league=League.NBA, stat="rush_yds"), GateConfig.default(League.NFL),
                 registry, mode=Mode.LIVE, now=T0)


def test_BUG_projection_with_other_league_stat_constructible():
    """PLAN: 'Anything mixing leagues raises.' BUG: Projection(league=NBA, stat='rush_yds') is accepted."""
    with pytest.raises(LeagueMixError):
        Projection(league=League.NBA, player="x", stat="rush_yds", model_version="v", p_active=0.9,
                   opportunity=Opportunity(), samples=np.ones(3), p_zero=0.0, mean=1.0)


def test_BUG_calibration_curve_with_other_league_stat_constructible():
    """BUG: CalibrationCurve(league=NBA, stat='rush_yds') is accepted and registered."""
    with pytest.raises(LeagueMixError):
        CalibrationCurve(league=League.NBA, stat="rush_yds", version="v", buckets=(), iso_x=(), iso_y=())


def test_curve_misfiled_under_other_league_raises():
    r = CalibrationRegistry()
    r.curves[("NFL", "*")] = good_curve(League.NBA)
    with pytest.raises(LeagueMixError):
        r.calibrate(League.NFL, "rush_yds", 0.5)


def test_only_other_league_wildcard_means_unproven():
    r = CalibrationRegistry()
    r.add(good_curve(League.NBA, "*"))
    assert r.curve(League.NFL, "rush_yds") is None
    assert r.grade(League.NFL, "rush_yds", 0.5) == "unproven"


def test_ranking_refuses_mixed_leagues():
    ranking = pytest.importorskip("propintel.lists.ranking")
    from ..test_lists_cap import make_eval
    rows = [make_eval(), make_eval(league=League.NBA, player="B", market="player_points", line=20.5)]
    with pytest.raises(LeagueMixError):
        ranking.rank(rows)
