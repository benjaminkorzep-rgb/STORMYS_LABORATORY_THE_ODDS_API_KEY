import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { crewRefereeEffects, estimateTau2, shrink, normName, indexTable, gameNoiseFromDaily, rowsFromRegisterCells, poolSeasons, REF_TABLE, DEFAULT_SIGMA } from '../core/engine/v2/referees.js';

const snap = JSON.parse(readFileSync(new URL('./fixtures/live/latest.json', import.meta.url)));
const daily = JSON.parse(readFileSync(new URL('./fixtures/live/daily.json', import.meta.url)));

test('normName handles suffixes, initials and jersey numbers', () => {
  assert.equal(normName('James Capers Jr.'), normName('James Capers'));
  assert.equal(normName('J.T. Orr'), normName('JT Orr'));
  assert.equal(normName('Karl Lane (#77)'), 'karl lane');
});

test('every official on the live slate matches the table', () => {
  for (const g of snap.games) {
    const r = crewRefereeEffects(g.officials);
    if (!g.officials.length) { assert.equal(r.delta, null); assert.match(r.reason, /not announced/); continue; }
    assert.deepEqual(r.unmatched, [], `${g.id}: ${r.unmatched}`);
    assert.equal(r.crew.length, g.officials.length);
    for (const s of ['total', 'fta', 'homeMargin']) assert.ok(Number.isFinite(r.delta[s]));
    assert.equal(r.label, 'UNBACKTESTED');
  }
});

test('default sigma: tau^2 <= 0 on embedded table, so deltas are exactly 0 (honest null result)', () => {
  const t = estimateTau2();
  for (const s of ['total', 'fta', 'homeMargin']) assert.ok(t[s] <= 0);
  const r = crewRefereeEffects(snap.games[0].officials);
  assert.deepEqual(r.delta, { total: 0, fta: 0, homeMargin: 0 });
  assert.match(r.reason, /tau\^2 <= 0/);
});

test('positive tau^2 override shrinks toward 0 and sums the crew', () => {
  const offs = snap.games[2].officials;
  const r = crewRefereeEffects(offs, { tau2: { total: 2, fta: 1, homeMargin: 1 } });
  const raw = r.crew.reduce((a, c) => a + c.raw.total, 0);
  assert.ok(Math.abs(r.delta.total) <= Math.abs(raw) + 1e-9);
  assert.ok(Math.abs(r.delta.total - r.crew.reduce((a, c) => a + c.shrunk.total, 0)) < 0.02);
  for (const c of r.crew) assert.ok(c.weight.total > 0 && c.weight.total < 1);
  assert.ok(r.sd.total > 0);
});

test('shrink math', () => {
  const z = shrink(4, 100, 1, 20); // k = 400, w = 0.2
  assert.ok(Math.abs(z.value - 0.8) < 1e-9);
  assert.ok(Math.abs(z.postVar - 0.8) < 1e-9);
  assert.equal(shrink(4, 100, 0, 20).value, 0);
  assert.equal(shrink(NaN, 100, 1, 20).value, 0);
});

test('edge cases never throw', () => {
  assert.equal(crewRefereeEffects(undefined).delta, null);
  assert.equal(crewRefereeEffects([]).delta, null);
  const r = crewRefereeEffects(['Nobody Real', null, { name: 'Scott Foster' }], { tau2: { total: 1, fta: 1, homeMargin: 1 } });
  assert.deepEqual(r.unmatched, ['Nobody Real']);
  assert.equal(r.crew.length, 1);
  const e = crewRefereeEffects(['X Y'], { table: [] });
  assert.match(e.reason, /no official matched/);
  assert.equal(estimateTau2([]).total, null);
});

test('gameNoiseFromDaily reproduces DEFAULT_SIGMA from the fixture', () => {
  const n = gameNoiseFromDaily(daily);
  assert.deepEqual(n.value, DEFAULT_SIGMA);
  assert.equal(gameNoiseFromDaily({}).value, null);
});

test('refresh helpers: register cells -> rows -> pooled table', () => {
  const cells = ['Test Ref', 'NBA', '10', '178', '47', '40', '231', '+1', '+2.0', '0', '-3.0', ...Array(19).fill('0'), '+1.5'];
  const rows = rowsFromRegisterCells([cells, ['short']]);
  assert.deepEqual(rows, [['Test Ref', 10, -3, 2, 1.5]]);
  const pooled = poolSeasons(rows, [['Test Ref', 30, 1, 0, -0.5]]);
  assert.deepEqual(pooled, [['Test Ref', 40, 0, 0.5, 0]]);
  assert.ok(indexTable(REF_TABLE).size >= 80);
});
