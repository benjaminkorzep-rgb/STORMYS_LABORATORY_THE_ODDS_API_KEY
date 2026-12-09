# player-rates-v2: per-minute rate projection

Module: `core/engine/v2/player-rates-v2.js` · Tests: `node --test tests/v2-player-rates-v2.test.mjs` (10/10) ·
Status: **unbacktested beyond the one-season rolling check below. No "edge" claimed.**

## 1. State of the art

- **Per-stat exponential decay (DARKO).** DARKO weights every past game by βᵗ, with a separate β for each stat.
  β is fit by differential evolution to predict future results, then combined with a Kalman filter and a GBDT.
  In-season half-lives in games: start 1, minutes 2, 3PA share 13, usage 17, assist rate 24, points 31, blocks 41,
  DREB 46, OREB rate 54, steal rate 75, TOV ≈1.1 seasons, FT% ≈1.4 seasons, 3P% ≈1.5 seasons (adjusted by age).
  Source: https://www.darko.app/about ("How long DARKO remembers", read 2026-12-08).
- **Padding / stabilization (empirical-Bayes shrinkage).** To project, add K units of league-average performance to the
  player's sample. K is fit on about 637K player-game rows from 2000-01 to 2025-26. Values in possessions: REB/100 60,
  AST/100 60, 3PA/100 38, shot attempts/100 88, FTA/100 194, OREB/100 103, DREB/100 107, BLK/100 160, TOV/100 400,
  STL/100 671. 3P% uses 263 attempts. Team pace uses 11 games.
  Source: https://www.darko.app/research/stabilization-rates-and-the-padding-approach (updated 2026-11-17).
  The method goes back to Kubatko and Tangotiger; stabilization rates were popularized by Carleton, then Blackport and Narsu.
- **Hot hand vs regression.** Gilovich, Vallone & Tversky (1985) called the hot hand a fallacy.
  Miller & Sanjurjo, "Surprised by the Hot Hand Fallacy? A Truth in the Law of Small Numbers", *Econometrica* 86(6) 2018,
  doi:10.3982/ECTA14943, show that the streak statistic used there is biased downward. Correcting the bias reverses the
  conclusion. Bocskocsky, Ezekowitz & Stein, "Heat Check: New Evidence on the Hot Hand in Basketball" (SSRN 2481494;
  Sloan 2014 as "The Hot Hand: A New Approach to an Old Fallacy") control for shot difficulty and find hot players
  1.2–2.4 pp more likely to make the next shot, as reported in the Boston Globe, 2014-02-09.
  Takeaway: a real but small shot-level effect, swamped at game level by noise. Per-game rate projection should be
  dominated by long-memory regression, and short half-lives are justified only for role or volume stats.

## 2. Method implemented

For player p, stat s, and games i = 0 (newest), 1, …:

```
wᵢ   = 0.5^(i / h_s)                       per-stat half-life in games (HALF_LIFE_V2)
πᵢ   = poss(team-game i) / lgPoss           pace of the game played (estimated from box scores)
K_s  = PAD_poss_s × 48 / lgPoss             DARKO padding converted to minutes
μ_s  = role/position prior per minute       pos group {G,F,C} × role {core ≥28, rotation 18–28, fringe <18 decayed min}
rate_neutral = (Σ wᵢ xᵢ + K_s μ_s) / (Σ wᵢ minᵢ πᵢ + K_s)
rate_vs_opp  = rate_neutral × (pace_team × pace_opp / lgPoss) / lgPoss
SE           = pace_factor × sqrt(φ_s · rate_neutral / (m_eff + K_s)),   m_eff = (Σ w m π)² / Σ (w m π)²  (Kish)
```

- **3PM** = 3PA rate × 3P%. 3P% is padded with 263 attempts toward the cell's 3P% and decays with h = 123 games.
  The SE uses the delta method.
- **OREB / DREB** = REB rate × OREB share. The share is padded with 40 rebounds (UNVERIFIED) toward the prior share.
  Rows count only if `reb>0 && oreb+dreb===reb`. **Data defect:** in `daily.json` (2026-12-07), 0 of 2,628 rows with
  reb>0 have a consistent split (oreb=dreb=0), so the share falls back to the league value 2.3/8.8 = 0.261 (DARKO table).
  OREB and DREB outputs are therefore REB × constant and are **not validated**.
- **Pace.** Team-game possessions = Σ(FGA + 0.44 FTA + TOV − OREB) over listed players, with OREB = 0.26 × misses
  when the split is missing, scaled by teamPts / Σpts for roster coverage (games with coverage < 0.6 are dropped).
  Each team's own pace and its opponents' pace are padded by 11 games. Fixture league pace is 101.7 from 261 team-games.
- **Priors** pool pace-neutral minutes across the fixture's players. A cell needs ≥ 400 minutes (UNVERIFIED), else it
  falls back to the position group, then the league.
- **φ (overdispersion)** is a Pearson estimate from the context's data and is leak-free when `before` is set.
  Fixture values: PTS 2.17, FTA 1.99, others ≈ 1.

## 3. Tuning (rolling out-of-sample)

Targets: 31 dates (2026-11-05 to 2026-12-06), 1,874 player-games, players with ≥3 prior games. Rates use only games
strictly before date D (`buildContext(daily, {before: D})`). Predicted count = rate × **actual** minutes, so this
isolates rate error from minutes error. Grid h ∈ {2, 4, 8, 13, 24, 46, 90, ∞}.
**Rule:** keep DARKO's h unless the best grid value beats it by more than one paired SE. This season has ≤25 games
per player, while DARKO's fit spans 30 seasons.

