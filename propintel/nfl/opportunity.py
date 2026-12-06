"""Opportunity: team play volume from the game script, and who gets the work.

Team volume
-----------
- Plays per team rise with the game total: `team_plays(total)`.
- The rush share of a team's plays rises with its margin: teams that lead run
  more, teams that trail throw more. `rush_share(margin)`. Since the simulated
  margin is centred on -spread, favourites run more on average.

Teammate-out redistribution (documented rule)
---------------------------------------------
For each player named in `teammates_out`, processed in name order:

1. The player is set inactive (p_active = 0) and all his shares go to 0.
2. Carry share (and red-zone share) he vacates goes to the remaining players
   on his team AT HIS POSITION (an RB's carries stay with the RBs), in
   proportion to their current share, except that the next man up (the
   remaining player at that position with the best depth rank) has his weight
   multiplied by NEXT_UP_WEIGHT. If every remaining weight is 0 the next man up
   gets it all. If nobody is left at the position, it goes to the team's other
   ball carriers in proportion to their shares.
3. Target share he vacates goes to every remaining pass catcher on his team
   (RB/WR/TE, never QB), in proportion to target share, with the same
   NEXT_UP_WEIGHT on the next man up at his position.
4. The next man up also inherits route participation: max(own, vacated).
   Snap share L3 is history and is not changed; a role change only counts as
   confirmed when the caller says so (role_change_confirmed).

Shares are conserved: what is vacated is handed out in full.
"""
from __future__ import annotations

from dataclasses import replace
from typing import Iterable

import numpy as np

from propintel.nfl.inputs import NflPlayerInputs

BASE_PLAYS = 62.0  # offensive plays per team at a 44-point total
PLAYS_PER_TOTAL_POINT = 0.30
BASE_RUSH_SHARE = 0.42
RUSH_SHARE_PER_MARGIN_POINT = 0.006
RUSH_SHARE_BOUNDS = (0.28, 0.58)
TARGETS_PER_DROPBACK = 0.88  # sacks, scrambles and throwaways produce no target
NEXT_UP_WEIGHT = 2.0

PASS_CATCHERS = ("RB", "WR", "TE")


def team_plays(total: float):
    """Expected offensive plays for one team given the game total (array-safe)."""
    return np.clip(BASE_PLAYS + PLAYS_PER_TOTAL_POINT * (np.asarray(total, dtype=float) - 44.0), 50.0, 75.0)


def rush_share(margin):
    """Share of a team's plays that are rushes, given its margin (team score - opponent)."""
    lo, hi = RUSH_SHARE_BOUNDS
    return np.clip(BASE_RUSH_SHARE + RUSH_SHARE_PER_MARGIN_POINT * np.asarray(margin, dtype=float), lo, hi)


def _next_up(cands: list[NflPlayerInputs], position: str) -> str | None:
    same = [p for p in cands if p.position == position]
    if not same:
        return None
    return min(same, key=lambda p: (p.depth_rank, p.player)).player


def _hand_out(by_name: dict[str, NflPlayerInputs], recipients: list[str], attr: str, amount: float,
              next_up: str | None) -> bool:
    if amount <= 0 or not recipients:
        return amount <= 0
    w = np.array([getattr(by_name[n], attr) * (NEXT_UP_WEIGHT if n == next_up else 1.0) for n in recipients])
    if w.sum() <= 0:
        if next_up is None or next_up not in recipients:
            w = np.ones(len(recipients))
        else:
            w = np.array([1.0 if n == next_up else 0.0 for n in recipients])
    w = w / w.sum()
    for n, wi in zip(recipients, w):
        cur = by_name[n]
        by_name[n] = replace(cur, **{attr: float(min(1.0, getattr(cur, attr) + amount * wi))})
    return True


def redistribute(players: Iterable[NflPlayerInputs], teammates_out: Iterable[str]) -> list[NflPlayerInputs]:
    """Apply the teammate-out rule above. Returns new inputs in the original order."""
    players = list(players)
    order = [p.player for p in players]
    by_name = {p.player: p for p in players}
    out = sorted(set(teammates_out) & set(by_name))
    for name in out:
        o = by_name[name]
        vac_carry, vac_rz, vac_tgt, vac_route = o.carry_share, o.rz_share, o.target_share, o.route_participation
        by_name[name] = replace(o, p_active=0.0, carry_share=0.0, rz_share=0.0, target_share=0.0,
                                route_participation=0.0)
        mates = [p for p in by_name.values() if p.team == o.team and p.player not in out]
        nxt = _next_up(mates, o.position)

        rush_pool = [p.player for p in mates if p.position == o.position]
        if not rush_pool:
            rush_pool = [p.player for p in mates if p.carry_share > 0]
        _hand_out(by_name, rush_pool, "carry_share", vac_carry, nxt)
        _hand_out(by_name, rush_pool, "rz_share", vac_rz, nxt)

        catch_pool = [p.player for p in mates if p.position in PASS_CATCHERS]
        _hand_out(by_name, catch_pool, "target_share", vac_tgt, nxt if o.position in PASS_CATCHERS else None)

        if nxt is not None:
            cur = by_name[nxt]
            by_name[nxt] = replace(cur, route_participation=max(cur.route_participation, vac_route))
    return [by_name[n] for n in order]


# --------------------------------------------------------------------------- role changes
from dataclasses import dataclass as _dc  # noqa: E402


@_dc(frozen=True)
class RosterEvent:
    """A point-in-time roster fact about a teammate (activation, return designation, status)."""

    player: str
    position: str
    prior_depth_rank: int  # depth rank before the absence (1 = starter)
    missed_window_games: int  # games of the snap-share window he missed
    p_active: float  # current availability from the injury report


def detect_role_change(player: NflPlayerInputs, events: Iterable[RosterEvent], window: int = 3,
                       min_p_active: float = 0.5) -> tuple[bool, str]:
    """A same-position teammate who held a real role (starter or primary backup, depth <= 2) and missed games in the snap-share
    window is now likely active: the window's usage was earned without him, so it no longer
    describes the role. General rule, not tuned to any one case."""
    returning = [e for e in events
                 if e.position == player.position and e.player != player.player
                 and e.prior_depth_rank <= max(2, player.depth_rank) and e.missed_window_games > 0
                 and e.p_active >= min_p_active]
    if not returning:
        return False, ""
    names = ", ".join(f"{e.player} (P(active) {e.p_active:.2f}, missed {e.missed_window_games}/{window})"
                      for e in returning)
    return True, f"{player.position} returning: {names}"
