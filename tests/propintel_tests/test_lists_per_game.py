"""Spec §1: per-game rankings. Same gates, cap applied; UNPROVEN only in a
separate flagged section, never in the ranked list."""
from __future__ import annotations

import pytest

from propintel.core.types import League, LeagueMixError, Status
from propintel.lists.cap import assert_cap
from propintel.lists.per_game import UNPROVEN_FLAG, per_game_view

from .test_lists_cap import make_eval


def test_every_game_gets_its_own_ranked_view():
    rows = [make_eval(player=f"A{i}", event_id="g1", edge=0.01 * (i + 1)) for i in range(3)]
    rows += [make_eval(player=f"B{i}", event_id="g2", edge=0.02) for i in range(2)]
    views = per_game_view(rows)
    assert set(views) == {"g1", "g2"}
    assert [e.quote.player for e in views["g1"].ranked] == ["A2", "A1", "A0"]
    assert views["g1"].league is League.NFL


def test_rejected_excluded_and_unproven_only_in_flagged_section():
    rows = [make_eval(player="Q", edge=0.04), make_eval(player="U", edge=0.5, status=Status.UNPROVEN),
            make_eval(player="R", edge=0.9, status=Status.REJECTED)]
    v = per_game_view(rows)["evt1"]
    assert [e.quote.player for e in v.ranked] == ["Q"]
    assert all(e.status is Status.QUALIFIED for e in v.ranked)
    assert [e.quote.player for e in v.unproven] == ["U"]
    assert v.unproven_flag == UNPROVEN_FLAG and "unproven" in UNPROVEN_FLAG.lower()
    assert "R" not in {e.quote.player for e in (*v.ranked, *v.unproven)}


def test_cap_applies_across_whole_game_view():
    rows = [make_eval(player="W", line=l, edge=0.1 - l / 1000) for l in (14.5, 19.5)]
    rows += [make_eval(player="W", line=24.5, edge=0.5, status=Status.UNPROVEN)]
    rows += [make_eval(player="W", line=l, edge=0.05) for l in (29.5, 34.5)]
    v = per_game_view(rows)["evt1"]
    assert [e.quote.line for e in v.ranked] == [14.5, 19.5]
    assert v.unproven == ()
    assert_cap(list(v.ranked) + list(v.unproven))
    assert len(v.dropped) == 3


def test_event_with_two_leagues_raises():
    rows = [make_eval(event_id="g"), make_eval(league=League.NBA, player="J", market="player_points", line=20.5,
                                               event_id="g")]
    with pytest.raises(LeagueMixError):
        per_game_view(rows)


def test_every_row_links_to_feed_stamps():
    v = per_game_view([make_eval(), make_eval(player="U", status=Status.UNPROVEN)])["evt1"]
    for e in (*v.ranked, *v.unproven):
        assert e.quote.stamp in e.input_stamps


def test_row_without_feed_stamps_is_refused():
    from dataclasses import replace
    bad = replace(make_eval(player="NoStamp"), input_stamps=())
    v = per_game_view([bad, make_eval()])["evt1"]
    assert [e.quote.player for e in v.ranked] == ["Wilson"]
    assert any("timestamp" in d.reason for d in v.dropped)
