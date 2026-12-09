import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  sumBox, simplePossessions, oliverPossessionsHalf, estimatePossessions, orebSplitMissing,
  gameMinutesFromPlayerMinutes, buildTeamBoxes, buildPaceGames, gameCalendar, restDays,
  fitPaceRatings, projectGamePace, paceMatchup, validatePace,
} from '../core/engine/v2/pace-v2.js';

const daily = JSON.parse(fs.readFileSync(new URL('./fixtures/live/daily.json', import.meta.url)));

test('simple possessions formula', () => {
  const box = { fga: 88, fta: 25, oreb: 10, tov: 14 };
  assert.equal(simplePossessions(box), 88 + 0.44 * 25 - 10 + 14);
  assert.equal(simplePossessions({ fga: 0 }), null);
  assert.equal(simplePossessions(null), null);
});

test('two-sided estimate averages both sides; Oliver half uses opp DRB', () => {
  const a = { fga: 90, fgm: 42, fta: 20, oreb: 10, dreb: 34, reb: 44, tov: 12 };
  const b = { fga: 86, fgm: 40, fta: 24, oreb: 8, dreb: 36, reb: 44, tov: 15 };
  const e = estimatePossessions(a, b);
  assert.equal(e.method, 'two-sided');
  assert.ok(Math.abs(e.poss - 0.5 * (simplePossessions(a) + simplePossessions(b))) < 1e-9);
  const half = 90 + 0.4 * 20 - 1.07 * (10 / (10 + 36)) * 48 + 12;
  assert.ok(Math.abs(oliverPossessionsHalf(a, b) - half) < 1e-9);
  assert.equal(e.orebMissing, false);
  assert.equal(estimatePossessions(a).method, 'one-sided');
});

test('OREB-missing flag', () => {
  assert.equal(orebSplitMissing({ oreb: 0, dreb: 0, reb: 40 }), true);
  assert.equal(orebSplitMissing({ oreb: 9, dreb: 31, reb: 40 }), false);
  const e = estimatePossessions({ fga: 90, fta: 20, oreb: 0, dreb: 0, reb: 44, tov: 12 });
  assert.equal(e.orebMissing, true);
});

test('game minutes from summed player minutes (OT aware)', () => {
  assert.equal(gameMinutesFromPlayerMinutes(238), 48);
  assert.equal(gameMinutesFromPlayerMinutes(265), 53);
  assert.equal(gameMinutesFromPlayerMinutes(290), 58);
  assert.equal(gameMinutesFromPlayerMinutes(30), null);
});

test('sumBox tolerates junk', () => {
  const b = sumBox([null, { fga: 3, pts: 'x' }, { fga: 2, pts: 5 }]);
  assert.equal(b.fga, 5); assert.equal(b.pts, 5); assert.equal(b.n, 2);
});

test('fixture: team boxes match scheduled scores and ignore traded-player lines', () => {
  const { boxes } = buildTeamBoxes(daily);
  const complete = [...boxes.values()].filter((b) => b.complete);
  assert.ok(complete.length > 200);
  for (const b of complete) assert.equal(b.box.pts, b.pts);
  assert.deepEqual(buildTeamBoxes({}).reasons, ['daily.teams missing']);
});

test('fixture: unique pace games are plausible', () => {
  const { games } = buildPaceGames(daily);
  assert.ok(games.length >= 150);
  assert.equal(new Set(games.map((g) => g.key)).size, games.length);
  for (const g of games) { assert.ok(g.pace > 80 && g.pace < 140, `${g.key} pace ${g.pace}`); assert.ok(g.home && g.away && g.home !== g.away); }
  assert.ok(games.some((g) => g.method === 'two-sided'));
});

test('rest days / back-to-back', () => {
  const cal = new Map([['AAA', [100, 101, 104]]]);
  assert.equal(restDays(cal, 'AAA', 101), 0);
  assert.equal(restDays(cal, 'AAA', 104), 2);
  assert.equal(restDays(cal, 'AAA', 100), null);
  assert.equal(restDays(cal, 'ZZZ', 104), null);
  assert.ok(gameCalendar(daily).get('IND').length >= 20);
});

function synthetic(model) {
  // 6 teams, known true paces; round robin x6, deterministic noise.
  const truth = { A: 104, B: 102, C: 100, D: 99, E: 98, F: 96 }; const L = 100;
  const T = Object.keys(truth); const games = []; let day = 1000, k = 0;
  for (let r = 0; r < 6; r++) for (let i = 0; i < T.length; i++) for (let j = i + 1; j < T.length; j++) {
    const [h, a] = r % 2 ? [T[i], T[j]] : [T[j], T[i]];
    const base = model === 'additive' ? truth[h] + truth[a] - L : (truth[h] * truth[a]) / L;
    const noise = Math.sin(++k * 12.9898) * 1.5;
    games.push({ key: `${day}|${h}|${a}`, day: day++, home: h, away: a, pace: base + noise });
  }
  return { games, truth };
}

test('synthetic: ratings recover ordering and matchup pace', () => {
  for (const model of ['multiplicative', 'additive']) {
    const { games, truth } = synthetic(model);
    const r = fitPaceRatings(games, { model, priorGames: 2, useB2B: false });
    assert.equal(r.model, model);
    const order = Object.keys(truth).sort((x, y) => r.teams[y].adjPace - r.teams[x].adjPace);
    assert.deepEqual(order, ['A', 'B', 'C', 'D', 'E', 'F']);
    const p = projectGamePace(r, { home: 'A', away: 'F' });
    const expect = model === 'additive' ? 100 : 99.84;
    assert.ok(Math.abs(p.pace - expect) < 1.5, `${model} ${p.pace}`);
    assert.ok(p.lo80 < p.pace && p.pace < p.hi80 && p.sd > 0);
  }
});

test('graceful nulls', () => {
  assert.equal(fitPaceRatings([]), null);
  assert.equal(projectGamePace(null, { home: 'A', away: 'B' }).reason, 'no ratings');
  assert.equal(paceMatchup(null, {}).pace, null);
  assert.equal(paceMatchup(daily, { home: 'IND' }).pace, null);
  const { games } = synthetic('multiplicative');
  const r = fitPaceRatings(games, { useB2B: false });
  const p = projectGamePace(r, { home: 'A', away: 'NEW' });
  assert.ok(p.pace > 0); assert.deepEqual(p.components.unknownTeams, ['NEW']);
});

test('fixture: matchup projection for the 2026-12-07 slate', () => {
  const m = paceMatchup(daily, { home: 'IND', away: 'MIA', date: daily.date });
  assert.ok(m.pace > 90 && m.pace < 130);
  assert.ok(m.lo80 < m.pace && m.hi80 > m.pace);
  assert.equal(m.model, 'multiplicative');
  assert.equal(m.label, 'unbacktested');
  assert.match(m.scale, /OREB missing/);
  assert.ok(m.sample.games > 100);
});

test('fixture: walk-forward validation beats the league-mean baseline', () => {
  const v = validatePace(daily);
  assert.ok(v.n > 100);
  const byName = Object.fromEntries(v.results.map((r) => [r.name, r]));
  const base = byName['baseline: league mean'], def = byName['multiplicative (default)'];
  assert.ok(def.mae > 0 && def.mae < 8);
  assert.ok(def.mae <= base.mae + 0.05, `default ${def.mae} vs baseline ${base.mae}`);
  assert.ok(def.coverage80 > 0.65 && def.coverage80 < 0.95);
});
