# Home-court advantage (module `home-court`)

Status: **unbacktested**. Code: `core/engine/v2/home-court.js`. Tests: `node --test tests/v2-home-court.test.mjs` (10/10).

## 1. State of the art

- **League HCA is estimated jointly with team strength.** You fit one home term alongside team ratings, either to closing spreads (market-implied) or to final margins. Two examples: the Sagarin ratings, and Boyd's Bets' season fits. A raw home-minus-away mean is confounded by schedule imbalance, but over a full season it lands close.
- **Venue-specific HCA is a hierarchical random effect.** Lopez, Matthews & Baumer (2018, *Ann. Appl. Stat.* 12(4), arXiv:1701.05976) put α₀ + α_venue on the logit scale with α_venue ~ N(0, σ²_α). Team-specific HA improved DIC most in the NBA. Their league estimate is 62.0% vs an equal opponent. DEN (66.1%) ranks 1st and UTA 2nd; BKN (60%) is the worst. Pelton (ESPN 2017) found that outside DEN/UTA, most team differences are consistent with noise. Both papers imply heavy shrinkage.
- **The decline after 2020 is crowd-linked.** Pelechrinis (2022, arXiv:2210.13687) reports Sagarin HCA of 2.74 pts in 2015-19 vs 1.75 in 2020-22, and the referee home bias vanishing after 2020. In 2020-21 (mostly empty arenas) the raw margin was +0.94 (Vertize, NBA.com logs). Over 2021-26 it averaged +1.96 (Vertize).
- **Altitude.** Sportico (2024): Denver's home-minus-road net rating is 8.6 vs a league 6.0 per 100 poss since 1999-00, i.e. about +1.3 extra HCA. MrBridge (ESPN feed, 2016-26) gives home-minus-road win% of UTA +18.2 pp and DEN +17.6 pp vs a league ≈ +12.4. A student regression (Jurpress, 2010-11) finds +0.2 pt per 1,000 ft of elevation gap.

## 2. Published league HCA by season (in `LITERATURE_BY_SEASON`)

Seasons are keyed by start year in the source.

| Season | Home win% | Raw margin | Lines fit | Scores fit |
|---|---|---|---|---|
| 2015-16 | 58.9 | 2.7 | 2.6 | 2.5 |
| 2016-17 | 58.3 | 3.1 | 2.9 | 2.8 |
| 2017-18 | 57.9 | 2.1 | 2.5 | 1.9 |
| 2018-19 | 59.3 | 2.7 | 2.6 | 2.5 |
| 2019-20 | 55.1 | 2.1 | 2.5 | 1.9 |
| 2020-21 | 54.4 | 1.0 | 1.2 | 0.9 |
| 2021-22 | 54.4 | 1.7 | 2.3 | 1.5 |
| 2022-23 | 58.0 | 2.5 | 2.2 | 2.4 |
| 2023-24 | 54.5 | 2.2 | 2.1 | 1.6 |
| 2024-25 | 54.3 | 1.6 | 1.9 | 1.5 |
| 2025-26 | 55.5 | 1.8 | 1.9 | 1.6 |
| 2026-27 (partial) | 51.2 | 1.4 | 1.7 | 0.9 |

Sources:
- Win% and raw margin: NBAScope, https://nbascope.com/analysis/home-court-advantage
- Lines and scores fits: Boyd's Bets, https://www.boydsbets.com/nba-home-court-advantage/
- Cross-checks: Vertize, https://vertizesports.com/blog/nba-home-court-advantage, and MrBridge, https://mr-bridge.com/studies/nba-home-court-advantage-2026. These agree within ±0.1–0.4.

Caveat: all of these are secondary analyses, read from search excerpts on 2026-12-08. Basketball-Reference and NBA.com could not be fetched from this machine, so nothing here is re-derived from primary data. The 2026-27 row overlaps our own data and is **not** used in the prior.

## 3. Method implemented

The model uses one Gaussian linear model on home-perspective margins:

`margin = r_home − r_away + h + δ_venue + a_venue·s(home,away) + ε,  ε ~ N(0, σ²)`

Each parameter has a Gaussian prior:

| Param | Prior | Basis |
|---|---|---|
| h (league) | N(1.8, 0.5²) | 2024-25/2025-26: lines fit 1.9/1.9, raw 1.6–1.8, scores fit 1.5–1.6 → midpoint. The SD is an **UNVERIFIED judgment** spanning 2021-26's 1.5–2.5. |
| δ_venue | N(0, 0.5²) | Lopez 2018: BKN ≈ −17% of the league HA ≈ −0.55 pt at the era's ~3.2. Pelton: most differences are noise. **UNVERIFIED derived prior.** |
| a_DEN | N(1.1, 0.5²) | Lopez: +36% of the league HA ≈ +1.1. Sportico: +1.3/100 poss. Jurpress: +1.06. |
| a_UTA | N(0.9, 0.5²) | Lopez: 2nd-best venue. MrBridge: UTA ≥ DEN edge. Jurpress: +0.86. |
| r_team | N(0, 5²) | **UNVERIFIED** ridge prior |
| σ | residual SD when n ≥ 40, else 12.5 (v1 `MARGIN_SD`) | |

