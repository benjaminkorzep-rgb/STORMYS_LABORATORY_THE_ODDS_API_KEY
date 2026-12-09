import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  reconstructGames, buildHomeCourtModel, hcaForGame, homeCourtForSlate,
  blendNormal, altitudeScale, PRIORS, LITERATURE_BY_SEASON,
} from '../core/engine/v2/home-court.js';

const daily = JSON.parse(fs.readFileSync(new URL('./fixtures/live/daily.json', import.meta.url)));
const latest = JSON.parse(fs.readFileSync(new URL('./fixtures/live/latest.json', import.meta.url)));
const ab = (x) => (typeof x === 'string' ? x : x?.abbr);

test('live: reconstructs every game, no duplicates, none on/after daily.date', () => {
  const r = reconstructGames(daily);
  assert.equal(r.reason, null);
  assert.ok(r.games.length >= 200, `games=${r.games.length}`);
  const keys = new Set(r.games.map(g => `${g.date}|${[g.home, g.away].sort()}`));
  assert.equal(keys.size, r.games.length);
  assert.ok(r.games.every(g => g.date < daily.date && Number.isFinite(g.margin) && g.home !== g.away));
  assert.ok(r.stats.logGroupsVerified > 0.8 * r.stats.logGroups, 'most summed logs equal box totals');
});

test('live: traded-player rows are attributed to the row team (BKN 2026-11-28 = TOR 124-100)', () => {
  const g = reconstructGames(daily).games.find(x => x.date === '2026-11-28' && x.away === 'BKN' && x.home === 'TOR');
  assert.deepEqual([g.home, g.homePts, g.awayPts], ['TOR', 124, 100]);
});

test('live: league likelihood has SE, posterior lies between prior and data and is tighter', () => {
  const m = buildHomeCourtModel(daily);
  const { prior, likelihood: L, posterior: Q, blendCheck } = m.league;
  assert.ok(L.se > 0 && L.se < 2);
  const lo = Math.min(prior.mean, L.estimate), hi = Math.max(prior.mean, L.estimate);
  assert.ok(Q.mean >= lo - 1e-9 && Q.mean <= hi + 1e-9);
  assert.ok(Q.sd < prior.sd && Q.sd < L.se);
  assert.ok(Math.abs(blendCheck.mean - Q.mean) < 0.05, 'joint fit ≈ closed-form normal blend');
  assert.equal(m.status, 'unbacktested');
});

test('live: team effects heavily shrunk (≥ 0.9 of prior variance kept)', () => {
  const m = buildHomeCourtModel(daily);
  for (const t of Object.values(m.teams)) {
    assert.ok(t.shrinkage >= 0.9, JSON.stringify(t));
    assert.ok(Math.abs(t.posterior.mean) < 0.5);
  }
});

test('live: per-game output for latest.json slate carries components, prior and posterior', () => {
  const slate = latest.games.map(g => ({ home: ab(g.home), away: ab(g.away), neutral: !!g.neutral }));
  const { model, games } = homeCourtForSlate(daily, slate);
  assert.ok(!('_cov' in model));
  assert.equal(games.length, slate.length);
  for (const g of games) {
    const c = g.components;
    assert.ok(Math.abs(g.hca - (c.league + c.team + c.altitude)) < 0.02);
    assert.ok(g.hca > 0 && g.hca < 4 && g.sd > 0);
    assert.ok(g.league.prior && g.league.posterior && g.team.prior && g.team.posterior);
  }
});

test('altitude: separate component for DEN/UTA only, scaled by elevation gap', () => {
  const m = buildHomeCourtModel(daily);
  assert.ok(hcaForGame(m, { home: 'DEN', away: 'MIA' }).components.altitude > 0.8);
  assert.ok(hcaForGame(m, { home: 'UTAH', away: 'BOS' }).components.altitude > 0.6);
  assert.equal(hcaForGame(m, { home: 'BOS', away: 'DEN' }).components.altitude, 0);
  assert.equal(altitudeScale('UTA', 'DEN'), 0);
  assert.ok(altitudeScale('DEN', 'UTAH') < 0.25);
  assert.equal(hcaForGame(m, { home: 'BOS', away: 'MIA' }).altitude, null);
});

test('neutral site removes every home term', () => {
  const m = buildHomeCourtModel(daily);
  const r = hcaForGame(m, { home: 'DEN', away: 'IND', neutral: true });
  assert.equal(r.hca, 0); assert.deepEqual(r.components, { league: 0, team: 0, altitude: 0 });
});

test('missing / thin data falls back to priors with a reason, never throws', () => {
  for (const d of [null, {}, { teams: {} }]) {
    const m = buildHomeCourtModel(d);
    assert.ok(m.reason);
    assert.equal(m.league.posterior.mean, PRIORS.league.mean);
    assert.equal(hcaForGame(m, { home: 'BOS', away: 'MIA' }).hca, PRIORS.league.mean);
  }
  const early = buildHomeCourtModel(daily, { asOf: '2026-10-23' });
  assert.match(early.reason, /non-neutral games/);
  assert.equal(hcaForGame(null, { home: 'A', away: 'B' }).hca, null);
  assert.equal(hcaForGame(buildHomeCourtModel(daily), {}).hca, null);
});

test('synthetic: recovers a known HCA from many games', () => {
  // 10 teams, double round robin x4, true h = 3, ratings spread, deterministic noise
  const T = ['AAA', 'BBB', 'CCC', 'DDD', 'EEE', 'FFF', 'GGG', 'HHH', 'III', 'JJJ'];
  const r = Object.fromEntries(T.map((t, i) => [t, i - 4.5]));
  let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const gauss = () => Math.sqrt(-2 * Math.log(rnd())) * Math.cos(2 * Math.PI * rnd());
  const teams = Object.fromEntries(T.map(t => [t, { players: [], schedule: [] }]));
  let day = 0;
  for (let rep = 0; rep < 4; rep++) for (const h of T) for (const a of T) if (h !== a) {
    const date = new Date(Date.UTC(2026, 9, 20) + (day++) * 3600e3 * 6).toISOString().slice(0, 10) + `-${day}`;
    const m = Math.round(r[h] - r[a] + 3 + 12 * gauss());
    teams[h].schedule.push({ date, venueTeam: h, home: true, oppAbbr: a, pts: 110 + m, opp: 110 });
  }
  const m = buildHomeCourtModel({ date: '2099-01-01', teams }, { priors: { league: { ...PRIORS.league, sd: 100 } } });
  assert.ok(Math.abs(m.league.likelihood.estimate - 3) < 3 * m.league.likelihood.se, JSON.stringify(m.league.likelihood));
  assert.ok(m.league.likelihood.se < 0.9);
});

test('blendNormal and literature table sanity', () => {
  const b = blendNormal({ mean: 2, sd: 1 }, { estimate: 0, se: 1 });
  assert.equal(b.mean, 1); assert.ok(Math.abs(b.sd - Math.SQRT1_2) < 1e-12); assert.equal(b.weightOnData, 0.5);
  assert.equal(blendNormal({ mean: 2, sd: 1 }, null).mean, 2);
  assert.equal(LITERATURE_BY_SEASON.length, 12);
  assert.ok(LITERATURE_BY_SEASON.every(s => s.rawMargin > 0 && s.homeWinPct > 0.5));
});
