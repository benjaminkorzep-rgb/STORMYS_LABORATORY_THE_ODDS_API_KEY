"""Spec §1/§11: the 2:00 pm ET Top 50 is immutable and hashed; Sundays add an
11:30 am ET early NFL lock. Written before propintel/lists/snapshot.py."""
from __future__ import annotations

from dataclasses import replace

import json
import logging
import os
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import numpy as np
import pytest

from propintel.core.clock import ET, at_local
from propintel.core.types import League, Status
from propintel.gates.config import GateConfig
from propintel.gates.pipeline import Mode, evaluate
from propintel.lists.cap import assert_cap
from propintel.lists.snapshot import (
    Lock,
    SnapshotImmutableError,
    SnapshotStore,
    SnapshotTamperedError,
    build_snapshot,
    canonical_json,
    lock_plan,
)

from .conftest import projection, quote
from .test_lists_cap import make_eval

UTC = timezone.utc
SUNDAY = "2026-12-06"
NFL_1PM = at_local(SUNDAY, "13:00")
NFL_425 = at_local(SUNDAY, "16:25")
NBA_730 = at_local(SUNDAY, "19:30")
GAME_1359 = at_local(SUNDAY, "13:59")


def snap_eval(registry, lock_time, *, league=League.NFL, player="Wilson", line=19.5, commence=NFL_425,
              event_id="evt-425", fetched_before_s=60, book="pinnacle"):
    if league is League.NFL:
        market, stat, samples = "player_rush_yds", "rush_yds", np.random.default_rng(1).normal(40, 15, 20000).clip(0)
    else:
        market, stat, samples = "player_points", "pts", np.random.default_rng(2).normal(30, 6, 20000).clip(0)
    q = quote(league=league, player=player, market=market, line=line, commence=commence, event_id=event_id,
              fetched=lock_time - timedelta(seconds=fetched_before_s), book=book)
    p = projection(league=league, player=player, stat=stat, samples=samples)
    # inputs must be fetched before the lock (point-in-time); the default builder stamps them at T0
    p = replace(p, stamps=tuple(replace(s, fetched_at=lock_time - timedelta(minutes=10),
                                        as_of=lock_time - timedelta(minutes=10)) for s in p.stamps))
    return evaluate(q, p, GateConfig.default(league), registry, mode=Mode.SNAPSHOT, now=lock_time,
                    lock_time=lock_time)


def main_lock(day=SUNDAY, tz=ET):
    return next(l for l in lock_plan(day, tz=tz, nfl_kickoffs=[NFL_1PM, NFL_425]) if l.kind == "daily")


def early_lock(day=SUNDAY):
    return next(l for l in lock_plan(day, nfl_kickoffs=[NFL_1PM, NFL_425]) if l.kind == "nfl_early")


# ---------- lock plan ----------
def test_sunday_with_nfl_has_early_and_daily_locks():
    locks = lock_plan(SUNDAY, nfl_kickoffs=[NFL_1PM, NFL_425])
    assert [l.kind for l in locks] == ["nfl_early", "daily"]
    early, daily = locks
    assert early.lock_time == at_local(SUNDAY, "11:30")
    assert early.leagues == frozenset({League.NFL})
    assert daily.lock_time == at_local(SUNDAY, "14:00")
    assert daily.leagues == frozenset({League.NFL, League.NBA})
    assert early.lock_id != daily.lock_id


def test_weekday_and_sunday_without_nfl_have_only_daily_lock():
    assert [l.kind for l in lock_plan("2026-12-05", nfl_kickoffs=[])] == ["daily"]
    assert [l.kind for l in lock_plan(SUNDAY, nfl_kickoffs=[])] == ["daily"]


def test_lock_scope_rules():
    daily, early = main_lock(), early_lock()
    assert not daily.covers(League.NFL, NFL_1PM)
    assert early.covers(League.NFL, NFL_1PM)
    assert daily.covers(League.NBA, NBA_730)
    assert not daily.covers(League.NFL, GAME_1359)
    assert not daily.covers(League.NBA, GAME_1359)
    assert not early.covers(League.NBA, at_local(SUNDAY, "13:00"))
    assert not early.covers(League.NFL, NFL_425)


