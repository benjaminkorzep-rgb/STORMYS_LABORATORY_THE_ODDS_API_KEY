# STATE.md — NBA Matchup Lab (Build 1) ledger

## RESUME PROTOCOL (obey on every send of any follow-up)
1. Read DIRECTIVE.md in full, then this file in full.
2. Compare `git rev-parse HEAD` and `git status --porcelain` to HEADER below. On mismatch: STOP and reconcile (record the reconciliation as a ledger row) before any other work.
3. Work only from the first non-DONE unit in UNIT LEDGER. Never redo a DONE unit. Never restart. Never deliver a thinner state than the last one.
4. Never re-litigate the Dec 16 PARK count: 0 of 18, official single fetch, payload generatedAt 2026-12-16T17:20:47Z — CLOSED.
5. Max 3 subagents per unit. No new modules, no new dependencies, $0. No invented numbers.

## HEADER
- head_commit: the commit containing this revision; measurement SHA = a449cd7c77ff596d6d20dac78d66389aeb6829c2 (merge of local Step 0 aa3a8a5 with 27 remote commits)
- branch: claude/nba-pregame-matchup-report-fvu96u
- directive_sha256: cfc757707d4e735a89de3e0f1b01c8411d6693a5309be00c9502d33730bc3223 (DIRECTIVE.md = v5 verbatim + 1/1 follow-up appended verbatim)
- last_updated_et: 2026-12-17 05:24 EST
- session_resume_count: 0
- node: v22.23.5
- expected dirty files after this commit: `?? .clawness/` (harness folder, not project code; intentionally untracked)

