"""The Lab solver (spec §1, §5, §8.8-8.9, §10, §12.5).

`solve` always returns the closest valid combination. Hard constraints are
filters and compatibility rules the search can never cross; soft constraints
are costs, and every soft constraint that is not met appears in
`LabResult.bends` with its cost and reason. The only empty result is a pool
with zero valid legs, and then the message says exactly why.

Score = true parlay EV (from the true joint probability and the offered
price) minus the sum of bend costs. `guaranteed=True` switches the objective
to log(true joint probability): the most likely set, never "a lock".
The sum of single-leg edges is reported for reference and never scored:
correlated legs make it misleading.

Joint probability: legs in different games are independent. Legs in the same
game use `joint_fn(legs)` when the engine supplies one (simulation matrices);
otherwise a Gaussian copula with a one-factor-per-game and
one-factor-per-team structure (latent correlation 0.30 for same-team legs,
0.10 for same-game opposing-team legs; the sign flips when one leg is an over
and the other an under). Same-game legs are never treated as independent.
"""
from __future__ import annotations

import hashlib
import math
from collections import Counter
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Callable, Iterable, Sequence

import numpy as np
from scipy.stats import norm

from propintel.core.types import Evaluation, League, Status
from propintel.lab.request import LabRequest
from propintel.market.devig import american_to_decimal, decimal_to_american, parlay_markup

MAX_QUOTE_AGE_S = 300.0  # 5-minute TTL (spec §0.3)
LINE_CAP = 2  # max lines per player per prop type
RHO_GAME = 0.10
RHO_TEAM = 0.30
N_SIMS = 8192
BEAM_WIDTH = 24
MAX_CANDIDATES = 40
MAX_LEGS = 12

# Bend costs (in EV units; guaranteed mode uses log-probability units).
COST_LEG = 0.25
COST_LEG_GUARANTEED = 1.0
COST_SIDE = 0.08
COST_PROP = 0.08
COST_UNPROVEN = 0.15
COST_EVENT = 0.10
COST_SAME_GAME = 0.08
COST_INCLUDE = 0.20
COST_NOT_PLUS_EV = 0.05

JointFn = Callable[[Sequence[Evaluation]], float]


@dataclass(frozen=True)
class Bend:
    constraint: str
    requested: Any
    delivered: Any
    cost: float
    reason: str


@dataclass(frozen=True)
class LabResult:
    legs: tuple[Evaluation, ...]
    true_joint_prob: float | None
    offered_american: int | None
    offered_decimal: float | None
    offered_implied_prob: float | None
    ev: float | None
    parlay_markup: float | None
    sum_of_leg_edges: float  # shown, explicitly NOT the score
    bends: tuple[Bend, ...]
    is_plus_ev: bool
    warnings: tuple[str, ...]
    message: str
    quarter_kelly: float  # display only, <= 1/4 Kelly
    stake_units: float
    ev_by_leg_count: tuple[tuple[int, float], ...] = ()
    joint_method: str = ""
    score: float | None = None
    dropped: tuple[tuple[str, int], ...] = field(default_factory=tuple)  # pool rows not usable, by reason


# ------------------------------------------------------------------ joint probability
def _seed(*parts: Any) -> int:
    return int.from_bytes(hashlib.sha256(repr(parts).encode()).digest()[:8], "little")


def _team(e: Evaluation) -> str | None:
    return (e.projection_summary or {}).get("team")


