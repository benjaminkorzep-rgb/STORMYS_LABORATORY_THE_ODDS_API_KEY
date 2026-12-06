"""Two-stage NBA minutes model (spec §4).

Stage 1  PlaysClassifier: L2-regularised logistic regression for P(plays).
         Train it on `add_dnp_rows(box_scores)`: box scores only list players who
         played, so without synthetic zero-minute DNP rows the classifier is
         survivor-biased and learns that everyone always plays.
Stage 2  MinutesRegressor: ridge regression for minutes GIVEN the player plays.
         It refuses zero-minute rows: DNPs belong to stage 1, not stage 2.

Then a team's expected minutes are adjusted for blowouts, blended with the
market-implied minutes and rescaled to 240 with a per-player cap.
"""
from __future__ import annotations

from typing import Callable, Iterable, Mapping, Sequence

import numpy as np
from scipy.optimize import minimize

TEAM_MINUTES = 240.0
MINUTES_CAP = 40.0
MINUTES_CAP_OT = 42.0  # overtime-risk spots (close spread, high total, etc.)
BLOWOUT_SPREAD = 15  # |spread| at or above this triggers the blowout adjustment
BLOWOUT_STARTER_CUT = 0.08  # starters lose 8% of their minutes; bench absorbs it
DEFAULT_MARKET_WEIGHT = 0.3  # weight on market-implied minutes; the backtest tunes it

PLAYS_FEATURES = ("p_active_prior", "recent_minutes", "rest_days", "b2b", "games_missed")
MINUTES_FEATURES = ("recent_minutes", "starter")


def feature_matrix(rows: Iterable[Mapping], names: Sequence[str]) -> np.ndarray:
    return np.array([[float(r.get(n, 0.0) or 0.0) for n in names] for r in rows], dtype=float)


def add_dnp_rows(rows: Iterable[Mapping], team_games: Mapping[str, Sequence[str]] | None = None,
                 dnp_features: Mapping[tuple[str, str], Mapping] | None = None) -> list[dict]:
    """Insert synthetic zero-minute rows for games a rostered player did not play.

    rows: box-score rows (dicts) with at least player, team, game, minutes.
    team_games: team -> ordered schedule; default is the order games first appear in rows.
    A player is assumed rostered from his first appearance to the end of the schedule
    (traded players: pass a trimmed schedule). Synthetic rows copy the player's features
    from his nearest earlier real row (later row if none) unless `dnp_features[(player, game)]`
    supplies the injury-report features known for that game.
    """
    rows = [dict(r) for r in rows]
    sched: dict[str, list[str]] = {t: list(g) for t, g in (team_games or {}).items()}
    if team_games is None:
        for r in rows:
            s = sched.setdefault(r["team"], [])
            if r["game"] not in s:
                s.append(r["game"])
    have: dict[tuple[str, str], dict[str, dict]] = {}
    for r in rows:
        r["played"] = bool(r["minutes"] > 0)
        r.setdefault("synthetic_dnp", False)
        have.setdefault((r["team"], r["player"]), {})[r["game"]] = r
    out = list(rows)
    for (team, player), games in have.items():
        order = sched.get(team, [])
        idx = [order.index(g) for g in games if g in order]
        if not idx:
            continue
        for gi in range(min(idx), len(order)):
            g = order[gi]
            if g in games:
                continue
            prior = [i for i in idx if i < gi]
            src = games[order[max(prior)]] if prior else games[order[min(i for i in idx if i > gi)]]
            new = dict(src)
            new.update(game=g, minutes=0.0, played=False, synthetic_dnp=True)
            if dnp_features and (player, g) in dnp_features:
                new.update(dnp_features[(player, g)])
            out.append(new)
    order_key = {t: {g: i for i, g in enumerate(s)} for t, s in sched.items()}
    out.sort(key=lambda r: (r["team"], order_key.get(r["team"], {}).get(r["game"], 0), r["player"]))
    return out


class _Standardiser:
    def fit(self, X: np.ndarray) -> "_Standardiser":
        self.mu = X.mean(axis=0)
        sd = X.std(axis=0)
        self.sd = np.where(sd > 1e-12, sd, 1.0)
        return self

    def __call__(self, X: np.ndarray) -> np.ndarray:
        return (X - self.mu) / self.sd


class PlaysClassifier:
    """P(plays) by L2 logistic regression (numpy + scipy.optimize). Intercept is not penalised."""

    def __init__(self, l2: float = 1.0, features: Sequence[str] = PLAYS_FEATURES):
        self.l2 = float(l2)
        self.features = tuple(features)

    def fit(self, X, y) -> "PlaysClassifier":
        X = np.asarray(X, float)
        y = np.asarray(y, float).ravel()
        self._std = _Standardiser().fit(X)
        Z = np.column_stack([np.ones(len(X)), self._std(X)])
        lam = self.l2

        def f(w):
            s = Z @ w
            nll = np.sum(np.logaddexp(0.0, s) - y * s)
            g = Z.T @ (1 / (1 + np.exp(-s)) - y)
            g[1:] += lam * w[1:]
            return nll + 0.5 * lam * np.sum(w[1:] ** 2), g

        res = minimize(f, np.zeros(Z.shape[1]), jac=True, method="L-BFGS-B")
        self.intercept_ = float(res.x[0])
        self.coef_ = res.x[1:]
        return self

    def predict_proba(self, X) -> np.ndarray:
        s = self.intercept_ + self._std(np.asarray(X, float)) @ self.coef_
        return 1 / (1 + np.exp(-s))

    def fit_rows(self, rows: Iterable[Mapping]) -> "PlaysClassifier":
        rows = list(rows)
        return self.fit(feature_matrix(rows, self.features), [r["minutes"] > 0 for r in rows])

    def predict_rows(self, rows: Iterable[Mapping]) -> np.ndarray:
        return self.predict_proba(feature_matrix(list(rows), self.features))


