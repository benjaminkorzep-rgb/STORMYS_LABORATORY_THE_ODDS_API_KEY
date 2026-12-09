import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as M from '../core/engine/v2/player-rates-v2.js';
import { playerRates } from '../core/engine/players.js';

const daily = JSON.parse(fs.readFileSync(new URL('./fixtures/live/daily.json', import.meta.url)));
const allPlayers = Object.values(daily.teams).flatMap(t => t.players);

test('context from live fixture: pace, priors, dispersion', () => {
  const ctx = M.buildContext(daily);
  assert.ok(ctx.teamGames.size > 100);
  assert.ok(ctx.pace.lgPoss > 90 && ctx.pace.lgPoss < 110, `lgPoss ${ctx.pace.lgPoss}`);
  for (const g of ['G', 'F', 'C']) assert.ok(ctx.priors[g], `prior ${g}`);
  assert.ok(ctx.priors.C.rates.REB > ctx.priors.G.rates.REB, 'centers rebound more per minute than guards');
  assert.ok(ctx.priors.G.rates.AST > ctx.priors.C.rates.AST, 'guards assist more');
  assert.ok(ctx.phi.PTS >= 1);
});

test('every live player gets finite rates and SEs for all 11 stats', () => {
  const ctx = M.buildContext(daily);
  let n = 0;
  for (const p of allPlayers) {
    const r = M.playerRatesV2(p, ctx, { opp: 'BOS' });
    assert.ok(r.stats, r.reason);
    for (const st of M.STATS) {
      const s = r.stats[st];
      assert.ok(Number.isFinite(s.rate) && s.rate >= 0, `${p.name} ${st} rate`);
      assert.ok(Number.isFinite(s.se) && s.se > 0, `${p.name} ${st} se`);
    }
    n++;
  }
  assert.ok(n > 150);
});

test('shrinkage: a 1-game player sits near the prior, a heavy-minutes player near his own rate', () => {
  const ctx = M.buildContext(daily);
  const rows = p => p.log.filter(r => r.min > 0);
  const heavy = allPlayers.reduce((a, b) => (rows(b).reduce((s, r) => s + r.min, 0) > rows(a).reduce((s, r) => s + r.min, 0) ? b : a));
  const rh = M.playerRatesV2(heavy, ctx, { usePace: false });
  assert.ok(rh.stats.PTS.shrink < 0.15, `heavy shrink ${rh.stats.PTS.shrink}`);
  const one = { id: 'x', name: 'One Game', pos: 'G', log: [{ date: '2026-12-01', min: 10, pts: 30, reb: 0, ast: 0, stl: 0, blk: 0, tov: 0, fga: 12, fta: 6, fg3a: 6, fg3m: 6, oreb: 0, dreb: 0, team: 'IND', oppAbbr: 'BOS' }] };
  const r1 = M.playerRatesV2(one, ctx, { usePace: false });
  assert.ok(r1.stats.PTS.shrink > 0.7);
  assert.ok(r1.stats.PTS.rate < 1.5 && r1.stats.PTS.rate > r1.stats.PTS.prior, 'pulled toward prior but above it');
  assert.ok(r1.stats['3PM'].components.fg3pct < 0.45, '6/6 from three does not survive 263-attempt padding');
});

test('pace adjustment scales rates by the expected game pace factor', () => {
  const ctx = M.buildContext(daily);
  const p = allPlayers.find(x => x.log.length > 10);
  const a = M.playerRatesV2(p, ctx, { opp: 'IND' }), b = M.playerRatesV2(p, ctx, { usePace: false });
  assert.ok(Math.abs(a.stats.PTS.rate / b.stats.PTS.rate - a.paceFactor) < 1e-9);
  const fake = { lgPoss: 100, teams: { A: { pace: 105 }, B: { pace: 95 } } };
  assert.ok(Math.abs(M.expectedGamePace(fake, 'A', 'B').poss - 99.75) < 1e-9);
  assert.equal(M.expectedGamePace(fake, 'X', 'Y').factor, 1);
});