| stat | DARKO h | best grid h | MSE(DARKO) − MSE(best) ± SE | **chosen h** | MSE (counts²) |
|---|---|---|---|---|---|
| PTS | 31 | 13 | 0.028 ± 0.036 | **31** | 24.20 |
| REB | 46 | 46 | 0 | **46** | 4.69 |
| AST | 24 | 13 | 0.002 ± 0.004 | **24** | 2.905 |
| STL | 75 | 13 | 0.000 ± 0.002 | **75** | 0.842 |
| BLK | 41 | 13 | 0.000 ± 0.002 | **41** | 0.530 |
| TOV | 90 | 13 | 0.002 ± 0.003 | **90** | 1.298 |
| 3PA (via 3PM) | 13 | 46 | 0.002 ± 0.002 | **13** | 1.325 |
| FGA | 17 | 24 | 0.000 ± 0.005 | **17** | 7.150 |
| FTA | 31 | 8 | **0.019 ± 0.016** | **8** | 4.295 |
| 3P% | 123 | not tunable (≤25 games) | — | 123 | — |
| OREB/DREB share | 54 | no valid rows | — | 54 | — |

The MSE curves are flat from h ≈ 8 to ∞ for every stat. One season cannot separate DARKO's half-lives from no decay,
so they are kept as sourced priors. Only FTA showed a short-memory gain, and it is marginal (1.2 SE). Re-test it on a
second season before trusting it.

**Hot-hand check** (`hotHandDiagnostic`): pooled slope of the next game's per-minute deviation on the last-3-game deviation
from the shrunk rate, n = 1,400 player-games with ≥10 min: PTS 0.005 ± 0.053, REB −0.025 ± 0.053, AST 0.023 ± 0.053,
FGA 0.066 ± 0.052, 3PM 0.008 ± 0.048. No detectable game-level momentum, which agrees with the regression reading.

## 4. Comparison with v1 (`core/engine/players.js` playerRates)

Same rows, same actual minutes. v1 uses pace factor 1 because it has no opponent input. Paired MSE difference v2 − v1 (negative = v2 better):

| stat | v1 MSE | v2 MSE | diff ± SE |
|---|---|---|---|
| PTS | 26.54 | 24.20 | −2.34 ± 0.51 |
| REB | 5.50 | 4.69 | −0.81 ± 0.15 |
| AST | 3.58 | 2.905 | −0.68 ± 0.12 |
| 3PM | 1.45 | 1.325 | −0.125 ± 0.023 |

v1 has no STL/BLK/TOV/FGA/FTA/OREB/DREB rates. Most of the gain comes from shrinking toward a role/position prior per
minute; v1 shrinks toward fixed league per-36 values with padding not tied to minutes.
Ablations (v2 − variant MSE): the pace adjustment helps PTS by −0.066 ± 0.063, REB −0.023 ± 0.010 and FGA −0.071 ± 0.025.
The role/position prior vs a league prior is −0.06 ± 0.10 for PTS and −0.053 ± 0.025 for FTA, about 0 elsewhere.
Small effects, mostly within 2 SE.
**Calibration:** the nominal 90% count interval (φ·μ + (SE·min)²) covered 92–96% of outcomes, so it is slightly
conservative. STL and BLK covered 92%.

## 5. Limitations

- One partial season, 12 teams, 212 players. Half-lives > 13 games are indistinguishable here.
- OREB/DREB are untestable until the adapter fills the box-score split; see the defect above.
- Only pace is opponent-adjusted. Opponent positional defense (DvP) is a separate module (`v2/dvp.js`).
- Possession estimates come from partial rosters (coverage scaling). There is no age curve and no home/rest adjustment.
- The PTS padding is proxied by DARKO's "shot attempts per 100" (88): UNVERIFIED. Test: fit K_PTS by rolling OOS.
- The FGA→usage, FTA→points and REB→DREB half-life mappings are UNVERIFIED. Test: the `tuneHalfLives` table on ≥2 seasons.
- Prior cell minimum (400 min), role cut-offs (28/18) and OREB-share padding (40) are UNVERIFIED engineering choices.
  Test: grid them in `rollingEvaluate`.

## 6. Proposed output fields

On each `analysis.players[i]`, add `ratesV2`, which is `summarizeRates(playerRatesV2(...))`:
`ratesV2.per36.{PTS,REB,AST,STL,BLK,TOV,3PM,FGA,FTA,OREB,DREB}`, `ratesV2.se36.{…}`, `ratesV2.shrink.{…}`,
`ratesV2.paceFactor`, `ratesV2.role`, `ratesV2.games`. Add a snapshot-level `method.playerRatesV2 = { halfLives: HALF_LIFE_V2,
padding: DARKO_PADDING_POSS, lgPoss, oos: { rows: 1874, dates: 31 } }`.

## 7. Integration note (mechanical)

In `core/engine/index.js`:
1. `import { buildContext, playerRatesV2, summarizeRates } from './v2/player-rates-v2.js';`
2. Once per slate, where `daily` is available: `const prCtx = buildContext(daily);`. If `prCtx.ctx === null`, skip the
   v2 fields; the reason is in `prCtx.reason`.
3. In the per-player map (currently `rates: playerRates(p)`), add
   `const rv2 = playerRatesV2(p, prCtx, { team: team.abbr, opp: oppAbbr });` and `ratesV2: summarizeRates(rv2)`.
4. To feed projections, replace `rates.pts36 * f` in `projectPlayer` with `rv2.stats.PTS.rate * minutes`. Do the same
   for REB/AST, and use `3PM` for fg3m. Drop `paceFactor` there because v2 rates already carry the opponent-pace factor.
   Add `(rv2.stats[s].se * minutes)²` to the band variance in `band()`.
5. Do not use `ratesV2.per36.OREB/DREB` in projections until the box-score split is fixed upstream.