class MinutesRegressor:
    """Ridge regression for minutes given the player plays. Trained on minutes > 0 only."""

    def __init__(self, alpha: float = 1.0, features: Sequence[str] = MINUTES_FEATURES):
        self.alpha = float(alpha)
        self.features = tuple(features)

    def fit(self, X, y) -> "MinutesRegressor":
        X = np.asarray(X, float)
        y = np.asarray(y, float).ravel()
        if np.any(y <= 0):
            raise ValueError("MinutesRegressor trains on games with minutes > 0 only; "
                             "DNPs belong to the plays classifier")
        self._std = _Standardiser().fit(X)
        Z = self._std(X)
        self.intercept_ = float(y.mean())
        A = Z.T @ Z + self.alpha * np.eye(Z.shape[1])
        self.coef_ = np.linalg.solve(A, Z.T @ (y - self.intercept_))
        return self

    def predict(self, X) -> np.ndarray:
        return self.intercept_ + self._std(np.asarray(X, float)) @ self.coef_

    def fit_rows(self, rows: Iterable[Mapping]) -> "MinutesRegressor":
        rows = list(rows)
        return self.fit(feature_matrix(rows, self.features), [r["minutes"] for r in rows])


def water_fill(m: np.ndarray, cap: float, total: float = TEAM_MINUTES) -> np.ndarray:
    """Row-wise: scale positive entries so each row sums to `total`, no entry above `cap`,
    overflow redistributed proportionally to uncapped entries. Zeros stay zero.
    If a row cannot reach `total` (too few players) it ends with every player at cap."""
    m = np.atleast_2d(np.asarray(m, float)).clip(min=0)
    s = m.sum(axis=1, keepdims=True)
    out = np.where(s > 0, m * total / np.where(s > 0, s, 1.0), 0.0)
    for _ in range(m.shape[1] + 1):
        capped = out >= cap - 1e-9
        free = (out > 0) & ~capped
        fixed = np.where(capped, cap, 0.0).sum(axis=1)
        free_sum = np.where(free, out, 0.0).sum(axis=1)
        scale = np.where(free_sum > 0, (total - fixed) / np.where(free_sum > 0, free_sum, 1.0), 1.0)
        new = np.minimum(np.where(free, out * scale[:, None], np.where(capped, cap, out)), cap)
        if np.allclose(new, out, atol=1e-12, rtol=0):
            break
        out = new
    return out


def rescale_rotation(team_minutes: Mapping[str, float], overtime_risk: bool = False,
                     total: float = TEAM_MINUTES) -> dict[str, float]:
    """Scale a team's expected minutes to sum to 240 with a per-player cap of 40
    (42 in overtime-risk spots), redistributing overflow to uncapped players."""
    cap = MINUTES_CAP_OT if overtime_risk else MINUTES_CAP
    names = list(team_minutes)
    m = np.array([max(float(team_minutes[n]), 0.0) for n in names])
    if (m > 0).sum() * cap < total - 1e-9:
        raise ValueError(f"{(m > 0).sum()} players x {cap:g} min cannot fill {total:g} minutes")
    out = water_fill(m[None, :], cap, total)[0]
    return {n: float(v) for n, v in zip(names, out)}


def blowout_adjust(minutes: Mapping[str, float], starters: Iterable[str], spread: float,
                   threshold: float = BLOWOUT_SPREAD, starter_cut: float = BLOWOUT_STARTER_CUT) -> dict[str, float]:
    """When |spread| >= 15, starters lose 8% of their minutes; the bench (players with
    minutes > 0) gets them in proportion to its minutes. Team total is preserved."""
    out = {k: float(v) for k, v in minutes.items()}
    if abs(spread) < threshold:
        return dict(minutes)
    starters = set(starters)
    bench = {k: v for k, v in out.items() if k not in starters and v > 0}
    if not bench:
        return out
    freed = 0.0
    for s in starters & out.keys():
        cut = out[s] * starter_cut
        out[s] -= cut
        freed += cut
    btot = sum(bench.values())
    for b, v in bench.items():
        out[b] = v + freed * v / btot
    return out


def market_implied_minutes(points_line: float, usage_rate: float,
                           pts_per_min_at_usage: float | Callable[[float], float]) -> float:
    """Minutes the points line implies.

    `pts_per_min_at_usage` is either a callable usage -> points per minute, or a float
    meaning points per minute per unit of usage rate (so ppm = usage_rate * value).
    The line is treated as the expected points (median ~ mean is an approximation)."""
    ppm = pts_per_min_at_usage(usage_rate) if callable(pts_per_min_at_usage) \
        else usage_rate * float(pts_per_min_at_usage)
    if ppm <= 0:
        raise ValueError("points per minute must be positive")
    return float(points_line) / ppm


def blend_minutes(model: float, market: float | None, w: float = DEFAULT_MARKET_WEIGHT) -> float:
    """(1 - w) * model + w * market. w defaults to 0.3 and is set by the backtest."""
    if not 0.0 <= w <= 1.0:
        raise ValueError("w must be in [0, 1]")
    if market is None:
        return float(model)
    return (1.0 - w) * float(model) + w * float(market)
