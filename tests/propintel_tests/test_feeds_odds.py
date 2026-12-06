"""The Odds API v4 client against recorded-format fixtures (spec §6, §0.2)."""
from __future__ import annotations

import logging
import traceback
from datetime import datetime, timezone
from pathlib import Path

import pytest

from propintel.core.clock import FixedClock
from propintel.core.types import League
from propintel.feeds.http import RecordedTransport, Response
from propintel.feeds.odds_api import (
    NBA_PROP_MARKETS, NFL_PROP_MARKETS, OddsApiAuthError, OddsApiClient, OddsApiError, OddsApiRefused,
)
from propintel.feeds.quota import QuotaExceeded, QuotaGuard

UTC = timezone.utc
FIX = Path(__file__).resolve().parents[2] / "data" / "fixtures" / "odds"
KEY = "sekretKEY+123/abc"
ENV = {"ODDS_API_KEY": KEY}
NOW = datetime(2026, 12, 6, 17, 0, tzinfo=UTC)
NFL_EID = "8f3c2a9e1b7d4c6a9e0f1a2b3c4d5e6f"
NBA_EID = "c0ffee00c0ffee00c0ffee00c0ffee00"
HIST_EID = "5ca1ab1e5ca1ab1e5ca1ab1e5ca1ab1e"
NFL_MKTS = ["player_rush_yds", "player_receptions", "player_reception_yds", "player_rush_yds_alternate"]


def routes():
    return {
        "/v4/sports/americanfootball_nfl/events": FIX / "nfl_events.json",
        f"/v4/sports/americanfootball_nfl/events/{NFL_EID}/odds": FIX / "nfl_event_props.json",
        f"/v4/sports/basketball_nba/events/{NBA_EID}/odds": FIX / "nba_event_props.json",
        f"/v4/historical/sports/americanfootball_nfl/events/{HIST_EID}/odds": FIX / "nfl_historical_event_props.json",
    }


def make(env=ENV, guard=None, rts=None):
    t = RecordedTransport.from_files(rts or routes())
    g = guard or QuotaGuard(plan="20k", used=120)
    return OddsApiClient(t, FixedClock(NOW), g, env=env), t, g


def test_market_constants():
    assert set(NFL_PROP_MARKETS) == {"player_rush_yds", "player_rush_attempts", "player_reception_yds",
                                     "player_receptions", "player_pass_yds", "player_rush_reception_yds"}
    assert "player_points" in NBA_PROP_MARKETS and len(NBA_PROP_MARKETS) == 8


def test_events_free_and_stamped():
    c, t, g = make()
    evs = c.events("americanfootball_nfl")
    assert len(evs) == 3 and evs[0].id == NFL_EID and evs[0].league is League.NFL
    assert evs[0].home_team == "Buffalo Bills"
    assert evs[0].stamp.source == "the-odds-api:v4" and evs[0].stamp.fetched_at == NOW
    assert g.remaining == 19878 and g.last == 0
    url, headers = t.calls[0]
    assert "/v4/sports/americanfootball_nfl/events" in url and "apiKey=" in url
    assert headers["x-api-key"] == KEY


def test_event_props_parse_and_pair():
    c, t, g = make()
    qs = c.event_props("americanfootball_nfl", NFL_EID, NFL_MKTS)
    assert len(qs) == 17
    url, _ = t.calls[0]
    assert f"/v4/sports/americanfootball_nfl/events/{NFL_EID}/odds?" in url
    assert "markets=player_rush_yds,player_receptions,player_reception_yds,player_rush_yds_alternate" in url
    assert "regions=us" in url and "oddsFormat=american" in url
    q = next(q for q in qs if q.book == "draftkings" and q.player == "Darius Kane"
             and q.market == "player_rush_yds" and q.side == "over")
    assert (q.line, q.price, q.opposite_price) == (64.5, -115, -105)
    assert q.league is League.NFL and q.home_team == "Buffalo Bills"
    assert q.commence_time == datetime(2026, 12, 6, 18, 0, tzinfo=UTC)
    assert q.stamp.source == "the-odds-api:v4" and q.stamp.fetched_at == NOW
    assert q.stamp.as_of == datetime(2026, 12, 6, 16, 58, 40, tzinfo=UTC)
    rec = next(q for q in qs if q.market == "player_receptions" and q.side == "under")
    assert rec.stamp.as_of == datetime(2026, 12, 6, 16, 57, 2, tzinfo=UTC)  # market-level last_update
    assert (rec.price, rec.opposite_price) == (-135, 105)
    alts = [q for q in qs if q.is_alternate]
    assert len(alts) == 3 and all(q.stat == "rush_yds" for q in alts)
    lone = next(q for q in alts if q.line == 79.5)
    assert lone.opposite_price is None
    assert g.remaining == 19874 and g.last == 4


def test_nba_props():
    c, _, _ = make()
    qs = c.event_props("basketball_nba", NBA_EID, ["player_points", "player_assists"])
    assert {q.league for q in qs} == {League.NBA} and len(qs) == 6
    d = next(q for q in qs if q.player == "Marco Diaz" and q.side == "over")
    assert (d.price, d.opposite_price, d.stat) == (100, -130, "ast")


def test_bookmakers_param_replaces_regions_and_costs_per_10():
    g = QuotaGuard(remaining=3, plan="20k", reserve=0)
    c, t, _ = make(guard=g)
    with pytest.raises(QuotaExceeded):  # 4 markets x 1 bookmaker group = 4 > 3
        c.event_props("americanfootball_nfl", NFL_EID, NFL_MKTS, bookmakers=["pinnacle", "draftkings"])
    assert t.calls == []
    c2, t2, _ = make()
    c2.event_props("americanfootball_nfl", NFL_EID, NFL_MKTS, bookmakers=["pinnacle", "draftkings"])
    assert "bookmakers=pinnacle,draftkings" in t2.calls[0][0] and "regions=" not in t2.calls[0][0]


