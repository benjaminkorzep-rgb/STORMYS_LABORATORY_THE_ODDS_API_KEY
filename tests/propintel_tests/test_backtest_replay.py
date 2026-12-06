"""Generic point-in-time replay runner. Written before backtest/replay.py."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone

import pytest

from propintel.backtest.replay import (
    NoHistory,
    PointInTimeView,
    ReplayPick,
    replay_dates,
)
from propintel.backtest.walkforward import LookaheadError
from propintel.core.types import League

UTC = timezone.utc
D0 = date(2025, 10, 5)


@dataclass(frozen=True)
class Rec:
    fetched_at: datetime
    value: float


def cutoff(d):
    return datetime.combine(d, time(16, 0), UTC)


def test_view_hides_records_after_cutoff():
    c = cutoff(D0)
    recs = [Rec(c - timedelta(hours=1), 1.0), Rec(c, 2.0), Rec(c + timedelta(seconds=1), 3.0)]
    v = PointInTimeView.from_records(c, recs, time_of=lambda r: r.fetched_at)
    assert [r.value for r in v.records] == [1.0, 2.0]
    assert v.latest_time == c
    with pytest.raises(ValueError):
        PointInTimeView(datetime(2025, 10, 5, 16), ())


def _snapshot(history):
    def fn(d):
        recs = history.get(d)
        if recs is None:
            raise NoHistory(f"no data for {d}")
        return PointInTimeView.from_records(cutoff(d), recs, time_of=lambda r: r.fetched_at)
    return fn


def _evaluate(view):
    out = []
    for r in view.records:
        lg = League.NFL if r.value < 100 else League.NBA
        stat = "rush_yds" if lg is League.NFL else "pts"
        out.append(ReplayPick(lg, stat, f"{lg.value}-{r.value}", p=0.6, price=100,
                              input_time=r.fetched_at, closing_fair_prob=0.55))
    return out


def test_replay_runs_dates_grades_and_lists_unproven():
    d1, d2, d3 = D0, D0 + timedelta(days=7), D0 + timedelta(days=14)
    hist = {d1: [Rec(cutoff(d1) - timedelta(hours=2), 1.0), Rec(cutoff(d1) - timedelta(hours=2), 150.0)],
            d3: [Rec(cutoff(d3) - timedelta(hours=1), 2.0)]}
    outcomes = {"NFL-1.0": 1, "NBA-150.0": 0, "NFL-2.0": None}  # last one not graded yet
    rep = replay_dates([d3, d1, d2], _snapshot(hist), _evaluate, outcome_fn=lambda p: outcomes[p.key])
    assert rep.dates_run == [d1, d3]  # sorted, d2 had no history
    assert rep.unproven_dates == [d2]
    assert rep.n_picks == 3 and rep.n_graded == 2 and rep.n_ungraded == 1
    assert set(rep.metrics) == {"NFL", "NBA"}  # per league, never pooled
    assert rep.metrics["NFL"].n == 1 and rep.metrics["NFL"].roi == pytest.approx(1.0)
    assert rep.metrics["NBA"].roi == pytest.approx(-1.0)
    assert rep.metrics["NFL"].clv == pytest.approx(0.05)
    assert [r.date for r in rep.per_date] == [d1, d3]
    assert rep.per_date[0].n_picks == 2


def test_empty_view_counts_as_no_history():
    d1 = D0
    hist = {d1: [Rec(cutoff(d1) + timedelta(hours=1), 1.0)]}  # only post-cutoff data exists
    rep = replay_dates([d1], _snapshot(hist), _evaluate)
    assert rep.dates_run == [] and rep.unproven_dates == [d1]


def test_pick_using_post_cutoff_input_raises():
    d1 = D0
    hist = {d1: [Rec(cutoff(d1) - timedelta(hours=1), 1.0)]}

    def cheat(view):
        return [ReplayPick(League.NFL, "rush_yds", "x", p=0.6, price=100,
                           input_time=view.cutoff + timedelta(minutes=1), outcome=1)]
    with pytest.raises(LookaheadError):
        replay_dates([d1], _snapshot(hist), cheat)


def test_metrics_by_stat_table_per_league():
    d1 = D0
    hist = {d1: [Rec(cutoff(d1) - timedelta(hours=1), v) for v in (1.0, 2.0, 150.0)]}
    rep = replay_dates([d1], _snapshot(hist), _evaluate, outcome_fn=lambda p: 1)
    assert set(rep.by_stat) == {("NFL", "rush_yds"), ("NBA", "pts")}
    assert rep.by_stat[("NFL", "rush_yds")].n == 2
