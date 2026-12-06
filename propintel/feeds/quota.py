"""Odds API quota model and guard (spec §6, §0.2).

Cost (v4 docs): per-event / bulk odds cost = markets x regions; historical = 10 x that;
/events is free. When ``bookmakers`` is given every group of 10 books counts as one region.
The guard refuses a call *before* it is made if it would push remaining below the reserve.
"""
from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Iterable, Mapping, Sequence, Union

PLANS: dict[str, int] = {"free": 500, "20k": 20000, "100k": 100000, "5m": 5_000_000, "15m": 15_000_000}
PLAN_PRICES_USD: dict[str, int] = {"free": 0, "20k": 30, "100k": 59, "5m": 119, "15m": 249}

CountLike = Union[int, str, Sequence[str]]


class QuotaExceeded(RuntimeError):
    """The call would spend quota the reserve protects. Raised before the request."""


def _n(x: CountLike) -> int:
    if isinstance(x, int):
        return x
    if isinstance(x, str):
        return len([p for p in x.split(",") if p.strip()])
    return len(list(x))


def cost(markets: CountLike, regions: CountLike, historical: bool = False) -> int:
    c = _n(markets) * _n(regions)
    return 10 * c if historical else c


def bookmaker_region_units(bookmakers: Sequence[str]) -> int:
    return max(1, math.ceil(len(bookmakers) / 10))


class QuotaGuard:
    def __init__(self, remaining: int | None = None, used: int = 0, plan: str = "free", reserve: int = 0) -> None:
        if plan not in PLANS:
            raise ValueError(f"unknown plan {plan!r}; one of {sorted(PLANS)}")
        if reserve < 0 or used < 0:
            raise ValueError("reserve and used must be >= 0")
        self.plan = plan
        self.used = used
        self.reserve = reserve
        self.remaining = PLANS[plan] - used if remaining is None else remaining
        self.last: int | None = None

    def check(self, call_cost: int) -> None:
        if call_cost <= 0:
            return  # free endpoints cannot spend quota
        if self.remaining - call_cost < self.reserve:
            raise QuotaExceeded(
                f"call costs {call_cost}; remaining {self.remaining} would drop below reserve {self.reserve}")

    def update_from_headers(self, headers: Union[Mapping[str, str], Iterable[tuple[str, str]]]) -> None:
        items = headers.items() if isinstance(headers, Mapping) else headers
        low = {str(k).lower(): v for k, v in items}
        for hdr, attr in (("x-requests-remaining", "remaining"), ("x-requests-used", "used"),
                          ("x-requests-last", "last")):
            if hdr in low:
                try:
                    setattr(self, attr, int(float(str(low[hdr]).strip())))
                except ValueError:
                    pass  # malformed header: keep last known value

    def __repr__(self) -> str:
        return f"QuotaGuard(plan={self.plan!r}, remaining={self.remaining}, used={self.used}, reserve={self.reserve})"


@dataclass(frozen=True)
class CycleBudget:
    per_cycle: int
    per_day: int

    def per_month(self, days: float) -> float:
        return self.per_day * days


def cycle_budget(n_events: int, markets: CountLike, regions: CountLike, cycles_per_day: int) -> CycleBudget:
    per_cycle = n_events * cost(markets, regions)
    return CycleBudget(per_cycle, per_cycle * cycles_per_day)


@dataclass(frozen=True)
class PlanRecommendation:
    plan: str
    monthly_credits_needed: int
    plan_credits: int
    price_usd: int
    fits: bool


def recommend_plan(per_day_credits: int, days_per_month: float = 30, headroom: float = 0.10) -> PlanRecommendation:
    """Cheapest plan covering per_day x days x (1 + headroom). E.g. a 5-minute loop over a full
    NFL Sunday (13 games, 12 prop markets incl. alternates, 2 regions) needs the 5M tier;
    a reduced list (4 markets, 1 region, 12 h window) fits 100k."""
    need = int(math.ceil(per_day_credits * days_per_month))
    target = need * (1 + headroom)
    for plan, credits in sorted(PLANS.items(), key=lambda kv: kv[1]):
        if credits >= target:
            return PlanRecommendation(plan, need, credits, PLAN_PRICES_USD[plan], True)
    return PlanRecommendation("15m", need, PLANS["15m"], PLAN_PRICES_USD["15m"], False)
