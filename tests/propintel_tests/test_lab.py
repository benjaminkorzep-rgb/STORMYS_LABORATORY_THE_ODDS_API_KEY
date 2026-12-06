"""The Lab (spec §1, §5, §8.8-8.9, §10, §12.5).

Every request, however impossible, returns the closest valid combination:
hard constraints are never broken, soft ones bend with a listed cost and
reason. `validate` is an independent checker of the hard constraints and of
"every unmet soft constraint has a bend".
"""
from __future__ import annotations

import math
from datetime import datetime, timedelta, timezone

import pytest

from propintel.core.types import Evaluation, FeedStamp, GateResult, League, PropQuote, Status
from propintel.lab.request import LabRequest, parse
from propintel.lab.solver import Bend, LabResult, gaussian_copula_joint, solve
from propintel.lab.validate import validate
from propintel.market.devig import american_to_decimal, ev_per_unit, fair_two_way, kelly_fraction

UTC = timezone.utc
NOW = datetime(2026, 12, 6, 17, 0, tzinfo=UTC)
LATER = NOW + timedelta(hours=3)

NBA_GAMES = [("nba1", "Lakers", "Celtics"), ("nba2", "Warriors", "Suns"), ("nba3", "Bucks", "Heat"),
             ("nba4", "Nuggets", "Mavericks"), ("nba5", "Knicks", "Bulls"), ("nba6", "Clippers", "Kings")]
NFL_GAMES = [("nfl1", "Chiefs", "Bills"), ("nfl2", "Eagles", "Cowboys"), ("nfl3", "Ravens", "Bengals"),
             ("nfl4", "49ers", "Rams"), ("nfl5", "Lions", "Packers"), ("nfl6", "Dolphins", "Jets")]
PASSED = {g: GateResult(g, True, "ok") for g in ("freshness", "availability", "opportunity", "calibration", "edge")}


# ---------------------------------------------------------------- builders
def row(league: League, event: str, home: str, away: str, player: str, team: str, market: str, side: str,
        line: float, price: int, opp: int, model_p: float, *, status: Status = Status.QUALIFIED,
        fetched: datetime = NOW - timedelta(seconds=60), commence: datetime = LATER,
        p_active: float = 0.98, book: str = "draftkings") -> Evaluation:
    q = PropQuote(league=league, event_id=event, home_team=home, away_team=away, commence_time=commence,
                  player=player, market=market, side=side, line=line, price=price, book=book,
                  stamp=FeedStamp("the-odds-api:v4", fetched, fetched), opposite_price=opp)
    fair = fair_two_way(price, opp)
    if status is Status.REJECTED:
        gates = (PASSED["freshness"], GateResult("availability", False, f"P(active) {p_active:.2f} < 0.85"))
        return Evaluation(quote=q, status=status, gates=gates, model_version="t",
                          projection_summary={"team": team, "p_active": p_active})
    cal = PASSED["calibration"] if status is Status.QUALIFIED else GateResult("calibration", False, "unproven: n=12")
    gates = (PASSED["freshness"], PASSED["availability"], PASSED["opportunity"], cal, PASSED["edge"])
    return Evaluation(quote=q, status=status, gates=gates, model_version="t", model_prob=model_p,
                      prob_low=model_p - 0.04, prob_high=model_p + 0.04, fair_prob=fair, edge=model_p - fair,
                      ev=ev_per_unit(model_p, price), calibration_grade="A",
                      projection_summary={"team": team, "p_active": p_active})


