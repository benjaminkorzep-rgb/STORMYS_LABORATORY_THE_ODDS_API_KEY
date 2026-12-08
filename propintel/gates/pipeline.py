"""The gate pipeline (spec §2). Order is fixed; the first hard failure stops it.

freshness -> availability -> opportunity -> calibration -> edge

A calibration failure does not remove the prop: it is marked UNPROVEN (shown
flagged, never in a Top 50) and still has its edge computed for display.
Any other failure marks it REJECTED with the reason logged.
"""
from __future__ import annotations

import logging
import math
from datetime import datetime
from enum import Enum
from typing import Iterable

from propintel.calibration.registry import CalibrationRegistry
from propintel.core.types import (
    NBA_STATS,
    NFL_RECEIVING_STATS,
    NFL_RUSH_STATS,
    Evaluation,
    GateResult,
    League,
    LeagueMixError,
    Projection,
    PropQuote,
    Status,
    normalize_name,
)
from propintel.gates.config import GateConfig
from propintel.market.devig import BookPair, FairLine, anchor_fair, ev_per_unit, longshot_shrink

log = logging.getLogger("propintel.gates")

GATE_ORDER = ("freshness", "availability", "opportunity", "calibration", "edge")


class Mode(str, Enum):
    LIVE = "live"
    SNAPSHOT = "snapshot"


def _freshness(q: PropQuote, cfg: GateConfig, mode: Mode, now: datetime, lock_time: datetime | None) -> GateResult:
    if mode is Mode.LIVE:
        age = (now - q.stamp.fetched_at).total_seconds()
        if now >= q.commence_time:
            return GateResult("freshness", False, "game already started: line purged", {"age_s": age})
        if age < 0:
            return GateResult("freshness", False, "quote timestamp is in the future", {"age_s": age})
        if age > cfg.live_max_age_s:
            return GateResult("freshness", False, f"quote {age:.0f}s old > {cfg.live_max_age_s / 60:.0f} min TTL",
                              {"age_s": age})
        return GateResult("freshness", True, f"quote {age:.0f}s old", {"age_s": age})
    if lock_time is None:
        raise ValueError("snapshot mode needs lock_time")
    if q.commence_time <= lock_time:
        return GateResult("freshness", False, "game starts before lock: not eligible", {})
    if q.stamp.fetched_at > lock_time:
        return GateResult("freshness", False, "quote fetched after lock time", {})
    gap = (lock_time - q.stamp.fetched_at).total_seconds()
    if gap > cfg.snapshot_confirm_window_s:
        return GateResult("freshness", False, f"not confirmed at lock: last seen {gap:.0f}s before lock",
                          {"gap_s": gap})
    return GateResult("freshness", True, f"confirmed {gap:.0f}s before lock", {"gap_s": gap})


def _bad(v, lo: float = 0.0, hi: float = math.inf) -> bool:
    """Missing, NaN/inf or out-of-range inputs fail closed (NaN < x is False)."""
    return v is None or not isinstance(v, (int, float)) or not math.isfinite(v) or not lo <= v <= hi


def _corrupt_opportunity(o) -> str | None:
    for name in ("p_at_least_one_carry", "snap_share_l3", "target_share", "p_plays"):
        v = getattr(o, name)
        if v is not None and _bad(v, 0.0, 1.0):
            return f"{name}={v!r} is not a probability in [0, 1] (fail closed)"
    for name in ("projected_carries", "projected_routes", "projected_minutes"):
        v = getattr(o, name)
        if v is not None and _bad(v, 0.0):
            return f"{name}={v!r} is not a finite non-negative number (fail closed)"
    return None


def _availability(q: PropQuote, p: Projection, cfg: GateConfig) -> GateResult:
    pa = p.p_active
    m = {"p_active": pa, "threshold": cfg.p_active_min}
    if _bad(pa, 0.0, 1.0):
        return GateResult("availability", False, f"P(active)={pa!r} missing or not a probability (fail closed)", m)
    if pa < cfg.p_active_min:
        tail = " until confirmed active" if q.league is League.NBA else ""
        return GateResult("availability", False, f"P(active) {pa:.2f} < {cfg.p_active_min:.2f}: out of lists{tail}", m)
    return GateResult("availability", True, f"P(active) {pa:.2f}", m)


def _pending(o) -> str | None:
    if o.role_change_pending and not o.role_change_confirmed:
        return f"role change pending, not confirmed ({o.role_note or 'depth chart moved'}): usage history is stale"
    return None


