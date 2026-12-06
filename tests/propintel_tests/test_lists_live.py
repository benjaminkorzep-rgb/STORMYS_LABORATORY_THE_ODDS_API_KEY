"""Spec §1/§0.3: live Top 50 refreshed every 5 minutes. Lines not re-confirmed
are purged (never shown stale); pulled lines are information and trigger a
re-check of the player's other props. Written before propintel/lists/live.py."""
from __future__ import annotations

import logging
from dataclasses import replace
from datetime import timedelta

import numpy as np
import pytest

from propintel.core.clock import FixedClock
from propintel.core.types import League, LeagueMixError, Status
from propintel.gates.config import GateConfig
from propintel.gates.pipeline import Mode, evaluate
from propintel.lists.cap import assert_cap
from propintel.lists.live import CycleReport, LiveTop50, PulledLine

from .conftest import T0, projection, quote
from .test_lists_cap import make_eval

KICK = T0 + timedelta(hours=4)


def q_at(clock, player="Wilson", market="player_rush_yds", line=19.5, book="pinnacle", commence=KICK,
         league=League.NFL, event_id="evt1"):
    return quote(league=league, player=player, market=market, line=line, book=book, commence=commence,
                 fetched=clock.now(), event_id=event_id)


def real_evaluate_fn(clock, registry, calls=None):
    projs = {}

    def fn(q):
        if calls is not None:
            calls.append(q.key)
        key = (q.player, q.stat)
        if key not in projs:
            mean = 40 if q.stat == "rush_yds" else 5
            projs[key] = projection(player=q.player, stat=q.stat,
                                    samples=np.random.default_rng(3).normal(mean, mean / 3, 20000).clip(0))
        return evaluate(q, projs[key], GateConfig.default(q.league), registry, mode=Mode.LIVE, now=clock.now())

    return fn


def fake_fn(edges: dict, calls=None, status=Status.QUALIFIED):
    """Evaluation with a chosen edge per (player, line); everything else as make_eval."""

    def fn(q):
        if calls is not None:
            calls.append(q.key)
        e = make_eval(edge=edges.get((q.player, q.line), 0.05), status=status)
        return replace(e, quote=q, input_stamps=(q.stamp, *e.input_stamps[1:]))

    return fn


def test_cycle_publishes_qualified_rows_with_feed_stamps(registry):
    clock = FixedClock(T0)
    live = LiveTop50(League.NFL, clock)
    rep = live.run_cycle([q_at(clock), q_at(clock, player="Other")], real_evaluate_fn(clock, registry))
    assert isinstance(rep, CycleReport)
    assert {r.evaluation.quote.player for r in rep.published} == {"Wilson", "Other"}
    for r in live.published():
        assert r.feed_stamps and r.evaluation.quote.stamp in r.feed_stamps
        assert all(s.fetched_at and s.as_of and s.source for s in r.feed_stamps)


def test_line_not_reconfirmed_is_purged_not_stale(registry):
    clock = FixedClock(T0)
    live = LiveTop50(League.NFL, clock)
    fn = real_evaluate_fn(clock, registry)
    live.run_cycle([q_at(clock), q_at(clock, player="Other")], fn)
    clock.advance(minutes=5)
    rep = live.run_cycle([q_at(clock)], fn)
    assert [r.evaluation.quote.player for r in live.published()] == ["Wilson"]
    purged = {p.quote.player: p.reason for p in rep.purged}
    assert "Other" in purged and "re-confirmed" in purged["Other"]
    assert all(r.age_s(clock.now()) <= 300 for r in live.published())


def test_resent_quote_with_old_timestamp_is_purged(registry):
    clock = FixedClock(T0)
    live = LiveTop50(League.NFL, clock)
    fn = real_evaluate_fn(clock, registry)
    old = q_at(clock)
    live.run_cycle([old], fn)
    clock.advance(minutes=6)
    rep = live.run_cycle([old], fn)  # feed handed back the same stale record
    assert live.published() == []
    assert any("stale" in p.reason or "re-confirmed" in p.reason for p in rep.purged)


def test_started_game_lines_are_purged(registry):
    clock = FixedClock(T0)
    live = LiveTop50(League.NFL, clock)
    fn = real_evaluate_fn(clock, registry)
    soon = T0 + timedelta(minutes=3)
    live.run_cycle([q_at(clock, commence=soon)], fn)
    assert len(live.published()) == 1
    clock.advance(minutes=5)
    rep = live.run_cycle([q_at(clock, commence=soon)], fn)
    assert live.published() == []
    assert any("started" in p.reason for p in rep.purged)
    assert rep.pulled == ()


