# Situational spots (`situational`) — display only

Module: `core/engine/v2/situational.js` · Tests: `node --test tests/v2-situational.test.mjs` (8/8 pass)

**Status:** unbacktested, display only. No spot enters the projection (`inModel:false` everywhere). Nothing here is called an edge.

## 1. What the literature says

| Spot | Verdict | Evidence |
|---|---|---|
| Revenge (lost the last meeting) | **No reliable evidence** | No NBA study found. Practitioner NFL test: −1.28 pts strength-adjusted, p≈0.42; closing line gives it zero weight ([QSS 2018](https://www.quantumsportssolutions.com/blogs/handicappers-library/nfl-betting-angles-fact-or-fiction-10-revenge), not peer reviewed). |
| Letdown (after a big win) | **No reliable evidence** | Only market study uses a different letdown, after *locking a playoff seed*: opening lines mispriced, closing lines mostly not ([Krieger 2015, Financial Services Review 24](https://openjournals.libs.uga.edu/fsr/article/download/3242/2876)). |
| Lookahead | **No reliable evidence** | No peer-reviewed NBA/NFL test found. |
| After a blowout win / loss | **Mispricing reported, not robust** | No blowout-specific study. Streak work: spreads react to streaks more than outcomes do (Camerer 1989, AER 79:1257; Brown & Sauer 1993, AER 83:1377, both summarised in [The Sport Journal 2016](https://thesportjournal.org/article/the-effect-of-momentum-on-the-nba-point-spread-market)); fading winning streaks was profitable 1995–2002 ([Paul & Weinbach 2005](https://journals.sagepub.com/doi/10.1177/1527002504266861)); later samples find the closing line unbiased ([JGBE 2011](https://www.ubplj.org/index.php/jgbe/article/view/569)). |
| After a loss | **Real effect, mostly priced** | Momentum is real but small and gamblers overstate it, without an exploitable gap ([Arkes 2011, J Prediction Markets](https://www.ubplj.org/index.php/jpm/article/view/485)); 34 seasons, 37,162 games: streaks move both spreads and margins ([IJFS 2014](https://www.mdpi.com/2227-7072/2/4/359)). |
| Long homestand (≥4th straight home game) | **No reliable evidence** | Mirror evidence: opponent road-trip game 3 +0.13, game 4+ −0.08 pts, both n.s. ([Entine & Small 2008](https://repository.upenn.edu/server/api/core/bitstreams/1843753f-32ab-44f1-9c7f-f2fa4c553b19/content)). |
| First home game after ≥3-game road trip | **Real effect, mostly priced** | B2B ≈ −1.8 pts (Entine & Small 2008); away-then-home B2B wins 54.4%, −4% per extra 500 km ([SLEEP 2021 abstract](https://academic.oup.com/sleep/article/44/Supplement_2/A118/6260128)); few consistent travel effects ([Steenland & Deddens 1997](https://academic.oup.com/sleep/article-abstract/20/5/366/2732135)). Reported mispricing only in a subset: home team on the 2nd night of a B2B vs a rested visitor, ATS ([Ashman et al. 2010](https://journals.sagepub.com/doi/10.1177/1527002509357545)). "First game home" itself is untested. |
| Early tip (<17:00 venue local) | **No reliable evidence** (of mispricing) | Time-of-day affects performance: afternoon playoff games had lower 3P% ([Pradhan et al. 2022](https://content.iospress.com/articles/journal-of-sports-analytics/jsa200577)); circadian hint in n=101 (Steenland & Deddens 1997). No study tests whether lines misprice afternoon tips. |

Two Camerer/Brown & Sauer primary PDFs were not fetched; they are cited via the secondary summary above.

## 2. Method

- **Detection** (`detectSpots`): uses only the team's completed games with `date < gameDate` (ET slate date). Revenge = lost the most recent meeting this season (flag `blowout` if by ≥15). Letdown = previous game a win over an opponent with net ≥ +3 that is ≥4 net pts better than tonight's opponent. Lookahead = same test on the next opponent (needs `opts.nextGames`; daily.json holds completed games only, so on live data it is reported as `undetermined`). Blowout = |margin| ≥ 20. Long homestand = ≥4th straight home game. Road trip = home game after ≥3 straight road games. Early tip = venue-local hour < 17 via `Intl` and `venue.tz`.
- **Strength** (`strengthTable`): net = mean margin per game from daily.json schedules (12 teams on the fixture). Opponents not in daily.json have unknown strength: letdown/lookahead become `undetermined`; season stats set them to 0 and report `oppStrengthKnownPct`. `opts.strengthOverride` lets the integrator pass engine ratings.
- **Season stats** (`seasonSpotStats`), walk-forward over every team-game in daily.json:
  `expected = net_LOO(team) − net_LOO(opp or 0) + HCA·(home ? 1 : −1)`, `residual = margin − expected`; per spot report n, W-L, mean residual, SE = sd/√n (sample sd when n≥5, else a 12.5-pt SD **UNVERIFIED prior**), z, % beating expectation. HCA = 2.0 (the v1 engine prior, `snapshot.method.hca`). Early tip has no season sample (no tip times in schedules).
- **Noise note** (`noiseNote`): built from the literature verdict, n, SE/|z|, n<30 (the trend engine's `minTestN`), the share of games with unknown opponent strength, the multiple-comparison count (9 spots → ~0.45 false "hits" at p<.05) and the reminder that the expectation is not the closing spread.

All thresholds (`DEFAULTS`) are definitional **UNVERIFIED priors**. The test that settles them: multi-season walk-forward of each spot's residual vs the closing no-vig spread, registered in `core/engine/registry.js` and run through `trends.js` (BH/BY FDR).

Fixture result (2026-12-07, 263 team-games): after_loss n=126, −1.6 ±1.4; revenge n=35, +3.5 ±2.4; first home after trip n=18, +4.3 ±3.1; every |z| < 1.5, i.e. noise.

## 3. Limitations

- Expectation is a crude LOO net rating, not a market line; residuals are not cover rates.
- Only 12 teams have schedules; ~60% of opponents have unknown strength.
- Games between two daily.json teams count once per side.
- No rest/B2B or travel distance in this module (other modules own those); "first home after trip" overlaps with them.
- Lookahead cannot fire on live data until a future schedule is supplied.

## 4. Proposed output fields

`game.situational = tagGame(game, daily, { season, nextGames?, strengthOverride? })`:
```
{ gameId, date, inModel:false, displayOnly:true, version,
  seasonBasis: { games, teams, expectation },
  home|away: { abbr,
    spots: [{ key, label, definition, detail, inModel:false,
              literature: { verdict, effect, sources:[{title,url}] },
              season: { n, w, l, meanResidual, se, sdSource, z, beatExpectationPct, oppStrengthKnownPct } | { n:null, reason },
              noise }],
    undetermined: [{ key, reason }] } }
```

## 5. Integration note (mechanical)

1. In `core/snapshot.js` `buildSnapshot`, after games are built and `daily` is loaded:
   ```js
   import { tagSlate } from './engine/v2/situational.js';
   const sit = tagSlate({ games }, daily);              // season stats computed once
   for (const g of games) g.situational = sit.byGame[g.id] || null;
   ```
2. Do **not** pass anything from `g.situational` into `engineInput`/`analyzeGame`.
3. UI: render each spot as a chip (label + verdict) with `noise` as the expanded text; show `undetermined` greyed.
4. Optional: if a future schedule becomes available, pass `opts.nextGames = { ABBR: { date, oppAbbr, home } }` to enable lookahead.
