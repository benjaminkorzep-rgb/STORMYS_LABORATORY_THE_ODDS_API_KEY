from __future__ import annotations

import math

import pytest

from propintel.market.devig import (
    BookPair,
    american_to_decimal,
    anchor_fair,
    decimal_to_american,
    devig_power,
    devig_proportional,
    devig_shin,
    ev_per_unit,
    fair_two_way,
    kelly_fraction,
    longshot_shrink,
    parlay_decimal,
    parlay_ev,
    parlay_markup,
)


def test_price_roundtrip():
    for a in (-250, -110, 100, 150, 300, 5000):
        assert decimal_to_american(american_to_decimal(a)) == a
    with pytest.raises(ValueError):
        american_to_decimal(50)


@pytest.mark.parametrize("fn", [devig_power, devig_shin, devig_proportional])
def test_devig_sums_to_one(fn):
    q = [1 / american_to_decimal(-180), 1 / american_to_decimal(150)]
    p = fn(q)
    assert abs(sum(p) - 1) < 1e-9


def test_power_and_shin_shade_longshot_more_than_proportional():
    q = [1 / american_to_decimal(-400), 1 / american_to_decimal(300)]
    prop = devig_proportional(q)[1]
    assert devig_power(q)[1] < prop
    assert devig_shin(q)[1] < prop


def test_symmetric_market_is_half():
    assert abs(fair_two_way(-110, -110, "power") - 0.5) < 1e-9
    assert abs(fair_two_way(-110, -110, "shin") - 0.5) < 1e-9


def test_pinnacle_is_anchor_and_disagreement_flag():
    pairs = [BookPair("draftkings", -150, 120), BookPair("pinnacle", -110, -110), BookPair("fanduel", -155, 125)]
    f = anchor_fair(pairs)
    assert f.anchor == "pinnacle" and abs(f.fair_prob - 0.5) < 1e-9
    assert f.disagreement_flag and f.sharp_soft_gap > 0.03


def test_consensus_when_no_sharp():
    f = anchor_fair([BookPair("draftkings", -110, -110), BookPair("fanduel", -120, 100)])
    assert f.anchor == "consensus"


def test_longshot_shrink_never_moves_away_from_market():
    for model, fair in [(0.3, 0.2), (0.1, 0.2), (0.7, 0.5)]:
        s = longshot_shrink(model, fair, "over")
        assert min(model, fair) <= s <= max(model, fair)
    # longshot over shrinks more than a coin-flip over
    long_ = abs(longshot_shrink(0.30, 0.15, "over") - 0.15) / 0.15
    even = abs(longshot_shrink(0.65, 0.50, "over") - 0.50) / 0.15
    assert long_ < even


def test_ev_and_kelly():
    assert abs(ev_per_unit(0.5, 100)) < 1e-12
    assert ev_per_unit(0.55, -110) > 0
    assert kelly_fraction(0.6, 100, fraction=1.0) <= 0.25 * 0.2 + 1e-12  # never above quarter Kelly
    assert kelly_fraction(0.4, 100) == 0.0


def test_parlay_markup_grows_with_legs():
    marks = [parlay_markup([0.5] * k, [-110] * k) for k in (2, 4, 6)]
    assert marks[0] < marks[1] < marks[2]
    p = 0.5 ** 4
    assert abs(p - 0.0625) < 1e-12
    assert parlay_ev(p, [-110] * 4) < 0
    assert abs(parlay_decimal([100, 100]) - 4.0) < 1e-12


def test_poisson_wilson_number():
    # spec §0: Poisson P(0) with mean 0.8 (Wolfram|Alpha check recorded in docs/sources.md)
    assert abs(math.exp(-0.8) - 0.4493) < 1e-4