## PRODUCTION_TRUTH (measured 2026-12-17 ~05:03 EST)
| item | value | producing command |
|---|---|---|
| live_url | https://nba-matchup.nbalab.workers.dev (UNVERIFIED from this session: agent proxy refuses the host, HTTP 403 connect_rejected) | `curl -s -o f -w '%{http_code}' https://nba-matchup.nbalab.workers.dev/api/health` → `000` + proxy log "connect_rejected, HTTP 403" |
| served payload (KV key `latest`, the Worker's backing store) | generatedAt 2026-12-17T10:00:47.042Z, 3 games, sha256[:12] f1c75a4e59ed, 346242 bytes | Cloudflare API `GET /accounts/cd78dbf0…/storage/kv/namespaces/f816dbba…/values/latest` → 200 |
| engine string as served | `1.0.0-priors`; method.status `priors — backtest pending` | node parse of KV `latest` (games[].analysis.engineVersion) |
| placeholder WHY in served payload | 0 occurrences of "No engine analysis for this game" | regex over KV `latest` |
| modules live | **0 of 18** at the canonical URL. Census A (import graph, a449cd7): core/snapshot.js:9 imports core/engine/v2/slate.js:8-25, which imports all 18 → W-1 met locally for 18. Census B (field presence, served KV `latest`): no `method.v2`, no v2 game/analysis blocks → W-2/W-3 fail → 0. Rule: W-1 only = wired-local = 0. | `grep -rl "engine/v2\|from './v2/" worker/src core/*.js core/engine/*.js \| grep -v static.js \| wc -l` → 0 |
| test count | **314 / 314 pass, 0 fail, exit 0, 18.15 s** (2026-12-17 05:43:28 EST) | `timeout 180 node --test tests/*.test.mjs` (output sha256[:12] 55d23783ac98) |

### Test truth (Step 0e)
- Run 1 (dirty tree, untracked agent files present): exit 1, 12.87 s, tests 244 / pass 242 / fail 2. Both failures in untracked `tests/v2-fantasy.test.mjs` (`start/sit: P(A>B) symmetric and sensible` — 0.996 !== 1; `parametric fallback when logs are thin`). Output sha256[:12] a4bd0856ccf5.
- Untracked in-flight agent files quarantined (moved out of tree, preserved at session scratchpad `quarantine/`; not committed because "no new modules"): availability.js e0138e925446, fantasy.js b20a9364252d, player-dist.js 2296b637a40c, variance.js c17c9ee50ad8, docs/research/elo-v2.md 6c69b6a974d8, tests/v2-fantasy.test.mjs 7aaf3565d852. Status: UNVERIFIED / NOT ADOPTED.
- Run 2 (clean tree c336145): exit 0, 13.89 s, 235 / 235 / 0 (sha12 1ca00bc5e56d). SUPERSEDED by Run 3 after reconciliation.
- Run 3 (merged tree a449cd7, 21 → more test files from remote): **exit 0, 15.20 s, 279 / 279 / 0**, out sha12 b54a8bace9dc. THIS IS THE ONLY TEST COUNT.
- trends isolated ×3 on a449cd7: exit 0 / 12.44 s, 10.83 s, 10.30 s; 13/13 each.
- tests/trends.test.mjs isolated ×3 (`timeout 60 node --test tests/trends.test.mjs`): exit 0 / 12.21 s, exit 0 / 13.29 s, exit 0 / 11.44 s; 13/13 each. Does not hang.
- ~~235 tests / 227 pass / 8 fail (v5)~~ STRUCK: not reproduced on pinned clean tree.
- ~~235/235 (outside re-run Dec 9)~~ STRUCK as an independent figure: superseded by the proof tuple above (same number, now proven here).

## DEPLOY TRUTH TABLE (Step 0b)
| account | visible to this session's token | Workers | KV | notes |
|---|---|---|---|---|
| 6a1df243… | NO (not returned by `GET /accounts`) | UNVERIFIED | UNVERIFIED | cannot inspect from here |
| 9bab84fc… | NO (not returned by `GET /accounts`) | UNVERIFIED | UNVERIFIED | cannot inspect from here |
| cd78dbf0… | YES | `nba-matchup`, `nba-probe` | `nba-matchup-SNAP` = f816dbba56a749bfb2c9d67158a29ee5 | holds production Worker + KV |

- worker/wrangler.toml at c336145: account_id cd78dbf0…, KV f816dbba… (production).
- worker/wrangler.toml at a449cd7 (remote commit d0cbb91 "Move the nba-matchup Worker deploy to Ben's own Cloudflare account"): NO account_id (taken from secret CLOUDFLARE_ACCOUNT_ID in deploy-worker job), KV `SNAP` id `42f54127…` (not visible to this session's token), PUBLIC_URL benkorzep13.workers.dev. → **wrangler no longer deploys to the account that serves the canonical URL nbalab.workers.dev.** The cd78dbf0 Worker is still running its own cron (KV `latest` generatedAt 2026-12-17T10:00:47Z, ~3 min old at read) on the code last deployed there. Not edited, not deployed. OWNER ACTION CANDIDATE (the one allowed): decide which URL is canonical; directive names nbalab. Until then, Job 1–4 changes reach nbalab only if the deploy target is pointed back at cd78dbf0.
- Secret NAMES referenced by workflows at a449cd7: re-scan pending in J4b writer inventory.
- Secret NAMES referenced by .github/workflows: `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`.

| surface | URL | HTTP | generatedAt | sha256[:12] |
|---|---|---|---|---|
| nbalab Worker | https://nba-matchup.nbalab.workers.dev/api/snapshot.json | 000 (proxy 403 connect_rejected) | UNVERIFIED | — |
| benkorzep13 Worker | https://nba-matchup.benkorzep13.workers.dev/api/snapshot.json | 000 (proxy 403 connect_rejected) | UNVERIFIED | — |
| GitHub mirror (Pages source) | branch `snapshot-data` → latest.json (via `git fetch origin snapshot-data`) | fetched | 2026-12-17T07:03:17.811Z | 7227b3e32167 |
| KV `latest` (what the nbalab Worker serves) | Cloudflare API | 200 | 2026-12-17T10:00:47.042Z | f1c75a4e59ed |
- Decision (one line): direct Worker URLs are blocked by this session's network policy; KV `latest` is read via the Cloudflare API as the production truth; the GitHub Pages URL itself is likewise unreachable, its source branch was read instead. Settles UNVERIFIED rows: one curl from an unrestricted network.

## UNIT LEDGER
| unit | status | command | exit | SHA | artifact |
|---|---|---|---|---|---|
| S0a identity gate | DONE | `git branch --show-current; git rev-parse HEAD; git status --porcelain; node --version; grep -n ENGINE_VERSION core/engine/index.js` | 0 | c336145 | branch ok; HEAD c336145; node v22.23.5; core/engine/index.js:14 `ENGINE_VERSION = '1.0.0-priors'` |
| S0b deploy truth table | DONE (2 accounts + 3 URLs UNVERIFIED, reasons above) | Cloudflare API accounts/workers/kv; curl ×3; git fetch snapshot-data | 0 | c336145 | table above |
| S0c DIRECTIVE.md + STATE.md | DONE | this commit | 0 | this commit | DIRECTIVE.md sha256 cfc75770… |
| S0d resume protocol | DONE | — | — | this commit | section above |
| S0e test truth | DONE | `timeout 180 node --test tests/*.test.mjs` | 0 | a449cd7 | 279/279/0, 15.20 s, out b54a8bace9dc |
| S0r reconcile remote | DONE | `git fetch origin <branch>; git merge FETCH_HEAD` (push rejected: remote 27 commits ahead) | 0 | a449cd7 | conflict only docs/agents/BRIEF.md → kept neutralized text |
| J1-U0 audit/before-snapshot.json | DONE | Cloudflare API GET KV `latest` (cd78dbf0 / f816dbba) → `audit/before-snapshot.json` | 0 (HTTP 200) | 48574e0 | sha256 f1c75a4e59ed3f73…, generatedAt 2026-12-17T10:00:47.042Z, 3 games |
| J1-G1 slate identity | DONE | `node --test tests/gates.test.mjs` (5/5; each G1 rule sabotaged → its test red) + `timeout 180 node --test tests/*.test.mjs` | 0 | this commit (on 48574e0 + diff) | suite 284/284/0, 14.84 s, out sha12 fa4f8973a5a7; audit/gate-report.before-snapshot.json sha12 ae87cb3b82bc → G1 PASS on real payload; runGates() in core/snapshot.js, called before publish in worker/src/index.js refresh() (blocked → KV `latest` untouched, `gate-report` written) and scripts/build-snapshot.mjs (blocked → latest.json untouched, exit 2) |
| J1-G2 freshness | DONE | `node --test tests/gates.test.mjs` (9/9; each G2 rule sabotaged → its test red; fixture b, 360 s, BLOCKED by G2) + full suite | 0 | this commit | suite out sha12 a6743afec29e; gate report sha12 6724582f0c90: real payload G2 FAIL (gameCount: payload predates `source.espnSlateCount`, now recorded by fetchSlate in buildSnapshot + lightRefresh) — correct fail-closed |
| J1-G3 team affiliation | DONE | `node --test tests/gates.test.mjs` (13/13; each G3 rule sabotaged → its test red; fixture a BLOCKED by G3) + full suite | 0 | this commit | suite 292/292/0, 14.93 s, out sha12 c31ad5e42480; gate report sha12 e9ae2df295fb: real payload G3 PASS (78 players, 3 games) vs audit/rosters.2026-12-16.json (sha12 of source daily.json 5e3b258a4bb1); roster truth passed to gate in worker refresh (RAW daily.json) and build-snapshot.mjs |
| J1-G4 cardinality | DONE | `node --test tests/gates.test.mjs` (16/16; each G4 rule sabotaged → its test red) + full suite | 0 | this commit | suite 295/295/0, 15.96 s, out sha12 564a21872c89; gate report sha12 e4fac02d5c14: real payload G4 PASS |
| J1-G5 minutes coherence | DONE | `node --test tests/gates.test.mjs` (20/20; each G5 rule sabotaged → its test red) + full suite | 0 | this commit | suite 299/299/0, 13.64 s, out sha12 218d5ef90b3a; gate report sha12 6f28f7231331: real payload G5 **FAIL** — team sums IND 242.9, POR 237.7, DAL 238.7, DEN 237.1, ATL 238.2 (PHI 239.4 ok); per-team sums emitted as per_gate.G5.team_sums |
| J1-G6 market completeness | DONE | `node --test tests/gates.test.mjs` (23/23; each G6 rule sabotaged → its test red; fixture c BLOCKED by G6) + full suite | 0 | this commit | suite 302/302/0, 13.04 s, out sha12 18239483fa84; gate report sha12 f2d680814589: real payload G6 PASS; marketStatus() sets {code:'MARKET_UNAVAILABLE', missing[]} on every game in buildSnapshot + lightRefresh |
| J1-G7 engine coverage | DONE | `node --test tests/gates.test.mjs` (26/26; each G7 rule sabotaged → its test red; fixture d BLOCKED by G7) + full suite | 0 | this commit | suite 305/305/0, 14.45 s, out sha12 90d6a332a9a1; gate report sha12 ed80cc4d17f6: real payload G7 PASS. Decision: the 'WHY without driver decomposition' rule is added to G7 when the disagreement ledger exists (Job 4); until then no game claims drivers |
| J1-G8 module wiring | DONE | `node --test tests/gates.test.mjs` (29/29; each rule sabotaged → red) + full suite | 0 | this commit | suite 308/308/0, 17.36 s, out sha12 7e26e1be71ba; gate report sha12 4e69216488e0: real payload G8 **FAIL** (census 0 of 18, analysis claimed). moduleCensus() written to method.modulesLive in finalize() (both build paths). Local v2 build of tests/fixtures/live = 16 of 18 at W-2 tier (minutes-v2 constant stub; calibration reporting-only) — wired-local, counts 0 by the Job 3 rule until W-1/W-3/W-4 |
| J1-G9 reference validity | DONE | `node --test tests/gates.test.mjs` (31/31; each rule sabotaged → red) + full suite | 0 | this commit | suite 310/310/0, 16.00 s, out sha12 4d93f528079e; gate report sha12 a43a2fd241b1: real payload G9 **FAIL** (no params proof, no backtest exit) — by design until Job 2. build-snapshot.mjs proves params by JSON.parse(engine/params.prior.json) and reads engine/backtest-status.json {exit} (written by the Job 2 nightly); Worker supplies no proof → FAIL |
| J1-G10 reconciliation | DONE | `node --test tests/gates.test.mjs` (34/34; each rule sabotaged → red) + full suite | 0 | 63e77b8 | suite 313/313/0, 18.23 s, out sha12 e597c47118ba; gate report sha12 3dac6d9acb44: real payload G10 PASS; report totals {pass 6, fail 4, not_built 0, total 10} from one runGates() call, throws if they do not reconcile; NOT_BUILT also blocks publish. (Ledger row added in the next commit: the row-writer missed this placeholder.) |
| J1-join proof (i) | DONE | `node --test tests/gates.test.mjs` (35/35; join test red when the old id-or-name join is restored) + full suite | 0 | this commit | suite 314/314/0, 16.10 s, out sha12 8b81008dfa04. Player-list build sites in the live chain: (1) starter assignment scripts/build-daily.mjs:28 `starters.add(id)` from ESPN depth chart rank 1 per position for team t.id, and :41 `starter: starters.has(String(a.id))` over that team's ESPN roster → join (team, athleteId); (2) core/normalize.js engineInput players — injury join was `injIdx.get(id) \|\| injIdx.get('n:'+name) \|\| find(i.id===id \|\| i.name===name)` (name join, no team) → now :142 league feed only when its team crosswalks by ESPN team id/abbr, per-game list only on (team abbr, id); name keys removed from injuriesIndex :87; (3) per-game injuries core/normalize.js:66 carry team abbr; (4) core/snapshot.js:287,353, league status override only via leagueStatus() crosswalk (was id-only); (5) core/engine/index.js:27 team from the side the player was built on. Every engine player record now carries {athleteId, teamId, teamAbbr, gameId, source, fetchedAt} (normalize.js engineInput; copied to published analysis.players at core/engine/index.js:144). core/adapters/extra.js:369 (lineup starters) is not imported by the live chain. No roster hand-edited. |
| J1-fixtures (ii) | DONE | inline `node --input-type=module` run of runGates() on each fixture separately (clean base = real payload + espnSlateCount, minutes balanced to 240, reference proof supplied) | 0 | this commit | audit/fixture-results.json sha12 4faae288923d, fixtures in audit/fixtures/: base fails only G8 (by design until ≥10 modules live). a CHA Reid+Allen → BLOCKED, adds G3 (+G4,G5,G10); b aged 360 s → BLOCKED, adds G2; c –/–/– → BLOCKED, adds G6; d placeholder WHY → BLOCKED, adds G7. all_blocked_by_expected: true. No fixture publishes. |
| J1 gate report (job close) | DONE | gate on real production payload (audit/before-snapshot.json) | — | this commit | audit/gate-report.before-snapshot.json sha12 3dac6d9acb44: G1 PASS, G2 FAIL (payload predates espnSlateCount), G3 PASS, G4 PASS, G5 FAIL (team sums 237.1–242.9), G6 PASS, G7 PASS, G8 FAIL (0 of 18), G9 FAIL (no params / backtest), G10 PASS; totals 6/4/0/10; publish_blocked true → once deployed, the last good snapshot stays live with its true age |
| J1 join proof + 4 fixtures | TODO | | | | |
| J2-U1 reproduce | DONE — declared **MISSING** | `ls -la engine/; cat engine/params.prior.json; timeout 120 node engine/backtest.mjs` | ls 0 / cat 1 / backtest 1 | this commit (tree 9b0180b) | audit/job2/u1-reproduce.txt sha12 a61e1f1257a9: engine/ holds backfill.mjs, backtest.mjs, metrics.js only; `cat: engine/params.prior.json: No such file or directory`; backtest stderr `[backtest] Error: ENOENT: no such file or directory, open '…/engine/params.prior.json'`, exit 1 |
| J2-U2 schema from consumers | DONE | `grep -rn "params.prior\|params\.frozen" engine core worker scripts`; `grep -noE "\bP0?\.<field>\b" engine/backtest.mjs` per field | 0 | this commit | sole consumer engine/backtest.mjs:69 `loadPriorParams()` → `JSON.parse(...).params`; core/ and worker/ read it nowhere. 18 fields (table PARAMS SCHEMA below). Denominator note: 18 listed modules; calibration reported on its own line, never in threshold arithmetic. |
| J2-U3 source | DONE — SOURCE FOUND | `git ls-files data-cache/espn` + per-file sha256 manifest hash + count of completed seasonType 2 events | 0 | this commit | path data-cache/espn/YYYY/MM/DD.json (ESPN site/v2 scoreboard+summary, written by engine/backfill.mjs), 1,858 day files, dataset_sha256 f4b9de21753fc0c8d28eb709d60b8f92a4dc932efb9b38157a2fedd5681e920d (sha256 over sorted `path:sha256` lines), date range 2019-10-22 → 2026-12-15; final regular-season games: 2019-20 1061, 2020-21 1081, 2021-22 1231, 2022-23 1231, 2023-24 1232 (tune, n=5,836), 2024-25 1234 (freeze), 2025-26 1235 (score), 2026-27 383 (live); data-cache/espn/progress.json: 7 seasons complete |
| J2-U4 generate params.prior.json | **BLOCKED** (file not produced; fitted:false) | field-by-field source audit against the U2 schema | — | this commit | 16 of 18 fields have a legal source: in repo code — priorSd 4.0, kalmanTau 0.8, obsSd 13.5, poss 99 (core/engine/ratings.js:33 kalmanTeam defaults), eloK 20, eloHome 62 (core/engine/ratings.js:62), lambda 0.10 (core/engine/market.js:4 LAMBDA_PRIOR), ptsHalfLife 31 (core/engine/ratings.js:5 HALF_LIFE.pts), flaggedHcaWeight 0.5 (engine/backfill.mjs:28, protocol comment); derivable deterministically from the tune seasons of the U3 dataset — hca, marginSd, totalSd, leaguePtsPrior, homeRatePrior, b2b, carryover. **No source for `ptsPadGames` (engine/backtest.mjs:88) or `homeRatePseudo` (:131)**: no value anywhere in repo code and no deterministic data estimator (they are shrinkage hyperparameters). Validation 'every U2 field present' would fail → per directive no file is written. Settles it: a repo-cited or sourced value for those two fields, or an approved deterministic tuning rule for them added to DIRECTIVE.md. |
| J2-U5 fail-closed nightly | DONE | nightly 'backtest' step run block extracted verbatim, run on 4 cases in a scratch copy; full suite | 1 on all 4 cases (by design); suite 0 | this commit | audit/job2/u5-failclosed.txt sha12 e22399b18c90: missing / unfitted / invalid JSON / fitted-but-empty → exit 1 + engine/backtest-status.json {status:BLOCKED}. Real entry point is .github/workflows/nightly.yml (engine/nightly.mjs never existed); `continue-on-error` removed; status file committed by the always() step; G9 in build-snapshot.mjs reads its `exit`. Found and fixed a fail-open in engine/backtest.mjs:68 loadPriorParams (accepted {} and ran to exit 0) — now validates the 18 U2 fields, ranges, provenance.fitted. Suite 314/314/0, 18.64 s, out sha12 b51a8b609039 |
| J2-U6 run once | **BLOCKED — not run** (U4 produced no params) | — | — | — | backtest cannot run without fitted params; nothing to report, no metric quoted |
| J2-U7 factor ledger | DONE | inline node: analyzeGame(tests/fixtures/engine-input.json, sha12 eb272475fc35) → out.factors (145 rows) classified; evaluator lines from `^\s{4}N: ()` in core/engine/factors.js | 0 | this commit | FACTOR_LEDGER.csv sha12 8676a4e00d85 (145 rows + header). Canonical file core/engine/factors.js @ 3f48f210fa13 (imported core/engine/index.js:12, called :178); site/core/engine/factors.js is a byte-identical NON-CANONICAL browser copy. **A 38 (inProjection) + B 61 (value shown, not in projection) + C 44 (never produces a value on this input; row 47 has no evaluator at all) + D 2 (duplicate priorKey: 42 restDiff dup of 41, 58 eastJetLagHome dup of 57) = 145.** Only the 38 A rows may be called "factors the engine uses". B/C split is input-dependent (feeds present in the fixture). |
| J2.5a-U1 minutes reproduce | DONE (Brown case UNVERIFIED) | numbered print of core/engine/minutes.js:10,71-100 and core/engine/index.js:130-139 + per-team sums from audit/before-snapshot.json | 0 | this commit | audit/job25/u1-minutes-repro.txt sha12 7b8f08b6a6e7. 241.5 = minutes.js:91 `240 * (1 + OT_MIN_FACTOR * pOT)` with OT_MIN_FACTOR 0.104 (:10) and pOT 0.06 (index.js:37-38) = 241.4976. Clamp is inside each IPF iteration (:97) so it holds within the solve; the sum is broken AFTER the solve: index.js:131 publishes minutes conditional on playing (scenario mixture, not sum-preserving) and index.js:138-139 subtracts blowout loss from starters and adds 0.4x to bench (not sum-preserving, no re-clamp). Real sums pre-adjust 241.3–248.9, published 237.1–242.9. Brown 109 pts / 170.6 PRA: no committed artifact; in the payload he is PHI/Out/0 min. |
| J2.5a-U2 capped water-filling | DONE | synthetic 9-man team through solveTeamMinutes (3 cases) + full suite | 0 | this commit | audit/job25/u2-waterfill.txt: no outs → sum 240.0, max 41.6; one out → 240.0; two starters out → 209.0 (every player at cap — infeasible, U3 must throw). core/engine/minutes.js: target 240.0 (REGULATION_MINUTES), waterFill() freezes at cap (MAX_PLAYER_MINUTES 42, p95+4, return cap), redistributes only among unfrozen, rounding residual to one unfrozen player; old IPF to 241.5 removed. Suite 314/314/0, 18.15 s, out sha12 55d23783ac98 |
| J2.5a-U3 hard invariants | DONE | proof.mjs: engineInput+analyzeGame on audit/before-snapshot.json games with snapshot-data daily.json (sha12 5e3b258a4bb1, generatedAt 2026-12-16T18:50:14Z) | 0 | this commit | audit/job25/u3-invariants.json sha12 8e49a942b94e: 3 of 3 games, 6 of 6 teams sum 240.0, max 32.0, 0 Out players with minutes. core/engine/minutes.js assertMinutesInvariants() THROWS on team sum != 240.0 ±0.1, player > 42.0, > 48, Out/Inactive > 0, non-roster > 0. core/engine/index.js post-solve: pass 1 raw = scenario mixture − blowout adj (old :131,:138-139), pass 2 waterFill to 240.0 with caps min(42, p95+4, returnCap), 0 for never-plays; assert before publish. Infeasible team → throw → no analysis → G7 blocks publish (fail closed). |
| J2.5a-U5 three tests | DONE | `timeout 180 node --test tests/*.test.mjs` | 0 | this commit | tests/gates.test.mjs: sum_equals_240, clamp_holds_after_rescale, inactive_player_gets_zero. Sabotage (sum/42/Out checks disabled) → all 3 red, restored → green. Suite 317/317/0, 11.62 s, out sha12 3b0b0949b18a |
| J2.5a-U4 rotation guards | DONE | analyzeGame on audit/before-snapshot.json games + suite | 0 | this commit | core/engine/minutes.js rotationWarnings(): G=2 slots, F=2, C=1, warn when per-slot minutes are off 48 ±0.5; published as analysis.minutesWarnings (never throws). audit/job25/u4-rotation.json sha12 6522538ca017: 18 of 18 team-position slots warn on real data — ESPN labels are coarse G/F/C (DAL lists no C), so the guard is informational, not a gate. Test `rotation guards: balanced slots silent, skewed slots warn`. Suite 318/318/0, 12.16 s, out sha12 b05e119f84c7 |
| J2.5a-U6 snapshot proof + stat ceilings | DONE | proof.mjs on audit/before-snapshot.json + snapshot-data daily.json sha12 5e3b258a4bb1 | 0 | this commit | audit/job25/u6-minutes-proof.json sha12 ef96664d5028 (CORRECTED J2.5c: the first proof, sha12 6e919dba9a33, passed the daily file to injuriesIndex, so it ran with no injury statuses; rerun with the payload's own injury lists — 13 Out players, all at 0 min, same sums): per-team minutes per player, **3 of 3 games pass all minutes invariants** (sums 240.0 ×6, max 32.0, 0 Out with minutes), max p90 pts 34.7, PRA 48.7. core/engine/players.js band(): N(mean,s) truncated to [0, ceiling] and renormalised (STAT_CEILINGS pts 60, reb 30, ast 25, fg3m 15, pra 85); band carries ceiling when it binds. Sabotage (cap=Infinity) → test red. Suite 319/319/0, 12.20 s, out sha12 5759a625ed0a. Not a live production snapshot: Worker/KV `latest` is unchanged until the next deploy (D12). |
| J2.5b confidence withheld | DONE | suite + sabotage (calibrated=true → red) | 0 | this commit | audit/job25/b-confidence.txt sha12 6f486e107ac5 prints the formula (confidence.js:3-11,23). zCalib(null)=0.5 on every game: no ECE. core/engine/index.js: analysis.confidence and players[].confidence = null unless input.calibration.ece is finite; analysis.confidenceStatus {status UNCALIBRATED, reason, terms} (no score). factors 141-145 and site/app.js read terms from confidenceStatus; UI shows "not graded: uncalibrated". wp range still uses the internal score (open note). Tests on real games via audit/daily.2026-12-16.slim.json (6-team subset of daily sha12 5e3b258a4bb1). Suite 321/321/0, 11.83 s, out sha12 03830cb37221 |
| J2.5c-U1 flat 70% injury factor | DONE — DISPROVED | grep + numbered print + pPlay tally of production payload | 0 | this commit | audit/job25/c-u1-injury-factor.txt sha12 1d6842ae0ceb: no flat 70% exists; STATUS_PRIOR at core/engine/minutes.js:6 is already a nominal per-status table (Probable 0.91, Questionable 0.50, Day-To-Day 0.70, Doubtful 0.02, Out 0.003). Payload: Active 0.995 ×63, Day-To-Day 0.7 ×1, Out 0.003 ×14. No code change. Real-game test now carries the payload injury list and asserts ≥10 Out players at 0 min. Suite 321/321/0, 12.54 s, out sha12 a67c1acd156a |
| J2.5b confidence | TODO | | | | |
| J2.5c injuries + market | TODO | | | | |
| J3 wiring (18, strict order) | LOCKED until J1, J2, J2.5 DONE | | | | |
| J4 | LOCKED | | | | |
| J5 propintel | LOCKED until J1–J3 closed | | | | |

## PARAMS SCHEMA (J2-U2; consumers only — no consumer, no field)
File shape: `{ "params": { ... } }` (engine/backtest.mjs:69). Type/unit as the consuming expression uses it.
| field | file:line | expected type/unit | where used |
|---|---|---|---|
| `params.priorSd` | engine/backtest.mjs:82 | number, pts/100 poss (Kalman prior SD for team rating) | kalmanTeam prior |
| `params.kalmanTau` | engine/backtest.mjs:82 | number, rating drift per game | kalmanTeam tau |
| `params.obsSd` | engine/backtest.mjs:82 | number, pts (per-game observation SD) | kalmanTeam obsSd |
| `params.poss` | engine/backtest.mjs:82 | number, possessions per game | kalmanTeam poss |
| `params.ptsHalfLife` | engine/backtest.mjs:88 | number, games (EWMA half-life) | paddedEwma |
| `params.ptsPadGames` | engine/backtest.mjs:88 | number, games (padding toward league mean) | paddedEwma |
| `params.carryover` | engine/backtest.mjs:104 | number, fraction of last season's net rating | season carry |
| `params.flaggedHcaWeight` | engine/backtest.mjs:114,273 | number, multiplier on HCA for flagged games | hcaScale; protocol record |
| `params.hca` | engine/backtest.mjs:115,206 | number, pts home-court advantage | marginModel; fitTuned start |
| `params.b2b` | engine/backtest.mjs:117 | number, pts per back-to-back | marginModel |
| `params.marginSd` | engine/backtest.mjs:118,203,207 | number > 0, pts (margin residual SD) | sdModel; fitTuned |
| `params.leaguePtsPrior` | engine/backtest.mjs:119 | number, pts per team-game | league mean fallback |
| `params.eloHome` | engine/backtest.mjs:122,141 | number, Elo points home bonus | pElo; Elo update |
| `params.homeRatePrior` | engine/backtest.mjs:131 | probability in [0,1] | home win-rate shrink |
| `params.homeRatePseudo` | engine/backtest.mjs:131 | number > 0, pseudo-games | home win-rate shrink |
| `params.eloK` | engine/backtest.mjs:143 | number > 0, Elo K | Elo update |
| `params.lambda` | engine/backtest.mjs:205,310,316 | number in [0,1], model-vs-market blend | fitTuned fallback; scoring |
| `params.totalSd` | engine/backtest.mjs:208,271 | number > 0, pts (total residual SD) | TOTAL_SD; fitTuned fallback |

## DEFECT LEDGER
| id | defect | evidence | status |
|---|---|---|---|
| D1 | minutes solver distributes 241.5, rescales after 42-min clamp | reproduced J2.5a-U1; fixed U2/U3; proof audit/job25/u6-minutes-proof.json | FIXED (in repo; not yet deployed) |
| D2 | contaminated starters (Naz Reid, Grayson Allen on CHA) | Dec 16 external audit. COUNTER-EVIDENCE in repo data: snapshot-data daily.json (2026-12-16, sha12 5e3b258a4bb1) — ESPN roster for CHA (team id 30, roster call HTTP 200) lists Reid 4396971 and Allen 3135045; their gamelogs (24 and 20 games) match CHA's schedule opponent-by-date 24/24 and 20/20, MIN 0, PHX 0. | DISPUTED: by the repo's roster source of truth they are Charlotte players this season. G3 enforces roster truth by athleteId (fixture a proves a real mismatch blocks); no name is hard-coded and no roster is hand-edited. Settles it: one look at ESPN/NBA.com CHA roster. |
| D3 | confidence 7.5/100 on unanalysed games | Dec 16 external audit | OPEN (J2.5b) |
| D4 | flat 70% injury factor | to grep in J2.5c | OPEN |
| D5 | Odds API 401 | to diagnose with one request in J2.5c | OPEN |
| D6 | engine/params.prior.json missing → backtest crash | J2-U1 proof (MISSING, exit 1) | BLOCKED (J2-U4: 2 unsourced fields) |
| D7 | engine/nightly.mjs, engine/weekly-trends.mjs absent | same ls | nightly: CLOSED (real entry = .github/workflows/nightly.yml, patched J2-U5); weekly-trends.mjs: OPEN (J4e) |
| D13 | engine/backtest.mjs ran to exit 0 on empty params (NaN walk) | J2-U5 case 4 | CLOSED (loadPriorParams validation) |
| D8 | OREB/DREB filled 0 not null (core/normalize.js:106) | prior session | OPEN |
| D9 | 0 of 18 v2 modules in live chain | census above | OPEN (J3) |
| D10 | untracked agent leftovers failed 2 tests | Step 0e run 1 | CLOSED: quarantined, not adopted |
| D11 | all 18 v2 modules imported at once via core/engine/v2/slate.js (remote session, outside directive order; a wave) | slate.js:8-25, snapshot.js:9 | OPEN: treated as wired-local only (counts 0); J3 must re-prove each module in order or unwire |
| D12 | deploy target moved off the canonical-URL account | wrangler.toml at a449cd7 | OPEN: owner decision (see DEPLOY TRUTH) |

## DECISIONS (one line each)
- G1 'today' = America/New_York calendar day of now (directive text), not core/normalize.js:9 slateDateET's 06:00 rollover.
- Gate tests live in a new test file tests/gates.test.mjs (a test file, not an engine module).
- Gate deploy note: worker changes reach nbalab only after D12 is resolved; Actions path (build-snapshot.mjs) is gated on next run.

## NEXT UNIT
J2.5c-U2 diagnose the Odds API 401 with exactly one request (proxy-injected key, never printed) and add a circuit breaker; then J2.5c-U3 ESPN primary market source with proportional no-vig.
