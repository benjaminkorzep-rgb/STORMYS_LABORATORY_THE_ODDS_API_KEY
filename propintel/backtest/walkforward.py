"""Walk-forward, point-in-time calibration backtest (spec §2.4, §7, §9).

Rows are graded predictions. Folds are consecutive groups of dates (default: one date per fold).
For fold k an isotonic map is fitted on rows dated strictly before the fold's first date, then
applied to the fold: those calibrated predictions are the out-of-sample (OOS) record from which
reliability buckets are measured. The curve's isotonic map is fitted on every row up to the cutoff
(`fitted_through`). One call handles one league; mixing leagues raises LeagueMixError.
"""
from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta, timezone
from typing import Any, Callable, Hashable, Iterable, Mapping, Sequence

import numpy as np

from propintel.calibration.isotonic import IsotonicCalibrator
from propintel.calibration.metrics import expected_calibration_error, reliability_buckets
from propintel.calibration.registry import CalibrationCurve, CalibrationRegistry
from propintel.core.types import NBA_STATS, NFL_STATS, League, LeagueMixError, require_aware
from propintel.gates.config import _BOUNDS, GateConfig, GateConfigError


class LookaheadError(AssertionError):
    """A prediction used information from after its cutoff, or training touched the evaluated fold."""


def _league(v) -> League:
    return v if isinstance(v, League) else League(v)


@dataclass(frozen=True)
class PredRow:
    """One graded prediction. `game_time` is the information cutoff; when absent, the end of `date`
    (00:00 UTC next day) is used, which is lenient — pass game_time whenever it is known."""

    league: League
    stat: str
    date: date
    raw_p: float
    outcome: int
    price: int | None = None
    closing_fair_prob: float | None = None
    feature_snapshot_time: datetime | None = None
    game_time: datetime | None = None

    def __post_init__(self) -> None:
        object.__setattr__(self, "league", _league(self.league))
        allowed = NFL_STATS if self.league is League.NFL else NBA_STATS
        if self.stat not in allowed:
            raise LeagueMixError(f"{self.stat} is not a {self.league.value} stat")
        if not 0.0 <= self.raw_p <= 1.0:
            raise ValueError(f"raw_p {self.raw_p} outside [0, 1]")
        if self.outcome not in (0, 1):
            raise ValueError("outcome must be 0 or 1")
        if self.feature_snapshot_time is not None:
            require_aware(self.feature_snapshot_time, "feature_snapshot_time")
        if self.game_time is not None:
            require_aware(self.game_time, "game_time")

    @property
    def cutoff(self) -> datetime:
        if self.game_time is not None:
            return self.game_time
        return datetime.combine(self.date + timedelta(days=1), time(0), timezone.utc)


@dataclass(frozen=True)
class GradedPrediction:
    league: League
    stat: str
    date: date
    raw_p: float
    p: float  # calibrated out of sample
    outcome: int
    price: int | None
    closing_fair_prob: float | None


@dataclass(frozen=True)
class FoldRecord:
    start: date
    end: date
    n_eval: int
    n_train: int
    train_max_date: date | None
    skipped: bool  # too little history: not calibrated, reported unproven
    oos_ece: float | None


@dataclass
class WalkForwardResult:
    league: League
    curves: dict[tuple[str, str], CalibrationCurve] = field(default_factory=dict)
    oos: dict[tuple[str, str], list[GradedPrediction]] = field(default_factory=dict)
    folds: dict[tuple[str, str], list[FoldRecord]] = field(default_factory=dict)
    unproven_dates: dict[tuple[str, str], list[date]] = field(default_factory=dict)

    @property
    def oos_n(self) -> dict[tuple[str, str], int]:
        return {k: len(v) for k, v in self.oos.items()}


def check_no_lookahead(train_rows: Iterable[Any], fold_start: date) -> None:
    """Raise if any training row is dated on/after the start of the fold it will calibrate."""
    for r in train_rows:
        if r.date >= fold_start:
            raise LookaheadError(f"training row dated {r.date} >= evaluated fold start {fold_start}")


def _check_rows(rows: Sequence[PredRow]) -> League:
    leagues = {r.league for r in rows}
    if len(leagues) > 1:
        raise LeagueMixError("walk_forward got NFL and NBA rows in one call; run each league separately")
    for r in rows:
        if r.feature_snapshot_time is not None and r.feature_snapshot_time > r.cutoff:
            raise LookaheadError(f"{r.league.value} {r.stat} {r.date}: features snapshotted at "
                                 f"{r.feature_snapshot_time.isoformat()} after cutoff {r.cutoff.isoformat()}")
    return next(iter(leagues))