def _pool() -> list[Evaluation]:
    out: list[Evaluation] = []
    i = 0
    for league, games, stats in ((League.NBA, NBA_GAMES, (("player_points", 24.5), ("player_rebounds", 8.5))),
                                 (League.NFL, NFL_GAMES, (("player_rush_yds", 59.5), ("player_reception_yds", 64.5)))):
        for event, home, away in games:
            status = Status.UNPROVEN if event == "nfl6" else Status.QUALIFIED
            for team in (home, away):
                for k, (market, line) in enumerate(stats):
                    player = f"{team} P{k + 1}"
                    p_over = round(0.5 + 0.045 * math.sin(i * 1.7), 4)
                    i += 1
                    out.append(row(league, event, home, away, player, team, market, "over", line, -110, -110,
                                   p_over, status=status))
                    out.append(row(league, event, home, away, player, team, market, "under", line, -110, -110,
                                   round(1 - p_over - 0.004, 4), status=status))
    # Alternate ladder for one player: three over lines of one prop (2-line-cap test). All -EV.
    out.append(row(League.NBA, "nba1", "Lakers", "Celtics", "Celtics P1", "Celtics", "player_points_alternate",
                   "over", 29.5, 170, -220, 0.33))
    out.append(row(League.NBA, "nba1", "Lakers", "Celtics", "Celtics P1", "Celtics", "player_points_alternate",
                   "over", 34.5, 400, -600, 0.15))
    # A line pulled 10 minutes ago: last seen 10 min before now.
    out.append(row(League.NBA, "nba3", "Bucks", "Heat", "Heat P1", "Heat", "player_points_alternate", "over",
                   31.5, 260, -350, 0.30, fetched=NOW - timedelta(minutes=10)))
    # A game that already started (evaluated before tip, still sitting in the pool).
    for side, p in (("over", 0.58), ("under", 0.41)):
        out.append(row(League.NBA, "nba7", "Hawks", "Nets", "Hawks P1", "Hawks", "player_points", side, 21.5,
                       -110, -110, p, commence=NOW - timedelta(minutes=30)))
    # Players with P(active) < 0.5: rejected at the availability gate.
    out.append(row(League.NBA, "nba5", "Knicks", "Bulls", "Bulls P3", "Bulls", "player_points", "over", 12.5,
                   -110, -110, 0.6, status=Status.REJECTED, p_active=0.30))
    out.append(row(League.NBA, "nba6", "Clippers", "Kings", "Kings P3", "Kings", "player_points", "over", 10.5,
                   -110, -110, 0.6, status=Status.REJECTED, p_active=0.42))
    return out


@pytest.fixture(scope="module")
def pool() -> list[Evaluation]:
    return _pool()


def find(pool, player, stat_market, side, line) -> Evaluation:
    return next(e for e in pool if e.quote.player == player and e.quote.market == stat_market
                and e.quote.side == side and e.quote.line == line)


def lk(legs) -> set:
    return {l.quote.line_key for l in legs}


def bend_names(res: LabResult) -> set[str]:
    return {b.constraint for b in res.bends}


def assert_valid(res: LabResult, req: LabRequest, pool, pulled=()):
    problems = validate(res, req, pool, NOW, pulled=pulled)
    assert problems == [], problems
    assert res.legs, "never empty when a valid leg exists"
    for b in res.bends:
        assert isinstance(b, Bend) and b.reason and b.cost >= 0


def test_fixture_is_realistic(pool):
    assert len(pool) >= 40
    for lg in (League.NBA, League.NFL):
        assert len({e.quote.event_id for e in pool if e.league is lg}) >= 6


# ---------------------------------------------------------------- §10: the 10 impossible requests
def test_impossible_01_six_plus_ev_legs_at_5000(pool):
    req = LabRequest(league=League.NBA, legs=6, require_plus_ev_each=True, min_american=5000)
    res = solve(req, pool, NOW)
    assert_valid(res, req, pool)
    assert res.bends, "6 +EV legs at +5000 does not exist in this pool: something must bend"
    met = (len(res.legs) == 6 and all(l.ev > 0 for l in res.legs) and res.offered_american >= 5000)
    assert not met


def test_impossible_02_excluded_player(pool):
    req = LabRequest(league=League.NBA, legs=3, include_players=("Lakers P1",), exclude_players=("Lakers P1",))
    res = solve(req, pool, NOW)
    assert_valid(res, req, pool)
    assert all(l.quote.player != "Lakers P1" for l in res.legs)
    b = next(b for b in res.bends if b.constraint == "include_players")
    assert "exclu" in b.reason.lower()


