# Referees module (`core/engine/v2/referees.js`)

Status: **UNBACKTESTED**. Nothing here is an edge. Sources read 2026-12-08.

## 1. What the evidence says

| Source | Finding (as stated by the source) |
|---|---|
| Price & Wolfers, "Racial Discrimination Among NBA Referees", QJE 125(4):1859-1887 (2010). https://academic.oup.com/qje/article-abstract/125/4/1859/1916307 ; abstract: https://www.iza.org/publications/dp/2863/racial-discrimination-among-nba-referees | Crew assignment is "essentially arbitrary"; with player, referee and game fixed effects, more personal fouls are called against players officiated by an opposite-race crew. This is the identification argument we reuse: with near-random crews, a referee's mean game deviation estimates his own effect. |
| Price, Remer & Stone, "Subperfect Game: Profitable Biases of NBA Referees", J. Econ. & Mgmt Strategy 21(1):271-300 (2012). https://doi.org/10.1111/j.1530-9134.2011.00325.x | Referee biases that favour home teams / outcomes that are profitable for the league (not quantified here; we did not read the full text, so no coefficient is taken from it). |
| Moskowitz & Wertheim, *Scorecasting* (Crown, 2011). Summary: https://www.chicagobooth.edu/review/home-field-advantage-facts-and-fiction | Referee bias is the largest single source of home advantage across sports. A secondary source (https://www.slowboring.com/p/how-nba-twitter-fixed-basketballs-065) quotes "one to 1.5 more free throws per game" for NBA home teams. UNVERIFIED against the book; not used as a coefficient. |
| NBA Last Two Minute reports. https://official.nba.com/2026-27-nba-officiating-last-two-minute-reports/ (index found via search 2026-12-08) ; Belasen, Belasen & Olbrecht, J. Sports Econ. 26(8):913-935 (2025), https://doi.org/10.1177/15270025251369447 | L2M grades late calls. Belasen et al.: "referees make 23% fewer incorrect calls for visiting team underdogs and 42% fewer incorrect calls for home team underdogs than their favored opponents". Late-game, close-game only; not a pre-game total/margin signal, so not used numerically. |
| Duma & Benaharon, arXiv:2605.17845 (2026). https://arxiv.org/abs/2605.17845 | Referee/team patterns after controls "should be interpreted as observational screening signals rather than evidence". Supports heavy shrinkage. |
| Betting-market claims (e.g. bettingpros referee report https://www.bettingpros.com/nba/referee-report/, nbabettingsystem.com "1-3 points") | Practitioner claims, no published method or sample; bettingpros itself says "the betting market already prices much of this". Not used. |

## 2. Data sources (verified 2026-12-08 with Firecrawl)

- **Assignments**: https://official.nba.com/referee-assignments/ - table Game / Crew Chief / Referee / Umpire / Alternate, "posted at approximately 9:00am ET each game day". The 2026-12-07 page matched the fixture crews (e.g. Miami @ Indiana: Karl Lane, Jacyn Goble, Scott Twardoski). Parsed already by `nbaRefAssignments` in `core/adapters/extra.js`; ESPN `gameInfo.officials` feeds `game.officials` (array of names, crew chief first).
- **Per-referee stats (used)**: Basketball-Reference registers https://www.basketball-reference.com/referees/2026_register.html (2025-26, 81 refs) and https://www.basketball-reference.com/referees/2027_register.html (2026-27 to date, 84 refs). League references implied by the pages: 2025-26 PTS 231.2, FTA 47.0, PF 39.7, home-minus-visitor 1.7; 2026-27 PTS 225.3, FTA 47.9, PF 42.8, H-V 1.3.
- **Per-referee stats (cross-check, not embedded)**: https://www.nbastuffer.com/2026-2027-nba-referee-stats/ and .../2025-2026-nba-referee-stats/ (games, home win%, home point diff, total PPG, called fouls; split by CHIEF/CREW role; no FTA). Existing adapter `nbastufferRefStats`.

## 3. Method implemented

Additive referee model: game deviation of stat s = a1 + a2 + a3 + team/noise. For each referee i with n_i games and raw mean deviation d_i (games-weighted pool of both seasons, each relative to its own league average):

- tau^2_s = Var_i(d_i) - mean_i(sigma_s^2 / n_i), referees with n >= 20 (method of moments, `estimateTau2`).
- shrunk_i = d_i * n_i / (n_i + sigma^2/tau^2); posterior var = tau^2 * (1 - w_i). tau^2 <= 0 -> 0.
- Crew delta = sum of shrunk_i; crew sd = sqrt(sum of posterior vars + tau^2 per unmatched ref).

Stats: `total` (bbref "Per Game Relative" PTS), `fta` (relative FTA, both teams), `homeMargin` ("Relative to Average" home-minus-visitor PTS).

### Parameters

| Parameter | Value | Source |
|---|---|---|
| sigma total / FTA / home margin | 20.66 / 15.11 / 21.56 | `gameNoiseFromDaily(tests/fixtures/live/daily.json)`, 44 complete games 2026-10-20..12-06. Small sample - re-estimate nightly. |
| tau^2 (MoM, default sigma) | total -1.15, FTA -1.77, margin -3.41 | computed by `estimateTau2()` on the embedded table |
| minGames for MoM | 20 | UNVERIFIED choice; settles by a sensitivity run |

### Result (honest null)

With the fixture sigmas, the between-referee spread in the public tables is **smaller than pure sampling noise** for all three stats, so every shrunk delta is 0 and the module says so in `reason`. Sensitivity: with sigma = 17/12/15 (plausible full-season values, UNVERIFIED) tau^2 becomes total +1.22, FTA -0.32, margin +0.72 and the 2026-12-07 Capers/Kennedy/Washington crew gets total +1.16. The conclusion is that public per-referee averages cannot separate referee effect from noise and team mix at the current precision; any "referee adds 2-3 points" claim needs game-level data with team controls.

### What would settle it

Game-level refit: regress game total (or total minus closing total) on team-season fixed effects + one indicator per referee, ridge-penalised; evaluate out-of-sample (season t-1 fit, season t closing-total residuals). Accept a referee prior only if it lowers RMSE vs the closing total.

## 4. Limitations

- Crew assignment is not random for playoffs/marquee games; bbref relative stats are not team-adjusted, so raw d_i includes team/pace mix (inflates Var, so true tau^2 is even smaller).
- Role (chief vs crew) is ignored; nbastuffer shows role splits but small samples.
- FTA is both teams combined; no per-side FTA delta (home FTA bias from Scorecasting is UNVERIFIED and not applied).
- Name matching: normalisation + `NAME_ALIASES` (e.g. NBA.com "Chelisa Painter" = bbref "C.P. Painter"). New referees are unmatched -> prior 0.

## 5. Output fields (proposed)

`analysis.referees = crewRefereeEffects(input.officials)` ->
`{ delta: { total, fta, homeMargin } | null, sd: { total, fta, homeMargin }, crew: [{ name, tableName, games, raw, shrunk, weight }], unmatched: string[], tau2, shrinkage, asOf, sources, label: 'UNBACKTESTED', reason }`.

## 6. Integration note (mechanical)

1. In `core/engine/index.js` `analyzeGame(input)`: `import { crewRefereeEffects } from './v2/referees.js';` then `const referees = crewRefereeEffects(input.officials || []);` and add `referees` to the returned analysis object.
2. Optional, behind a flag `input.useRefereePrior` (default false): `total.mean += referees.delta?.total || 0; margin.mean += referees.delta?.homeMargin || 0;` and add `referees.sd.total` in quadrature to the total SD. With today's table this is a no-op (deltas 0).
3. `core/engine/factors.js` factor 87 ("crew foul history") can read `analysis.referees.delta.fta` instead of `miss(...)`.
4. Snapshot/narrative: display `referees.reason` when delta is 0/null; never present as an edge.

## 7. Nightly refresh (adapter spec only, not implemented)

GitHub Actions job `refresh-referees` (cron after the last game, e.g. 10:00 UTC):
1. Fetch the current and previous season register pages (`https://www.basketball-reference.com/referees/{YYYY}_register.html`, YYYY = season end year), one request each; respect Sports-Reference's published bot/rate-limit policy (check https://www.sports-reference.com/bot-traffic.html before enabling; not verified here).
2. Parse the Regular Season table into cell arrays (skip header rows), map with `rowsFromRegisterCells` (indices: 0 name, 2 G, 8 rel FTA, 10 rel PTS, 30 relative-to-average H-V PTS - re-verify column order on each run by checking the header text; fail closed if it changed).
3. `poolSeasons(prev, cur)` -> write `data/referees-table.json` `{ asOf, sources, rows }`; recompute `sigma` with `gameNoiseFromDaily(daily.json)` and store it too.
4. Engine passes `{ table: rows, sigma, asOf, sources }` to `crewRefereeEffects`; embedded table remains the fallback.
5. Same morning job (~9:30 ET) refreshes crews via `nbaRefAssignments` (server-only; NBA.com is proxy-blocked from this dev box).
