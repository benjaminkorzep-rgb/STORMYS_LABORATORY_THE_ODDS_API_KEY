"""Isotonic calibration by pool-adjacent-violators (PAV).

`fit_isotonic(p, y, w)` returns knots (xs, ys): xs strictly sorted raw probabilities, ys the
non-decreasing calibrated hit rates. Between knots the map is linear; outside it is clamped.
This is exactly how `CalibrationCurve.calibrate` reads `iso_x`/`iso_y`.
"""
from __future__ import annotations

from typing import Sequence

import numpy as np


def _pav_python(y: np.ndarray, w: np.ndarray) -> np.ndarray:
    vals: list[float] = []
    wts: list[float] = []
    cnt: list[int] = []
    for yi, wi in zip(y.tolist(), w.tolist()):
        vals.append(yi)
        wts.append(wi)
        cnt.append(1)
        while len(vals) > 1 and vals[-2] > vals[-1]:
            v2, w2, c2 = vals.pop(), wts.pop(), cnt.pop()
            v1, w1, c1 = vals.pop(), wts.pop(), cnt.pop()
            ww = w1 + w2
            vals.append((v1 * w1 + v2 * w2) / ww)
            wts.append(ww)
            cnt.append(c1 + c2)
    return np.repeat(np.asarray(vals, dtype=float), cnt)


def pav(y: Sequence[float], w: Sequence[float] | None = None, *, use_scipy: bool = True) -> np.ndarray:
    """Weighted least-squares non-decreasing fit to y (already ordered by x)."""
    y = np.asarray(y, dtype=float)
    w = np.ones_like(y) if w is None else np.asarray(w, dtype=float)
    if y.shape != w.shape:
        raise ValueError("y and w must have the same length")
    if y.size == 0:
        return y.copy()
    if np.any(w <= 0):
        raise ValueError("weights must be positive")
    if use_scipy:
        try:
            from scipy.optimize import isotonic_regression

            return np.asarray(isotonic_regression(y, weights=w, increasing=True).x, dtype=float)
        except ImportError:  # pragma: no cover - old scipy
            pass
    return _pav_python(y, w)


def _validate(p, y, w):
    p = np.asarray(p, dtype=float).ravel()
    y = np.asarray(y, dtype=float).ravel()
    if p.size == 0:
        raise ValueError("cannot fit isotonic map on no data")
    if p.shape != y.shape:
        raise ValueError(f"p has {p.size} values but y has {y.size}")
    if np.any(~np.isfinite(p)) or np.any((p < 0) | (p > 1)):
        raise ValueError("probabilities must lie in [0, 1]")
    if np.any((y != 0) & (y != 1)):
        raise ValueError("outcomes must be 0 or 1")
    if w is None:
        w = np.ones_like(p)
    else:
        w = np.asarray(w, dtype=float).ravel()
        if w.shape != p.shape or np.any(w <= 0):
            raise ValueError("weights must be positive and match p")
    return p, y, w


def fit_isotonic(p, y, w=None) -> tuple[tuple[float, ...], tuple[float, ...]]:
    p, y, w = _validate(p, y, w)
    order = np.argsort(p, kind="mergesort")
    p, y, w = p[order], y[order], w[order]
    ux, inv = np.unique(p, return_inverse=True)
    sw = np.bincount(inv, weights=w)
    sy = np.bincount(inv, weights=w * y) / sw
    fit = np.clip(pav(sy, sw), 0.0, 1.0)
    # Compress: keep the two ends of every constant block (enough for exact interpolation).
    keep = np.ones(fit.size, dtype=bool)
    if fit.size > 2:
        same_prev = np.r_[False, fit[1:] == fit[:-1]]
        same_next = np.r_[fit[:-1] == fit[1:], False]
        keep = ~(same_prev & same_next)
    return tuple(float(v) for v in ux[keep]), tuple(float(v) for v in fit[keep])


class IsotonicCalibrator:
    """Monotone raw->calibrated probability map."""

    def __init__(self, xs: Sequence[float], ys: Sequence[float]):
        xs_a, ys_a = np.asarray(xs, dtype=float), np.asarray(ys, dtype=float)
        if xs_a.shape != ys_a.shape or xs_a.size == 0:
            raise ValueError("xs and ys must be non-empty and the same length")
        if np.any(np.diff(xs_a) < 0):
            raise ValueError("xs must be sorted ascending")
        if np.any(np.diff(ys_a) < -1e-12):
            raise ValueError("ys must be non-decreasing")
        self.xs, self.ys = tuple(xs_a.tolist()), tuple(ys_a.tolist())
        self._x, self._y = xs_a, ys_a

    @classmethod
    def fit(cls, p, y, w=None) -> "IsotonicCalibrator":
        return cls(*fit_isotonic(p, y, w))

    def apply(self, p):
        arr = np.asarray(p, dtype=float)
        out = np.interp(arr, self._x, self._y)  # clamps outside [xs[0], xs[-1]]
        return float(out) if arr.ndim == 0 else out

    __call__ = apply