class _Copula:
    """Deterministic Monte Carlo Gaussian copula with shared game/team factors."""

    def __init__(self, n: int = N_SIMS) -> None:
        self.n = n
        self._factors: dict[tuple, np.ndarray] = {}
        self._hits: dict[tuple, np.ndarray] = {}

    def _factor(self, *key: Any) -> np.ndarray:
        if key not in self._factors:
            self._factors[key] = np.random.default_rng(_seed("factor", *key)).standard_normal(self.n)
        return self._factors[key]

    def hits(self, e: Evaluation) -> np.ndarray:
        q = e.quote
        k = (q.line_key, q.book)
        if k not in self._hits:
            a, b, c = math.sqrt(RHO_GAME), math.sqrt(RHO_TEAM - RHO_GAME), math.sqrt(1 - RHO_TEAM)
            team = _team(e)
            t = self._factor(q.event_id, "team", team) if team else self._factor("leg-team", *k)
            sign = 1.0 if q.side == "over" else -1.0
            x = -sign * (a * self._factor(q.event_id, "game") + b * t) + c * self._factor("leg", *k)
            p = min(max(float(e.model_prob), 1e-6), 1 - 1e-6)
            self._hits[k] = x < norm.ppf(p)
        return self._hits[k]

    def joint(self, legs: Sequence[Evaluation]) -> float:
        if len(legs) == 1:
            return float(legs[0].model_prob)
        m = self.hits(legs[0]).copy()
        for e in legs[1:]:
            m &= self.hits(e)
        return float(m.mean())


def gaussian_copula_joint(legs: Sequence[Evaluation], n: int = N_SIMS) -> float:
    """True joint probability of `legs`: independent across games, copula within a game."""
    cop = _Copula(n)
    by_game: dict[str, list[Evaluation]] = {}
    for e in legs:
        by_game.setdefault(e.quote.event_id, []).append(e)
    return math.prod(cop.joint(g) for g in by_game.values())


# ------------------------------------------------------------------ helpers
def _key(e: Evaluation) -> tuple:
    q = e.quote
    return (q.league.value, q.event_id, q.player, q.stat, q.side, q.line, q.book, q.price)


def _team_excluded(e: Evaluation, teams: Iterable[str]) -> bool:
    teams = [t.lower() for t in teams]
    if not teams:
        return False
    team = _team(e)
    # Team known: exclude that team's players. Unknown: exclude the whole game (fail safe).
    names = [team] if team else [e.quote.home_team, e.quote.away_team]
    return any(t in n.lower() for t in teams for n in names if n)


def _drop_reason(e: Evaluation, req: LabRequest, now: datetime, pulled: set) -> str | None:
    q = e.quote
    if q.player.lower() in {p.lower() for p in req.exclude_players}:
        return "excluded by user (exclusions are hard)"
    if _team_excluded(e, req.exclude_teams):
        return "team excluded by user (exclusions are hard)"
    if req.league is not None and q.league is not req.league:
        return f"league separation: request is {req.league.value}-only"
    if e.status is Status.REJECTED:
        fg = e.failed_gate
        return f"rejected by gates ({fg.gate}: {fg.reason})" if fg else "rejected by gates"
    if q.commence_time <= now:
        return "game already started: line purged"
    if q.line_key in pulled:
        return "pulled line: no longer offered"
    age = (now - q.stamp.fetched_at).total_seconds()
    if age < 0:
        return "quote timestamp in the future"
    if age > MAX_QUOTE_AGE_S:
        return f"stale quote: last seen {age / 60:.0f} min ago (> 5 min TTL, treated as pulled)"
    if e.model_prob is None:
        return "no calibrated probability"
    return None


_DROP_LABEL = (("excluded", "excluded"), ("league", "other league"), ("rejected by gates", "rejected by gates"),
               ("started", "game already started"), ("pulled", "pulled"), ("stale", "stale (> 5 min)"),
               ("future", "bad timestamp"), ("probability", "no probability"))


def _label(reason: str) -> str:
    for k, lab in _DROP_LABEL:
        if k in reason:
            return lab
    return reason


def _conflict(a: Evaluation, chosen: Sequence[Evaluation]) -> str | None:
    qa = a.quote
    n_same = 0
    for b in chosen:
        qb = b.quote
        if qa.line_key == qb.line_key:
            return "duplicate of a chosen line"
        if (qa.league, qa.player, qa.stat) == (qb.league, qb.player, qb.stat):
            if qa.side != qb.side:
                return "contradicts another leg (over and under of the same player prop)"
            n_same += 1
    if n_same >= LINE_CAP:
        return f"2-line cap: at most {LINE_CAP} lines per player per prop"
    return None


