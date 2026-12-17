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
