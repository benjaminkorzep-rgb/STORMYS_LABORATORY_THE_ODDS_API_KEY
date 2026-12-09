import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  normCdf, normInv, tCdf, chiSqSf, logLoss, brierScore, wilsonInterval, reliabilityBins, calibrationError,
  brierDecomposition, crpsNormal, crpsEmpirical, pitNormal, pitHistogram, intervalCoverage,
  plattFit, plattApply, isotonicFit, isotonicApply, dieboldMariano, evaluateBinary,
  reconstructGames, rollingBaseline, rollingRecalibration, runBaselineEvaluation,
} from '../core/engine/v2/calibration.js';

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);
const daily = JSON.parse(readFileSync(new URL('./fixtures/live/daily.json', import.meta.url), 'utf8'));

function lcg(seed) { let s = seed >>> 0; return () => ((s = (1664525 * s + 1013904223) >>> 0) / 4294967296); }

test('special functions match known values', () => {
  close(normCdf(0), 0.5, 1e-7); close(normCdf(1.96), 0.9750021, 1e-6);
  close(normInv(0.975), 1.959963985, 1e-7); close(normInv(0.001), -3.090232306, 1e-6);
  assert.equal(normInv(0), null);
  close(tCdf(2.228, 10), 0.975, 1e-4); close(tCdf(0, 5), 0.5, 1e-12);
  close(chiSqSf(3.841459, 1), 0.05, 1e-5); close(chiSqSf(16.918978, 9), 0.05, 1e-5);
});

test('log loss and Brier on hand-computed values; bad inputs degrade gracefully', () => {
  close(brierScore([0.8, 0.3], [1, 0]).value, (0.04 + 0.09) / 2);
  close(logLoss([0.8, 0.3], [1, 0]).value, -(Math.log(0.8) + Math.log(0.7)) / 2);
  assert.ok(Number.isFinite(logLoss([0], [1]).value)); // clipped, not Infinity
  assert.equal(brierScore([], []).value, null);
  const r = brierScore([0.5, NaN, 2, 0.5], [1, 1, 1, 'x']);
  assert.equal(r.n, 1);
  assert.equal(logLoss(null, null).value, null);
});

test('Wilson interval: textbook value and edge cases', () => {
  const w = wilsonInterval(5, 10);
  close(w.lo, 0.2365931, 1e-6); close(w.hi, 0.7634069, 1e-6);
  assert.equal(wilsonInterval(0, 10).lo, 0);
  close(wilsonInterval(10, 10).hi, 1, 1e-12); close(wilsonInterval(10, 10).lo, 0.7224672, 1e-6);
  assert.equal(wilsonInterval(1, 0), null);
});

test('Murphy/Stephenson decomposition is an exact identity; ECE of perfect forecaster ~0', () => {
  const rnd = lcg(3); const p = [], y = [];
  for (let i = 0; i < 4000; i++) { const pi = rnd(); p.push(pi); y.push(rnd() < pi ? 1 : 0); }
  for (const strategy of ['uniform', 'quantile']) {
    const d = brierDecomposition(p, y, { nBins: 10, strategy });
    close(d.identityError, 0, 1e-12);
    close(d.brier, brierScore(p, y).value, 1e-12);
  }
  const ce = calibrationError(p, y);
  assert.ok(ce.ece < 0.03, `ece ${ce.ece}`);
  const rb = reliabilityBins(p, y);
  assert.equal(rb.bins.reduce((s, b) => s + b.n, 0), 4000);
  assert.ok(rb.bins.filter((b) => b.insideWilson).length >= 8);
  // discrete forecasts isolated by bins: WBV = WBC = 0 (Murphy's original form)
  const d2 = brierDecomposition([0.25, 0.25, 0.75, 0.75], [0, 1, 1, 1], { nBins: 4 });
  close(d2.withinBinVariance, 0, 1e-15); close(d2.reliability, 0.0625, 1e-12);
  // overconfident forecaster has larger ECE
  const pOver = p.map((q) => Math.min(1, Math.max(0, 0.5 + 1.8 * (q - 0.5))));
  assert.ok(calibrationError(pOver, y).ece > 0.1);
});

