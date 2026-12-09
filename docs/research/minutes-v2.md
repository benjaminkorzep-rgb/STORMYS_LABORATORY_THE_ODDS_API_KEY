# minutes-v2: projected minutes per player

Module: `core/engine/v2/minutes-v2.js` · Tests: `tests/v2-minutes-v2.test.mjs` (17 tests, live fixtures + synthetic)
Status: **unbacktested prior model.** The only evaluation is a small in-fixture walk-forward (below). Nothing here is an "edge".

## 1. State of the art (what others do)

| Source | Method | What we took |
|---|---|---|
| RotoGrinders, "Accurately Predicting Minutes in NBA DFS" (https://rotogrinders.com/fantasy/lessons/accurately-predicting-minutes-nba-dfs) | Baseline = 0.75 × season mpg + 0.25 × last-5 mpg; then manual injury redistribution; blowout haircut of 1.5 % per spread point beyond 7; team has 240 minutes. Names injuries, role changes and blowouts as the three drivers. Warns that bench minute spikes in blowouts are not role changes. | 0.25 recent weight; 240 constraint; garbage-time down-weighting; RG baseline kept as a comparator. |
| Stokastic, "NBA DFS Research: How To Project Minutes, Usage & Pace" (https://www.stokastic.com/articles/nba-dfs/nba-dfs-research) | Minutes first; season averages for stable roles, "whenever a role is changing, recent games beat the season line"; game logs for substitution patterns. | Trend detection that raises the recent weight. |
| SaberSim | Method not public (only a podcast episode title: https://sabersim.castos.com/episodes/dfs-qa-how-is-sabersim-calculating-the-projected-minutes-for-nba). | Nothing; not verifiable. |
| Cleaning the Glass garbage-time definition (https://cleaningtheglass.com/stats/guide/garbage_time) | 4th quarter, margin ≥ 25 (12–9 min left), ≥ 20 (9–6), ≥ 10 (rest), and ≤ 2 starters on floor combined. | Confirms garbage time is margin-and-clock driven; we only have **final** margins, so we use a margin curve instead of play-by-play filtering. |
| Project Punt, "Blowout risk in NBA player props: 1,230 games counted" (https://www.projectpunt.com/blog/blowout-risk-counted), 2025-26 season, 69 regulars (30+ mpg, 40+ games) | Minutes vs own average by final margin: lost 20+ −3.8; lost 11–19 0.0; within 10 +1.8; won 11–19 −0.4; won 20+ −3.8. Symmetric in sign. | The blowout curve anchors (0 / 2.0 / 5.6 min lost vs a close game). |
| Zhang et al., "NBA Minutes Predictor" (https://zhang-haipeng.github.io/2020/02/10/project-NBA-minutes.html) | LightGBM on 2012–18 box scores: MSE 38.24, R² 0.65 vs 5-game average MSE 50.24, R² 0.55. | Benchmark: last-5 is a strong baseline that ML beats by ~24 % MSE; ours must at least match it. |
| "Who Fills the Gap? Role Similarity and Teammates' Minutes When NBA Players Are Ruled Out", arXiv 2611.34688 (2026) | 2,441 team-games: role similarity has a small association with who gains minutes and no detectable reduction in minute-forecast error beyond listed position. | Redistribution uses listed position only (coarse affinity), not an elaborate similarity model. |
| Minutes restriction write-ups (https://basketballpropbets.com/articles/nba-player-minutes-props, https://sportsorca.com/nba/nba-load-management-minutes-restrictions) | Anecdotal: normal 34 → capped ~24 "first week back"; Antetokounmpo 25 min after 15 missed (Mar 2026). No public study of ramp length. | Ramp multipliers are an UNVERIFIED prior. |
| Engine v1 `core/engine/minutes.js` | EWMA half-life 3 over played games, Dirichlet redistribution, IPF to 240·(1+0.104·P(OT)), blowout loss applied after the solve, return cap 26. | OT term, IPF structure, status priors (`STATUS_PRIOR`, `normStatus` are imported, not duplicated). |

Network note: cleaningtheglass.com, stokastic.com, arxiv.org and zhang-haipeng.github.io are blocked for direct fetch here; their text was read through the Parallel extract service.

## 2. Method implemented

For one team and one game date `D` (history strictly before `D`):

1. **Team calendar.** Completed schedule games, de-duplicated by date (the fixture has duplicated MIA 10-24 and BKN 11-28 rows), newest first. OT periods inferred from summed roster minutes: `ot = 0` if Σmin < 255, else `max(1, round((Σ−240)/25))`. Minutes normalised `min × 240/(240+25·ot)`.
2. **Player series** on that calendar: played / absent. Log rows on dates outside the team schedule (traded players, e.g. Jalen Green on NO) are kept as played games.
3. **Blowout-adjusted history.** For a played game with normalised minutes ≥ 20: `adj = min + shift(|margin|)·share(min)`, `shift` piecewise-linear through (10,0), (15,2.0), (22,5.6), flat beyond; `share = clamp((min−12)/18, 0, 1)`. Games under 20 minutes are not corrected but down-weighted: `w = 1 − 0.6·clamp((|margin|−10)/12, 0, 1)` (garbage-time inflation).
4. **Recency.** `seasonEwma` = weighted mean of `adj` over the last ≤ 30 played games, weight `0.5^(k/10)·w`. `last5`, `last15` plain means of `adj`.
5. **Trend.** `Δ = last5 − last15`, `z = Δ / (s15·√(1/5 − 1/15))` (nested means). Label rising/falling if |Δ| ≥ 3 and |z| ≥ 1.64 (needs ≥ 8 games). Base `μ = (1−w_R)·seasonEwma + w_R·last5`, `w_R = 0.25`, or `0.6` when trending.
6. **Return ramp.** An absence spell = ≥ 3 consecutive missed team games. If the pre-absence baseline is ≥ 20 min and the player has played 0, 1 or 2 games since: `μ = max(ramp[g]·preBaseline, last post-return game)`, ramp = 0.72 / 0.85 / 0.93; sd adds `(0.15·μ)²`. Spells of low-minute players are treated as DNP-CD, not injury.
7. **Role and appearance.** Appearance rate over the last 10 eligible team games (skipping an injury spell and games before the player's first appearance).
   `dnp-cd`: no appearance in the last 8 eligible games or rate < 0.25 (unless returning from injury today); `starter`: starter flag or μ ≥ 26; `rotation`: μ ≥ 12 and rate ≥ 0.6; else `fringe`.
   `pApp` = 1 (starter), max(0.85, (a+2)/(n+2)) (rotation), (a+0.5)/(n+1) (fringe, dnp-cd). μ is minutes **when he appears**.
8. **Availability.** `normStatus` + v1 `STATUS_PRIOR`. Prior ≤ 0.05 → out (Out, Doubtful, Suspended); ≥ 0.95 → plays (Active, Available); in between (Probable 0.91, Day-To-Day 0.70, Questionable 0.50) → scenario.
9. **Team constraint.** Expected minutes `e = pApp·μ`, cap `pApp·min(44, max observed + 4)`. Target `T = 240 + 25·P(OT)`. Iterative fit: deficit given with weight `(m+1)·affinity`, affinity = Σ_k e_k·posSim(i,k)/Σ e_k over absent players (same group 1.0, wing-adjacent 0.6, guard↔big 0.35); surplus removed in proportion to m. Questionable players: fit with all of them in, plus first-order correction `Σ_j (1−p_j)·(alloc_{j out} − alloc_{all in})` for teammates; each Q player's own minutes are conditional on playing.
10. **Game script.** `E[shift(|M|)]`, `M ~ N(expMargin, σ=12.5)`. Each player loses `share(μ)·E[shift]`; the expected total is handed to the bench in proportion to `pPlay·(1−share)` (DNP-CD half weight), respecting caps. Team total is conserved.
11. **Distribution.** Point mass 0 with probability `1 − pPlay`, else Normal(μ, sd) truncated to [0, 48]. `sd² = sdHist² + share²·Var(shift) + gainSd² + rampVar`, `sdHist` = weighted residual sd shrunk to a role prior (starter 4.5, rotation 5.5, fringe 5.0, dnp-cd 4.0; k = 5), floor 2. `mean = pPlay·μ` (constraint-consistent; ignores the small truncation shift). Quantiles by bisection on the mixture CDF.

## 3. Parameters

| Parameter | Value | Source |
|---|---|---|
| Team minutes | 240 + 25·P(OT) | arithmetic (5 × 48, 5 × 5 per OT); same as v1 0.104 factor |
| P(OT) default | 0.06 | v1 sim on live slate gives 0.051–0.060 |
| Margin sd | 12.5 | v1 `MARGIN_SD`; Winston ~12 cited via betbank.ai |
| Blowout curve | 0 / 2.0 / 5.6 at 10 / 15 / 22 | Project Punt bins (values); x-anchors UNVERIFIED |
| Regular share 12→30 min; correction for games ≥ 20 min | — | UNVERIFIED prior (Project Punt sample = 30+ mpg) |
| Garbage down-weight 0.6 | — | UNVERIFIED prior (RotoGrinders warns qualitatively) |
| Recent weight 0.25 | — | RotoGrinders formula |
| Trend recent weight 0.6, z 1.64, Δ 3 | — | UNVERIFIED (Stokastic qualitative) |
| Season half-life 10 player-games | — | UNVERIFIED (v1 uses 3) |
| Absence spell ≥ 3 games, ramp 0.72/0.85/0.93, ramp only if pre ≥ 20 | — | UNVERIFIED (anecdote 34 → 24 = 0.71) |
| Role thresholds 26 / 12 / 0.6 / 0.25 | — | UNVERIFIED; consistent with tiers in landyourbets.com guide |
| sd priors, shrink k = 5 | — | UNVERIFIED |
| Cap min(44, max + 4) | — | UNVERIFIED (v1: min(42, p95 + 4)) |
| Position affinity 1 / 0.6 / 0.35 | — | UNVERIFIED; arXiv 2611.34688 supports position-level only |
| Status priors | v1 `STATUS_PRIOR` | v1 (SwishRank, per v1 comment) |

Test that would settle each UNVERIFIED prior: a multi-season walk-forward (`backtestMinutes` on a full-season daily archive) grid-searching that parameter, scored by MAE/CRPS of minutes-if-plays and coverage of p10/p90.

## 4. Evaluation (walk-forward on the fixture, honest scope)

`backtestMinutes(daily, {lastN})`: each team's last N completed games, history strictly before the game, **oracle availability** (who played = Active, everyone else = Out), neutral margin, P(OT) 0.06. Score: minutes-if-plays vs actual minutes for players who played. 12 teams in the fixture.

| lastN | n players | v2 MAE / RMSE / bias | v1 MAE / RMSE | last-5 MAE / RMSE | RotoGrinders MAE / RMSE |
|---|---|---|---|---|---|
| 5 | 635 | 4.43 / 5.79 / +1.32 | 5.07 / 6.63 | 4.39 / 5.74 | 4.47 / 5.73 |
| 10 | 1309 | 4.64 / 6.04 / +1.28 | 5.29 / 7.03 | 4.64 / 6.09 | 4.74 / 6.17 |

Reading: v2 beats engine v1 by ~0.65 MAE, but is **level with a plain last-5 average** and shows a +1.3 min positive bias (minutes-if-plays for fringe players is too high when they do appear). No parameter was fitted to these games, but the priors were chosen after seeing the data structure, so treat this as a sanity check, not a backtest. v1 is penalised partly by its rotation filter (players outside its top 13 get 0).

## 5. Differences vs engine v1 on the live slate (2026-12-07, 4 games)

From `fromSnapshotGame(daily, game)` vs `analysis.players[].min.mean` in `latest.json`:

- **Team totals.** v2 sums to the target (241.1–241.5 for P(OT) ≈ 0.05–0.06). v1 team sums range 236.5–243.6 because its blowout loss is applied after the constraint and is not conserved.
- **Starters up.** v2 is higher on heavy-minute starters (e.g. Davion Mitchell +6.6, Bam Adebayo +6.1, Scottie Barnes +5.8, Julius Randle +3.6) because blowout games are corrected upward, the half-life is longer (10 vs 3), and v1's post-solve blowout loss hits starters.
- **Fringe down.** v2 is much lower on players who appear intermittently (Brandon Williams −13.1, Chaney Johnson −10.5, DeAndre Jordan −9.8, Bryce McGowens −8.4): v1 averages only games played and ignores DNP-CDs; v2 multiplies by appearance probability and flags falling trends.
- **Returns.** Dennis Schroder (11 games missed, first game back): v2 18.8 = ramp 0.72 × 30.4 minus constraint; v1 23.9 with its flat cap of 26.
- **Fixture mismatch.** Vladislav Goldin has an empty log in `daily.json` but 12.7 min in the snapshot, so the snapshot was built from a different daily file; v2 rates him dnp-cd.
- **Questionable panels.** v2 emits `ifSits`, e.g. if Coby White (Day-To-Day, 0.70) sits: Naz Reid +2.9, Brandon Miller +2.8, Moussa Diabate +2.7.
- **Rotation size.** Projected 10–13 per team vs historical 8.8–10.3 (players ≥ 10 min in non-blowouts); fringe players with pPlay ≥ 0.5 inflate the projected count.

## 6. Limitations

- Final margins only: no play-by-play, so garbage time is inferred, not filtered (CTG uses clock + starters on floor).
- DNP-CD vs unreported injury vs rest is inferred from absence patterns; there is no inactive list in `daily.json`.
- Starter flag is ESPN's current depth chart; no projected starting lineup for tonight.
- Back-to-back and rest effects are not modelled here (`situational.js` / v1 context may handle them).
- First-order questionable correction is approximate with several Q players on one team.
- Traded players' minutes on a previous team are treated as on-team history.
- Positive bias of ~1.3 min-if-plays in the walk-forward; the fringe `μ` is the leading suspect.

## 7. Output fields (proposed)

Per team (`analysis.minutesV2.home|away`): `team, version, gameDate, target, pOT, expMargin, pBlowoutLoss, sumMean, constraintMet, rotationSize{projected,historical}, players[], ifSits[], reason`.

Per player: `id, name, pos, starter, status, pStatus, role ('starter'|'rotation'|'fringe'|'dnp-cd'|'out'), pPlay, mean, meanIfPlays, sd, p10, p50, p90, games, reason, components{seasonEwma, last5, last15, rgBaseline, historyMean, trend, trendDelta, trendZ, appRate, pApp, gamesSinceReturn, absenceGames, ramp, preAbsenceBaseline, redistribution, blowoutAdj, cap}`.

`ifSits[]`: `id, name, status, pStatus, minutesIfPlays, beneficiaries[{id, name, delta}]`.

## 8. Integration note (mechanical)

1. In `core/engine/index.js`, after the margin distribution is known (`marginModel`, `sdM`, `sim.pOT`):
   ```js
   import { projectGameMinutes } from './v2/minutes-v2.js';
   const statuses = Object.fromEntries([...input.home.players, ...input.away.players].map(p => [String(p.id), p.status]));
   const minutesV2 = projectGameMinutes({ home: input.home, away: input.away, gameDate: String(input.game.date).slice(0, 10),
     statuses, expMarginHome: marginModel, marginSd: sdM, pOT: sim.pOT });
   ```
   `input.home/away` from `engineInput` already carry `players[].log`, `status`, and the team `schedule` is in daily.json: pass `schedule` through `engineInput` (add `schedule: d.schedule` to the team object) — that is the one change in `normalize.js`.
2. Add `minutesV2` to the returned analysis object (snapshot field `analysis.minutesV2`). Additive; nothing else changes.
3. Optional switch-over (after a real backtest): replace `p.base.mean` in `prepTeam` with the v2 `meanIfPlays`, and the per-player `min` block with v2 `mean/p10/p90`. Do not do this until a multi-season walk-forward beats last-5.
4. Outside the engine: `fromSnapshotGame(daily, snapshotGame)` reproduces the projection from a stored snapshot and daily.json.