test('OREB/DREB validity: fixture rows with oreb=dreb=0 but reb>0 are excluded; fallback split from REB', () => {
  assert.equal(M.orebDrebValid({ reb: 6, oreb: 0, dreb: 0 }), false);
  assert.equal(M.orebDrebValid({ reb: 6, oreb: 2, dreb: 4 }), true);
  const ctx = M.buildContext(daily);
  const p = allPlayers.find(x => x.log.some(r => r.min > 0 && r.reb > 0) && x.log.every(r => !(r.min > 0) || !M.orebDrebValid(r)));
  if (p) {
    const r = M.playerRatesV2(p, ctx);
    assert.ok(r.stats.OREB.derived);
    assert.ok(Math.abs(r.stats.OREB.rate + r.stats.DREB.rate - r.stats.REB.rate) < 1e-9);
  }
});

test('leak-free context: before= excludes later games', () => {
  const ctx = M.buildContext(daily, { before: '2026-11-01' });
  for (const g of ctx.teamGames.values()) assert.ok(g.date < '2026-11-01');
  const p = allPlayers.find(x => x.log.length > 15);
  assert.ok(M.playerRatesV2(p, ctx).games < p.log.filter(r => r.min > 0).length);
});

test('graceful gaps: no throws on missing data', () => {
  assert.equal(M.buildContext(null).ctx, null);
  assert.ok(M.buildContext({ teams: {} }).reason);
  const ctx = M.buildContext(daily);
  assert.equal(M.playerRatesV2(null, ctx).stats, null);
  assert.equal(M.playerRatesV2({ pos: 'G' }, null).stats, null);
  const rookie = M.playerRatesV2({ id: 'r', pos: '', log: [] }, ctx, { opp: 'ZZZ' });
  assert.equal(rookie.games, 0);
  assert.ok(Math.abs(rookie.stats.AST.rate - ctx.priors.LG.rates.AST) < 1e-12, 'no games → league prior');
  assert.equal(M.summarizeRates({ reason: 'x' }).per36, null);
  const sum = M.summarizeRates(M.playerRatesV2(allPlayers[0], ctx));
  assert.equal(Object.keys(sum.per36).length, 11);
});

test('rolling OOS: v2 beats players.js v1 on PTS/REB/AST/3PM, intervals roughly calibrated', () => {
  const ev = M.rollingEvaluate(daily, { configs: { v2: {} }, v1: playerRates });
  assert.ok(ev.rows > 1000);
  for (const st of ['PTS', 'REB', 'AST', '3PM']) {
    const d = ev.paired('v2', 'v1', st);
    assert.ok(d.diff + 2 * d.se < 0, `${st} v2−v1 ${d.diff}±${d.se}`);
  }
  for (const st of ['PTS', 'REB', 'AST', 'FGA']) {
    const c = ev.byConfig.v2[st].cov90;
    assert.ok(c > 0.85 && c < 0.99, `${st} 90% coverage ${c}`);
  }
});

test('tuneHalfLives is deterministic and keeps DARKO values unless beaten by >1 SE', () => {
  const t = M.tuneHalfLives(daily, { grid: [4, 13, 46] });
  for (const [st, row] of Object.entries(t.table)) {
    if (!row.darkoMinusBest) continue;
    if (row.darkoMinusBest.diff <= row.darkoMinusBest.se) assert.equal(row.chosen, M.DARKO_HALF_LIFE[st]);
  }
  assert.deepEqual(M.tuneHalfLives(daily, { grid: [4, 13, 46] }).chosen, t.chosen);
});

test('hot-hand diagnostic slopes are small (regression dominates)', () => {
  const h = M.hotHandDiagnostic(daily);
  for (const [st, v] of Object.entries(h)) if (v) assert.ok(Math.abs(v.slope) < 0.25, `${st} slope ${v.slope}`);
});
