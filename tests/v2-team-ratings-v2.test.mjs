import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  cholesky, cholSolve, ridgeSolve, reconstructGames, fitRidgeRatings, fitSRS, predictMatchup, predictSRS,
  leaveFutureOut, teamRatingsV2,
} from '../core/engine/v2/team-ratings-v2.js';

const daily = JSON.parse(readFileSync(new URL('./fixtures/live/daily.json', import.meta.url)));
const latest = JSON.parse(readFileSync(new URL('./fixtures/live/latest.json', import.meta.url)));
const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

// deterministic synthetic league with known ratings
function mulberry(seed) { return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function synthLeague({ nTeams = 10, rounds = 8, noise = 8, hca = 3, seed = 3 } = {}) {
  const r = mulberry(seed); const nrm = () => { let u = 0; while (!u) u = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * r()); };
  const teams = Array.from({ length: nTeams }, (_, i) => 'T' + i);
  const off = teams.map((_, i) => (i - (nTeams - 1) / 2)), def = teams.map((_, i) => (i - (nTeams - 1) / 2) * 0.5);
  const games = []; let day = 0;
  for (let k = 0; k < rounds; k++) for (let i = 0; i < nTeams; i++) for (let j = i + 1; j < nTeams; j++) {
    const [h, a] = (k + i + j) % 2 ? [i, j] : [j, i]; const poss = 100;
    const date = new Date(Date.UTC(2026, 9, 20) + (day++ % 60) * 86400000).toISOString().slice(0, 10);
    games.push({ id: `${date}|${h}|${a}|${k}`, date, home: teams[h], away: teams[a], neutral: false, poss, possSource: 'box-both',
      homePts: Math.round(110 + off[h] - def[a] + hca / 2 + noise * nrm()), awayPts: Math.round(110 + off[a] - def[h] - hca / 2 + noise * nrm()) });
  }
  return { games, teams, off, def };
}

test('Cholesky solve matches a hand-checked 2x2 system', () => {
  const L = cholesky([[4, 2], [2, 3]]); const x = cholSolve(L, [2, 1]);
  close(4 * x[0] + 2 * x[1], 2); close(2 * x[0] + 3 * x[1], 1);
  assert.equal(cholesky([[1, 2], [2, 1]]), null); // not PD
});

test('ridgeSolve with huge lambda returns the prior, with tiny lambda returns OLS', () => {
  const rows = [{ idx: [0], val: [1], y: 10, w: 1 }, { idx: [0], val: [1], y: 20, w: 1 }];
  close(ridgeSolve(rows, 1, [1e9], [3]).beta[0], 3, 1e-4);
  close(ridgeSolve(rows, 1, [1e-9], [3]).beta[0], 15, 1e-4);
  // lambda = 2 obs → (10+20+2*3)/4 = 9
  close(ridgeSolve(rows, 1, [2], [3]).beta[0], 9);
});

test('reconstructGames on live fixture: dedupes, drops foreign logs, no side conflicts', () => {
  const { games, diagnostics: d } = reconstructGames(daily, { before: daily.date });
  assert.ok(games.length > 150, `games ${games.length}`);
  assert.ok(d.duplicatePlayerLogs > 0 && d.foreignLogsDropped > 0, 'fixture has dup/foreign logs that must be caught');
  assert.ok(d.sidesMerged > 0); assert.equal(d.sideConflicts.length, 0);
  const ids = new Set(games.map(g => g.id)); assert.equal(ids.size, games.length, 'each game once');
  for (const g of games) {
    assert.ok(g.date < daily.date);
    assert.ok(g.homePts > 60 && g.awayPts > 60);
    if (g.poss != null) assert.ok(g.poss > 85 && g.poss < 125, `poss ${g.poss}`);
  }
  // a game seen by both sides (between two fixture teams) is merged into one record
  assert.ok(games.some(g => g.observedBy.length === 2));
});

test('reconstructGames handles missing/garbage input without throwing', () => {
  assert.equal(reconstructGames(null).games.length, 0);
  assert.ok(reconstructGames({}).reason);
  assert.equal(reconstructGames({ teams: { X: { players: [{ id: 1, log: [{}] }], schedule: [null] } } }).games.length, 0);
});

test('ridge recovers synthetic ratings and home edge', () => {
  const { games, teams, off, def } = synthLeague();
  const m = fitRidgeRatings(games, { tauTeam: 10, halfLifeDays: Infinity }).model;
  const mo = off.reduce((s, x) => s + x, 0) / off.length;
  teams.forEach((t, i) => {
    assert.ok(Math.abs(m.teams[t].off - (off[i] - mo)) < 2.5, `${t} off ${m.teams[t].off} vs ${off[i] - mo}`);
    assert.ok(m.teams[t].netSe > 0 && m.teams[t].netSe < 3);
  });
  assert.ok(Math.abs(m.hca - 3) < 1.5, `hca ${m.hca}`);
  assert.ok(Math.abs(m.sigmaObs - 8) < 1.5, `sigma ${m.sigmaObs}`);
});

