import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  poissonTail, positionKey, fitPositionPriors, playerFoulRate, opponentDrawFactor, minutesGrid,
  poissonFoulProbs, policyDp, policyFoulProbs, analyzePlayerFouls, analyzeGameFouls, validateFoulModel, FOUL_OUT,
} from '../core/engine/v2/fouls.js';

const daily = JSON.parse(readFileSync(new URL('./fixtures/live/daily.json', import.meta.url)));
const allPlayers = Object.values(daily.teams).flatMap(t => t.players);
const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test('poissonTail matches closed form', () => {
  close(poissonTail(2, 1), 1 - Math.exp(-2));
  close(poissonTail(3, 0), 1);
  assert.equal(poissonTail(0, 5), 0);
  const lam = 3.5; let cdf = 0, t = Math.exp(-lam); for (let i = 0; i < 5; i++) { cdf += t; t *= lam / (i + 1); }
  close(poissonTail(lam, 5), 1 - cdf);
});

test('positionKey buckets', () => {
  assert.equal(positionKey('C'), 'C'); assert.equal(positionKey('F-C'), 'C');
  assert.equal(positionKey('SF'), 'F'); assert.equal(positionKey('PG'), 'G'); assert.equal(positionKey(undefined), 'G');
});

test('fitted priors on live fixture: C > F > G, finite shrinkage', () => {
  const pr = fitPositionPriors(allPlayers);
  for (const k of ['G', 'F', 'C']) { assert.ok(pr[k].fitted); assert.ok(pr[k].k >= 60 && pr[k].k <= 3000); }
  assert.ok(pr.C.pf36 > pr.F.pf36 && pr.F.pf36 > pr.G.pf36);
  assert.ok(pr.C.pf36 > 3.5 && pr.G.pf36 < 3.5);
});

test('fitPositionPriors falls back with empty input', () => {
  const pr = fitPositionPriors([]);
  assert.equal(pr.G.fitted, false); assert.ok(pr.G.reason);
});

test('EB rate shrinks toward prior and handles empty log', () => {
  const priors = { G: { alpha: 0.08 * 300, beta: 300, mean: 0.08 } };
  const r = playerFoulRate({ pos: 'G', log: [{ date: '2026-11-01', min: 30, pf: 6 }] }, { priors });
  close(r.ratePerMin, (24 + 6) / 330);
  assert.ok(r.pf36 < r.rawPf36 && r.pf36 > 0.08 * 36);
  const e = playerFoulRate({ pos: 'G', log: [] }, { priors });
  close(e.ratePerMin, 0.08); assert.ok(e.reason);
  const asOf = playerFoulRate({ pos: 'G', log: [{ date: '2026-11-01', min: 30, pf: 6 }] }, { priors, asOf: '2026-11-01' });
  assert.equal(asOf.games, 0);
});

test('opponentDrawFactor on fixture is near 1 and handles missing', () => {
  const o = opponentDrawFactor(daily, 'MIA');
  assert.ok(o.factor > 0.8 && o.factor < 1.2); assert.ok(o.ftr > 0 && o.ftrIndex > 0.5 && o.ftrIndex < 1.6);
  assert.equal(opponentDrawFactor(null, 'MIA').factor, 1);
  assert.equal(opponentDrawFactor(daily, 'XXX').factor, 1);
});

test('minutesGrid normalises and rejects junk', () => {
  const g = minutesGrid({ mean: 30, sd: 5 });
  close(g.reduce((s, x) => s + x.w, 0), 1);
  assert.equal(minutesGrid(null), null); assert.equal(minutesGrid({ mean: 0 }), null);
  assert.equal(minutesGrid([20, 30]).length, 2);
});

test('policy model is below plain Poisson in the tail and loses minutes', () => {
  const rate = 4.5 / 36, grid = minutesGrid({ mean: 34, sd: 4 });
  const po = poissonFoulProbs(rate, grid), pol = policyFoulProbs(rate, grid);
  assert.ok(pol.pFoulOut < po.pFoulOut && pol.pGe5 < po.pGe5);
  assert.ok(pol.minutesLost > 0 && pol.minutesLost < 6);
  assert.ok(pol.pGe4 >= pol.pGe5 && pol.pGe5 >= pol.pFoulOut);
  const d = policyDp(rate, 34); close(d.dist.reduce((a, b) => a + b, 0), 1, 1e-9);
  // With compliance 0 and restraint 1 the DP is a per-minute on/off Poisson mixture: ~Poisson(rate*intended), slightly overdispersed.
  const raw = policyDp(rate, 34, { compliance: 0, restraint: 1 });
  close(raw.pFoulOut, poissonTail(rate * 34, FOUL_OUT), 0.01); assert.ok(raw.pFoulOut >= poissonTail(rate * 34, FOUL_OUT));
  assert.ok(raw.expectedMinutes < 34 && raw.expectedMinutes > 31); // only foul-outs cost minutes here
});

test('analyzePlayerFouls on a live center and missing data', () => {
  const c = allPlayers.find(p => positionKey(p.pos) === 'C' && (p.log || []).length >= 10);
  const r = analyzePlayerFouls(c, { daily, oppAbbr: 'MIA' });
  for (const k of ['pGe4', 'pGe5', 'pFoulOut', 'expMinutesLost']) assert.ok(Number.isFinite(r[k]), k);
  assert.equal(analyzePlayerFouls(null).value, null);
  const none = analyzePlayerFouls({ pos: 'G', log: [] }, { daily });
  assert.equal(none.pGe5, null); assert.ok(none.reason);
});

test('analyzeGameFouls on fixture teams', () => {
  const g = analyzeGameFouls(daily, 'IND', 'MIA');
  assert.ok(g.home.players.length > 3 && g.away.players.length > 3);
  assert.ok(g.home.players[0].pGe5 >= g.home.players.at(-1).pGe5);
  assert.ok(g.home.expMinutesLost > 0);
  assert.ok(analyzeGameFouls(daily, 'IND', 'ZZZ').reason);
});

test('walk-forward validation: policy model calibrated and beats climatology', () => {
  const v = validateFoulModel(daily);
  assert.ok(v.n > 1500);
  const pol = v.models.policy, po = v.models.poisson;
  // plain Poisson overstates foul-outs (~3x); policy model within 40% of actual counts
  assert.ok(po.ge6 > 2 * v.actual.ge6);
  assert.ok(Math.abs(pol.ge5 - v.actual.ge5) / v.actual.ge5 < 0.4);
  assert.ok(Math.abs(pol.ge6 - v.actual.ge6) / v.actual.ge6 < 0.5);
  assert.ok(pol.brier5 < v.climatology.brier5 && pol.logloss5 < v.climatology.logloss5);
  assert.ok(pol.brier5 < po.brier5);
});
