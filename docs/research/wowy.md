# WOWY (with-or-without-you) — `core/engine/v2/wowy.js`

Status: **unbacktested**. Outputs are descriptive and shrunk, not "edges".

## State of the art
- **WOWY** started in hockey analytics (David Johnson's HockeyAnalysis "super WOWYs"; HockeyViz diagrams). The idea: compare a player's teammates with him and without him. Hockey Graphs lists the known problems. Every pair is a separate, overlapping observation, so WOWYs "are not meant to be summed". The time apart from a player is often small, and nobody agrees on a cutoff. https://hockey-graphs.com/2018/02/21/revisiting-relative-shot-metrics-part-1/ , https://hockeyviz.com/howto/wowy
- **Basketball, game level.** Thinking Basketball's WOWYR uses game-level with/without results and regresses them. It reports two main problems. First, there is too little off-sample time: high-minute stars have very few games without them, which causes collinearity. Second, long windows hide aging and injury. https://thinkingbasketball.net/2017/11/17/part-iv-historical-impact-multiple-wowyr-studies
- **Regularisation.** Sill (2010, MIT Sloan) showed that ridge regression, which is a Gaussian prior, nearly doubles the out-of-sample accuracy of adjusted plus-minus. Noisy player-impact estimates should be shrunk. https://supermariogiacomazzo.github.io/STOR538_WEBSITE/Articles/Basketball/Basketball_Sill.pdf
- **Shrinkage method.** We use parametric empirical Bayes with unequal sampling variances, as in Morris (1983, JASA 78:47-55). https://doi.org/10.1080/01621459.1983.10477920
- **Usage proxy.** FGA + 0.44·FTA + TOV is the numerator of Basketball-Reference's USG%. https://www.basketball-reference.com/about/glossary.html
- **Stint-level work.** The data provider has a pbpstats WOWY endpoint (`core/adapters/extra.js`, `pbpstatsWowy`), but its host is not reachable from this machine. This module uses only box-score logs from `daily.json`.

## Method implemented
1. **Team games.** These are the `schedule` rows that have a score. If there are none, we use the union of player log dates.
2. **Absence.** A player was out if a team game date is missing from his log, or his line shows `min == 0`. Lines tagged with another team are ignored.
3. **Rotation player.** Either mean minutes ≥ 15 over at least 3 games played, or flagged `starter` with at least 1 game.
4. For each rotation player X, we split team games into W (X played) and WO (X out). We then compare:
   - **Team:** pts, oppPts, margin, roster FGA, roster usage proxy.
   - **Each teammate, per game played:** min, fga, usg, pts, reb, ast. The difference of means uses a Welch standard error, or a pooled variance if one group has fewer than 2 games.
   - **Each teammate, per 36:** a ratio estimator, Σstat/Σmin·36, with a delta-method variance.
   - **Each teammate, `playRate`:** the share of team games he appeared in. A binomial variance captures players who only get into the rotation when X sits.
5. **EB shrinkage toward 0.** Each raw delta `d_i` has sampling variance `V_i`. We model `θ_i ~ N(0, A)` and set `A = max(0, mean(d_i² − V_i))` over all pairs of the same metric key. With `computeLeagueWowy` this pools 30 teams, about 1,100 pairs for per-game metrics. The shrinkage factor is `B_i = V_i/(V_i + A)` and the reported value is `shrunk = (1 − B_i)·d_i`. If a metric has fewer than 5 pairs, or `V` cannot be estimated, `shrunk = null` and a reason is given.
6. **Selection-bias diagnostics** for each X, compared between W and WO games: mean opponent net (ppg − oppg), home share, and mean number of other rotation players out (`coOut*`).
7. **`redistribute(teamPlayers, outIds, opts)`.**
   - If at least 3 games had every listed player out, it uses joint WOWY on those games (`method: 'joint'`).
   - Otherwise it sums the individually shrunk deltas (`method: 'single'` or `'additive'`).
   - Expected value per team game = playRate × per-game-played value.
   - Teammate minute gains are scaled down so their total does not exceed the out players' expected vacated minutes, `Σ playRate·mpg`. The scaling factor is reported in `conservation.minScale`. If the gains fall short of the vacated minutes, the gap is reported, not filled.

## Parameters
| Parameter | Value | Source |
|---|---|---|
| FTA weight 0.44 | 0.44 | Basketball-Reference glossary (above) |
| Prior mean 0, prior variance A by method of moments | data | Morris 1983 eq. 1.20 |
| `minMpg` 15, `minGames` 3 | **UNVERIFIED prior** | Settle by sweeping the thresholds and scoring next-game teammate minutes with mean absolute error |
| `minJoint` 3, `smallN` 5, `minPriorPairs` 5 | **UNVERIFIED prior** | Same holdout test |

League-estimated A on the 2026-12-07 fixture, in squared units: perGame.min 15.8, perGame.pts 5.1, perGame.reb 0.29, per36.reb 0 (rebounding is fully shrunk), team.margin 40.1.

## Limitations
- **Selection bias.** Absences are not random. They come with back-to-backs, load management, blowouts, other players' injuries and opponent mix. We report diagnostics (`context`) but do not adjust for them. For example, IND without Haliburton faced opponents with a net rating 7.5 better than in games with him.
- **Box-score only.** There is no stint or on-court data, so this is game-level WOWY, not on/off.
- **Missing roster history.** Logs cover the current roster only. Traded-away players are missing from team FGA and usage totals and from `coOut`. A player who arrived mid-season looks "absent" before his debut; `window: 'sinceDebut'` mitigates this.
- **DNP lines.** A missing log line cannot be told apart from a DNP-CD; `playRate` absorbs both.
- **No time weighting**, and a single shared A per metric, which is not role-specific.
- **Additive multi-out ignores interactions.** Minute conservation is the only guard.

## Proposed output fields
- `analysis.wowy[abbr] = computeLeagueWowy(daily).teams[abbr]`. It contains `players[]` with `{id, name, n_with, n_without, smallSample, team{pts, oppPts, margin, fga, usg}, context, teammates[]{perGame, per36, playRate}}`. Every metric object is `{with, without, delta, se, n_with, n_without, shrink, shrunk}`.
- `analysis.ifPanels[i].wowy = redistribute(...)`, which returns `{method, out[], teammates[]{id, name, baseline, expected, delta, deltaWhenPlaying, playRate}, conservation, notes}`.

## Integration note (mechanical)
1. In `core/snapshot.js`, after `daily` is loaded: `import { computeLeagueWowy, redistribute } from './engine/v2/wowy.js'; const W = computeLeagueWowy(daily);`. Compute it once per snapshot; it takes about 100 ms.
2. For each game, set `analysis.wowy = { home: W.teams[H], away: W.teams[A] }`. Trim each side to the players listed in the game's injury report to keep the payload small.
3. For each questionable or out player P on team T, set `ifPanel.wowy = redistribute(daily.teams[T], [P.id], { priors: W.priors })`.
4. UI copy must show `n_without` and label rows "unbacktested, shrunk".
