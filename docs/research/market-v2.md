# market-v2: no-vig math, consensus, team totals, spread/ML consistency, movement, CLV

Module: `core/engine/v2/market-v2.js`. Tests: `node --test tests/v2-market-v2.test.mjs`.
Status: **unbacktested**. Nothing here is an edge. Every constant without a source is marked `UNVERIFIED prior`.

## 1. State of the art (with citations)

### 1.1 No-vig (margin removal) methods, two-way moneyline
Write q_H, q_A for the implied probabilities including vig, B = q_H + q_A, and hold h = B − 1.

| Method | Formula for fair p_H | Source |
|---|---|---|
| Multiplicative (basic normalisation) | q_H / B | Štrumbelj 2014, IJF 30(4) (as summarised in Koning & Zijm 2022, Ann. Oper. Res., doi 10.1007/s10479-022-04722-3) |
| Additive | q_H − h/2 | Clarke, Kovalchik & Ingram 2017, "Adjusting bookmaker's odds to allow for overround", Am. J. Sports Sci. (https://pdfs.semanticscholar.org/713d/3cb2e10dec3183ea5feced45bb11097fe702.pdf) |
| Power | q_H^k, with k solved so q_H^k + q_A^k = 1 | Clarke et al. 2017 |
| Shin | (√(z² + 4(1−z)q_H²/B) − z) / (2(1−z)), with z solved so the probabilities sum to 1 | Shin 1993 (Econ. J.); Jullien & Salanié 1994 form. For two outcomes it equals additive: Clarke et al. 2017, appendix |
| Odds-ratio | q_H / (OR + q_H − OR·q_H), with OR solved so the probabilities sum to 1 | Cheung (2015), via R package `implied` (https://cran.r-project.org/web/packages/implied/vignettes/introduction.html) |
| Worst case | lower bound 1 − q_A (the whole margin charged to your side), or the minimum across the methods | "Worst Case devig", Outlier (https://help.outlier.bet/en/articles/8208129-how-to-devig-odds-comparing-the-methods) |

**Which method is best calibrated for NBA moneylines?** There is no peer-reviewed NBA-specific comparison that I could find.
- Štrumbelj 2014 found Shin better than basic normalisation in general. Clarke et al. 2017 found power at least as good as Shin on racing data.
- On two-way markets, Shin and additive are the same method.
- The most relevant evidence is a large non-peer-reviewed analysis (vigged.com/learn/de-vig-methods). On 71.5k US-league retail closing moneylines, multiplicative beat power and additive. NBA (18.9k games) carried most of that result: multiplicative beat power by 0.64 millinats per market [0.05, 1.20]. The analysis attributes this to the retail book (Bet365 and Pinnacle fitted different shapes on the same matches), not to the sport.
- The fixture's provider is DraftKings, a retail book. **Default: multiplicative.** Every method is still reported, along with the spread across methods as a model-uncertainty band.
- To settle the choice: log-loss of each method on our own NBA closing lines and results (the `engine/backtest` harness).

### 1.2 Converting a spread to a win probability
- **Stern 1991** (Am. Stat. 45:179) showed NFL margin minus spread is about N(0, σ). Applied to the NBA: P(home win) = Φ(−spreadHome/σ). Stern 1994 (JASA 89:1128) fitted a Brownian-motion model to 493 NBA games (final-margin SD 13.18, without conditioning on the spread).
- **σ = 11.85** is the RMSE of the closing spread against the final margin, NBA 2012-13 to 2016-17 (ACM, doi 10.1145/3588155.3588169). It is consistent with the 7–7.5-point band of the empirical table below (72.7% implies σ ≈ 12.0). v1 uses 12.5 (unsourced).
- **Empirical table:** favourite win rate by closing-spread band, NBA 2018-19 to 2025-26, 9,455 games (https://predictionengine.app/learn/nba-spread-win-probability, a secondary source). The code interpolates linearly between band midpoints and falls back to the normal model above 13.75 points. The raw 1–1.5 band (51.3%) is below the normal model (≈54%), so the bins are noisy.
- NBA final margins have no dominant key number: 7, 5, 6 and 8 each land about 6–7% of the time (Boyd's Bets, 27,216 games; Vertize Sports, 35,546 games). This is why a smooth normal model is acceptable, unlike the NFL.

### 1.3 Implied team totals
home = (T − s)/2 and away = (T + s)/2, where s = spreadHome. This is exact algebra from E[H + A] = T and E[H − A] = −s.

### 1.4 Line movement: what it predicts
- **Gandar, Dare, Brown & Zuber 1998** (J. Finance 53:385), NBA: moves from open to close improve forecast accuracy, and their size is proportional to the bias in the opening line. This is read as evidence of informed traders.
- **Krieger & Fodor 2013** (J. Econ. Bus. 68:70), college basketball: teams the line moved toward covered the *opening* line 54.7% of the time, but only about 50% of the *closing* line. Following a move does not beat the close.
- **Moskowitz** (J. Finance 2021, "Asset Pricing and Sports Betting"): momentum from open to close, partly a delayed overreaction.
- **Simon 2024** (Mgmt Sci, doi 10.1287/mnsc.2022.00456, MLB) and **Simon 2025** (doi 10.1177/15586235251394815, NFL/NBA/NHL): moneyline changes are significantly **negatively autocorrelated**, meaning the book overreacts. The NBA weekend effect: weekday lines improve more in the final hours. Individual NBA prices are "mostly accurate".
- **Reverse line movement:** "Betting with house money" (J. Econ. Finance 2019, doi 10.1007/s12197-019-09479-3) found that following reverse line movement was **not profitable** in college-football totals. Reverse line movement also needs public ticket and handle splits, which we do not have.
- **Steam:** an industry term for sudden synchronised moves across many books. I found no peer-reviewed test of it specifically for the NBA.

### 1.5 Closing-line value (CLV)
- EV of a bet = decimal odds × p_close_fair − 1 (Buchdahl, Pinnacle Betting Resources, 2018 and 2019).
- Kaunitz et al. 2017 (arXiv 1710.02824): consensus closing odds are well calibrated, and beating them made money in football.
- Open Family Office 2026 (football, 98k matches, not peer reviewed): realised return against e^CLV − 1 has slope 1.02 [0.93, 1.12]. The proportional (multiplicative) de-vig left a −0.9% intercept; Shin left −0.4%. There is no NBA replication.

## 2. What was implemented
- **De-vig:** `devig(mlHome, mlAway, {method})` runs all five methods by bisection, plus the worst case, the hold, and the spread across methods.
- **Spread to win probability:** `spreadToWinProb` (normal, σ = 11.85), its inverse `winProbToSpread`, and `spreadToWinProbEmpirical`.
- **Team totals:** `impliedTeamTotals(total, spreadHome)`.
- **Consistency:** `spreadMlConsistency(book)` converts the ML's no-vig probability into an ML-implied spread and compares it with the posted spread. A book is flagged when the gap exceeds **1.5 points** (`UNVERIFIED prior`; to settle, use the 95th percentile of the gap over a season of closes).
- **Consensus:** `consensus(books)` takes the median no-vig P(home), which is robust. It also reports a 1/hold-weighted logit mean (`UNVERIFIED prior`, carried from v1), the median spread and median total, team totals, and dispersion between books.
- **Movement:** `classifyMovement(odds)` reads open → current spread, total and ML. It reports the direction per market, alignment or divergence between markets, materiality, and single-book **jumps** in `history[]`, plus the reversal count. Steam and reverse line movement return `null` with a reason.
  - `UNVERIFIED prior` thresholds: material moves of 1.0 point (spread), 2 percentage points (probability) and 1.5 points (total). A jump is at least 1.0 point or 3 percentage points within 30 minutes or less.
  - To settle: a backtest of whether labelled games show different residuals of the close against the result.
- **CLV:** `closingLineValue({...})` and `spreadClvPoints(...)`.
- **Top level:** `analyzeMarket(odds)` composes everything. It never throws. It also reports two data warnings: when the `details` string disagrees with `spreadHome`, and when the snapshot `noVigHome` differs from the recomputed value.

All formulas were checked against Wolfram Language `FindRoot` for −161/+136, giving: multiplicative .592798, additive/Shin .596565, power .598466 (k = 1.06266), odds-ratio .596730 (OR = 1.08804), worst case .576271, Φ(3.5/11.85) = .616140, implied spread −2.7818. The tests enforce these values.

### Findings on the 2026-12-07 fixture
- Only one book (DraftKings) is present, so consensus equals that single book.
- No book is flagged; the gaps are 0.5–1.1 points, and in 3 of 4 games the ML is slightly cheaper on the home side than the spread.
- **TOR–CHA: `details` says "TOR -5.5" while `spreadHome` is −6.5.** This is an upstream data inconsistency and the module raises it as a warning.
- IND moved from −1.5 to −3.5 (no-vig +8.2 percentage points, aligned between spread and ML), with 4 jumps and 5 reversals in its history.
- `history[]` has no ML prices, only no-vig values, and `open` has ML prices.

## 3. Limitations
- There is a single book, and no Pinnacle or sharp reference, so the "consensus" here is not a market consensus.
- Movement is measured against the *current* line, not the close; `openClv` is labelled accordingly.
- There are no public betting splits, so reverse line movement is impossible. Steam needs multi-book timestamps.
- σ is assumed constant. Boyd's Bets reports a different ATS standard deviation at different spread sizes in the NBA, which is unmodelled.
- The empirical table comes from a secondary source.

## 4. Proposed output fields
`analysis.marketV2 = analyzeMarket(game.odds)` contains:
- `devig.{pHome, method, hold, methods{multiplicative,additive,power,shin,oddsRatio}, spread, worstCase}`
- `consensus.{pHome, pHomeHoldWeighted, pHomeFromSpread, spreadHome, total, teamTotals, bookDispersion, nBooks, books[]}`
- `teamTotals.{home, away, margin}`
- `spreadWinProb.{normal, empirical, sd}`
- `consistency[]`
- `flaggedBooks[]`
- `movement.{label, open, current, delta, direction, agreement, material, path{jumps, reversals}, steam, reverseLineMovement}`
- `openClv.{home, away}`
- `warnings[]`
- `label: 'unbacktested'`

## 5. Integration note (mechanical)
1. In `core/engine/index.js`, add `import { analyzeMarket } from './v2/market-v2.js';`.
2. Inside `analyzeGame(input)`, after the v1 market step, add `const marketV2 = analyzeMarket(input.odds ?? input.market?.odds ?? null);` and attach it as `analysis.marketV2 = marketV2;`. The input key may differ: pass the same object `snapshot.games[i].odds` that normalize.js builds.
3. Optionally replace v1 `spreadToWp`'s σ of 12.5 with `NBA_MARGIN_SD` (11.85), and surface `teamTotals` as `analysis.teamTotals` for the points view.
4. In `docs/contract.md`, document `analysis.marketV2` as optional and additive. Readers must treat a missing value or `available:false` as absent.
5. The snapshot builder should keep `odds.history[]` and, ideally, add per-book `history` with `mlHome`/`mlAway` and `at`, which would enable steam detection.