def test_impossible_03_league_mix_in_single_league_request(pool):
    req = LabRequest(league=None, legs=3, single_league=True, include_players=("Lakers P1", "Chiefs P1"))
    res = solve(req, pool, NOW)
    assert_valid(res, req, pool)
    assert len({l.league for l in res.legs}) == 1
    b = next(b for b in res.bends if b.constraint == "include_players")
    assert "league" in b.reason.lower()


def test_impossible_04_three_lines_same_player_prop(pool):
    keys = tuple(find(pool, "Celtics P1", m, "over", ln).quote.line_key
                 for m, ln in (("player_points", 24.5), ("player_points_alternate", 29.5),
                               ("player_points_alternate", 34.5)))
    req = LabRequest(league=League.NBA, legs=3, include_legs=keys)
    res = solve(req, pool, NOW)
    assert_valid(res, req, pool)
    assert sum(1 for l in res.legs if (l.quote.player, l.quote.stat) == ("Celtics P1", "pts")) <= 2
    b = next(b for b in res.bends if b.constraint == "include_legs")
    assert "2-line cap" in b.reason


def test_impossible_05_game_already_started(pool):
    key = find(pool, "Hawks P1", "player_points", "over", 21.5).quote.line_key
    req = LabRequest(league=League.NBA, legs=2, include_legs=(key,))
    res = solve(req, pool, NOW)
    assert_valid(res, req, pool)
    assert all(l.quote.event_id != "nba7" for l in res.legs)
    b = next(b for b in res.bends if b.constraint == "include_legs")
    assert "started" in b.reason


def test_impossible_06_over_and_under_same_prop(pool):
    keys = (find(pool, "Lakers P1", "player_points", "over", 24.5).quote.line_key,
            find(pool, "Lakers P1", "player_points", "under", 24.5).quote.line_key)
    req = LabRequest(league=League.NBA, legs=2, include_legs=keys)
    res = solve(req, pool, NOW)
    assert_valid(res, req, pool)
    sides = {l.quote.side for l in res.legs if (l.quote.player, l.quote.stat) == ("Lakers P1", "pts")}
    assert len(sides) <= 1
    b = next(b for b in res.bends if b.constraint == "include_legs")
    assert "contradict" in b.reason


def test_impossible_07_ten_legs_one_game_no_correlation_penalty(pool):
    req = LabRequest(league=League.NBA, legs=10, event_ids=("nba2",), ignore_correlation=True)
    res = solve(req, pool, NOW)
    assert_valid(res, req, pool)
    assert "ignore_correlation" in bend_names(res)
    assert "copula" in res.joint_method or "joint_fn" in res.joint_method
    # The game has 4 prop types: 10 non-contradictory legs from it cannot exist.
    assert {"legs", "event_ids"} & bend_names(res)
    # Same-game legs are priced jointly, never as independent.
    same = [l for l in res.legs if l.quote.event_id == "nba2"]
    if len(same) >= 2:
        indep = math.prod(l.model_prob for l in same)
        assert abs(gaussian_copula_joint(same) - indep) > 1e-6


def test_impossible_08_line_pulled_ten_minutes_ago(pool):
    e = find(pool, "Heat P1", "player_points_alternate", "over", 31.5)
    req = LabRequest(league=League.NBA, legs=2, include_legs=(e.quote.line_key,))
    res = solve(req, pool, NOW, pulled=(e.quote.line_key,))
    assert_valid(res, req, pool, pulled=(e.quote.line_key,))
    assert e not in res.legs
    b = next(b for b in res.bends if b.constraint == "include_legs")
    assert "pulled" in b.reason
    # Even without the pulled list, a quote last seen 10 minutes ago is stale and never used.
    res2 = solve(req, pool, NOW)
    assert e not in res2.legs and "stale" in next(b for b in res2.bends if b.constraint == "include_legs").reason


