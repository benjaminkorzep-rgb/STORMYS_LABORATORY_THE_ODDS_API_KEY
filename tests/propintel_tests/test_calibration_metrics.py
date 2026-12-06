"""Scoring metrics: log loss, Brier, reliability buckets, ECE, hit rate, ROI, CLV, grouped tables.
Written before calibration/metrics.py."""
from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np
import pytest

from propintel.calibration import metrics as M
from propintel.calibration.registry import BucketStat
from propintel.core.types import League, LeagueMixError


def test_log_loss_and_brier_reference_values():
    assert M.log_loss([0.5, 0.5], [1, 0]) == pytest.approx(math.log(2))
    assert M.brier([0.5, 0.5], [1, 0]) == pytest.approx(0.25)
    assert M.brier([1.0, 0.0], [1, 0]) == pytest.approx(0.0)
    # certain and wrong is finite (clipped), and very bad
    assert 20 < M.log_loss([1.0], [0]) < 30


def test_reliability_buckets_equal_width():
    p = [0.05, 0.05, 0.15, 0.95, 1.0, 0.0]
    y = [1, 0, 1, 1, 1, 0]
    bs = M.reliability_buckets(p, y)
    assert all(isinstance(b, BucketStat) for b in bs)
    assert sum(b.n for b in bs) == 6
    first = bs[0]
    assert (first.lo, first.hi, first.n) == (0.0, 0.1, 3)
    assert first.mean_pred == pytest.approx(0.1 / 3)
    assert first.hit_rate == pytest.approx(1 / 3)
    last = bs[-1]
    assert (last.lo, last.hi, last.n) == (pytest.approx(0.9), 1.0, 2)  # p == 1.0 lands in the last bucket
    assert last.hit_rate == 1.0
    assert all(b.n > 0 for b in bs)  # empty buckets are omitted, never invented


def test_reliability_buckets_custom_edges():
    bs = M.reliability_buckets([0.1, 0.6, 0.7], [0, 1, 1], edges=[0.0, 0.5, 1.0])
    assert [(b.lo, b.hi, b.n) for b in bs] == [(0.0, 0.5, 1), (0.5, 1.0, 2)]
    with pytest.raises(ValueError):
        M.reliability_buckets([0.1], [0], edges=[0.0, 0.6, 0.5, 1.0])


def test_ece_and_max_error():
    p = [0.15] * 10 + [0.85] * 10
    y = [1] * 3 + [0] * 7 + [1] * 8 + [0] * 2
    # bucket errors 0.15 and 0.05, equal n
    assert M.expected_calibration_error(p, y) == pytest.approx(0.10)
    assert M.max_calibration_error(p, y) == pytest.approx(0.15)


def test_hit_rate():
    assert M.hit_rate([1, 0, 1, 1]) == pytest.approx(0.75)
    assert math.isnan(M.hit_rate([]))


def test_roi_at_offered_price():
    assert M.roi([1, 0], [100, 100]) == pytest.approx(0.0)
    assert M.roi([1], [-110]) == pytest.approx(100 / 110)
    assert M.roi([0, 0], [150, -200]) == pytest.approx(-1.0)
    assert M.profit([1, 0], [150, -200]) == pytest.approx(1.5 - 1)


def test_clv_probability_and_price_variants():
    implied = 110 / 210
    assert M.clv(-110, 0.55) == pytest.approx(0.55 - implied)
    v = M.clv(np.array([-110, 120]), np.array([0.55, 0.40]))
    assert v.shape == (2,) and v[1] == pytest.approx(0.40 - 100 / 220)
    # price CLV: beat the close if our decimal price is longer than the closing one
    assert M.clv_price(-110, -130) == pytest.approx((1 + 100 / 110) / (1 + 100 / 130) - 1)
    assert M.clv_price(-130, -110) < 0
    # EV at the closing fair probability
    assert M.clv_ev(100, 0.55) == pytest.approx(0.10)


def test_validation():
    with pytest.raises(ValueError):
        M.log_loss([0.5], [1, 0])
    with pytest.raises(ValueError):
        M.brier([1.5], [1])
    with pytest.raises(ValueError):
        M.log_loss([0.5], [2])


@dataclass
class Row:
    league: League
    stat: str
    p: float
    outcome: int
    price: int
    closing_fair_prob: float


def _rows():
    rng = np.random.default_rng(0)
    out = []
    for lg, stats in ((League.NFL, ("rush_yds", "rec_yds")), (League.NBA, ("pts",))):
        for s in stats:
            for _ in range(400):
                p = float(rng.uniform(0.3, 0.8))
                out.append(Row(lg, s, p, int(rng.uniform() < p), -110, p - 0.01))
    return out


def test_metrics_by_league_and_stat():
    rows = _rows()
    table = M.metrics_by(rows, "league", "stat")
    assert set(table) == {("NFL", "rush_yds"), ("NFL", "rec_yds"), ("NBA", "pts")}
    s = table[("NBA", "pts")]
    assert s.n == 400
    assert 0 < s.log_loss < 1 and 0 < s.brier < 0.3
    assert s.roi is not None and s.clv is not None
    assert s.ece < 0.1


def test_metrics_by_probability_bucket():
    rows = _rows()
    table = M.metrics_by(rows, "league", "p_bucket")
    assert ("NFL", "0.3-0.4") in table and ("NBA", "0.7-0.8") in table
    assert sum(v.n for k, v in table.items() if k[0] == "NFL") == 800


def test_metrics_by_never_pools_leagues():
    with pytest.raises(LeagueMixError):
        M.metrics_by(_rows(), "stat")
    with pytest.raises(LeagueMixError):
        M.metrics_by(_rows())
    # one league alone is fine without the key
    nfl = [r for r in _rows() if r.league is League.NFL]
    assert set(M.metrics_by(nfl)) == {()}


def test_metrics_by_dict_rows_and_missing_prices():
    rows = [{"league": "NBA", "stat": "pts", "p": 0.6, "outcome": 1},
            {"league": "NBA", "stat": "pts", "p": 0.4, "outcome": 0}]
    s = M.metrics_by(rows, "league")[("NBA",)]
    assert s.n == 2 and s.roi is None and s.clv is None
