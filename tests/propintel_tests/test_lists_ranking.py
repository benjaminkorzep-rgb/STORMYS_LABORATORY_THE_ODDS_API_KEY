"""Spec §1/§8.10: default sort is calibrated edge, tiebreak EV, never payout.
NFL and NBA are ranked separately; mixing them raises."""
from __future__ import annotations

import pytest

from propintel.core.types import League, LeagueMixError, Status
from propintel.lists.ranking import build_top, rank, rank_by_league, sort_key

from .test_lists_cap import make_eval


def test_sorted_by_edge_desc():
    rows = [make_eval(player=f"P{i}", edge=e) for i, e in enumerate([0.03, 0.09, 0.05])]
    assert [r.edge for r in rank(rows)] == [0.09, 0.05, 0.03]


def test_tiebreak_is_ev():
    a = make_eval(player="A", edge=0.05, ev=0.02)
    b = make_eval(player="B", edge=0.05, ev=0.08)
    assert [r.quote.player for r in rank([a, b])] == ["B", "A"]


def test_never_sorted_by_payout():
    longshot = make_eval(player="Long", price=+450, edge=0.031, ev=0.20)
    solid = make_eval(player="Solid", price=-140, edge=0.060, ev=0.03)
    assert [r.quote.player for r in rank([longshot, solid])] == ["Solid", "Long"]
    # price never enters the key
    k = sort_key(solid)
    assert -140 not in k and 140 not in k


def test_mixing_leagues_raises():
    nfl = make_eval(league=League.NFL)
    nba = make_eval(league=League.NBA, player="Jokic", market="player_points", line=25.5)
    with pytest.raises(LeagueMixError):
        rank([nfl, nba])
    with pytest.raises(LeagueMixError):
        rank([nfl], league=League.NBA)


def test_rank_by_league_keeps_rankings_separate():
    nfl = [make_eval(player=f"N{i}", edge=0.01 * (i + 1)) for i in range(3)]
    nba = [make_eval(league=League.NBA, player=f"B{i}", market="player_points", line=20.5, edge=0.02 * (i + 1))
           for i in range(2)]
    out = rank_by_league(nfl + nba)
    assert set(out) == {League.NFL, League.NBA}
    assert all(r.league is League.NFL for r in out[League.NFL])
    assert [r.quote.player for r in out[League.NBA]] == ["B1", "B0"]


def test_rank_requires_edge():
    e = make_eval()
    object.__setattr__(e, "edge", None)
    with pytest.raises(ValueError):
        rank([e])


def test_build_top_qualified_only_capped_and_truncated():
    rows = [make_eval(player=f"P{i}", edge=0.01 + i * 0.001) for i in range(60)]
    rows += [make_eval(player="U", edge=0.9, status=Status.UNPROVEN)]
    rows += [make_eval(player="W", line=l, edge=0.5) for l in (9.5, 14.5, 19.5)]
    top, dropped = build_top(rows, League.NFL, n=50)
    assert len(top) == 50
    assert all(r.status is Status.QUALIFIED for r in top)
    assert sum(r.quote.player == "W" for r in top) == 2
    assert top[0].quote.player == "W"
    assert any("cap" in d.reason for d in dropped)
    assert any("unproven" in d.reason.lower() for d in dropped)