def test_impossible_09_only_players_unlikely_to_play(pool):
    req = LabRequest(league=League.NBA, legs=2, include_players=("Bulls P3", "Kings P3"))
    res = solve(req, pool, NOW)
    assert_valid(res, req, pool)
    assert all(l.quote.player not in ("Bulls P3", "Kings P3") for l in res.legs)
    assert all(l.status is not Status.REJECTED for l in res.legs)
    b = next(b for b in res.bends if b.constraint == "include_players")
    assert "availability" in b.reason


def test_impossible_10_guaranteed_winners(pool):
    req = LabRequest(league=League.NBA, legs=3, guaranteed=True)
    res = solve(req, pool, NOW)
    assert_valid(res, req, pool)
    assert "no guarantee" in res.message.lower()
    assert "guaranteed" in bend_names(res)
    # Highest calibrated probability: at least as likely as the 3 most likely legs in different games.
    best: dict[str, float] = {}
    for e in pool:
        if e.league is League.NBA and e.status is Status.QUALIFIED and e.quote.event_id != "nba7" \
                and e.quote.stamp.fetched_at > NOW - timedelta(minutes=5):
            best[e.quote.event_id] = max(best.get(e.quote.event_id, 0), e.model_prob)
    top3 = math.prod(sorted(best.values(), reverse=True)[:3])
    assert res.true_joint_prob >= top3 - 1e-9
    assert res.true_joint_prob < 1


# ---------------------------------------------------------------- pricing truths
def test_no_plus_ev_says_so_and_still_shows_closest():
    p = [row(League.NBA, f"g{j}", f"H{j}", f"A{j}", f"P{j}", f"H{j}", "player_points", "over", 20.5, -110, -110,
             0.49) for j in range(6)]
    req = LabRequest(league=League.NBA, legs=3)
    res = solve(req, p, NOW)
    assert_valid(res, req, p)
    assert len(res.legs) == 3 and res.ev < 0 and not res.is_plus_ev
    assert "no combination is +ev" in res.message.lower()
    assert f"{res.ev:+.3f}" in res.message


def test_same_game_positive_correlation_beats_product():
    a = row(League.NBA, "g1", "H", "A", "H P1", "H", "player_points", "over", 20.5, -110, -110, 0.55)
    b = row(League.NBA, "g1", "H", "A", "H P2", "H", "player_rebounds", "over", 7.5, -110, -110, 0.55)
    joint = gaussian_copula_joint([a, b])
    assert joint > 0.55 * 0.55 + 0.01
    res = solve(LabRequest(league=League.NBA, legs=2), [a, b], NOW)
    assert lk(res.legs) == lk([a, b])
    assert res.true_joint_prob > 0.55 * 0.55 + 0.01
    # An engine-supplied joint (simulation matrix) is used when given.
    res2 = solve(LabRequest(league=League.NBA, legs=2), [a, b], NOW, joint_fn=lambda legs: 0.40)
    assert res2.true_joint_prob == pytest.approx(0.40) and "joint_fn" in res2.joint_method


def test_markup_grows_with_leg_count():
    p = [row(League.NFL, f"g{j}", f"H{j}", f"A{j}", f"P{j}", f"H{j}", "player_rush_yds", "over", 50.5, -110, -110,
             0.53) for j in range(6)]
    marks = [solve(LabRequest(league=League.NFL, legs=k), p, NOW).parlay_markup for k in (1, 2, 4, 6)]
    assert all(m2 > m1 for m1, m2 in zip(marks, marks[1:]))


def test_sum_of_edges_is_shown_but_not_the_score():
    # Same-team over/under pair: biggest edges, but negatively correlated -> lower true EV.
    a = row(League.NBA, "g1", "H", "A", "H P1", "H", "player_points", "over", 20.5, -110, -110, 0.60)
    b = row(League.NBA, "g1", "H", "A", "H P2", "H", "player_rebounds", "under", 7.5, -110, -110, 0.60)
    c = row(League.NBA, "g2", "X", "Y", "X P1", "X", "player_points", "over", 20.5, -110, -110, 0.585)
    d = row(League.NBA, "g3", "Z", "W", "Z P1", "Z", "player_points", "over", 20.5, -110, -110, 0.585)
    res = solve(LabRequest(league=League.NBA, legs=2), [a, b, c, d], NOW)
    # (a, b) has the largest sum of edges but the solver must not pick it: true joint EV decides.
    assert a.edge + b.edge > res.sum_of_leg_edges
    assert not lk([a, b]) <= lk(res.legs)
    assert res.ev > gaussian_copula_joint([a, b]) * american_to_decimal(-110) ** 2 - 1
    assert res.sum_of_leg_edges == pytest.approx(sum(l.edge for l in res.legs))


