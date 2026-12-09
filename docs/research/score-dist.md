# score-dist — calibrated joint distribution of NBA final scores

Module: `core/engine/v2/score-dist.js` · Tests: `tests/v2-score-dist.test.mjs` (`node --test tests/v2-score-dist.test.mjs`, 10/10 pass).
Status: **unbacktested**. Parameters are literature/market priors plus a single fixture-season check. Nothing here is an edge.

## 1. State of the art

| Topic | Finding | Source |
|---|---|---|
| Margin is ~normal around expectation | 493 NBA games 1991-92: per-quarter margin SD ≈ 7.5, final SD 13.18; Brownian model, σ = 15.82 (drift 4.87); variance ∝ elapsed time | Stern (1994) JASA 89:1128-1134, doi:10.1080/01621459.1994.10476851 ([pdf](https://faculty.chicagobooth.edu/nicholas.polson/teaching/41900/stern-sports.pdf)) |
| Heavier-than-normal tails | Rosenfeld (2012) replaces normal by logistic (cited in Polson & Stern 2015) | [Polson & Stern, JQAS 2015](https://escholarship.org/content/qt8fq0v7hb/qt8fq0v7hb.pdf) |
| Residuals ~normal, discreteness noted | Paired-comparison model; Harville (2003) suggests discreteness correction | [Manner 2016, JQAS](https://static.uni-graz.at/fileadmin/_Persoenliche_Webseite/manner_hans/Publikationen/NBA_revision2.pdf) |
| Bivariate normal of the two scores | Bivariate-normal mean regression for NBA scores | Song/Shi-type models, [Comm. Stat. 2020](https://www.tandfonline.com/doi/full/10.1080/03610918.2018.1520878) |
| Margin vs closing spread | 2025-26, 969 games (DraftKings close): mean abs miss **11.1** (margin), **14.6** (total) | [nbabettingatlas.com](https://nbabettingatlas.com/news/how-to-read-nba-odds) |
| | 2020-24, 6,341 games: closing-spread MAE ≈ 10.8 | [nebulainsights.net](https://nebulainsights.net/blog/nba-research.html) |
| | ≈ 12 pts "SD about the spread" (back-of-envelope from FGA binomial variance) | [Winston 2018](https://waynewinston.com/wordpress/p_2333) |
| | 1985-94 actual home margin SD 13.06 | Gandar et al., J. Finance 53(1) 1998 |
| OT frequency | 5.9 % of 35,546 games 1996-2026; 5.0 % last five seasons; 4.4 % in 2025-26; OT rate correlates −0.75 with season margin SD | [Vertize Sports](https://vertizesports.com/blog/nba-overtime-games) |
| | ≈17 % of OT games need a 2nd OT (RotoGrinders 2013-16) | via [NBAstuffer](https://www.nbastuffer.com/nba-overtime-rules-length-fouls-timeouts) |
| Tie spike / key numbers | 1997-2009: 6.26 % tied; independent-normal would give 2.29 %; a tie is more likely than a 2-pt finish and >2× a 1-pt finish — end-game strategy pulls close games to ties | [Cheap Talk (Ely & Hinnosaar 2009)](https://cheaptalk.org/2009/06/10/the-overtime-spike-in-nba-basketball) |
| Margin–total correlation | No peer-reviewed NBA estimate found. Practitioner claims ("covers come with high scoring") are unquantified | [bettingonline.org](https://www.bettingonline.org/sports/basketball/nba-same-game-parlays) |

Under normality SD = MAE·√(π/2) = 1.2533·MAE → margin 13.9 (2025-26) / 13.5 (2020-24); total 18.3. Heavy tails make SD/MAE larger, so these are lower bounds.

## 2. Method implemented

1. **Regulation**: M = H−A, T = H+A ~ BVN(μM, μT, σM·s, σT_reg·s, ρ), s = √(poss/refPoss). Mapped to (H, A):
   Var H = (σT²+σM²+2ρσMσT)/4, Var A = (σT²+σM²−2ρσMσT)/4, Cov = (σT²−σM²)/4. Discretised on the integer lattice (2×2 Gauss–Legendre per unit cell, renormalised).
2. **σT_reg**: `sdTotal` is a final-total SD (OT included), so OT mixture variance p(1−p)(μT·5/48)² + p·σT²·5/48 (p = otTarget) is removed before step 1.
3. **Tie pull (discreteness/OT correction)**: fraction κ of mass at |M| ∈ {1,2,3} moves to a tie, the trailing team scoring the tying points (total + |M|). κ is **solved** by bisection so that the tie rate averaged over μM ~ N(2, 6.5²) equals `otTarget` = 5.0 %. With defaults κ ≈ 0.154 (plain discretised normal gives 2.6 %).
4. **Overtime**: each tied cell is convolved with a 5-min increment lattice from the same model with Brownian scaling (mean ×5/48, SD ×√(5/48), Stern 1994), same κ inside OT, up to 4 OTs; residual mass (~1e-5) is split by OT win probability.
5. Output is an exact PMF over (home, away) → exact P(cover/push/lose), P(over/push/under) for any half or integer line, team totals, joint cover×over quadrants, quantiles, key-number table. ~100 ms per game in Node.

Line convention (same as v1/snapshot): home spread `line`, home covers iff (H−A)+line > 0, push iff = 0.

## 3. Parameters

| Param | Value | Source / status |
|---|---|---|
| sdMargin | 13.7 | MAE 11.1 (2025-26) and 10.8 (2020-24) × √(π/2), midpoint |
| sdTotal | 18.3 | MAE 14.6 (2025-26) × √(π/2) |
| rho (home orientation) | 0.0 | UNVERIFIED prior (symmetry). Settled by `validateSeason().fit.corrResid` on closing-line residuals |
| rhoFav | 0.0 | UNVERIFIED prior. Test: corr(fav margin − spread, total − closing total) on backfill |
| refPoss | 99 | UNVERIFIED prior, v1 parity. Test: regress |residual| on pace |
| otTarget | 0.050 | Vertize, last five seasons |
| spreadSd | 6.5 | UNVERIFIED prior. Test: SD of closing spreads in backfill |
| pullMax | 3 | Cheap Talk shape (UNVERIFIED as exact cut-off) |
| otRate | 1.0 | UNVERIFIED prior. Test: OT pts/min ÷ regulation pts/min |

## 4. Validation on this season's reconstructed games (fixture `daily.json`, 2026-10-20 → 2026-12-06)

216 unique games (30 teams) rebuilt from team schedules; OT flagged from summed player minutes (240 + 25k, Vertize method), known for 204 games. **No closing lines exist in the fixtures**, so "expected" is a ridge ratings fit (margin = hca + r_h − r_a; total = μ + t_h + t_a, λ = 2), in-sample with df correction and strictly walk-forward.

| Statistic | Value |
|---|---|
| Raw margin SD / total SD | 15.46 / 19.80 (mean total 226.5, mean margin +1.02) |
| Raw corr(M, T) | +0.018 |
| Ratings-fit residual SD margin / total (df-corrected) | 14.12 / 18.79 (fitted HCA 1.43) |
| Residual corr (home / favourite orientation) | −0.034 / +0.008 |
| Walk-forward (n = 134) residual SD margin / total | 14.76 / 20.81; MAE 11.35 / 16.83 |
| Walk-forward residual corr (home / fav) | −0.016 / −0.016 |
| OT rate | 13 / 204 = 6.4 % (95 % CI ≈ 3.4–10.6 %) |
| P(|M| = 1, 2, 3) | 4.6 %, 2.3 %, 5.1 % (model even game: 5.9, 5.8, 5.6 %) |

Reading: ratings residuals are *upper bounds* on line residuals (a ratings proxy is worse than a closing line); 14.1 vs the 13.7 default and 18.8 vs 18.3 are consistent. ρ ≈ 0 in both orientations (SE ≈ 0.07–0.09) — no evidence for a non-zero prior. The observed dip at |M| = 2 matches the Cheap-Talk shape that the single-κ pull does not reproduce (sample is tiny).

## 5. Comparison with v1 `core/engine/sim.js`

| | v1 sim.js | v2 score-dist |
|---|---|---|
| Engine | 10k Monte Carlo draws (MC SE ≈ 0.5 pp) | exact lattice PMF, no MC noise |
| σM / σT at ref pace | 12.5 / 18.0 (marked "to verify") | 13.7 / 18.3 (market-MAE derived) |
| ρ(M,T) | 0 | 0 default, configurable, favourite-oriented option |
| Tie mechanism | TIE_PULL 0.14 hand-set, moves leader **down** (total falls) | κ solved to OT target, trailing team scores (total rises) |
| OT | margin SD 4.0, total SD 3.0, rounding per team | Brownian-scaled (≈4.4 / ≈5.6), full lattice, repeated OT |
| Pushes | not reported (`>` only, push counted as loss) | win/push/lose and no-push probability |
| Team totals, joint quadrants, ladder | no | yes |

On the four live fixture games (same pts/poss as v1): wp within 1.2 pp; pOT 5.1–5.6 % vs v1 5.1–6.0 %; final-margin SD 13.6–14.1 vs v1 12.4–12.9. Cover/over differ more (e.g. IND −3.5: v1 0.505 vs v2 0.464) because v1 prices lines off the **market-blended** mean (margin 3.3) while the call above used model pts (margin 1.7); with the same mean the gap is the σ change and v1 counting pushes as losses.

## 6. Limitations

- Normal core: no heavy tails (Rosenfeld 2012), no blowout-driven variance; heteroscedasticity by matchup (Manner 2016) not modelled.
- Single κ cannot reproduce the 2-pt dip; a per-margin pull vector needs ≥ 3 seasons of margins.
- σ's are derived from MAE under normality, not fitted on closing-line residuals; validation uses a ratings proxy.
- OT increments assume regulation scoring rate (`otRate` 1.0 unverified).

## 7. Proposed output fields

`analysis.scoreDist = { ok, version, params{sdMargin,sdTotal,rho,kappa,paceScale,meanMargin,meanTotal,otTarget}, wpHome, pOT, p2OT, cover{line,win,push,lose,pNoPush}, over{line,side,over,push,under,pNoPush}, teamTotals{home,away}, joint{coverOver,coverUnder,loseOver,loseUnder,anyPush}, ladder{spreads[],totals[]}, quantiles{margin,total,home,away:{mean,sd,q{p5..p95}}}, keyNumbers[{k,pAbs,pHomeBy,pAwayBy}], corrMT }`.

## 8. Integration note (mechanical)

In `core/engine/index.js` `analyzeGame`, after the headline margin/total blend is computed:

```js
import { scoreDist } from './v2/score-dist.js';
// headlineMargin / headlineTotal = the blended means already used for analysis.margin.mean / analysis.total.mean
const sd = scoreDist({ margin: headlineMargin, total: headlineTotal, poss,
  spreadLine: market?.spreadHome ?? null, totalLine: market?.total ?? null,
  homeTotalLine: market?.teamTotalHome, awayTotalLine: market?.teamTotalAway });
analysis.scoreDist = sd;                       // { ok:false, reason } on gaps — never throws
if (sd.ok) { analysis.cover.pHomeExact = sd.cover?.pNoPush ?? null; analysis.cover.pPush = sd.cover?.push ?? null;
             analysis.over.pExact = sd.over?.pNoPush ?? null; analysis.pOTExact = sd.pOT; }
```

Keep `sim.js` for scenario draws until a backfill compares Brier/log-loss of `cover.pNoPush` vs v1 on closing lines. Re-calibrate `sdMargin`, `sdTotal`, `rho` from `validateSeason`-style residuals against closing lines once `engine/backfill` has them.
