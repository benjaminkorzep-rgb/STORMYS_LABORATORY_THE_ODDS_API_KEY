"""Glue: odds quotes + engine projections -> gate evaluations, one league at a time.

The two engines stay separate; this module only routes each quote to the
projection of its own league and refuses anything that would mix them.
"""
from __future__ import annotations

from datetime import datetime
from typing import Iterable, Mapping

from propintel.calibration.registry import CalibrationRegistry
from propintel.core.types import Evaluation, GateResult, League, LeagueMixError, Projection, PropQuote, Status, normalize_name
from propintel.gates.config import GateConfig
from propintel.gates.pipeline import Mode, evaluate
from propintel.market.devig import BookPair

ProjectionMap = Mapping[tuple[str, str], Projection]


def index_projections(projections: Mapping[tuple[str, str], Projection]) -> dict[tuple[str, str], Projection]:
    return {(normalize_name(p), s): proj for (p, s), proj in projections.items()}


def market_pairs(quotes: Iterable[PropQuote]) -> dict[tuple, list[BookPair]]:
    """Every book's two-sided price for each line, so the edge gate can anchor on the sharp book."""
    out: dict[tuple, list[BookPair]] = {}
    for q in quotes:
        if q.opposite_price is not None:
            out.setdefault(q.line_key, []).append(BookPair(q.book, q.price, q.opposite_price))
    return out


def evaluate_slate(league: League, quotes: Iterable[PropQuote], projections: ProjectionMap,
                   registry: CalibrationRegistry, *, mode: Mode, now: datetime,
                   lock_time: datetime | None = None, cfg: GateConfig | None = None) -> list[Evaluation]:
    quotes = list(quotes)
    cfg = cfg or GateConfig.default(league)
    idx = index_projections(projections)
    pairs = market_pairs(quotes)
    out: list[Evaluation] = []
    for q in quotes:
        if q.league is not league:
            raise LeagueMixError(f"{q.league.value} quote in a {league.value} slate")
        proj = idx.get((normalize_name(q.player), q.stat))
        if proj is None:
            out.append(Evaluation(quote=q, status=Status.REJECTED, model_version="none",
                                  gates=(GateResult("availability", False, "no projection for player (fail closed)"),),
                                  input_stamps=(q.stamp,), mode=mode.value,
                                  lock_time=lock_time if mode is Mode.SNAPSHOT else None))
            continue
        if proj.player != q.player:  # same person, book spells the name differently
            from dataclasses import replace
            proj = replace(proj, player=q.player)
        others = [p for p in pairs.get(q.line_key, []) if p.book != q.book]
        out.append(evaluate(q, proj, cfg, registry, mode=mode, now=now, lock_time=lock_time,
                            market_pairs=others))
    return out
