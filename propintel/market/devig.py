"""Market layer: prices, vig removal (power and Shin), sharp anchoring,
favourite-longshot shrinkage, EV and parlay pricing.

Proportional de-vig is kept only as a comparison baseline; the edge gate
never uses it (spec §5).
"""
from __future__ import annotations

import math
from dataclasses import dataclass
from statistics import median
from typing import Iterable, Sequence

SHARP_BOOKS = ("pinnacle", "circasports", "lowvig", "betonlineag")
SOFT_SHARP_DISAGREE = 0.03  # 3 pp no-vig gap flags the prop


# ---------- prices ----------
def american_to_decimal(a: int) -> float:
    if a == 0 or -100 < a < 100:
        raise ValueError(f"invalid American price {a}")
    return 1 + (a / 100 if a > 0 else 100 / -a)


def decimal_to_american(d: float) -> int:
    if d <= 1:
        raise ValueError("decimal odds must exceed 1")
    return round((d - 1) * 100) if d >= 2 else round(-100 / (d - 1))


def implied_prob(a: int) -> float:
    return 1 / american_to_decimal(a)


def ev_per_unit(p: float, american: int) -> float:
    """Expected profit per 1 unit staked."""
    d = american_to_decimal(american)
    return p * (d - 1) - (1 - p)


# ---------- de-vig ----------
def devig_proportional(implied: Sequence[float]) -> list[float]:
    s = sum(implied)
    return [q / s for q in implied]


def devig_power(implied: Sequence[float], tol: float = 1e-12) -> list[float]:
    """Find k with sum(q_i^k) = 1. Shades longshots more than favourites."""
    if any(not 0 < q < 1 for q in implied):
        raise ValueError("implied probabilities must be in (0,1)")
    s = sum(implied)
    if abs(s - 1) < 1e-12:
        return list(implied)
    lo, hi = (1.0, 50.0) if s > 1 else (0.01, 1.0)
    for _ in range(200):
        k = (lo + hi) / 2
        t = sum(q**k for q in implied)
        if t > 1:
            lo = k
        else:
            hi = k
        if hi - lo < tol:
            break
    k = (lo + hi) / 2
    return [q**k for q in implied]


def devig_shin(implied: Sequence[float], tol: float = 1e-12) -> list[float]:
    """Shin (1993) insider-trading model; solve for z so fair probs sum to 1."""
    if any(not 0 < q < 1 for q in implied):
        raise ValueError("implied probabilities must be in (0,1)")
    s = sum(implied)
    if s <= 1:
        return devig_proportional(implied)

    def probs(z: float) -> list[float]:
        return [(math.sqrt(z * z + 4 * (1 - z) * q * q / s) - z) / (2 * (1 - z)) for q in implied]

    lo, hi = 0.0, 0.999999
    for _ in range(200):
        z = (lo + hi) / 2
        if sum(probs(z)) > 1:
            lo = z
        else:
            hi = z
        if hi - lo < tol:
            break
    return probs((lo + hi) / 2)


def fair_two_way(price_side: int, price_other: int, method: str = "power") -> float:
    """No-vig probability of `price_side` given both sides of a two-way market."""
    q = [implied_prob(price_side), implied_prob(price_other)]
    if method == "power":
        return devig_power(q)[0]
    if method == "shin":
        return devig_shin(q)[0]
    if method == "proportional":
        return devig_proportional(q)[0]
    raise ValueError(f"unknown method {method}")


@dataclass(frozen=True)
class BookPair:
    book: str
    price_side: int
    price_other: int


@dataclass(frozen=True)
class FairLine:
    fair_prob: float
    anchor: str  # book name, or "consensus"
    method: str
    sharp_soft_gap: float | None
    disagreement_flag: bool


def anchor_fair(pairs: Iterable[BookPair], method: str = "power") -> FairLine | None:
    """Prefer a sharp book (Pinnacle first); else median no-vig across books.

    Returns None when no book shows both sides: a one-sided price has no
    trustworthy fair value and the edge gate must fail.
    """
    pairs = list(pairs)
    if not pairs:
        return None
    by_book = {p.book.lower(): fair_two_way(p.price_side, p.price_other, method) for p in pairs}
    sharp = next((b for b in SHARP_BOOKS if b in by_book), None)
    soft = [v for b, v in by_book.items() if b not in SHARP_BOOKS]
    if sharp is not None:
        fair = by_book[sharp]
        gap = (median(soft) - fair) if soft else None
        return FairLine(fair, sharp, method, gap, gap is not None and abs(gap) > SOFT_SHARP_DISAGREE)
    return FairLine(median(by_book.values()), "consensus", method, None, False)


# ---------- favourite-longshot bias ----------
def longshot_shrink(model_p: float, fair_p: float, side: str) -> float:
    """Pull the model toward the market, harder for longshot overs.

    Longshots are over-bet and models over-rate them too (favourite-longshot
    bias), so an over priced as a longshot gets extra shrinkage.
    """
    base = 0.15  # every prop: 15% toward market
    extra = 0.0
    if side == "over" and fair_p < 0.40:
        extra = min(0.45, (0.40 - fair_p) * 1.5)  # up to +45% at very long prices
    w = min(0.85, base + extra)
    return fair_p + (model_p - fair_p) * (1 - w)


# ---------- parlays ----------
def parlay_decimal(prices: Sequence[int]) -> float:
    d = 1.0
    for a in prices:
        d *= american_to_decimal(a)
    return d


def parlay_ev(true_joint_p: float, prices: Sequence[int]) -> float:
    d = parlay_decimal(prices)
    return true_joint_p * (d - 1) - (1 - true_joint_p)


def parlay_markup(fair_leg_probs: Sequence[float], prices: Sequence[int]) -> float:
    """Book's hold on the parlay relative to independent fair legs (grows with legs)."""
    fair_joint = math.prod(fair_leg_probs)
    implied_joint = 1 / parlay_decimal(prices)
    return implied_joint / fair_joint - 1


def kelly_fraction(p: float, american: int, fraction: float = 0.25) -> float:
    """Fractional Kelly, evaluation lens only; never above quarter Kelly."""
    if not (isinstance(p, (int, float)) and math.isfinite(p) and 0.0 <= p <= 1.0):
        return 0.0
    if not math.isfinite(fraction):
        return 0.0
    fraction = min(max(fraction, 0.0), 0.25)
    b = american_to_decimal(american) - 1
    f = (b * p - (1 - p)) / b
    return max(0.0, f * fraction)
