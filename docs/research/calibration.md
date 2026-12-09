# Module `calibration` — forecast evaluation & recalibration

Files: `core/engine/v2/calibration.js`, `tests/v2-calibration.test.mjs` (11 tests), `docs/research/calibration-baseline.json` (real evaluation output).
Status: **the engine is unbacktested.** This module is the measuring instrument; the only thing measured so far is a deliberately simple baseline (season MOV + HCA). Nothing here is an "edge".

## 1. State of the art (what proper evaluation looks like)

- **Proper scoring rules.** Gneiting & Raftery (2007, JASA 102:359–378) — forecasts should be ranked by strictly proper scores (log score, Brier, CRPS, interval score); improper scores (accuracy, MAE of a probability) reward hedging/misreporting. https://doi.org/10.1198/016214506000001437
- **Calibration subject to sharpness.** Gneiting, Balabdaoui & Raftery (2007, JRSS-B 69:243–268): maximise sharpness subject to calibration; diagnose with PIT histograms (Dawid 1984), marginal calibration and interval coverage. https://doi.org/10.1111/j.1467-9868.2007.00587.x
- **Brier decomposition.** Murphy (1973, J. Appl. Meteor. 12:595–600): BS = REL − RES + UNC. With continuous forecasts binned, Stephenson, Coelho & Jolliffe (2008, Wea. Forecasting 23:752–757) add within-bin variance and covariance terms to make it exact.
- **Reliability diagrams with uncertainty.** Bröcker & Smith (2007, Wea. Forecasting 22:651–661) stress sampling uncertainty in reliability diagrams; we use the Wilson (1927, JASA 22:209–212) score interval per bin (good coverage at small n and at 0/n).
- **ECE/MCE.** Naeini, Cooper & Hauskrecht (2015, AAAI); popularised by Guo et al. (2017, ICML "On calibration of modern neural networks"). Binning-dependent and upward-biased at small n — reported alongside the decomposition, never alone.
- **CRPS.** Closed form for a normal: Gneiting, Raftery, Westveld & Goldman (2005, MWR 133:1098–1118). Ensemble/empirical form E|X−y| − ½E|X−X′|: Hersbach (2000, Wea. Forecasting 15:559–570), G&R (2007 eq. 21); "fair" small-ensemble correction: Ferro (2014, QJRMS 140:1917–1923).
- **Discrete outcomes & PIT.** Integer margins violate PIT uniformity; Czado, Gneiting & Held (2009, Biometrics 65:1254–1261) give the non-randomised PIT. We use the mid-PIT ½[F(y−½)+F(y+½)] as a continuity-corrected approximation.
- **Interval score.** G&R (2007 §6.2, eq. 43): IS_α = (u−l) + (2/α)(l−y)₊ + (2/α)(y−u)₊.
- **Recalibration.** Platt scaling (Platt 1999) with the numerically safe targets/Newton fit of Lin, Lin & Weng (2007, Machine Learning 68:267–276); isotonic regression via pool-adjacent-violators (Ayer et al. 1955; Barlow et al. 1972) as a calibration map (Zadrozny & Elkan 2002, KDD); comparison of both in Niculescu-Mizil & Caruana (2005, ICML) — isotonic overfits below ~1,000 calibration points, which our results reproduce.
- **Comparing forecasters.** Diebold & Mariano (1995, JBES 13:253–263) test on loss differentials, with the Harvey, Leybourne & Newbold (1997, IJF 13:281–291) small-sample correction and t(n−1) reference.

## 2. What is implemented (all by hand, zero deps)

