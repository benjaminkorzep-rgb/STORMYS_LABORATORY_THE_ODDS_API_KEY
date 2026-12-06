"""Refresh cadences (spec §6 table)."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

from propintel.feeds.schedule import CADENCES, interval

UTC = timezone.utc
K = datetime(2026, 12, 6, 18, 0, tzinfo=UTC)


def test_table_contents():
    assert set(CADENCES) == {"events", "props", "injuries", "boxscores", "weather"}


@pytest.mark.parametrize("feed,before,expected", [
    ("events", timedelta(days=1), timedelta(minutes=15)),
    ("props", timedelta(days=1), timedelta(minutes=5)),
    ("props", timedelta(minutes=10), timedelta(minutes=5)),
    ("injuries", timedelta(hours=5), timedelta(minutes=60)),
    ("injuries", timedelta(hours=1), timedelta(minutes=5)),
    ("weather", timedelta(hours=5), timedelta(minutes=60)),
    ("weather", timedelta(hours=2), timedelta(minutes=15)),
    ("boxscores", timedelta(hours=1), timedelta(days=1)),
])
def test_intervals(feed, before, expected):
    assert interval(feed, K - before, K) == expected


def test_unknown_feed():
    with pytest.raises(KeyError):
        interval("tweets", K, K)