def test_guard_checked_before_call():
    g = QuotaGuard(remaining=5, plan="20k", reserve=2)
    c, t, _ = make(guard=g)
    with pytest.raises(QuotaExceeded):
        c.event_props("americanfootball_nfl", NFL_EID, NFL_MKTS)  # cost 4 → 1 < reserve
    assert t.calls == []


def test_props_refused_on_bulk_endpoint():
    c, t, _ = make()
    with pytest.raises(OddsApiRefused):
        c.bulk_odds("americanfootball_nfl", ["h2h", "player_rush_yds"])
    assert t.calls == []


def test_refuses_bad_markets_and_sports():
    c, t, _ = make()
    with pytest.raises(OddsApiRefused):
        c.event_props("americanfootball_nfl", NFL_EID, ["player_points"])  # NBA market on NFL
    with pytest.raises(OddsApiRefused):
        c.event_props("americanfootball_nfl", NFL_EID, ["h2h"])
    with pytest.raises(OddsApiRefused):
        c.event_props("americanfootball_nfl", NFL_EID, ["player_anytime_td_scorer_xyz"])
    with pytest.raises(OddsApiRefused):
        c.events("soccer_epl")
    assert t.calls == []


def test_historical_props():
    c, t, g = make()
    snap = c.historical_event_props("americanfootball_nfl", HIST_EID, "2025-11-30T17:55:00Z", ["player_rush_yds"])
    url = t.calls[0][0]
    assert f"/v4/historical/sports/americanfootball_nfl/events/{HIST_EID}/odds?" in url
    assert "date=2025-11-30T17:55:00Z" in url
    assert snap.timestamp == datetime(2025, 11, 30, 17, 55, tzinfo=UTC)
    assert snap.previous_timestamp == datetime(2025, 11, 30, 17, 50, tzinfo=UTC)
    assert snap.next_timestamp == datetime(2025, 11, 30, 18, 0, tzinfo=UTC)
    assert len(snap.quotes) == 2
    q = snap.quotes[0]
    assert q.stamp.source == "the-odds-api:v4:historical"
    # point-in-time: the record is "known" at the snapshot moment, not at retrieval
    assert q.stamp.fetched_at == snap.timestamp and snap.retrieved_at == NOW
    assert q.stamp.as_of == datetime(2025, 11, 30, 17, 54, 10, tzinfo=UTC)
    assert g.last == 10


def test_historical_cost_is_10x():
    g = QuotaGuard(remaining=15, plan="20k", reserve=6)
    c, t, _ = make(guard=g)
    with pytest.raises(QuotaExceeded):
        c.historical_event_props("americanfootball_nfl", HIST_EID, "2025-11-30T17:55:00Z", ["player_rush_yds"])
    assert t.calls == []


def test_historical_refuses_before_2023_05_03_and_future():
    c, t, _ = make()
    with pytest.raises(OddsApiRefused):
        c.historical_event_props("americanfootball_nfl", HIST_EID, "2023-05-02T12:00:00Z", ["player_rush_yds"])
    with pytest.raises(OddsApiRefused):
        c.historical_event_props("americanfootball_nfl", HIST_EID, "2026-12-07T00:00:00Z", ["player_rush_yds"])
    assert t.calls == []


def test_key_from_alt_env_var():
    c, t, _ = make(env={"STORMYS_LABORATORY_THE_ODDS_API_KEY": "altkey99"})
    c.events("americanfootball_nfl")
    assert "apiKey=altkey99" in t.calls[0][0] and t.calls[0][1]["x-api-key"] == "altkey99"


def test_missing_key_is_auth_error_without_call():
    c, t, _ = make(env={})
    with pytest.raises(OddsApiAuthError):
        c.events("americanfootball_nfl")
    assert t.calls == []


def test_401_is_clear_auth_error_without_key():
    rts = {"/v4/sports/americanfootball_nfl/events": FIX / "error_401_invalid_key.json"}
    c, _, _ = make(rts=rts)
    with pytest.raises(OddsApiAuthError) as ei:
        c.events("americanfootball_nfl")
    msg = str(ei.value)
    assert "INVALID_KEY" in msg and "401" in msg
    assert KEY not in msg and "sekret" not in msg


def test_key_never_in_logs_or_exceptions(caplog):
    caplog.set_level(logging.DEBUG)

    def boom(url, headers):
        raise OSError(f"connection reset while fetching {url} with {headers}")

    c = OddsApiClient(boom, FixedClock(NOW), QuotaGuard(plan="20k"), env=ENV)
    with pytest.raises(OddsApiError) as ei:
        c.events("americanfootball_nfl")
    text = "".join(traceback.format_exception(ei.value)) + repr(ei.value) + str(ei.value)
    from urllib.parse import quote
    for form in (KEY, quote(KEY, safe=""), quote(KEY)):
        assert form not in text
    assert "***" in str(ei.value)

    def bad(url, headers):
        return Response(422, {}, ('{"message": "bad request ' + url + '"}').encode())

    c2 = OddsApiClient(bad, FixedClock(NOW), QuotaGuard(plan="20k"), env=ENV)
    with pytest.raises(OddsApiError) as e2:
        c2.events("americanfootball_nfl")
    assert KEY not in str(e2.value) and quote(KEY, safe="") not in str(e2.value)

    c3, _, _ = make()
    c3.event_props("americanfootball_nfl", NFL_EID, NFL_MKTS)
    assert caplog.records, "client should log its requests (redacted)"
    logs = caplog.text
    assert KEY not in logs and quote(KEY, safe="") not in logs
    assert KEY not in repr(c3)