def test_user_set_timezone_los_angeles():
    la = ZoneInfo("America/Los_Angeles")
    locks = lock_plan(SUNDAY, tz=la, nfl_kickoffs=[NFL_1PM, NFL_425])
    daily = next(l for l in locks if l.kind == "daily")
    assert daily.lock_time == datetime(2026, 12, 6, 14, 0, tzinfo=la)
    assert daily.lock_time.astimezone(UTC) == datetime(2026, 12, 6, 22, 0, tzinfo=UTC)
    assert daily.covers(League.NBA, NBA_730)
    assert not daily.covers(League.NFL, NFL_425)  # 1:25 pm PT: before the 2 pm PT lock
    early = next(l for l in locks if l.kind == "nfl_early")
    assert early.lock_time == at_local(SUNDAY, "11:30")  # the early lock is pinned to ET
    assert early.covers(League.NFL, NFL_425)  # nothing falls between the two locks


# ---------- build ----------
def test_one_pm_sunday_game_excluded_from_2pm_but_in_early_lock(registry):
    daily, early = main_lock(), early_lock()
    e_daily = snap_eval(registry, daily.lock_time, commence=NFL_1PM, event_id="evt-1pm")
    snap = build_snapshot(daily, [e_daily], now=daily.lock_time)
    assert snap.rows(League.NFL) == []
    e_early = snap_eval(registry, early.lock_time, commence=NFL_1PM, event_id="evt-1pm")
    assert e_early.status is Status.QUALIFIED
    snap_e = build_snapshot(early, [e_early], now=early.lock_time)
    assert [r["event_id"] for r in snap_e.rows(League.NFL)] == ["evt-1pm"]


def test_forged_qualified_row_for_1pm_game_still_excluded_from_daily_lock():
    daily = main_lock()
    forged = make_eval(commence=NFL_1PM, fetched=daily.lock_time - timedelta(seconds=30),
                       freshness_metrics={"gap_s": 30.0}, mode="snapshot", lock_time=daily.lock_time)
    snap = build_snapshot(daily, [forged], now=daily.lock_time)
    assert snap.rows(League.NFL) == []
    assert any("lock" in x["reason"] for x in snap.body["excluded"])


def test_nba_730_in_2pm_lock(registry):
    daily = main_lock()
    e = snap_eval(registry, daily.lock_time, league=League.NBA, player="Jokic", line=25.5, commence=NBA_730,
                  event_id="nba-1")
    snap = build_snapshot(daily, [e], now=daily.lock_time)
    assert [r["player"] for r in snap.rows(League.NBA)] == ["Jokic"]


def test_game_at_1359_not_in_2pm_lock(registry):
    daily = main_lock()
    e = snap_eval(registry, daily.lock_time, league=League.NBA, player="X", commence=GAME_1359, event_id="g")
    forged = make_eval(league=League.NBA, player="Y", market="player_points", line=20.5, commence=GAME_1359,
                       fetched=daily.lock_time - timedelta(seconds=30), freshness_metrics={"gap_s": 30.0}, mode="snapshot", lock_time=daily.lock_time)
    snap = build_snapshot(daily, [e, forged], now=daily.lock_time)
    assert snap.rows(League.NBA) == []


def test_only_qualified_snapshot_mode_rows(registry):
    daily = main_lock()
    good = snap_eval(registry, daily.lock_time)
    live_mode = make_eval(player="Live", fetched=daily.lock_time - timedelta(seconds=30), commence=NFL_425)
    unproven = make_eval(player="U", status=Status.UNPROVEN, fetched=daily.lock_time - timedelta(seconds=30),
                         commence=NFL_425, freshness_metrics={"gap_s": 30.0}, mode="snapshot", lock_time=daily.lock_time)
    snap = build_snapshot(daily, [good, live_mode, unproven], now=daily.lock_time)
    assert [r["player"] for r in snap.rows(League.NFL)] == ["Wilson"]
    reasons = " ".join(x["reason"] for x in snap.body["excluded"])
    assert "snapshot mode" in reasons and "unproven" in reasons


