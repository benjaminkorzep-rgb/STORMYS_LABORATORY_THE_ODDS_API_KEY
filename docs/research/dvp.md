# DvP: opponent-adjusted, shrunk defense-vs-position (`core/engine/v2/dvp.js`)

Status: **unbacktested in production.** The out-of-sample check below uses one fixture (12 teams, 2026-10-20 to 2026-12-06) and finds **no measurable error reduction**.

## 1. State of the art: why raw DvP is noisy

- **Raw DvP** is "stat allowed to position X per game". There is no official definition, and sites disagree (StatPro, https://www.statpro.io/blog/nba-defense-vs-position-dvp; NBAstuffer, https://www.nbastuffer.com/analytics101/defense-vs-position/).
- **Schedule confound.** A team that faced elite centers early looks weak against centers (https://nbaplayerpropbet.com/articles/nba-defense-vs-position-props). StatPro's Cleveland example shows the same effect.
- **Small effect, slow to stabilize.** In a 6-season test with 100,476 player-games, guards facing the 5 softest DvP defenses scored only about **+0.5 pts** after a fair comparison (range 0.3 to 0.7). The ranking needed about **117 games to be half signal**. For guards, plain team defense told the same story with less noise (BetBetter, https://betbetter.world/studies/nba-defense-vs-position-2018-2025). In DFS, the gap from a top-20% to a bottom-20% defense was about 1.3 DK pts (RotoGrinders, https://rotogrinders.com/articles/nba-dfs-how-much-does-the-opponent-matter-939677).
- **Position labels break down.** Players switch and play several positions (Statyx, https://statyx.io/blog/how-nba-defense-vs-position-rankings-actually-work-and-why-positionles-qw39gg; FantasyPros, https://www.fantasypros.com/2020/07/paying-attention-to-defense-in-dfs-lineup-building-fantasy-basketball/). Role clustering is an alternative (Alagappan, *From 5 to 13*, SSAC 2012, https://www.sloansportsconference.com/research-papers/from-5-to-13-redefining-the-positions-in-basketball). Defender-type groups G/wing/big are used as shrinkage targets in Franks et al. 2015 (Ann. Appl. Stat. 9(1), doi:10.1214/14-AOAS799).
- **Better practice:**
  1. Measure against expectation (observed/expected given who played and for how long), not raw per game.
  2. Shrink toward the league with empirical Bayes (Efron & Morris, RAND R-1394, https://www.rand.org/pubs/reports/R1394.html; EB normal means, https://cran.r-project.org/web/packages/ebnm/vignettes/shrink_intro.html).
  3. Keep the weight small.
- True matchup data (who guarded whom, Franks et al.) needs tracking data. We do not have it.

## 2. Method implemented

For each defending team T, group g ∈ {G, F, C} and stat s ∈ {pts, reb, ast, fg3m}:

1. **Rows.** Rows are taken from `daily.json` logs with `min ≥ 5`. The group comes from `pos` (`positionGroup`), or from `roleGroup` with `grouping:'role'`.
2. **Expected value per row.** `E_row = rate_loo × min`. Here `rate_loo = (S_player − s_row + K·lgRate_g) / (M_player − min_row + K)`, with K = 200 min. `rate_loo` is the player's leave-one-game-out per-minute rate, padded toward the group's league rate.
3. **Raw index.** `O = Σ actual`, `E = Σ E_row` over rows with `oppAbbr = T`. `raw = O/E`, which is about 1.0 for the league average by construction.
4. **Empirical Bayes shrinkage.**
   - Per-game O/E values give a pooled within-team variance `σ²·E`.
   - Team sampling variance: `v_i = σ²E / E_i`.
   - Between-team variance (method of moments): `τ² = max(0, Var(raw_i) − mean(v_i))`.
   - Shrinkage factor: `B_i = v_i/(v_i+τ²)`.
   - Shrunk index: `idx = 1 + (1−B_i)(raw−1)`.
5. **Multiplier.** `mult = clamp(1 + w·(idx−1), 1−cap, 1+cap)`, with w ≤ 0.25 enforced (task spec) and cap = 0.10.

Why this design: O/E removes the "who they faced" and minutes confounds. EB removes most of what remains, which is noise. The cap bounds the damage while the module is unvalidated.

### Parameters

| name | value | source |
|---|---|---|
| weight | 0.25 max | task spec (≤25%) |
| cap | ±10% | **UNVERIFIED prior**. To settle: sweep `cap` in `validateDvP` on a full season. |
| playerPriorMin K | 200 min | **UNVERIFIED prior** (same order as `K` in `players.js`). To settle: sweep in `validateDvP`. |
| minGameMin | 5 | **UNVERIFIED prior** |
| role thresholds | ast/36 ≥ 5 → G, reb/36 ≥ 9.5 → C | **UNVERIFIED prior** |
| τ², σ² | fitted per stat and group from the data | Efron–Morris MoM |

## 3. Out-of-sample validation (`validateDvP`)

**Setup**
- Rolling origin: for each test date d after a 21-day warm-up, DvP and player rates are built only from logs before d.
- Prediction = pre-d rate × **actual** minutes, so minutes error is excluded.
- Held-out sample: 1,399 player-games over 26 dates (2026-11-10 onward).
- Table values are ΔMAE versus the baseline (negative = better), ± standard error. Baseline MAE: pts 4.007, reb 1.719, ast 1.337, 3PM 0.929.

| variant | pts | reb | ast | 3PM |
|---|---|---|---|---|
| spec w=.25, cap .10, EB | −0.003±.003 | 0.000±.001 | −0.001±.001 | −0.001±.000 |
| w=1, EB | +0.004±.010 | −0.001±.003 | +0.001±.005 | −0.001±.002 |
| w=.25, raw (no EB) | +0.006±.009 | −0.002±.005 | 0.000±.004 | 0.000±.002 |
| **w=1 raw (classic DvP)** | **+0.145±.034** | **+0.037±.017** | **+0.038±.013** | **+0.021±.007** |

Role grouping gives the same picture: spec ΔMAE is between −0.002 and 0.000, and classic raw DvP worsens pts MAE by 0.15.

**Honest reading**
- Classic raw DvP **makes projections significantly worse**, by about 4 SE on points.
- The EB-shrunk, capped multiplier is **harmless but not measurably helpful**. All of its gains are within about 1 SE.
- EB estimates τ² ≈ 0 for several cells (e.g. guard pts and 3PM). That means the data cannot distinguish teams there, so the multiplier is exactly 1.0.

This agrees with the BetBetter finding: the true effect is about 0.5 pts and needs over 100 games per team, while our sample has about 5 to 10 games per team. **Do not call this an edge.**

## 4. Limitations

- Only 12 of 30 teams' players are in `daily.json`, so each defense is seen only against those 12 teams.
- Team defense changes with injuries and trades. There is no time decay.
- The O/E player baseline is not itself opponent-adjusted (single pass, no iteration).
- 3P% is not adjusted; 3PM is applied to 3PA.
- No pace adjustment: pace is handled by `paceFactor` elsewhere, but per-minute O/E still contains some pace.

## 5. Proposed output fields

`players[].dvp = { opp, group, n, minutes, weight, cap, stats:{pts|reb|ast|fg3m:{mult, idx, raw, shrink}}, oppAdj:{pts,reb,ast,fg3a} }`
or `{ mult:null, reason }`.

Snapshot meta: `meta.dvp = { rows, method, label:'unbacktested', grouping }`.

## 6. Integration note (mechanical)

In `core/engine/index.js`:
1. Once per slate, run `import { buildDvP, playerDvP } from './v2/dvp.js'` and `const dvp = buildDvP(daily, { before: game.date })`.
2. Per player, set `const mm = playerDvP(dvp, player, oppAbbr)`.
3. Pass `oppAdj: mm.oppAdj ?? {}` into the existing `projectPlayer(rates, minutes, { ..., oppAdj })` in `players.js`. That parameter already exists and defaults to 1.
4. Attach `mm` as `players[].dvp`.

Recommended default: keep the spec settings. Given section 3, an integrator may also ship display-only (do not pass `oppAdj`) until a full-season `validateDvP` run shows ΔMAE < 0 at more than 2 SE.

Tests: `node --test tests/v2-dvp.test.mjs`
