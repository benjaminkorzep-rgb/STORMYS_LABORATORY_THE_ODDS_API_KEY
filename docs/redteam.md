# Red-team report (`tests/propintel_tests/redteam/`)

Run: `python3 -m pytest tests/propintel_tests/redteam -q` → **251 tests: 227 pass, 24 fail** (2026-12-06).
Every failure below was checked by hand and is a real spec violation, not a bad test. Tests named
`test_BUG_*` are the bugs; none are xfailed. Modules other agents were still landing are covered with
`pytest.importorskip`, so those tests switch on by themselves (all of them are active now: `lists.cap`,
`lists.ranking`, `lists.snapshot` and `lab.solver` have landed).

## Bugs found (FAIL)

| Test | Rule (spec §) | Status | Explanation |
|---|---|---|---|
| `test_rt_gates::test_BUG_nan_rushing_opportunity_passes_gate` [carries, P(≥1 carry), snap share] | 0.1, 2.3 Wilson rule, fail closed | FAIL=bug found (all 24 fixed 2026-12-06 by lead) | `NaN < threshold` is False, so NaN opportunity values pass `_rushing` and the prop QUALIFIES. |
| `test_rt_gates::test_BUG_nan_receiving_opportunity_passes_gate` [routes, target share] | 2.3 | FAIL=bug found (all 24 fixed 2026-12-06 by lead) | Same NaN hole in `_receiving`. |
| `test_rt_gates::test_BUG_nan_nba_minutes_passes_gate` [minutes, P(plays)] | 2.3 | FAIL=bug found (all 24 fixed 2026-12-06 by lead) | Same NaN hole in the NBA minutes check. |
| `test_rt_gates::test_BUG_p_one_carry_above_one_passes` | 2.3 | FAIL=bug found (all 24 fixed 2026-12-06 by lead) | P(≥1 carry)=1.7 is accepted. Probabilities are never range-checked. |
| `test_rt_gates::test_BUG_impossible_p_active_passes_availability` [inf, 1.5] | 2 availability | FAIL=bug found (all 24 fixed 2026-12-06 by lead) | P(active)=inf or 1.5 passes. Only NaN is caught. |
| `test_rt_gates::test_BUG_proportional_devig_reaches_edge_gate` | 5 | FAIL=bug found (all 24 fixed 2026-12-06 by lead) | `evaluate(devig_method="proportional")` is accepted, so the edge gate can run on proportional de-vig, which §5 forbids. |
| `test_rt_timestamps::test_BUG_projection_input_stamped_after_decision_time_is_lookahead` | 0.2, 9 point-in-time | FAIL=bug found (all 24 fixed 2026-12-06 by lead) | `evaluate` never compares projection stamps to `now`. An input fetched 2 h later still QUALIFIES, which leaks the future into replay. |
| `test_rt_timestamps::test_BUG_opportunity_stamp_after_lock_is_lookahead` | 0.2, 1 snapshot, 9 | FAIL=bug found (all 24 fixed 2026-12-06 by lead) | Same leak through `Opportunity.stamps` in SNAPSHOT mode (data stamped after the 2 pm lock). |
| `test_rt_timestamps::test_BUG_at_local_accepts_naive_datetime` | 0.2 | FAIL=bug found (all 24 fixed 2026-12-06 by lead) | `at_local(naive)` reads the time in the host's zone, so the slate day depends on the server's TZ setting. |
| `test_rt_league::test_BUG_projection_with_other_league_stat_constructible` | 1 (two engines; "anything mixing leagues raises") | FAIL=bug found (all 24 fixed 2026-12-06 by lead) | `Projection(league=NBA, stat="rush_yds")` can be built. |
| `test_rt_league::test_BUG_calibration_curve_with_other_league_stat_constructible` | 1, 0.4 | FAIL=bug found (all 24 fixed 2026-12-06 by lead) | `CalibrationCurve(league=NBA, stat="rush_yds")` can be built and registered. |
| `test_rt_pending::test_BUG_core_prop_type_not_normalised` | 1, 2-line cap | FAIL=bug found (all 24 fixed 2026-12-06 by lead) | `PropQuote.prop_type` uses the raw player string, so "LeBron James" and "lebron james " are different cap units. |
| `test_rt_pending::test_BUG_two_line_cap_bypass_via_name_formatting` [2 variant sets] | 1, max 2 lines/player/prop type | FAIL=bug found (all 24 fixed 2026-12-06 by lead) | Because of that, `lists.cap.apply_two_line_cap` keeps 3 lines for one player when books spell the name differently. |
| `test_rt_pending::test_assert_cap_dicts_name_variants` | 1 | FAIL=bug found (all 24 fixed 2026-12-06 by lead) | `assert_cap` on snapshot row dicts misses the same name-variant violation. |
| `test_rt_market::test_BUG_negative_fraction_bets_negative_ev_above_cap` | 7, ¼ Kelly max | FAIL=bug found (all 24 fixed 2026-12-06 by lead) | `kelly_fraction(0.3, -110, fraction=-1)` returns 0.47: a stake on a −EV bet, above the cap. |
| `test_rt_market::test_BUG_kelly_accepts_impossible_probability` [1.5, 2.0] | 7 | FAIL=bug found (all 24 fixed 2026-12-06 by lead) | p>1 is accepted; p=2 at −110 stakes 77.5% of the bankroll. |
| `test_rt_market::test_BUG_shin_does_not_normalise_heavy_overround` | 5 | FAIL=bug found (all 24 fixed 2026-12-06 by lead) (low severity) | Shin searches z only in [0, 0.5], so at about 60%+ overround (−400/−400) the fair probabilities sum to 1.05. Real two-way markets never get there. |

