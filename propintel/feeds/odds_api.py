"""The Odds API v4 client (spec §6).

* Player props ONLY via the per-event endpoint ``/v4/sports/{sport}/events/{id}/odds``;
  ``player_*`` markets are refused on the bulk ``/odds`` endpoint.
* Key read ONLY from env ``ODDS_API_KEY`` or ``STORMYS_LABORATORY_THE_ODDS_API_KEY``; sent as the
  ``apiKey`` query parameter (what v4 reads) and as an ``x-api-key`` header. Never hard-coded,
  never logged, redacted from every URL/exception string.
* Quota guard checked before every call, updated from headers after every call.
* Historical props: available from 2023-05-03T05:30:00Z; cost 10 x markets x regions.
  Historical quotes are stamped fetched_at = snapshot timestamp (when the line was knowable),
  so point-in-time replays (spec §9) can read them; the real retrieval time is kept on the snapshot.
"""
from __future__ import annotations

import logging
import os
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Mapping, Sequence
from urllib.parse import quote, urlencode

from propintel.core.clock import Clock, parse_iso
from propintel.core.types import (
    MARKET_TO_STAT, NBA_STATS, NFL_STATS, FeedStamp, League, PropQuote, stat_for_market,
)

from .http import Response, Transport
from .quota import QuotaGuard, bookmaker_region_units, cost

log = logging.getLogger("propintel.feeds.odds_api")

KEY_ENV_VARS = ("ODDS_API_KEY", "STORMYS_LABORATORY_THE_ODDS_API_KEY")
SPORTS: dict[str, League] = {"americanfootball_nfl": League.NFL, "basketball_nba": League.NBA}
SPORT_FOR_LEAGUE = {v: k for k, v in SPORTS.items()}
NFL_PROP_MARKETS = tuple(m for m, s in MARKET_TO_STAT.items() if s in NFL_STATS)
NBA_PROP_MARKETS = tuple(m for m, s in MARKET_TO_STAT.items() if s in NBA_STATS)
HISTORICAL_PROPS_START = datetime(2023, 5, 3, 5, 30, tzinfo=timezone.utc)
SOURCE = "the-odds-api:v4"
SOURCE_HIST = "the-odds-api:v4:historical"


class OddsApiError(RuntimeError):
    pass


class OddsApiAuthError(OddsApiError):
    pass


class OddsApiRateLimited(OddsApiError):
    pass


class OddsApiRefused(OddsApiError, ValueError):
    """Request refused locally (policy), before any network call or quota spend."""


@dataclass(frozen=True)
class Event:
    id: str
    sport: str
    league: League
    commence_time: datetime
    home_team: str
    away_team: str
    stamp: FeedStamp


@dataclass(frozen=True)
class HistoricalSnapshot:
    timestamp: datetime
    previous_timestamp: datetime | None
    next_timestamp: datetime | None
    quotes: tuple[PropQuote, ...]
    retrieved_at: datetime


def _sport(sport: str | League) -> tuple[str, League]:
    if isinstance(sport, League):
        return SPORT_FOR_LEAGUE[sport], sport
    if sport not in SPORTS:
        raise OddsApiRefused(f"unsupported sport {sport!r}; one of {sorted(SPORTS)}")
    return sport, SPORTS[sport]


def _validate_prop_markets(markets: Sequence[str], league: League) -> list[str]:
    ms = [m.strip() for m in (markets.split(",") if isinstance(markets, str) else markets) if m.strip()]
    if not ms:
        raise OddsApiRefused("no markets requested")
    allowed = NFL_STATS if league is League.NFL else NBA_STATS
    for m in ms:
        if not m.startswith("player_"):
            raise OddsApiRefused(f"{m!r} is not a player prop market")
        try:
            stat, _ = stat_for_market(m)
        except KeyError:
            raise OddsApiRefused(f"unknown prop market {m!r}") from None
        if stat not in allowed:
            raise OddsApiRefused(f"{m!r} is not a {league.value} market")
    return ms


