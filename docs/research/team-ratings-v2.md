# team-ratings-v2: opponent- and home-adjusted team ratings

Module: `core/engine/v2/team-ratings-v2.js` · Tests: `tests/v2-team-ratings-v2.test.mjs` (10 tests) ·
Status: **unbacktested** beyond the in-season leave-future-out check in §6. Nothing here is an "edge".

## 1. State of the art (what others do)

| Method | Idea | Source |
|---|---|---|
| Massey least squares | `margin = r_A − r_B ± h + e`, solved by normal equations with a sum-to-zero constraint; extends to offense/defense (`P_A = O_A − D_B ± h/2`) and optional preseason information. | K. Massey, *Statistical Models Applied to the Rating of Sports Teams*, Bluefield College honors thesis, 1997, https://masseyratings.com/theory/massey97.pdf ; model description https://masseyratings.com/theory/ls.htm |
| SRS (Simple Rating System) | Rating = average margin + strength of schedule, solved as the fixed point of a linear system; ≈ Massey LS. Uses every game equally; sensitive to blowouts. | D. Drinen (2006), via J. Kubatko, "The Simple Rating System", Basketball-Reference blog, 2008-03-10, https://www.basketball-reference.com/blog/indexba52.html?p=39 ; Sports-Reference SRS explainer https://faq.sports-reference.com/portal/en/kb/articles/srs-explainer |
| Ridge / regularised regression | Penalise coefficients toward a prior to cut variance when the design is poorly conditioned; chosen and judged by out-of-sample error. | A. Hoerl & R. Kennard, "Ridge Regression", *Technometrics* 12(1), 1970; J. Sill, "Improved NBA Adjusted +/− Using Regularization and Out-of-Sample Testing", MIT Sloan SAC 2010 (summarised in arXiv 2007.10550) |
| Bayesian / state-space ratings | Team strengths are random effects with a prior (ridge = posterior mode under a Gaussian prior) and may drift over time; predictions carry posterior uncertainty. | D. Harville, "Predictions for NFL games with linear-model methodology", *JASA* 75, 1980; M. Glickman & H. Stern, "A state-space model for National Football League scores", *JASA* 93(441), 1998 |
| Per-possession efficiency | Rate stats per 100 possessions; possessions ≈ FGA − ORB + TOV + 0.44·FTA, both teams have (about) equal possessions. | J. Kubatko, D. Oliver, K. Pelton, D. Rosenbaum, "A Starting Point for Analyzing Basketball Statistics", *JQAS* 3(3), 2007, doi:10.2202/1559-0410.1070 |
| Home advantage | NBA home teams won 55.4% of 2025-26 regular-season games (B-Ref standings); long decline since the 1970s. | Splash Sports summary of Basketball-Reference standings, https://splashsports.com/blog/nba-home-court-advantage-statistics |

## 2. What was implemented and why

1. **Game reconstruction** (`reconstructGames`). For each team, player logs are deduped by (player, date), kept only if
   their (date, opponent) appears in that team's `schedule` (the live fixture has players whose old-team logs are labelled
   with the new team: 22 such logs dropped), and summed into a team box. Score = schedule score (authoritative), else
   `teamPts/oppPts` from logs. A box is "complete" if minutes ≥ 235 and summed points equal the score; only complete boxes
   produce possessions. Both teams' views of the same game (key `date|teamA|teamB`) are merged into one record,
   possessions averaged across sides (equal-possession principle, Kubatko et al. 2007). Neutral site = `venueTeam` is neither team.
   Games with no complete box get possessions from the scoreline: `(ptsH+ptsA)/(2·PPP)`, PPP fit on box games (`possSource:'scoreline'`).
2. **Ridge ratings** (`fitRidgeRatings`): two rows per game (each offense).
   Offensive efficiency `y = 100·pts/poss = μ + off_A − def_B + η·s + ε`, `s = +1` home offense, `−1` away, `0` neutral.
   Net home edge = `2η`. Closed form `β = (XᵀWX + Λ)⁻¹(XᵀWy + Λm)` via a hand-written Cholesky solve.
   `W` = recency weights `0.5^(ageDays/halfLife)`; `m` = preseason prior; `Λ_jj = σ²/τ_j²` (so this is the Gaussian posterior mode).
   Posterior covariance `σ̂²(XᵀWX+Λ)⁻¹`, `σ̂²` = weighted residual variance inflated by `n_eff/(n_eff − tr H)`.
   Because adding `c` to every `off` and every `def` leaves all fits unchanged, ratings are reported **league-centred**
   and SEs come from the centred contrasts (`off_t − mean(off)` etc.), which the data identify.
   A second small ridge fits pace: `poss_g = π + p_H + p_A`.
