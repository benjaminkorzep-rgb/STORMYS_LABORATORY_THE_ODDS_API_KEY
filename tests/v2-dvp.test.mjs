import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { positionGroup, roleGroup, buildDvP, matchupMultiplier, applyMatchup, playerDvP, validateDvP, DVP_STATS } from '../core/engine/v2/dvp.js';

const daily = JSON.parse(readFileSync(new URL('./fixtures/live/daily.json', import.meta.url)));

test('positionGroup maps ESPN labels', () => {
  for (const [p, g] of [['G', 'G'], ['PG', 'G'], ['SG', 'G'], ['G-F', 'G'], ['F', 'F'], ['SF', 'F'], ['PF', 'F'], ['F-C', 'F'], ['F-G', 'F'], ['C', 'C'], ['C-F', 'C']]) assert.equal(positionGroup(p), g, p);
  assert.equal(positionGroup(''), null); assert.equal(positionGroup(undefined), null);
});

test('roleGroup falls back to pos with little data', () => {
  assert.equal(roleGroup({ pos: 'C', log: [] }), 'C');
  const log = Array.from({ length: 10 }, () => ({ min: 30, ast: 9, reb: 4 }));
  assert.equal(roleGroup({ pos: 'F', log }), 'G');
});

test('buildDvP on live fixture: O/E indices near 1, shrunk toward 1, n reported', () => {
  const d = buildDvP(daily);
  assert.ok(d.teams && d.meta.rows > 1000);
  let cells = 0;
  for (const [opp, groups] of Object.entries(d.teams)) for (const [g, c] of Object.entries(groups)) {
    cells++;
    assert.ok(c.n >= 1 && c.minutes > 0, `${opp} ${g}`);
    for (const s of DVP_STATS) {
      const x = c[s]; if (!x) continue;
      assert.ok(x.shrink >= 0 && x.shrink <= 1);
      assert.ok(Math.abs(x.idx - 1) <= Math.abs(x.raw - 1) + 1e-9, 'shrunk index is closer to 1 than raw');
    }
  }
  assert.ok(cells >= 60);
  for (const g of ['G', 'F', 'C']) assert.ok(Math.abs(d.league[g].pts.meanRaw - 1) < 0.1, 'league average ~1 by construction');
});

test('before= excludes future logs', () => {
  const d = buildDvP(daily, { before: '2026-11-15' });
  assert.equal(d.meta.before, '2026-11-15');
  assert.ok(d.meta.rows < buildDvP(daily).meta.rows);
});

test('matchupMultiplier is capped, weight <= 0.25 enforced, reports n', () => {
  const d = buildDvP(daily);
  const mm = matchupMultiplier(d, 'BOS', 'G', { weight: 0.9, cap: 0.05 });
  assert.equal(mm.weight, 0.25); assert.ok(mm.n > 0);
  for (const s of DVP_STATS) assert.ok(Math.abs(mm.stats[s].mult - 1) <= 0.05 + 1e-9);
  assert.deepEqual(Object.keys(mm.oppAdj).sort(), ['ast', 'fg3a', 'pts', 'reb']);
  // synthetic extreme index stays within the cap
  const fake = { teams: { XXX: { C: { n: 3, minutes: 90, pts: { idx: 2, raw: 3, shrink: 0 } } } } };
  assert.equal(matchupMultiplier(fake, 'XXX', 'C').stats.pts.mult, 1.1);
});

test('graceful nulls on missing data', () => {
  assert.equal(buildDvP({}).teams, null);
  assert.match(buildDvP(null).reason, /usable/);
  assert.equal(matchupMultiplier(null, 'BOS', 'G').mult, null);
  assert.equal(matchupMultiplier(buildDvP(daily), 'ZZZ', 'G').mult, null);
  assert.equal(matchupMultiplier(buildDvP(daily), 'BOS', null).mult, null);
  const p = { pts: 20, reb: 5, ast: 4, fg3m: 2 };
  assert.deepEqual(applyMatchup(p, { mult: null }), { ...p, matchup: null });
  assert.equal(applyMatchup(null, null), null);
});

test('applyMatchup scales projection and recomputes pra', () => {
  const mm = { opp: 'X', group: 'G', n: 5, minutes: 300, oppAdj: { pts: 1.1, reb: 0.9, ast: 1, fg3a: 1.05 } };
  const out = applyMatchup({ pts: 20, reb: 10, ast: 5, fg3m: 2 }, mm);
  assert.ok(Math.abs(out.pts - 22) < 1e-9 && Math.abs(out.reb - 9) < 1e-9 && Math.abs(out.fg3m - 2.1) < 1e-9);
  assert.ok(Math.abs(out.pra - 36) < 1e-9);
  assert.equal(out.matchup.n, 5);
});

test('playerDvP works on a real fixture player', () => {
  const d = buildDvP(daily);
  const team = Object.values(daily.teams)[0]; const pl = team.players.find(p => p.log?.length);
  const r = playerDvP(d, pl, pl.log[0].oppAbbr);
  assert.ok(r.mult === null || r.oppAdj.pts > 0.85);
});

test('validateDvP: rolling out-of-sample run (reported, not asserted to help)', () => {
  const v = validateDvP(daily);
  assert.ok(v.n > 500, 'enough held-out player-games');
  const spec = v.results['spec w=0.25 cap=0.10'];
  for (const s of DVP_STATS) {
    assert.ok(isFinite(spec[s].mae));
    // honesty guard: the capped, shrunk signal must never be materially worse than baseline
    assert.ok(spec[s].dMae < 0.02, `${s} dMae ${spec[s].dMae}`);
  }
  console.log('validateDvP', v.n, 'rows', JSON.stringify(Object.fromEntries(Object.entries(v.results).map(([k, r]) => [k, Object.fromEntries(DVP_STATS.map(s => [s, r[s].dMae]))]))));
});
