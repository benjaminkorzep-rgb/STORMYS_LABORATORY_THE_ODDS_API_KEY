# pace-v2: possessions, opponent-adjusted pace, matchup pace projection

Module: `core/engine/v2/pace-v2.js` · Tests: `node --test tests/v2-pace-v2.test.mjs` (12 pass) · Status: **unbacktested**
apart from the walk-forward check below, which uses one partial season.

## 1. What published practice does

| Topic | Practice | Source |
|---|---|---|
| Possessions, simple | `FGA + 0.44·FTA − OREB + TOV`. 0.44 is Hollinger's FTA weight. Kubatko et al. found it reads about 1.5 poss/game high against play-by-play counts and suggest ×0.976. | Kubatko, Oliver, Pelton, Rosenbaum (2007), "A Starting Point for Analyzing Basketball Statistics", *JQAS* 3(3) (copy: http://vishub.org/officedocs/18024.pdf); https://kenpom.com/blog/the-possession |
| Possessions, Oliver/BBRef | `0.5·[(FGA + 0.4·FTA − 1.07·ORB/(ORB+OppDRB)·(FGA−FG) + TOV) + (same for opp)]` | https://www.basketball-reference.com/about/glossary.html |
| Pace | `48 · poss / (Tm MP / 5)`, so overtime games do not look fast | same glossary |
| Two-sided averaging | Average the team and opponent estimates; the two sides differ by a median of about 2 poss | https://hoopr.sportsdataverse.org/articles/basketball-advanced-metrics.html |
| Matchup, multiplicative | `PaceA·PaceB / LeaguePace` | https://www.betsmart.co/articles/pace-of-play-nba-betting. KenPom adjusts tempo for schedule (https://kenpom.com/blog/help-with-team-page); his exact formula was not verified here because kenpom.com is blocked from this machine. |
| Matchup, additive | `L + (PaceA − L) + (PaceB − L)` | https://datafield.dev/sports-betting-textbook/part-04/chapter-16/case-study-01.html |
| Matchup, average | `(PaceA + PaceB)/2`; tested against "fastest team decides" and "slowest team decides" | https://thedatajocks.com/models-and-nba-pace-stats ; https://parlaytools.com/articles/nba-totals-betting-strategy |
| Rest | Second night of a back-to-back goes with slower pace (team and season fixed effects, 2013–24). The effect size was not extracted, so none is used as a prior. | Aicardi & Bailey (2026), *Cureus*, "Running on Empty" |
| Recency | Exponentially weighted ratings with a half-life, plus a prior of k games | https://fourthandvalue.com/research/nba-forecasting-and-market-pricing.pdf (h=10 games, k=3, fitted on their own data) |
| Market practice | Total ≈ pace × (ORtgA + ORtgB)/100. Books start from a similar pace × efficiency build. | wagerbird.com/learn/nba-pace-and-possessions ; moneymavericksports.com/guides/nba-pace-and-totals (practitioner sources, not studies) |

## 2. Method implemented

1. **Boxes** (`buildTeamBoxes`). Player log lines are summed per team game. A line counts only if its `(date, oppAbbr)` matches the team's `schedule` entry that day, which drops traded players' lines from other clubs. Without this, NO showed 30 "games" against a 23-game schedule. A game is `complete` when summed points equal the scheduled score and summed minutes are 5×game length ±6.
2. **Possessions** (`estimatePossessions`). The simple formula, averaged over both sides when the opponent is also in `daily.json` (43 of 208 games). Otherwise one side only. The Oliver/BBRef figure is returned as `oliverPoss` for reference when the opponent box exists.
3. **Pace**. `48·poss/gameMin`. Game length comes from summed minutes: `48 + 5·round((ΣMIN−240)/25)`. Summed minutes are rounded to 238–242, and using them directly would bias pace by about 1%.
4. **Ratings** (`fitPaceRatings`). Weighted ridge least squares fitted by coordinate descent:
   - multiplicative: `log pace_g = log L + a_home + a_away + β·(#teams on B2B) [+ s_home − s_away]`
   - additive: `pace_g = L + a_home + a_away + β·#B2B [+ s_home − s_away]`

   Team adjusted pace is `L·e^{a_i}` (multiplicative) or `L + a_i` (additive). Opponents outside the 12 fixture teams still get ratings from their games against fixture teams (30 teams rated).
5. **Projection** (`projectGamePace`). The 80% band is `pace ± 1.2816·sd`, with `sd = √(σ² + se_h² + se_a²)`. Here σ is the residual SD with an effective-dof correction, and `se_i = σ/√(w_i + priorGames)`. Unknown teams fall back to the league mean, with the prior-only se.
6. **Rest** (`gameCalendar`, `restDays`). Built from every schedule appearance, both teams' and opponents', so back-to-backs are known for non-fixture opponents when they played a fixture team the day before.

**Home/road.** A league-wide home shift on *game* pace cannot be identified: both teams' rows share one pace, so `+h` and `−h` cancel. Only a team-specific home/road split `s_i` can be identified. It is implemented (`useHomeSplit`) but off by default.

