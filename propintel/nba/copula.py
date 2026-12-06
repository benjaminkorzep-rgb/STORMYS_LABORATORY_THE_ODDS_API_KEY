"""Gaussian copula for joint stats (PRA, PR, PA, RA) and same-game legs (spec §4)."""
from __future__ import annotations

from typing import Callable, Sequence

import numpy as np
from scipy.special import ndtr, ndtri
from scipy.stats import rankdata

_EPS = 1e-12


def normal_scores(x: np.ndarray) -> np.ndarray:
    """Column-wise rank -> uniform (rank / (n + 1)) -> Phi^-1."""
    x = np.asarray(x, float)
    r = rankdata(x, axis=0, method="average")
    return ndtri(r / (x.shape[0] + 1))


def nearest_correlation(c: np.ndarray, floor: float = 1e-8) -> np.ndarray:
    c = (np.asarray(c, float) + np.asarray(c, float).T) / 2
    vals, vecs = np.linalg.eigh(c)
    c = vecs @ np.diag(np.clip(vals, floor, None)) @ vecs.T
    d = np.sqrt(np.diag(c))
    c = c / np.outer(d, d)
    np.fill_diagonal(c, 1.0)
    return c


def fit_correlation(residuals: np.ndarray) -> np.ndarray:
    """(n, k) residuals -> (k, k) normal-scores correlation (valid, unit diagonal)."""
    z = normal_scores(residuals)
    return nearest_correlation(np.atleast_2d(np.corrcoef(z, rowvar=False)))


def _factor(corr: np.ndarray) -> np.ndarray:
    c = nearest_correlation(corr)
    try:
        return np.linalg.cholesky(c)
    except np.linalg.LinAlgError:
        vals, vecs = np.linalg.eigh(c)
        return vecs @ np.diag(np.sqrt(np.clip(vals, 0, None)))


def sample_uniforms(corr: np.ndarray, n: int, rng: np.random.Generator) -> np.ndarray:
    """(n, k) uniforms with Gaussian-copula dependence."""
    L = _factor(np.asarray(corr, float))
    z = rng.standard_normal((n, L.shape[0])) @ L.T
    return np.clip(ndtr(z), _EPS, 1 - _EPS)


def sample(corr: np.ndarray, marginals_ppf: Sequence[Callable[[np.ndarray], np.ndarray]], n: int,
           rng: np.random.Generator) -> np.ndarray:
    u = sample_uniforms(corr, n, rng)
    if u.shape[1] != len(marginals_ppf):
        raise ValueError("one marginal per correlation dimension")
    return np.column_stack([np.asarray(f(u[:, j]), float) for j, f in enumerate(marginals_ppf)])


def nb_ppf(u: np.ndarray, mu: np.ndarray, r: float) -> np.ndarray:
    """Negative-binomial inverse CDF (mean mu, size r; Poisson as r -> inf), vectorised.
    Exact (matches scipy.stats.nbinom.ppf) and far faster for per-draw means."""
    u = np.asarray(u, float)
    mu = np.broadcast_to(np.asarray(mu, float), u.shape).clip(min=0)
    if np.isinf(r):
        pmf = np.exp(-mu)
        ratio = lambda j, idx: mu[idx] / (j + 1)  # noqa: E731
    else:
        p = r / (r + mu)
        q = 1 - p
        pmf = p ** r
        ratio = lambda j, idx: (j + r) / (j + 1) * q[idx]  # noqa: E731
    pmf = np.array(pmf, float)
    cdf = pmf.copy()
    k = np.zeros(u.shape)
    active = cdf < u
    j = 0
    while active.any() and j < 100000:
        idx = np.nonzero(active)
        pmf[idx] = pmf[idx] * ratio(j, idx)
        cdf[idx] += pmf[idx]
        k[idx] += 1
        active[idx] = (cdf[idx] < u[idx]) & (pmf[idx] > 0)
        j += 1
    return k
