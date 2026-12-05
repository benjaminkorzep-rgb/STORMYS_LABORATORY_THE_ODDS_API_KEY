"""Calibration curves per league and prop type.

A curve is produced by the walk-forward backtest (propintel.backtest) and
holds (a) an isotonic mapping raw->calibrated probability and (b) reliability
buckets measured out of sample. NFL and NBA never share a curve.
"""
from __future__ import annotations

import bisect
from dataclasses import dataclass, field

from propintel.core.types import League, LeagueMixError


@dataclass(frozen=True)
class BucketStat:
    lo: float
    hi: float
    n: int
    mean_pred: float
    hit_rate: float

    @property
    def error(self) -> float:
        return abs(self.mean_pred - self.hit_rate)

    def contains(self, p: float) -> bool:
        return self.lo <= p < self.hi or (self.hi >= 1.0 and p == 1.0)


@dataclass(frozen=True)
class CalibrationCurve:
    league: League
    stat: str  # canonical stat or "*" for league-wide fallback
    version: str
    buckets: tuple[BucketStat, ...]
    iso_x: tuple[float, ...]
    iso_y: tuple[float, ...]
    fitted_through: str = ""  # ISO date of last training row (point-in-time audit)

    def calibrate(self, p: float) -> float:
        xs, ys = self.iso_x, self.iso_y
        if not xs:
            return p
        if p <= xs[0]:
            return ys[0]
        if p >= xs[-1]:
            return ys[-1]
        i = bisect.bisect_right(xs, p)
        x0, x1, y0, y1 = xs[i - 1], xs[i], ys[i - 1], ys[i]
        return y0 if x1 == x0 else y0 + (y1 - y0) * (p - x0) / (x1 - x0)

    def bucket_for(self, p: float) -> BucketStat | None:
        for b in self.buckets:
            if b.contains(p):
                return b
        return None

    @property
    def ece(self) -> float:
        n = sum(b.n for b in self.buckets)
        return sum(b.n * b.error for b in self.buckets) / n if n else float("nan")


@dataclass
class CalibrationRegistry:
    curves: dict[tuple[str, str], CalibrationCurve] = field(default_factory=dict)

    def add(self, curve: CalibrationCurve) -> None:
        self.curves[(curve.league.value, curve.stat)] = curve

    def curve(self, league: League, stat: str) -> CalibrationCurve | None:
        c = self.curves.get((league.value, stat)) or self.curves.get((league.value, "*"))
        if c is not None and c.league is not league:
            raise LeagueMixError("calibration curve league mismatch")
        return c

    def calibrate(self, league: League, stat: str, p: float) -> float:
        c = self.curve(league, stat)
        return c.calibrate(p) if c else p

    def reliability(self, league: League, stat: str, p: float) -> tuple[float | None, int, BucketStat | None]:
        c = self.curve(league, stat)
        if c is None:
            return None, 0, None
        b = c.bucket_for(p)
        if b is None:
            return None, 0, None
        return b.error, b.n, b

    def grade(self, league: League, stat: str, p: float, min_n: int = 100) -> str:
        err, n, _ = self.reliability(league, stat, p)
        if err is None or n < min_n:
            return "unproven"
        if err < 0.015:
            return "A"
        if err < 0.03:
            return "B"
        return "unproven"
