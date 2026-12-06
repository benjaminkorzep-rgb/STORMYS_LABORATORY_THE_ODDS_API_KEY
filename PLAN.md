# PLAN — NFL & NBA player-prop intelligence (`propintel`)

New build. No code is reused from the repo's earlier NBA matchup app (`core/`, `engine/`, `site/`, `worker/`).
Everything new lives in `propintel/` (package), `tests/propintel_tests/` (pytest), `data/fixtures/`, `docs/`.

Stack: Python 3.11+, numpy, scipy, pytest. Run: `python3 -m pytest` from repo root.

Status legend: ☐ not started · ◐ in progress · ☑ done (tests green)

## Spec → modules → tests

| Spec § | Rule | Module | Tests | Owner | Status |
|---|---|---|---|---|---|
| 0.1, 2.3 | Opportunity gate (Wilson rule) | `gates/pipeline.py::_opportunity` | `test_gates.py` | lead | ☑ |
| 0.2, 6 | Timestamped inputs (source, fetched_at, as_of) | `core/types.py::FeedStamp`, `feeds/store.py` | `test_feeds_*.py` | data-feeds | ☑ |
| 0.3, 1, 2.1 | Stale/pulled lines purged; freshness gate | `gates/pipeline.py::_freshness`, `lists/live.py` | `test_gates.py`, `test_lists_live.py` | lead, lists | ☑ |
| 0.4, 2.4, 7 | Calibration, grading, learning | `calibration/*`, `backtest/*`, `learning/*` | `test_calibration_*.py`, `test_learning.py` | calib, lead | ☑ |
| 0.5, 8.4 | Narrative cannot override a gate | `ux/presenter.py` | `test_ux.py` | psych-ux | ☑ |
| 1 | Two engines, never shared | `nfl/`, `nba/`, `core/types.py::LeagueMixError` | `test_nfl_engine.py`, `test_nba_engine.py`, redteam | nfl, nba | ☑ |
| 1 | 2:00 pm ET immutable Top 50, hashed | `lists/snapshot.py` | `test_lists_snapshot.py` | lists | ☑ |
| 1 | Sunday 11:30 am ET early NFL lock | `lists/snapshot.py::lock_plan` | `test_lists_snapshot.py` | lists | ☑ |
| 1 | Live Top 50, 5-min TTL, purge log, pulled-line recheck | `lists/live.py` | `test_lists_live.py` | lists | ☑ |
| 1 | Per-game rankings | `lists/per_game.py` | `test_lists_per_game.py` | lists | ☑ |
| 1 | Max 2 lines per player per prop type, every list | `lists/cap.py` | `test_lists_cap.py`, redteam | lists | ☑ |
| 1, 5, 10 | Lab: closest valid combo, hard/soft, bends, true EV | `lab/solver.py` | `test_lab.py` (10 impossible requests) | lab | ☑ |
| 2 | Gate order + thresholds tunable, never removable | `gates/config.py`, `gates/pipeline.py` | `test_gates.py` | lead | ☑ |
| 3 | NFL: P(active)×opportunity×efficiency, simulated; NB counts; zero-inflated yards; shared game script; weather; shrinkage | `nfl/engine.py` | `test_nfl_engine.py` | nfl | ☑ |
| 4 | NBA: two-stage minutes, 240 rescale, usage 60/40, EW rates, clamp ±25%, blowout, market blend, Gaussian copula | `nba/*` | `test_nba_engine.py` | nba | ☑ |
| 5 | Power/Shin de-vig, sharp anchor, soft/sharp flag, longshot shrink, parlay markup | `market/devig.py` | `test_market.py` | lead | ☑ |
| 6 | Odds API v4 per-event props, alternates, historical; quota headers & guard; key from env only | `feeds/odds_api.py`, `feeds/quota.py` | `test_feeds_odds.py`, `test_quota.py` | data-feeds | ☑ |
| 6 | Injury reports / inactives, weather.gov, box scores | `feeds/injuries.py`, `feeds/weather.py`, `feeds/boxscores.py` | `test_feeds_*.py` | data-feeds | ☑ |
| 7 | Grade every pick (result, close, CLV); metrics; ship rule (300+ OOS, log loss AND CLV); ¼ Kelly max | `learning/*` | `test_learning.py` | lead | ☑ |
| 8 | 10 bias countermeasures in UI/copy | `ux/*` | `test_ux.py` | psych-ux | ☑ |
| 9 | Wilson point-in-time replay (Sat 6 pm ET cutoff) + replay over all history | `wilson/replay.py`, `backtest/replay.py` | `test_wilson.py` | lead + calib | ☑ |
| 11 | Day-one acceptance suite | `tests/propintel_tests/test_acceptance.py` | itself | lead + red-team | ☑ |

