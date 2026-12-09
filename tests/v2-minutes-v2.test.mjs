import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  inferOT, blowoutShift, expectedBlowout, teamGames, playerSeries, detectReturn, trendOf, playerBaseline,
  fitToTarget, mixtureQuantiles, projectTeamMinutes, projectGameMinutes, fromSnapshotGame, backtestMinutes, PARAMS,
} from '../core/engine/v2/minutes-v2.js';

const FIX = new URL('./fixtures/live/', import.meta.url);
const daily = JSON.parse(fs.readFileSync(new URL('daily.json', FIX)));
const latest = JSON.parse(fs.readFileSync(new URL('latest.json', FIX)));

// ---------------------------------------------------------------- synthetic team builder
function synthTeam({ n = 30, players }) {
  const dates = Array.from({ length: n }, (_, i) => `2026-11-${String(i + 1).padStart(2, '0')}`).slice(0, Math.min(n, 30));
  const schedule = dates.map((d, i) => ({ date: d, pts: 110, opp: i % 2 ? 105 : 112, oppAbbr: 'XXX' }));
  const ps = players.map((p, k) => ({ id: String(k + 1), name: p.name || `P${k + 1}`, pos: p.pos || 'G', starter: !!p.starter,
    log: dates.map((d, i) => { const m = p.min(i, d); return m > 0 ? { date: d, min: m, teamPts: 110, oppPts: i % 2 ? 105 : 112, pf: 2 } : null; }).filter(Boolean).reverse() }));
  return { abbr: 'SYN', players: ps, schedule };
}
const v = i => [0, 4, -4, 2, -2][i % 5];
const tenMan = () => synthTeam({ players: [
  // minutes vary ±4 around each player's level, so observed maxima (caps) leave room to absorb absences
  { starter: true, min: (i) => 34 + v(i) }, { starter: true, min: (i) => 33 + v(i), pos: 'F' }, { starter: true, min: (i) => 32 + v(i), pos: 'F' },
  { starter: true, min: (i) => 31 + v(i), pos: 'C' }, { starter: true, min: (i) => 30 + v(i) }, { min: (i) => 22 + v(i) }, { min: (i) => 20 + v(i), pos: 'F' },
  { min: (i) => 16 + v(i), pos: 'C' }, { min: (i) => 12 + v(i) }, { min: (i) => (i % 3 === 0 ? 10 : 0), pos: 'F' },
] });

// ---------------------------------------------------------------- unit pieces
test('inferOT reads overtime from summed roster minutes', () => {
  assert.equal(inferOT(240), 0); assert.equal(inferOT(242), 0); assert.equal(inferOT(265), 1); assert.equal(inferOT(290), 2); assert.equal(inferOT(undefined), 0);
});

test('blowoutShift is 0 in close games, monotone, flat beyond 22', () => {
  assert.equal(blowoutShift(5), 0); assert.equal(blowoutShift(10), 0);
  assert.ok(Math.abs(blowoutShift(15) - 2.0) < 1e-9); assert.ok(Math.abs(blowoutShift(22) - 5.6) < 1e-9); assert.equal(blowoutShift(40), 5.6);
  assert.ok(blowoutShift(18) > blowoutShift(14));
  const e0 = expectedBlowout(0), e12 = expectedBlowout(12);
  assert.ok(e12.mean > e0.mean && e0.mean > 0 && e0.var > 0);
});

test('teamGames de-duplicates dates, filters by date, normalises OT', () => {
  const g = teamGames(daily.teams.MIA); const ds = g.map(x => x.date);
  assert.equal(new Set(ds).size, ds.length, 'no duplicate dates');
  assert.ok(ds.every((d, i) => i === 0 || d < ds[i - 1]), 'newest first');
  const before = teamGames(daily.teams.MIA, '2026-11-15'); assert.ok(before.every(x => x.date < '2026-11-15'));
  const ot = teamGames(daily.teams.BOS).find(x => x.ot > 0); if (ot) assert.ok(ot.scale < 1);
});

test('playerSeries keeps games from a previous team and adds blowout correction only to regular games', () => {
  const t = daily.teams.NO; const green = t.players.find(p => p.name === 'Jalen Green');
  const rows = playerSeries(green, teamGames(t));
  assert.ok(rows.some(r => !r.team && r.played), 'external games kept');
  const syn = synthTeam({ n: 4, players: [{ min: () => 34 }, { min: () => 8 }] });
  syn.schedule[0].pts = 140; syn.schedule[0].opp = 105; // 35-point blowout on day 1
  for (const p of syn.players) for (const r of p.log) if (r.date === syn.schedule[0].date) { r.teamPts = 140; r.oppPts = 105; }
  const g = teamGames(syn); const big = playerSeries(syn.players[0], g).find(r => Math.abs(r.margin) === 35);
  const small = playerSeries(syn.players[1], g).find(r => Math.abs(r.margin) === 35);
  assert.ok(big.adjMin > big.min); assert.equal(small.adjMin, small.min); assert.ok(small.w < 1);
});

