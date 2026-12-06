"""api.weather.gov client and NFL stadium table (spec §6).

Flow for an outdoor stadium: GET /points/{lat},{lon} -> properties.forecastHourly -> GET that URL
-> pick the hourly period that contains kickoff. Domes and retractable roofs (treated as closed)
skip the network entirely and report zero wind.

weather.gov asks every client to identify itself with a User-Agent; ours carries no personal data.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, Mapping

from propintel.core.clock import Clock, parse_iso
from propintel.core.types import FeedStamp, require_aware

from .http import Response, Transport
from .schedule import interval

USER_AGENT = "propintel/0.1 (research)"
SOURCE = "api.weather.gov"
ROOFS = ("open", "dome", "retractable")


class WeatherUnavailable(RuntimeError):
    """No usable forecast for this kickoff (HTTP failure, bad payload, or kickoff out of range)."""


@dataclass(frozen=True)
class Stadium:
    name: str
    lat: float
    lon: float
    roof: str

    def __post_init__(self) -> None:
        if self.roof not in ROOFS:
            raise ValueError(f"roof must be one of {ROOFS}, got {self.roof!r}")

    @property
    def indoor(self) -> bool:
        """Retractable roofs are treated as closed (no wind)."""
        return self.roof != "open"


def _s(name: str, lat: float, lon: float, roof: str = "open") -> Stadium:
    return Stadium(name, lat, lon, roof)


# Home stadium per team abbreviation. Shared venues appear twice (SoFi, MetLife).
STADIUMS: dict[str, Stadium] = {
    "ARI": _s("State Farm Stadium", 33.5276, -112.2626, "retractable"),
    "ATL": _s("Mercedes-Benz Stadium", 33.7554, -84.4008, "retractable"),
    "BAL": _s("M&T Bank Stadium", 39.2780, -76.6227),
    "BUF": _s("Highmark Stadium", 42.7738, -78.787),
    "CAR": _s("Bank of America Stadium", 35.2258, -80.8528),
    "CHI": _s("Soldier Field", 41.8623, -87.6167),
    "CIN": _s("Paycor Stadium", 39.0955, -84.5161),
    "CLE": _s("Huntington Bank Field", 41.5061, -81.6995),
    "DAL": _s("AT&T Stadium", 32.7473, -97.0945, "retractable"),
    "DEN": _s("Empower Field at Mile High", 39.7439, -105.0201),
    "DET": _s("Ford Field", 42.3400, -83.0456, "dome"),
    "GB": _s("Lambeau Field", 44.5013, -88.0622),
    "HOU": _s("NRG Stadium", 29.6847, -95.4107, "retractable"),
    "IND": _s("Lucas Oil Stadium", 39.7601, -86.1639, "retractable"),
    "JAX": _s("EverBank Stadium", 30.3239, -81.6373),
    "KC": _s("GEHA Field at Arrowhead Stadium", 39.0489, -94.4839),
    "LV": _s("Allegiant Stadium", 36.0909, -115.1833, "dome"),
    "LAC": _s("SoFi Stadium", 33.9535, -118.3392, "dome"),
    "LAR": _s("SoFi Stadium", 33.9535, -118.3392, "dome"),
    "MIA": _s("Hard Rock Stadium", 25.9580, -80.2389),
    "MIN": _s("U.S. Bank Stadium", 44.9737, -93.2581, "dome"),
    "NE": _s("Gillette Stadium", 42.0909, -71.2643),
    "NO": _s("Caesars Superdome", 29.9511, -90.0812, "dome"),
    "NYG": _s("MetLife Stadium", 40.8135, -74.0745),
    "NYJ": _s("MetLife Stadium", 40.8135, -74.0745),
    "PHI": _s("Lincoln Financial Field", 39.9008, -75.1675),
    "PIT": _s("Acrisure Stadium", 40.4468, -80.0158),
    "SF": _s("Levi's Stadium", 37.4030, -121.9700),
    "SEA": _s("Lumen Field", 47.5952, -122.3316),
    "TB": _s("Raymond James Stadium", 27.9759, -82.5033),
    "TEN": _s("Nissan Stadium", 36.1665, -86.7713),
    "WAS": _s("Northwest Stadium", 38.9077, -76.8645),
}

_WIND_RE = re.compile(r"^\s*(\d+)(?:\s*to\s*(\d+))?\s*mph\s*$", re.IGNORECASE)


def parse_wind_mph(text: str) -> int:
    """'15 mph' -> 15; '10 to 20 mph' -> 20 (upper bound); '0 mph' / 'Calm' -> 0."""
    if not isinstance(text, str):
        raise ValueError(f"wind speed must be text, got {text!r}")
    if text.strip().lower() == "calm":
        return 0
    m = _WIND_RE.match(text)
    if not m:
        raise ValueError(f"unrecognised wind speed {text!r}")
    return int(m.group(2) or m.group(1))


def refresh_interval(now: datetime, kickoff: datetime) -> timedelta:
    """15 min within 3 h of kickoff, else 60 min."""
    return interval("weather", now, kickoff)


@dataclass(frozen=True)
class WeatherRecord:
    team: str
    kickoff: datetime
    wind_mph: int
    temp_f: float | None
    dome: bool
    stamp: FeedStamp
    short_forecast: str | None = None


def _coord(x: float) -> str:
    # weather.gov wants at most 4 decimals; drop trailing zeros so 78.7870 -> 78.787.
    return f"{x:.4f}".rstrip("0").rstrip(".")


class WeatherClient:
    def __init__(self, transport: Transport, clock: Clock, base_url: str = "https://api.weather.gov") -> None:
        self.transport = transport
        self.clock = clock
        self.base_url = base_url.rstrip("/")

    def _get(self, url: str) -> Mapping[str, Any]:
        resp: Response = self.transport(url, {"User-Agent": USER_AGENT, "Accept": "application/geo+json"})
        if not 200 <= resp.status < 300:
            raise WeatherUnavailable(f"GET {url} -> HTTP {resp.status}")
        try:
            data = resp.json()
        except ValueError as e:
            raise WeatherUnavailable(f"GET {url}: invalid JSON") from e
        if not isinstance(data, Mapping) or not isinstance(data.get("properties"), Mapping):
            raise WeatherUnavailable(f"GET {url}: no properties in response")
        return data["properties"]

    def stadium_weather(self, team: str, kickoff: datetime) -> WeatherRecord:
        require_aware(kickoff, "kickoff")
        try:
            stadium = STADIUMS[team]
        except KeyError:
            raise ValueError(f"unknown team {team!r}") from None
        now = self.clock.now()
        if stadium.indoor:
            return WeatherRecord(team, kickoff, 0, None, True, FeedStamp("stadium_table", now, now))

        points = self._get(f"{self.base_url}/points/{_coord(stadium.lat)},{_coord(stadium.lon)}")
        hourly_url = points.get("forecastHourly")
        if not hourly_url:
            raise WeatherUnavailable(f"{team}: points response has no forecastHourly")
        props = self._get(str(hourly_url))
        fetched_at = self.clock.now()

        as_of_raw = props.get("updateTime") or props.get("updated")
        if not as_of_raw:
            raise WeatherUnavailable(f"{team}: forecast has no updateTime")
        as_of = parse_iso(str(as_of_raw))

        for p in props.get("periods") or []:
            start, end = parse_iso(p["startTime"]), parse_iso(p["endTime"])
            if start <= kickoff < end:
                temp = p.get("temperature")
                if temp is not None and str(p.get("temperatureUnit", "F")).upper() == "C":
                    temp = temp * 9 / 5 + 32
                try:
                    wind = parse_wind_mph(p.get("windSpeed"))
                except ValueError as e:
                    raise WeatherUnavailable(f"{team}: {e}") from e
                return WeatherRecord(team, kickoff, wind, temp, False,
                                     FeedStamp(SOURCE, fetched_at, as_of), p.get("shortForecast"))
        raise WeatherUnavailable(f"{team}: kickoff {kickoff.isoformat()} is outside the hourly forecast")
