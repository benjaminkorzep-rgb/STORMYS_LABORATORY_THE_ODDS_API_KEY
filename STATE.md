# STATE.md — NBA Matchup Lab (Build 1) ledger

## RESUME PROTOCOL (obey on every send of any follow-up)
1. Read DIRECTIVE.md in full, then this file in full.
2. Compare `git rev-parse HEAD` and `git status --porcelain` to HEADER below. On mismatch: STOP and reconcile (record the reconciliation as a ledger row) before any other work.
3. Work only from the first non-DONE unit in UNIT LEDGER. Never redo a DONE unit. Never restart. Never deliver a thinner state than the last one.
4. Never re-litigate the Dec 16 PARK count: 0 of 18, official single fetch, payload generatedAt 2026-12-16T17:20:47Z — CLOSED.
5. Max 3 subagents per unit. No new modules, no new dependencies, $0. No invented numbers.

## HEADER
- head_commit: (the commit that contains this file; measurement SHA for Step 0 = c336145305ebe8eae4bc4ffa5efd0b2aff743e1a)
- branch: claude/nba-pregame-matchup-report-fvu96u
- directive_sha256: cfc757707d4e735a89de3e0f1b01c8411d6693a5309be00c9502d33730bc3223 (DIRECTIVE.md = v5 verbatim + 1/1 follow-up appended verbatim)
- last_updated_et: 2026-12-17 05:10 EST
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
| modules live | **0 of 18** (no file in worker/src, core/*.js, core/engine/*.js imports core/engine/v2/*; only grep hit is an ESPN URL `site/v2`) | `grep -rl "engine/v2\|from './v2/" worker/src core/*.js core/engine/*.js \| grep -v static.js \| wc -l` → 0 |
| test count | **235 / 235 pass, 0 fail, exit 0, 13.89 s** on clean tree at c336145 | `timeout 180 node --test tests/*.test.mjs` (output sha256[:12] 1ca00bc5e56d) |

### Test truth (Step 0e)
- Run 1 (dirty tree, untracked agent files present): exit 1, 12.87 s, tests 244 / pass 242 / fail 2. Both failures in untracked `tests/v2-fantasy.test.mjs` (`start/sit: P(A>B) symmetric and sensible` — 0.996 !== 1; `parametric fallback when logs are thin`). Output sha256[:12] a4bd0856ccf5.
- Untracked in-flight agent files quarantined (moved out of tree, preserved at session scratchpad `quarantine/`; not committed because "no new modules"): availability.js e0138e925446, fantasy.js b20a9364252d, player-dist.js 2296b637a40c, variance.js c17c9ee50ad8, docs/research/elo-v2.md 6c69b6a974d8, tests/v2-fantasy.test.mjs 7aaf3565d852. Status: UNVERIFIED / NOT ADOPTED.
- Run 2 (clean pinned tree c336145): **exit 0, 13.89 s, 235 / 235 / 0**, no failing tests. THIS IS THE ONLY TEST COUNT.
- tests/trends.test.mjs isolated ×3 (`timeout 60 node --test tests/trends.test.mjs`): exit 0 / 12.21 s, exit 0 / 13.29 s, exit 0 / 11.44 s; 13/13 each. Does not hang.
- ~~235 tests / 227 pass / 8 fail (v5)~~ STRUCK: not reproduced on pinned clean tree.
- ~~235/235 (outside re-run Dec 9)~~ STRUCK as an independent figure: superseded by the proof tuple above (same number, now proven here).

## DEPLOY TRUTH TABLE (Step 0b)
| account | visible to this session's token | Workers | KV | notes |
|---|---|---|---|---|
| 6a1df243… | NO (not returned by `GET /accounts`) | UNVERIFIED | UNVERIFIED | cannot inspect from here |
| 9bab84fc… | NO (not returned by `GET /accounts`) | UNVERIFIED | UNVERIFIED | cannot inspect from here |
| cd78dbf0… | YES | `nba-matchup`, `nba-probe` | `nba-matchup-SNAP` = f816dbba56a749bfb2c9d67158a29ee5 | holds production Worker + KV |

- worker/wrangler.toml: `name = "nba-matchup"`, `account_id = "cd78dbf0…"`, KV binding `SNAP` id `f816dbba…`, binding `AI`. → points at the account that holds production. No owner action needed. Not edited, not deployed.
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
| S0e test truth | DONE | `timeout 180 node --test tests/*.test.mjs` | 0 | c336145 (clean) | 235/235/0, 13.89 s, out 1ca00bc5e56d |
| J1-U0 audit/before-snapshot.json | TODO | | | | |
| J1-G1 … G10 | TODO | | | | |
| J1 join proof + 4 fixtures | TODO | | | | |
| J2-U1 … U7 | TODO | | | | |
| J2.5a-U1 … U6 minutes | TODO | | | | |
| J2.5b confidence | TODO | | | | |
| J2.5c injuries + market | TODO | | | | |
| J3 wiring (18, strict order) | LOCKED until J1, J2, J2.5 DONE | | | | |
| J4 | LOCKED | | | | |
| J5 propintel | LOCKED until J1–J3 closed | | | | |

## DEFECT LEDGER
| id | defect | evidence | status |
|---|---|---|---|
| D1 | minutes solver distributes 241.5, rescales after 42-min clamp | prior audit; to be reproduced in J2.5a-U1 | OPEN |
| D2 | contaminated starters (Naz Reid, Grayson Allen on CHA) | Dec 16 external audit | OPEN (J1 G3) |
| D3 | confidence 7.5/100 on unanalysed games | Dec 16 external audit | OPEN (J2.5b) |
| D4 | flat 70% injury factor | to grep in J2.5c | OPEN |
| D5 | Odds API 401 | to diagnose with one request in J2.5c | OPEN |
| D6 | engine/params.prior.json missing → backtest crash | `ls -la engine/` shows backfill.mjs, backtest.mjs, metrics.js only | OPEN (J2-U1) |
| D7 | engine/nightly.mjs, engine/weekly-trends.mjs absent | same ls | OPEN (J2-U5: confirm real nightly entry point) |
| D8 | OREB/DREB filled 0 not null (core/normalize.js:106) | prior session | OPEN |
| D9 | 0 of 18 v2 modules in live chain | census above | OPEN (J3) |
| D10 | untracked agent leftovers failed 2 tests | Step 0e run 1 | CLOSED: quarantined, not adopted |

## NEXT UNIT
J1-U0: fetch live snapshot once → `audit/before-snapshot.json` (from KV `latest` via Cloudflare API, the reachable production truth), commit. Then J1-G1.
