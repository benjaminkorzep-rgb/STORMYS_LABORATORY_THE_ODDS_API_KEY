# Blowout risk and garbage-time minutes (`core/engine/v2/blowout.js`)

Status: **unbacktested**. Curves are fitted on 2026-27 logs in `tests/fixtures/live/daily.json` (through 2026-12-06).

## 1. State of the art
- **Cleaning the Glass garbage time** (Ben Falk), https://cleaningtheglass.com/stats/guide/garbage_time: 4th quarter only; margin ≥25 with 12:00–9:00 left, ≥20 with 9:00–6:00, ≥10 with ≤6:00; **and ≤2 starters on the floor across both teams**; only the final unbroken stretch counts. Treated as the industry standard (Hoops Junkie reuses it: https://hoopsjunkie.io/methodology/garbage-time; an R implementation: https://nbainrstats.netlify.app/post/identifying-garbage-time-on-nba-play-by-play).
- **Win-probability definitions** (inpredictable, https://www.inpredictable.com/2016/01/heroes-goats-and-garbage-men-new-clutch.html): a shot is garbage time when its WP swing is <2% (2PT) / <3% (3PT); ~15.5% of shots.
- **Brownian-motion margins** (Stern 1994, JASA 89:1128, doi:10.1080/01621459.1994.10476851): margin ≈ N(μ, σ²); 1991-92 final-margin SD 13.18; the 4th quarter is flatter because leaders "ease up or use less skillful players". Margin SD around the spread "near 12" (Winston 2018, https://waynewinston.com/wordpress/p_2333); residual SD 13.7 vs rating-based predictions (https://nbaanalytic.com/articles/how-much-of-an-nba-game-is-luck.html).
- **Minutes vs final margin** (Project Punt, 2025-26, 69 regulars ≥30 mpg, https://www.projectpunt.com/blog/blowout-risk-counted): −3.8 min vs own average when winning by 20+, −3.8 when losing by 20+, +1.8 within 10; scoring loss only on the losing side. Single-season blog result, not peer-reviewed.

No play-by-play is available here, so CTG's starters-on-floor rule cannot be applied; we model its consequence (minutes) against the final margin.

## 2. Method implemented
**Blowout probability.** M ~ N(μ, σ²), μ = analysis margin mean (else −spreadHome), σ = analysis margin SD (else 12.5, engine prior). Integer margins → continuity correction:
P(home wins by ≥k) = 1 − Φ((k − 0.5 − μ)/σ); P(away by ≥k) = Φ((−k + 0.5 − μ)/σ); P(|M| ≥ k) = sum, k ∈ {15, 20, 25}.

**Minute curves.** For each player-game (min > 0, player ≥5 games): Δ = min − leave-one-out season average; m = teamPts − oppPts. Per role, OLS
Δ = a + b_win·(m − k)₊ + b_loss·(−m − k)₊,
one knot k chosen from {6,…,20} by pooled SSE. SEs: CR1 sandwich clustered by team-game (teammates share a margin). Roles (design choices, ROLE_CUTS): **closer** ≥30 mpg (closing-lineup proxy), **starter** starter flag <30 mpg, **bench** reserve 12–30 mpg, **deepBench** reserve <12 mpg.

**Expected shift pre-game.** With M_team ~ N(μ_t, σ²): E[(M−k)₊] = (μ−k)Φ((μ−k)/σ) + σφ((μ−k)/σ). shift = a + b_win·E[(M−k)₊] + b_loss·E[(−M−k)₊]; SE by delta method g = [1, E_W, E_L] on the clustered covariance (knot held fixed). Because OLS residuals average zero and Δ is vs own average, shift is a deviation from the player's season mpg.

## 3. Fitted results (fixture, 2,926 player-games, 268 team-games, knot k = 6)
| role | n | a (SE) | b_win (SE) min/pt | b_loss (SE) min/pt |
|---|---|---|---|---|
| closer | 631 | +1.96 (0.24) | −0.272 (0.019) | −0.252 (0.029) |
| starter | 561 | +1.53 (0.32) | −0.185 (0.029) | −0.200 (0.033) |
| bench | 1407 | +0.19 (0.27) | −0.023 (0.021) | −0.027 (0.030) |
| deepBench | 327 | −0.80 (0.62) | +0.059 (0.036) | +0.073 (0.046) |

Binned means (closer, Δ min ± clustered SE): lost 25+ −4.7±1.2, won 25+ −5.8±0.5, within 5 +2.4±0.4; magnitudes agree with Project Punt (−3.8 at 20+). Deep-bench gain is positive but **not significant** (≈1.6 SE); bench is flat. Expected shift (σ 12.5): closer +0.62±0.20 at μ=0, −1.02±0.20 at μ=+15; starter +0.55 → −0.50; deep bench −0.46 → −0.15.
Empirical season shares: |M|≥15 32.8%, ≥20 23.9%, ≥25 12.3%; raw margin SD 16.5 (unconditional, not around the spread).

## 4. Limitations
- Final margin is partly caused by the minutes/performance (reverse causality; Project Punt flags this too). No play-by-play, so the time a game "broke" is unknown.
- OT inflates close-game minutes (positive intercept); logs have no OT flag.
- Role flags are today's, applied to the whole season; trades/injury-driven role changes blur roles.
- Knot selection is not reflected in SEs; ~7 weeks of one season; current-roster logs only.
- Normal margin tails are an approximation (Stern 1994 found a good fit; tails not checked here against spreads because the fixture holds no historical lines).
- To settle: backtest P(|M|≥k) calibration against closing spreads, and out-of-sample minutes MAE vs engine v1 (start 13, slope 0.9) on the next 4 weeks of logs.

## 5. Proposed output fields
- `analysis.blowout = { pAbs: {15,20,25}, home: {win15,win20,win25}, away: {...}, mu, sd, method, curves: { knot, source, roles: {role: {a,bWin,bLoss,se,n}} } }`
- `players[].min.blowoutV2 = { role, shift, se, source }`

## 6. Integration note (mechanical)
1. In `core/snapshot.js` `buildSnapshot`, once per build: `import { fitFromDaily, gameBlowout } from './engine/v2/blowout.js'; const blowCurves = fitFromDaily(daily);` (fallback: pass nothing → UNVERIFIED prior).
2. After `analyzeGame` per game: `const b = gameBlowout({ spreadHome: g.odds?.spreadHome, marginMean: a.margin.mean, sd: a.margin.sd, home: daily.teams[g.home.abbr], away: daily.teams[g.away.abbr], curves: blowCurves.ok ? blowCurves : undefined });`
3. `a.blowout = { ...b.probs, curves: blowCurves.ok ? { knot: blowCurves.knot, source: blowCurves.source, roles: blowCurves.roles } : null }`; for each `a.players[i]` match `b.players` by `id` and set `min.blowoutV2 = { role, shift, se, source }`.
4. Optional (engine owner's decision): replace v1 `blowoutLoss` in `core/engine/index.js` with `shift` (v2 shift already measures from season average, so apply it to the base mean, not on top of v1's adjustment). Keep `pBlowout15` for back-compat; it equals `pAbs[15]` up to the continuity correction.