test('detectReturn finds an absence spell and games since return', () => {
  const t = synthTeam({ players: [{ starter: true, min: (i) => (i >= 20 && i < 26 ? 0 : 34) }] });
  const g = teamGames(t); const r = detectReturn(playerSeries(t.players[0], g));
  assert.equal(r.gap, 6); assert.equal(r.gamesBack, 4); assert.ok(Math.abs(r.preBaseline - 34) < 0.5);
  const t2 = synthTeam({ players: [{ starter: true, min: (i) => (i >= 26 ? 0 : 34) }] });
  const r2 = detectReturn(playerSeries(t2.players[0], teamGames(t2)));
  assert.equal(r2.gamesBack, 0); assert.equal(r2.gap, 4);
});

test('ramp-up: first game back after a long absence is capped below the pre-absence baseline', () => {
  const t = synthTeam({ players: [{ starter: true, min: (i) => (i >= 24 ? 0 : 34) }] });
  const b = playerBaseline(t.players[0], teamGames(t));
  assert.ok(b.ramp && b.ramp.gamesBack === 0); assert.ok(Math.abs(b.mu - 0.72 * 34) < 0.6);
  assert.equal(b.role, 'starter');
});

test('trend detection: rising role is flagged and pulls the projection up', () => {
  const t = synthTeam({ players: [{ min: (i) => (i < 22 ? 14 : 28) }] }); // last 8 games at 28
  const played = playerSeries(t.players[0], teamGames(t)).filter(r => r.played);
  assert.equal(trendOf(played).label, 'rising');
  const b = playerBaseline(t.players[0], teamGames(t));
  assert.ok(b.mu > b.seasonEwma, 'trend weight lifts the mean toward last-5');
  const flat = synthTeam({ players: [{ min: (i) => 20 + (i % 2) }] });
  assert.equal(trendOf(playerSeries(flat.players[0], teamGames(flat)).filter(r => r.played)).label, 'stable');
});

test('role detection: starter / rotation / fringe / dnp-cd', () => {
  const t = synthTeam({ players: [{ starter: true, min: () => 34 }, { min: () => 18 }, { min: (i) => (i % 2 ? 6 : 0) }, { min: (i) => (i < 10 ? 5 : 0) }] });
  const g = teamGames(t); const roles = t.players.map(p => playerBaseline(p, g).role);
  assert.deepEqual(roles, ['starter', 'rotation', 'fringe', 'dnp-cd']);
  const none = playerBaseline({ id: 'x', log: [] }, g); assert.equal(none.role, 'dnp-cd'); assert.equal(none.reason, 'no games logged');
});

test('fitToTarget hits the target, respects caps, routes vacated minutes by position', () => {
  const e = [{ id: 'a', e: 34, cap: 40, pos: 'G' }, { id: 'b', e: 30, cap: 40, pos: 'G' }, { id: 'c', e: 30, cap: 40, pos: 'C' }, { id: 'd', e: 20, cap: 22, pos: 'C' }];
  const { alloc, met } = fitToTarget(e, new Set(['a']), 100);
  assert.ok(met); assert.ok(Math.abs(Object.values(alloc).reduce((s, x) => s + x, 0) - 100) < 0.05);
  assert.ok(alloc.d <= 22 + 1e-9); assert.ok(alloc.b - 30 > alloc.c - 30, 'guard absorbs more of a guard absence');
  const tight = fitToTarget([{ id: 'a', e: 10, cap: 12, pos: 'G' }], new Set(), 240); assert.equal(tight.met, false);
});

test('mixtureQuantiles: point mass at zero and monotone quantiles', () => {
  const [a, b, c] = mixtureQuantiles(0.5, 20, 5); assert.equal(a, 0); assert.ok(b >= 0 && c > b);
  const [x, y, z] = mixtureQuantiles(1, 30, 4); assert.ok(x < y && y < z); assert.ok(Math.abs(y - 30) < 0.2);
  assert.deepEqual(mixtureQuantiles(0, 30, 4), [0, 0, 0]);
});

