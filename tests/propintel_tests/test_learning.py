"""Spec §7: every pick graded (result, close, CLV); ship rule; quarter Kelly max."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

from propintel.core.types import League
from propintel.learning.grading import GradeLedger, Pick, grade_pick
from propintel.learning.loop import LearningLoop, LookaheadRefitError
from propintel.learning.ship import ModelScore, should_ship

UTC = timezone.utc
NOW = datetime(2026, 12, 7, 12, tzinfo=UTC)


def pick(**kw):
    base = dict(pick_id="p1", list_name="locked", league=League.NFL, event_id="e1", player="A", stat="rush_yds",
                side="over", line=19.5, price=-110, book="pinnacle", model_prob=0.58, fair_prob=0.50,
                model_version="nfl-sim-1", made_at=NOW - timedelta(hours=5))
    base.update(kw)
    return Pick(**base)


def test_over_win_loss_push_void():
    assert grade_pick(pick(), actual=25, played=True, closing=(-130, 110)).result == "win"
    assert grade_pick(pick(), actual=10, played=True, closing=(-130, 110)).result == "loss"
    assert grade_pick(pick(line=20.0), actual=20, played=True, closing=(-130, 110)).result == "push"
    assert grade_pick(pick(), actual=0, played=False, closing=(-130, 110)).result == "void"
    assert grade_pick(pick(side="under"), actual=10, played=True, closing=(-130, 110)).result == "win"


def test_clv_positive_when_line_moves_our_way():
    g = grade_pick(pick(price=-110), actual=25, played=True, closing=(-150, 125))
    assert g.clv > 0
    g2 = grade_pick(pick(price=-110), actual=25, played=True, closing=(120, -145))
    assert g2.clv < 0


def test_profit_at_offered_price():
    assert abs(grade_pick(pick(price=150), actual=30, played=True, closing=(150, -180)).profit - 1.5) < 1e-9
    assert grade_pick(pick(), actual=1, played=True, closing=(-110, -110)).profit == -1.0


def test_ledger_grades_every_list(tmp_path):
    led = GradeLedger(tmp_path / "grades.jsonl")
    for name in ("locked", "live", "per_game", "lab"):
        led.append(grade_pick(pick(pick_id=name, list_name=name), actual=25, played=True, closing=(-120, 100)))
    assert {g.list_name for g in led.read()} == {"locked", "live", "per_game", "lab"}
    with pytest.raises(ValueError):  # append-only: same pick graded twice is refused
        led.append(grade_pick(pick(pick_id="lab", list_name="lab"), actual=25, played=True, closing=(-120, 100)))


def test_metrics_by_league_and_bucket(tmp_path):
    led = GradeLedger(tmp_path / "g.jsonl")
    for i in range(40):
        led.append(grade_pick(pick(pick_id=f"n{i}", model_prob=0.6), actual=25 if i % 5 else 0, played=True,
                              closing=(-120, 100)))
        led.append(grade_pick(pick(pick_id=f"b{i}", league=League.NBA, stat="pts", model_prob=0.55),
                              actual=30 if i % 2 else 0, played=True, closing=(-110, -110)))
    m = led.metrics()
    assert set(m) == {"NFL", "NBA"}
    nfl = m["NFL"]["rush_yds"]
    for k in ("n", "log_loss", "brier", "ece", "hit_rate", "roi", "clv"):
        assert k in nfl["all"]
    assert nfl["all"]["n"] == 40 and abs(nfl["all"]["hit_rate"] - 0.8) < 1e-9
    assert "0.6-0.7" in nfl["buckets"]


def test_ship_rule_needs_300_and_both_metrics():
    cur = ModelScore(n=500, log_loss=0.690, mean_clv=0.010)
    assert should_ship(cur, ModelScore(n=320, log_loss=0.680, mean_clv=0.015)).ship
    assert not should_ship(cur, ModelScore(n=299, log_loss=0.600, mean_clv=0.050)).ship  # too few
    assert not should_ship(cur, ModelScore(n=400, log_loss=0.680, mean_clv=0.005)).ship  # CLV worse
    assert not should_ship(cur, ModelScore(n=400, log_loss=0.700, mean_clv=0.050)).ship  # log loss worse
    d = should_ship(cur, ModelScore(n=400, log_loss=0.700, mean_clv=0.050))
    assert "log loss" in d.reason


def test_learning_loop_cadence_and_point_in_time():
    calls = []
    loop = LearningLoop(
        refit_rates=lambda league, cutoff: calls.append(("rates", league, cutoff)),
        refit_calibration=lambda league, stat, cutoff: calls.append(("cal", league, stat, cutoff)),
        stats={League.NFL: ["rush_yds"], League.NBA: ["pts", "reb"]},
    )
    sunday = datetime(2026, 12, 6, 9, tzinfo=UTC)
    ran = loop.tick(sunday)
    assert ("rates", League.NFL, sunday) in calls and ("rates", League.NBA, sunday) in calls
    assert sum(1 for c in calls if c[0] == "cal") == 3  # weekly calibration per league per prop type
    calls.clear()
    loop.tick(sunday + timedelta(hours=3))  # same night: nothing new
    assert calls == []
    loop.tick(sunday + timedelta(days=1))  # next night: rates only
    assert [c[0] for c in calls] == ["rates", "rates"]
    with pytest.raises(LookaheadRefitError):
        loop.tick(sunday)  # time going backwards = refit on future data
