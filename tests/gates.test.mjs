// Job 1 data-integrity gate (G1–G10). Real production payload: audit/before-snapshot.json (KV `latest`,
// generatedAt 2026-12-17T10:00:47.042Z, sha256 f1c75a4e59ed…).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runGates, GATE_IDS } from '../core/snapshot.js';

const load = () => JSON.parse(readFileSync(new URL('../audit/before-snapshot.json', import.meta.url), 'utf8'));
const NOW = new Date('2026-12-17T10:01:00Z'); // 60 s after the payload's generatedAt; slate day 2026-12-17 ET

test('gate report has the contract shape and all ten gates', () => {
  const r = runGates(load(), { now: NOW });
  assert.deepEqual(Object.keys(r.per_gate), GATE_IDS);
  assert.equal(r.snapshot_age_sec, 13);
  assert.equal(typeof r.publish_blocked, 'boolean');
  for (const id of GATE_IDS) assert.ok(['PASS', 'FAIL', 'NOT_BUILT'].includes(r.per_gate[id].status), id);
});

test('G1 passes on the real production slate', () => {
  const r = runGates(load(), { now: NOW });
  assert.equal(r.per_gate.G1.status, 'PASS', JSON.stringify(r.per_gate.G1.examples));
});

test('G1 fails and blocks publish on a game from another day', () => {
  const s = load(); s.games[0].date = '2026-12-19T00:00Z';
  const r = runGates(s, { now: NOW });
  assert.equal(r.per_gate.G1.status, 'FAIL');
  assert.equal(r.per_gate.G1.examples[0].rule, 'gameDate');
  assert.equal(r.publish_blocked, true);
});

test('G1 fails on a duplicate game id', () => {
  const s = load(); s.games.push({ ...s.games[0] });
  const r = runGates(s, { now: NOW });
  assert.equal(r.per_gate.G1.status, 'FAIL');
  assert.ok(r.per_gate.G1.examples.some(e => e.rule === 'duplicateId'));
});

test('G1 fails when the snapshot is for a stale slate date', () => {
  const r = runGates(load(), { now: new Date('2026-12-18T12:00:00Z') });
  assert.equal(r.per_gate.G1.status, 'FAIL');
  assert.ok(r.per_gate.G1.examples.some(e => e.rule === 'slateDate'));
});

// G2 fixtures: the real payload predates espnSlateCount, so tests set it from the slate the payload itself recorded.
const withCount = s => { s.source.espnSlateCount = s.games.length; return s; };
test('G2 passes on a fresh payload with 200 scoreboard and matching count', () => {
  const r = runGates(withCount(load()), { now: NOW });
  assert.equal(r.per_gate.G2.status, 'PASS', JSON.stringify(r.per_gate.G2.examples));
});
test('G2 fails a snapshot aged 360 s (fixture b)', () => {
  const r = runGates(withCount(load()), { now: new Date('2026-12-17T10:06:47.042Z') });
  assert.equal(r.per_gate.G2.status, 'FAIL');
  assert.deepEqual(r.per_gate.G2.examples[0], { rule: 'age', snapshot_age_sec: 360, max: 300 });
  assert.equal(r.publish_blocked, true);
});
test('G2 fails when the scoreboard call was not HTTP 200', () => {
  const s = withCount(load()); s.source.calls.filter(c => c.name.startsWith('espn.scoreboard')).at(-1).status = 503;
  assert.ok(runGates(s, { now: NOW }).per_gate.G2.examples.some(e => e.rule === 'espnStatus'));
});
test('G2 fails when game count differs from the ESPN slate count, or the count is missing', () => {
  const s = withCount(load()); s.source.espnSlateCount += 1;
  assert.ok(runGates(s, { now: NOW }).per_gate.G2.examples.some(e => e.rule === 'gameCount'));
  assert.ok(runGates(load(), { now: NOW }).per_gate.G2.examples.some(e => e.rule === 'gameCount'));
});