def _folds(dates: Iterable[date], fold_key: Callable[[date], Hashable]) -> list[tuple[date, date, set]]:
    groups: dict[Hashable, set] = defaultdict(set)
    for d in dates:
        groups[fold_key(d)].add(d)
    folds = sorted(((min(g), max(g), g) for g in groups.values()), key=lambda t: t[0])
    for (s0, e0, _), (s1, _, _) in zip(folds, folds[1:]):
        if e0 >= s1:
            raise LookaheadError(f"folds overlap in time ({s0}..{e0} vs {s1}..): fold_key must group "
                                 "consecutive dates")
    return folds


def _fit(rows: Sequence[PredRow]) -> IsotonicCalibrator:
    return IsotonicCalibrator.fit([r.raw_p for r in rows], [r.outcome for r in rows])


def _run_group(league: League, stat: str, rows: list[PredRow], fold_key, min_train: int, edges, version: str,
               res: WalkForwardResult) -> None:
    rows = sorted(rows, key=lambda r: r.date)
    key = (league.value, stat)
    dates = np.array([r.date.toordinal() for r in rows])
    oos: list[GradedPrediction] = []
    folds: list[FoldRecord] = []
    unproven: list[date] = []
    for start, end, members in _folds((r.date for r in rows), fold_key):
        cut = int(np.searchsorted(dates, start.toordinal(), side="left"))
        train = rows[:cut]
        check_no_lookahead(train, start)
        ev = [r for r in rows[cut:] if r.date in members]
        tmax = train[-1].date if train else None
        if len(train) < min_train:
            folds.append(FoldRecord(start, end, len(ev), len(train), tmax, True, None))
            unproven.extend(sorted(members))
            continue
        cal = _fit(train)
        ps = cal.apply(np.array([r.raw_p for r in ev]))
        fold_oos = [GradedPrediction(r.league, r.stat, r.date, r.raw_p, float(p), r.outcome, r.price,
                                     r.closing_fair_prob) for r, p in zip(ev, ps)]
        oos += fold_oos
        folds.append(FoldRecord(start, end, len(ev), len(train), tmax, False,
                                expected_calibration_error(ps, [r.outcome for r in ev], edges)))
    full = _fit(rows)
    buckets = reliability_buckets([g.p for g in oos], [g.outcome for g in oos], edges) if oos else []
    through = rows[-1].date.isoformat()
    res.curves[key] = CalibrationCurve(league=league, stat=stat, version=f"{version}-{through}",
                                       buckets=tuple(buckets), iso_x=full.xs, iso_y=full.ys,
                                       fitted_through=through)
    res.oos[key], res.folds[key], res.unproven_dates[key] = oos, folds, unproven


def walk_forward(rows: Iterable[PredRow], *, fold_key: Callable[[date], Hashable] = lambda d: d,
                 min_train: int = 100, as_of: date | None = None, include_league_wide: bool = True,
                 edges: int | Sequence[float] = 10, version: str = "wf1") -> WalkForwardResult:
    """Point-in-time walk-forward for ONE league: a curve per stat, plus a league-wide "*" curve.
    `as_of`: ignore rows dated on/after it (build the registry as it stood that morning)."""
    rows = list(rows)
    if not rows:
        raise ValueError("no rows")
    league = _check_rows(rows)  # validates every row, even those as_of drops
    if as_of is not None:
        rows = [r for r in rows if r.date < as_of]
        if not rows:
            raise ValueError(f"no rows before {as_of}")
    res = WalkForwardResult(league=league)
    by_stat: dict[str, list[PredRow]] = defaultdict(list)
    for r in rows:
        by_stat[r.stat].append(r)
    for stat in sorted(by_stat):
        _run_group(league, stat, by_stat[stat], fold_key, min_train, edges, version, res)
    if include_league_wide:
        _run_group(league, "*", rows, fold_key, min_train, edges, version, res)
    return res


def build_registry(rows_by_league: Mapping[League, Iterable[PredRow]], **kw) -> CalibrationRegistry:
    """Run walk_forward separately for each league and collect the curves."""
    reg = CalibrationRegistry()
    for lg, rows in rows_by_league.items():
        lg = _league(lg)
        rows = list(rows)
        if not rows:
            continue
        bad = [r for r in rows if r.league is not lg]
        if bad:
            raise LeagueMixError(f"{len(bad)} {bad[0].league.value} rows passed under {lg.value}")
        for curve in walk_forward(rows, **kw).curves.values():
            reg.add(curve)
    return reg


