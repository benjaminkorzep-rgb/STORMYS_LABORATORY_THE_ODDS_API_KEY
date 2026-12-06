"""Walk-forward, point-in-time calibration backtest. Written before backtest/walkforward.py.

Folds are ordered by date; fold k is calibrated with an isotonic map fitted only on
rows dated before the fold starts, then scored out of sample. Leagues are never pooled.
"""
from __future__ import annotations

from datetime import date, datetime, time, timedelta, timezone

import numpy as np
import pytest

from propintel.backtest.walkforward import (
    LookaheadError,
    PredRow,
    build_registry,
    check_no_lookahead,
    walk_forward,
)
from propintel.calibration.registry import CalibrationCurve, CalibrationRegistry
from propintel.core.types import League, LeagueMixError

UTC = timezone.utc
START = date(2025, 9, 7)


def make_rows(league=League.NFL, stat="rush_yds", n_dates=30, per_date=2000, truth=lambda r: r,
              seed=0, step_days=7, start=START, lo=0.02, hi=0.98):
    rng = np.random.default_rng(seed)
    rows = []
    for k in range(n_dates):
        d = start + timedelta(days=step_days * k)
        raw = rng.uniform(lo, hi, per_date)
        y = rng.uniform(0, 1, per_date) < truth(raw)
        snap = datetime.combine(d, time(12, 0), UTC)
        game = datetime.combine(d, time(17, 0), UTC)
        for r, o in zip(raw, y):
            rows.append(PredRow(league, stat, d, float(r), int(o), -110, float(truth(np.array([r]))[0]),
                                snap, game_time=game))
    return rows


def overconfident(r):
    return 0.5 + 0.6 * (r - 0.5)


# ---------- synthetic calibration ----------
def test_perfectly_calibrated_generator_stays_calibrated():
    res = walk_forward(make_rows(n_dates=30, per_date=4000))
    curve = res.curves[("NFL", "rush_yds")]
    assert isinstance(curve, CalibrationCurve)
    assert curve.ece < 0.02
    assert all(b.error < 0.03 for b in curve.buckets if b.n >= 1000)
    assert sum(b.n for b in curve.buckets) == res.oos_n[("NFL", "rush_yds")]


def test_overconfident_generator_fixed_out_of_sample():
    rows = make_rows(n_dates=30, per_date=3000, truth=overconfident, seed=11)
    from propintel.calibration.metrics import expected_calibration_error
    raw_ece = expected_calibration_error([r.raw_p for r in rows], [r.outcome for r in rows])
    assert raw_ece > 0.08  # large raw error
    res = walk_forward(rows)
    curve = res.curves[("NFL", "rush_yds")]
    assert curve.ece < 0.02  # isotonic fixes it out of sample
    assert all(b.error < 0.03 for b in curve.buckets if b.n >= 1000)
    # the fitted map approximates the truth
    for q in (0.2, 0.5, 0.8):
        assert curve.calibrate(q) == pytest.approx(overconfident(q), abs=0.03)


def test_oos_rows_carry_raw_and_calibrated_probability():
    res = walk_forward(make_rows(n_dates=6, per_date=300, truth=overconfident))
    oos = res.oos[("NFL", "rush_yds")]
    assert oos and all(0 <= g.p <= 1 for g in oos)
    assert all(g.league is League.NFL and g.stat == "rush_yds" for g in oos)
    assert any(abs(g.p - g.raw_p) > 0.01 for g in oos)


# ---------- point in time ----------
def test_each_fold_trained_strictly_before_it_starts():
    res = walk_forward(make_rows(n_dates=8, per_date=200))
    folds = res.folds[("NFL", "rush_yds")]
    assert len(folds) == 8
    assert folds[0].n_train == 0 and folds[0].skipped  # first fold: no history -> unproven
    for f in folds[1:]:
        assert f.train_max_date < f.start
        assert f.n_train == 200 * folds.index(f)
    assert START in res.unproven_dates[("NFL", "rush_yds")]


def test_min_train_marks_thin_folds_unproven():
    res = walk_forward(make_rows(n_dates=5, per_date=100), min_train=250)
    folds = res.folds[("NFL", "rush_yds")]
    assert [f.skipped for f in folds] == [True, True, True, False, False]
    assert res.oos_n[("NFL", "rush_yds")] == 200


def test_regime_change_is_not_seen_in_advance():
    # Outcomes flip after date 10. With no lookahead the first flipped fold is scored with a map
    # fitted on the old regime and must look badly calibrated.
    rows = make_rows(n_dates=10, per_date=2000, seed=2)
    flipped = make_rows(n_dates=5, per_date=2000, seed=3, truth=lambda r: 1 - r,
                        start=START + timedelta(days=70))
    res = walk_forward(rows + flipped)
    first_flip = next(f for f in res.folds[("NFL", "rush_yds")] if f.start == START + timedelta(days=70))
    assert first_flip.oos_ece > 0.25