# ------------------------------------------------------------------ search
class _Search:
    def __init__(self, req: LabRequest, cands: list[Evaluation], joint_fn: JointFn | None,
                 chase_odds: bool) -> None:
        self.req, self.c, self.joint_fn = req, cands, joint_fn
        self.cop = _Copula()
        self._jcache: dict[tuple, float] = {}
        self.target_dec = (american_to_decimal(req.min_american)
                           if (req.min_american is not None and chase_odds and not req.guaranteed) else None)
        self.dec = [american_to_decimal(e.quote.price) for e in cands]
        self.leg_cost = [self._leg_cost(e) for e in cands]

    def _leg_cost(self, e: Evaluation) -> float:
        r, q, c = self.req, e.quote, 0.0
        if r.sides != "any" and q.side != r.sides:
            c += COST_SIDE
        if r.prop_types and q.stat not in r.prop_types:
            c += COST_PROP
        if r.require_plus_ev_each and (e.ev or 0) <= 0:
            c += COST_NOT_PLUS_EV + abs(min(e.ev or 0, 0))
        if e.status is Status.UNPROVEN:
            c += COST_UNPROVEN
        if r.event_ids and q.event_id not in r.event_ids:
            c += COST_EVENT
        return c

    def joint(self, idx: Sequence[int]) -> float:
        by_game: dict[str, list[int]] = {}
        for i in idx:
            by_game.setdefault(self.c[i].quote.event_id, []).append(i)
        p = 1.0
        for g in by_game.values():
            if len(g) == 1:
                p *= float(self.c[g[0]].model_prob)
                continue
            k = tuple(g)
            if k not in self._jcache:
                legs = [self.c[i] for i in g]
                if self.joint_fn is not None:
                    v = float(self.joint_fn(legs))
                    v = min(max(v, 0.0), min(float(e.model_prob) for e in legs))
                else:
                    v = self.cop.joint(legs)
                self._jcache[k] = v
            p *= self._jcache[k]
        return p

    def cost(self, idx: Sequence[int]) -> float:
        r = self.req
        c = sum(self.leg_cost[i] for i in idx)
        c += (COST_LEG_GUARANTEED if r.guaranteed else COST_LEG) * abs(len(idx) - r.legs)
        if self.target_dec is not None:
            dec = math.prod(self.dec[i] for i in idx)
            if dec < self.target_dec - 1e-12:
                c += 0.05 + 0.2 * math.log(self.target_dec / dec)
        if r.max_same_game_legs is not None:
            cnt = Counter(self.c[i].quote.event_id for i in idx)
            c += COST_SAME_GAME * sum(max(0, n - r.max_same_game_legs) for n in cnt.values())
        players = {self.c[i].quote.player for i in idx}
        c += COST_INCLUDE * sum(1 for p in r.include_players if p not in players)
        keys = {self.c[i].quote.line_key for i in idx}
        c += COST_INCLUDE * sum(1 for k in r.include_legs if k not in keys)
        return c

    def score(self, idx: Sequence[int]) -> float:
        p = self.joint(idx)
        if self.req.guaranteed:
            obj = math.log(max(p, 1e-300))
        else:
            obj = p * math.prod(self.dec[i] for i in idx) - 1
        return obj - self.cost(idx)

    def run(self) -> tuple[tuple[int, ...], float] | None:
        n = len(self.c)
        if n == 0:
            return None
        kmax = min(self.req.legs + 2, MAX_LEGS, n)
        beam: list[tuple[int, ...]] = [()]
        best: tuple[float, tuple[int, ...]] | None = None
        for _ in range(kmax):
            seen: dict[tuple[int, ...], float] = {}
            for st in beam:
                chosen = [self.c[i] for i in st]
                for j in range(n):
                    if j in st:
                        continue
                    s = tuple(sorted(st + (j,)))
                    if s in seen or _conflict(self.c[j], chosen):
                        continue
                    seen[s] = self.score(s)
            if not seen:
                break
            ranked = sorted(seen.items(), key=lambda kv: (-kv[1], kv[0]))
            beam = [s for s, _ in ranked[:BEAM_WIDTH]]
            top_s, top_v = ranked[0]
            if best is None or top_v > best[0] + 1e-12:
                best = (top_v, top_s)
        return (best[1], best[0]) if best else None


