"""Walk-forward threshold tuning: past folds choose, the next fold scores; gates are never removed.
Written before backtest/walkforward.py::tune_thresholds_walk_forward."""
from __future__ import annotations

from datetime import date, timedelta

import numpy as np
import pytest

from propintel.backtest.walkforward import TuneRow, tune_thresholds_walk_forward
from propintel.core.types import League, LeagueMixError
from propintel.gates.config import GateConfig, GateConfigError

START = date(2025, 9, 7)


def tune_rows(n_dates=12, per_date=800, seed=0, league=League.NFL, cut=10.0):
    """The model's 0.56 is real only for backs projected >= `cut` carries; below that it is a coin flip
    priced at +100 minus vig (-110)."""
    rng = np.random.default_rng(seed)
    rows = []
    for k in range(n_dates):
        d = START + timedelta(days=7 * k)
        carries = rng.uniform(0, 25, per_date)
        p_true = np.where(carries >= cut, 0.62, 0.40)
        y = rng.uniform(0, 1, per_date) < p_true
        for c, o in zip(carries, y):
            rows.append(TuneRow(league, d, {"projected_carries": float(c), "projected_minutes": 30.0},
                                0.56, int(o), -110))
    return rows


def test_tuning_finds_the_real_cutoff_and_keeps_every_gate():
    cfg = GateConfig.default(League.NFL)
    res = tune_thresholds_walk_forward(tune_rows(), cfg, "min_carries", [4, 6, 8, 10, 12, 14])
    assert res.config.min_carries in (10, 12)
    assert res.config.version.endswith("+tuned")
    assert res.config.league is League.NFL
    # nothing else changed: every other gate is still there with its value
    for k, v in cfg.to_dict().items():
        if k not in ("min_carries", "version"):
            assert res.config.to_dict()[k] == v
    assert res.history and all(h.train_max_date < h.fold_start for h in res.history)
    assert res.oos_score is not None


def test_history_choices_use_past_only():
    # Regime: early weeks reward cut=4, later weeks cut=12. The first later fold must still pick
    # the early answer because it has not seen the new regime yet.
    early = tune_rows(n_dates=6, cut=4.0, seed=1)
    late = [r.__class__(r.league, r.date + timedelta(days=42), r.features, r.p, r.outcome, r.price)
            for r in tune_rows(n_dates=6, cut=12.0, seed=2)]
    res = tune_thresholds_walk_forward(early + late, GateConfig.default(League.NFL), "min_carries",
                                       [4, 8, 12])
    first_late = next(h for h in res.history if h.fold_start == START + timedelta(days=42))
    assert first_late.chosen == 4


def test_grid_with_zero_is_refused():
    cfg = GateConfig.default(League.NFL)
    with pytest.raises(GateConfigError):
        tune_thresholds_walk_forward(tune_rows(n_dates=3, per_date=50), cfg, "min_carries", [0, 8, 12])


def test_grid_with_zero_can_be_clipped_to_the_floor():
    cfg = GateConfig.default(League.NFL)
    res = tune_thresholds_walk_forward(tune_rows(n_dates=4, per_date=200), cfg, "min_carries", [0, 8, 12],
                                       on_out_of_bounds="clip")
    assert 0 not in res.grid and 1 in res.grid
    assert res.config.min_carries >= 1


def test_only_threshold_params_tunable():
    cfg = GateConfig.default(League.NFL)
    with pytest.raises(ValueError):
        tune_thresholds_walk_forward(tune_rows(n_dates=3, per_date=10), cfg, "version", ["x"])
    with pytest.raises(ValueError):
        tune_thresholds_walk_forward(tune_rows(n_dates=3, per_date=10), cfg, "league", [1])


def test_league_mismatch_raises():
    cfg = GateConfig.default(League.NBA)
    with pytest.raises(LeagueMixError):
        tune_thresholds_walk_forward(tune_rows(n_dates=3, per_date=10), cfg, "min_minutes", [20, 24])
