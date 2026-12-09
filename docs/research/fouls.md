# v2 module `fouls`: personal fouls, foul trouble and minutes impact

Status: **unbacktested** as a betting or fantasy signal. The only validation is the walk-forward foul-frequency
calibration below, run on the 2026-27 fixture logs. Code: `core/engine/v2/fouls.js`. Tests: `tests/v2-fouls.test.mjs`.

## 1. State of the art

- **Coach behavior: the Q+1 rule.** Maymin, Maymin & Shen (2012), "How Much Trouble is Early Foul Trouble? Strategically
  Idling Resources in the NBA", *International Journal of Sport Finance* 7(4):324–339, doi:10.1177/155862351200700404.
  They used NBA play-by-play data and a win-probability model. They found that a starter should be benched on a "Q+1" basis
  (one more foul than the current quarter) when the option value or the replacement's value is high. Q+1 is the coaching
  norm that later work takes as the baseline (Chu, Wu, Reyers & Doyle, SFU Sacramento Kings case-competition poster, 2018:
  https://danichusfu.github.io/files/Sacramento_CASSIS_Poster.pdf).
- **Benching costs minutes overall; it does not just shift them.** Walco (2018), "Are NBA Coaches Too Conservative with Players in Foul
  Trouble?", UChicago (https://knowledge.uchicago.edu/records/430gm-j9h95): benching lowers total playing time, playing a player in
  foul trouble does not hurt team performance, and late-game value does not justify the lost minutes.
- **Players restrain themselves.** Pomeroy, kenpom.com (2008, https://kenpom.com/blog/foul-trouble-as-defined-by-players/), NCAA data:
  starters with 2 PF in the first half foul 27% less often than with 1 PF, and 36% less often than with 0 PF.
- **Fouling-time models.** SFU MSc thesis "Foul Accumulation in the NBA" (https://summit.sfu.ca/_flysystem/fedora/sfu_migrate/19956/etd20713.pdf):
  Gamma fouling times fit better than Exponential. Mean time to a foul is shortest for bigs, then forwards, then guards, and it shrinks as fouls accumulate.
  The Data Jocks (2020, https://thedatajocks.com/poisson-model-fouls-benching) fit a non-homogeneous Poisson model in which the hazard rises toward the end of each quarter.
- **Foul rates by position.** FanSided (2015, https://fansided.com/2015/02/04/nba-raised-foul-limits): PF/36 roughly doubles from about 2.0
  for the shortest players to 4.5 for the tallest, and centers foul out about twice as often as guards. In the Basketball-Reference PF/36 leaders,
  every name is a big (https://www.basketball-reference.com/leaders/pf_per_mp_top_10.html). The fixture agrees: fitted
  PF/36 is G 2.97, F 3.20, C 4.03.
- **Disqualification on the 6th personal foul** (NBA rule; restated in the SFU poster above).

## 2. Method implemented

1. **EB player rate.** PF ~ Poisson(λ·MIN), λ ~ Gamma(α, β) per position bucket (G/F/C via `positionKey`). α and β are fitted by
   method of moments across all players with ≥ 60 min (`fitPositionPriors`):
   μ = ΣPF/ΣMIN, τ² = [Σ mⱼ(rⱼ−μ)² − (J−1)μ] / (M − Σmⱼ²/M), β = μ/τ² (clamped to 60–3000 min), α = μβ.
   Posterior mean λ̂ = (α + PF)/(β + MIN). On the fixture, β (the prior's weight in minutes) is G 285, F 165 and C 106.
2. **Opponent drawn-foul tendency** (`opponentDrawFactor`):
   - `ftr` = opponent FTA/FGA from its own logs, with `ftrIndex` = ftr/leagueFtr (reported).
   - `factor` = shrunk PF-allowed index = (PF_vs + K·r_L)/((MIN_vs + K)·r_L). PF_vs is the PF that all other logged players committed
     against the opponent. K = 1500 player-minutes (UNVERIFIED prior).
   - The multiplier applied to λ̂ is `factor`, a direct measure of fouls drawn.
3. **Minutes distribution** (`minutesGrid`): a truncated-normal grid from the engine's {mean, sd}, or from the last 15 logged games.
4. **Two probability models:**
   - `poisson`: P(PF ≥ k) = Σ_m w(m)·PoissonTail(λ̂·f·m, k).
   - `policy` (the headline): an exact DP over 48 one-minute steps for foul states 0–6. The on-court share per minute is s = intended/48.
     A player is "in trouble" when fouls ≥ q+1 (in Q4, ≥ 5), except in the last 6 minutes. In trouble, he is benched with probability
     `compliance` and fouls at rate×`restraint`. Six fouls is absorbing. The DP is mixed over the minutes grid.
5. **Expected minutes lost** = intended − E[minutes played under the policy]. This includes benching and foul-outs.

### Parameters

| Parameter | Value | Source / status |
|---|---|---|
| Position priors (mean PF/36, β) | fitted nightly; fallback G 2.99, F 3.22, C 4.08, k = 400 | fixture fit; fallback k UNVERIFIED |
| `compliance` | 0.7 | UNVERIFIED prior; Q+1 is the norm (Maymin 2012). Settle with play-by-play stint data: share of minutes benched while above Q+1 |
| `restraint` | 0.73 | Pomeroy 2008 (NCAA). UNVERIFIED for the NBA; settle with PBP PF/min by foul state |
| `q4FreeMinutes` | 6 | UNVERIFIED; settle with PBP Q4 stints at 5 PF |
| `makeUp` | 0 | Walco 2018 (direction only); share UNVERIFIED |
| Opponent K | 1500 player-min | UNVERIFIED; settle by cross-validating K on the log-loss below |

## 3. Validation (walk-forward, `validateFoulModel`)

Each player-game has ≥ 5 earlier games. Every input (priors, rate, opponent, minutes) uses only data dated before the game.
The fixture covers 2026-10-20 to 2026-12-06: n = 2026 player-games.

| | P(≥4) count | P(≥5) count | foul-outs | Brier(≥5) | log-loss(≥5) |
|---|---|---|---|---|---|
| Actual | 316 | 115 | 23 | — | — |
| Climatology | — | — | — | 0.05354 | 0.2180 |
| Plain Poisson | 362 | 170 | 72 | 0.05381 | 0.2167 |
| Poisson × opp | 360 | 169 | 72 | 0.05381 | 0.2169 |
| **Q+1 policy** | 351 | 139 | 31 | **0.05269** | **0.2113** |
| Policy × opp | 349 | 138 | 31 | 0.05270 | 0.2117 |

- **Plain Poisson** (the v1 approach in `minutes.js`) overstates foul-outs by 3.1× and the ≥ 5 count by 48%, and its Brier is worse than climatology.
- **The policy model** cuts the foul-out bias to +35% and the ≥ 5 bias to +21%, and it beats climatology on both Brier and log-loss.
  This is the expected sign: coaches bench players and players restrain themselves (Maymin 2012, Pomeroy 2008).
- **Quintiles of predicted P(≥5)** under policy × opp (pred → actual): .011→.022, .033→.025, .059→.047, .091→.064, .146→.126.
  The ranking is right, and the predictions are a little high in the upper quintiles.
- **The opponent factor adds nothing measurable on 46 days of data**, because each team has few logged games against it. It is kept as a reported input
  with heavy shrinkage. It must not be called an edge.
- **By position** (policy × opp, ≥ 5): C 25.4 predicted vs 24 actual. F 65.5 vs 53. G 46.8 vs 38. Foul-outs for centers come out low: 6.3 vs 9.
- The small remaining over-prediction suggests compliance or restraint is a bit stronger than the priors. Do not tune them on 2 months of data.

## 4. Limitations

- Fixture rosters are partial (about 7 players per team), so team-level opponent rates are noisy.
- The rate is estimated from realized minutes, which already include past restraint, so restraint is partly double counted.
- The hazard is uniform across the game, with no end-of-quarter rise (Data Jocks 2020). There is no OT and no referee crew effect, because no crew data is available.
- The model does not redistribute benched minutes to teammates. That is the minutes engine's job.

## 5. Proposed output fields

Per player, add to `analysis.players[].min`:
- `foulPf36`: the EB rate.
- `foulP4`, `foulP5`, `foulOut` (= pFoulOut): probabilities.
- `foulMinLost` (= expMinutesLost).
- `foulOppFactor`.

Per game, add `analysis.fouls`:
`{ home: { expMinutesLost, oppFtrIndex, oppFactor }, away: {...}, model: 'q1-policy-dp', validated: 'walk-forward fixture, unbacktested' }`.

## 6. Integration note (mechanical)

In `core/engine/index.js`, in the players loop:

1. Before the loop, add once per game:
   ```js
   import { fitPositionPriors, opponentDrawFactor, analyzePlayerFouls } from './v2/fouls.js';
   const fPri = fitPositionPriors(Object.values(daily.teams).flatMap(t => t.players));
   const oppF = { [H.abbr]: opponentDrawFactor(daily, A.abbr), [A.abbr]: opponentDrawFactor(daily, H.abbr) };
   ```
   `daily` must be passed in through `input`, because `engineInput` already reads it.
2. Replace `const foul = foulTroubleRisk(p.base.pf36, minMean);` with:
   ```js
   const fr = analyzePlayerFouls(dailyPlayer, { priors: fPri, oppFactor: oppF[team.abbr], minutes: { mean: minMean, sd: minSd } });
   ```
   Here `dailyPlayer` is the daily.json entry with `log` for `p.id`.
3. Set `foulRisk: round(fr.pFoulOut ?? foul, 3)` and add the new fields from §5.
4. Optional, behind a flag until backtested: `minMean -= fr.expMinutesLost`, with the lost minutes going to bench players
   through `solveTeamMinutes`.
5. Factors 85 and 117 in `factors.js` can read `min.foulOut` with no change in meaning. Update their notes to cite this document.
