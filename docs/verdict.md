# Verdict — `propintel` NFL & NBA player-prop intelligence (2026-12-06)

**Short version.** The rules machine is built and tested: the gates, the two separate engines, the immutable 2:00 pm and 11:30 am snapshots, the 5-minute live list, per-game views, the Lab, grading and the learning loop. **658 tests pass**, including the full day-one acceptance suite and the Wilson replay.

What is **not** proven is whether the models make money. No pick has been calibrated on real point-in-time history yet. Two blockers stop that: the odds key cannot reach The Odds API from this environment, and the box-score sources are blocked. Until real history runs through the walk-forward backtest, every prop is correctly labelled *unproven* and nothing reaches a Top 50 in production.

Run everything: `python3 -m pytest` · `python3 -m propintel.cli wilson` · `python3 -m propintel.cli quota` · `python3 -m propintel.cli plots docs/calibration`

## What passed

| Spec | Check | Result |
|---|---|---|
| §11.1 | 2:00 pm snapshot hash never changes; a second write raises `SnapshotImmutableError` and logs at ERROR; tampering detected | PASS |
| §11.2 | No live row older than 5 min (TTL also enforced on read); purge count logged every cycle; pulled line triggers re-check of the player's other props | PASS |
| §11.3 | ≤ 2 lines per player per prop type in the snapshot, live, Top 50, per-game and Lab lists, with player names normalised (red-team found "LeBron James" vs "lebron james " bypass; fixed) | PASS |
| §11.4 | Every row carries its feed stamps (source, fetched_at, as_of), line, price, book, model version | PASS |
| §11.5 | Wilson point-in-time replay | **PASS** (see below) |
| §11.6 | All 10 impossible Lab requests return the closest valid combination with listed bends, checked by an independent validator | PASS |
| §11.7 | `docs/calibration/calibration_nfl.svg` and `calibration_nba.svg`, separate files; each league's file names only that league | PASS (both currently say *Unproven*) |
| §11.8 | Quota guard raises before the request is sent (0 transport calls) | PASS |

### Other checks that pass
- **Gates (§2):** the order is fixed. Missing, NaN or out-of-range inputs fail closed. Thresholds can be tuned but never removed, because `GateConfig` refuses values that would disable a gate. The edge gate de-vigs with the power or Shin method only.
- **Red team:** 251 adversarial tests found 24 real spec violations (`docs/redteam.md`), and all 24 are fixed. They included:
  - NaN values passing the Wilson rule
  - look-ahead inputs being accepted
  - proportional de-vig reaching the edge gate
  - leagues mixing through a stat
  - Kelly stakes above ¼ via a negative fraction
  - naive datetimes being accepted
- **Engines:**
  - The NFL engine simulates a shared game script, negative-binomial counts, zero-inflated yards, Bayesian shrinkage and wind.
  - The NBA engine has a two-stage minutes model with synthetic DNP rows, a 240-minute rescale capped at 40/42, a 60/40 usage split, exponentially weighted rates shrunk to priors, adjustments clamped to ±25%, a blowout cut and a Gaussian copula.
  - Neither engine imports the other.
- **Learning (§7):** every list's picks are graded with result, closing line and CLV into an append-only ledger. Metrics are split by league, prop type and bucket. The ship rule requires ≥ 300 out-of-sample props AND better log loss AND better CLV. Calibration refits weekly and rates nightly, and the loop refuses to run if time goes backwards. Kelly is capped at ¼.
- **Psychology (§8):** all 10 countermeasures are tested, including a copy linter that bans "lock", "guaranteed", "due", "make it back" and similar words.

## The Wilson case

**Premise correction.** No Packers–Bears game exists in which Emanuel Wilson played and had 0 carries (docs/sources.md §3). The case that matches the spec is from this season: Wilson's rushing-yards OVER 19.5 for Seattle against the Bears on Monday Night Football, 2026-11-02. He was active with no injury designation and finished with 0 offensive snaps and 0 carries. Zach Charbonnet and Jadarian Price had both returned.

**What was public by Sat 2026-10-31 18:00 ET (§5 of sources.md):**
- Wilson's last three games: 20, 14 and 24 carries, with a 46% snap share.
- Charbonnet was activated from PUP on Oct 22, missed all three of those games, and practised Thursday (full) and Friday (limited).
- Charbonnet had no designation on Saturday. That fact is graded "LIKELY" before the cutoff.

**Result.** The replay runs the real NFL engine and gates in snapshot mode at the cutoff. Wilson is **REJECTED at the opportunity gate**: "role change pending, not confirmed (RB returning: Zach Charbonnet …): usage history is stale". The replay also displays projected carries (15.0 given active) and P(0 carries), so both are flagged, and he is outside the Top 50.