# ------------------------------------------------------------------ public entry
def solve(request: LabRequest, pool: list[Evaluation], now: datetime, joint_fn: JointFn | None = None,
          *, pulled: Iterable[tuple] = ()) -> LabResult:
    """Closest valid parlay to `request` from `pool` at time `now`.

    `pulled` lists `PropQuote.line_key`s the feed reports as pulled; quotes
    older than the 5-minute TTL are treated as pulled even when not listed.
    `joint_fn(legs)` returns the joint hit probability of same-game legs.
    """
    req = request
    pulled = set(pulled)
    rows = sorted(pool, key=_key)
    reasons: dict[int, str] = {}
    valid: list[Evaluation] = []
    for i, e in enumerate(rows):
        why = _drop_reason(e, req, now, pulled)
        if why is None:
            valid.append(e)
        else:
            reasons[i] = why
    dropped = tuple(sorted(Counter(_label(r) for r in reasons.values()).items()))

    pre_bends: list[Bend] = []
    stake = req.stake_units
    chase_odds = True
    if req.after_loss:
        if req.previous_stake_units is not None and req.stake_units > req.previous_stake_units:
            stake = req.previous_stake_units
            pre_bends.append(Bend("stake_units", req.stake_units, stake, 0.0,
                                  "no chasing: stakes are never raised after a loss"))
        if req.min_american is not None and not req.guaranteed:
            chase_odds = False
            pre_bends.append(Bend("min_american", req.min_american, None, 0.0,
                                  "no make-it-back parlays after a loss: the odds target is not chased"))
    if req.ignore_correlation:
        pre_bends.append(Bend("ignore_correlation", True, False, 0.0,
                              "same-game legs are correlated; pricing them as independent would misstate the "
                              "true joint probability, so the correlation is always applied"))
    if req.guaranteed:
        pre_bends.append(Bend("guaranteed", True, False, 0.0,
                              "no guarantee exists in sports betting; showing the highest calibrated-probability "
                              "set instead"))

    if not valid:
        parts = ", ".join(f"{n} {lab}" for lab, n in dropped) or "the pool is empty"
        msg = f"No valid leg: every row failed a hard constraint ({parts}). Nothing can be built."
        return LabResult(legs=(), true_joint_prob=None, offered_american=None, offered_decimal=None,
                         offered_implied_prob=None, ev=None, parlay_markup=None, sum_of_leg_edges=0.0,
                         bends=tuple(pre_bends), is_plus_ev=False, warnings=(), message=msg, quarter_kelly=0.0,
                         stake_units=stake, dropped=dropped, joint_method="")

    # League separation: a single-league request is solved per league; best wins.
    if req.league is None and req.single_league:
        groups = [[e for e in valid if e.league is lg] for lg in (League.NBA, League.NFL)]
        groups = [g for g in groups if g]
    else:
        groups = [valid]

    best: tuple[float, _Search, tuple[int, ...]] | None = None
    for g in groups:
        cands = _prune(g, req, joint_fn, chase_odds)
        s = _Search(req, cands, joint_fn, chase_odds)
        out = s.run()
        if out and (best is None or out[1] > best[0] + 1e-12):
            best = (out[1], s, out[0])
    assert best is not None
    score, search, idx = best
    legs = tuple(search.c[i] for i in idx)
    return _result(req, legs, search, idx, score, rows, reasons, pre_bends, stake, dropped, joint_fn)


def _prune(g: list[Evaluation], req: LabRequest, joint_fn, chase_odds) -> list[Evaluation]:
    """Keep the best MAX_CANDIDATES legs by single-leg value, plus everything the user named."""
    s = _Search(req, g, joint_fn, chase_odds)
    def val(i: int) -> float:
        e = g[i]
        base = math.log(float(e.model_prob)) if req.guaranteed else (e.ev or 0.0)
        return base - s.leg_cost[i]
    order = sorted(range(len(g)), key=lambda i: (-val(i), _key(g[i])))
    keep = set(order[:MAX_CANDIDATES])
    for i, e in enumerate(g):
        if e.quote.player in req.include_players or e.quote.line_key in req.include_legs \
                or e.quote.event_id in req.event_ids:
            keep.add(i)
    return [g[i] for i in sorted(keep)]