| Function | Formula / method |
|---|---|
| `logLoss`, `brierScore` | mean −log p(y) (clipped 1e‑15); mean (p−y)² ; per-item losses returned for DM |
| `brierDecomposition` | REL=Σn_k(p̄_k−ō_k)²/N, RES=Σn_k(ō_k−ō)²/N, UNC=ō(1−ō), WBV=ΣΣ(p−p̄_k)²/N, WBC=(2/N)ΣΣ(p−p̄_k)(y−ō_k); BS = REL−RES+UNC+WBV−WBC (`identityError` ≈ 0, tested to 1e‑12) |
| `reliabilityBins` | uniform or quantile bins; per bin n, p̄, ō, Wilson CI, `insideWilson` |
| `calibrationError` | ECE = Σ(n_k/N)|p̄_k−ō_k|, MCE = max |p̄_k−ō_k| |
| `wilsonInterval` | (p̂+z²/2n)/(1+z²/n) ± z/(1+z²/n)·√(p̂(1−p̂)/n+z²/4n²) |
| `crpsNormal` | σ[z(2Φ(z)−1)+2φ(z)−1/√π] |
| `crpsEmpirical` | E|X−y| − ½E|X−X′| via sorted Σ(2i−n−1)x₍ᵢ₎; `fair` uses n(n−1) |
| `pitNormal`, `pitHistogram` | F(y) or mid-PIT; χ² uniformity test (p via regularised gamma), mean (ideal ½), variance (ideal 1/12) |
| `intervalCoverage` | central normal intervals at 50/80/90/95 %, empirical coverage + Wilson CI, width, interval score |
| `plattFit/Apply` | σ(a·logit(p)+b), Newton + Armijo backtracking, Platt/Lin targets t₊=(N₊+1)/(N₊+2), t₋=1/(N₋+2) |
| `isotonicFit/Apply` | weighted PAV with tie pooling; piecewise-linear between block ends, flat beyond |
| `dieboldMariano` | d=L_A−L_B; long-run var with lags < h (or Bartlett/Newey–West with `maxLag`); HLN factor √((n+1−2h+h(h−1)/n)/n); t(n−1) |
| `evaluateBinary` | bundle: log loss, Brier, skill vs in-sample climatology, decomposition, ECE/MCE, reliability |
| `reconstructGames`, `rollingBaseline`, `rollingRecalibration`, `runBaselineEvaluation` | real evaluation pipeline below |

Special functions (erfc, Φ⁻¹ Acklam + Halley step, lgamma Lanczos, incomplete beta/gamma) follow Numerical Recipes 3e §6; tested against textbook values.

## 3. The real evaluation (`docs/research/calibration-baseline.json`)

**Data.** `tests/fixtures/live/daily.json` (as of 2026‑12‑07, season 2027). Only 12 teams carry schedules; deduplicating by date|home|away gives **216 unique completed games** (2026‑10‑20 → 2026‑12‑06, 0 score conflicts, 47 games with both teams tracked). The other 18 teams are only seen against these 12 → ratings for them are selection-biased and thin.

**Baseline (strictly rolling by date; same-day results never leak — tested).**
- rating_T = Σ(margin − HCA·side)/(n_T + k), side=+1 home/−1 away. A per-game point-differential proxy for net rating (schedules have no possessions).
- μ_home = HCA + rating_home − rating_away; σ² = (k_σσ₀² + Σ past residual²)/(k_σ + m); P(home) = Φ(μ/σ).
- Forecast only when both teams have ≥ 3 prior games → **154 forecasts**, 62 cold-start skips.

**Parameters and sources**
| param | value | source / status |
|---|---|---|
| HCA | 2.0 pts | recent-era league HCA ≈1.7–2.1: Vertize Sports (NBA.com logs, 1.96 avg 2021‑22→2025‑26) https://vertizesports.com/blog/nba-home-court-advantage ; Boyd's Bets (closing lines, 2.1) https://www.boydsbets.com/nba-home-court-advantage/ — secondary sources, not peer-reviewed |
| σ₀ | 13.69 pts | NBAAnalytic pre-game model scatter https://nbaanalytic.com/articles/win-probability-models.html — **UNVERIFIED prior** for 2026‑27; settled by the realised residual SD (15.68 here) |
| k_σ | 20 games | **UNVERIFIED prior**; settle by DM on CRPS across k_σ grid on a full season |
| k (shrink) | 0 (raw) and 5 (shrunk variant) | **UNVERIFIED prior**; compared by DM below |
| minGames | 3 | **UNVERIFIED**; cold-start policy |
| recal minTrain | 40 forecasts | **UNVERIFIED**; expanding window, refit each date on earlier forecasts only |