def test_pulled_line_logged_as_information_and_triggers_recheck(registry, caplog):
    clock = FixedClock(T0)
    live = LiveTop50(League.NFL, clock)
    calls: list = []
    fn = real_evaluate_fn(clock, registry, calls)
    live.run_cycle([q_at(clock), q_at(clock, market="player_receptions", line=2.5), q_at(clock, player="Other")], fn)
    clock.advance(minutes=5)
    calls.clear()
    with caplog.at_level(logging.INFO, logger="propintel.lists.live"):
        rep = live.run_cycle([q_at(clock, market="player_receptions", line=2.5), q_at(clock, player="Other")], fn)
    assert len(rep.pulled) == 1
    pl = rep.pulled[0]
    assert isinstance(pl, PulledLine)
    assert pl.quote.player == "Wilson" and pl.quote.stat == "rush_yds" and pl.quote.line == 19.5
    assert pl.detected_at == clock.now()
    assert rep.rechecked_players == ("Wilson",)
    rec_key = q_at(clock, market="player_receptions", line=2.5).key
    assert calls.count(rec_key) == 2  # normal pass + re-check
    other_key = q_at(clock, player="Other").key
    assert calls.count(other_key) == 1
    assert any("pulled" in r.getMessage().lower() for r in caplog.records)
    # a pull is information, not a blank row
    assert all(r.evaluation.quote.line != 19.5 or r.evaluation.quote.stat != "rush_yds" for r in live.published())


def test_recheck_result_is_authoritative():
    clock = FixedClock(T0)
    live = LiveTop50(League.NFL, clock)
    seen: dict = {}

    def fn(q):
        seen[q.key] = seen.get(q.key, 0) + 1
        e = make_eval(edge=0.05)
        st = Status.REJECTED if (q.stat == "receptions" and seen[q.key] >= 3) else Status.QUALIFIED
        return replace(e, quote=q, status=st, input_stamps=(q.stamp,))

    live.run_cycle([q_at(clock), q_at(clock, market="player_receptions", line=2.5)], fn)
    clock.advance(minutes=5)
    rep = live.run_cycle([q_at(clock, market="player_receptions", line=2.5)], fn)
    assert rep.rechecked_players == ("Wilson",)
    assert live.published() == []


def test_no_published_row_older_than_ttl(registry):
    clock = FixedClock(T0)
    live = LiveTop50(League.NFL, clock)
    live.run_cycle([q_at(clock)], real_evaluate_fn(clock, registry))
    clock.advance(minutes=4, seconds=59)
    assert len(live.published()) == 1
    assert all(r.age_s(clock.now()) <= 300 for r in live.published())
    clock.advance(seconds=2)
    assert live.published() == []


def test_purge_count_logged_every_cycle(registry, caplog):
    clock = FixedClock(T0)
    live = LiveTop50(League.NFL, clock)
    fn = real_evaluate_fn(clock, registry)
    with caplog.at_level(logging.INFO, logger="propintel.lists.live"):
        r1 = live.run_cycle([q_at(clock)], fn)
        clock.advance(minutes=5)
        r2 = live.run_cycle([], fn)
    msgs = [r.getMessage() for r in caplog.records if "purged" in r.getMessage()]
    assert len(msgs) >= 2
    assert r1.purge_count == 0 and r2.purge_count == 1


def test_top50_qualified_only_capped_sorted_by_edge():
    clock = FixedClock(T0)
    live = LiveTop50(League.NFL, clock)
    quotes = [q_at(clock, player=f"P{i}") for i in range(60)]
    quotes += [q_at(clock, player="Wilson", line=l) for l in (14.5, 19.5, 24.5)]
    edges = {(f"P{i}", 19.5): 0.03 + i / 1000 for i in range(60)}
    edges.update({("Wilson", 14.5): 0.30, ("Wilson", 19.5): 0.40, ("Wilson", 24.5): 0.20})
    rep = live.run_cycle(quotes, fake_fn(edges))
    pub = live.published()
    assert len(pub) == 50
    evs = [r.evaluation for r in pub]
    assert_cap(evs)
    assert [e.quote.line for e in evs[:2]] == [19.5, 14.5]
    assert [e.edge for e in evs] == sorted((e.edge for e in evs), reverse=True)
    assert rep.dropped_by_cap


def test_unproven_never_in_live_top50():
    clock = FixedClock(T0)
    live = LiveTop50(League.NFL, clock)
    live.run_cycle([q_at(clock)], fake_fn({}, status=Status.UNPROVEN))
    assert live.published() == []


def test_league_mix_raises():
    clock = FixedClock(T0)
    live = LiveTop50(League.NFL, clock)
    nba = q_at(clock, league=League.NBA, player="Jokic", market="player_points", line=25.5)
    with pytest.raises(LeagueMixError):
        live.run_cycle([nba], fake_fn({}))