3. **SRS** (`fitSRS`): unweighted Massey LS on point margin with a fitted home term, centred to sum to zero. Kept as the comparison baseline.
4. **Prediction** (`predictMatchup`): `margin = poss/100 · [(netH − netA) + 2η·s]`, `poss` from the pace ridge.
   `marginSe` = rating uncertainty only; `sdPred = √(marginSe² + marginSd²)` with `marginSd` the residual SD of game
   margins; `winProbHome = Φ(margin/sdPred)`. Also returns `homePts`, `awayPts`, `total`.

Why ridge over SRS: 20–24 games per team is a small sample with an incomplete, unbalanced schedule (teams outside the
fixture are only seen against fixture teams). Shrinkage toward a prior lowers variance, and the per-possession split gives
offense/defense and totals, which SRS cannot. §6 shows SRS overfits badly at this sample size.

## 3. Formulas

- Possessions (one side): `FGA − ORB + TOV + 0.44·FTA`; if logs carry `reb` but no `oreb/dreb` split (true for the whole
  live fixture: `oreb` and `dreb` are 0 for all 2,956 logs), `ORB = orebShare·REB`.
- `ORtg_t = μ̄ + off_t`, `DRtg_t = μ̄ − def_t`, `net_t = off_t + def_t` (pts/100 vs average, neutral court).
- `Var(net_t) = cᵀΣc`, `c` = centred contrast.

## 4. Parameters

| Name | Default | Source |
|---|---|---|
| `ftaCoef` | 0.44 | Kubatko et al. 2007 |
| `hcaPrior` | 1.8 pts/100 (net) | Derived: `Φ⁻¹(0.554)·13 ≈ 1.8` from 55.4% home wins 2025-26 (B-Ref via Splash Sports) and a 13-pt margin SD (the SD is an UNVERIFIED prior) |
| `hcaSd` | 1.5 | UNVERIFIED prior |
| `tauTeam` | 3.0 pts/100 for off and for def | UNVERIFIED prior. Settle: SD of end-of-season ORtg/DRtg across 30 teams, last 5 seasons (Basketball-Reference team ratings) |
| `sigmaObs` | 11 pts/100 (only sets λ; σ̂ is re-estimated: 10.7 on the fixture) | UNVERIFIED prior |
| `halfLifeDays` | 45 | UNVERIFIED prior; sensitivity in §6 shows it barely matters in-season |
| `orebShare` | 0.25 | UNVERIFIED prior. Settle: league OREB/REB from NBA.com team stats |
| `paceTau`, `paceSigma` | 2.5, 5 | UNVERIFIED priors |
| `marginSdPrior` | 13 | UNVERIFIED; used only with < 20 games (fixture estimate: 13.8) |
| preseason prior | 0 (league average) unless `opts.preseason = {ABBR:{net}|{off,def}}` | No prior-season data in the fixture; `ppg/oppg` are current-season and must **not** be used (leak) |

`λ_team = σ²/τ² ≈ 13.4` → the prior is worth ~13 team-games of evidence per coefficient.

## 5. Live fixture results (daily.json, as of 2026-12-07)

216 unique games (263 team-game views, 47 merged), 19 duplicate player logs, 22 foreign logs dropped, 12 incomplete boxes
(scoreline possessions for 8 games), no score conflicts between the two sides of a merged game.
League ORtg 110.4, home edge 1.42 ± 0.95 pts/100, pace 102.6. Top: SA +5.3 (±2.7), BOS +4.4, MEM +3.5; bottom: BKN −3.7, NO −3.6, CHA −3.6.
SRS spreads the same order over twice the range (SA +9.2, CHA −8.5), as expected without shrinkage.
Slate (2026-12-07) predictions vs DraftKings home margin (market = −spread): IND–MIA −0.9 vs +3.5; TOR–CHA +5.3 vs +6.5;
CHI–BKN +3.5 vs +1.5; NO–GS −1.6 vs −2.5. Shown for context only; no injury or rest information enters this model.

## 6. Validation: leave-future-out (walk-forward)