def test_snapshot_cannot_be_built_before_lock(registry):
    daily = main_lock()
    with pytest.raises(ValueError):
        build_snapshot(daily, [], now=daily.lock_time - timedelta(minutes=1))


def test_top50_per_league_with_cap_and_full_row_contents():
    daily = main_lock()
    f = daily.lock_time - timedelta(seconds=30)
    rows = [make_eval(player=f"P{i}", edge=0.03 + i / 1000, fetched=f, commence=NFL_425,
                      freshness_metrics={"gap_s": 30.0}, mode="snapshot", lock_time=daily.lock_time) for i in range(70)]
    rows += [make_eval(player="Wilson", line=l, edge=0.4, fetched=f, commence=NFL_425,
                       freshness_metrics={"gap_s": 30.0}, mode="snapshot", lock_time=daily.lock_time) for l in (14.5, 19.5, 24.5)]
    rows += [make_eval(league=League.NBA, player=f"B{i}", market="player_points", line=20.5, edge=0.05,
                       fetched=f, commence=NBA_730, freshness_metrics={"gap_s": 30.0}, mode="snapshot", lock_time=daily.lock_time) for i in range(5)]
    snap = build_snapshot(daily, rows, now=daily.lock_time)
    nfl, nba = snap.rows(League.NFL), snap.rows(League.NBA)
    assert len(nfl) == 50 and len(nba) == 5
    assert_cap(nfl)
    assert sum(r["player"] == "Wilson" for r in nfl) == 2
    assert [r["rank"] for r in nfl] == list(range(1, 51))
    r = nfl[0]
    for k in ("line", "price", "book", "feed_stamps", "model_version", "gates", "edge", "ev", "model_prob",
              "prob_low", "prob_high", "fair_prob", "side", "stat", "commence_time"):
        assert k in r, k
    assert r["feed_stamps"] and {"source", "fetched_at", "as_of"} <= set(r["feed_stamps"][0])
    assert {g["gate"] for g in r["gates"]} == {"freshness", "availability", "opportunity", "calibration", "edge"}


def test_canonical_json_is_sorted_and_hash_is_sha256(registry):
    daily = main_lock()
    snap = build_snapshot(daily, [snap_eval(registry, daily.lock_time)], now=daily.lock_time)
    assert snap.canonical == canonical_json(json.loads(snap.canonical))
    import hashlib
    assert snap.sha256 == hashlib.sha256(snap.canonical.encode()).hexdigest()
    again = build_snapshot(daily, [snap_eval(registry, daily.lock_time)], now=daily.lock_time)
    assert again.sha256 == snap.sha256


# ---------- store ----------
def test_hash_never_changes_on_reread(tmp_path, registry):
    daily = main_lock()
    snap = build_snapshot(daily, [snap_eval(registry, daily.lock_time)], now=daily.lock_time)
    store = SnapshotStore(tmp_path)
    h = store.write(snap)
    assert h == snap.sha256
    for _ in range(3):
        back = store.read(daily.lock_id)
        assert back.sha256 == h and back.canonical == snap.canonical
    assert store.ledger_hash(daily.lock_id) == h


def test_file_is_read_only_after_write(tmp_path, registry):
    daily = main_lock()
    store = SnapshotStore(tmp_path)
    store.write(build_snapshot(daily, [snap_eval(registry, daily.lock_time)], now=daily.lock_time))
    mode = os.stat(store.path_for(daily.lock_id)).st_mode & 0o777
    assert mode & 0o222 == 0


