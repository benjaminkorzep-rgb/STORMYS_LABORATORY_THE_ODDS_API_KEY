# Expert-agent brief (read fully before working)

## The product
An iPhone-first NBA pre-game decision app. A fantasy manager uses it before lineup lock to decide, for today's slate:
who wins, by how much, how many points, which players get minutes, and what changes if a questionable player sits.
Live: the `nba-matchup` Cloudflare Worker in Ben's account (address set in site/config.json `workerUrl` after its first deploy; the original copy at nba-matchup.nbalab.workers.dev runs in an account Ben can't reach). The current depth is not good enough,
and each agent deepens one area to expert level with real, computed, traceable outputs.

## Repo map (repo root = /home/user/STORMYS_LABORATORY_THE_ODDS_API_KEY)
- `core/engine/*.js`: engine v1 (market anchor, ratings, minutes, sim, players, scenarios, confidence, factors, registry, trends). Entry point: `analyzeGame(input)` in `core/engine/index.js`.
- `core/normalize.js`: `engineInput(g, daily, injIdx, {league, now})` builds the engine input from ESPN data and `daily.json`.
- `core/snapshot.js`: `buildSnapshot` / `lightRefresh` produce the snapshot (schema in `docs/contract.md`).
- `core/narrative.js`: rules-based paragraphs. `core/adapters/*`: ESPN and other adapters.
- `site/`: PWA (`app.js` 780 lines, `sw.js`, `sim-worker.js`, `sources.js`, `styles.css`). `worker/`: Cloudflare Worker.
- `scripts/`: Actions build scripts. `engine/`: backtest/backfill/metrics (never run yet).
- **Live fixtures** (real data, 2026-12-07 slate): `tests/fixtures/live/latest.json` (full snapshot, 4 games, analysis + players),
  `tests/fixtures/live/daily.json` (30 teams; each player has a game `log[]` with min/pts/reb/ast/stl/blk/tov/pf/oreb/dreb/fgm/fga/fg3m/fg3a/ftm/fta/oppAbbr/home/result/teamPts/oppPts/date; each team has a `schedule`).
- Tests: `node --test tests/<name>.test.mjs` (Node 22, ESM, zero dependencies).

## Hard rules
1. **Write only the files your task assigns to you.** Never edit shared files (`core/engine/index.js`, `core/snapshot.js`,
   `core/normalize.js`, `core/narrative.js`, `site/app.js`, `worker/src/*`, workflows) unless your task says you are an integrator.
   Put new engine code in `core/engine/v2/<your-module>.js`, tests in `tests/v2-<your-module>.test.mjs`, and your write-up in `docs/research/<your-module>.md`.
2. **Do not run git commit or push**, and do not delete files you didn't create.
3. Plain ES modules, zero npm dependencies, deterministic. Modules must run in Node 22, Cloudflare Workers and browsers: no `node:` imports in `core/`.
4. **Honesty.** Never invent endpoints, limits, parameters, coefficients or study results. Every prior or coefficient gets a
   source (URL/paper) or is labelled `UNVERIFIED prior` with the test that would settle it. Nothing is called an "edge" unless backtested.
   The engine is unbacktested; keep that label.
5. **Network.** From this machine ESPN, NBA.com and workers.dev are blocked by a proxy. Use the fixtures for data. For research,
   use web search / Firecrawl / Exa / Parallel / Context7 / alphaXiv tools if you have them. The runtime app may never call an LLM, Firecrawl or Claude.
6. Every module exports pure functions with JSDoc, handles missing data gracefully (returns `null` plus a `reason`, never throws on
   real-world gaps), and ships tests that run against `tests/fixtures/live/*` as well as synthetic edge cases. All your tests must pass.
7. Your `docs/research/<module>.md` must contain: what the state of the art does (with citations), the exact method you implemented
   and why, formulas, parameters with sources, limitations, how it plugs into `analyzeGame`/snapshot (exact output field names
   you propose), and an **integration note** an integrator can apply mechanically.
8. Final reply to the orchestrator (≤250 words): files written, test command and pass count, proposed output fields, open risks.
   Do not paste file contents.