def _rushing(o, cfg: GateConfig) -> tuple[bool, str, dict]:
    m = {"projected_carries": o.projected_carries, "p_at_least_one_carry": o.p_at_least_one_carry,
         "snap_share_l3": o.snap_share_l3, "role_change_confirmed": o.role_change_confirmed}
    if o.projected_carries is None or o.p_at_least_one_carry is None:
        return False, "no carries projection (fail closed)", m
    if _pending(o):
        return False, _pending(o), m
    if o.projected_carries < cfg.min_carries:
        return False, f"projected carries {o.projected_carries:.1f} < {cfg.min_carries:g}", m
    if o.p_at_least_one_carry < cfg.min_p_one_carry:
        return False, f"P(>=1 carry) {o.p_at_least_one_carry:.3f} < {cfg.min_p_one_carry}", m
    if not o.role_change_confirmed:
        if o.snap_share_l3 is None:
            return False, "no snap-share history and no confirmed role change", m
        if o.snap_share_l3 < cfg.min_snap_share_l3:
            return False, f"snap share L3 {o.snap_share_l3:.0%} < {cfg.min_snap_share_l3:.0%}", m
    return True, f"{o.projected_carries:.1f} carries, P(>=1)={o.p_at_least_one_carry:.3f}", m


def _receiving(o, cfg: GateConfig) -> tuple[bool, str, dict]:
    m = {"projected_routes": o.projected_routes, "target_share": o.target_share}
    if o.projected_routes is None or o.target_share is None:
        return False, "no routes/target-share projection (fail closed)", m
    if _pending(o):
        return False, _pending(o), m
    if o.projected_routes < cfg.min_routes:
        return False, f"projected routes {o.projected_routes:.1f} < {cfg.min_routes:g}", m
    if o.target_share < cfg.min_target_share:
        return False, f"target share {o.target_share:.0%} < {cfg.min_target_share:.0%}", m
    return True, f"{o.projected_routes:.0f} routes, {o.target_share:.0%} targets", m


def _opportunity(q: PropQuote, p: Projection, cfg: GateConfig) -> GateResult:
    o = p.opportunity
    stat = q.stat
    bad = _corrupt_opportunity(o)
    if bad:
        return GateResult("opportunity", False, bad, {})
    if q.league is League.NBA:
        m = {"projected_minutes": o.projected_minutes, "p_plays": o.p_plays}
        if o.projected_minutes is None or o.p_plays is None:
            return GateResult("opportunity", False, "no minutes projection (fail closed)", m)
        if o.projected_minutes < cfg.min_minutes:
            return GateResult("opportunity", False, f"projected minutes {o.projected_minutes:.1f} < {cfg.min_minutes:g}", m)
        if o.p_plays < cfg.min_p_plays:
            return GateResult("opportunity", False, f"P(plays) {o.p_plays:.2f} < {cfg.min_p_plays:.2f}", m)
        return GateResult("opportunity", True, f"{o.projected_minutes:.1f} min, P(plays)={o.p_plays:.2f}", m)
    if stat in NFL_RUSH_STATS:
        ok, why, m = _rushing(o, cfg)
    elif stat in NFL_RECEIVING_STATS:
        ok, why, m = _receiving(o, cfg)
    elif stat == "rush_rec_yds":
        ok1, why1, m1 = _rushing(o, cfg)
        ok2, why2, m2 = _receiving(o, cfg)
        ok, why, m = (ok1 or ok2), (why1 if ok1 else why2 if ok2 else f"{why1}; {why2}"), {**m1, **m2}
    else:
        ok, why, m = False, f"no opportunity model for {stat} (fail closed)", {}
    return GateResult("opportunity", ok, why, m)


