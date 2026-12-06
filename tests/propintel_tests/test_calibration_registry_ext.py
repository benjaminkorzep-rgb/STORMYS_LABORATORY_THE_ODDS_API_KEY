"""Additions to CalibrationRegistry (extend only; existing API unchanged)."""
from __future__ import annotations

import json

import pytest

from propintel.calibration.registry import CalibrationRegistry
from propintel.core.types import League, LeagueMixError

from .conftest import good_curve


def _reg():
    r = CalibrationRegistry()
    r.add(good_curve(League.NFL, "rush_yds"))
    r.add(good_curve(League.NFL, "*"))
    r.add(good_curve(League.NBA, "pts"))
    return r


def test_curves_for_is_per_league():
    r = _reg()
    assert {c.stat for c in r.curves_for(League.NFL)} == {"rush_yds", "*"}
    assert [c.stat for c in r.curves_for(League.NBA)] == ["pts"]
    assert all(c.league is League.NBA for c in r.curves_for(League.NBA))


def test_json_roundtrip():
    r = _reg()
    d = json.loads(json.dumps(r.to_dict()))
    r2 = CalibrationRegistry.from_dict(d)
    assert r2.curves == r.curves
    assert r2.calibrate(League.NFL, "rush_yds", 0.37) == r.calibrate(League.NFL, "rush_yds", 0.37)


def test_from_dict_rejects_stat_from_other_league():
    d = _reg().to_dict()
    row = next(c for c in d["curves"] if c["stat"] == "rush_yds")
    row["league"] = "NBA"  # rush_yds is not an NBA stat
    with pytest.raises(LeagueMixError):
        CalibrationRegistry.from_dict(d)


def test_existing_api_unchanged():
    r = _reg()
    assert r.curve(League.NBA, "reb") is None  # no NBA league-wide curve
    assert r.curve(League.NFL, "rec_yds").stat == "*"
    assert r.grade(League.NFL, "rush_yds", 0.55) == "A"
