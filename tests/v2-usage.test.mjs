import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as U from '../core/engine/v2/usage.js';

const daily = JSON.parse(fs.readFileSync(new URL('./fixtures/live/daily.json', import.meta.url)));
const latest = JSON.parse(fs.readFileSync(new URL('./fixtures/live/latest.json', import.meta.url)));
const league = U.leagueBaselines(daily);

test('team totals from summed player logs match team score and ~240 min', () => {
  const tt = U.teamGameTotals(daily.teams.IND);
  assert.ok(tt.ok && tt.dates.length >= 10);
  for (const d of tt.dates) {
    const t = tt.byDate[d];
    if (t.complete) { assert.ok(t.mp >= 230); if (t.teamPts != null) assert.ok(Math.abs(t.teamPts - t.pts) <= 1); }
  }
});

test('single-game USG matches the Basketball-Reference formula by hand', () => {
  const g = { min: 30, fga: 15, fta: 5, tov: 3 };
  const tot = { mp: 240, plays: 85 + 0.44 * 20 + 14 };
  const expect = ((15 + 0.44 * 5 + 3) * 48) / (30 * tot.plays);
  assert.ok(Math.abs(U.gameUsg(g, tot) - expect) < 1e-12);
  assert.equal(U.gameUsg({ min: 0 }, tot), null);
});

test('league baseline: minute-weighted USG is 20% by construction', () => {
  assert.ok(league.ok);
  assert.ok(Math.abs(league.usg - 0.2) < 0.005, String(league.usg));
  assert.ok(league.ts > 0.5 && league.ts < 0.65);
});

test('player estimates are shrunk toward prior and sane on live fixture', () => {
  const prof = U.teamUsageProfile(daily.teams.IND, { league });
  assert.ok(prof.ok);
  assert.ok(prof.skipped.some(s => /Furphy/.test(s.name)), 'player with no logs is skipped with reason');
  const share = prof.players.reduce((s, p) => s + p.usgRaw * p.mpgSeason * p.games, 0);
  assert.ok(share > 0);
  for (const p of prof.players) {
    assert.ok(p.usg > 0.08 && p.usg < 0.4, p.name);
    const lo = Math.min(p.usgDecayed, p.usgPrior) - 1e-9, hi = Math.max(p.usgDecayed, p.usgPrior) + 1e-9;
    assert.ok(p.usg >= lo && p.usg <= hi, `shrunk between data and prior: ${p.name}`);
  }
  const sheppard = prof.players.find(p => /Sheppard/.test(p.name));
  if (sheppard) assert.ok(sheppard.shrinkWeight < 0.5, 'one game → mostly prior');
});

test('TS curve: more usage lowers TS, symmetric, curves differ, clamp works', () => {
  const up = U.tsAtUsage(0.58, 0.20, 0.25), down = U.tsAtUsage(0.58, 0.25, 0.20);
  assert.ok(up < 0.58 && down > 0.58);
  assert.ok(Math.abs((0.58 - up) - (down - 0.58)) < 1e-12);
  assert.ok(U.tsAtUsage(0.58, 0.2, 0.25, 'oliver') > up);
  assert.equal(U.tsAtUsage(0.58, 0.2, 0.25, 'none'), 0.58);
  assert.ok(0.58 - U.tsAtUsage(0.58, 0.1, 0.6) <= 0.08 + 1e-12);
  assert.equal(U.tsAtUsage(null, 0.2, 0.2), null);
  assert.equal(U.tsAtUsage(0.5, 0.2, 0.2, 'nope'), null);
  // low-usage players are more sensitive (Oliver 2005 / Paine 2010)
  assert.ok(U.USAGE_CURVES['witus-paine'](15) > U.USAGE_CURVES['witus-paine'](28));
});

test('every method keeps total usage share at 1 on live scenarios (all 4 slate games)', () => {
  for (const g of latest.games) for (const abbr of [g.home.abbr, g.away.abbr]) {
    const team = daily.teams[abbr]; if (!team) continue;
    const s = U.usageScenarios(team, { injuries: g.injuries, league });
    assert.ok(s.ok, abbr);
    for (const sc of s.scenarios) for (const [m, v] of Object.entries(sc.byMethod)) {
      assert.ok(v.ok, `${abbr} ${sc.key} ${m} ${v.reason}`);
      const sum = v.players.reduce((a, p) => a + p.share, 0);
      assert.ok(Math.abs(sum - 1) < 0.01, `${abbr} ${m} sum=${sum}`);
      for (const id of sc.absent) assert.ok(!v.players.some(p => String(p.id) === id), 'absent player removed');
      for (const p of v.players) assert.ok(p.ts > 0.3 && p.ts < 0.85 && p.pts >= 0);
    }
  }
});

