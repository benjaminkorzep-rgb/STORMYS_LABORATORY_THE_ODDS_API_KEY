"""Quota guard: cost model, pre-call trip, header updates, plan sizing (spec §6)."""
from __future__ import annotations

import pytest

from propintel.feeds.odds_api import NFL_PROP_MARKETS
from propintel.feeds.quota import (
    PLAN_PRICES_USD, PLANS, QuotaExceeded, QuotaGuard, cost, cycle_budget, recommend_plan,
)


def test_plans_and_prices():
    assert PLANS == {"free": 500, "20k": 20000, "100k": 100000, "5m": 5_000_000, "15m": 15_000_000}
    assert PLAN_PRICES_USD == {"free": 0, "20k": 30, "100k": 59, "5m": 119, "15m": 249}


def test_cost_model():
    assert cost(3, 1) == 3
    assert cost(["player_rush_yds", "player_receptions"], ["us", "us2"]) == 4
    assert cost("player_rush_yds,player_receptions", "us") == 2
    assert cost(3, 1, historical=True) == 30
    assert cost(2, 2, historical=True) == 40


def test_guard_trips_before_quota_is_spent():
    g = QuotaGuard(remaining=12, used=488, plan="free", reserve=5)
    g.check(7)  # 12 - 7 == 5 == reserve: allowed
    with pytest.raises(QuotaExceeded):
        g.check(8)
    assert g.remaining == 12  # nothing was spent by the refused check


def test_zero_cost_call_never_trips():
    QuotaGuard(remaining=0, plan="free", reserve=50).check(0)


def test_default_remaining_from_plan():
    assert QuotaGuard(plan="20k", used=100).remaining == 19900


def test_unknown_plan_rejected():
    with pytest.raises(ValueError):
        QuotaGuard(plan="gold")


def test_update_from_headers_case_insensitive():
    g = QuotaGuard(plan="20k")
    g.update_from_headers({"X-Requests-Remaining": "19870", "x-requests-used": "130", "X-REQUESTS-LAST": "10"})
    assert (g.remaining, g.used, g.last) == (19870, 130, 10)
    g.update_from_headers([("x-requests-remaining", "19860"), ("X-Requests-Used", "140")])
    assert (g.remaining, g.used, g.last) == (19860, 140, 10)  # missing header keeps old value


def test_update_ignores_garbage():
    g = QuotaGuard(plan="20k", used=5)
    g.update_from_headers({"x-requests-remaining": "n/a"})
    assert g.remaining == 19995


def test_cycle_budget_math():
    b = cycle_budget(n_events=13, markets=12, regions=2, cycles_per_day=288)
    assert b.per_cycle == 312
    assert b.per_day == 312 * 288


def test_full_nfl_sunday_5min_loop_needs_5m_tier_or_reduced_markets():
    """A 5-minute loop (288 cycles/day) over a 13-game Sunday with every NFL prop market
    and its alternate, 2 regions, ~5 Sundays/month blows through 100k: the 5M tier is needed."""
    full_markets = list(NFL_PROP_MARKETS) + [m + "_alternate" for m in NFL_PROP_MARKETS]
    assert len(full_markets) == 12
    full = cycle_budget(13, full_markets, ["us", "us2"], cycles_per_day=24 * 12)
    assert full.per_day * 5 > PLANS["100k"]
    rec = recommend_plan(full.per_day, days_per_month=5)
    assert rec.plan == "5m" and rec.fits and rec.price_usd == 119

    # Reduced list: 4 core markets, 1 region, 12-hour window → fits 100k.
    reduced = cycle_budget(13, 4, 1, cycles_per_day=12 * 12)
    rec2 = recommend_plan(reduced.per_day, days_per_month=5)
    assert rec2.plan == "100k" and rec2.monthly_credits_needed <= PLANS["100k"]


def test_recommend_plan_over_largest_tier_does_not_fit():
    rec = recommend_plan(10_000_000, days_per_month=30)
    assert rec.plan == "15m" and not rec.fits