// G3: roster source of truth = audit/rosters.2026-12-16.json (derived from snapshot-data daily.json, provenance inside).
const rosters = () => JSON.parse(readFileSync(new URL('../audit/rosters.2026-12-16.json', import.meta.url), 'utf8'));
test('G3 passes on the real payload against the ESPN roster source of truth', () => {
  const r = runGates(load(), { now: NOW, daily: rosters() });
  assert.equal(r.per_gate.G3.status, 'PASS', JSON.stringify(r.per_gate.G3.examples));
});
test('G3 fails without a roster source (cannot verify)', () => {
  assert.equal(runGates(load(), { now: NOW }).per_gate.G3.examples[0].rule, 'noRosterSource');
});
test('G3 blocks fixture (a): a CHA game whose starters include Reid and Allen while the roster puts them elsewhere', () => {
  const s = load(); const d = rosters(); const g = s.games[0];
  g.home.abbr = 'CHA';
  const contaminated = [{ id: '4396971', name: 'Naz Reid' }, { id: '3135045', name: 'Grayson Allen' }];
  g.analysis.players = g.analysis.players.filter(p => p.team === g.away.abbr)
    .concat(contaminated.map(p => ({ ...p, team: 'CHA', starter: true })));
  for (const p of contaminated) for (const t of Object.values(d.teams)) t.players = t.players.filter(x => x.id !== p.id);
  d.teams.MIN.players.push({ id: '4396971', name: 'Naz Reid', starter: true });
  d.teams.PHX.players.push({ id: '3135045', name: 'Grayson Allen', starter: true });
  const r = runGates(s, { now: NOW, daily: d });
  assert.equal(r.per_gate.G3.status, 'FAIL');
  assert.deepEqual(r.per_gate.G3.examples.filter(e => e.starter).map(e => [e.name, e.rosterTeam]), [['Naz Reid', 'MIN'], ['Grayson Allen', 'PHX']]);
  assert.equal(r.publish_blocked, true);
});
test('G3 fails a player whose team is not in the game', () => {
  const s = load(); s.games[0].analysis.players[0].team = 'BOS';
  assert.ok(runGates(s, { now: NOW, daily: rosters() }).per_gate.G3.examples.some(e => e.rule === 'teamNotInGame'));
});

test('G4 passes on the real payload (5 starters per team, no duplicates)', () => {
  assert.equal(runGates(load(), { now: NOW }).per_gate.G4.status, 'PASS');
});
test('G4 fails a team with 4 or 6 starters', () => {
  const s = load(); const g = s.games[0];
  g.analysis.players.find(p => p.team === g.home.abbr && p.starter).starter = false;
  const r = runGates(s, { now: NOW });
  assert.deepEqual(r.per_gate.G4.examples[0], { rule: 'starterCount', game: g.id, team: g.home.abbr, starters: 4 });
  g.analysis.players.filter(p => p.team === g.away.abbr && !p.starter).slice(0, 1).forEach(p => { p.starter = true; });
  assert.ok(runGates(s, { now: NOW }).per_gate.G4.examples.some(e => e.team === g.away.abbr && e.starters === 6));
});
test('G4 fails a duplicate player and a player on both teams', () => {
  const s = load(); const g = s.games[0]; const p = g.analysis.players.find(x => !x.starter);
  g.analysis.players.push({ ...p });
  assert.ok(runGates(s, { now: NOW }).per_gate.G4.examples.some(e => e.rule === 'duplicatePlayer'));
  g.analysis.players.pop(); g.analysis.players.push({ ...p, team: p.team === g.home.abbr ? g.away.abbr : g.home.abbr, starter: false });
  assert.ok(runGates(s, { now: NOW }).per_gate.G4.examples.some(e => e.rule === 'bothTeams'));
});

