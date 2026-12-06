"""Spec §11 — day-one acceptance suite, run end to end on the real pipeline:
engines -> quotes -> gates -> snapshot / live / per-game / Lab.

Inputs are synthetic (no live odds key in this environment); every module on the path is real.
"""
from __future__ import annotations

import logging
from datetime import date, datetime, timedelta, timezone

import numpy as np
import pytest

from propintel.backtest.walkforward import PredRow, build_registry
from propintel.calibration.plots import write_league_plots
from propintel.core.clock import FixedClock, at_local
from propintel.core.types import FeedStamp, League, PropQuote, Status
from propintel.feeds.http import Response
from propintel.feeds.odds_api import OddsApiClient
from propintel.feeds.quota import QuotaExceeded, QuotaGuard
from propintel.gates.pipeline import Mode
from propintel.lab.request import LabRequest
from propintel.lab.solver import solve
from propintel.lab.validate import validate
from propintel.lists.cap import assert_cap
from propintel.lists.live import LiveTop50
from propintel.lists.per_game import per_game_view
from propintel.lists.ranking import build_top
from propintel.lists.snapshot import SnapshotImmutableError, SnapshotStore, build_snapshot, lock_plan
from propintel.nba.engine import simulate_game as nba_sim
from propintel.nfl.engine import simulate_game as nfl_sim
from propintel.slate import evaluate_slate
from propintel.wilson.replay import run_replay

from . import test_lab
from .test_nba_engine import _ctx as nba_ctx, _players as nba_players
from .test_nfl_engine import ctx as nfl_ctx, roster as nfl_roster

UTC = timezone.utc
SUNDAY = "2026-12-06"
LOCK = at_local(SUNDAY, "14:00")
NFL_KICK = at_local(SUNDAY, "16:25")
NBA_TIP = at_local(SUNDAY, "19:30")
INPUTS_AT = LOCK - timedelta(hours=2)


def _registry():
    """Proven-looking curves built by the real walk-forward code from calibrated synthetic history."""
    rng = np.random.default_rng(7)
    rows = {League.NFL: [], League.NBA: []}
    for lg, stats in ((League.NFL, ("rush_yds", "rec_yds")), (League.NBA, ("pts", "reb"))):
        for d in range(90):
            day = date(2026, 9, 1) + timedelta(days=d)
            for st in stats:
                for p in rng.uniform(0.05, 0.95, 40):
                    rows[lg].append(PredRow(lg, st, day, float(p), int(rng.random() < p)))
    return build_registry(rows)


def _restamp(projections, at):
    from dataclasses import replace
    out = {}
    for k, p in projections.items():
        st = tuple(FeedStamp(s.source, at, at) for s in p.stamps) or (FeedStamp("injury-report", at, at),)
        out[k] = replace(p, stamps=st, opportunity=replace(p.opportunity, stamps=()))
    return out


def _quotes(league, projections, stats, commence, fetched, event_id):
    qs = []
    for (player, stat), p in projections.items():
        if stat not in stats or p.mean <= 0:
            continue
        med = float(np.median(np.asarray(p.samples)))
        base = max(0.5, round(med * 0.8) + 0.5)  # some lines soft enough to create edges
        market = {"rush_yds": "player_rush_yds", "rec_yds": "player_reception_yds",
                  "pts": "player_points", "reb": "player_rebounds"}[stat]
        ladder = [(market, base, -110, -110, "pinnacle"), (market + "_alternate", base + 5, 150, -190, "draftkings"),
                  (market + "_alternate", base + 10, 260, -350, "fanduel"), (market, base, -105, -115, "draftkings")]
        for mk, line, po, pu, book in ladder:
            st = FeedStamp("the-odds-api:v4", fetched, fetched)
            for side, pr, op in (("over", po, pu), ("under", pu, po)):
                qs.append(PropQuote(league=league, event_id=event_id, home_team="Home", away_team="Away",
                                    commence_time=commence, player=player, market=mk, side=side, line=line,
                                    price=pr, book=book, stamp=st, opposite_price=op))
    return qs


