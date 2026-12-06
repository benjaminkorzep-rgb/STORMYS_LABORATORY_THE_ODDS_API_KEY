"""Injury designations → P(active) priors (spec §6)."""
from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from propintel.core.clock import FixedClock
from propintel.core.types import League
from propintel.feeds.injuries import (
    NBA_P_ACTIVE, NFL_P_ACTIVE, current_availability, p_active, parse_report, refresh_interval,
)

UTC = timezone.utc
FIX = Path(__file__).resolve().parents[2] / "data" / "fixtures" / "injuries"
CLOCK = FixedClock(datetime(2026, 12, 6, 17, 0, tzinfo=UTC))


def load(name):
    return json.loads((FIX / name).read_text())


def test_nfl_table():
    assert p_active(League.NFL, "Out") == 0.0
    assert p_active(League.NFL, "Doubtful") == 0.10
    assert p_active(League.NFL, "questionable") == 0.75
    assert p_active(League.NFL, None) == 0.99
    assert p_active(League.NFL, "") == 0.99
    assert p_active(League.NFL, "Inactive") == 0.0
    assert p_active(League.NFL, "Active") == 1.0
    assert set(NFL_P_ACTIVE) >= {"out", "doubtful", "questionable", "inactive", "active"}


def test_nba_table():
    vals = {"Out": 0.0, "Doubtful": 0.10, "Questionable": 0.55, "Probable": 0.92, "Available": 1.0}
    for s, p in vals.items():
        assert p_active(League.NBA, s) == p
    assert p_active(League.NBA, None) == 0.97
    assert set(NBA_P_ACTIVE) >= {s.lower() for s in vals}


def test_unknown_status_raises():
    with pytest.raises(ValueError):
        p_active(League.NBA, "Maybe")


def test_parse_nfl_report():
    recs = parse_report(load("nfl_game_status_fri.json"), CLOCK)
    by = {r.player: r for r in recs}
    assert by["Darius Kane"].p_active == 0.75 and by["Darius Kane"].team == "BUF"
    assert by["Tyler Moss"].p_active == 0.99  # no designation
    assert by["Rome Walters"].p_active == 0.0
    s = by["Jalen Price"].stamp
    assert s.source == "nfl:injury-report" and s.fetched_at == CLOCK.now()
    assert s.as_of == datetime(2026, 12, 4, 20, 30, tzinfo=UTC)
    assert all(r.league is League.NFL for r in recs)


def test_inactives_override_friday_report():
    recs = parse_report(load("nfl_game_status_fri.json"), CLOCK) + parse_report(load("nfl_inactives.json"), CLOCK)
    cur = current_availability(recs)
    assert cur[("NFL", "BUF", "Darius Kane")].p_active == 1.0
    assert cur[("NFL", "KC", "Jalen Price")].p_active == 0.0
    assert cur[("NFL", "BUF", "Tyler Moss")].p_active == 0.99


def test_parse_nba_report():
    recs = parse_report(load("nba_injury_report.json"), CLOCK)
    by = {r.player: r.p_active for r in recs}
    assert by == {"Evan Brooks": 0.92, "Marco Diaz": 0.55, "Leo Grant": 0.0, "Sam Ortiz": 1.0, "Kai Ward": 0.10}


def test_report_from_the_future_rejected():
    data = load("nba_injury_report.json")
    data["as_of"] = "2026-12-06T18:00:00Z"  # after the clock
    with pytest.raises(ValueError):
        parse_report(data, CLOCK)


def test_refresh_interval():
    k = datetime(2026, 12, 6, 18, 0, tzinfo=UTC)
    assert refresh_interval(k - timedelta(hours=2, minutes=59), k) == timedelta(minutes=5)
    assert refresh_interval(k - timedelta(hours=3, minutes=1), k) == timedelta(minutes=60)
    assert refresh_interval(k - timedelta(days=2), k) == timedelta(minutes=60)
