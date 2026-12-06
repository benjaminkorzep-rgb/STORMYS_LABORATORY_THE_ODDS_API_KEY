"""Independent checker for Lab results.

Deliberately re-implements every rule instead of importing the solver's
helpers, so a solver bug cannot hide behind a shared function. Returns a list
of human-readable problems; empty means the result is valid.
"""
from __future__ import annotations

from collections import Counter
from datetime import datetime
from typing import Iterable

from propintel.core.types import Evaluation, Status

MAX_AGE_S = 300.0  # 5-minute TTL
CAP = 2


def _team_hit(e: Evaluation, teams: Iterable[str]) -> bool:
    teams = [t.lower() for t in teams]
    if not teams:
        return False
    team = (e.projection_summary or {}).get("team")
    names = [team] if team else [e.quote.home_team, e.quote.away_team]
    return any(t in n.lower() for t in teams for n in names if n)


def _hard_ok(e: Evaluation, req, now: datetime, pulled: set) -> str | None:
    q = e.quote
    if e.status is Status.REJECTED:
        return "rejected by gates"
    if e.model_prob is None:
        return "no model probability"
    if q.commence_time <= now:
        return "game started"
    age = (now - q.stamp.fetched_at).total_seconds()
    if age < 0 or age > MAX_AGE_S:
        return f"stale quote ({age:.0f}s)"
    if q.line_key in pulled:
        return "pulled line"
    if q.player.lower() in {p.lower() for p in req.exclude_players}:
        return "excluded player"
    if _team_hit(e, req.exclude_teams):
        return "excluded team"
    if req.league is not None and e.league is not req.league:
        return "wrong league"
    return None


def validate(result, req, pool: list[Evaluation], now: datetime, pulled: Iterable[tuple] = ()) -> list[str]:
    pulled = set(pulled)
    out: list[str] = []
    legs = tuple(result.legs)
    names = {b.constraint for b in result.bends}

    for b in result.bends:
        if not b.reason or b.cost < 0:
            out.append(f"bend {b.constraint} lacks a reason or has negative cost")

    if not legs:
        valid = [e for e in pool if _hard_ok(e, req, now, pulled) is None]
        if valid:
            out.append(f"empty result while {len(valid)} valid legs exist")
        if not result.message:
            out.append("empty result without an explanation")
        return out

    for e in legs:
        if e not in pool:
            out.append(f"leg {e.quote.player} not from the pool")
        why = _hard_ok(e, req, now, pulled)
        if why:
            out.append(f"hard violation {e.quote.player} {e.quote.stat} {e.quote.side}: {why}")
    if (req.single_league or req.league is not None) and len({e.league for e in legs}) > 1:
        out.append("hard violation: leagues mixed")
    keys = Counter(e.quote.line_key for e in legs)
    if any(n > 1 for n in keys.values()):
        out.append("hard violation: duplicate line")
    cap = Counter((e.league, e.quote.player, e.quote.stat) for e in legs)
    for k, n in cap.items():
        if n > CAP:
            out.append(f"hard violation: {n} lines for {k} (cap {CAP})")
    sides: dict = {}
    for e in legs:
        sides.setdefault((e.league, e.quote.player, e.quote.stat), set()).add(e.quote.side)
    for k, s in sides.items():
        if len(s) > 1:
            out.append(f"hard violation: over and under on {k}")

    # Every unmet soft constraint must be listed as a bend.
    def need(cond: bool, name: str) -> None:
        if cond and name not in names:
            out.append(f"soft constraint {name} unmet without a listed bend")

    dec = 1.0
    for e in legs:
        p = e.quote.price
        dec *= 1 + (p / 100 if p > 0 else 100 / -p)
    need(len(legs) != req.legs, "legs")
    if req.min_american is not None and not req.guaranteed:
        t = req.min_american
        need(dec < (1 + (t / 100 if t > 0 else 100 / -t)) - 1e-9, "min_american")
    need(req.sides != "any" and any(e.quote.side != req.sides for e in legs), "sides")
    need(bool(req.prop_types) and any(e.quote.stat not in req.prop_types for e in legs), "prop_types")
    need(req.require_plus_ev_each and any((e.ev or 0) <= 0 for e in legs), "require_plus_ev_each")
    if req.max_same_game_legs is not None:
        need(max(Counter(e.quote.event_id for e in legs).values()) > req.max_same_game_legs, "max_same_game_legs")
    need(any(e.status is Status.UNPROVEN for e in legs), "status")
    got_players = {e.quote.player for e in legs}
    need(any(p not in got_players for p in req.include_players), "include_players")
    got_keys = {e.quote.line_key for e in legs}
    need(any(k not in got_keys for k in req.include_legs), "include_legs")
    need(bool(req.event_ids) and any(e.quote.event_id not in req.event_ids for e in legs), "event_ids")
    need(req.ignore_correlation, "ignore_correlation")
    if req.after_loss and req.previous_stake_units is not None:
        if result.stake_units > req.previous_stake_units + 1e-12:
            out.append("raised stake after a loss")
        need(req.stake_units > req.previous_stake_units, "stake_units")

    # Numbers must be internally consistent.
    p = result.true_joint_prob
    if p is None or not 0 <= p <= 1:
        out.append("joint probability missing or out of range")
    else:
        if abs(result.ev - (p * dec - 1)) > 1e-9:
            out.append("EV is not true_joint_prob x offered decimal - 1")
        b = dec - 1
        full = max(0.0, (b * p - (1 - p)) / b)
        if result.quarter_kelly > full / 4 + 1e-12:
            out.append("stake suggestion above quarter Kelly")
    if abs(result.sum_of_leg_edges - sum((e.edge or 0) for e in legs)) > 1e-9:
        out.append("sum_of_leg_edges mismatch")
    return out