**Robustness.** It passes both with and without the Saturday "LIKELY" facts. Without them, Charbonnet's P(active) is 0.75 instead of 0.99, and the rule still fires.

**Control.** With role-change detection switched off and calibration assumed proven, the same inputs QUALIFY with a 33 pp edge. That is exactly the old system's failure.

**Rule added.** The spec's snap-share condition has an exception for a *confirmed* role change. Its mirror image was missing: a pending, unconfirmed change caused by a same-position teammate returning. I added it as `Opportunity.role_change_pending`. It only makes the gate stricter. The trigger is general: a teammate at the same position, with prior depth rank ≤ 2, who missed games in the snap-share window and now has P(active) ≥ 0.5. It is not tuned to the outcome, but it was designed after seeing this case. Treat it as validated on one example only.

## What is unproven

1. **Live odds.**
   - **Problem:** the environment stores the Odds API key as a network secret injected in an `x-api-key` header. The Odds API v4 only reads the `apiKey` query parameter, so every call returns 401 `INVALID_KEY`.
   - **What is built:** the client reads `ODDS_API_KEY` (or `STORMYS_LABORATORY_THE_ODDS_API_KEY`) from the environment and never logs it.
   - **What is tested:** it was tested only against fixtures in the documented v4 format, all labelled synthetic.
2. **Calibration per league.**
   - **NFL: UNPROVEN.** There are 0 point-in-time graded model props.
   - **NBA: UNPROVEN.** There are 0 point-in-time graded model props.
   - **History replay:** `propintel.cli replay 2026-09-10 2026-12-05` found 87 dates and 0 with point-in-time history. They are listed as unproven, not skipped.
   - **Market baseline only (not our model):** the Hugging Face Pinnacle sample (source S09) covers 2,278 NBA props from Oct 24–31, 2026. Overs hit 44.4% against a mean closing no-vig over probability of 44.5%. That is an aggregate check, not a bucketed reliability curve, and I did not ingest the CSV row by row.
3. **Gate thresholds:**
   - The starting values are untuned: 8 carries, P ≥ 0.97, 35% snaps, 15 routes, 10% targets, 22 minutes, P(plays) 0.90, 3 pp edge and 2% EV.
   - The NBA market-minutes blend weight (0.3) is not yet set by a backtest.
   - The NBA usage 60/40 split is not yet learned from on/off data.
4. **P(active) priors:**
   - The injury-designation values are priors; neither the NFL nor the NBA publishes percentages.
   - I raised NFL "no designation" from 0.97 to **0.99**. At 0.97, P(≥1 carry) can never reach the 0.97 gate before inactives, so the rushing gate would have silently rejected every NFL rushing prop at the 2:00 pm lock. A regression test now covers this.
5. **Wilson facts.** The 2026 facts are past my training data and rest entirely on the cited sources:
   - several Saturday timestamps are graded "LIKELY"
   - Charbonnet's prior depth rank (2) is unverified for 2026
6. **Smaller known gaps:**
   - Lab team exclusion ("no Lakers") drops the whole game, because rows carry no team field. That is safe but too strict.
   - In the NBA engine, the usage multiplier from a teammate sitting sits outside the ±25% adjustment clamp.
   - The Odds API plan prices come from third-party trackers.

## Quota

A 5-minute loop over a full NFL Sunday (13 games, 12 markets, 2 regions) costs about 44,900 credits a Sunday, which needs the **5M plan ($119/mo)**. A reduced list (4 markets, 1 region) costs about 7,500 credits a Sunday and fits 100K ($59/mo). Historical backfill costs 10 × markets × regions per call.

## Next three improvements

1. **Make the key reach The Odds API.** Set `ODDS_API_KEY` as an environment variable, then backfill `/v4/historical/.../events/{id}/odds` from 2023-05-03 within a quota budget. Then run the walk-forward per league and prop type: the first real calibration curves decide whether anything leaves *unproven*.
2. **Ingest point-in-time box scores and official injury reports.** Sources: nflverse player stats and snap counts; nba_api game logs. These need github.com and stats.nba.com allowed on the network. Use them to refit rates nightly, calibrate the P(active) priors and the role-change trigger on every week rather than one case, and tune thresholds walk-forward.
3. **Learn the soft parameters out of sample:**
   - the NBA usage split and the market-minutes blend weight
   - the NFL dispersion parameters
   - a team field on rows, so the Lab's team exclusions are exact

   Ship each change only through the ≥ 300-prop log-loss-and-CLV rule.
