import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as B from '../core/engine/v2/blowout.js';

const daily = JSON.parse(fs.readFileSync(new URL('./fixtures/live/daily.json', import.meta.url)));
const latest = JSON.parse(fs.readFileSync(new URL('./fixtures/live/latest.json', import.meta.url)));
const fit = B.fitFromDaily(daily);

test('blowoutProbabilities: symmetric at pick-em, monotone in threshold, split sums', () => {
  const p = B.blowoutProbabilities({ spreadHome: 0, sd: 12.5 });
  assert.ok(p.ok);
  assert.equal(p.home.win15, p.away.win15);
  assert.ok(p.pAbs[15] > p.pAbs[20] && p.pAbs[20] > p.pAbs[25]);
  assert.ok(Math.abs(p.pAbs[15] - (p.home.win15 + p.away.win15)) < 2e-4);
  // pick-em, sd 12.5: 2·(1−Φ(14.5/12.5)) ≈ 0.246
  assert.ok(Math.abs(p.pAbs[15] - 0.246) < 0.005);
  const fav = B.blowoutProbabilities({ spreadHome: -10 });
  assert.ok(fav.home.win15 > fav.away.win15 && fav.pAbs[15] > p.pAbs[15]);
});

test('blowoutProbabilities: missing inputs return reason, never throw', () => {
  const p = B.blowoutProbabilities({});
  assert.equal(p.ok, false); assert.ok(p.reason);
  assert.equal(B.blowoutProbabilities({ spreadHome: 3, sd: -1 }).sd, B.DEFAULT_MARGIN_SD);
});

test('fitFromDaily on live fixture: starters/closers lose minutes in blowouts, SEs finite', () => {
  assert.ok(fit.ok, fit.reason);
  assert.ok(B.KNOT_GRID.includes(fit.knot));
  for (const role of ['closer', 'starter', 'bench', 'deepBench']) {
    const c = fit.roles[role];
    assert.ok(c.ok, role);
    for (const k of ['a', 'bWin', 'bLoss']) assert.ok(isFinite(c[k]) && isFinite(c.se[k]) && c.se[k] > 0, `${role}.${k}`);
  }
  assert.ok(fit.roles.closer.bWin < 0 && fit.roles.closer.bLoss < 0);
  assert.ok(fit.roles.starter.bWin < 0 && fit.roles.starter.bLoss < 0);
  // closers' slope is clearly negative (> 3 SE)
  assert.ok(fit.roles.closer.bWin / fit.roles.closer.se.bWin < -3);
  assert.ok(fit.empirical.teamGames > 100 && fit.empirical.abs15 > fit.empirical.abs25);
});

test('expectedMinuteShift: larger favourite => bigger closer loss; deep bench not negative trend', () => {
  const s0 = B.expectedMinuteShift({ role: 'closer', teamMarginMean: 0, sd: 12.5, curves: fit });
  const s15 = B.expectedMinuteShift({ role: 'closer', teamMarginMean: 15, sd: 12.5, curves: fit });
  assert.ok(s0.ok && s15.ok && s15.shift < s0.shift && s15.se > 0);
  const d0 = B.expectedMinuteShift({ role: 'deepBench', teamMarginMean: 0, curves: fit });
  const d15 = B.expectedMinuteShift({ role: 'deepBench', teamMarginMean: 15, curves: fit });
  assert.ok(d15.shift >= d0.shift);
  assert.equal(B.expectedMinuteShift({ role: null, teamMarginMean: 3 }).ok, false);
  assert.equal(B.expectedMinuteShift({ role: 'closer', teamMarginMean: null }).ok, false);
});

test('prior fallback is centred (zero shift at pick-em) and used when fit missing', () => {
  const s = B.expectedMinuteShift({ role: 'starter', teamMarginMean: 0 });
  assert.ok(s.ok && Math.abs(s.shift) < 1e-9 && s.se === null);
  assert.match(s.source, /UNVERIFIED/);
  assert.ok(B.expectedMinuteShift({ role: 'starter', teamMarginMean: 20 }).shift < 0);
});

test('fitFromDaily: graceful on empty / tiny inputs', () => {
  assert.equal(B.fitFromDaily(null).ok, false);
  assert.equal(B.fitFromDaily({ teams: {} }).ok, false);
});

test('fitHinge recovers a synthetic slope', () => {
  const rows = [];
  for (let g = 0; g < 200; g++) for (let p = 0; p < 3; p++) {
    const m = (g % 61) - 30, noise = ((g * 7 + p * 13) % 11) - 5;
    rows.push({ team: 'T', date: String(g), margin: m, dMin: 2 - 0.5 * Math.max(0, m - 10) - 0.3 * Math.max(0, -m - 10) + noise * 0.1 });
  }
  const f = B.fitHinge(rows, 10);
  assert.ok(Math.abs(f.bWin + 0.5) < 0.05 && Math.abs(f.bLoss + 0.3) < 0.05 && f.se.bWin > 0);
});

test('classifyRole thresholds', () => {
  assert.equal(B.classifyRole({ starter: false }, 32), 'closer');
  assert.equal(B.classifyRole({ starter: true }, 25), 'starter');
  assert.equal(B.classifyRole({ starter: false }, 18), 'bench');
  assert.equal(B.classifyRole({ starter: false }, 6), 'deepBench');
  assert.equal(B.classifyRole({}, null), null);
});

test('gameBlowout on a live slate game', () => {
  const g = latest.games[0];
  const out = B.gameBlowout({ spreadHome: g.odds?.spreadHome, marginMean: g.analysis?.margin?.mean, sd: g.analysis?.margin?.sd,
    home: daily.teams[g.home.abbr], away: daily.teams[g.away.abbr], curves: fit });
  assert.ok(out.ok);
  assert.ok(out.players.length > 10);
  assert.ok(out.players.some(p => p.role === 'closer' && p.shift != null));
  assert.equal(B.gameBlowout({}).ok, false);
});