Altitude scale: `s = clamp((elev_home − elev_away)/elev_home, 0, 1)`, with elevations from `context.js` ARENAS. The effect is full against sea-level visitors, 0.19 for UTA at DEN and 0 for DEN at UTA. The functional form is **UNVERIFIED**. Altitude is assumed *not* to decay with the crowd-driven HCA decline (**UNVERIFIED**). The test that would settle it: DEN/UTA venue excess in 2020-21 vs 2016-19.

The estimates are posterior means and covariances from (XᵀX/σ² + P)⁻¹, computed by an exact Gauss-Jordan solve. The model is fitted twice:
1. **Likelihood fit** (flat prior on h). It gives the data-only ĥ and its SE.
2. **Posterior fit** (h ~ prior). This is the Bayesian blend. It matches the closed-form normal-normal blend `blendCheck`, which a test asserts.

The δ posteriors carry `shrinkage` = posterior var / prior var.

**Reconstruction from daily.json:**
- Player log rows are grouped by their own `team` field. This matters: traded players' rows otherwise contaminate the totals.
- Summed points are checked against the box `teamPts`. 229 of 268 team-games are verified; the rest are partial rosters, and for those `teamPts` is used.
- Rows are merged with both teams' schedules per (date, home, away). Disagreeing versions are kept only when a verified log source exists; otherwise they are dropped and reported in `conflicts`.
- `venueTeam` ∉ {team, opp} is treated as neutral and excluded.
- Only games before `asOf` (default `daily.date`) are used.

**Live fixture result** (2026-12-07; 223 games involving the 12 fixture teams; 0 conflicts):

| Quantity | Value |
|---|---|
| Raw home margin | +1.25 ± 1.03 (home win 51.6%) |
| Strength-adjusted ĥ | 1.47 ± 0.95 (σ = 13.8) |
| Posterior | **1.73 ± 0.44**, weight on data 0.21 |
| Team δ shrinkage | 0.99 for every team, so team effects are ≈ ±0.1 |
| Slate HCA, IND–MIA | 1.66 ± 0.66 |
| Slate HCA, TOR–CHA | 1.76 ± 0.66 |
| Slate HCA, CHI–BKN | 1.75 ± 0.66 |
| Slate HCA, NO–GS | 1.75 ± 0.66 |
| DEN vs a sea-level team | 2.84 (league 1.73 + altitude 1.09) |

## 4. Limitations

- daily.json covers only 12 teams. Non-fixture teams appear only against them, so their ratings rest on few games.
- The posterior is still prior-dominated (21% weight on data).
- One season of data: δ cannot be learned yet, so a multi-season venue fit is needed.
- No rest/travel/injury adjustment inside this fit. The v1 `context.js` terms are separate, and the rest term may be partly double-counted with h. Pelechrinis notes that rest/travel are partly what HCA *is*.
- The playoffs are not modelled. Playoff HCA differs: it is larger, per Pelechrinis and NBAScope.
- The priors come from secondary blog analyses (§2). Primary-data re-derivation is pending.

## 5. Proposed output fields

`analysis.homeCourt` per game, from `hcaForGame`:

```
{ hca, sd, neutral,
  components: { league, team, altitude },
  league:   { prior:{mean,sd}, likelihood:{estimate,se,n,sigma,method}, posterior:{mean,sd,weightOnData} },
  team:     { abbr, prior, posterior, shrinkage, nHome, inData },
  altitude: { venue, scale, elevationHome, elevationAway, prior, posterior, effect } | null,
  status: 'unbacktested', reason }
```

Snapshot-level: `method.homeCourt = model.league` (prior / likelihood / raw / posterior) plus `model.data` (games used, conflicts).

## 6. Integration note (mechanical)

1. In `core/engine/index.js` (or `core/snapshot.js` once per slate):
   ```js
   import { buildHomeCourtModel, hcaForGame } from './v2/home-court.js';
   ```
   Build the model **once per slate**: `const hcModel = buildHomeCourtModel(daily, { asOf: slateDate });`
2. Per game: `const hc = hcaForGame(hcModel, { home: input.home.abbr, away: input.away.abbr, neutral: game.neutral });`
3. Call `contextTerms({..., hca: hc.hca })`. Then **remove** the `altDEN` / `altUTA` rows in `context.js`, because altitude is now inside `hc.hca`. Leaving them in would double-count it. Alternatively pass `hc.components.league + hc.components.team` as `hca` and keep the v1 altitude rows, but then their priors are 1.0/0.3 vs the sourced 1.1/0.9 here.
4. Attach `analysis.homeCourt = hc`. Set `snapshot.method.hca = hcModel.league.posterior.mean` and `snapshot.method.homeCourt = hcModel.league`.
5. If `hc.hca == null` (bad input), fall back to the v1 `PRIORS.hca.mean`.
