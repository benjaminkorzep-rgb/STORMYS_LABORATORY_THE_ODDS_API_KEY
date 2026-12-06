"""api.weather.gov client and stadium table (spec §6)."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from propintel.core.clock import FixedClock
from propintel.feeds.http import RecordedTransport
from propintel.feeds.weather import (
    STADIUMS, USER_AGENT, WeatherClient, WeatherUnavailable, parse_wind_mph, refresh_interval,
)

UTC = timezone.utc
FIX = Path(__file__).resolve().parents[2] / "data" / "fixtures" / "weather"
NOW = datetime(2026, 12, 6, 17, 0, tzinfo=UTC)
KICK = datetime(2026, 12, 6, 18, 0, tzinfo=UTC)  # 13:00 EST


def client():
    t = RecordedTransport.from_files({
        "/points/42.7738,-78.787": FIX / "points_buf.json",
        "/gridpoints/BUF/36,45/forecast/hourly": FIX / "hourly_buf.json",
    })
    return WeatherClient(t, FixedClock(NOW)), t


def test_parse_wind():
    assert parse_wind_mph("15 mph") == 15
    assert parse_wind_mph("10 to 20 mph") == 20
    assert parse_wind_mph("0 mph") == 0
    assert parse_wind_mph("Calm") == 0
    with pytest.raises(ValueError):
        parse_wind_mph("breezy")


def test_stadium_table():
    assert len(STADIUMS) == 32
    assert STADIUMS["DET"].roof == "dome" and STADIUMS["NO"].roof == "dome"
    assert STADIUMS["DAL"].roof == "retractable" and STADIUMS["GB"].roof == "open"
    for s in STADIUMS.values():
        assert 24 < s.lat < 49 and -125 < s.lon < -66


def test_forecast_at_kickoff_hour():
    c, t = client()
    r = c.stadium_weather("BUF", KICK)
    assert r.wind_mph == 20 and r.temp_f == 31 and not r.dome
    assert r.stamp.source == "api.weather.gov" and r.stamp.fetched_at == NOW
    assert r.stamp.as_of == datetime(2026, 12, 6, 14, 5, tzinfo=UTC)
    assert len(t.calls) == 2
    for _, headers in t.calls:
        assert headers["User-Agent"] == USER_AGENT
    assert USER_AGENT == "propintel/0.1 (research)" and "@" not in USER_AGENT


def test_dome_skips_network():
    c, t = client()
    r = c.stadium_weather("DET", KICK)
    assert r.dome and r.wind_mph == 0 and t.calls == []


def test_kickoff_outside_forecast():
    c, _ = client()
    with pytest.raises(WeatherUnavailable):
        c.stadium_weather("BUF", KICK + timedelta(days=3))


def test_refresh_interval():
    assert refresh_interval(KICK - timedelta(hours=2), KICK) == timedelta(minutes=15)
    assert refresh_interval(KICK - timedelta(hours=6), KICK) == timedelta(minutes=60)