test('G5 fails the real payload: team minute sums off 240 by more than 1.0 (OT-inflated target, minutes.js:90)', () => {
  const r = runGates(load(), { now: NOW }).per_gate.G5;
  assert.equal(r.status, 'FAIL');
  assert.equal(r.team_sums.length, 6);
  assert.deepEqual(r.examples.filter(e => e.rule === 'teamSum').map(e => [e.team, e.sum]), [['IND', 242.9], ['POR', 237.7], ['DAL', 238.7], ['DEN', 237.1], ['ATL', 238.2]]);
});
const balance = s => { for (const g of s.games) for (const abbr of [g.home.abbr, g.away.abbr]) {
  const pl = g.analysis.players.filter(p => p.team === abbr); const sum = pl.reduce((t, p) => t + p.min.mean, 0);
  const top = pl.reduce((a, b) => (b.min.mean > a.min.mean ? b : a)); top.min.mean = Math.round((top.min.mean + 240 - sum) * 10) / 10;
} return s; };
test('G5 passes when every team sums to 240 and nobody exceeds the clamp', () => {
  const r = runGates(balance(load()), { now: NOW }).per_gate.G5;
  assert.equal(r.status, 'PASS', JSON.stringify(r.examples));
});
test('G5 fails a player above the 42-minute clamp', () => {
  const s = balance(load()); const pl = s.games[0].analysis.players.filter(p => p.team === s.games[0].home.abbr).sort((a, b) => b.min.mean - a.min.mean);
  pl[0].min.mean += 14; pl[1].min.mean -= 14; // sum preserved, top player pushed above 42
  const ex = runGates(s, { now: NOW }).per_gate.G5.examples;
  assert.ok(ex.some(e => e.rule === 'aboveClamp'), JSON.stringify(ex));
});
test('G5 fails a player outside 0..48', () => {
  const s = balance(load()); const pl = s.games[0].analysis.players.filter(p => p.team === s.games[0].home.abbr).sort((a, b) => b.min.mean - a.min.mean);
  pl[1].min.mean -= 5; pl[pl.length - 1].min.mean = -5; pl[0].min.mean += 10; // sum preserved (one player at -5 → range)
  const ex = runGates(s, { now: NOW }).per_gate.G5.examples;
  assert.ok(ex.some(e => e.rule === 'range'), JSON.stringify(ex));
});

test('G6 passes the real payload (spread, total, no-vig on every game)', () => {
  assert.equal(runGates(load(), { now: NOW }).per_gate.G6.status, 'PASS');
});
test('G6 blocks fixture (c): a game showing –/–/– without an exclusion code', () => {
  const s = load(); s.games[1].odds = { ...s.games[1].odds, spreadHome: null, total: null, noVigHome: null };
  const r = runGates(s, { now: NOW });
  assert.deepEqual(r.per_gate.G6.examples[0], { rule: 'unexplainedGap', game: s.games[1].id, missing: ['spreadHome', 'total', 'noVigHome'] });
  assert.equal(r.publish_blocked, true);
});
test('G6 accepts the same gap when the game carries MARKET_UNAVAILABLE', async () => {
  const { marketStatus } = await import('../core/snapshot.js');
  const s = load(); const g = s.games[1]; g.odds = { ...g.odds, noVigHome: null }; g.marketStatus = marketStatus(g);
  assert.deepEqual(g.marketStatus, { code: 'MARKET_UNAVAILABLE', missing: ['noVigHome'] });
  assert.equal(runGates(s, { now: NOW }).per_gate.G6.status, 'PASS');
});

test('G7 passes the real payload (analysis on all 3 games, no placeholder WHY)', () => {
  assert.equal(runGates(load(), { now: NOW }).per_gate.G7.status, 'PASS');
});
test('G7 blocks fixture (d): one game with the placeholder WHY text', () => {
  const s = load(); s.games[2].narrative.paras = ['No engine analysis for this game in the snapshot yet; showing the live market only.'];
  const r = runGates(s, { now: NOW });
  assert.deepEqual(r.per_gate.G7.examples, [{ rule: 'placeholderWhy', occurrences: 1 }]);
  assert.equal(r.publish_blocked, true);
});
test('G7 fails a game with no engine analysis', () => {
  const s = load(); s.games[0].analysis = null;
  assert.equal(runGates(s, { now: NOW }).per_gate.G7.examples[0].rule, 'noAnalysis');
});

// G8: payload census. Positive path uses the committed live fixture with v2 blocks built locally (wired-local only).
import { moduleCensus } from '../core/snapshot.js';
import { applyV2 } from '../core/engine/v2/slate.js';
const builtV2 = () => {
  const s = JSON.parse(readFileSync(new URL('./fixtures/live/latest.json', import.meta.url), 'utf8'));
  applyV2(s, JSON.parse(readFileSync(new URL('./fixtures/live/daily.json', import.meta.url), 'utf8')), { runCalibration: false });
  return s;
};
test('G8 blocks the real payload: analysis claimed with 0 of 18 modules live', () => {
  const r = runGates(load(), { now: NOW }).per_gate.G8;
  assert.equal(r.status, 'FAIL');
  assert.deepEqual(r.examples[0], { rule: 'tooFewModules', count: 0, of: 18, min: 10 });
});
test('G8 census on a locally built v2 snapshot: 16 blocks present; constant minutes stub and slate calibration not counted', () => {
  const c = moduleCensus(builtV2());
  assert.equal(c.of, 18);
  assert.ok(!c.modules.includes('minutes-v2') && !c.modules.includes('calibration'));
  assert.equal(c.count, 16);
  assert.equal(runGates(builtV2(), { now: NOW }).per_gate.G8.status, 'PASS');
});
test('G8 census drops a module whose block is an unavailable stub, constant, or unlabelled', () => {
  const s = builtV2(); s.games[0].analysis.v2.pace = { ok: false, reason: 'no data' };
  assert.ok(!moduleCensus(s).modules.includes('pace-v2'));
  const t = builtV2(); for (const g of t.games) g.analysis.v2.elo = { pHome: 0.5 };
  assert.ok(!moduleCensus(t).modules.includes('elo-v2'));
  const u = builtV2(); for (const g of u.games) delete g.analysis.v2.label;
  assert.equal(moduleCensus(u).count, 0);
});

