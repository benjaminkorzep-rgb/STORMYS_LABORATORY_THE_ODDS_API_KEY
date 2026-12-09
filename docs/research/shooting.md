# Shooting: stabilization, empirical-Bayes estimates, 3P luck (`core/engine/v2/shooting.js`)

Status: **UNBACKTESTED.** Nothing here is an edge. Published padding numbers are taken from their sources; every other constant is labelled `UNVERIFIED prior` and names the test that would settle it.

## 1. State of the art

| Work | Method | Result used here |
|---|---|---|
| Blackport 2014, [FanSided/Nylon Calculus](https://fansided.com/2014/08/29/long-take-three-point-shooting-stabilize/) | KR-21 split-half reliability across 7 seasons of NBA.com data | 3P% reaches reliability **0.7 at ~750 3PA** |
| Medvedovsky 2020, [kmedved.com](https://kmedved.com/2020/08/06/nba-stabilization-rates-and-the-padding-approach) | "Padding" method: add X league-average attempts; X fit by differential evolution to predict rest-of-season (2001+, ~750K rows) | 3P% X = **242**; FG% 105, 2P% 150 (as quoted in the 2026 update) |
| Medvedovsky, [DARKO update 2026-11-17](https://www.darko.app/research/stabilization-rates-and-the-padding-approach) | Same, refit on 2000-01..2025-26, padding toward each season's league mean; adds teams | Players: **3P% 263 3PA, FT% 26 FTA, 2P% 128 2PA, FG% 92 FGA**, 3PA/100 38 poss. Teams: **3P% 1,711 3PA, opp 3P% 9,010 opp 3PA (~3 seasons, "mostly luck")**, FT% 473, 2P% 1,705, opp 2P% 1,786 |
| Narsu 2017, [Nylon Calculus](https://fansided.com/2017/12/21/nylon-calculus-team-stats-noise-stabilization-thunder) | Games until R² > 0.5 with end-of-season value | Team 3P% 26 games, TS% 12, FT% 16; **opp 3P% 33 games (slowest)** |
| Pomeroy, [kenpom blog](https://kenpom.com/blog/how-defense-works-an-investigation) / [The Athletic 2018](https://www.nytimes.com/athletic/720048/2018/12/18/kenpom-shooting-and-defending-the-3-is-random-business-i-e-relax-its-early) | NCAA: defense controls 3PA volume, not 3P% | Motivates luck = opp 3P% − expected |
| Daly-Grafstein & Bornn 2018, [arXiv:1808.04871](https://arxiv.org/pdf/1808.04871) | Rao-Blackwellized FG% from tracking; shrunk estimators win for 3P/2P/FT/TS | Shrinkage beats raw (we confirm on fixtures) |
| Ward 2022, [blog](http://optimumsportsperformance.com/blog/bayes-adjusted-3-point/); Berger 2021 (draft 3P EB) | Beta-binomial empirical Bayes (method of moments) | Implementation pattern |

**Reconciling 750 vs 263.** Under a beta-binomial with concentration K, reliability of n attempts is n/(n+K) (Spearman-Brown on single attempts), and the padding X *is* K. So "stabilization at reliability 0.5" = K attempts. Blackport's KR-21 = 0.7 at 750 implies K = 750·0.3/0.7 ≈ **321** at r = 0.5 — same order as 242–263. (Derivation, not a published figure.) Blackport also used the "r=0.7 ⇒ r²≈0.5" convention, which explains most of the gap.

**TS%:** no published attempt-based padding found → `UNVERIFIED prior`; we use the fixture method-of-moments fit (K≈94 TSA on this season) and also a **composite TS** built from shrunk 2P/3P/FT components at the player's attempt mix. Settle with `reliabilityCurve(daily,'ts')` on multi-season logs.

## 2. Method implemented

1. **Priors from fixtures** (`fitPriors`): pooled league means for 3P/FT/2P/TS from all player logs (before `asOf`); position means (G/F/C) shrunk to league with K = that stat's player padding; for 3P only, position×role means (role = 3PA per 36: <1.5 nonShooter, <5 role, ≥5 volume — `UNVERIFIED prior`, cutoffs and ROLE_POOL_K = 400) shrunk to the position mean. Concentration K = published padding; fixture MoM fit (`fitBetaBinomial`: τ² = [Σnᵢ(rᵢ−μ)² − (N−1)μ(1−μ)] / (Σn − Σn²/Σn), K = μ(1−μ)/τ² − 1) reported alongside.
2. **Player estimate** (`playerShooting`): posterior Beta(μK + m, (1−μ)K + a − m); mean, sd, 90% credible interval (exact beta quantile), weight n/(n+K). 3PA/min padded with 38 poss ≈ 18.3 min of position rate (DARKO 3PA/100 padding ÷ 99.8/48 poss per min).
3. **Per-game 3PM** (`expected3PM`): 3PA ~ negative binomial with mean rate·minutes, variance mean + (rate·sd_min)² (sd_min default 0.2·minutes, `UNVERIFIED prior`); 3PM|3PA ~ BetaBinomial(3PA, a, b) (carries 3P% uncertainty). Exact mixture pmf, mean, sd, p10/p50/p90, P(over 0.5…3.5).
4. **Team 3P luck** (`teamThreeLuck`): from player logs, per team-game own and opponent sides; a side is kept only if summed player points match the schedule score within max(3, 3%). Expected opp 3P% two ways: league mean, and **shooter-adjusted** Σ(shooter EB 3P% × his 3PA)/Σ3PA. `pointsPerGameVsShooters = (actual − expShooter)·opp3PA/g·3`. Forward regression: projected = Beta posterior with K = 9,010 (defense) / 1,711 (offense) → `regressionPtsPerGame = (projected − actual)·3PA/g·3`.
5. **Validation** (`reliabilityCurve`, `splitHalfValidation`).

## 3. Validation on this season (fixture 2026-12-07; 12 teams, 212 players, ≤24 games)

Split-half (odd/even games, rate over first n attempts per half), Pearson r across players:

| Stat | n → r (players) | r=0.5 reached | Published K |
|---|---|---|---|
| FT% | 5→.21 (118), 10→.22, 15→.35, 20→.40 (47), 30→.68 (27), 40→.66 | **~24 FTA** | 26 ✔ consistent |
| 3P% | 10→.18 (130), 20→−.05, 30→.04 (69), 40→−.06 (48) | not reached | 263 (model r(40)=.13) |
| 2P% | 10→.12, 25→.07, 50→.04 (43), 75→.29 (19) | not reached | 128 |
| TS% | 20→.15, 60→.13, 100→.11 (43), 150→.41 (19) | not reached | — |

Six weeks of data cannot resolve K in the hundreds; the curves are consistent with large K (low r at small n) and FT matches the published 26. Out-of-sample (priors fit before 2026-11-12, predict second half, attempt-weighted RMSE): 3P raw .119 / league .077 / EB .077 / EB+role .077; FT raw .102 / league .096 / **EB .084**; 2P raw .095 / league .096 / **EB .086**; TS raw .111 / **league .080** / EB .082. EB beats raw for every stat; role priors add nothing measurable yet.

Example (IND vs MIA): MIA opponents shot .377 on 3s in 5 complete games vs shooter-adjusted .345 → **+3.8 pts/g of bad luck**, regression worth −3.6 opp pts/g. IND offense .326 vs expected .345 (−2.0 pts/g), regression +1.5 pts/g. Haliburton: E[3PM] 2.22 (sd 1.56), P(≥3) .38.

## 4. Limitations
- Fixture holds only 12 teams' current rosters: opponent sides are complete for ~25–35% of games (reported as `coverage`), never imputed. Traded/waived players' shots are missing.
- Shooter-adjusted expectation uses full-season shooter EB (includes the game itself; minor leakage).
- No shot-location/defender-distance data (the real SOTA, e.g. tracking-based xFG); no recency weighting; season-only (no career prior — career priors would sharply improve 3P%).
- Team 3PM sd sums players as independent (understated). Minutes default = last-5 mean; integrator should pass v1 minutes.

## 5. Proposed output fields (`analysis.shooting`)
`analysis.shooting.{home,away}.luck.defense.{actual,expectedShooterAdj,luckVsShooters,pointsPerGameVsShooters,regressionPtsPerGame,coverage}`, same for `.offense`; `.expected3PM`, `.expected3PMSd`; `.players[] {id,name,minutes,fg3pct,fg3pctCi90,exp3PA,mean,sd,p10,p50,p90,pOver}`; `analysis.shooting.status = 'UNBACKTESTED'`.

## 6. Integration note (mechanical)
In `core/engine/index.js` `analyzeGame`, after minutes are solved (`mH`, `mA`):
```js
import { shootingForGame, fitPriors } from './v2/shooting.js';
// once per slate (cache): const shootPriors = fitPriors(input.daily);
out.shooting = shootingForGame(input.daily, home.abbr, away.abbr, { priors: shootPriors, minutes: { ...mH, ...mA } });
```
`mH/mA` must map player id → projected minutes (expected minutes, not scenario). Pass `asOf: slateDate` for walk-forward backtests. Optional market use (after backtest only): add `regressionPtsPerGame` of each defense to the opponent's projected points as a small prior term.

Tests: `node --test tests/v2-shooting.test.mjs` (10 tests).
