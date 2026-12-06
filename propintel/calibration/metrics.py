"""Scoring metrics for graded predictions (spec §2.4, §7).

All functions take plain arrays. `metrics_by` groups rows (objects or dicts) and refuses to
pool NFL with NBA: if rows span leagues, "league" must be one of the group keys.
"""
from __future__ import annotations

import math
from collections import defaultdict
from dataclasses import dataclass
from typing import Any, Iterable, Sequence

import numpy as np

from propintel.calibration.registry import BucketStat
from propintel.core.types import LeagueMixError
from propintel.market.devig import american_to_decimal

EPS = 1e-12


def _py(p, y) -> tuple[np.ndarray, np.ndarray]:
    p = np.asarray(p, dtype=float).ravel()
    y = np.asarray(y, dtype=float).ravel()
    if p.shape != y.shape:
        raise ValueError(f"p has {p.size} values but y has {y.size}")
    if np.any(~np.isfinite(p)) or np.any((p < 0) | (p > 1)):
        raise ValueError("probabilities must lie in [0, 1]")
    if np.any((y != 0) & (y != 1)):
        raise ValueError("outcomes must be 0 or 1")
    return p, y


def log_loss(p, y, eps: float = EPS) -> float:
    p, y = _py(p, y)
    if p.size == 0:
        return float("nan")
    q = np.clip(p, eps, 1 - eps)
    return float(-np.mean(y * np.log(q) + (1 - y) * np.log(1 - q)))


def brier(p, y) -> float:
    p, y = _py(p, y)
    return float(np.mean((p - y) ** 2)) if p.size else float("nan")


def hit_rate(y) -> float:
    y = np.asarray(y, dtype=float).ravel()
    return float(y.mean()) if y.size else float("nan")


def _edges(edges) -> np.ndarray:
    if isinstance(edges, int):
        if edges < 1:
            raise ValueError("need at least one bucket")
        e = np.linspace(0.0, 1.0, edges + 1)
    else:
        e = np.asarray(edges, dtype=float)
    if e.size < 2 or np.any(np.diff(e) <= 0):
        raise ValueError("bucket edges must be strictly increasing")
    return e


def reliability_buckets(p, y, edges: int | Sequence[float] = 10) -> list[BucketStat]:
    """Bucketed (mean prediction, hit rate). Empty buckets are omitted, never invented.
    Buckets are [lo, hi); a prediction equal to the top edge goes in the last bucket."""
    p, y = _py(p, y)
    e = _edges(edges)
    idx = np.searchsorted(e, p, side="right") - 1
    idx[p >= e[-1]] = e.size - 2
    out: list[BucketStat] = []
    for i in range(e.size - 1):
        m = idx == i
        n = int(m.sum())
        if n:
            out.append(BucketStat(lo=float(round(e[i], 12)), hi=float(round(e[i + 1], 12)), n=n,
                                  mean_pred=float(p[m].mean()), hit_rate=float(y[m].mean())))
    return out


def ece_from_buckets(buckets: Iterable[BucketStat]) -> float:
    bs = list(buckets)
    n = sum(b.n for b in bs)
    return sum(b.n * b.error for b in bs) / n if n else float("nan")


def expected_calibration_error(p, y, edges: int | Sequence[float] = 10) -> float:
    return ece_from_buckets(reliability_buckets(p, y, edges))


def max_calibration_error(p, y, edges: int | Sequence[float] = 10) -> float:
    bs = reliability_buckets(p, y, edges)
    return max((b.error for b in bs), default=float("nan"))


# ---------- money ----------
def _dec(prices) -> np.ndarray:
    return np.array([american_to_decimal(int(a)) for a in np.asarray(prices).ravel()], dtype=float)


def profit(y, prices, stake: float = 1.0) -> float:
    """Total profit of flat `stake` bets at the offered American prices."""
    y = np.asarray(y, dtype=float).ravel()
    d = _dec(prices)
    if y.shape != d.shape:
        raise ValueError("outcomes and prices must be the same length")
    return float(np.sum(np.where(y == 1, stake * (d - 1), -stake)))


