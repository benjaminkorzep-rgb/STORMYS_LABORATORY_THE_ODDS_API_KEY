"""Point-in-time feed store (spec §0.2, §9)."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

from propintel.core.types import FeedStamp
from propintel.feeds.store import FeedStore, LookaheadError

UTC = timezone.utc
T = datetime(2026, 12, 5, 23, 0, tzinfo=UTC)  # Sat 6 pm ET


def st(at, lag=60):
    return FeedStamp("test", at, at - timedelta(seconds=lag))


@pytest.fixture
def store(tmp_path):
    s = FeedStore(tmp_path / "feeds.sqlite")
    s.put("injury", "BUF:Darius Kane", {"status": "Questionable"}, st(T - timedelta(hours=26)))
    s.put("injury", "BUF:Darius Kane", {"status": "Out"}, st(T - timedelta(hours=1)))
    s.put("injury", "BUF:Darius Kane", {"status": "Active"}, st(T + timedelta(hours=17)))
    return s


def test_latest_returns_newest(store):
    r = store.latest("injury", "BUF:Darius Kane")
    assert r.payload == {"status": "Active"} and r.stamp.source == "test"
    assert store.latest("injury", "nobody") is None


def test_roundtrip_preserves_stamp(store):
    r = store.latest("injury", "BUF:Darius Kane")
    assert r.stamp.fetched_at == T + timedelta(hours=17)
    assert r.stamp.as_of == T + timedelta(hours=17) - timedelta(seconds=60)


def test_view_hides_future(store):
    v = store.as_of_view(T)
    assert v.get("injury", "BUF:Darius Kane").payload == {"status": "Out"}
    assert [r.payload["status"] for r in v.history("injury", "BUF:Darius Kane")] == ["Questionable", "Out"]


def test_get_strict_raises_on_lookahead(store):
    v = store.as_of_view(T)
    assert v.get_strict("injury", "BUF:Darius Kane").payload == {"status": "Out"}
    with pytest.raises(LookaheadError):
        v.get_strict("injury", "BUF:Darius Kane", at=T + timedelta(minutes=1))
    early = store.as_of_view(T - timedelta(hours=30))
    with pytest.raises(LookaheadError):  # only post-cutoff data exists
        early.get_strict("injury", "BUF:Darius Kane")
    with pytest.raises(KeyError):
        v.get_strict("injury", "nobody")


def test_persists_across_reopen(tmp_path):
    p = tmp_path / "x.sqlite"
    FeedStore(p).put("odds", "k", {"a": 1}, st(T))
    assert FeedStore(p).latest("odds", "k").payload == {"a": 1}


def test_naive_cutoff_rejected(store):
    with pytest.raises(ValueError):
        store.as_of_view(datetime(2026, 12, 5, 23, 0))


def test_memory_store_and_kinds_isolated():
    s = FeedStore(":memory:")
    s.put("odds", "k", [1, 2], st(T))
    assert s.latest("injury", "k") is None
    assert s.latest("odds", "k").payload == [1, 2]
