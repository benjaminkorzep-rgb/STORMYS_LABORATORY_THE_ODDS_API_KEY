"""Per-game view (spec §1): every qualifying prop for a game, ranked by edge,
2-line cap across the whole view. UNPROVEN rows appear only in a separate,
clearly flagged section, never in the ranked list."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Iterable

from propintel.core.types import Evaluation, League, LeagueMixError, Status
from propintel.lists.cap import Dropped, apply_two_line_cap, prop_type
from propintel.lists.ranking import has_feed_stamps, sort_key

UNPROVEN_FLAG = "UNPROVEN: calibration not proven out of sample; not ranked, shown for information only"


@dataclass(frozen=True)
class GameView:
    event_id: str
    league: League
    home_team: str
    away_team: str
    commence_time: datetime
    ranked: tuple[Evaluation, ...]
    unproven: tuple[Evaluation, ...]
    dropped: tuple[Dropped, ...]
    unproven_flag: str = UNPROVEN_FLAG


def per_game_view(evaluations: Iterable[Evaluation]) -> dict[str, GameView]:
    by_event: dict[str, list[Evaluation]] = {}
    for e in evaluations:
        by_event.setdefault(e.quote.event_id, []).append(e)
    out: dict[str, GameView] = {}
    for eid, rows in by_event.items():
        leagues = {r.league for r in rows}
        if len(leagues) > 1:
            raise LeagueMixError(f"event {eid} carries both leagues")
        dropped: list[Dropped] = []
        qual, unp = [], []
        for e in rows:
            if e.status is Status.REJECTED:
                dropped.append(Dropped(e, "rejected by gates"))
            elif not has_feed_stamps(e):
                dropped.append(Dropped(e, "no feed timestamps: row cannot be linked to its inputs"))
            elif e.status is Status.QUALIFIED:
                qual.append(e)
            else:
                unp.append(e)
        ranked, d1 = apply_two_line_cap(qual, sort_key=sort_key)
        used: dict = {}
        for e in ranked:
            used[prop_type(e)] = used.get(prop_type(e), 0) + 1
        unproven, d2 = apply_two_line_cap(unp, sort_key=sort_key, reserved=used)
        q = rows[0].quote
        out[eid] = GameView(eid, q.league, q.home_team, q.away_team, q.commence_time, tuple(ranked),
                            tuple(unproven), tuple(dropped + d1 + d2))
    return out
