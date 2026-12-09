import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  SPOTS, SPOT_KEYS, detectSpots, seasonSpotStats, tagGame, tagSlate, strengthTable, noiseNote, localDate, localHour,
} from '../core/engine/v2/situational.js';

const daily = JSON.parse(readFileSync(new URL('./fixtures/live/daily.json', import.meta.url)));
const latest = JSON.parse(readFileSync(new URL('./fixtures/live/latest.json', import.meta.url)));

const G = (date, oppAbbr, home, pts, opp) => ({ date, oppAbbr, home, pts, opp, venueTeam: home ? 'T' : oppAbbr });

test('every spot has a literature verdict and source list', () => {
  assert.equal(SPOT_KEYS.length, 9);
  for (const k of SPOT_KEYS) {
    assert.ok(SPOTS[k].literature.verdict);
    assert.ok(Array.isArray(SPOTS[k].literature.sources));
    for (const s of SPOTS[k].literature.sources) assert.match(s.url, /^https:\/\//);
  }
});

test('fixture slate: tags 4 games, display-only, never in model', () => {
  const r = tagSlate(latest, daily);
  assert.equal(Object.keys(r.byGame).length, 4);
  for (const g of Object.values(r.byGame)) {
    assert.equal(g.inModel, false);
    assert.equal(g.displayOnly, true);
    assert.equal(g.date, '2026-12-07');
    for (const side of [g.home, g.away]) {
      for (const s of side.spots) {
        assert.equal(s.inModel, false);
        assert.ok(SPOTS[s.key]);
        assert.equal(typeof s.noise, 'string');
        assert.ok(s.noise.length > 40);
      }
      // lookahead is undetermined because fixtures hold no future schedule
      assert.ok(side.undetermined.some((u) => u.key === 'lookahead'));
    }
  }
  const ind = r.byGame['401937103'].home;
  const keys = ind.spots.map((s) => s.key);
  assert.ok(keys.includes('revenge'), 'IND lost to MIA 125-145 on 2026-10-31');
  assert.ok(keys.includes('first_home_after_road_trip'));
  assert.equal(ind.spots.find((s) => s.key === 'revenge').detail.lostBy, 20);
  const chi = r.byGame['401937105'].home.spots.map((s) => s.key);
  assert.ok(chi.includes('long_homestand'));
  // evening tips in the fixture are not early tips
  for (const g of Object.values(r.byGame)) assert.ok(!g.home.spots.some((s) => s.key === 'early_tip'));
});

test('fixture season stats are walk-forward counts with SE', () => {
  const s = seasonSpotStats(daily);
  assert.equal(s.teams, 12);
  assert.ok(s.games > 200);
  assert.ok(s.byKey.after_loss.n > 50);
  assert.equal(s.byKey.after_loss.w + s.byKey.after_loss.l, s.byKey.after_loss.n);
  assert.ok(s.byKey.after_loss.se > 0);
  assert.equal(s.byKey.early_tip.n, null);
  assert.match(s.expectation, /not the closing spread/);
});

test('synthetic: blowout loss, loss streak, revenge, road trip', () => {
  const sched = [
    G('2026-11-01', 'AAA', true, 100, 110),
    G('2026-11-03', 'BBB', false, 95, 100),
    G('2026-11-05', 'CCC', false, 99, 101),
    G('2026-11-07', 'DDD', false, 80, 110),
  ];
  const { spots } = detectSpots({ team: 'T', opp: 'AAA', home: true, date: '2026-11-09', schedule: sched });
  const k = Object.fromEntries(spots.map((s) => [s.key, s.detail]));
  assert.equal(k.after_loss.lossStreak, 4);
  assert.equal(k.after_blowout_loss.margin, -30);
  assert.equal(k.revenge.lostBy, 10);
  assert.equal(k.revenge.blowout, false);
  assert.equal(k.first_home_after_road_trip.roadTripLength, 3);
  assert.ok(!k.long_homestand);
});

test('synthetic: future games are ignored, homestand and blowout win', () => {
  const sched = [
    G('2026-11-01', 'AAA', true, 120, 90),
    G('2026-11-03', 'BBB', true, 100, 99),
    G('2026-11-05', 'CCC', true, 130, 105),
    G('2026-11-20', 'ZZZ', false, 50, 150), // after the game date: must not count
  ];
  const { spots } = detectSpots({ team: 'T', opp: 'DDD', home: true, date: '2026-11-07', schedule: sched });
  const keys = spots.map((s) => s.key);
  assert.ok(keys.includes('long_homestand'));
  assert.ok(keys.includes('after_blowout_win'));
  assert.ok(!keys.includes('after_loss'));
});

test('synthetic: letdown and lookahead need known strengths', () => {
  const strength = { STRONG: { net: 8 }, WEAK: { net: -6 }, T: { net: 0 } };
  const sched = [G('2026-11-01', 'STRONG', false, 110, 105)];
  const r = detectSpots({
    team: 'T', opp: 'WEAK', home: true, date: '2026-11-03', schedule: sched, strength,
    nextGame: { date: '2026-11-05', oppAbbr: 'STRONG', home: false },
  });
  const keys = r.spots.map((s) => s.key);
  assert.ok(keys.includes('letdown'));
  assert.ok(keys.includes('lookahead'));
  const r2 = detectSpots({ team: 'T', opp: 'UNKNOWN', home: true, date: '2026-11-03', schedule: sched, strength });
  assert.ok(r2.undetermined.some((u) => u.key === 'letdown'));
});

test('early tip via venue time zone', () => {
  assert.equal(Math.round(localHour('2026-12-07T20:00:00Z', 'America/New_York')), 15);
  const r = detectSpots({ team: 'T', opp: 'O', home: true, date: '2026-12-07', schedule: [], tipISO: '2026-12-07T20:00:00Z', venueTz: 'America/New_York' });
  assert.equal(r.spots.find((s) => s.key === 'early_tip').detail.localTip, '15:00');
  assert.equal(localDate('2026-12-08T00:00Z'), '2026-12-07');
});

test('missing data never throws', () => {
  assert.doesNotThrow(() => detectSpots(null));
  assert.equal(tagGame(null, daily).reason, 'game missing home/away abbr');
  assert.match(tagGame(latest.games[0], null).reason, /daily/);
  assert.equal(tagSlate(null, null).reason, 'no games in snapshot');
  assert.deepEqual(strengthTable({}), {});
  const g = tagGame({ id: 'x', date: '2026-12-07T23:00Z', home: { abbr: 'NOPE' }, away: { abbr: 'IND' } }, daily);
  assert.match(g.home.reason, /no schedule/);
  assert.match(noiseNote('revenge', null), /No season sample/);
  assert.equal(noiseNote('bogus', null), 'Unknown spot.');
});