test('G9 fails with no reference proof, missing params, or a non-zero backtest smoke exit', () => {
  assert.equal(runGates(load(), { now: NOW }).per_gate.G9.violation_count, 2);
  const r = runGates(load(), { now: NOW, reference: { paramsParsed: false, paramsError: 'ENOENT', backtestSmokeExit: 1 } }).per_gate.G9;
  assert.deepEqual(r.examples, [{ rule: 'params', file: 'engine/params.prior.json', paramsParsed: false, error: 'ENOENT' }, { rule: 'backtestSmoke', exit: 1 }]);
});
test('G9 passes only with parsed params and backtest smoke exit 0', () => {
  assert.equal(runGates(load(), { now: NOW, reference: { paramsParsed: true, backtestSmokeExit: 0 } }).per_gate.G9.status, 'PASS');
  assert.equal(runGates(load(), { now: NOW, reference: { paramsParsed: true, backtestSmokeExit: 1 } }).per_gate.G9.status, 'FAIL');
});

test('G10 passes the real payload: ESPN roster, internal roster and market slate agree', () => {
  assert.equal(runGates(load(), { now: NOW, daily: rosters() }).per_gate.G10.status, 'PASS');
});
test('G10 fails an internal player absent from the ESPN roster, a team with no roster, and a market for another team', () => {
  const s = load(); const d = rosters(); const g = s.games[0];
  d.teams[g.home.abbr].players = d.teams[g.home.abbr].players.filter(p => p.id !== g.analysis.players.find(x => x.team === g.home.abbr).id);
  delete d.teams[s.games[1].home.abbr];
  s.games[2].odds.details = 'BOS -4.5';
  const rules = runGates(s, { now: NOW, daily: d }).per_gate.G10.examples.map(e => e.rule);
  assert.deepEqual(rules, ['internalNotInEspn', 'teamMissingFromRoster', 'marketTeam']);
});
test('gate report totals reconcile (pass + fail + not_built = 10) and every gate is built', () => {
  const r = runGates(load(), { now: NOW, daily: rosters() });
  assert.equal(r.totals.pass + r.totals.fail + r.totals.not_built, 10);
  assert.equal(r.totals.not_built, 0);
});

// Job 1 (i) join rule: merges join only on (team, athleteId); never by name; league feed only via team-id crosswalk.
import { engineInput, injuriesIndex } from '../core/normalize.js';
test('join: a same-named player on another team, or a league record for another team, never sets status', () => {
  const daily = { generatedAt: '2026-12-16T18:50:14.677Z', teams: { IND: { players: [{ id: '1', name: 'Same Name', starter: true }] }, POR: { players: [] } } };
  const g = { id: 'G1', date: '2026-12-18T00:00Z', home: { id: '11', abbr: 'IND' }, away: { id: '22', abbr: 'POR' },
    injuries: [{ team: 'POR', name: 'Same Name', id: '9', status: 'Out' }, { team: 'POR', name: 'Same Name', id: '1', status: 'Out' }] };
  const idx = injuriesIndex({ injuries: [{ id: '22', abbreviation: 'POR', injuries: [{ athlete: { id: '1', displayName: 'Same Name' }, status: 'Out' }, { athlete: { id: '9', displayName: 'Same Name' }, status: 'Out' }] }] });
  const p = engineInput(g, daily, idx, {}).home.players[0];
  assert.equal(p.status, 'Active');
  assert.deepEqual([p.athleteId, p.teamId, p.teamAbbr, p.gameId, p.source, p.fetchedAt], ['1', '11', 'IND', 'G1', 'espn.roster+depth (daily.json)', '2026-12-16T18:50:14.677Z']);
  const idx2 = injuriesIndex({ injuries: [{ id: '11', abbreviation: 'IND', injuries: [{ athlete: { id: '1' }, status: 'Out' }] }] });
  assert.equal(engineInput({ ...g, injuries: [] }, daily, idx2, {}).home.players[0].status, 'Out');
});