def roi(y, prices) -> float:
    """Profit per unit staked at the offered price."""
    n = np.asarray(y).size
    return profit(y, prices) / n if n else float("nan")


def _implied(prices) -> np.ndarray:
    return 1.0 / _dec(prices)


def clv(bet_price, closing_fair_prob):
    """Closing-line value in probability: closing no-vig prob minus the bet price's implied prob."""
    scalar = np.ndim(bet_price) == 0
    v = np.asarray(closing_fair_prob, dtype=float).ravel() - _implied(bet_price)
    return float(v[0]) if scalar else v


def clv_price(bet_price, closing_price):
    """Price CLV: decimal(bet) / decimal(close) - 1 (positive means we beat the close)."""
    scalar = np.ndim(bet_price) == 0
    v = _dec(bet_price) / _dec(closing_price) - 1
    return float(v[0]) if scalar else v


def clv_ev(bet_price, closing_fair_prob):
    """Expected profit per unit at our price if the closing no-vig probability is the truth."""
    scalar = np.ndim(bet_price) == 0
    v = np.asarray(closing_fair_prob, dtype=float).ravel() * _dec(bet_price) - 1
    return float(v[0]) if scalar else v


# ---------- grouped tables ----------
@dataclass(frozen=True)
class MetricSummary:
    n: int
    mean_pred: float
    hit_rate: float
    log_loss: float
    brier: float
    ece: float
    roi: float | None  # None when no prices
    clv: float | None  # mean probability CLV; None when no closing data


def summarize(p, y, prices=None, closing_fair_prob=None, edges: int | Sequence[float] = 10) -> MetricSummary:
    p, y = _py(p, y)
    r = c = None
    if prices is not None and len(prices):
        r = roi(y, prices)
        if closing_fair_prob is not None and len(closing_fair_prob):
            c = float(np.mean(clv(np.asarray(prices), np.asarray(closing_fair_prob, dtype=float))))
    return MetricSummary(n=int(p.size), mean_pred=float(p.mean()) if p.size else float("nan"),
                         hit_rate=hit_rate(y), log_loss=log_loss(p, y), brier=brier(p, y),
                         ece=expected_calibration_error(p, y, edges) if p.size else float("nan"),
                         roi=r, clv=c)


def _get(row: Any, name: str, default=None):
    if isinstance(row, dict):
        return row.get(name, default)
    return getattr(row, name, default)


def _label(v: Any) -> Any:
    return getattr(v, "value", v)  # League enum -> "NFL"


def _bucket_label(p: float, e: np.ndarray) -> str:
    i = int(np.searchsorted(e, p, side="right") - 1)
    i = min(max(i, 0), e.size - 2)
    return f"{e[i]:.1f}-{e[i + 1]:.1f}"


def metrics_by(rows: Iterable[Any], *group_keys: str, prob: str = "p", outcome: str = "outcome",
               price: str = "price", closing: str = "closing_fair_prob",
               edges: int | Sequence[float] = 10) -> dict[tuple, MetricSummary]:
    """Per-group metric table. Keys are attribute names; "p_bucket" groups by probability bucket.
    Rows spanning NFL and NBA must be grouped by "league" (LeagueMixError otherwise)."""
    rows = list(rows)
    leagues = {_label(_get(r, "league")) for r in rows} - {None}
    if len(leagues) > 1 and "league" not in group_keys:
        raise LeagueMixError(f"rows span {sorted(leagues)}: group by 'league', never pool")
    e = _edges(edges)
    groups: dict[tuple, list] = defaultdict(list)
    for r in rows:
        key = tuple(_bucket_label(float(_get(r, prob)), e) if k == "p_bucket" else _label(_get(r, k))
                    for k in group_keys)
        groups[key].append(r)
    out: dict[tuple, MetricSummary] = {}
    for key, rs in groups.items():
        ps = [_get(r, prob) for r in rs]
        ys = [_get(r, outcome) for r in rs]
        pr = [_get(r, price) for r in rs]
        cl = [_get(r, closing) for r in rs]
        has_pr = all(v is not None for v in pr)
        has_cl = has_pr and all(v is not None for v in cl)
        out[key] = summarize(ps, ys, pr if has_pr else None, cl if has_cl else None, edges)
    return out