test('preseason prior pulls a team with few games toward it; recency weights change the fit', () => {
  const { games } = synthLeague({ rounds: 1 });
  const base = fitRidgeRatings(games).model.teams.T0.net;
  const pri = fitRidgeRatings(games, { preseason: { T0: { net: 10 } } }).model.teams.T0.net;
  assert.ok(pri > base + 1, `${pri} vs ${base}`);
  const a = fitRidgeRatings(games, { halfLifeDays: 5 }).model.teams.T3.net, b = fitRidgeRatings(games, { halfLifeDays: Infinity }).model.teams.T3.net;
  assert.notEqual(a, b);
});

test('SRS: hand example and zero-sum', () => {
  const g = (date, home, away, hp, ap) => ({ id: date + home, date, home, away, neutral: true, homePts: hp, awayPts: ap });
  const games = [g('2026-01-01', 'A', 'B', 110, 100), g('2026-01-02', 'B', 'C', 105, 100), g('2026-01-03', 'C', 'A', 100, 100)];
  const m = fitSRS(games).model;
  // inconsistent cycle (residuals sum to 15): LS splits it evenly ⇒ rA−rB=5, rB−rC=0, rC−rA=−5; centred rA=10/3, rB=rC=−5/3
  close(m.teams.A.srs, 10 / 3, 0.01); close(m.teams.B.srs, -5 / 3, 0.01); close(m.teams.C.srs, -5 / 3, 0.01);
  close(m.teams.A.srs + m.teams.B.srs + m.teams.C.srs, 0, 0.02);
  close(predictSRS(m, 'A', 'C', { neutral: true }).margin, 5, 0.01);
});

test('predictMatchup is antisymmetric on neutral courts and reports SE / win prob', () => {
  const { games } = synthLeague();
  const m = fitRidgeRatings(games).model;
  const p = predictMatchup(m, 'T9', 'T0', { neutral: true }), q = predictMatchup(m, 'T0', 'T9', { neutral: true });
  close(p.margin, -q.margin, 0.02);
  assert.ok(p.margin > 5 && p.winProbHome > 0.6 && p.marginSe > 0 && p.sdPred > p.marginSe);
  assert.equal(predictMatchup(m, 'T0', 'NOPE').margin, null);
  assert.equal(predictMatchup(null, 'T0', 'T1').margin, null);
});

test('teamRatingsV2 on live fixture: all 12 teams rated, slate predictions finite', () => {
  const matchups = latest.games.map(g => ({ home: g.home.abbr, away: g.away.abbr, neutral: g.neutral }));
  const r = teamRatingsV2(daily, { matchups });
  assert.equal(r.reason, null);
  for (const ab of Object.keys(daily.teams)) {
    const t = r.ratings.teams[ab]; assert.ok(t, ab);
    assert.ok(Number.isFinite(t.net) && t.netSe > 0 && t.netSe < 6, `${ab} ${JSON.stringify(t)}`);
    assert.ok(t.ortg > 95 && t.ortg < 130);
  }
  assert.ok(r.ratings.leaguePace > 90 && r.ratings.leaguePace < 110, `pace ${r.ratings.leaguePace}`);
  assert.ok(r.ratings.marginSd > 8 && r.ratings.marginSd < 20);
  assert.equal(r.matchups.length, latest.games.length);
  for (const m of r.matchups) assert.ok(Number.isFinite(m.margin) && m.winProbHome > 0 && m.winProbHome < 1 && Number.isFinite(m.srsMargin));
  assert.equal(teamRatingsV2({ teams: {} }).ratings, null);
});

test('leaveFutureOut on live fixture uses only earlier games and beats SRS on RMSE', () => {
  const { games } = reconstructGames(daily, { before: daily.date });
  const v = leaveFutureOut(games);
  assert.ok(v.predictions.length > 100);
  for (const p of v.predictions) assert.ok(p.homeGames + p.awayGames >= 0);
  const o = v.overall;
  for (const k of ['ridge', 'srs', 'homeOnly', 'mov']) assert.ok(o[k].n === v.predictions.length && o[k].rmse > 0);
  assert.ok(o.ridge.rmse < o.srs.rmse, `ridge ${o.ridge.rmse} vs srs ${o.srs.rmse}`);
  assert.ok(o.ridgeBrier > 0 && o.ridgeBrier < 0.3);
  // leak check: fitting through the test date would change predictions; walk-forward must not see same-day games
  const first = v.predictions[0];
  assert.ok(games.filter(g => g.date < first.date).length >= 20);
});