def evaluate(
    q: PropQuote,
    proj: Projection,
    cfg: GateConfig,
    registry: CalibrationRegistry,
    *,
    mode: Mode,
    now: datetime,
    lock_time: datetime | None = None,
    market_pairs: Iterable[BookPair] = (),
    devig_method: str = "shin",  # Shin reproduces Pinnacle no-vig within 0.3pp on 2,278 NBA props (power 0.46pp)
) -> Evaluation:
    if devig_method not in ("power", "shin"):
        raise ValueError(f"devig_method {devig_method!r} not allowed: the edge gate uses power or Shin only (spec §5)")
    if cfg.league is not q.league or proj.league is not q.league:
        raise LeagueMixError("quote, projection and gate config must share one league")
    if proj.player != q.player or proj.stat != q.stat:
        raise ValueError(f"projection {proj.player}/{proj.stat} does not match quote {q.player}/{q.stat}")

    stamps = (q.stamp, *proj.stamps, *proj.opportunity.stamps)
    summary = {"mean": round(proj.mean, 2), "p_zero": round(proj.p_zero, 4), "p_active": proj.p_active}
    for k in ("projected_carries", "p_at_least_one_carry", "snap_share_l3", "projected_routes",
              "target_share", "projected_minutes", "p_plays"):
        v = getattr(proj.opportunity, k)
        if v is not None:
            summary[k] = v
    if proj.opportunity.p_at_least_one_carry is not None and math.isfinite(proj.opportunity.p_at_least_one_carry):
        summary["p_zero_carries"] = round(1 - proj.opportunity.p_at_least_one_carry, 4)
    if proj.opportunity.role_change_pending:
        summary["role_change_pending"] = proj.opportunity.role_note or True
    gates: list[GateResult] = []

    def done(status: Status, **kw) -> Evaluation:
        ev = Evaluation(quote=q, status=status, gates=tuple(gates), model_version=proj.model_version,
                        projection_summary=summary, input_stamps=stamps, mode=mode.value,
                        lock_time=lock_time if mode is Mode.SNAPSHOT else None, **kw)
        if status is not Status.QUALIFIED:
            fg = ev.failed_gate
            log.info("prop %s %s %s %s: %s at %s gate: %s", q.player, q.stat, q.side, q.line, status.value,
                     fg.gate if fg else "-", fg.reason if fg else "")
        return ev

    decision_time = lock_time if mode is Mode.SNAPSHOT and lock_time is not None else now
    late = [s for s in stamps if s.fetched_at > decision_time]
    fresh = _freshness(q, cfg, mode, now, lock_time)
    if fresh.passed and late:
        fresh = GateResult("freshness", False, f"look-ahead: input from {late[0].source} fetched "
                           f"{late[0].fetched_at.isoformat()} after decision time {decision_time.isoformat()}",
                           {"late_sources": [s.source for s in late]})
    for g in (fresh, _availability(q, proj, cfg), _opportunity(q, proj, cfg)):
        gates.append(g)
        if not g.passed:
            return done(Status.REJECTED)

    # Market: two-sided no-vig fair probability, sharp anchor preferred.
    pairs = list(market_pairs)
    if q.opposite_price is not None:
        pairs.append(BookPair(q.book, q.price, q.opposite_price))
    fair: FairLine | None = anchor_fair(pairs, devig_method) if pairs else None

    raw = proj.p_side(q.side, q.line)
    pre = longshot_shrink(raw, fair.fair_prob, q.side) if fair else raw
    model_p = min(max(registry.calibrate(q.league, q.stat, pre), 1e-4), 1 - 1e-4)

    err, n, _ = registry.reliability(q.league, q.stat, model_p)
    grade = registry.grade(q.league, q.stat, model_p, cfg.min_calibration_n)
    half = 1.96 * math.sqrt(model_p * (1 - model_p) / max(n, 1)) + (err if err is not None else 0.1)
    lo, hi = max(0.0, model_p - half), min(1.0, model_p + half)
    cal_ok = err is not None and n >= cfg.min_calibration_n and err < cfg.max_reliability_error
    cal_m = {"reliability_error": err, "bucket_n": n, "raw_p": raw, "calibrated_p": model_p}
    if cal_ok:
        gates.append(GateResult("calibration", True, f"bucket error {err * 100:.1f} pp over n={n}", cal_m))
    else:
        why = "no out-of-sample history" if err is None else (
            f"bucket n={n} < {cfg.min_calibration_n}" if n < cfg.min_calibration_n
            else f"bucket error {err * 100:.1f} pp >= {cfg.max_reliability_error * 100:.0f} pp")
        gates.append(GateResult("calibration", False, f"unproven: {why}", cal_m))

    base = dict(model_prob=model_p, prob_low=lo, prob_high=hi, calibration_grade=grade)
    if fair is None:
        gates.append(GateResult("edge", False, "no two-sided market to remove vig from", {}))
        return done(Status.REJECTED, **base)
    edge = model_p - fair.fair_prob
    ev = ev_per_unit(model_p, q.price)
    em = {"edge": edge, "ev": ev, "fair_prob": fair.fair_prob, "anchor": fair.anchor,
          "sharp_soft_gap": fair.sharp_soft_gap, "disagreement_flag": fair.disagreement_flag}
    base.update(fair_prob=fair.fair_prob, edge=edge, ev=ev)
    if edge < cfg.min_edge or ev < cfg.min_ev:
        gates.append(GateResult("edge", False, f"edge {edge * 100:.1f} pp / EV {ev * 100:.1f}% below "
                                f"{cfg.min_edge * 100:.0f} pp / {cfg.min_ev * 100:.0f}%", em))
        return done(Status.REJECTED, **base)
    gates.append(GateResult("edge", True, f"edge {edge * 100:.1f} pp vs {fair.anchor} no-vig, EV {ev * 100:.1f}%", em))
    return done(Status.QUALIFIED if cal_ok else Status.UNPROVEN, **base)