# ---------------- threshold tuning ----------------
_FEATURE_FOR = {
    "min_carries": "projected_carries",
    "min_p_one_carry": "p_at_least_one_carry",
    "min_snap_share_l3": "snap_share_l3",
    "min_routes": "projected_routes",
    "min_target_share": "target_share",
    "min_minutes": "projected_minutes",
    "min_p_plays": "p_plays",
    "p_active_min": "p_active",
    "min_edge": "edge",
    "min_ev": "ev",
}


@dataclass(frozen=True)
class TuneRow:
    """A candidate bet with the gate inputs it had before the game."""

    league: League
    date: date
    features: Mapping[str, float]
    p: float
    outcome: int
    price: int

    def __post_init__(self) -> None:
        object.__setattr__(self, "league", _league(self.league))


@dataclass(frozen=True)
class TuneStep:
    fold_start: date
    train_max_date: date
    chosen: float
    oos_score: float | None
    n_bets: int


@dataclass(frozen=True)
class TuneResult:
    config: GateConfig
    param: str
    grid: tuple[float, ...]
    history: tuple[TuneStep, ...]
    oos_score: float | None  # profit per unit staked over all OOS folds, using each fold's past-only choice


def _profit(rows: Sequence[TuneRow]) -> float:
    from propintel.market.devig import american_to_decimal

    return float(sum((american_to_decimal(r.price) - 1) if r.outcome else -1.0 for r in rows))


def default_score(rows: Sequence[TuneRow], min_bets: int = 30) -> float | None:
    """Total profit (units) of the bets that pass; None when too few bets to judge."""
    return _profit(rows) if len(rows) >= min_bets else None


def tune_thresholds_walk_forward(rows: Iterable[TuneRow], cfg: GateConfig, param: str, grid: Sequence[float], *,
                                 feature: str | None = None, fold_key: Callable[[date], Hashable] = lambda d: d,
                                 score_fn: Callable[[Sequence[TuneRow]], float | None] = default_score,
                                 min_train_folds: int = 1, on_out_of_bounds: str = "refuse") -> TuneResult:
    """Choose a `min_*` threshold on past folds only and score it on the next fold.
    The final config is chosen on all rows and returned through `cfg.tuned` (gates are never removed:
    grid values outside GateConfig bounds are refused, or clipped with on_out_of_bounds="clip")."""
    if param not in _BOUNDS:
        raise ValueError(f"{param!r} is not a tunable gate threshold")
    feat = feature or _FEATURE_FOR.get(param)
    if feat is None:
        raise ValueError(f"no feature known for {param!r}; pass feature=")
    lo, hi = _BOUNDS[param]
    vals: list[float] = []
    for v in grid:
        if not isinstance(v, (int, float)) or isinstance(v, bool):
            raise GateConfigError(f"{param} grid value {v!r} is not a number")
        if not lo <= v <= hi:
            if on_out_of_bounds != "clip":
                raise GateConfigError(f"{param}={v} outside [{lo}, {hi}]: that would disable the gate")
            v = min(max(v, lo), hi)
        if v not in vals:
            vals.append(v)
    if not vals:
        raise ValueError("empty grid")
    rows = sorted(rows, key=lambda r: r.date)
    if any(r.league is not cfg.league for r in rows):
        raise LeagueMixError("tuning rows must all be the config's league")

    def passing(rs, t):
        return [r for r in rs if r.features.get(feat) is not None and r.features[feat] >= t]

    def best(rs):
        scored = [(score_fn(passing(rs, t)), t) for t in vals]
        scored = [(s, t) for s, t in scored if s is not None]
        if not scored:
            return getattr(cfg, param)
        top = max(s for s, _ in scored)
        return min(t for s, t in scored if s == top)  # tie -> least restrictive within bounds

    folds = _folds((r.date for r in rows), fold_key)
    history: list[TuneStep] = []
    oos_rows: list[TuneRow] = []
    for k, (start, _end, members) in enumerate(folds):
        if k < min_train_folds:
            continue
        train = [r for r in rows if r.date < start]
        check_no_lookahead(train, start)
        if not train:
            continue
        t = best(train)
        ev = passing([r for r in rows if r.date in members], t)
        oos_rows += ev
        history.append(TuneStep(start, train[-1].date, t, _profit(ev) / len(ev) if ev else None, len(ev)))
    final = best(rows)
    tuned = cfg.tuned(**{param: final})  # re-validated by GateConfig
    oos = _profit(oos_rows) / len(oos_rows) if oos_rows else None
    return TuneResult(tuned, param, tuple(vals), tuple(history), oos)
