import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as S from '../core/engine/v2/shooting.js';

const daily = JSON.parse(fs.readFileSync(new URL('./fixtures/live/daily.json', import.meta.url)));
const latest = JSON.parse(fs.readFileSync(new URL('./fixtures/live/latest.json', import.meta.url)));
const priors = S.fitPriors(daily);

test('special functions: beta cdf/quantile and beta-binomial pmf', () => {
  assert.ok(Math.abs(S.betaCdf(0.5, 2, 2) - 0.5) < 1e-9);
  assert.ok(Math.abs(S.betaQuantile(0.5, 3, 3) - 0.5) < 1e-6);
  let s = 0; for (let k = 0; k <= 10; k++) s += S.betaBinomPmf(k, 10, 3.5, 6.5);
  assert.ok(Math.abs(s - 1) < 1e-9);
  assert.ok(Math.abs(S.betaBinomPmf(3, 3, 1, 1) - 0.25) < 1e-9); // uniform prior => 1/(n+1)
});

test('betaPosterior: padding weight n/(n+K) and shrinkage direction', () => {
  const p = S.betaPosterior(17, 34, 0.36, 263);
  assert.equal(p.weight, Math.round(34 / 297 * 1e4) / 1e4);
  assert.ok(p.mean > 0.36 && p.mean < 0.5);
  assert.ok(p.ci90[0] < p.mean && p.mean < p.ci90[1]);
  const z = S.betaPosterior(0, 0, 0.36, 263);
  assert.equal(z.mean, 0.36); assert.equal(z.raw, null);
  assert.equal(S.betaPosterior(1, 2, null, 10), null);
});

test('fitBetaBinomial recovers concentration on synthetic data and reports no-variance case', () => {
  // deterministic synthetic: true p spread around .35 (sd .04 => K = .35*.65/.0016-1 ~ 141), large n so noise small
  const rows = []; for (let i = 0; i < 200; i++) { const p = 0.35 + 0.04 * Math.sqrt(2) * Math.sin(i * 2.399); rows.push({ m: Math.round(p * 5000), a: 5000 }); }
  const f = S.fitBetaBinomial(rows);
  assert.ok(f.k > 100 && f.k < 190, `k=${f.k}`);
  const flat = S.fitBetaBinomial(Array.from({ length: 10 }, () => ({ m: 35, a: 100 })));
  assert.equal(flat.k, null); assert.ok(flat.reason);
  assert.ok(S.fitBetaBinomial([]).reason);
});

test('fitPriors on live fixture: league/position means plausible, published K used', () => {
  assert.equal(priors.reason, null);
  assert.ok(priors.league.fg3.mean > 0.3 && priors.league.fg3.mean < 0.4);
  assert.ok(priors.league.ft.mean > 0.7 && priors.league.ft.mean < 0.85);
  assert.ok(priors.byPos.G.ft.mean > priors.byPos.C.ft.mean, 'guards out-shoot centers at the line');
  assert.ok(priors.byPos.C.fg2.mean > priors.byPos.G.fg2.mean, 'centers higher 2P%');
  assert.equal(priors.k.fg3, 263); assert.equal(priors.kSource.fg3, 'published');
  assert.equal(priors.kSource.ts, 'fixture-fit (UNVERIFIED)');
  assert.ok(priors.k.ts > 0);
  assert.equal(S.fitPriors({}).league, null);
});

test('playerShooting on every fixture player: finite estimates inside [0,1], shrinkage toward prior', () => {
  for (const T of Object.values(daily.teams)) for (const p of T.players) {
    const s = S.playerShooting(p, priors);
    for (const k of ['fg3', 'ft', 'fg2', 'ts']) { assert.ok(s[k].mean >= 0 && s[k].mean <= 1, `${p.name} ${k}`); if (s[k].raw != null) assert.ok(Math.abs(s[k].mean - s[k].prior) <= Math.abs(s[k].raw - s[k].prior) + 1e-4); }
    assert.ok(s.fg3aPerMin >= 0);
  }
  const empty = S.playerShooting({ id: 'x', pos: 'G', log: [] }, priors);
  assert.ok(empty.reason); assert.equal(empty.fg3.mean, priors.byPosRole['G|unknown']?.mean ?? priors.byPos.G.fg3.mean);
  assert.ok(S.playerShooting(null, priors).reason);
  assert.ok(S.playerShooting({ log: [] }, null).reason);
});

