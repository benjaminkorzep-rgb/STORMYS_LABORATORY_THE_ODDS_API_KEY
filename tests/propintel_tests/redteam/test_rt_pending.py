"""Red team against modules other agents are still landing. Each test importorskips its module so it
activates automatically. Listed as PENDING in docs/redteam.md until the module exists."""
from __future__ import annotations

import os
from datetime import datetime, timedelta, timezone

import pytest

from propintel.core.types import League

UTC = timezone.utc


# ---------------------------------------------------------------- 2-line cap (spec §1)
@pytest.mark.parametrize("variants", [("LeBron James", "LeBron James ", "lebron james"),
                                      ("LeBron James", "LeBron  James", "LEBRON JAMES")])
def test_BUG_two_line_cap_bypass_via_name_formatting(variants):
    """Books spell names differently; the cap unit must be the player, not the string.
    BUG (core PropQuote.prop_type uses the raw string): 3 lines survive."""
    cap = pytest.importorskip("propintel.lists.cap")
    from ..test_lists_cap import make_eval
    rows = [make_eval(league=League.NBA, market="player_points", player=n, line=l, edge=0.1 - i / 100)
            for i, (n, l) in enumerate(zip(variants, (20.5, 22.5, 24.5)))]
    kept, _ = cap.apply_two_line_cap(rows)
    assert len(kept) <= 2


def test_BUG_core_prop_type_not_normalised():
    from ..conftest import quote
    assert quote(player="LeBron James").prop_type == quote(player="lebron james ").prop_type


def test_two_line_cap_alternates_books_sides():
    cap = pytest.importorskip("propintel.lists.cap")
    from ..test_lists_cap import make_eval
    rows = [make_eval(line=19.5, edge=0.10), make_eval(line=24.5, market="player_rush_yds_alternate", edge=0.09),
            make_eval(line=14.5, side="under", book="fanduel", edge=0.08),
            make_eval(line=29.5, market="player_rush_yds_alternate", book="dk", edge=0.07)]
    kept, _ = cap.apply_two_line_cap(rows)
    assert len(kept) == 2
    cap.assert_cap(kept)


def test_assert_cap_dicts_name_variants():
    cap = pytest.importorskip("propintel.lists.cap")
    rows = [{"league": "NBA", "player": n, "stat": "pts", "event_id": "e", "side": "over", "line": l}
            for n, l in (("A B", 20.5), ("A B ", 22.5), ("a b", 24.5))]
    with pytest.raises(cap.CapViolationError):
        cap.assert_cap(rows)


# ---------------------------------------------------------------- snapshot (spec §1)
def _snapmod():
    return pytest.importorskip("propintel.lists.snapshot")


@pytest.mark.parametrize("day,utc", [("2026-03-08", datetime(2026, 3, 8, 18, 0, tzinfo=UTC)),
                                     ("2026-11-01", datetime(2026, 11, 1, 19, 0, tzinfo=UTC))])
def test_daily_lock_dst(day, utc):
    s = _snapmod()
    daily = next(l for l in s.lock_plan(day, nfl_kickoffs=[]) if l.kind == "daily")
    assert daily.lock_time.astimezone(UTC) == utc


def test_nfl_early_lock_on_dst_end_sunday():
    s = _snapmod()
    from propintel.core.clock import at_local
    locks = s.lock_plan("2026-11-01", nfl_kickoffs=[at_local("2026-11-01", "13:00")])
    early = next(l for l in locks if l.kind == "nfl_early")
    assert early.lock_time.astimezone(UTC) == datetime(2026, 11, 1, 16, 30, tzinfo=UTC)


def _write_one(s, store, registry):
    from ..test_lists_snapshot import main_lock, snap_eval
    daily = main_lock()
    snap = s.build_snapshot(daily, [snap_eval(registry, daily.lock_time)], now=daily.lock_time)
    store.write(snap)
    return daily


def test_snapshot_rewrite_via_symlinked_dir(tmp_path, registry):
    s = _snapmod()
    real = tmp_path / "real"
    real.mkdir()
    link = tmp_path / "link"
    os.symlink(real, link)
    daily = _write_one(s, s.SnapshotStore(real), registry)
    with pytest.raises(s.SnapshotImmutableError):
        s.SnapshotStore(link).write(s.build_snapshot(daily, [], now=daily.lock_time + timedelta(minutes=5)))


def test_snapshot_rewrite_via_dotdot_path(tmp_path, registry):
    s = _snapmod()
    (tmp_path / "a").mkdir()
    daily = _write_one(s, s.SnapshotStore(tmp_path), registry)
    with pytest.raises(s.SnapshotImmutableError):
        s.SnapshotStore(tmp_path / "a" / "..").write(s.build_snapshot(daily, [], now=daily.lock_time))


def test_snapshot_same_lock_id_different_content(tmp_path, registry):
    s = _snapmod()
    store = s.SnapshotStore(tmp_path)
    daily = _write_one(s, store, registry)
    from ..test_lists_snapshot import snap_eval
    other = s.build_snapshot(daily, [snap_eval(registry, daily.lock_time, line=24.5)], now=daily.lock_time)
    with pytest.raises(s.SnapshotImmutableError):
        store.write(other)
    assert store.read(daily.lock_id).rows(League.NFL)[0]["line"] == 19.5


def test_snapshot_never_mixes_leagues(registry):
    s = _snapmod()
    from ..test_lists_snapshot import main_lock, snap_eval, NBA_730
    daily = main_lock()
    rows = [snap_eval(registry, daily.lock_time, league=League.NBA, commence=NBA_730, event_id="n1", player="B")]
    snap = s.build_snapshot(daily, rows, now=daily.lock_time)
    assert all(r["league"] == "NBA" for r in snap.rows(League.NBA))
    assert not snap.rows(League.NFL)


# ---------------------------------------------------------------- Lab (spec §1, §5, §10)
@pytest.mark.parametrize("excluded", ["lakers p1", "Lakers P1 ", " LAKERS  P1"])
def test_lab_hard_exclusion_is_case_and_whitespace_insensitive(excluded):
    solver = pytest.importorskip("propintel.lab.solver")
    from propintel.lab.request import LabRequest
    from ..test_lab import NOW, _pool
    req = LabRequest(league=League.NBA, legs=3, exclude_players=(excluded,))
    res = solver.solve(req, _pool(), NOW)
    norm = lambda x: " ".join(x.lower().split())
    assert all(norm(l.quote.player) != norm(excluded) for l in res.legs)


def test_lab_never_mixes_leagues_when_single_league():
    solver = pytest.importorskip("propintel.lab.solver")
    from propintel.lab.request import LabRequest
    from ..test_lab import NOW, _pool
    res = solver.solve(LabRequest(legs=4, single_league=True), _pool(), NOW)
    assert len({l.league for l in res.legs}) <= 1
