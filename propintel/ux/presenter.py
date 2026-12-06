"""Presenter: turns an Evaluation into copy that carries the 10 bias countermeasures (spec §8).

Section order is part of the countermeasure: a failed gate is always shown
first, narrative is always last and labelled "context only". A REJECTED row
can never be presented as a pick.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from statistics import mean
from typing import Iterable, Sequence

from propintel.core.types import Evaluation, GateResult, LeagueMixError, Status
from propintel.gates.config import GateConfig
from propintel.market.devig import implied_prob, kelly_fraction, parlay_decimal, parlay_ev, parlay_markup
from propintel.ux.base_rates import BaseRateTable, TrackRecordBook, describe_base_rate, describe_track, stat_label
from propintel.ux.copy import lint_copy

# Map of bias -> section key(s) that counter it. Rendering tests walk this.
COUNTERMEASURES: dict[int, tuple[str, str]] = {
    1: ("overconfidence", "probability"),
    2: ("base-rate neglect", "base_rate"),
    3: ("recency / hot hand", "hot_streak"),
    4: ("narrative fallacy", "context"),
    5: ("confirmation bias", "case_against"),
    6: ("anchoring", "anchor"),
    7: ("automation bias / algorithm aversion", "why_in"),
    8: ("loss aversion / chasing", "stake_message"),
    9: ("parlay / gambler's fallacy", "parlay_card"),
    10: ("choice architecture / responsible gambling", "kelly"),
}

DEFAULT_SORT_KEY = "calibrated_edge"
SORT_NOTE = "Sorted by calibrated edge (model vs no-vig fair), not by payout."
THIN_CALIBRATION_N = 300
AVAILABILITY_RISK = 0.97
LONGSHOT_FAIR = 0.40
HOT_RATIO = 0.30  # recent form this far above the shrunk rate is flagged
PRIOR_GAMES = 8  # pseudo-games of prior weight when the model's shrunk value is not supplied
WITHHELD_NOTE = "[note withheld: it failed the copy check]"


class NotAPickError(ValueError):
    """A REJECTED row (or one without probabilities) was asked to be shown as a pick."""


@dataclass(frozen=True)
class PickContext:
    """Optional inputs the Evaluation does not carry."""

    role: str | None = None  # e.g. "RB2", "starter-guard"
    recent_values: tuple[float, ...] = ()  # last-N game values of the stat
    prior_mean: float | None = None  # season/career prior for the stat
    shrunk_mean: float | None = None  # the model's shrunk estimate, if known
    matchup_note: str | None = None  # narrative; context only


@dataclass(frozen=True)
class Section:
    key: str
    title: str
    lines: tuple[str, ...]


@dataclass(frozen=True)
class Presentation:
    row: Evaluation
    headline: str
    flag: str | None
    sections: tuple[Section, ...]
    data_terms: tuple[str, ...] = field(default=())  # names/teams: data, exempt from copy lint

    def section(self, key: str) -> Section | None:
        return next((s for s in self.sections if s.key == key), None)

    def text(self) -> str:
        out = [self.headline] + ([self.flag] if self.flag else [])
        for s in self.sections:
            out.append(f"{s.title}:")
            out.extend(f"  {line}" for line in s.lines)
        return "\n".join(out)


# ---------------------------------------------------------------- hot hand (§8.3)
@dataclass(frozen=True)
class HotStreak:
    flagged: bool
    n: int
    recent_mean: float
    prior_mean: float
    shrunk: float
    shrink_amount: float
    message: str


def hot_streak(recent: Sequence[float], prior_mean: float, shrunk_mean: float | None = None,
               prior_games: float = PRIOR_GAMES, ratio: float = HOT_RATIO) -> HotStreak:
    vals = [float(v) for v in recent]
    if not vals:
        raise ValueError("need at least one recent value")
    n, rm = len(vals), mean(vals)
    shrunk = shrunk_mean if shrunk_mean is not None else (n * rm + prior_games * prior_mean) / (n + prior_games)
    amount = rm - shrunk
    flagged = shrunk > 0 and rm >= shrunk * (1 + ratio)
    detail = f"last {n} avg {rm:.1f} vs prior {prior_mean:.1f}; model uses {shrunk:.1f}"
    if flagged:
        msg = f"hot streak — shrunk toward prior, review: {detail} (shrunk {amount:.1f} toward prior)"
    else:
        msg = f"recent form within normal range: {detail}"
    return HotStreak(flagged, n, rm, prior_mean, shrunk, amount, msg)


# ---------------------------------------------------------------- gate headroom (§8.5)
_OPP_METRICS = (  # metric key, config attr, label, fmt
    ("projected_carries", "min_carries", "projected carries", "{:.1f}"),
    ("p_at_least_one_carry", "min_p_one_carry", "P(>=1 carry)", "{:.3f}"),
    ("snap_share_l3", "min_snap_share_l3", "snap share L3", "{:.0%}"),
    ("projected_routes", "min_routes", "projected routes", "{:.1f}"),
    ("target_share", "min_target_share", "target share", "{:.0%}"),
    ("projected_minutes", "min_minutes", "projected minutes", "{:.1f}"),
    ("p_plays", "min_p_plays", "P(plays)", "{:.2f}"),
)


def _headrooms(g: GateResult, cfg: GateConfig) -> list[tuple[float, str]]:
    """(relative headroom over the threshold, description) for each metric of a passed gate."""
    m, out = g.metrics, []

    def add(v, thr, label, fmt, lower_is_better=False):
        if v is None or thr is None or isinstance(v, bool) or thr == 0:
            return
        h = (thr - v) / thr if lower_is_better else (v - thr) / thr
        word = "maximum" if lower_is_better else "minimum"
        out.append((h, f"{label} {fmt.format(v)} vs {word} {fmt.format(thr)} ({h:.0%} headroom)"))

    if g.gate == "freshness":
        if "age_s" in m:
            add(m["age_s"], cfg.live_max_age_s, "quote age (s)", "{:.0f}", lower_is_better=True)
        if "gap_s" in m:
            add(m["gap_s"], cfg.snapshot_confirm_window_s, "seconds before lock", "{:.0f}", lower_is_better=True)
    elif g.gate == "availability":
        add(m.get("p_active"), m.get("threshold", cfg.p_active_min), "P(active)", "{:.2f}")
    elif g.gate == "opportunity":
        for key, attr, label, fmt in _OPP_METRICS:
            if key == "snap_share_l3" and m.get("role_change_confirmed"):
                continue
            add(m.get(key), getattr(cfg, attr), label, fmt)
        out = [x for x in out if x[0] >= 0]  # rush+rec passes on either route
    elif g.gate == "calibration":
        add(m.get("reliability_error"), cfg.max_reliability_error, "calibration error", "{:.3f}",
            lower_is_better=True)
        add(m.get("bucket_n"), cfg.min_calibration_n, "calibration bucket n", "{:.0f}")
    elif g.gate == "edge":
        add(m.get("edge"), cfg.min_edge, "edge", "{:.3f}")
        add(m.get("ev"), cfg.min_ev, "EV", "{:.3f}")
    return out


def _gate(row: Evaluation, name: str) -> GateResult | None:
    return next((g for g in row.gates if g.gate == name), None)


def case_against(row: Evaluation, cfg: GateConfig | None = None) -> list[str]:
    """The strongest data-based reasons not to take this pick (§8.5)."""
    cfg = cfg or GateConfig.default(row.league)
    items: list[str] = []
    closest: tuple[float, str, str] | None = None
    for g in row.gates:
        if not g.passed:
            continue
        for h, desc in _headrooms(g, cfg):
            if closest is None or h < closest[0]:
                closest = (h, g.gate, desc)
    if closest is not None:
        items.append(f"Closest call: {closest[1]} gate — {closest[2]}")

    s = row.projection_summary
    pz = s.get("p_zero")
    if pz is not None:
        if row.quote.side == "over":
            items.append(f"P(0) {pz:.1%}: a zero (inactive or no usage) loses the over outright")
        else:
            items.append(f"P(0) {pz:.1%}: part of this under rests on a zero; check how your book settles "
                         "a player who does not play")
    pa = s.get("p_active")
    if pa is not None and pa < AVAILABILITY_RISK:
        items.append(f"Availability risk: P(active) {pa:.2f}, a {1 - pa:.0%} chance he does not play")

    eg = _gate(row, "edge")
    if eg is not None and eg.metrics.get("disagreement_flag"):
        gap = eg.metrics.get("sharp_soft_gap")
        gap_s = f" by {abs(gap) * 100:.1f} pp" if gap is not None else ""
        items.append(f"Sharp and soft books disagree{gap_s} on this line: check news before trusting the edge")
    if row.fair_prob is not None and row.quote.side == "over" and row.fair_prob < LONGSHOT_FAIR:
        items.append(f"Longshot: no-vig fair {row.fair_prob:.1%}. Models and bettors both over-rate longshots "
                     "(favourite-longshot bias)")

    cg = _gate(row, "calibration")
    n = cg.metrics.get("bucket_n") if cg is not None else None
    if n is not None and n < THIN_CALIBRATION_N:
        items.append(f"Thin calibration history: bucket n={n}")
    if row.prob_low is not None and row.fair_prob is not None and row.prob_low < row.fair_prob:
        items.append(f"Low end of the range {row.prob_low:.1%} is below the no-vig fair {row.fair_prob:.1%}: "
                     "the true edge may be zero or negative")
    if not items:
        items.append("No data-based case against was found; that is unusual, so review the inputs")
    return items


# ---------------------------------------------------------------- present
def _require_pick(row: Evaluation) -> None:
    if row.status is Status.REJECTED:
        fg = row.failed_gate
        where = f"failed the {fg.gate} gate: {fg.reason}" if fg else "rejected"
        raise NotAPickError(f"REJECTED row cannot be shown as a pick ({row.quote.player} {where})")
    if row.model_prob is None or row.prob_low is None or row.prob_high is None:
        raise NotAPickError("row has no calibrated probability range")


def headline(row: Evaluation) -> str:
    q = row.quote
    return (f"{q.player} {q.side} {q.line:g} {stat_label(q.stat)} — {q.book} {q.price:+d} "
            f"({q.away_team} at {q.home_team}, {q.league.value})")


def present(row: Evaluation, ctx: PickContext | None = None, base_rates: BaseRateTable | None = None,
            track: TrackRecordBook | None = None, cfg: GateConfig | None = None) -> Presentation:
    _require_pick(row)
    ctx = ctx or PickContext()
    q = row.quote
    secs: list[Section] = []
    fg = row.failed_gate
    flag = None

    # 4. Narrative fallacy: a failed gate is the first thing shown.
    if fg is not None:
        flag = "UNPROVEN — calibration not yet proven; never eligible for a Top 50"
        secs.append(Section("gate_failure", "Failed gate (shown first)", (
            f"Failed the {fg.gate} gate — {fg.reason}",
            "Shown flagged for review only.",
        )))

    # 1. Overconfidence: a range and a calibration grade, never a lone point.
    lo, hi = round(row.prob_low * 100), round(row.prob_high * 100)
    secs.append(Section("probability", "Probability (a range, not a promise)", (
        f"Model probability {lo}–{hi}% (centre {row.model_prob:.0%})",
        f"Calibration grade: {row.calibration_grade or 'unproven'}",
    )))

    # 6. Anchoring: compare to the no-vig sharp fair price, never to the posted price alone.
    eg = _gate(row, "edge")
    anchor = (eg.metrics.get("anchor") if eg is not None else None) or "unknown"
    posted = implied_prob(q.price)
    if row.fair_prob is not None and row.edge is not None:
        anchor_lines = (
            f"Model {row.model_prob * 100:.1f}% vs no-vig fair {row.fair_prob * 100:.1f}% "
            f"(anchor book: {anchor}); edge {row.edge * 100:+.1f} pp",
            f"Posted {q.price:+d} implies {posted * 100:.1f}% with vig — not the comparison",
        )
    else:
        anchor_lines = ("No two-sided market: no no-vig fair price, so no edge can be shown",
                        f"Posted {q.price:+d} implies {posted * 100:.1f}% with vig — not the comparison")
    secs.append(Section("anchor", "Compared with the no-vig sharp price", anchor_lines))

    # 2. Base rate for the role.
    role = ctx.role or row.projection_summary.get("role")
    secs.append(Section("base_rate", "Base rate for this role",
                        (describe_base_rate(base_rates, q.league, role, q.stat, q.side),)))

    # 3. Recency / hot hand.
    if ctx.recent_values and ctx.prior_mean is not None:
        h = hot_streak(ctx.recent_values, ctx.prior_mean, ctx.shrunk_mean)
        secs.append(Section("hot_streak", "Recent form", (h.message,)))

    # 7. Why it's in: each passed gate with its metric, then the track record.
    why = tuple(f"✓ {g.gate} — {g.reason}" for g in row.gates if g.passed)
    secs.append(Section("why_in", "Why it's in", why))
    secs.append(Section("track_record", "Track record (this league and prop type)",
                        (describe_track(track, q.league, q.stat),)))

    # 5. Confirmation bias: the strongest case against.
    secs.append(Section("case_against", "Case against", tuple(case_against(row, cfg))))

    # 10. Quarter-Kelly at most, as an evaluation lens.
    f = kelly_fraction(row.model_prob, q.price, 0.25)
    secs.append(Section("kelly", "Stake lens", (
        f"quarter-Kelly evaluation lens: {f:.1%} of bankroll at {q.price:+d}; an upper bound for "
        "evaluation, not a recommendation",
    )))

    # 4. Narrative last, labelled; it can never override a gate.
    if ctx.matchup_note:
        label = (f"context only — cannot override the failed {fg.gate} gate" if fg is not None
                 else "context only — not part of the model and cannot override any gate")
        note = ctx.matchup_note if not lint_copy(ctx.matchup_note) else WITHHELD_NOTE
        secs.append(Section("context", "Context only", (label, note)))

    terms = tuple(t for t in (q.player, q.home_team, q.away_team, q.book) if t)
    return Presentation(row, headline(row), flag, tuple(secs), terms)


# ---------------------------------------------------------------- choice architecture (§8.10)
_STATUS_RANK = {Status.QUALIFIED: 0, Status.UNPROVEN: 1, Status.REJECTED: 2}


def calibrated_edge(row: Evaluation) -> float:
    return row.edge if row.edge is not None else -math.inf


def default_sort(rows: Iterable[Evaluation]) -> list[Evaluation]:
    """Default order: qualified before unproven, then calibrated edge descending. Never payout."""
    rows = list(rows)
    if len({r.league for r in rows}) > 1:
        raise LeagueMixError("one ranking per league")
    return sorted(rows, key=lambda r: (_STATUS_RANK[r.status], -calibrated_edge(r)))


# ---------------------------------------------------------------- loss aversion (§8.8)
@dataclass(frozen=True)
class StakeAdvice:
    allowed_units: float
    refused: bool
    message: str


def stake_message(after_loss: bool, requested_units: float, previous_units: float, *,
                  bankroll: float | None = None, p: float | None = None, price: int | None = None) -> StakeAdvice:
    cap = bankroll * kelly_fraction(p, price, 0.25) if None not in (bankroll, p, price) else None
    if after_loss and requested_units > previous_units:
        allowed = previous_units if cap is None else min(previous_units, cap)
        return StakeAdvice(allowed, True, (
            f"Stake held at {allowed:g} units. A larger stake right after a loss is not offered: the last "
            "result does not change the odds on the next bet. Consider a pause; your limits still apply."))
    allowed = requested_units
    if cap is not None and allowed > cap:
        return StakeAdvice(cap, False, (
            f"Capped at {cap:.2f} units: quarter-Kelly is the most this tool shows, and only as an "
            "evaluation lens."))
    return StakeAdvice(allowed, False, f"Stake {allowed:g} units, within your limits.")


# ---------------------------------------------------------------- parlays (§8.9)
@dataclass(frozen=True)
class ParlayCard:
    legs: int
    true_joint: float
    offered_implied: float
    ev: float
    markup: float | None
    warning: str | None
    lines: tuple[str, ...]


def parlay_card(legs: Sequence[Evaluation], joint_prob: float | None = None) -> ParlayCard:
    legs = list(legs)
    if not legs:
        raise ValueError("a parlay needs legs")
    for leg in legs:
        _require_pick(leg)
    if len({leg.league for leg in legs}) > 1:
        raise LeagueMixError("parlay legs from two leagues share no joint model")
    prices = [leg.quote.price for leg in legs]
    independent = joint_prob is None
    tj = math.prod(leg.model_prob for leg in legs) if independent else joint_prob
    oi = 1 / parlay_decimal(prices)
    ev = parlay_ev(tj, prices)
    fairs = [leg.fair_prob for leg in legs]
    mk = parlay_markup(fairs, prices) if all(f is not None for f in fairs) else None
    n = len(legs)
    warning = None
    if ev < 0:
        warning = (f"Negative EV at {n} legs: true joint {tj:.2%} vs offered implied {oi:.2%}. "
                   "Each added leg multiplies the book's margin.")
    lines = [
        f"{n} legs ({legs[0].league.value})",
        f"true joint probability {tj:.2%}" + (" (legs treated as independent)" if independent else " (correlated model)"),
        f"offered implied probability {oi:.2%} (from the parlay price)",
        f"EV per unit {ev * 100:+.1f}%",
    ]
    if mk is not None:
        lines.append(f"book markup over fair legs {mk:.1%}")
    lines.append("Each leg is its own event: earlier results do not make a later leg more likely.")
    if warning:
        lines.append(warning)
    return ParlayCard(n, tj, oi, ev, mk, warning, tuple(lines))
