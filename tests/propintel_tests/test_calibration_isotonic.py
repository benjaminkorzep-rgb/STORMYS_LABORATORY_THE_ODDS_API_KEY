"""Isotonic (pool-adjacent-violators) calibration. Written before calibration/isotonic.py."""
from __future__ import annotations

import numpy as np
import pytest

from propintel.calibration.isotonic import IsotonicCalibrator, fit_isotonic, pav


def test_pav_textbook_example():
    # Classic: [1, 3, 2, 4] -> [1, 2.5, 2.5, 4]
    assert np.allclose(pav([1, 3, 2, 4]), [1, 2.5, 2.5, 4])
    assert np.allclose(pav([3, 2, 1]), [2, 2, 2])
    assert np.allclose(pav([1, 2, 3]), [1, 2, 3])


def test_pav_weights():
    # weight 3 on the 3 pulls the pooled block toward it
    assert np.allclose(pav([3, 1], [3, 1]), [2.5, 2.5])


def test_fit_is_monotone_and_within_unit_interval():
    rng = np.random.default_rng(1)
    p = rng.uniform(0, 1, 5000)
    y = (rng.uniform(0, 1, 5000) < p).astype(float)
    xs, ys = fit_isotonic(p, y)
    assert len(xs) == len(ys) >= 2
    assert np.all(np.diff(xs) >= 0)
    assert np.all(np.diff(ys) >= -1e-12)
    assert ys[0] >= 0 and ys[-1] <= 1


def test_fit_handles_ties_and_unsorted_input():
    p = [0.9, 0.1, 0.5, 0.5, 0.1]
    y = [1, 0, 1, 0, 0]
    xs, ys = fit_isotonic(p, y)
    cal = IsotonicCalibrator(xs, ys)
    assert cal.apply(0.1) == pytest.approx(0.0)
    assert cal.apply(0.5) == pytest.approx(0.5)
    assert cal.apply(0.9) == pytest.approx(1.0)


def test_fit_pools_violators():
    # raw says 0.2 < 0.4 but hit rates are reversed -> pooled to one level
    p = [0.2] * 10 + [0.4] * 10
    y = [1] * 6 + [0] * 4 + [1] * 4 + [0] * 6
    xs, ys = fit_isotonic(p, y)
    cal = IsotonicCalibrator(xs, ys)
    assert cal.apply(0.2) == pytest.approx(0.5)
    assert cal.apply(0.4) == pytest.approx(0.5)


def test_python_pav_matches_scipy_path():
    rng = np.random.default_rng(7)
    y = rng.uniform(0, 1, 400)
    w = rng.uniform(0.5, 2, 400)
    assert np.allclose(pav(y, w, use_scipy=False), pav(y, w, use_scipy=True))


def test_apply_clips_outside_range_and_vectorises():
    cal = IsotonicCalibrator((0.2, 0.8), (0.3, 0.7))
    assert cal.apply(0.0) == pytest.approx(0.3)
    assert cal.apply(1.0) == pytest.approx(0.7)
    assert cal.apply(0.5) == pytest.approx(0.5)
    out = cal.apply(np.array([0.0, 0.5, 1.0]))
    assert out.shape == (3,) and np.allclose(out, [0.3, 0.5, 0.7])


def test_calibrator_fixes_overconfidence():
    rng = np.random.default_rng(3)
    raw = rng.uniform(0, 1, 50000)
    true = 0.5 + 0.6 * (raw - 0.5)
    y = (rng.uniform(0, 1, raw.size) < true).astype(float)
    cal = IsotonicCalibrator.fit(raw, y)
    grid = np.linspace(0.1, 0.9, 9)
    assert np.max(np.abs(cal.apply(grid) - (0.5 + 0.6 * (grid - 0.5)))) < 0.03


def test_bad_input_raises():
    with pytest.raises(ValueError):
        fit_isotonic([], [])
    with pytest.raises(ValueError):
        fit_isotonic([0.2, 0.3], [1])
    with pytest.raises(ValueError):
        fit_isotonic([0.2, 1.3], [1, 0])
    with pytest.raises(ValueError):
        fit_isotonic([0.2, 0.3], [1, 2])
    with pytest.raises(ValueError):
        IsotonicCalibrator((0.5, 0.2), (0.1, 0.2))  # xs not sorted
    with pytest.raises(ValueError):
        IsotonicCalibrator((0.2, 0.5), (0.4, 0.1))  # ys decreasing


def test_matches_registry_curve_interpolation():
    from propintel.calibration.registry import CalibrationCurve
    from propintel.core.types import League

    rng = np.random.default_rng(5)
    p = rng.uniform(0, 1, 3000)
    y = (rng.uniform(0, 1, 3000) < p).astype(float)
    xs, ys = fit_isotonic(p, y)
    curve = CalibrationCurve(League.NBA, "pts", "v", (), tuple(xs), tuple(ys))
    cal = IsotonicCalibrator(xs, ys)
    for q in (0.0, 0.13, 0.5, 0.77, 1.0):
        assert curve.calibrate(q) == pytest.approx(cal.apply(q))