**Why multiplicative.** It is the published betting-practice form and is scale-consistent: deviations are proportional, and the prediction cannot go negative. It also edged out additive in walk-forward (4.87 vs 4.91 MAE). At NBA pace dispersion (±3%) the two are numerically almost identical: `(L+a)(L+b)/L = L+a+b+ab/L`, where `ab/L` is below 0.1 possessions.

## 3. Parameters

| Param | Default | Source / status |
|---|---|---|
| ftaWeight | 0.44 | Kubatko et al. 2007 / Hollinger |
| priorGames (ridge) | 8 | UNVERIFIED prior. The walk-forward check preferred 8–15 over 3. Settle on a prior season's out-of-sample MAE. |
| halfLifeDays | ∞ (off) | UNVERIFIED. 21 days scored best (4.74) but was picked on the same data. Settle on 2025-26 out-of-sample. |
| useB2B / b2bPriorGames | on / 20 | Direction from Aicardi & Bailey 2026. Fitted β = +0.17 pace per B2B team, which is noise-level; the "no b2b" variant was equally good. UNVERIFIED. |
| useHomeSplit | off | UNVERIFIED. MAE 4.79 vs 4.87, within noise. |

## 4. Validation (walk-forward, `validatePace(daily)`)

For each game day, the model is fitted only on earlier games (at least 40). 167 predicted games, 2026-10-30 → 2026-12-06. Pace is in possessions per 48 minutes, on the "plays" scale described in §5.

| Config | MAE | RMSE | bias | 80% coverage |
|---|---|---|---|---|
| baseline: league mean | 4.93 | 6.41 | +2.19 | – |
| baseline: mean of raw team paces | 4.96 | 6.42 | +2.30 | – |
| **multiplicative (default)** | **4.87** | 6.32 | +2.12 | 0.78 |
| additive | 4.91 | 6.39 | +2.29 | 0.77 |
| mult, no b2b | 4.86 | 6.32 | +2.12 | 0.78 |
| mult, half-life 21d | 4.74 | 6.17 | +1.68 | 0.81 |
| mult, half-life 45d | 4.80 | 6.24 | +1.91 | 0.80 |
| mult, prior 3 | 5.03 | 6.48 | +2.19 | 0.77 |
| mult, prior 15 | 4.82 | 6.28 | +2.08 | 0.80 |
| mult, home/road split | 4.79 | 6.29 | +2.05 | 0.77 |

**Reading.** Projected-vs-actual pace **MAE = 4.87** for the default. Its 80% band covers 78% of games, so it is roughly calibrated. The gain over the league-mean baseline is small (about 0.06–0.19 MAE). Early-season pace is mostly noise around the league level (game-to-game σ ≈ 5.8). The positive bias reflects league pace falling over the season, which a recency weight partly corrects. Nothing here is an edge.

## 5. Limitations

- **OREB is missing in the source.** In `daily.json` every log line has `oreb = dreb = 0`, while `reb > 0`. Possessions are therefore on the "plays" scale (`FGA + 0.44·FTA + TOV`) and run high by about team OREB (≈10/game). That is why league pace reads ≈113 rather than ≈100. The module flags this (`orebMissing` per game, `scale` in `paceMatchup`) and does not impute it. Relative ratings, ranks and MAE are internally consistent. Absolute pace should not be mixed with BBRef or NBA.com pace until the adapter fills OREB (ESPN box scores carry it). Feeding efficiency (pts/poss) from this scale understates ORtg by about 9%.
- Player logs miss **team** turnovers (shot clock and similar), which biases the estimate the other way by roughly 1 per game.
- Only 12 teams have logs, so 30 teams are rated, 18 of them from 5–13 games, and only 43 games are two-sided.
- One season only. All tuning choices are in-sample and labelled UNVERIFIED. Weighting by game count is not used; the half-life is in days.

## 6. Proposed output fields (snapshot `games[].analysis.pace`)

```
pace: { pace, sd, lo80, hi80, possessions, model, leaguePace, homeAdjPace, awayAdjPace,
        homeRest, awayRest, b2bEffectPerTeam, sample:{games,homeGames,awayGames,unknownTeams},
        scale, version:'pace-v2.0.0', label:'unbacktested' }
```

Also suggested: `analysis.paceValidation = { mae, rmse, coverage80, n }`, from `validatePace(daily)` run once per build, not per game.

## 7. Integration note (mechanical)

1. In `core/engine/index.js` add `import { paceMatchup } from './v2/pace-v2.js';`.
2. `analyzeGame(input)` needs `daily` plus `home`, `away` and `date`. In `core/normalize.js` `engineInput(...)`, pass `daily` through as `input.daily` (it is already an argument there).
3. In `analyzeGame` add `out.pace = input.daily ? paceMatchup(input.daily, { home: input.home.abbr, away: input.away.abbr, date: input.date }) : { pace: null, reason: 'no daily' };`. Use the field names the v1 input actually carries for the abbreviations and the date (YYYY-MM-DD).
4. Optional: in `scripts/` build, compute `validatePace(daily)` once and attach the default config row to the snapshot meta.
5. Do not feed `pace` into totals while `scale` says OREB is missing, unless efficiency is computed on the same scale (pts / same possessions).

Cost: one fit per call, about 5 ms on the fixture. For a slate, call `buildPaceGames` and `fitPaceRatings` once, then `projectGamePace` per game.