def test_snapshot_after_game_cutoff_raises():
    rows = make_rows(n_dates=3, per_date=10)
    bad = rows[5]
    rows[5] = PredRow(bad.league, bad.stat, bad.date, bad.raw_p, bad.outcome, bad.price,
                      bad.closing_fair_prob, bad.game_time + timedelta(seconds=1), game_time=bad.game_time)
    with pytest.raises(LookaheadError):
        walk_forward(rows)


def test_snapshot_after_end_of_game_date_raises_when_no_game_time():
    d = START
    late = datetime.combine(d + timedelta(days=1), time(0, 0, 1), UTC)
    with pytest.raises(LookaheadError):
        walk_forward([PredRow(League.NBA, "pts", d, 0.5, 1, -110, 0.5, late)])


def test_naive_snapshot_time_rejected():
    with pytest.raises(ValueError):
        PredRow(League.NBA, "pts", START, 0.5, 1, -110, 0.5, datetime(2025, 9, 7, 12))


def test_check_no_lookahead_guard():
    rows = make_rows(n_dates=3, per_date=5)
    check_no_lookahead(rows[:5], START + timedelta(days=7))
    with pytest.raises(LookaheadError):
        check_no_lookahead(rows[:10], START + timedelta(days=7))


def test_interleaved_folds_raise():
    rows = make_rows(n_dates=4, per_date=10, step_days=1)
    with pytest.raises(LookaheadError):
        walk_forward(rows, fold_key=lambda d: d.toordinal() % 2)  # folds {0,2} and {1,3} overlap


def test_weekly_fold_key_groups_dates():
    rows = make_rows(n_dates=21, per_date=20, step_days=1)
    res = walk_forward(rows, fold_key=lambda d: d.isocalendar()[:2])
    folds = res.folds[("NFL", "rush_yds")]
    assert len(folds) in (3, 4)
    assert all(f.train_max_date is None or f.train_max_date < f.start for f in folds)


def test_as_of_excludes_future_rows():
    rows = make_rows(n_dates=10, per_date=50)
    cut = START + timedelta(days=35)
    res = walk_forward(rows, as_of=cut)
    curve = res.curves[("NFL", "rush_yds")]
    assert curve.fitted_through == (cut - timedelta(days=7)).isoformat()
    assert all(f.start < cut for f in res.folds[("NFL", "rush_yds")])


def test_fitted_through_is_last_training_date():
    res = walk_forward(make_rows(n_dates=4, per_date=50))
    assert res.curves[("NFL", "rush_yds")].fitted_through == (START + timedelta(days=21)).isoformat()


# ---------- leagues never pooled ----------
def test_mixed_leagues_in_one_call_raise():
    rows = make_rows(n_dates=3, per_date=10) + make_rows(League.NBA, "pts", n_dates=3, per_date=10)
    with pytest.raises(LeagueMixError):
        walk_forward(rows)


def test_build_registry_keeps_leagues_separate():
    nfl = make_rows(League.NFL, "rush_yds", n_dates=12, per_date=2000, truth=overconfident, seed=4)
    nba = make_rows(League.NBA, "pts", n_dates=12, per_date=2000, seed=5)  # calibrated already
    reg = build_registry({League.NFL: nfl, League.NBA: nba})
    assert isinstance(reg, CalibrationRegistry)
    assert set(reg.curves) == {("NFL", "rush_yds"), ("NFL", "*"), ("NBA", "pts"), ("NBA", "*")}
    assert reg.calibrate(League.NFL, "rush_yds", 0.9) == pytest.approx(overconfident(0.9), abs=0.04)
    assert reg.calibrate(League.NBA, "pts", 0.9) == pytest.approx(0.9, abs=0.04)


def test_build_registry_rejects_wrong_league_rows():
    nba_rows = make_rows(League.NBA, "pts", n_dates=2, per_date=5)
    with pytest.raises(LeagueMixError):
        build_registry({League.NFL: nba_rows})


def test_stat_must_belong_to_league():
    with pytest.raises(LeagueMixError):
        PredRow(League.NBA, "rush_yds", START, 0.5, 1, -110, 0.5,
                datetime.combine(START, time(12), UTC))


def test_league_wide_curve_pools_stats_within_one_league_only():
    rows = (make_rows(League.NFL, "rush_yds", n_dates=4, per_date=100)
            + make_rows(League.NFL, "rec_yds", n_dates=4, per_date=100, seed=9))
    res = walk_forward(rows)
    assert res.oos_n[("NFL", "*")] == res.oos_n[("NFL", "rush_yds")] + res.oos_n[("NFL", "rec_yds")]
    res2 = walk_forward(rows, include_league_wide=False)
    assert ("NFL", "*") not in res2.curves