test('CRPS: normal closed form vs numeric integral, empirical identity, fair version', () => {
  // numeric ∫ (F(x) - 1{x≥y})² dx
  const mu = 1, s = 2, y = 2.5; let num = 0; const dx = 0.001;
  for (let x = -30; x < 30; x += dx) { const F = normCdf((x + dx / 2 - mu) / s); num += (F - (x + dx / 2 >= y ? 1 : 0)) ** 2 * dx; }
  close(crpsNormal(mu, s, y), num, 1e-4);
  close(crpsNormal(0, 1, 0), (2 / Math.sqrt(2 * Math.PI)) - 1 / Math.sqrt(Math.PI), 1e-7);
  assert.equal(crpsNormal(0, 0, 1), null);
  // single sample → absolute error
  close(crpsEmpirical([3], 5), 2);
  // brute-force O(n²) check
  const xs = [1, 4, -2, 7, 3]; const yy = 2; let e1 = 0, e2 = 0;
  for (const a of xs) { e1 += Math.abs(a - yy); for (const b of xs) e2 += Math.abs(a - b); }
  close(crpsEmpirical(xs, yy), e1 / 5 - e2 / 50);
  close(crpsEmpirical(xs, yy, { fair: true }), e1 / 5 - e2 / 40);
  // large normal sample converges to closed form
  const rnd = lcg(9); const smp = [];
  for (let i = 0; i < 20000; i++) smp.push(mu + s * normInv(Math.min(0.999999, Math.max(1e-6, rnd()))));
  close(crpsEmpirical(smp, y), crpsNormal(mu, s, y), 0.03);
  assert.equal(crpsEmpirical([], 1), null);
});

test('PIT histogram and interval coverage on a calibrated synthetic forecaster', () => {
  const rnd = lcg(11); const mus = [], sig = [], ys = [], pits = [];
  for (let i = 0; i < 5000; i++) { const m = 10 * (rnd() - 0.5); const yv = m + 3 * normInv(Math.max(1e-9, rnd())); mus.push(m); sig.push(3); ys.push(yv); pits.push(pitNormal(m, 3, yv)); }
  const h = pitHistogram(pits);
  assert.equal(h.n, 5000); assert.ok(h.pValue > 0.001); close(h.variance, 1 / 12, 0.005);
  const cov = intervalCoverage(mus, sig, ys);
  for (const L of cov.levels) assert.ok(L.wilson.lo <= L.nominal && L.nominal <= L.wilson.hi, `level ${L.nominal}`);
  // too-sharp forecaster → U-shaped PIT, under-coverage
  const tight = intervalCoverage(mus, sig.map(() => 1.5), ys);
  assert.ok(tight.levels[2].empirical < 0.75);
  close(pitNormal(0, 1, 0, { discrete: true }), 0.5, 1e-12);
  assert.equal(pitHistogram([]).pValue, null);
  assert.equal(intervalCoverage([], [], []).n, 0);
});

test('Platt scaling recovers a known logistic distortion and is identity-ish on calibrated data', () => {
  const rnd = lcg(5); const raw = [], y = [];
  for (let i = 0; i < 6000; i++) {
    const z = 4 * (rnd() - 0.5); const truth = 1 / (1 + Math.exp(-z));
    raw.push(1 / (1 + Math.exp(-2 * z))); // overconfident: logit doubled
    y.push(rnd() < truth ? 1 : 0);
  }
  const m = plattFit(raw, y);
  assert.ok(m.converged); close(m.a, 0.5, 0.06); close(m.b, 0, 0.08);
  assert.ok(brierScore(raw.map((p) => plattApply(m, p)), y).value < brierScore(raw, y).value);
  assert.equal(plattFit([0.2, 0.3], [1, 1]).a, null); // one class only
  assert.equal(plattApply({ a: null, b: null }, 0.5), null);
});

test('isotonic PAV: textbook example, monotone output, ties, weights', () => {
  const m = isotonicFit([1, 2, 3, 4, 5], [1, 3, 2, 4, 3.5]);
  assert.deepEqual(m.blocks.map((b) => b.y), [1, 2.5, 3.75]);
  close(isotonicApply(m, 2.5), 2.5); close(isotonicApply(m, 0), 1); close(isotonicApply(m, 9), 3.75);
  const t = isotonicFit([1, 1, 2], [0, 1, 0]);
  assert.deepEqual(t.blocks.map((b) => +b.y.toFixed(6)), [0.333333]);
  const w = isotonicFit([1, 2], [1, 0], [3, 1]);
  close(w.blocks[0].y, 0.75);
  const rnd = lcg(2); const xs = [], ys = [];
  for (let i = 0; i < 500; i++) { const x = rnd(); xs.push(x); ys.push(rnd() < x ? 1 : 0); }
  const f = isotonicFit(xs, ys);
  for (let i = 1; i < f.y.length; i++) assert.ok(f.y[i] >= f.y[i - 1]);
  assert.equal(isotonicFit([], []).n, 0); assert.equal(isotonicApply({ x: [] }, 1), null);
});