def _result(req, legs, search: _Search, idx, score, rows, reasons, pre_bends, stake, dropped, joint_fn) -> LabResult:
    p = search.joint(idx)
    dec = math.prod(search.dec[i] for i in idx)
    ev = p * dec - 1
    american = decimal_to_american(dec)
    fairs = [e.fair_prob for e in legs]
    markup = parlay_markup(fairs, [e.quote.price for e in legs]) if all(f is not None for f in fairs) else None
    b = dec - 1
    qk = max(0.0, (b * p - (1 - p)) / b) * 0.25

    bends = list(pre_bends) + _soft_bends(req, legs, search, idx, dec, rows, reasons)

    # EV by leg count, legs ordered by single-leg EV.
    order = sorted(idx, key=lambda i: (-(search.c[i].ev or -9), _key(search.c[i])))
    by_k = []
    for k in range(1, len(order) + 1):
        sub = tuple(sorted(order[:k]))
        by_k.append((k, search.joint(sub) * math.prod(search.dec[i] for i in sub) - 1))
    warnings = ["Sum of single-leg edges is shown for reference only; the score uses the true joint EV."]
    best_k, best_ev = max(by_k, key=lambda kv: (kv[1], -kv[0]))
    if ev < 0 < best_ev:
        warnings.append(f"Leg count makes EV negative: {best_ev:+.3f} at {best_k} leg(s) vs {ev:+.3f} at "
                        f"{len(legs)}; every extra leg adds the book's markup.")
    if any(e.status is Status.UNPROVEN for e in legs):
        warnings.append("Contains unproven legs (calibration not yet established).")
    if req.after_loss:
        warnings.append("After a loss: same or smaller stake only; chasing losses is how bankrolls disappear.")

    msgs = []
    if req.guaranteed:
        msgs.append(f"There is no guarantee. This is the highest calibrated-probability set: "
                    f"{p:.1%} to hit, so it loses {1 - p:.1%} of the time.")
    if ev <= 0:
        msgs.append(f"No combination is +EV. Closest valid combination shown with its true EV of {ev:+.3f} "
                    f"per unit.")
    else:
        msgs.append(f"True EV {ev:+.3f} per unit at {american:+d} (true hit probability {p:.1%}).")
    msgs.append(f"{len(bends)} bend(s) from the request, each listed with its cost." if bends
                else "Every constraint met.")
    method = ("independent across games; same-game legs: " +
              ("joint_fn (engine simulation)" if joint_fn is not None
               else f"Gaussian copula (rho same team {RHO_TEAM}, same game {RHO_GAME})"))
    return LabResult(
        legs=legs, true_joint_prob=p, offered_american=american, offered_decimal=dec,
        offered_implied_prob=1 / dec, ev=ev, parlay_markup=markup,
        sum_of_leg_edges=sum((e.edge or 0.0) for e in legs), bends=tuple(bends), is_plus_ev=ev > 0,
        warnings=tuple(warnings), message=" ".join(msgs), quarter_kelly=qk, stake_units=stake,
        ev_by_leg_count=tuple(by_k), joint_method=method, score=score, dropped=dropped)


def _missing_reason(e_rows: list[tuple[int, Evaluation]], legs, reasons, req, include_rows) -> str:
    if not e_rows:
        return "not in the pool"
    whys = []
    for i, e in e_rows:
        if i in reasons:
            whys.append(reasons[i])
            continue
        if legs and e.league is not legs[0].league and (req.single_league or req.league is not None):
            whys.append(f"league separation: single-league request, {e.quote.player} is {e.league.value}")
            continue
        # Conflicts inside the request itself, then with the chosen legs.
        others = [x for _, x in include_rows if x is not e and x.quote.line_key != e.quote.line_key]
        c = _conflict(e, legs) or (_conflict(e, others) if others else None)
        whys.append(c or "dropped: lowered the score (true EV minus bend costs)")
    return "; ".join(dict.fromkeys(whys))


