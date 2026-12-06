"""Spec §1: at most 2 lines per (league, player, stat) in every list, regardless
of side, book or alternate. Written before propintel/lists/cap.py."""
from __future__ import annotations

from datetime import timedelta

import pytest

from propintel.core.types import Evaluation, GateResult, League, Status
from propintel.lists.cap import CapViolationError, apply_two_line_cap, assert_cap, prop_type

from .conftest import T0, quote, stamp


def make_eval(
    *,
    league: League = League.NFL,
    player: str = "Wilson",
    market: str = "player_rush_yds",
    side: str = "over",
    line: float = 19.5,
    price: int = -110,
    book: str = "pinnacle",
    edge: float = 0.05,
    ev: float = 0.04,
    status: Status = Status.QUALIFIED,
    event_id: str = "evt1",
    fetched=T0,
    commence=T0 + timedelta(hours=4),
    freshness_metrics: dict | None = None,
    mode: str | None = "live",
    lock_time=None,
) -> Evaluation:
    q = quote(league=league, player=player, market=market, side=side, line=line, price=price, book=book,
              event_id=event_id, fetched=fetched, commence=commence)
    gates = (
        GateResult("freshness", True, "ok", freshness_metrics if freshness_metrics is not None else {"age_s": 0.0}),
        GateResult("availability", True, "ok"),
        GateResult("opportunity", True, "ok"),
        GateResult("calibration", status is not Status.UNPROVEN, "ok" if status is not Status.UNPROVEN else "unproven"),
        GateResult("edge", True, "ok"),
    )
    fair = 0.5
    return Evaluation(
        quote=q, status=status, gates=gates, model_version="m-1", model_prob=fair + edge,
        prob_low=fair + edge - 0.05, prob_high=fair + edge + 0.05, fair_prob=fair, edge=edge, ev=ev,
        calibration_grade="A", projection_summary={"mean": 30.0},
        input_stamps=(q.stamp, stamp(fetched, "injury-report")), mode=mode, lock_time=lock_time,
    )


def test_prop_type_is_league_player_stat():
    e = make_eval(market="player_rush_yds_alternate", side="under", book="dk")
    assert prop_type(e) == ("NFL", "wilson", "rush_yds")  # name normalised: the cap unit is the player


def test_at_most_two_lines_regardless_of_side_book_alternate():
    rows = [
        make_eval(line=19.5, edge=0.10),
        make_eval(line=24.5, edge=0.08, market="player_rush_yds_alternate"),
        make_eval(line=29.5, edge=0.06, market="player_rush_yds_alternate", book="dk"),
        make_eval(line=14.5, side="under", edge=0.09, book="fanduel"),
    ]
    kept, dropped = apply_two_line_cap(rows)
    assert len(kept) == 2
    assert sorted(k.quote.line for k in kept) == [14.5, 19.5]  # the two best edges
    assert len(dropped) == 2
    assert all("cap" in d.reason for d in dropped)
    assert_cap(kept)


def test_two_kept_wilson_lines_example():
    rows = [make_eval(line=19.5, edge=0.07), make_eval(line=24.5, edge=0.06)]
    kept, dropped = apply_two_line_cap(rows)
    assert [k.quote.line for k in kept] == [19.5, 24.5]
    assert dropped == []


def test_dedupe_identical_line_across_books_keeps_best_price():
    rows = [
        make_eval(line=19.5, price=-120, book="dk", edge=0.05),
        make_eval(line=19.5, price=-105, book="fanduel", edge=0.05),
        make_eval(line=19.5, price=-115, book="pinnacle", edge=0.05),
    ]
    kept, dropped = apply_two_line_cap(rows)
    assert len(kept) == 1
    assert kept[0].quote.book == "fanduel"
    assert len(dropped) == 2
    assert all("duplicate" in d.reason for d in dropped)


def test_dedupe_then_cap_counts_distinct_lines():
    rows = [
        make_eval(line=19.5, price=-110, book="dk", edge=0.09),
        make_eval(line=19.5, price=+100, book="fd", edge=0.09),
        make_eval(line=24.5, edge=0.07),
        make_eval(line=29.5, edge=0.05),
    ]
    kept, _ = apply_two_line_cap(rows)
    assert [(k.quote.line, k.quote.book) for k in kept] == [(19.5, "fd"), (24.5, "pinnacle")]


def test_cap_is_per_player_and_stat():
    rows = [make_eval(player=p, market=m, line=l, edge=0.05)
            for p in ("A", "B") for m in ("player_rush_yds", "player_receptions") for l in (1.5, 2.5, 3.5)]
    kept, dropped = apply_two_line_cap(rows)
    assert len(kept) == 8 and len(dropped) == 4
    assert_cap(kept)


def test_kept_preserves_sort_order():
    rows = [make_eval(player=f"P{i}", edge=0.01 * i) for i in range(1, 6)]
    kept, _ = apply_two_line_cap(rows)
    assert [k.edge for k in kept] == sorted((k.edge for k in kept), reverse=True)


def test_assert_cap_raises_on_three_lines():
    rows = [make_eval(line=l) for l in (19.5, 24.5, 29.5)]
    with pytest.raises(CapViolationError):
        assert_cap(rows)


def test_assert_cap_raises_on_duplicate_line():
    rows = [make_eval(line=19.5, book="dk"), make_eval(line=19.5, book="fd")]
    with pytest.raises(CapViolationError):
        assert_cap(rows)


def test_assert_cap_accepts_snapshot_row_dicts():
    ok = [{"league": "NFL", "player": "W", "stat": "rush_yds", "event_id": "e", "side": "over", "line": l}
          for l in (19.5, 24.5)]
    assert_cap(ok)
    with pytest.raises(CapViolationError):
        assert_cap(ok + [{**ok[0], "line": 29.5}])
