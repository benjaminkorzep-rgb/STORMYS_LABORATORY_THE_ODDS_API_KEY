# v2 module: `usage` (usage rate, redistribution, usage–efficiency)

File: `core/engine/v2/usage.js` · Tests: `node --test tests/v2-usage.test.mjs` (9/9 pass) · **Status: unbacktested. Nothing here is an edge.**

## 1. State of the art (cited)
- **USG%** (Basketball-Reference glossary, https://www.basketball-reference.com/about/glossary.html):
  `USG% = 100·((FGA + 0.44·FTA + TOV)·(TmMP/5)) / (MP·(TmFGA + 0.44·TmFTA + TmTOV))`. Share of team plays a player ends while on court; minute-weighted league mean is exactly 20%.
- **Skill curves**: Dean Oliver, *Basketball on Paper* (2004); efficiency falls as a player's usage rises (also BBR ratings page, https://www.basketball-reference.com/about/ratings.html; Skinner, "Optimal Strategy in Basketball", arXiv:1512.05652).
- **Size of the tradeoff** (as summarised by Neil Paine, https://neilpaine.substack.com/p/optimizing-the-95-rockets):
  - Oliver (2005 quick study): −0.6 ORtg per +1 usage point; low-usage players (<18%) more sensitive than high-usage (>23%).
  - Eli Witus (2008, lineup data, countthebasket.com/blog/2008/03/06/diminishing-returns-for-scoring-usage-vs-efficiency/): −1.25 ORtg per +1 usage point for the player; **lineup** efficiency changes by −0.25 per 100 possessions per +1 point of required lineup usage.
  - Paine (2010) split Witus's 1.25 by Oliver's 2:1 ratio: 1.667 (USG ≤ 18%), 0.833 (USG ≥ 23%).
- **Absence-based replacement price**: Awoyemi, "Points Above Cost" working paper (Oct 2026, not peer reviewed, https://lumahoops.org/papers/pac-working-paper-v1.pdf): teammates' absorbed possessions return s = 0.257 [0.223, 0.291] pts/100 worse per point of load. Cited as context only; not used.
- **WOWY** (with-or-without-you) is the standard practitioner approach to redistribution; no peer-reviewed redistribution model was found. Commercial projection systems do not publish theirs.

## 2. What is implemented
1. `teamGameTotals(team)`: team totals per date **by summing the team's player logs** (MP, FGA, FTA, TOV, PTS). A date is `complete` when Σmin ≥ 230 and Σpts equals `teamPts` (±1); incomplete dates are excluded from every rate.
2. `playerUsage` / `teamUsageProfile`: pooled USG (ΣnumPlays·TmMP/5 / ΣMP·TmPlays), decayed by **team games ago** (absences also decay), half-life 17, then empirical-Bayes padded toward the league **positional** mean (computed from the fixture by `leagueBaselines`) with weight `kUsgPlays`=200 team plays on court. TS% padded toward league pooled TS with `kTsa`=100; turnover share of plays padded with 150.
3. Redistribution (`redistribute`), using the identity Σ_i USG_i·min_i/48 = 1. Deficit = 1 − Σ over available players at scenario minutes.
   - `proportional`: deficit spread ∝ USG^α·min (α=1 ⇒ USG' = USG/D).
   - `positional`: deficit attributed to each absent player ∝ his vacated share, then spread ∝ `POS_AFFINITY[absentPos][pos]`·USG·min (same 2, adjacent 1, G↔C 0.5).
   - `learned`: per absent j, teammate i gets Δ = w·fw·(U_without − U_with) + (1−w)·Δ_prop, w = n_without/(n_without+8), fw = i's share of games played with j (baseline USG already mixes with/without games). Shares then renormalised to 1. Falls back to proportional (with `note`) when no without-games or logs not passed.
4. Efficiency: `tsAtUsage` moves TS along the curve with slope at the midpoint usage. ORtg→TS conversion `ΔTS ≈ −slope/100/2 per usage point` (points per possession ÷ 2 points per TSA, ignores TOV) — **UNVERIFIED approximation**. Clamp ±0.08. Curves: `witus-paine` (default), `oliver`, `none`.
5. Team-level: `teamOrtgDeltaWitus = −0.25 × deficit × 100` (Witus lineup result).
6. `usageScenarios(team, {injuries, league, minutesFor})`: `Out` ⇒ absent always; Questionable/Doubtful/Day-To-Day/Probable/GTD ⇒ toggled (full 2^n for n ≤ 4, else singles + all). Each scenario × each method returns per player: `min, usgBase, usg, dUsg, share, tsBase, ts, dTs, plays, tsa, pts`.

## 3. Parameters
| param | value | source |
|---|---|---|
| FTA weight | 0.44 | BBR glossary |
| curve slopes | 1.667/0.833 (witus-paine), 0.6 (oliver) | Witus 2008, Oliver 2005 via Paine 2010 |
| lineup slope | 0.25 | Witus 2008 |
| league USG/TS/TOV share | computed from fixture | data |
| halfLifeGames 17 | copied from v1 | **UNVERIFIED** – settle by split-half: predict next-10-game USG, minimise MAE over half-lives |
| kUsgPlays 200, kTsa 100, kTovPlays 150 | | **UNVERIFIED** – settle by split-half reliability (K = n·(1−r)/r) on full-season logs |
| kWowyGames 8 | | **UNVERIFIED** – settle by backtest of the three methods on held-out absences (MAE of teammate USG) |
| POS_AFFINITY | 2/1/0.5 | **UNVERIFIED** – fit from WOWY deltas by position pair |
| ORtg→TS conversion | /200 | **UNVERIFIED** – regress ΔTS on ΔUSG in absence games |
| fallback minutes cap 40 | | guard rail only; integrators should pass real minutes |

## 4. Limitations
- Fixture logs cover ~22 games/team; WOWY "without" samples are tiny and confounded by other simultaneous absences, opponent and garbage time. Shrinkage hides but does not fix this.
- A player who never played this season (e.g. Johnny Furphy) is skipped with a reason; a player listed healthy but with no log gets no usage.
- Baseline USG is a mix of lineups the player actually had; the proportional/positional methods do not de-mix it (learned does, via `fw`).
- Usage is box-score plays (FGA+0.44FTA+TOV); assists, creation and defensive attention are not modelled.
- Fallback minutes are a naive proportional rescale; real minutes must come from the minutes module.
- No method has been backtested; the default (`proportional` + `witus-paine`) is a prior, not a validated choice.

## 5. Proposed output fields (per player in `analysis.players[]`, per scenario)
`usage: { method, curve, usgBase, usg, dUsg, share, tsBase, ts, dTs, plays, pts, note }` and on `analysis.scenarios[i]`: `usage: { deficit, teamOrtgDeltaWitus, byMethod }`. Snapshot-level: `analysis.usageModel = { version: 'v2-usage-0', backtested: false }`.

## 6. Integration note (mechanical)
In `core/engine/index.js` (integrator only):
```js
import { leagueBaselines, usageScenarios } from './v2/usage.js';
const lgUsage = leagueBaselines(daily);                       // once per slate
const u = usageScenarios(daily.teams[abbr], {
  injuries: game.injuries, league: lgUsage,
  minutesFor: absent => minutesMapFromV1(absent),               // id → minutes from the minutes module; null = fallback
});
// u.scenarios[k].key is 'base' or 'sit:<id>+<id>'; u.scenarios[k].byMethod.proportional.players[] → attach by id
```
To replace v1's `usageBoost` in `projectPlayer`, use `usageBoost = usg/usgBase − 1` and replace `USAGE_EFF_GAMMA` scaling with the returned `ts` (pts = 2·ts·tsa). Keep v1 as default until a backtest of absences beats it.
