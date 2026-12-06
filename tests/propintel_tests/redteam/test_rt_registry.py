"""Red team: calibration registry edges (spec §0.4, §2.4)."""
from __future__ import annotations

import pytest

from propintel.calibration.registry import BucketStat, CalibrationRegistry
from propintel.core.types import League

from ..conftest import good_curve


@pytest.mark.parametrize("p", [0.0, 1.0, 0.1, 0.9999999])
def test_bucket_edges_found(p):
    assert good_curve(League.NFL).bucket_for(p) is not None


def test_nan_bucket_error_is_unproven():
    r = CalibrationRegistry()
    c = good_curve(League.NFL)
    bad = tuple(BucketStat(b.lo, b.hi, b.n, b.mean_pred, float("nan")) for b in c.buckets)
    from dataclasses import replace
    r.add(replace(c, buckets=bad))
    assert r.grade(League.NFL, "rush_yds", 0.55) == "unproven"


def test_small_bucket_unproven():
    r = CalibrationRegistry()
    r.add(good_curve(League.NFL, n=99))
    assert r.grade(League.NFL, "rush_yds", 0.55, min_n=100) == "unproven"


def test_error_at_3pp_is_not_passing():
    r = CalibrationRegistry()
    r.add(good_curve(League.NFL, err=0.03))
    assert r.grade(League.NFL, "rush_yds", 0.55) == "unproven"
