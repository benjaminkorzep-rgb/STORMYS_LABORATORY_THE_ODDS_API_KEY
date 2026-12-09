import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as M from '../core/engine/v2/market-v2.js';

const snap = JSON.parse(readFileSync(new URL('./fixtures/live/latest.json', import.meta.url), 'utf8'));
const near = (a, b, tol = 1e-4) => assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b}`);

// Test vectors cross-checked in Wolfram Language (FindRoot) for -161 / +136.
test('no-vig methods match Wolfram test vectors', () => {
  const qH = 161 / 261, qA = 100 / 236;
  near(M.noVigMultiplicative(qH, qA), 0.5927983);
  near(M.noVigAdditive(qH, qA), 0.5965647);
  near(M.noVigShin(qH, qA), 0.5965647);          // Shin == additive for two outcomes
  near(M.noVigPower(qH, qA), 0.5984656);
  near(M.noVigOddsRatio(qH, qA), 0.5967302);
  near(M.noVigWorstCase(qH, qA).homeBound, 0.5762712);
  near(M.spreadToWinProb(-3.5), 0.6161400, 1e-5);
  near(M.winProbToSpread(0.5927983), -2.7817781, 1e-4);
});

test('devig ordering and sums on a long favourite', () => {
  const d = M.devig(-1000, 650);
  assert.equal(d.method, 'multiplicative');
  assert.ok(d.methods.multiplicative < d.methods.additive && d.methods.additive < d.methods.power);
  assert.ok(d.worstCase.homeBound <= d.worstCase.homeMinMethod);
  for (const m of M.NOVIG_METHODS) assert.ok(d.methods[m] > 0 && d.methods[m] < 1);
});

test('graceful nulls on bad input', () => {
  assert.equal(M.devig(null, 120).pHome, null);
  assert.ok(M.devig('x', 120).reason);
  assert.equal(M.americanToProb(50), null);
  assert.equal(M.impliedTeamTotals(null, -3), null);
  assert.equal(M.analyzeMarket(null).available, false);
  assert.equal(M.classifyMovement({ spreadHome: -3 }).available, false);
  assert.equal(M.closingLineValue({ betAmerican: 120, side: 'x', closeMlHome: -110, closeMlAway: -110 }).clv, null);
  assert.equal(M.consensus([]).pHome, null);
});

test('implied team totals and empirical spread table', () => {
  assert.deepEqual(M.impliedTeamTotals(232.5, -3.5), { home: 118, away: 114.5, margin: 3.5 });
  near(M.spreadToWinProbEmpirical(-7.25), 0.727);
  near(M.spreadToWinProbEmpirical(7.25), 0.273);
  near(M.spreadToWinProbEmpirical(0), 0.5);
  assert.ok(M.spreadToWinProbEmpirical(-20) > 0.9);
});

test('consensus across synthetic books + spread/ML flag', () => {
  const books = [
    { name: 'A', mlHome: -150, mlAway: 130, spreadHome: -3.5, total: 220 },
    { name: 'B', mlHome: -145, mlAway: 125, spreadHome: -3, total: 221 },
    { name: 'C', mlHome: -400, mlAway: 300, spreadHome: -3.5, total: 220.5 }, // ML way off its spread
  ];
  const c = M.consensus(books);
  assert.equal(c.nBooks, 3); assert.equal(c.total, 220.5); assert.equal(c.spreadHome, -3.5);
  assert.ok(c.bookDispersion > 0.1);
  const flags = books.map(b => M.spreadMlConsistency(b)).filter(x => x.flagged).map(x => x.name);
  assert.deepEqual(flags, ['C']);
});

test('CLV', () => {
  const r = M.closingLineValue({ betAmerican: 120, side: 'home', closeMlHome: -110, closeMlAway: -110 });
  near(r.clv, 0.1); near(r.pCloseFair, 0.5);
  assert.equal(M.spreadClvPoints(-2.5, -4, 'home'), 1.5);
  assert.equal(M.spreadClvPoints(-2.5, -4, 'away'), -1.5);
});

test('live fixture: every game analyses without throwing', () => {
  for (const g of snap.games) {
    const a = M.analyzeMarket(g.odds);
    assert.equal(a.available, true);
    near(a.devig.pHome, g.odds.noVigHome, 1e-3);
    assert.equal(a.teamTotals.home + a.teamTotals.away, g.odds.total);
    assert.equal(a.movement.available, true);
    assert.equal(a.movement.reverseLineMovement.value, null);
    assert.equal(a.consistency.length, g.odds.books.length);
  }
});

test('live fixture: IND-MIA movement and TOR details warning', () => {
  const ind = snap.games.find(g => g.home.abbr === 'IND' || g.odds.details?.startsWith('IND'));
  const a = M.analyzeMarket(ind.odds);
  assert.equal(a.movement.delta.spread, -2);
  assert.equal(a.movement.label, 'moved_toward_home');
  assert.equal(a.movement.agreement, 'aligned');
  assert.ok(a.movement.path.jumps.length >= 1);
  const tor = snap.games.find(g => g.odds.details === 'TOR -5.5');
  assert.ok(M.analyzeMarket(tor.odds).warnings.some(w => w.includes('TOR -5.5')));
});