test('CHA: Coby White (Day-To-Day) gets a sit scenario that raises teammates usage and costs TS', () => {
  const g = latest.games.find(x => x.away.abbr === 'CHA' || x.home.abbr === 'CHA');
  const s = U.usageScenarios(daily.teams.CHA, { injuries: g.injuries, league });
  assert.equal(s.uncertain.length, 1);
  const base = s.scenarios.find(x => x.key === 'base').byMethod.proportional;
  const sit = s.scenarios.find(x => x.key !== 'base').byMethod.proportional;
  assert.ok(sit.deficit > base.deficit);
  assert.ok(sit.teamOrtgDeltaWitus < base.teamOrtgDeltaWitus);
  const miller = n => n.players.find(p => /Brandon Miller/.test(p.name));
  if (miller(base) && miller(sit)) { assert.ok(miller(sit).usg >= miller(base).usg); assert.ok(miller(sit).ts <= miller(base).ts); }
});

test('synthetic: proportional = USG/D; positional favours same position; learned uses WOWY', () => {
  const mk = (id, pos, rows) => ({ id, name: id, pos, log: rows });
  const dates = Array.from({ length: 12 }, (_, i) => `2026-11-${String(10 + i).padStart(2, '0')}`);
  const row = (date, min, fga) => ({ date, min, fga, fta: 0, tov: 0, pts: fga, team: 'SYN' });
  const players = [
    mk('star', 'G', dates.slice(0, 6).map(d => row(d, 48, 30))),
    mk('g2', 'G', dates.map((d, i) => row(d, 48, i < 6 ? 15 : 30))), // absorbs everything when star out
    mk('f1', 'F', dates.map(d => row(d, 48, 15))),
    mk('f2', 'F', dates.map(d => row(d, 48, 15))),
    mk('c1', 'C', dates.map(d => row(d, 48, 15))),
    mk('bench', 'C', dates.slice(6).map(d => row(d, 48, 15))),
  ];
  const team = { abbr: 'SYN', players };
  const prof = U.teamUsageProfile(team, { league });
  assert.ok(prof.ok && prof.completeGames === 12);
  const minutes = { g2: 48, f1: 48, f2: 48, c1: 48, bench: 48 };
  const prop = U.redistribute(prof, { absent: ['star'], minutes, method: 'proportional' });
  const pos = U.redistribute(prof, { absent: ['star'], minutes, method: 'positional' });
  const lrn = U.redistribute(prof, { absent: ['star'], minutes, method: 'learned' }, { team });
  const get = (r, id) => r.players.find(p => p.id === id);
  const D = prof.players.filter(p => p.id !== 'star').reduce((s, p) => s + p.usg, 0);
  assert.ok(Math.abs(get(prop, 'f1').usg - Math.round(prof.players.find(p => p.id === 'f1').usg / D * 1000) / 1000) < 0.002);
  assert.ok(get(pos, 'g2').dUsg > get(prop, 'g2').dUsg, 'same-position guard gets more');
  assert.ok(get(lrn, 'g2').dUsg > get(prop, 'g2').dUsg, 'learned follows WOWY (g2 doubled shots without star)');
  assert.ok(/learned from 1/.test(lrn.note));
  const noTeam = U.redistribute(prof, { absent: ['star'], minutes, method: 'learned' });
  assert.match(noTeam.note, /proportional used/);
});

test('missing data returns reasons, never throws', () => {
  assert.equal(U.teamGameTotals(null).ok, false);
  assert.equal(U.teamUsageProfile({ abbr: 'X', players: [] }).ok, false);
  assert.equal(U.usageScenarios(undefined).ok, false);
  assert.equal(U.redistribute(null).ok, false);
  assert.equal(U.wowyUsage(daily.teams.IND, 'nobody').ok, false);
  assert.equal(U.leagueBaselines({}).ok, false);
  const prof = U.teamUsageProfile(daily.teams.IND, { league });
  assert.equal(U.redistribute(prof, { method: 'bogus' }).ok, false);
  assert.equal(U.playerUsage({ id: 'z', log: [] }, U.teamGameTotals(daily.teams.IND)).usg, null);
});