## Passing (rule holds)

| Area | Tests | Rule (spec §) | Status |
|---|---|---|---|
| Naive `FeedStamp` / `commence_time` / `now` / `lock_time` refused; `as_of > fetched_at` refused; zoneless ISO refused | test_rt_timestamps | 0.2 | PASS |
| TTL boundary at exactly 300 s passes; 300.001 s and 301 s rejected; quote from the future rejected; game starting at `now` or at the lock purged | test_rt_timestamps | 0.3, 2.1 | PASS |
| 2 pm ET lock on 2026-03-07/08 and 2026-10-31/11-01 (DST); 11:30 ET early lock on DST-end Sunday; the lock depends on the instant, not the user's time zone | test_rt_timestamps, test_rt_pending | 1 | PASS |
| P(active) NaN, negative or 0 rejected; None opportunity fields fail closed; role-change flag cannot bypass the carries or P(≥1) rules; a backup RB cannot get through the rush+rec receiving branch with 0 routes; an under on a 0-carry player is still gated; `pass_yds` (no model) fails closed | test_rt_gates | 2, 2.3 | PASS |
| NaN samples never QUALIFY; one-sided market rejected at the edge gate; no calibration history → UNPROVEN even with a huge edge; player name/stat mismatch refused; `GATE_ORDER` immutable | test_rt_gates | 2, 2.4, 5 | PASS |
| GateConfig refuses NaN, ±inf, bools, strings, None, lists and numpy NaN for every threshold; bound edges inclusive, 1e-9 outside refused; TTL never > 300 s; `tuned()` re-validates and cannot change league; config is frozen | test_rt_config | 2 | PASS |
| Prices between −100 and 100 refused; power/Shin sum to 1 at −10000/+5000, ±110, −300/−300; symmetric and monotone; longshot shrink never moves away from the market; Kelly ≤ ¼ for fraction up to 10; parlay markup grows with legs | test_rt_market | 5, 7 | PASS |
| NFL stat on NBA quote, NBA config or projection on NFL quote, misfiled curve, `lists.ranking.rank` on mixed leagues all raise; an other-league `*` curve means UNPROVEN | test_rt_league | 1 | PASS |
| Calibration buckets found at p=0, 0.1, 1.0; NaN bucket error, n<min and error=3 pp are all unproven | test_rt_registry | 0.4, 2.4 | PASS |
| Cap across alternates, books and sides; snapshot rewrite via a symlinked dir, a `..` path, or the same lock id with different content is refused and the original stays intact; snapshot rows split by league | test_rt_pending | 1 | PASS |
| Lab: a hard player exclusion holds regardless of case or whitespace ("lakers p1", " LAKERS  P1"); single-league request never mixes leagues | test_rt_pending | 1, 10 | PASS |
| No 32-hex string on the same line as `apiKey`/`api_key`/`x-api-key`, and no literal `apiKey=` value, in propintel/, tests/, data/fixtures/ or scripts/ | test_rt_secrets | 6 | PASS |

## Pending modules

None. All tests that use `importorskip` (`lists.cap`, `lists.ranking`, `lists.snapshot`, `lab.solver`) are now running.

## Observations (not tested as bugs; spec does not settle them)

- `evaluate(market_pairs=...)`: a `BookPair` has no line or side, so a caller can anchor the fair price to the wrong line and the pipeline cannot notice.
- Freshness reads `stamp.fetched_at` only. A line whose book `as_of` (last_update) is hours old passes if it was re-fetched just now.
- The registry falls back to a league-wide `*` curve, so a prop type with no out-of-sample history of its own can be graded A/B.
- `worker/wrangler.toml` (the old app, outside the scanned paths) holds a Cloudflare `account_id` and KV `id`. These are identifiers, not secrets.