def _iso_z(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _american(price: Any) -> int | None:
    try:
        p = int(round(float(price)))
    except (TypeError, ValueError):
        return None
    return None if (p == 0 or -100 < p < 100) else p


class OddsApiClient:
    def __init__(self, transport: Transport, clock: Clock, guard: QuotaGuard,
                 base_url: str = "https://api.the-odds-api.com", env: Mapping[str, str] | None = None) -> None:
        self.transport = transport
        self.clock = clock
        self.guard = guard
        self.base_url = base_url.rstrip("/")
        self._env = env  # None → os.environ, read at call time; the key is never stored

    def __repr__(self) -> str:
        return f"OddsApiClient(base_url={self.base_url!r}, guard={self.guard!r})"

    # ---- key handling
    def _key(self) -> str:
        env = os.environ if self._env is None else self._env
        for var in KEY_ENV_VARS:
            v = env.get(var)
            if v:
                return v
        raise OddsApiAuthError(f"no Odds API key: set one of {', '.join(KEY_ENV_VARS)}")

    @staticmethod
    def _redact(text: str, key: str) -> str:
        for form in {key, quote(key, safe=""), quote(key), quote(key, safe="").replace("%20", "+")}:
            if form:
                text = text.replace(form, "***")
        return text

    # ---- transport
    def _get(self, path: str, params: dict[str, str], call_cost: int) -> Response:
        key = self._key()
        self.guard.check(call_cost)
        url = f"{self.base_url}{path}?" + urlencode({"apiKey": key, **params}, safe=",:")
        shown = self._redact(url, key)
        log.info("GET %s (cost %d, remaining %s)", shown, call_cost, self.guard.remaining)
        try:
            resp = self.transport(url, {"x-api-key": key, "Accept": "application/json"})
        except Exception as e:  # never chain: the original may carry the key
            raise OddsApiError(f"request failed: {type(e).__name__}: {self._redact(str(e), key)}") from None
        self.guard.update_from_headers(resp.headers or {})
        if resp.status == 200:
            return resp
        try:
            body = resp.json() or {}
        except ValueError:
            body = {}
        code = body.get("error_code", "") if isinstance(body, dict) else ""
        msg = self._redact(str(body.get("message", "")) if isinstance(body, dict) else "", key)
        detail = f"{resp.status} {code}".strip() + (f": {msg}" if msg else "")
        log.warning("Odds API error %s for %s", detail, shown)
        if resp.status == 401:
            raise OddsApiAuthError(
                f"The Odds API rejected the key ({detail}). v4 reads the apiKey query parameter; "
                f"check {KEY_ENV_VARS[0]}.")
        if resp.status == 429:
            raise OddsApiRateLimited(f"rate limited ({detail})")
        raise OddsApiError(f"Odds API error ({detail})")

    # ---- endpoints
    def events(self, sport: str | League) -> list[Event]:
        sk, league = _sport(sport)
        resp = self._get(f"/v4/sports/{sk}/events", {"dateFormat": "iso"}, 0)
        now = self.clock.now()
        st = FeedStamp(SOURCE, now, now)
        return [Event(e["id"], sk, league, parse_iso(e["commence_time"]), e["home_team"], e["away_team"], st)
                for e in resp.json()]

    def _prop_params(self, markets: list[str], regions: str, bookmakers: Sequence[str] | None) -> tuple[dict, int]:
        params = {"markets": ",".join(markets), "oddsFormat": "american", "dateFormat": "iso"}
        if bookmakers:
            params = {"bookmakers": ",".join(bookmakers), **params}
            c = cost(markets, bookmaker_region_units(bookmakers))
        else:
            params = {"regions": regions, **params}
            c = cost(markets, regions)
        return params, c

    def event_props(self, sport: str | League, event_id: str, markets: Sequence[str], regions: str = "us",
                    bookmakers: Sequence[str] | None = None) -> list[PropQuote]:
        sk, league = _sport(sport)
        ms = _validate_prop_markets(markets, league)
        params, c = self._prop_params(ms, regions, bookmakers)
        resp = self._get(f"/v4/sports/{sk}/events/{event_id}/odds", params, c)
        now = self.clock.now()
        return parse_event_odds(resp.json(), league, SOURCE, now)

    def historical_event_props(self, sport: str | League, event_id: str, date_iso: str | datetime,
                               markets: Sequence[str], regions: str = "us",
                               bookmakers: Sequence[str] | None = None) -> HistoricalSnapshot:
        sk, league = _sport(sport)
        ms = _validate_prop_markets(markets, league)
        when = date_iso if isinstance(date_iso, datetime) else parse_iso(date_iso)
        if when < HISTORICAL_PROPS_START:
            raise OddsApiRefused(f"historical props start {_iso_z(HISTORICAL_PROPS_START)}; got {_iso_z(when)}")
        now = self.clock.now()
        if when > now:
            raise OddsApiRefused("historical date is in the future (lookahead)")
        params, c = self._prop_params(ms, regions, bookmakers)
        params["date"] = _iso_z(when)
        resp = self._get(f"/v4/historical/sports/{sk}/events/{event_id}/odds", params, 10 * c)
        wrap = resp.json()
        ts = parse_iso(wrap["timestamp"])
        prev = parse_iso(wrap["previous_timestamp"]) if wrap.get("previous_timestamp") else None
        nxt = parse_iso(wrap["next_timestamp"]) if wrap.get("next_timestamp") else None
        quotes = parse_event_odds(wrap.get("data") or {}, league, SOURCE_HIST, ts)
        return HistoricalSnapshot(ts, prev, nxt, tuple(quotes), now)

    def bulk_odds(self, sport: str | League, markets: Sequence[str], regions: str = "us") -> Any:
        """Game-level markets only (h2h/spreads/totals). Props are refused here."""
        sk, _ = _sport(sport)
        ms = [m.strip() for m in (markets.split(",") if isinstance(markets, str) else markets) if m.strip()]
        bad = [m for m in ms if m.startswith("player_")]
        if bad:
            raise OddsApiRefused(f"player props {bad} are only available via the per-event endpoint")
        params = {"regions": regions, "markets": ",".join(ms), "oddsFormat": "american", "dateFormat": "iso"}
        return self._get(f"/v4/sports/{sk}/odds", params, cost(ms, regions)).json()


def parse_event_odds(event: Mapping[str, Any], league: League, source: str, fetched_at: datetime) -> list[PropQuote]:
    """v4 event odds JSON → PropQuotes, Over/Under paired at same book+market+player+line."""
    if not event:
        return []
    commence = parse_iso(event["commence_time"])
    raw: list[dict] = []
    for bm in event.get("bookmakers", []):
        for mk in bm.get("markets", []):
            market = mk.get("key", "")
            try:
                stat, _ = stat_for_market(market)
            except KeyError:
                continue
            if stat not in (NFL_STATS if league is League.NFL else NBA_STATS):
                continue
            lu = mk.get("last_update") or bm.get("last_update")
            as_of = parse_iso(lu) if lu else fetched_at
            if as_of > fetched_at:
                log.warning("last_update %s after fetch %s for %s/%s; clamped", as_of, fetched_at, bm.get("key"), market)
                as_of = fetched_at
            for oc in mk.get("outcomes", []):
                side = str(oc.get("name", "")).lower()
                price = _american(oc.get("price"))
                if side not in ("over", "under") or price is None or oc.get("point") is None or not oc.get("description"):
                    continue
                raw.append(dict(book=bm["key"], market=market, player=oc["description"], side=side,
                                line=float(oc["point"]), price=price, as_of=as_of))
    prices = {(r["book"], r["market"], r["player"], r["line"], r["side"]): r["price"] for r in raw}
    out = []
    for r in raw:
        other = "under" if r["side"] == "over" else "over"
        out.append(PropQuote(
            league=league, event_id=event["id"], home_team=event["home_team"], away_team=event["away_team"],
            commence_time=commence, player=r["player"], market=r["market"], side=r["side"], line=r["line"],
            price=r["price"], book=r["book"], stamp=FeedStamp(source, fetched_at, r["as_of"]),
            opposite_price=prices.get((r["book"], r["market"], r["player"], r["line"], other))))
    return out