**Results (n=154 unless stated)**
- Raw baseline: log loss **0.671**, Brier **0.2326**, accuracy 63.6 %, Brier skill vs (oracle) climatology +6.8 %. Decomposition: REL 0.0109, RES 0.0279, UNC 0.2496 (base rate 0.519). ECE 0.073 (10 uniform bins), MCE 0.317 (a sparse bin).
- Shrunk (k=5): log loss 0.646, Brier 0.2264. DM raw−shrunk: Brier p=0.27, log p=0.17 → **shrunk better but not significant**.
- Out-of-sample climatology (running home-win rate): log 0.699, Brier 0.2530. DM raw vs climatology: Brier p=0.25, log p=0.54 → **the baseline is not distinguishable from "home team wins ~52 %" at this n.**
- Recalibration (111 games after ≥40 training forecasts): raw 0.716/0.2522 → Platt 0.688/0.2453 (DM log p=0.18; fitted slope a≈0.52 on all data ⇒ raw baseline is **over-confident**, consistent with σ too small and raw MOV too noisy early-season); isotonic 0.916/0.2768 — significantly **worse** (Brier p=0.004): PAV overfits small samples (cf. Niculescu-Mizil & Caruana 2005).
- Margin distribution: residual mean +0.57, SD 15.68, RMSE 15.64, MAE 12.20; mean σ used 15.99. CRPS (normal) 8.81 pts; empirical-residual CRPS 8.64 vs normal 8.67 on the same 129 games (DM p=0.56). PIT χ²(9) p=0.57, PIT variance 0.079 (≈1/12). Coverage 50/80/90/95 % → 50.6/80.5/89.6/94.2 %, all inside Wilson CIs. **The margin distribution is well calibrated; it is just not sharp.**

Regenerate: `node --input-type=module -e 'import fs from "node:fs";import {runBaselineEvaluation as r} from "./core/engine/v2/calibration.js";fs.writeFileSync("docs/research/calibration-baseline.json",JSON.stringify(r(JSON.parse(fs.readFileSync("tests/fixtures/live/daily.json","utf8"))),null,1))'` (the stored file additionally has `references` and `generatedBy` keys).

## 4. Limitations

- n=154, one partial season, 12 tracked teams; every comparison above has wide CIs. DM assumes the loss-differential series is covariance-stationary; same-date games share information (h=1, no HAC by default; `maxLag` available).
- MOV is a proxy for net rating; no opponent adjustment (SRS-style) and no possessions.
- ECE/MCE depend on binning; quantile-bin variant also stored (`rawQuantileBins`).
- Mid-PIT is an approximation for integer margins; χ² p-values assume independent PITs.
- Engine v1 (`analyzeGame`) forecasts are **not** evaluated: daily.json has no archived pre-game engine outputs. Doing so needs a stored history of snapshots (proposal below).

## 5. Integration (how it plugs into `analyzeGame` / snapshot)

Runtime cost is trivial (pure functions, no I/O). Proposed snapshot fields (top level, `snapshot.calibration`):

```
calibration: {
  label: "unbacktested",                       // until engine v1 itself is scored
  baseline: { n, logLoss, brier, brierSkillOOS, ece, crps, coverage90, asOf },  // from runBaselineEvaluation
  recalMap: { method: "platt", a, b, nTrain } | null,                          // only if DM shows improvement
}
analysis.winProb.raw / analysis.winProb.calibrated   // per game
analysis.margin.pit                                  // after the game, for scoring archives
```

### Integration note (mechanical)
1. In `scripts/` build step (not in the Worker), after `daily.json` is loaded: `import { runBaselineEvaluation } from '../core/engine/v2/calibration.js'`; `const ev = runBaselineEvaluation(daily)`; if `ev.ok`, copy `{n: ev.data.forecastable, logLoss: ev.binary.raw.logLoss, brier: ev.binary.raw.brier, brierSkillOOS: 1 - ev.binary.raw.brier/ev.binary.climatologyOOS.brier, ece: ev.binary.raw.calibration.ece, crps: ev.margin.crpsNormalMean, coverage90: ev.margin.coverage.levels[2].empirical, asOf: ev.data.asOf}` into `snapshot.calibration.baseline`.
2. Archive each game's pre-game `{gameId, pHome, mu, sigma}` from `analyzeGame` into the snapshot history; once ≥100 archived games have results, call `plattFit(pHomes, outcomes)` and gate on `dieboldMariano(plattLoss, rawLoss).pValue < 0.05` before writing `snapshot.calibration.recalMap`; apply with `plattApply` to fill `analysis.winProb.calibrated`. Do **not** use isotonic until n ≳ 1,000.
3. Keep `label: "unbacktested"` until step 2 has run on engine v1 outputs.