// ---------------------------------------------------------------- team projection behaviour
test('team projection sums to 240 + 25·pOT and an Out star frees minutes for teammates', () => {
  const t = tenMan();
  const all = projectTeamMinutes(t, { pOT: 0.06 });
  assert.ok(Math.abs(all.sumMean - (240 + 25 * 0.06)) < 1.0, `sum ${all.sumMean}`);
  const out = projectTeamMinutes(t, { pOT: 0.06, statuses: { 1: 'Out' } });
  assert.ok(Math.abs(out.sumMean - all.sumMean) < 1.0);
  const p5 = id => out.players.find(p => p.id === id).mean - all.players.find(p => p.id === id).mean;
  assert.ok(p5('5') > 0 && p5('6') > 0); assert.equal(out.players.find(p => p.id === '1').mean, 0);
  assert.equal(out.players.find(p => p.id === '1').role, 'out');
});

test('questionable player: unconditional mean = pPlay × minutes-if-plays, ifSits lists beneficiaries', () => {
  const r = projectTeamMinutes(tenMan(), { statuses: { 1: 'Questionable' } });
  const q = r.players.find(p => p.id === '1');
  assert.ok(Math.abs(q.mean - q.pPlay * q.meanIfPlays) < 0.15); assert.ok(q.pPlay > 0.4 && q.pPlay < 0.6);
  assert.equal(r.ifSits.length, 1); assert.ok(r.ifSits[0].beneficiaries.length > 0);
  assert.ok(Math.abs(r.sumMean - (240 + 25 * PARAMS.defaultPOT)) < 2.0);
});

test('game script: a big favourite moves minutes from regulars to the bench and keeps the total', () => {
  const t = tenMan(); const close = projectTeamMinutes(t, { expMargin: 0 }), fav = projectTeamMinutes(t, { expMargin: 15 });
  const d = id => fav.players.find(p => p.id === id).mean - close.players.find(p => p.id === id).mean;
  assert.ok(d('1') < 0 && d('9') > 0); assert.ok(Math.abs(fav.sumMean - close.sumMean) < 0.5);
});

test('missing data returns a reason instead of throwing', () => {
  assert.equal(projectTeamMinutes(null).reason, 'no roster in daily.json');
  assert.ok(projectTeamMinutes({ abbr: 'X', players: [{ id: 1, log: [] }], schedule: [] }).reason.includes('no completed'));
  const g = projectGameMinutes({ home: daily.teams.IND, away: null }); assert.equal(g.away, null); assert.ok(g.home.players.length);
  assert.ok(fromSnapshotGame(null, latest.games[0]).reason);
});

// ---------------------------------------------------------------- live fixtures
test('live slate: every game projects both teams, constraints met, percentiles ordered, reasons present', () => {
  for (const g of latest.games) {
    const o = fromSnapshotGame(daily, g);
    for (const side of ['home', 'away']) {
      const t = o[side]; assert.ok(t && t.players.length, `${g.id} ${side}`);
      assert.ok(t.constraintMet, `${t.team} constraint`);
      assert.ok(Math.abs(t.sumMean - t.target) < 2.0, `${t.team} sum ${t.sumMean} vs ${t.target}`);
      for (const p of t.players) {
        assert.ok(p.p10 <= p.p50 && p.p50 <= p.p90, `${p.name} quantiles`); assert.ok(p.mean >= 0 && p.mean <= 48);
        assert.ok(typeof p.reason === 'string' && p.reason.length > 0);
        assert.ok(['starter', 'rotation', 'fringe', 'dnp-cd', 'out'].includes(p.role));
      }
      for (const inj of g.injuries.filter(i => i.team === t.team && /^out/i.test(i.status))) {
        const p = t.players.find(x => x.id === inj.id); if (p) assert.equal(p.mean, 0, `${inj.name} Out`);
      }
      assert.ok(t.rotationSize.projected >= 7 && t.rotationSize.projected <= 14);
    }
  }
});

test('live: deterministic output', () => {
  const a = JSON.stringify(fromSnapshotGame(daily, latest.games[1])), b = JSON.stringify(fromSnapshotGame(daily, latest.games[1]));
  assert.equal(a, b);
});

test('walk-forward on fixtures: v2 beats engine v1 minutes and stays within 0.15 MAE of simple baselines', () => {
  const r = backtestMinutes(daily, { lastN: 5 });
  assert.ok(r.n > 300 && r.games > 30);
  assert.ok(r.models.v2.mae < r.models.v1.mae, JSON.stringify(r.models));
  assert.ok(r.models.v2.mae < r.models.last5.mae + 0.15 && r.models.v2.mae < r.models.rg.mae + 0.15, JSON.stringify(r.models));
});