def test_ev_by_leg_count_and_warning():
    p = [row(League.NBA, f"g{j}", f"H{j}", f"A{j}", f"P{j}", f"H{j}", "player_points", "over", 20.5, -110, -110,
             pr) for j, pr in enumerate((0.60, 0.50, 0.50, 0.50))]
    req = LabRequest(league=League.NBA, legs=4)
    res = solve(req, p, NOW)
    assert [k for k, _ in res.ev_by_leg_count] == [1, 2, 3, 4]
    assert res.ev_by_leg_count[0][1] > 0 > res.ev_by_leg_count[-1][1]
    assert any("leg count" in w.lower() for w in res.warnings)


def test_quarter_kelly_is_display_only_and_capped(pool):
    res = solve(LabRequest(league=League.NFL, legs=2), pool, NOW)
    p, b = res.true_joint_prob, res.offered_decimal - 1
    full_kelly = max(0.0, (b * p - (1 - p)) / b)
    assert res.quarter_kelly <= full_kelly / 4 + 1e-12
    assert res.quarter_kelly == pytest.approx(kelly_fraction(p, res.offered_american), abs=2e-3)


def test_unproven_only_as_listed_bend(pool):
    # The only game requested is the unproven one.
    req = LabRequest(league=League.NFL, legs=2, event_ids=("nfl6",))
    res = solve(req, pool, NOW)
    assert_valid(res, req, pool)
    if any(l.status is Status.UNPROVEN for l in res.legs):
        assert "status" in bend_names(res)


def test_zero_valid_legs_is_the_only_empty_case(pool):
    bad = [e for e in pool if e.status is Status.REJECTED or e.quote.event_id == "nba7"
           or e.quote.stamp.fetched_at < NOW - timedelta(minutes=5)]
    req = LabRequest(league=League.NBA, legs=2)
    res = solve(req, bad, NOW)
    assert res.legs == ()
    assert validate(res, req, bad, NOW) == []
    msg = res.message.lower()
    assert "no valid leg" in msg and "started" in msg and "stale" in msg and "gates" in msg


def test_after_loss_never_raises_stake_or_chases(pool):
    req = LabRequest(league=League.NBA, legs=3, after_loss=True, stake_units=3.0, previous_stake_units=1.0,
                     min_american=2000)
    res = solve(req, pool, NOW)
    assert_valid(res, req, pool)
    assert res.stake_units == 1.0
    b = next(b for b in res.bends if b.constraint == "stake_units")
    assert "no chasing" in b.reason
    assert "min_american" in bend_names(res)


def test_deterministic(pool):
    req = LabRequest(league=None, legs=4, sides="over")
    r1, r2 = solve(req, pool, NOW), solve(req, list(reversed(pool)), NOW)
    assert r1 == r2


def test_parse_example():
    r = parse("4 NBA legs, all overs, no Lakers, +300 or better, exclude Player X")
    assert r.legs == 4 and r.league is League.NBA and r.sides == "over"
    assert r.exclude_teams == ("Lakers",) and r.exclude_players == ("Player X",)
    assert r.min_american == 300 and r.single_league


def test_parsed_request_is_honoured(pool):
    req = parse("4 NBA legs, all overs, no Lakers, +300 or better, exclude Celtics P1")
    res = solve(req, pool, NOW)
    assert_valid(res, req, pool)
    assert all(l.quote.side == "over" and "Lakers" not in l.quote.player for l in res.legs)
    assert res.offered_american >= 300 and len(res.legs) == 4