@pytest.fixture(scope="module")
def world():
    reg = _registry()
    nfl_p = _restamp(nfl_sim(nfl_ctx(), nfl_roster(), n_sims=6000, seed=1), INPUTS_AT)
    nba_p = _restamp(nba_sim(nba_ctx(), nba_players(), n_sims=6000, seed=1), INPUTS_AT)
    fetched = LOCK - timedelta(seconds=60)
    q = {League.NFL: _quotes(League.NFL, nfl_p, ("rush_yds", "rec_yds"), NFL_KICK, fetched, "nfl-g1"),
         League.NBA: _quotes(League.NBA, nba_p, ("pts", "reb"), NBA_TIP, fetched, "nba-g1")}
    proj = {League.NFL: nfl_p, League.NBA: nba_p}
    snap_evals = {lg: evaluate_slate(lg, q[lg], proj[lg], reg, mode=Mode.SNAPSHOT, now=LOCK, lock_time=LOCK)
                  for lg in (League.NFL, League.NBA)}
    return dict(reg=reg, q=q, proj=proj, snap=snap_evals)


def test_pipeline_produces_qualified_rows_in_both_leagues(world):
    for lg in (League.NFL, League.NBA):
        st = {e.status for e in world["snap"][lg]}
        assert Status.QUALIFIED in st and Status.REJECTED in st, (lg, st)


# §11.1 snapshot hash at 2:00 pm never changes; a later write fails loudly
def test_snapshot_hash_immutable(world, tmp_path, caplog):
    daily = next(l for l in lock_plan(SUNDAY, nfl_kickoffs=[NFL_KICK]) if l.kind == "daily")
    assert daily.lock_time == LOCK
    evs = world["snap"][League.NFL] + world["snap"][League.NBA]
    snap = build_snapshot(daily, evs, now=LOCK)
    assert snap.rows(League.NFL) and snap.rows(League.NBA)
    store = SnapshotStore(tmp_path)
    h = store.write(snap)
    assert store.read(snap_id(snap)).sha256 == h == store.ledger_hash(snap_id(snap))
    later = build_snapshot(daily, evs[:5], now=LOCK)
    with caplog.at_level(logging.ERROR), pytest.raises(SnapshotImmutableError):
        store.write(later)
    assert any(r.levelno >= logging.ERROR for r in caplog.records)
    assert store.read(snap_id(snap)).sha256 == h


def snap_id(snap):
    return snap.lock_id


# §11.2 no live row older than 5 minutes; purge count logged every cycle
def test_live_list_ttl_and_purge_logging(world, caplog):
    reg, proj = world["reg"], world["proj"][League.NBA]
    quotes = world["q"][League.NBA]
    clock = FixedClock(LOCK)
    live = LiveTop50(League.NBA, clock)

    def ev_fn(q):
        return evaluate_slate(League.NBA, [q], proj, reg, mode=Mode.LIVE, now=clock.now())[0]

    def refetch(qs, at):
        from dataclasses import replace
        return [replace(q, stamp=FeedStamp(q.stamp.source, at, at)) for q in qs]

    with caplog.at_level(logging.INFO):
        reports = [live.run_cycle(refetch(quotes, clock.now() - timedelta(seconds=20)), ev_fn)]
        for cycle in range(1, 4):
            gone = {r.evaluation.quote.key for r in live.published()[:1]}  # a published line is pulled
            clock.advance(minutes=5)
            quotes = [q for q in quotes if q.key not in gone]
            keep = quotes
            reports.append(live.run_cycle(refetch(keep, clock.now() - timedelta(seconds=10)), ev_fn))
            for r in live.published():
                assert r.age_s(clock.now()) <= 300
    assert all(hasattr(r, "purge_count") for r in reports)
    assert sum(r.purge_count for r in reports[1:]) > 0
    assert any(r.rechecked_players for r in reports[1:])
    purge_logs = [r for r in caplog.records if "purge" in r.getMessage().lower()]
    assert len(purge_logs) >= len(reports)
    clock.advance(minutes=6)  # no cycle ran: everything is older than the TTL
    assert live.published() == []


