import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  DEFAULTS, paceScale, haMoments, tieProb, calibrateTiePull, buildJoint, coverProb, overProb, jointCoverOver,
  marginal, quantileTable, keyNumbers, marginTotalCorr, scoreDist, reconstructGames, validateSeason,
} from '../core/engine/v2/score-dist.js';

const daily = JSON.parse(fs.readFileSync(new URL('./fixtures/live/daily.json', import.meta.url)));
const latest = JSON.parse(fs.readFileSync(new URL('./fixtures/live/latest.json', import.meta.url)));
const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg ?? ''} ${a} vs ${b}`);

const EVEN = buildJoint({ margin: 0, total: 230, poss: 99 });
const FAV = buildJoint({ ptsH: 120, ptsA: 113, poss: 99 });

test('PMF is normalised, integer-valued and has no ties after OT', () => {
  for (const J of [EVEN, FAV]) {
    assert.ok(J.ok);
    near(J.cells.reduce((s, c) => s + c.p, 0), 1, 1e-9, 'sum');
    assert.ok(J.cells.every(c => Number.isInteger(c.h) && Number.isInteger(c.a) && c.p >= 0));
    assert.equal(J.cells.filter(c => c.h === c.a).length, 0);
  }
});

test('helpers: pace scale and (H,A) moments', () => {
  assert.equal(paceScale(99), 1); near(paceScale(99 * 1.21), 1.1, 1e-12); assert.equal(paceScale(null), 1);
  const m = haMoments(12, 18, 0); near(m.sH, Math.sqrt((144 + 324) / 4), 1e-12); near(m.r, (324 - 144) / (324 + 144), 1e-12);
});

test('tie pull is solved to hit the league OT target and lifts the tie rate', () => {
  const c = calibrateTiePull();
  assert.ok(!c.clamped && c.kappa > 0 && c.kappa < 0.5, JSON.stringify(c));
  assert.ok(c.baseTie < 0.035);                                // plain discretised normal ≈ 2.6 %
  assert.ok(tieProb(0, DEFAULTS.sdMargin, c.kappa) > tieProb(0, DEFAULTS.sdMargin, 0));
  near(EVEN.pOT, 0.0557, 0.004, 'even-game OT');               // ≈ league target × matchup factor
  assert.ok(FAV.pOT < EVEN.pOT);                               // OT falls with |spread| (Stern-type φ(μ/σ))
  const r = EVEN.p2OT / EVEN.pOT; assert.ok(r > 0.08 && r < 0.25, `2OT|OT ${r}`); // ~17 % RotoGrinders via NBAstuffer
});

test('symmetry: even game → 50 % win, 50 % cover at 0 with pushes impossible at half points', () => {
  let wp = 0; for (const c of EVEN.cells) if (c.h > c.a) wp += c.p;
  near(wp, 0.5, 1e-6);
  const c = coverProb(EVEN, -0.5); near(c.win, 0.5, 1e-6); assert.equal(c.push, 0);
  near(coverProb(EVEN, 0).push, 0, 1e-12);                     // no ties after OT → pick'em never pushes
});

test('cover/over: complementary, pushes only on integer lines, monotone in line', () => {
  for (const line of [-7.5, -7, -3, 2.5, 10]) {
    const c = coverProb(FAV, line); near(c.win + c.push + c.lose, 1, 1e-9);
    if (!Number.isInteger(line)) assert.equal(c.push, 0); else assert.ok(c.push > 0.01);
  }
  assert.ok(coverProb(FAV, -8.5).win < coverProb(FAV, -6.5).win);
  const o = overProb(FAV, 233); near(o.over + o.push + o.under, 1, 1e-9); assert.ok(o.push > 0.005);
  assert.ok(overProb(FAV, 228.5).over > overProb(FAV, 237.5).over);
  const home = overProb(FAV, 119.5, 'home'); assert.ok(home.over > 0.45 && home.over < 0.6);
  // half-point between integer lines: win(−6.5) = win(−7) + push(−7)
  near(coverProb(FAV, -6.5).win, coverProb(FAV, -7).win + coverProb(FAV, -7).push, 1e-12);
});

test('joint quadrants sum to 1 and ρ moves mass between them', () => {
  const q = jointCoverOver(FAV, -7.5, 233.5); near(Object.values(q).reduce((s, v) => s + v, 0), 1, 1e-9);
  const pos = buildJoint({ ptsH: 120, ptsA: 113, params: { rho: 0.3 } });
  const qp = jointCoverOver(pos, -7.5, 233.5);
  assert.ok(qp.coverOver > q.coverOver && qp.coverUnder < q.coverUnder);
  assert.ok(marginTotalCorr(pos) > 0.2 && Math.abs(marginTotalCorr(FAV)) < 0.06);
});

test('moments: SD of final margin ≈ σM (plus OT) and pace scaling widens it', () => {
  const Q = quantileTable(FAV);
  near(Q.margin.mean, 7, 0.3); near(Q.margin.sd, DEFAULTS.sdMargin, 0.6); near(Q.total.sd, DEFAULTS.sdTotal, 0.8);
  assert.ok(Q.total.mean > 233);                               // OT adds points
  assert.ok(Q.margin.q.p10 < Q.margin.q.p50 && Q.margin.q.p50 < Q.margin.q.p90);
  const fast = quantileTable(buildJoint({ ptsH: 120, ptsA: 113, poss: 110 }));
  assert.ok(fast.margin.sd > Q.margin.sd);
  const pmf = marginal(FAV, 'margin'); assert.ok(pmf.every(([x]) => x !== 0));
  assert.equal(keyNumbers(FAV, 5).length, 5);
});

test('scoreDist on live fixture games returns full block; agrees with v1 within MC/param tolerance', () => {
  for (const g of latest.games) {
    const A = g.analysis; if (!A?.pts) continue;
    const r = scoreDist({ ptsH: A.pts.home, ptsA: A.pts.away, poss: A.poss, spreadLine: A.cover?.line, totalLine: A.over?.line });
    assert.ok(r.ok, r.reason);
    for (const k of ['wpHome', 'pOT', 'cover', 'over', 'teamTotals', 'joint', 'ladder', 'quantiles', 'keyNumbers']) assert.ok(r[k] != null, k);
    near(r.wpHome, A.wp.model, 0.03, `wp ${g.id}`);
    if (A.cover?.pHome != null) near(r.cover.pNoPush, A.cover.pHome, 0.06, `cover ${g.id}`);
  }
});

test('graceful failure on missing / absurd input', () => {
  assert.equal(scoreDist({}).ok, false);
  assert.equal(scoreDist({ ptsH: 5, ptsA: 3 }).ok, false);
  assert.equal(buildJoint({ margin: 2, total: 220, params: { sdMargin: 0 } }).ok, false);
  assert.equal(coverProb(null, -3), null); assert.equal(overProb(FAV, NaN), null);
  assert.deepEqual(reconstructGames(null), []);
  assert.equal(validateSeason({ teams: {} }).ok, false);
});

test('validation on reconstructed 2026-27 games (fixture)', () => {
  const v = validateSeason(daily);
  assert.ok(v.ok && v.n >= 200, JSON.stringify(v).slice(0, 200));
  // residual SDs within a plausible band around the market-derived defaults
  assert.ok(v.fit.sdMarginResid > 12 && v.fit.sdMarginResid < 17);
  assert.ok(v.fit.sdTotalResid > 15 && v.fit.sdTotalResid < 23);
  assert.ok(Math.abs(v.fit.corrResid) < 0.2 && Math.abs(v.raw.corrMT) < 0.2);
  assert.ok(v.ot.known > 150 && v.ot.rate > 0.02 && v.ot.rate < 0.12);
});
