import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as W from '../core/engine/v2/wowy.js';

const daily = JSON.parse(fs.readFileSync(new URL('./fixtures/live/daily.json', import.meta.url)));

// ---- synthetic team: star S misses games 4-6; bench B only plays when S is out
const dates = ['2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06'];
const line = (date, min, pts, extra = {}) => ({ date, min, pts, reb: 2, ast: 1, fga: Math.round(pts / 2), fta: 2, tov: 1, team: 'SYN', ...extra });
const syn = {
  abbr: 'SYN',
  schedule: dates.map((d, i) => ({ date: d, pts: 110 + i, opp: 105, home: i % 2 === 0, oppAbbr: 'X' })),
  players: [
    { id: 'S', name: 'Star', starter: true, log: dates.slice(0, 3).map((d) => line(d, 34, 28)) },
    { id: 'A', name: 'Wing', starter: true, log: dates.map((d, i) => line(d, i < 3 ? 28 : 34, i < 3 ? 12 : 18)) },
    { id: 'B', name: 'Bench', starter: false, log: [line(dates[0], 0, 0), ...dates.slice(3).map((d) => line(d, 20, 8))] },
    { id: 'C', name: 'Big', starter: true, log: dates.map((d, i) => line(d, 30 + (i % 2), 14)) },
  ],
};

test('usageProxy = FGA + 0.44 FTA + TOV', () => {
  assert.equal(W.usageProxy({ fga: 10, fta: 5, tov: 2 }), 14.2);
  assert.equal(W.usageProxy(null), null);
});

test('findAbsences: missing dates and 0-minute lines both count', () => {
  const a = W.findAbsences(syn);
  const S = a.players.find((p) => p.id === 'S');
  assert.deepEqual(S.absences, dates.slice(3));
  const B = a.players.find((p) => p.id === 'B');
  assert.ok(B.zeroMin.includes(dates[0]));
  assert.equal(B.gp, 3);
});

test('rawTeamWowy: teammate deltas and team block for star', () => {
  const raw = W.rawTeamWowy(syn);
  const S = raw.players.find((p) => p.id === 'S');
  assert.equal(S.n_with, 3); assert.equal(S.n_without, 3);
  const A = S.teammates.find((t) => t.id === 'A');
  assert.equal(A.perGame.min.delta, 6);
  assert.equal(A.perGame.pts.delta, 6);
  const B = S.teammates.find((t) => t.id === 'B');
  assert.equal(B.playRate.with, 0); assert.equal(B.playRate.without, 1);
  assert.equal(S.team.pts.delta, 3);
});

test('EB shrinkage: shrunk is between 0 and raw delta, B in [0,1]', () => {
  const res = W.computeLeagueWowy(daily);
  let checked = 0;
  for (const t of Object.values(res.teams)) for (const P of t.players || []) for (const T of P.teammates) {
    const m = T.perGame.pts;
    if (m.shrunk == null) continue;
    assert.ok(m.shrink >= 0 && m.shrink <= 1);
    assert.ok(Math.abs(m.shrunk) <= Math.abs(m.delta) + 0.011);
    assert.ok(Math.sign(m.shrunk) === 0 || Math.sign(m.shrunk) === Math.sign(m.delta));
    checked++;
  }
  assert.ok(checked > 100);
  assert.ok(res.priors['perGame.min'].A > 0);
});

test('priors: no prior when too few pairs -> shrunk null with reason', () => {
  const pri = W.estimatePriors([W.rawTeamWowy(syn)], { minPriorPairs: 10000 });
  const out = W.applyShrinkage(W.rawTeamWowy(syn), pri);
  const m = out.players[0].teammates[0].perGame.min;
  assert.equal(m.shrunk, null);
  assert.equal(m.reason, 'no prior for metric');
});

test('live fixture: IND Haliburton WOWY has n_with/n_without and context', () => {
  const r = W.computeTeamWowy(daily.teams.IND, { daily });
  const H = r.players.find((p) => /Haliburton/.test(p.name));
  assert.ok(H);
  assert.equal(H.n_with + H.n_without, r.nGames);
  assert.ok(H.n_without >= 10);
  assert.ok('oppNetWith' in H.context && 'coOutWithout' in H.context);
  for (const T of H.teammates) assert.equal(typeof T.perGame.min.n_without, 'number');
});

test('redistribute: single player, live fixture, minutes conservation', () => {
  const pri = W.computeLeagueWowy(daily).priors;
  const T = daily.teams.IND;
  const H = T.players.find((p) => /Haliburton/.test(p.name));
  const r = W.redistribute(T.players, [H.id], { schedule: T.schedule, abbr: 'IND', priors: pri });
  assert.ok(['joint', 'single'].includes(r.method));
  assert.ok(r.teammates.length > 5);
  assert.ok(r.conservation.redistributedMin <= r.conservation.vacatedMin + 0.05);
  assert.ok(r.teammates.every((t) => !String(t.id).includes(H.id)));
});

test('redistribute: multi-player falls back to additive when no joint absences', () => {
  const r = W.redistribute(syn, ['S', 'C']);
  assert.equal(r.method, 'additive');
  assert.ok(r.notes.some((n) => /summed/.test(n)));
});

test('redistribute: synthetic joint case caps minute gains', () => {
  const r = W.redistribute(syn, ['S'], { minJoint: 3 });
  assert.equal(r.method, 'joint');
  assert.ok(r.conservation.redistributedMin <= r.conservation.vacatedMin + 0.05);
});

test('graceful failures never throw', () => {
  assert.equal(W.redistribute([], ['x']).reason, 'no team players');
  assert.equal(W.redistribute(syn, []).reason, 'no out players');
  assert.equal(W.redistribute(syn, ['nobody']).reason, 'out players not on roster');
  assert.equal(W.computeTeamWowy(null).reason, 'missing team or players');
  assert.equal(W.computeLeagueWowy({}).reason, 'missing daily.teams');
  assert.equal(W.rawTeamWowy({ abbr: 'E', players: [], schedule: [] }).reason, 'no team games');
  const d = W.diffOfMeans([1, 2], []);
  assert.equal(d.delta, null);
});

test('deterministic', () => {
  const a = JSON.stringify(W.computeTeamWowy(daily.teams.OKC ?? Object.values(daily.teams)[0]));
  const b = JSON.stringify(W.computeTeamWowy(daily.teams.OKC ?? Object.values(daily.teams)[0]));
  assert.equal(a, b);
});
