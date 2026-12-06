"""Red team: market maths (spec §5, §7 ¼-Kelly)."""
from __future__ import annotations

import itertools

import pytest

from propintel.market.devig import (
    american_to_decimal, devig_power, devig_shin, implied_prob, kelly_fraction, longshot_shrink, parlay_markup,
)

PRICES = [-10000, -1000, -400, -250, -110, -100, 100, 110, 250, 400, 1000, 5000]


@pytest.mark.parametrize("bad", [0, 1, 50, 99, -1, -50, -99])
def test_prices_between_minus100_and_100_refused(bad):
    with pytest.raises(ValueError):
        american_to_decimal(bad)


@pytest.mark.parametrize("fn", [devig_power, devig_shin])
@pytest.mark.parametrize("a,b", [(-10000, 5000), (5000, -10000), (110, 110), (150, 150), (-110, -110),
                                 (-250, 200), (-150, -150), (-300, -300)])
def test_fair_probs_sum_to_one(fn, a, b):
    p = fn([implied_prob(a), implied_prob(b)])
    assert abs(sum(p) - 1) < 1e-9 and all(0 < x < 1 for x in p)


def test_BUG_shin_does_not_normalise_heavy_overround():
    """Fair probs must sum to 1. BUG: devig_shin brackets z in [0, 0.5], so at ~60%+ overround
    (-400/-400) it silently returns probs summing to ~1.05. Low severity (unrealistic market)."""
    p = devig_shin([implied_prob(-400), implied_prob(-400)])
    assert abs(sum(p) - 1) < 1e-9


@pytest.mark.parametrize("fn", [devig_power, devig_shin])
def test_symmetric_and_monotone(fn):
    for a, b in itertools.product(PRICES, repeat=2):
        q = [implied_prob(a), implied_prob(b)]
        if sum(q) > 1.5:
            continue
        p, r = fn(q), fn(q[::-1])
        assert p[0] == pytest.approx(r[1], abs=1e-9)
        if implied_prob(a) > implied_prob(b):
            assert p[0] > p[1]


def test_longshot_shrink_never_moves_away_from_market():
    grid = [i / 20 for i in range(1, 20)]
    for m, f, side in itertools.product(grid, grid, ("over", "under")):
        s = longshot_shrink(m, f, side)
        assert min(m, f) - 1e-12 <= s <= max(m, f) + 1e-12
        assert abs(s - f) <= abs(m - f) + 1e-12


@pytest.mark.parametrize("frac", [0.25, 0.5, 1.0, 10.0])
def test_kelly_capped_at_quarter(frac):
    for p in [i / 100 for i in range(1, 100)]:
        for a in (-500, -110, 100, 300, 2000):
            assert 0 <= kelly_fraction(p, a, frac) <= 0.25 * max(0.0, 1.0) + 1e-12


def test_BUG_negative_fraction_bets_negative_ev_above_cap():
    """§7: ¼ Kelly max, never stake a -EV bet. BUG: fraction=-1 flips the sign: p=0.3 at -110
    returns 0.47 of bankroll."""
    assert kelly_fraction(0.3, -110, fraction=-1.0) == 0.0


@pytest.mark.parametrize("p", [1.5, 2.0, -0.2, float("nan")])
def test_BUG_kelly_accepts_impossible_probability(p):
    """p outside [0,1] must be refused or stake nothing. BUG: p=2 at -110 stakes 77.5% of bankroll."""
    try:
        f = kelly_fraction(p, -110)
    except ValueError:
        return
    assert f == 0.0, f"stake {f} on impossible p={p}"


def test_parlay_markup_increases_with_legs():
    m = [parlay_markup([0.5] * n, [-110] * n) for n in range(1, 8)]
    assert all(b > a for a, b in zip(m, m[1:])) and m[0] > 0
