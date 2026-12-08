"""Real-data market baseline: Pinnacle NBA props with results (data/history/pinnacle_hf, CC-BY-4.0)."""
from __future__ import annotations

import math

import pytest

from propintel.backtest.pinnacle import STAT_MAP, load_rows, market_baseline

ROWS = load_rows()


def test_loads_only_nba_and_maps_stats():
    assert len(ROWS) == 2278
    assert {r.stat for r in ROWS} <= set(STAT_MAP.values()) == {"pts", "reb", "ast", "fg3m", "pra"}
    assert all(r.league == "NBA" for r in ROWS)


def test_rows_are_point_in_time_consistent():
    for r in ROWS:
        assert r.opened_at <= r.closed_at <= r.start_time
        assert 0 < r.close_fair_over < 1


def test_our_devig_reproduces_publisher_fair_within_tolerance():
    b = market_baseline(ROWS)
    # publisher's method is unstated; power/Shin should sit close to it on two-way markets
    assert b["devig_vs_publisher"]["power_mae"] < 0.02
    assert b["devig_vs_publisher"]["shin_mae"] < 0.02


def test_reliability_buckets_and_aggregate():
    b = market_baseline(ROWS)
    agg = b["all"]
    assert agg["n"] > 2000
    assert abs(agg["mean_fair_over"] - agg["over_rate"]) < 0.03  # card: 44.5% vs 44.4%
    assert sum(x["n"] for x in b["buckets"]) == agg["n"]
    for x in b["buckets"]:
        assert set(x) >= {"lo", "hi", "n", "mean_pred", "hit_rate", "error"}
    assert set(b["by_stat"]) == {"pts", "reb", "ast", "fg3m", "pra"}


def test_line_moves_and_clv_direction_are_reported():
    b = market_baseline(ROWS)
    mv = b["moves"]
    assert 0 <= mv["share_line_moved"] <= 1 and mv["n"] == len(ROWS)
    assert "over_rate_when_fair_rose" in mv and "over_rate_when_fair_fell" in mv


def test_longshot_section():
    b = market_baseline(ROWS)
    ls = b["longshot_overs"]
    assert ls["fair_lt"] == 0.35 and ls["n"] > 0 and not math.isnan(ls["over_rate"])