def test_second_write_fails_loudly(tmp_path, registry, caplog):
    daily = main_lock()
    store = SnapshotStore(tmp_path)
    store.write(build_snapshot(daily, [snap_eval(registry, daily.lock_time)], now=daily.lock_time))
    later = build_snapshot(daily, [], now=daily.lock_time + timedelta(hours=1))
    with caplog.at_level(logging.ERROR, logger="propintel.lists.snapshot"):
        with pytest.raises(SnapshotImmutableError):
            store.write(later)
    assert any(r.levelno == logging.ERROR for r in caplog.records)
    assert store.read(daily.lock_id).rows(League.NFL)  # original intact


def test_write_refused_even_if_file_removed_but_ledger_has_entry(tmp_path, registry):
    daily = main_lock()
    store = SnapshotStore(tmp_path)
    store.write(build_snapshot(daily, [snap_eval(registry, daily.lock_time)], now=daily.lock_time))
    p = store.path_for(daily.lock_id)
    os.chmod(p, 0o644)
    os.remove(p)
    with pytest.raises(SnapshotImmutableError):
        store.write(build_snapshot(daily, [], now=daily.lock_time))


def test_tampering_detected(tmp_path, registry, caplog):
    daily = main_lock()
    store = SnapshotStore(tmp_path)
    store.write(build_snapshot(daily, [snap_eval(registry, daily.lock_time)], now=daily.lock_time))
    p = store.path_for(daily.lock_id)
    os.chmod(p, 0o644)
    txt = open(p, encoding="utf-8").read()
    with open(p, "w", encoding="utf-8") as fh:
        fh.write(txt.replace('"line":19.5', '"line":17.5'))
    with caplog.at_level(logging.ERROR, logger="propintel.lists.snapshot"):
        with pytest.raises(SnapshotTamperedError):
            store.read(daily.lock_id)
    assert any(r.levelno == logging.ERROR for r in caplog.records)


def test_ledger_is_append_only_and_separate(tmp_path, registry):
    store = SnapshotStore(tmp_path)
    early, daily = early_lock(), main_lock()
    store.write(build_snapshot(early, [snap_eval(registry, early.lock_time, commence=NFL_1PM)], now=early.lock_time))
    store.write(build_snapshot(daily, [snap_eval(registry, daily.lock_time)], now=daily.lock_time))
    lines = open(store.ledger_path, encoding="utf-8").read().splitlines()
    assert [json.loads(l)["lock_id"] for l in lines] == [early.lock_id, daily.lock_id]
    assert store.ledger_path.parent != store.path_for(daily.lock_id).parent or \
        store.ledger_path.name != store.path_for(daily.lock_id).name


def test_no_update_or_delete_api():
    for name in dir(SnapshotStore):
        assert not any(w in name.lower() for w in ("update", "delete", "remove", "overwrite", "replace", "edit"))


def test_lock_is_a_frozen_value():
    daily = main_lock()
    assert isinstance(daily, Lock)
    with pytest.raises(Exception):
        daily.lock_time = daily.lock_time + timedelta(hours=1)  # type: ignore[misc]


def test_live_mode_evaluation_refused_by_build_snapshot(registry):
    daily = main_lock()
    q = quote(player="LiveOnly", commence=NFL_425, fetched=daily.lock_time - timedelta(seconds=30))
    live_ev = evaluate(q, projection(player="LiveOnly"), GateConfig.default(League.NFL), registry,
                       mode=Mode.LIVE, now=daily.lock_time)
    assert live_ev.status is Status.QUALIFIED and live_ev.mode == "live"
    snap = build_snapshot(daily, [live_ev], now=daily.lock_time)
    assert snap.rows(League.NFL) == []
    assert any("snapshot mode" in x["reason"] for x in snap.body["excluded"])


def test_snapshot_eval_for_other_lock_refused(registry):
    daily, early = main_lock(), early_lock()
    e = snap_eval(registry, early.lock_time, commence=NFL_425)  # snapshot mode, wrong lock
    snap = build_snapshot(daily, [e], now=daily.lock_time)
    assert snap.rows(League.NFL) == []
