// Engine v2 integrator: node --test tests/v2-slate.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { restDays, gameCalendar } from '../core/engine/v2/pace-v2.js';
import { applyV2, buildSlateV2, gameV2, slateSummaryV2, V2_LABEL } from '../core/engine/v2/slate.js';
import { renderV2 } from '../site/v2.js';

const load = p => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));
const fresh = () => ({ snap: load('./fixtures/live/latest.json'), daily: load('./fixtures/live/daily.json') });
const stripV2 = g => { const a = structuredClone(g.analysis); delete a.v2; for (const p of a.players || []) delete p.v2; return a; };

test('applyV2 attaches a v2 block to every fixture game', () => {
  const { snap, daily } = fresh();
  applyV2(snap, daily);
  assert.equal(snap.games.length, 4);
  for (const g of snap.games) {
    const v = g.analysis.v2;
    assert.equal(v.ok, true, v.reason);
    assert.equal(v.label, V2_LABEL);
    assert.ok(v.modulesOk.length >= 12, `only ${v.modulesOk.join(',')}`);
    assert.ok(v.playersAttached >= 10, `players attached ${v.playersAttached}`);
    assert.ok(v.market.available, 'market');
    assert.ok(v.scoreDist.ok, 'scoreDist');
    assert.ok(v.scoreDist.cover.pNoPush > 0 && v.scoreDist.cover.pNoPush < 1);
    assert.equal(v.scoreDist.joint, undefined, 'joint lattice must be trimmed');
    assert.ok(Number.isFinite(v.homeCourt.hca));
    assert.ok(Number.isFinite(v.pace.pace));
  }
});

test('applyV2 leaves every v1 number unchanged', () => {
  const { snap, daily } = fresh();
  const before = snap.games.map(g => structuredClone(g.analysis));
  applyV2(snap, daily);
  snap.games.forEach((g, i) => assert.deepEqual(stripV2(g), before[i]));
});

test('per-player v2 rows carry minutes, rates and fouls for rotation players', () => {
  const { snap, daily } = fresh();
  applyV2(snap, daily);
  const rot = snap.games.flatMap(g => g.analysis.players).filter(p => (p.min?.mean ?? 0) >= 20);
  assert.ok(rot.length > 20);
  const withAll = rot.filter(p => p.v2?.minutes && p.v2?.rates?.per36 && p.v2?.fouls);
  assert.ok(withAll.length / rot.length > 0.8, `${withAll.length}/${rot.length}`);
  for (const p of withAll) {
    assert.ok(p.v2.minutes.mean >= 0 && p.v2.minutes.mean <= 48, `${p.name} minutes ${p.v2.minutes.mean}`);
    assert.ok(p.v2.fouls.pFoulOut >= 0 && p.v2.fouls.pFoulOut <= 1);
  }
});

test('slate summary reports each slate-level module', () => {
  const { snap, daily } = fresh();
  applyV2(snap, daily, { runCalibration: true });
  const m = snap.method.v2;
  assert.equal(m.ok, true);
  for (const [k, s] of Object.entries(m.modules)) assert.equal(s, 'ok', `${k}: ${s}`);
  assert.ok(m.calibration && Number.isFinite(m.calibration.brier));
});

test('missing daily.json yields a reason, never a throw', () => {
  const { snap } = fresh();
  applyV2(snap, null);
  assert.equal(snap.method.v2.ok, false);
  for (const g of snap.games) assert.equal(g.analysis.v2.ok, false);
  assert.equal(slateSummaryV2(null).ok, false);
});

test('one broken team still lets the others run', () => {
  const { snap, daily } = fresh();
  const H = snap.games[0].home.abbr;
  daily.teams[H] = { abbr: H, players: [{ id: 'x', name: 'Bad Row', log: [{ min: 'NaN' }] }], schedule: null };
  applyV2(snap, daily);
  for (const g of snap.games) assert.equal(g.analysis.v2.ok, true);
  assert.equal(snap.games[1].analysis.v2.homeCourt.hca != null, true);
});

test('gameV2 handles a game with no analysis or odds', () => {
  const { snap, daily } = fresh();
  const ctx = buildSlateV2(daily, snap.games, { runCalibration: false });
  const g = { id: 'z', home: { abbr: snap.games[0].home.abbr }, away: { abbr: snap.games[0].away.abbr }, date: snap.games[0].date };
  const v = gameV2(ctx, g);
  assert.equal(v.ok, true);
  assert.equal(v.market.available, false);
  assert.equal(v.scoreDist.ok, false);
  assert.equal(gameV2(ctx, { id: 'q' }).ok, false);
});

test('renderV2 builds the section for fixture games and degrades without v2', () => {
  const { snap, daily } = fresh();
  assert.match(renderV2(snap.games[0], snap.method), /before engine v2 was wired in/);
  applyV2(snap, daily);
  for (const g of snap.games) {
    const html = renderV2(g, snap.method);
    assert.match(html, /UNBACKTESTED/);
    assert.match(html, /Score lattice/);
    assert.match(html, /Ridge team ratings/);
    assert.doesNotMatch(html, /undefined|NaN/);
  }
});

test('core v2 integrator has no node: imports (must run in Workers and browsers)', () => {
  const src = readFileSync(new URL('../core/engine/v2/slate.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /from ['"]node:/);
});

test('calibration is skipped unless asked for (heavy, Actions only)', () => {
  const { snap, daily } = fresh();
  applyV2(snap, daily);
  assert.match(snap.method.v2.modules.calibration, /skipped/);
  assert.equal(snap.method.v2.calibration, null);
});

test('pace rest days use the ET slate date, not the UTC tip date', () => {
  const { snap, daily } = fresh();
  applyV2(snap, daily);
  const cal = gameCalendar(daily);
  for (const g of snap.games) {
    assert.ok(g.date.slice(0, 10) !== snap.slateDate, 'fixture tips are after midnight UTC');
    assert.equal(g.analysis.v2.pace.homeRest, restDays(cal, g.home.abbr, snap.slateDate));
    assert.equal(g.analysis.v2.pace.awayRest, restDays(cal, g.away.abbr, snap.slateDate));
  }
});

test('referees with no crew posted do not count as a working module', () => {
  const { snap, daily } = fresh();
  for (const g of snap.games) g.officials = [];
  applyV2(snap, daily);
  for (const g of snap.games) assert.ok(!g.analysis.v2.modulesOk.includes('referees'), JSON.stringify(g.analysis.v2.referees.delta));
});

test('fouls and shooting report ok:false (or partial) when they produce nothing', () => {
  const { snap, daily } = fresh();
  const ctx = buildSlateV2(daily, snap.games);
  const g = structuredClone(snap.games[0]); g.home = { abbr: 'ZZZ' };
  const v = gameV2(ctx, g);
  assert.equal(v.fouls.ok, false);
  assert.ok(!v.modulesOk.includes('fouls'));
  assert.equal(v.shooting.home, null, 'unknown team has no shooting luck');
  assert.equal(v.shooting.partial, true);
  g.away = { abbr: 'YYY' };
  const w = gameV2(ctx, g);
  assert.equal(w.shooting.ok, false);
  assert.ok(!w.modulesOk.includes('shooting'));
});

test('the Worker writer never runs v2 (10 ms CPU budget)', () => {
  const src = readFileSync(new URL('../core/snapshot.js', import.meta.url), 'utf8');
  assert.match(src, /daily && writer !== 'worker'/);
});
