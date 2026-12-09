import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ELO_538, GLICKO2, reconstructGames, eloWinProb, movMultiplier, eloPrior, runElo, eloMatchup,
  glicko2Update, runGlicko2, glickoMatchup, scorePredictions, evaluateRatings, buildEloV2,
} from '../core/engine/v2/elo-v2.js';

const daily = JSON.parse(readFileSync(new URL('./fixtures/live/daily.json', import.meta.url)));
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} vs ${b}`);

test('Glickman 2022 worked example reproduces (r 1464.06, RD 151.52, sigma 0.05999)', () => {
  const S = GLICKO2.scale;
  const u = glicko2Update({ mu: 0, phi: 200 / S, sigma: 0.06 }, [
    { mu: -100 / S, phi: 30 / S, s: 1 }, { mu: 50 / S, phi: 100 / S, s: 0 }, { mu: 200 / S, phi: 300 / S, s: 0 }], 0.5);
  near(1500 + S * u.mu, 1464.06, 0.05, 'r'); near(S * u.phi, 151.52, 0.05, 'RD'); near(u.sigma, 0.05999, 1e-5, 'sigma');
});

test('538 formulas: win prob, MOV multiplier example, spread, carryover', () => {
  assert.equal(eloWinProb(0), 0.5);
  near(eloWinProb(100), 0.6401, 1e-4);
  // 538 footnote: GSW +218 elo_diff, won by 4 → (7^0.8)/(7.5+0.006*218)
  near(movMultiplier(4, 218), Math.pow(7, 0.8) / (7.5 + 1.308), 1e-12);
  near(eloPrior('MIA', { MIA: 1754 }), 1691.75, 1e-9);          // 538 article: (.75*1754)+(.25*1505) ≈ 1692
  assert.equal(eloPrior('X', null), ELO_538.init);
  const m = eloMatchup({ SA: 1592, MIA: 1500 }, 'SA', 'MIA');      // 538 example: (92+100)/28 ≈ 6.86
  near(m.spreadHome, 192 / 28, 1e-9);
});

test('Elo update is zero-sum and a home win raises home rating', () => {
  const r = runElo([{ date: '2026-10-20', home: 'A', away: 'B', homePts: 110, awayPts: 100, neutral: false }]);
  near(r.ratings.A + r.ratings.B, 3000, 1e-9); assert.ok(r.ratings.A > 1500);
  near(r.predictions[0].pHome, eloWinProb(100), 1e-12);
});

test('reconstructGames: live fixture deduped, date-ordered, sane scores', () => {
  const rec = reconstructGames(daily);
  assert.ok(rec.games.length > 150, 'games ' + rec.games.length);
  const keys = new Set(rec.games.map(g => g.date + [g.home, g.away].sort().join()));
  assert.equal(keys.size, rec.games.length, 'no duplicate games');
  for (let i = 1; i < rec.games.length; i++) assert.ok(rec.games[i - 1].date <= rec.games[i].date);
  for (const g of rec.games) { assert.ok(g.homePts >= 70 && g.homePts <= 170 && g.awayPts >= 70 && g.awayPts <= 170, JSON.stringify(g)); assert.notEqual(g.home, g.away); }
  assert.ok(rec.stats.bothSidesInFixture > 0);
  assert.ok(rec.dropped.every(d => d.reason));
  const cut = reconstructGames(daily, { asOf: '2026-11-15' });
  assert.ok(cut.games.every(g => g.date < '2026-11-15'));
});

test('reconstructGames: two-sided synthetic game merges and sums player logs', () => {
  const pl = (team, opp, home, pts, min) => ({ id: team + pts, log: [{ date: '2026-10-21', team, oppAbbr: opp, home, pts, min, teamPts: null, oppPts: null }] });
  const d = { teams: {
    AAA: { players: [pl('AAA', 'BBB', true, 60, 120), pl('AAA', 'BBB', true, 50, 120)], schedule: [] },
    BBB: { players: [pl('BBB', 'AAA', false, 55, 120), pl('BBB', 'AAA', false, 45, 120)], schedule: [] } } };
  const rec = reconstructGames(d);
  assert.equal(rec.games.length, 1);
  assert.deepEqual([rec.games[0].home, rec.games[0].homePts, rec.games[0].awayPts], ['AAA', 110, 100]);
});

test('missing data returns null + reason, never throws', () => {
  assert.equal(reconstructGames(null).games, null);
  assert.equal(buildEloV2({ teams: {} }).ok, false);
  assert.equal(eloMatchup({}, 'X', 'Y').pHome, null);
  assert.equal(glickoMatchup({}, 'X', 'Y').pHome, null);
  assert.equal(scorePredictions([]).n, 0);
  assert.equal(evaluateRatings([]).n, 0);
  assert.deepEqual(runGlicko2([]).ratings, {});
});

test('Glicko-2 on fixture: RD shrinks with games, probabilities valid', () => {
  const rec = reconstructGames(daily); const G = runGlicko2(rec.games);
  for (const [t, x] of Object.entries(G.ratings)) { assert.ok(x.rd > 0 && x.rd <= GLICKO2.rd0 + 1e-9, t); assert.ok(Number.isFinite(x.r)); }
  assert.ok(G.ratings.BOS.rd < 150, 'fixture team RD ' + G.ratings.BOS.rd);
  for (const p of G.predictions) assert.ok(p.pHome > 0 && p.pHome < 1);
  const m = glickoMatchup(G.ratings, 'BOS', 'MIA');
  assert.ok(m.pHome > 0 && m.pHome < 1 && Number.isFinite(m.spreadHome));
});

test('buildEloV2 end-to-end: ratings, history, matchup, prequential evaluation', () => {
  const o = buildEloV2(daily);
  assert.equal(o.ok, true);
  assert.ok(Object.keys(o.elo.ratings).length >= 12);
  assert.ok(o.elo.history.BOS.length > 10 && o.glicko.history.BOS.length > 10);
  const mean = Object.values(o.elo.ratings).reduce((s, x) => s + x, 0) / Object.keys(o.elo.ratings).length;
  near(mean, 1500, 1e-6, 'Elo conserves mean');
  const m = o.matchup('BOS', 'MIA');
  assert.ok(m.elo.pHome > 0 && m.elo.pHome < 1 && m.glicko.pHome > 0 && m.glicko.pHome < 1);
  const e = o.evaluation;
  assert.equal(e.all.elo.n, e.all.baseline50.n);
  near(e.all.baseline50.logLoss, Math.log(2), 1e-9); near(e.all.baseline50.brier, 0.25, 1e-12);
  for (const k of ['elo', 'glicko']) for (const f of ['logLoss', 'brier', 'accuracy']) assert.ok(Number.isFinite(e.all[k][f]), k + f);
  assert.ok(e.tauSweep.length === 4);
  assert.match(o.label, /UNBACKTESTED/);
});
