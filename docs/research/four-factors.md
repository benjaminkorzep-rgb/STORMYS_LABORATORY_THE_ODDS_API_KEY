# four-factors (core/engine/v2/four-factors.js)

Status: **unbacktested**. This is descriptive output, and the point values come from an in-sample fit. In this module, "matchup edge" means a modelled factor mismatch. It is not a betting edge.

## State of the art
- **Dean Oliver's Four Factors** (*Basketball on Paper*, 2004) are shooting (eFG%), turnovers (TOV%), rebounding (ORB%/DRB%) and free throws (FT/FGA). Each one applies to both offense and defense. Oliver gave approximate weights of 40/25/20/15. Source: https://www.basketball-reference.com/about/factors.html (formulas and the Suns 2004-05 worked example). Oliver also gives a 10 / 5-6 / 4-5 / 2-3 scale in https://www.rawbw.com/~deano/articles/20040601_roboscout.htm.
- **Possessions:** FGA + 0.44·FTA − ORB + TOV, averaged over both teams. FTM/FGA is the free-throw factor. Source: Kubatko, Oliver, Pelton, Rosenbaum (2007), *JQAS* 3(3), doi:10.2202/1559-0410.1070.
- **The weights are disputed.** arXiv:2305.13032 ("Dean Oliver's Four Factors Revisited") surveys regression-based weightings that differ from Oliver's: Teramoto & Cross 2010, and Jacobs 2017 with 46/35/12/7. Oliver's weights are importance shares, not points. The usual way to turn factors into points is to regress margin on factor differentials.
- **Factor stability:** rebounding and TOV% are the most stable factors year to year, and eFG% and FTr the least (https://www.basketball-reference.com/blog/index8e05.html?p=3475). For this module, that means shooting edges are the noisiest.

## Method implemented
1. **Team box per game.** Sum player `log[]` rows by team and date, using only dates before `asOf`. Coverage = Σ player pts / teamPts. Team-games with coverage below 0.9 (`MIN_COVERAGE`, UNVERIFIED data filter) are dropped.
2. **Offensive factors** use every coverage-passing team-game:
   - eFG = (FGM + 0.5·3PM)/FGA
   - TOV% = TOV/(FGA + 0.44·FTA + TOV)
   - FTr = FTM/FGA
   - 3PA rate = 3PA/FGA
   - 2PA share = (FGA − 3PA)/FGA, used as a **rim/paint proxy** because the data has no shot locations
   - 2P%
   - AST rate = AST/FGM
3. **Opponent-allowed (defensive) factors and ORB%** need the opponent's box on the same date, so they use only paired games where both teams are in daily.json. Ratios are computed from summed totals, not as averages of per-game ratios.
4. **League values and percentiles** come from the teams present. Each team gets two percentile sets: `pct` ranks the raw value (100 = highest), and `good` is oriented so that 100 = best for that team.
5. **Regression.** One row per paired game: `100·(ptsH − ptsA)/poss = b0 + Σ b_f·(f_H − f_A)`, fitted by OLS. Any factor that is missing in more than 10% of games is dropped. The fit requires at least 40 games (`MIN_REGRESSION_GAMES`, UNVERIFIED). Below that, edges are ranked by Oliver weight × |z| and `expPts` is null.
6. **Matchup.** For team T's offense against opponent O's defense:
   - projected value = off_T + allowed_O − league (an additive matchup, UNVERIFIED prior; log5 is the alternative to test)
   - expPts = b_f · (projected − league) · poss/100, where poss = mean of the two teams' paces
   - this splits into `components.teamPts` (T's own deviation) and `oppPts` (the opponent's)
   - all eight candidates (4 factors × 2 offenses) are ranked by |expPts| and the top 5 are returned with a text string
   - up to three style notes cover 3PA rate, 2PA share and AST rate. They carry z-scores but no points.

**2026-12-07 fixture results:**
- The fixture contains only 12 teams, and every player row has `oreb`/`dreb` = 0. ORB% is therefore null, and the module emits a warning.
- Possessions are overstated by the missing OREB, giving a pace of about 113.
- The fit used 40 paired games with eFG +146, TOV −127 and FTr +5.6 points/100 per 1.0. Standard errors were 7.6, 19.8 and 10.2. R² was 0.93 and residual SD 5.6.
- These numbers are in-sample, and FTr is not significant.

## Proposed output fields
`game.analysis.fourFactors` = one `fourFactorsSlate(...).games[i]`:
- `{ ok, reason?, home, away, poss, method, netPtsHome, edges: [{rank, team, opponent, factor, label, teamValue, teamPct, oppAllowed, oppDefPct, league, projected, expPts, components:{teamPts, oppPts}, favours, text}], styleNotes: [...], profiles: {home, away}, sample, warnings }`

Slate-level `snapshot.method.fourFactors` = `{ status, asOf, nGames, nTeamGames, league, regression, weights, warnings }`.

## Limitations
- The regression is fitted and evaluated on the same games, so its accuracy is unmeasured.
- The additive matchup model is not validated.
- Results are not opponent-schedule-adjusted.
- Team turnovers that are not credited to a player are missing.
- With only 12 teams in the fixture, opponent-allowed values rest on few games (MIA and TOR have fewer than 5). The warning names these teams.
- There is no ORB% until the adapter fills `oreb`/`dreb`.
- The rim proxy includes mid-range attempts.
- `netPtsHome` adds the 8 factor contributions together and is **not** a margin forecast. It must not be blended into `wp` or `margin` until a walk-forward backtest shows it adds information beyond the market.

**Tests that would settle the UNVERIFIED priors:**
- walk-forward leave-one-out RMSE of the regression against Oliver weights
- additive vs log5 matchup projection, scored by next-game factor error
- coverage thresholds of 0.85 vs 0.95, compared by edge-rank stability

## Integration note (mechanical)
1. In `core/snapshot.js` (`buildSnapshot`), after `daily` is loaded:

   ```js
   import { fourFactorsSlate } from './engine/v2/four-factors.js';
   const ff = fourFactorsSlate(daily, games.map(g => ({ id: g.id, home: g.home.abbr, away: g.away.abbr })), { asOf: slateDate });
   ```

   Then, for each game: `game.analysis.fourFactors = ff.games.find(x => x.id === game.id) ?? { ok: false, reason: ff.reason }`.
2. Set `snapshot.method.fourFactors = { status: ff.status, asOf: ff.asOf, nGames: ff.nGames, nTeamGames: ff.nTeamGames, league: ff.league, regression: ff.regression, weights: ff.weights, warnings: ff.warnings }`.
3. Do not touch `analyzeGame` or the win-probability math. This module is display-only: render `edges[].text` in the game card.
4. Adapter follow-up: populate `oreb`/`dreb` in `daily.json` player logs to enable ORB%.

Run the tests with `node --test tests/v2-four-factors.test.mjs`.