// ---- J2.5a-U5: minutes invariants (core/engine/minutes.js waterFill + assertMinutesInvariants) ----
import { waterFill as wfU5, assertMinutesInvariants as amiU5, MAX_PLAYER_MINUTES as MAXU5 } from '../core/engine/minutes.js';
const rosterU5 = (raws, extra = {}) => raws.map((r, i) => ({ id: 'p' + i, status: 'Active', ...(extra[i] || {}) }));

test('sum_equals_240', () => {
  const ps = rosterU5(Array(10).fill(0));
  const raw = Object.fromEntries(ps.map((p, i) => [p.id, [36, 34, 32, 30, 28, 26, 24, 20, 18, 12][i]]));
  const m = wfU5(ps, raw, () => MAXU5);
  assert.equal(Math.round(Object.values(m).reduce((s, x) => s + x, 0) * 10) / 10, 240);
  assert.equal(amiU5(ps, m), 240);
  assert.throws(() => amiU5(ps, { ...m, p0: m.p0 + 1 }), /team sum/);
});

test('clamp_holds_after_rescale', () => {
  const ps = rosterU5(Array(8).fill(0));
  const raw = Object.fromEntries(ps.map((p, i) => [p.id, [46, 44, 30, 30, 28, 26, 20, 16][i]]));
  const m = wfU5(ps, raw, () => MAXU5);
  for (const v of Object.values(m)) assert.ok(v <= MAXU5 + 1e-9, `${v} > ${MAXU5}`);
  assert.equal(amiU5(ps, m), 240);
  assert.throws(() => amiU5(ps, { ...m, p0: 43, p7: m.p7 - (43 - m.p0) }), /> 42/);
});

test('inactive_player_gets_zero', () => {
  const ps = rosterU5(Array(9).fill(0), { 0: { status: 'Out' } });
  const raw = Object.fromEntries(ps.map((p, i) => [p.id, i === 0 ? 0 : 30]));
  const m = wfU5(ps, raw, p => (p.status === 'Out' ? 0 : MAXU5));
  assert.equal(m.p0, 0);
  assert.equal(amiU5(ps, m), 240);
  assert.throws(() => amiU5(ps, { ...m, p0: 5, p1: m.p1 - 5 }), /is Out/);
  assert.throws(() => amiU5(ps, { ...m, ghost: 3, p1: m.p1 - 3 }), /non-roster/);
});

// ---- J2.5a-U4: rotation guards warn (never throw) when a position slot is off 48 ±0.5 ----
import { rotationWarnings as rwU4 } from '../core/engine/minutes.js';
test('rotation guards: balanced slots silent, skewed slots warn', () => {
  const ps = [['G', 48], ['G', 48], ['F', 48], ['F', 48], ['C', 48]].map(([pos], i) => ({ id: 'r' + i, pos }));
  const even = Object.fromEntries(ps.map(p => [p.id, 48]));
  assert.deepEqual(rwU4(ps, even), []);
  const skew = { ...even, r4: 30, r0: 66 };
  const w = rwU4(ps, skew, { team: 'X' });
  assert.deepEqual(w.map(x => x.pos).sort(), ['C', 'G']);
  assert.equal(w.find(x => x.pos === 'C').perSlot, 30);
});

// ---- J2.5a-U6: stat ceilings truncate and renormalise ----
import { band as bandU6, STAT_CEILINGS as CEILU6 } from '../core/engine/players.js';
test('stat ceilings: no band value above pts60 reb30 ast25 3s15 pra85', () => {
  for (const [k, cap] of Object.entries(CEILU6)) {
    const b = bandU6(cap * 1.8, k, 6, 40);
    for (const x of [b.mean, b.p10, b.p90]) assert.ok(x <= cap, `${k} ${x} > ${cap}`);
    assert.equal(b.ceiling, cap);
  }
  const normal = bandU6(20, 'pts', 4, 32);
  assert.ok(normal.p10 < normal.mean && normal.mean < normal.p90 && normal.p90 < 60);
});