test('expected3PM: moments match pmf, pOver monotone, handles zero minutes and missing input', () => {
  const post = S.betaPosterior(80, 220, 0.36, 263);
  const e = S.expected3PM(post, 0.2, 32);
  const pm = e.pmf.reduce((s, v, k) => s + v * k, 0);
  assert.ok(Math.abs(pm - e.mean) < 0.03, `pmf mean ${pm} vs ${e.mean}`);
  assert.ok(e.pOver['0.5'] >= e.pOver['1.5'] && e.pOver['1.5'] >= e.pOver['2.5'] && e.pOver['2.5'] >= e.pOver['3.5']);
  assert.ok(e.p10 <= e.p50 && e.p50 <= e.p90);
  const z = S.expected3PM(post, 0.2, 0); assert.equal(z.mean, 0); assert.equal(z.pOver['0.5'], 0);
  assert.ok(S.expected3PM(null, 0.2, 30).reason);
});

test('team 3P luck on fixture teams: sign conventions and regression points', () => {
  const tg = S.buildTeamGames(daily);
  for (const abbr of Object.keys(daily.teams)) {
    const L = S.teamThreeLuck(daily, abbr, priors, { teamGames: tg });
    assert.equal(L.reason, null);
    for (const side of [L.defense, L.offense]) {
      if (!side.games) { assert.ok(side.reason); continue; }
      assert.ok(side.actual > 0.2 && side.actual < 0.5);
      // regressed projection lies between actual and league mean
      const lo = Math.min(side.actual, side.expectedLeague), hi = Math.max(side.actual, side.expectedLeague);
      assert.ok(side.projected >= lo - 1e-4 && side.projected <= hi + 1e-4);
      assert.ok(Math.sign(side.regressionPtsPerGame || 0) !== Math.sign(side.luckVsLeague || 0) || side.luckVsLeague === 0);
    }
  }
  assert.ok(S.teamThreeLuck(daily, 'XXX', priors).reason);
});

test('shootingForGame for each slate game in latest.json', () => {
  for (const g of latest.games) {
    const r = S.shootingForGame(daily, g.home.abbr, g.away.abbr, { priors });
    assert.equal(r.status, 'UNBACKTESTED');
    for (const side of [r.home, r.away]) {
      if (side.reason) continue;
      assert.ok(side.expected3PM > 5 && side.expected3PM < 25, `${side.team} ${side.expected3PM}`);
      assert.ok(side.players.length >= 5);
    }
  }
  const ovr = S.shootingForGame(daily, 'IND', 'MIA', { priors, minutes: { 4396993: 0 }, minMinutes: 0 });
  assert.equal(ovr.home.players.find(p => p.id === '4396993').mean, 0);
});

test('reliability curve (split-half) on this season: structure, monotone model curve, honest reason', () => {
  for (const stat of ['fg3', 'ft', 'fg2', 'ts']) {
    const c = S.reliabilityCurve(daily, stat);
    assert.ok(c.curve.length > 3);
    for (const pt of c.curve) if (pt.r != null) assert.ok(pt.r >= -1 && pt.r <= 1);
    assert.ok(c.stabilizationN != null || c.reason);
  }
  const ft = S.reliabilityCurve(daily, 'ft');
  assert.ok(ft.stabilizationN > 5 && ft.stabilizationN < 60, `FT stabilization ${ft.stabilizationN}`); // published K = 26
  const m = S.reliabilityCurve(daily, 'fg3').curve.map(p => p.model);
  for (let i = 1; i < m.length; i++) assert.ok(m[i] > m[i - 1]);
  assert.ok(S.reliabilityCurve({}, 'fg3').reason);
  assert.equal(S.reliabilityCurve(daily, 'fg3', { split: 'chrono' }).split, 'chrono');
});

test('split-half validation: EB beats raw first-half rates out of sample', () => {
  const v = S.splitHalfValidation(daily);
  for (const s of ['fg3', 'ft', 'fg2', 'ts']) {
    assert.ok(v.results[s].players >= 30);
    assert.ok(v.results[s].rmse.eb < v.results[s].rmse.raw, `${s}: eb ${v.results[s].rmse.eb} raw ${v.results[s].rmse.raw}`);
  }
  assert.ok(S.splitHalfValidation({}).reason);
});
