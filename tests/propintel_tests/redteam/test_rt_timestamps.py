"""Red team: timestamps, freshness, DST, time zones (spec §0.2, §0.3, §1, §2.1)."""
from __future__ import annotations

from dataclasses import replace
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import pytest

from propintel.core.clock import ET, at_local, parse_iso
from propintel.core.types import FeedStamp, League, Opportunity, Status
from propintel.gates.config import GateConfig
from propintel.gates.pipeline import Mode, evaluate

from ..conftest import T0, projection, quote, stamp

UTC = timezone.utc


def run(q, p, registry, now, mode=Mode.LIVE, lock=None):
    return evaluate(q, p, GateConfig.default(q.league), registry, mode=mode, now=now, lock_time=lock)


def test_naive_feedstamp_refused():
    with pytest.raises(ValueError):
        FeedStamp("x", datetime(2026, 12, 6, 12), datetime(2026, 12, 6, 12))


def test_as_of_after_fetched_at_refused():
    with pytest.raises(ValueError):
        FeedStamp("x", T0, T0 + timedelta(microseconds=1))


def test_naive_commence_time_refused():
    with pytest.raises(ValueError):
        quote(commence=datetime(2026, 12, 6, 21, 0))


def test_naive_now_refused(registry):
    with pytest.raises((TypeError, ValueError)):
        run(quote(), projection(), registry, now=datetime(2026, 12, 6, 17, 1))


def test_naive_lock_time_refused(registry):
    with pytest.raises((TypeError, ValueError)):
        run(quote(), projection(), registry, now=T0, mode=Mode.SNAPSHOT, lock=datetime(2026, 12, 6, 17, 1))


def test_quote_from_the_future_rejected(registry):
    ev = run(quote(fetched=T0 + timedelta(seconds=5)), projection(), registry, now=T0)
    assert ev.status is Status.REJECTED and ev.failed_gate.gate == "freshness"


@pytest.mark.parametrize("age,ok", [(300, True), (300.001, False), (299.999, True), (301, False)])
def test_ttl_boundary(registry, age, ok):
    ev = run(quote(), projection(), registry, now=T0 + timedelta(seconds=age))
    fresh = next(g for g in ev.gates if g.gate == "freshness")
    assert fresh.passed is ok


def test_game_starting_exactly_now_purged(registry):
    q = quote(commence=T0 + timedelta(seconds=60))
    ev = run(q, projection(), registry, now=T0 + timedelta(seconds=60))
    assert ev.failed_gate.gate == "freshness"


def test_game_starting_at_lock_not_in_snapshot(registry):
    lock = T0 + timedelta(minutes=1)
    ev = run(quote(commence=lock), projection(), registry, now=lock, mode=Mode.SNAPSHOT, lock=lock)
    assert ev.failed_gate.gate == "freshness"


def test_BUG_projection_input_stamped_after_decision_time_is_lookahead(registry):
    """Spec §0.2/§9: every input is timestamped so a decision at `now` cannot use data fetched later.
    BUG: evaluate() never checks projection/opportunity stamps against `now`, so a projection built
    from an injury report fetched 2 h in the future still QUALIFIES (look-ahead leak in replay)."""
    now = T0 + timedelta(seconds=30)
    p = replace(projection(), stamps=(stamp(now + timedelta(hours=2), "injury-report"),))
    ev = run(quote(), p, registry, now=now)
    assert ev.status is not Status.QUALIFIED


def test_BUG_opportunity_stamp_after_lock_is_lookahead(registry):
    """Same leak in snapshot mode via Opportunity.stamps (snap counts fetched after the 2 pm lock)."""
    lock = T0 + timedelta(minutes=2)
    base = projection()
    opp = replace(base.opportunity, stamps=(stamp(lock + timedelta(hours=1), "snap-counts"),))
    p = replace(base, opportunity=opp)
    ev = run(quote(), p, registry, now=lock, mode=Mode.SNAPSHOT, lock=lock)
    assert ev.status is not Status.QUALIFIED


@pytest.mark.parametrize("day,utc_hour", [("2026-03-07", 19), ("2026-03-08", 18), ("2026-10-31", 18),
                                          ("2026-11-01", 19)])
def test_2pm_et_lock_across_dst(day, utc_hour):
    t = at_local(day, "14:00")
    assert t.astimezone(UTC).hour == utc_hour and t.astimezone(ET).hour == 14


def test_1130_et_early_lock_on_dst_end_sunday():
    assert at_local("2026-11-01", "11:30").astimezone(UTC) == datetime(2026, 11, 1, 16, 30, tzinfo=UTC)


def test_lock_day_depends_on_instant_not_on_user_tz():
    inst = datetime(2026, 12, 6, 15, 0, tzinfo=UTC)
    for tz in ("America/Los_Angeles", "Asia/Tokyo", "Europe/London", "Pacific/Kiritimati"):
        assert at_local(inst.astimezone(ZoneInfo(tz)), "14:00") == at_local(inst, "14:00")


def test_BUG_at_local_accepts_naive_datetime():
    """Spec §0.2: naive datetimes are refused everywhere. BUG: at_local() silently interprets a naive
    `day` in the host's local zone, so the slate day depends on the server's TZ setting."""
    with pytest.raises(ValueError):
        at_local(datetime(2026, 12, 7, 2, 0), "14:00")


def test_parse_iso_refuses_zoneless():
    with pytest.raises(ValueError):
        parse_iso("2026-12-06T14:00:00")
