"""Shared test builders. Keep these tiny and explicit."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

import numpy as np
import pytest

from propintel.calibration.registry import BucketStat, CalibrationCurve, CalibrationRegistry
from propintel.core.types import FeedStamp, League, Opportunity, Projection, PropQuote

UTC = timezone.utc
T0 = datetime(2026, 12, 6, 17, 0, tzinfo=UTC)  # Sunday 12:00 ET


def stamp(at: datetime = T0, source: str = "test", lag_s: int = 0) -> FeedStamp:
    return FeedStamp(source=source, fetched_at=at, as_of=at - timedelta(seconds=lag_s))


def quote(
    league: League = League.NFL,
    player: str = "Player A",
    market: str = "player_rush_yds",
    side: str = "over",
    line: float = 19.5,
    price: int = -110,
    opp: int | None = -110,
    book: str = "pinnacle",
    event_id: str = "evt1",
    fetched: datetime = T0,
    commence: datetime = T0 + timedelta(hours=4),
) -> PropQuote:
    return PropQuote(
        league=league,
        event_id=event_id,
        home_team="Home",
        away_team="Away",
        commence_time=commence,
        player=player,
        market=market,
        side=side,
        line=line,
        price=price,
        book=book,
        stamp=stamp(fetched, "the-odds-api:v4"),
        opposite_price=opp,
    )


def projection(
    league: League = League.NFL,
    player: str = "Player A",
    stat: str = "rush_yds",
    samples=None,
    p_active: float = 0.99,
    opp: Opportunity | None = None,
) -> Projection:
    if samples is None:
        rng = np.random.default_rng(0)
        samples = rng.normal(40, 15, 20000).clip(0)
    samples = np.asarray(samples, dtype=float)
    if opp is None:
        if league is League.NFL:
            opp = Opportunity(projected_carries=14, p_at_least_one_carry=0.995, snap_share_l3=0.55,
                              projected_routes=20, target_share=0.15)
        else:
            opp = Opportunity(projected_minutes=32, p_plays=0.97)
    return Projection(
        league=league, player=player, stat=stat, model_version="test-1", p_active=p_active,
        opportunity=opp, samples=samples, p_zero=float((samples == 0).mean()), mean=float(samples.mean()),
        stamps=(stamp(T0, "injury-report"),),
    )


def good_curve(league: League, stat: str = "*", n: int = 500, err: float = 0.01) -> CalibrationCurve:
    buckets = []
    for i in range(10):
        lo, hi = i / 10, (i + 1) / 10
        mid = (lo + hi) / 2
        buckets.append(BucketStat(lo=lo, hi=hi, n=n, mean_pred=mid, hit_rate=mid - err))
    return CalibrationCurve(league=league, stat=stat, version="cal-test", buckets=tuple(buckets),
                            iso_x=(0.0, 1.0), iso_y=(0.0, 1.0))


@pytest.fixture
def registry() -> CalibrationRegistry:
    r = CalibrationRegistry()
    r.add(good_curve(League.NFL))
    r.add(good_curve(League.NBA))
    return r
