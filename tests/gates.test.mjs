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
