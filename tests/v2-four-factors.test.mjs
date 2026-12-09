import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildTeamBoxes, pairGames, factorsFromTotals, computeTeamFactors, fitFactorRegression,
  matchupEdges, fourFactorsSlate, possessions, OLIVER_WEIGHTS,
} from '../core/engine/v2/four-factors.js';

const daily = JSON.parse(readFileSync(new URL('./fixtures/live/daily.json', import.meta.url)));
const latest = JSON.parse(readFileSync(new URL('./fixtures/live/latest.json', import.meta.url)));
const asOf = latest.slateDate;

test('factor formulas match Basketball-Reference worked example (2004-05 Suns)', () => {
  // https://www.basketball-reference.com/about/factors.html
  const own = { fgm: 3351, fg3m: 796, fga: 7018, fta: 2080, ftm: 1556, tov: 1125, oreb: 967, dreb: 2652, fg3a: 0, ast: 0 };
  const opp = { fgm: 3328, fg3m: 494, fga: 7485, fta: 1775, ftm: 1320, tov: 1131, oreb: 1233, dreb: 2550, fg3a: 0, ast: 0 };
  const f = factorsFromTotals(own, opp);
  assert.equal(f.efg.toFixed(3), '0.534');
  assert.equal(f.tov.toFixed(3), '0.124');
  assert.equal(f.orb.toFixed(3), '0.275');
  assert.equal(f.ftr.toFixed(3), '0.222');
  const d = factorsFromTotals(opp, own);
  assert.equal(d.efg.toFixed(3), '0.478');
  assert.equal((1 - d.orb).toFixed(3), '0.683'); // Suns DRB%
  assert.equal(OLIVER_WEIGHTS.efg + OLIVER_WEIGHTS.tov + OLIVER_WEIGHTS.orb + OLIVER_WEIGHTS.ftr, 1);
});

test('live fixture: boxes respect asOf and pair home/away', () => {
  const boxes = buildTeamBoxes(daily, { asOf });
  assert.ok(boxes.size > 100);
  for (const b of boxes.values()) assert.ok(b.date < asOf);
  const games = pairGames(boxes);
  assert.ok(games.length > 0);
  for (const g of games) { assert.equal(g.home.opp, g.away.team); assert.ok(g.poss > 50); }
});

test('live fixture: team factors, percentiles, rebound-split warning', () => {
  const tf = computeTeamFactors(daily, { asOf });
  assert.equal(tf.ok, true);
  assert.equal(tf.reboundSplit, false); // fixture logs carry oreb/dreb = 0
  assert.equal(tf.league.orb, null);
  assert.ok(tf.warnings.some(w => /OREB/.test(w)));
  const ind = tf.teams.IND;
  assert.ok(ind.off.efg > 0.4 && ind.off.efg < 0.65);
  assert.ok(ind.off.tov > 0.05 && ind.off.tov < 0.25);
  assert.ok(ind.good.off.efg >= 0 && ind.good.off.efg <= 100);
  assert.ok(ind.def.efg != null);
});

test('live fixture: in-season regression drops ORB and has sane signs', () => {
  const tf = computeTeamFactors(daily, { asOf });
  const reg = fitFactorRegression(tf.games, { minGames: 20 });
  assert.equal(reg.ok, true);
  assert.deepEqual(reg.dropped, ['orb']);
  assert.ok(reg.coef.efg > 0);
  assert.ok(reg.coef.tov < 0);
  assert.ok(reg.r2 > 0.5);
});

test('live fixture: slate output gives <=5 ranked edges with text per game', () => {
  const r = fourFactorsSlate(daily, latest.games, { asOf });
  assert.equal(r.ok, true);
  assert.equal(r.games.length, latest.games.length);
  for (const g of r.games) {
    assert.equal(g.ok, true, g.reason);
    assert.ok(g.edges.length > 0 && g.edges.length <= 5);
    for (let i = 1; i < g.edges.length; i++) {
      if (g.edges[i].expPts != null) assert.ok(Math.abs(g.edges[i - 1].expPts) >= Math.abs(g.edges[i].expPts) - 0.05);
    }
    for (const e of g.edges) { assert.equal(typeof e.text, 'string'); assert.ok(e.text.includes(e.team)); }
  }
  // deterministic
  assert.deepEqual(fourFactorsSlate(daily, latest.games, { asOf }), r);
});

test('fallback: regression unavailable -> Oliver-weight ranking, expPts null', () => {
  const tf = computeTeamFactors(daily, { asOf });
  const reg = fitFactorRegression(tf.games, { minGames: 10_000 });
  assert.equal(reg.ok, false);
  const m = matchupEdges(tf, reg, 'IND', 'MIA');
  assert.equal(m.ok, true);
  assert.ok(m.edges.every(e => e.expPts === null));
  assert.equal(m.netPtsHome, null);
});

test('missing data never throws', () => {
  assert.equal(fourFactorsSlate(null, []).ok, false);
  assert.equal(fourFactorsSlate({ teams: {} }, [{ home: 'A', away: 'B' }]).ok, false);
  const tf = computeTeamFactors(daily, { asOf });
  const m = matchupEdges(tf, null, 'IND', 'ZZZ');
  assert.equal(m.ok, false);
  assert.match(m.reason, /ZZZ/);
  assert.equal(fitFactorRegression([]).ok, false);
  assert.equal(matchupEdges(null, null, 'A', 'B').ok, false);
});

test('synthetic: full rebound split yields ORB% and possessions formula', () => {
  const mk = (team, opp, home, s) => ({ name: 'p', log: [{ date: '2026-11-01', oppAbbr: opp, home, teamPts: s.pts, oppPts: 0, min: 48, ...s }] });
  const a = { pts: 100, fgm: 40, fga: 85, fg3m: 10, fg3a: 30, ftm: 10, fta: 14, oreb: 10, dreb: 30, reb: 40, tov: 12, ast: 25 };
  const b = { pts: 95, fgm: 37, fga: 88, fg3m: 9, fg3a: 35, ftm: 12, fta: 15, oreb: 12, dreb: 33, reb: 45, tov: 14, ast: 20 };
  const d = { teams: { AAA: { players: [mk('AAA', 'BBB', true, a)] }, BBB: { players: [mk('BBB', 'AAA', false, b)] } } };
  const tf = computeTeamFactors(d);
  assert.equal(tf.reboundSplit, true);
  assert.equal(tf.teams.AAA.off.orb.toFixed(4), (10 / (10 + 33)).toFixed(4));
  const box = [...buildTeamBoxes(d).values()].find(x => x.team === 'AAA');
  assert.equal(possessions(box), 85 + 0.44 * 14 - 10 + 12);
});