`leaveFutureOut(games)`: for each date D with ≥ 20 earlier games, fit on games dated **< D** only and predict every game on D.
41 dates, 196 predicted games (all involve at least one fixture team). "Warm" = both teams had ≥ 5 prior games (115 games).

| Model | MAE | RMSE | Straight-up | Warm MAE | Warm RMSE | Warm SU |
|---|---|---|---|---|---|---|
| Ridge (default, HL 45 d) | **11.51** | **14.50** | 61.7% | **10.98** | **14.19** | 59.1% |
| Ridge, no recency | 11.51 | 14.51 | 60.7% | 11.00 | 14.23 | 59.1% |
| SRS | 14.21 | 18.11 | 60.7% | 12.72 | 16.26 | 58.3% |
| Raw MOV diff + HCA | 13.03 | 16.88 | 63.3% | 12.24 | 15.91 | 59.1% |
| Home edge only | 12.12 | 15.15 | 50.0% | 11.56 | 14.80 | 47.0% |

Ridge Brier (win prob): 0.235 overall, 0.240 warm (coin flip = 0.25).
Sensitivity of ridge RMSE (overall) to `halfLife × tau`: 14.43–14.74 across HL ∈ {15, 45, ∞} days × τ ∈ {2, 3, 4.5}; τ = 4.5
is marginally better on Brier (0.232). Defaults were fixed before this grid and not re-tuned on it (re-tuning on 196 games would be in-sample).

Reading: ridge clearly beats SRS and MOV on error size (≈ 2–3.6 RMSE points) and beats the home-only baseline by ~0.6 RMSE;
straight-up accuracy differences (±3 pts on 196 games, SE ≈ 3.5 pts) are **not** distinguishable. One partial season, 12
teams, no market comparison: this is a sanity check, not a backtest.

## 7. Limitations

- Fixture covers 12 teams; the 18 others are rated only from games against those 12 (larger SEs, selection bias).
- OREB is estimated from total rebounds (no split in the source logs), so possessions carry a share-of-rebounds error.
- The two observations from one game share noise; treated as independent (SEs slightly optimistic).
- Static ratings with recency weights, not a full state-space (Glickman–Stern) drift model; no rest, travel, injuries or lineups.
- No preseason prior is wired in yet (shrinks to league average). A prior from last season's net rating or win totals is the
  natural next step; it should be tested walk-forward across seasons once `engine/` backfill exists.
- Win probability assumes normal margins; no calibration beyond the Brier score above.

## 8. Proposed output fields

Per game, under `analysis.teamRatingsV2`:
```
{ home: { ortg, drtg, net, netSe, offSe, defSe, pace, games },
  away: { …same },
  hca, hcaSe, leagueOrtg, marginSd, asOf, nGames,
  matchup: { margin, marginSe, sdPred, winProbHome, homePts, awayPts, total, poss },
  srs: { home, away, margin },
  label: 'unbacktested beyond in-season leave-future-out' }
```
Slate-level (computed once): `snapshot.teamRatingsV2 = { teams: { ABBR: {...} }, hca, validation: leaveFutureOut(...).overall }`.

## 9. Integration note (mechanical)

1. In `core/snapshot.js` (`buildSnapshot`), once per slate, after `daily` is loaded:
   ```js
   import { teamRatingsV2 } from './engine/v2/team-ratings-v2.js';
   const tr2 = teamRatingsV2(daily, { asOf: daily.date,
     matchups: games.map(g => ({ home: g.home.abbr, away: g.away.abbr, neutral: !!g.neutral })) });
   ```
   Pass `tr2` into each `engineInput(...)` as `input.teamRatingsV2` (or keep it on the snapshot and look up by abbr).
2. In `analyzeGame` (`core/engine/index.js`), read `const m = tr2.matchups.find(x => x.home === H && x.away === A)` and
   `tr2.ratings.teams[H|A]`, and copy into `analysis.teamRatingsV2` with the field names in §8 (`leagueOrtg = tr2.ratings.mu`).
   Do **not** replace the v1 `ratings.results` blend until a multi-season backtest exists; add it alongside.
3. `tr2.ratings === null` (with `tr2.reason`) when there are no completed games: emit `analysis.teamRatingsV2 = null`.
4. Runtime: ~62×62 Cholesky per fit; the full walk-forward (41 fits × 2) runs in well under a second in Node. Do not run
   `leaveFutureOut` in the Worker per request; run it in the build script and store its summary.