def _soft_bends(req, legs, search: _Search, idx, dec, rows, reasons) -> list[Bend]:
    out: list[Bend] = []
    leg_costs = [search.leg_cost[i] for i in idx]
    if len(legs) != req.legs:
        out.append(Bend("legs", req.legs, len(legs), (COST_LEG_GUARANTEED if req.guaranteed else COST_LEG)
                        * abs(len(legs) - req.legs),
                        "not enough valid, non-conflicting legs" if len(legs) < req.legs
                        else "fewer legs scored worse"))
    if search.target_dec is not None and dec < search.target_dec - 1e-12:
        out.append(Bend("min_american", req.min_american, decimal_to_american(dec),
                        0.05 + 0.2 * math.log(search.target_dec / dec),
                        "no valid combination reaches the odds target without breaking a harder constraint "
                        "or giving up more EV"))
    if req.sides != "any":
        bad = [e for e in legs if e.quote.side != req.sides]
        if bad:
            out.append(Bend("sides", req.sides, [f"{e.quote.player} {e.quote.side}" for e in bad],
                            COST_SIDE * len(bad), f"not enough valid {req.sides}s"))
    if req.prop_types:
        bad = [e for e in legs if e.quote.stat not in req.prop_types]
        if bad:
            out.append(Bend("prop_types", req.prop_types, [e.quote.stat for e in bad], COST_PROP * len(bad),
                            "not enough valid legs of the requested prop types"))
    if req.require_plus_ev_each:
        bad = [e for e in legs if (e.ev or 0) <= 0]
        if bad:
            out.append(Bend("require_plus_ev_each", True, [f"{e.quote.player} ev {e.ev:+.3f}" for e in bad],
                            sum(COST_NOT_PLUS_EV + abs(min(e.ev or 0, 0)) for e in bad),
                            "not enough +EV legs to fill the request together with its other constraints"))
    if req.max_same_game_legs is not None:
        cnt = Counter(e.quote.event_id for e in legs)
        over = sum(max(0, n - req.max_same_game_legs) for n in cnt.values())
        if over:
            out.append(Bend("max_same_game_legs", req.max_same_game_legs, max(cnt.values()),
                            COST_SAME_GAME * over, "same-game limit exceeded to reach the leg count"))
    unp = [e for e in legs if e.status is Status.UNPROVEN]
    if unp:
        out.append(Bend("status", "qualified", [f"{e.quote.player} unproven" for e in unp],
                        COST_UNPROVEN * len(unp), "not enough qualified legs; unproven legs used as a bend"))
    if req.event_ids:
        bad = [e for e in legs if e.quote.event_id not in req.event_ids]
        if bad:
            out.append(Bend("event_ids", req.event_ids, sorted({e.quote.event_id for e in bad}),
                            COST_EVENT * len(bad), "the requested game(s) cannot supply enough valid, "
                                                   "non-contradictory legs"))
    indexed = list(enumerate(rows))
    if req.include_players:
        got = {e.quote.player for e in legs}
        miss = [p for p in req.include_players if p not in got]
        if miss:
            inc_rows = [(i, e) for i, e in indexed if e.quote.player in req.include_players]
            why = [f"{p}: " + _missing_reason([(i, e) for i, e in indexed if e.quote.player == p], legs, reasons,
                                               req, inc_rows) for p in miss]
            out.append(Bend("include_players", req.include_players, sorted(got & set(req.include_players)),
                            COST_INCLUDE * len(miss), " | ".join(why)))
    if req.include_legs:
        got = {e.quote.line_key for e in legs}
        miss = [k for k in req.include_legs if k not in got]
        if miss:
            inc_rows = [(i, e) for i, e in indexed if e.quote.line_key in req.include_legs]
            why = [f"{k[2]} {k[3]} {k[4]} {k[5]}: " +
                   _missing_reason([(i, e) for i, e in indexed if e.quote.line_key == k], legs, reasons, req,
                                   inc_rows) for k in miss]
            out.append(Bend("include_legs", len(req.include_legs), len(req.include_legs) - len(miss),
                            COST_INCLUDE * len(miss), " | ".join(why)))
    _ = leg_costs
    return out