test('Diebold–Mariano: detects a real difference, not a null one; handles degenerate input', () => {
  const rnd = lcg(21); const a = [], b = [], c = [];
  for (let i = 0; i < 400; i++) { const e = normInv(Math.max(1e-9, rnd())); a.push(e * e); b.push((e + 0.8) ** 2 + 0.1 * rnd()); c.push(e * e + 0.2 * (rnd() - 0.5)); }
  const r = dieboldMariano(a, b);
  assert.equal(r.better, 'A'); assert.ok(r.pValue < 0.001);
  assert.ok(dieboldMariano(a, c).pValue > 0.01);
  assert.equal(dieboldMariano(a, a).stat, null);
  assert.equal(dieboldMariano([1], [2]).reason, 'need ≥3 paired losses');
  const nw = dieboldMariano(a, b, { maxLag: 4 });
  assert.ok(Number.isFinite(nw.stat));
});

test('rolling baseline never uses same-day or future results', () => {
  const games = [];
  const teams = ['A', 'B', 'C', 'D'];
  for (let d = 1; d <= 12; d++) for (let k = 0; k < 2; k++) {
    const h = teams[(d + k) % 4], a = teams[(d + k + 1 + k) % 4];
    games.push({ id: `${d}${h}${a}`, date: `2026-01-${String(d).padStart(2, '0')}`, home: h, away: a, margin: (d * 7 + k * 3) % 21 - 10 });
  }
  const r1 = rollingBaseline(games, { minGames: 2 });
  // perturb the last date's outcomes: forecasts for that date must not change
  const g2 = games.map((g) => (g.date === '2026-01-12' ? { ...g, margin: g.margin + 50 } : g));
  const r2 = rollingBaseline(g2, { minGames: 2 });
  const last = (r) => r.forecasts.filter((f) => f.date === '2026-01-12').map((f) => f.pHome);
  assert.deepEqual(last(r1), last(r2));
  assert.ok(r1.forecasts.every((f) => f.pHome > 0 && f.pHome < 1));
  assert.equal(rollingBaseline(null).forecasts.length, 0);
  const rc = rollingRecalibration(r1.forecasts, { minTrain: 5 });
  assert.equal(rc.platt.length, r1.forecasts.length);
});

test('live fixture: reconstruction and full evaluation are consistent and deterministic', () => {
  const rec = reconstructGames(daily);
  assert.equal(rec.conflicts, 0);
  assert.ok(rec.games.length >= 150);
  assert.equal(new Set(rec.games.map((g) => g.id)).size, rec.games.length);
  const ev = runBaselineEvaluation(daily);
  assert.equal(ev.ok, true);
  assert.ok(ev.data.forecastable >= 100);
  const bin = ev.binary.raw;
  close(bin.decomposition.identityError, 0, 1e-6);
  assert.ok(bin.brier > 0 && bin.brier < 0.3 && bin.logLoss > 0.5 && bin.logLoss < 0.8);
  assert.ok(ev.margin.crpsNormalMean > 5 && ev.margin.crpsNormalMean < 15);
  assert.equal(ev.margin.pit.counts.reduce((s, c) => s + c, 0), ev.data.forecastable);
  for (const k of ['rawVsShrunk', 'rawVsClimatologyOOS', 'plattVsRaw', 'isotonicVsRaw'])
    assert.ok(Number.isFinite(ev.dieboldMariano[k].brier.pValue), k);
  assert.deepEqual(runBaselineEvaluation(daily), ev);
  // stored artifact matches a fresh run (headline numbers)
  const stored = JSON.parse(readFileSync(new URL('../docs/research/calibration-baseline.json', import.meta.url), 'utf8'));
  assert.equal(stored.binary.raw.brier, bin.brier);
  assert.equal(stored.data.forecastable, ev.data.forecastable);
  // empty / malformed inputs
  assert.equal(runBaselineEvaluation({}).ok, false);
  assert.equal(runBaselineEvaluation(null).ok, false);
  assert.equal(evaluateBinary([], []).n, 0);
});