## Shared interfaces (already in `propintel/core`, `market`, `gates`, `calibration/registry.py`)

- `League` (NFL/NBA), `LeagueMixError`. Anything mixing leagues raises.
- `FeedStamp(source, fetched_at, as_of)` — aware datetimes; `as_of <= fetched_at`.
- `PropQuote(league, event_id, home_team, away_team, commence_time, player, market, side, line, price, book, stamp, opposite_price)`; `.stat`, `.is_alternate`, `.prop_type` = (league, player, stat) — the 2-line-cap unit.
- `Opportunity(projected_carries, p_at_least_one_carry, snap_share_l3, role_change_confirmed, projected_routes, target_share, projected_minutes, p_plays, stamps)`.
  - NFL: `projected_carries` = mean carries **given active**; `p_at_least_one_carry` = **unconditional** P(carries ≥ 1) (includes P(inactive)).
- `Projection(league, player, stat, model_version, p_active, opportunity, samples, p_zero, mean, stamps, notes)`; `p_side(side, line)`.
  - `samples` are unconditional (0 when inactive) so `p_side` already includes availability.
- `gates.pipeline.evaluate(quote, projection, GateConfig, CalibrationRegistry, mode=Mode.LIVE|SNAPSHOT, now, lock_time, market_pairs)` → `Evaluation(status QUALIFIED|UNPROVEN|REJECTED, gates, model_prob, prob_low, prob_high, fair_prob, edge, ev, calibration_grade, projection_summary, input_stamps)`.
- `calibration.registry`: `BucketStat`, `CalibrationCurve(league, stat, version, buckets, iso_x, iso_y)`, `CalibrationRegistry`.
- `market.devig`: `devig_power`, `devig_shin`, `anchor_fair` (Pinnacle first), `longshot_shrink`, `parlay_ev`, `parlay_markup`, `kelly_fraction` (≤ ¼).

## Team (parallel sub-agents) and file ownership

| Agent | Owns | Must not touch |
|---|---|---|
| data-feeds | `propintel/feeds/*`, `tests/.../test_feeds_*.py`, `test_quota.py`, `data/fixtures/odds/*` | core, gates |
| nfl-engine | `propintel/nfl/*`, `test_nfl_engine.py` | nba |
| nba-engine | `propintel/nba/*`, `test_nba_engine.py` | nfl |
| calibration-and-backtest | `propintel/calibration/{isotonic,metrics,plots}.py`, `propintel/backtest/*`, tests | registry API (extend only) |
| lists-and-snapshots | `propintel/lists/*`, `test_lists_*.py` | gates |
| lab-solver | `propintel/lab/*`, `test_lab.py` | market |
| red-team | `tests/propintel_tests/redteam/*`, `docs/redteam.md` | production code |
| psych-ux | `propintel/ux/*`, `test_ux.py` | — |
| research | `docs/sources.md` | code |

Lead integrates: `wilson/`, `learning/`, acceptance suite, `docs/verdict.md`, commits.

## Known constraints (logged, not hidden)

- **Odds API key**: the environment injects the key as an `x-api-key` header; The Odds API v4 only reads the `apiKey` query parameter, so live calls return 401 `INVALID_KEY`. The client reads the key from `ODDS_API_KEY` (or `STORMYS_LABORATORY_THE_ODDS_API_KEY`) env var and never logs it. Until a key is available as an env var, live/historical odds are unproven; tests use recorded-format fixtures.
- huggingface.co and github.com (nflverse) are not reachable from the container's network; the Hugging Face MCP connector is used instead for the Pinnacle props sample.
- api.weather.gov is reachable.

## Additions beyond the original map
- `Opportunity.role_change_pending` (stricter mirror of the spec's "confirmed role change" exception) — Wilson root cause §0.2.
- `Evaluation.mode` / `lock_time`; `normalize_name` for the 2-line cap and exclusions; look-ahead stamps rejected at the freshness gate.
- `propintel/slate.py` (quotes + projections → gates), `propintel/cli.py` (plots, wilson, replay, quota).

## Change log
- 2026-12-05: plan created; core types, clock, market maths, calibration registry, gate config + pipeline written test-first (32 tests green).
- 2026-12-06: all modules landed (9 agents + lead); red-team found 24 bugs, all fixed; Wilson replay rebuilt on the SEA–CHI 2026-11-02 case and passes; acceptance suite green; 658 tests. Model calibration remains unproven (no point-in-time history reachable) — see docs/verdict.md.