# §11.3 no player appears with more than 2 lines of one prop type, in any list
def test_two_line_cap_everywhere(world):
    evs = world["snap"][League.NFL] + world["snap"][League.NBA]
    daily = next(l for l in lock_plan(SUNDAY, nfl_kickoffs=[NFL_KICK]) if l.kind == "daily")
    snap = build_snapshot(daily, evs, now=LOCK)
    for lg in (League.NFL, League.NBA):
        assert_cap(snap.rows(lg))
        top, _ = build_top(world["snap"][lg], lg)
        assert_cap(top)
    for view in per_game_view(evs).values():
        assert_cap(list(view.ranked))
    nba_live = evaluate_slate(League.NBA, world["q"][League.NBA], world["proj"][League.NBA], world["reg"],
                              mode=Mode.LIVE, now=LOCK)
    res = solve(LabRequest(league=League.NBA, legs=6), nba_live, LOCK)
    assert_cap(list(res.legs))


# §11.4 every row links to its feed timestamps
def test_every_row_links_to_feed_timestamps(world):
    daily = next(l for l in lock_plan(SUNDAY, nfl_kickoffs=[NFL_KICK]) if l.kind == "daily")
    snap = build_snapshot(daily, world["snap"][League.NFL] + world["snap"][League.NBA], now=LOCK)
    for lg in (League.NFL, League.NBA):
        for row in snap.rows(lg):
            stamps = row.get("feed_stamps")
            assert stamps, row
            assert any(s["source"] == "the-odds-api:v4" for s in stamps)
            assert all({"source", "fetched_at", "as_of"} <= set(s) for s in stamps)
            assert row.get("model_version") and row.get("book") and row.get("price") is not None
    for e in world["snap"][League.NFL]:
        assert e.input_stamps and e.input_stamps[0].source == "the-odds-api:v4"


# §11.5 Wilson replay passes
def test_wilson_replay():
    r = run_replay()
    assert r.evaluation.status is Status.REJECTED and r.evaluation.failed_gate.gate == "opportunity"
    assert build_top([r.evaluation], League.NFL)[0] == []


# §11.6 all 10 impossible Lab requests return a valid closest combination with listed bends
IMPOSSIBLE = [n for n in dir(test_lab) if n.startswith("test_impossible_")]


def test_there_are_ten_impossible_requests():
    assert len(IMPOSSIBLE) == 10


@pytest.mark.parametrize("name", IMPOSSIBLE)
def test_impossible_lab_request(name):
    getattr(test_lab, name)(test_lab._pool())


def test_lab_on_real_pipeline_rows_is_valid(world):
    nba_live = evaluate_slate(League.NBA, world["q"][League.NBA], world["proj"][League.NBA], world["reg"],
                              mode=Mode.LIVE, now=LOCK)
    req = LabRequest(league=League.NBA, legs=4, sides="over", min_american=300, exclude_players=("h0",))
    res = solve(req, nba_live, LOCK)
    assert validate(res, req, nba_live, LOCK) == []
    assert res.legs and res.message


# §11.7 NFL and NBA calibration plots exist and are separate
def test_calibration_plots_separate(world, tmp_path):
    paths = write_league_plots(world["reg"], tmp_path)
    nfl, nba = paths[League.NFL].read_text(), paths[League.NBA].read_text()
    assert paths[League.NFL] != paths[League.NBA] and nfl != nba
    assert "NFL" in nfl and "NBA" not in nfl and "NBA" in nba and "NFL" not in nba


# §11.8 API quota guard trips before the quota is spent
def test_quota_guard_trips_before_spending():
    calls = []

    def transport(url, headers):
        calls.append(url)
        return Response(200, {"x-requests-remaining": "9", "x-requests-used": "491", "x-requests-last": "3"}, b"[]")

    guard = QuotaGuard(remaining=12, used=488, plan="free", reserve=10)
    client = OddsApiClient(transport, FixedClock(LOCK), guard, env={"ODDS_API_KEY": "test-placeholder"})
    with pytest.raises(QuotaExceeded):
        client.event_props("basketball_nba", "nba-g1", ["player_points", "player_rebounds", "player_assists"])
    assert calls == []  # tripped before any request was sent
    assert guard.remaining == 12