// ---- J2.5b: real-game path (audit/before-snapshot.json + audit/daily.2026-12-16.slim.json, a 6-team subset of
// snapshot-data daily.json sha12 5e3b258a4bb1) — minutes invariants and withheld confidence ----
import { injuriesIndex as injU7, engineInput as eiU7 } from '../core/normalize.js';
import { analyzeGame as agU7, DEFAULT_LEAGUE as DLU7 } from '../core/engine/index.js';
const realGames = (extra = {}) => {
  const snap = load(); const daily = JSON.parse(readFileSync(new URL('../audit/daily.2026-12-16.slim.json', import.meta.url), 'utf8'));
  const byTeam = {}; // league-injury feed rebuilt from the payload's per-game injury lists
  for (const g of snap.games) for (const i of g.injuries || []) (byTeam[i.team] ||= { abbreviation: i.team, injuries: [] }).injuries.push({ athlete: { id: i.id, displayName: i.name }, status: i.status, shortComment: i.detail, details: { returnDate: i.returnDate } });
  const ii = injU7({ injuries: Object.values(byTeam) }); const now = new Date(snap.generatedAt);
  return snap.games.map(g => { const gg = { ...g }; delete gg.analysis; return agU7({ ...eiU7(gg, daily, ii, { league: daily.league || DLU7, now }), ...extra }); });
};
test('real games: every team 240.0 min, none >42, Out = 0', () => {
  const as = realGames(); assert.equal(as.length, 3);
  assert.ok(as.flatMap(a => a.players).filter(p => /out/i.test(p.status)).length >= 10, 'real Out players present');
  for (const a of as) for (const t of new Set(a.players.map(p => p.team))) {
    const ps = a.players.filter(p => p.team === t);
    assert.equal(Math.round(ps.reduce((s, p) => s + p.min.mean, 0) * 10) / 10, 240, t);
    for (const p of ps) { assert.ok(p.min.mean <= 42, p.id); if (/out/i.test(p.status)) assert.equal(p.min.mean, 0, p.id); }
  }
});
test('confidence withheld while UNCALIBRATED, graded once ECE is supplied', () => {
  for (const a of realGames()) {
    assert.equal(a.confidence, null); assert.equal(a.confidenceStatus.status, 'UNCALIBRATED');
    assert.ok(a.confidenceStatus.terms && !('score' in a.confidenceStatus));
    for (const p of a.players) assert.equal(p.confidence, null);
  }
  const [c] = realGames({ calibration: { ece: 0.02 } });
  assert.equal(c.confidenceStatus.status, 'CALIBRATED'); assert.ok(Number.isFinite(c.confidence.score)); assert.match(c.confidence.grade, /^[ABCD]$/);
});

// ---- J2.5c-U3: proportional no-vig everywhere (incl. long favourites) ----
import { noVig as nvU3 } from '../core/engine/market.js';
test('noVig is proportional for every price, including favourites above 75%', () => {
  for (const [h, a] of [[-400, 320], [109, -129], [-299, 243], [-1000, 650]]) {
    const ph = h < 0 ? -h / (-h + 100) : 100 / (h + 100), pa = a < 0 ? -a / (-a + 100) : 100 / (a + 100);
    const r = nvU3(h, a); assert.equal(r.method, 'proportional'); assert.ok(Math.abs(r.p - ph / (ph + pa)) < 1e-12, `${h}/${a}`);
  }
  assert.ok(Math.abs(nvU3(-400, 320).p - 0.8 / (0.8 + 100 / 420)) < 1e-12);
});

// ---- J2-U4: params.prior.json is derived deterministically from in-repo tune data and passes the fail-closed loader ----
import { derivePriorParams as dppU4, loadPriorParams as lppU4, PRIOR_FIELDS as PFU4 } from '../engine/backtest.mjs';
test('derived prior params: deterministic, all 18 fields finite, equals committed params.prior.json', async () => {
  const a = await dppU4(), b = await dppU4();
  assert.deepEqual(a, b);
  assert.equal(PFU4.length, 18); for (const k of PFU4) assert.ok(Number.isFinite(a.params[k]), k);
  assert.equal(a.provenance.fitted, true); assert.match(a.provenance.inputsSha256, /^[0-9a-f]{64}$/);
  const committed = JSON.parse(readFileSync(new URL('../engine/params.prior.json', import.meta.url), 'utf8'));
  assert.deepEqual(committed, a);
  assert.deepEqual(lppU4(), a.params);
});
