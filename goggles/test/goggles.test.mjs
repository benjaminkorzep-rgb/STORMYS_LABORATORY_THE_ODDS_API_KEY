import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../web/model.js';
import { parsePropBets } from '../web/lines.js';
import { buildBoard } from '../web/board.js';

test('american and decimal prices', () => {
  assert.ok(Math.abs(M.toDecimal('-110') - 1.909) < 0.001);
  assert.ok(Math.abs(M.toDecimal('+150') - 2.5) < 1e-9);
  assert.equal(M.toDecimal('1.84'), 1.84);
});
test('power de-vig sums to one and keeps order', () => {
  const f = M.devigPower(1.84, 1.92); assert.ok(Math.abs(f.p1 + f.p2 - 1) < 1e-9); assert.ok(f.p1 > f.p2); assert.ok(f.margin > 0.05 && f.margin < 0.07);
});
test('NB pmf sums to one, mean right', () => {
  const pm = M.nbPmfArray(20, 7, 200); let s = 0, m = 0; pm.forEach((p, n) => { s += p; m += n * p; });
  assert.ok(Math.abs(s - 1) < 1e-6); assert.ok(Math.abs(m - 20) < 0.01);
});
test('stat distribution: over chance falls as line rises, ~0.5 near mean', () => {
  const pm = M.statPmf({ mean: 22, minMean: 32, minSd: 5, stat: 'pts' });
  assert.ok(M.probOver(pm, 15.5) > M.probOver(pm, 21.5)); assert.ok(M.probOver(pm, 21.5) > 0.45 && M.probOver(pm, 21.5) < 0.6);
});
test('blend stays between model and market and near market', () => {
  const b = M.blend(0.7, 0.5); assert.ok(b > 0.5 && b < 0.7 && b < 0.6);
});
test('confidence: zero edge scores 0, bigger edge scores higher, flags cut', () => {
  assert.equal(M.confidenceScore(0, 1), 0); assert.ok(M.confidenceScore(0.08, 1) > M.confidenceScore(0.04, 1)); assert.ok(M.confidenceScore(0.08, 0.5) < M.confidenceScore(0.08, 1));
  assert.equal(M.wordFor(90), 'Elite'); assert.equal(M.wordFor(10), 'Pass');
});
const item = (pid, type, line, am, dec, open = {}) => ({ athlete: { $ref: `http://x/athletes/${pid}?x` }, type: { name: type }, odds: { american: { value: am, open: open.am ?? am }, decimal: { value: String(dec), open: String(open.dec ?? dec) }, total: { value: String(line) } }, current: { target: { value: line } }, open: { target: { value: open.line ?? line } }, lastUpdated: '2026-12-14T17:33Z' });
test('ESPN unlabelled pair is labelled by the milestone ladder even when order is reversed', () => {
  // Under listed first (-150), over second (+120). Ladder: 20+ at +125 => over is the +120 item.
  const items = [item('1', 'Total Points', 19.5, '-150', 1.667), item('1', 'Total Points', 19.5, '+120', 2.2), item('1', 'Points Milestones', 20, '+125', 2.25), item('1', 'Points Milestones', 25, '+400', 5), item('1', 'Points Milestones', 15, '-400', 1.25)];
  const { offers, stats } = parsePropBets(items, { eventId: '9' });
  assert.equal(offers.length, 1); const o = offers[0];
  assert.equal(o.overAm, '+120'); assert.equal(o.labelBy, 'ladder'); assert.ok(o.pOverFair < 0.5); assert.equal(stats.orderDisagrees, 1);
});
test('ESPN pair with no ladder falls back to order and says so', () => {
  const { offers } = parsePropBets([item('2', 'Total Rebounds', 7.5, '-115', 1.87), item('2', 'Total Rebounds', 7.5, '-105', 1.95)], { eventId: '9' });
  assert.equal(offers[0].labelBy, 'order'); assert.equal(offers[0].overAm, '-115');
});
test('open line and price are kept for movement', () => {
  const { offers } = parsePropBets([item('3', 'Total Assists', 4.5, '+107', 2.07, { line: 3.5, am: '-165', dec: 1.6 }), item('3', 'Total Assists', 4.5, '-140', 1.71, { line: 3.5, am: '+125', dec: 2.25 })], { eventId: '9' });
  assert.equal(offers[0].openLine, 3.5); assert.ok(offers[0].pOverOpenFair > 0.5);
});
test('board: every offer lands in exactly one bucket; out players never ranked', () => {
  const snap = { games: [{ id: '9', state: 'pre', date: '2026-12-15T00:00Z', home: { abbr: 'AAA' }, away: { abbr: 'BBB' }, analysis: { pBlowout15: 0.1, players: [
    { id: '1', name: 'A One', team: 'AAA', starter: true, status: 'Active', pPlay: 0.99, min: { mean: 32, p10: 28, p90: 36 }, proj: { pts: { mean: 24 }, reb: { mean: 5 }, ast: { mean: 4 }, fg3m: { mean: 2 }, pra: { mean: 33 } }, form: { season: { n: 20 } } },
    { id: '2', name: 'B Two', team: 'AAA', starter: true, status: 'Active', pPlay: 0.99, min: { mean: 30, p10: 26, p90: 34 }, proj: { pts: { mean: 12 }, reb: { mean: 8 }, ast: { mean: 2 }, fg3m: { mean: 1 }, pra: { mean: 22 } }, form: { season: { n: 20 } } }] },
    injuries: [{ id: '3', name: 'C Three', team: 'BBB', status: 'Out' }] }] };
  const items = [item('1', 'Total Points', 19.5, '-110', 1.91), item('1', 'Total Points', 19.5, '-110', 1.91), item('2', 'Total Rebounds', 7.5, '-110', 1.91), item('2', 'Total Rebounds', 7.5, '-110', 1.91),
    item('3', 'Total Points', 9.5, '-110', 1.91), item('3', 'Total Points', 9.5, '-110', 1.91), item('4', 'Total Points', 9.5, '-110', 1.91), item('4', 'Total Points', 9.5, '-110', 1.91)];
  const { offers, stats } = parsePropBets(items, { eventId: '9' });
  const b = buildBoard({ offers, snapshot: snap, gameState: { 9: { state: 'pre', date: '2026-12-15T00:00Z', matchup: 'BBB @ AAA' } }, live: {}, propStats: [stats] });
  assert.equal(b.funnel.twoWayOffers, 4); assert.ok(b.funnel.check);
  const a = b.rows.find((r) => r.playerId === '1'); assert.equal(a.side, 'over'); assert.ok(a.edge > 0); assert.equal(a.verdict, 'ranked');
  assert.equal(b.rows.find((r) => r.playerId === '3').verdict, 'out'); assert.equal(b.rows.find((r) => r.playerId === '4').verdict, 'unmodelled');
  assert.ok(b.rows[0].verdict === 'ranked');
});
test('live: already past the line means over is certain', () => {
  const r = M.liveRemaining({ mean: 20, minMean: 32, minSd: 4 }, { cur: 25, minPlayed: 30, period: 4, clockSec: 300 });
  assert.ok(r.minLeft >= 0 && r.minLeft <= 5.5);
});

// ---- feed, analysis and report ----
import { parsePrizePicks, parseUnderdog, dfsIndex, mergeHistory, normName, kalshiMarkets, marketsFor } from '../web/feed.js';
import { logProfile, statOf } from '../web/analysis.js';
import { buildReport, renderReport } from '../web/report.js';

test('names normalise across sources', () => {
  assert.equal(normName('Nikola Jokić'), 'nikolajokic'); assert.equal(normName('Jaren Jackson Jr.'), 'jarenjackson');
});
test('PrizePicks: standard lines only, mapped stat and player', () => {
  const j = { data: [{ attributes: { stat_type: 'Points', line_score: 24.5, odds_type: 'standard' }, relationships: { new_player: { data: { id: '9' } } } },
    { attributes: { stat_type: 'Points', line_score: 30.5, odds_type: 'demon' }, relationships: { new_player: { data: { id: '9' } } } }],
    included: [{ type: 'new_player', id: '9', attributes: { name: 'Jalen Brunson', league: 'NBA', team: 'NYK' } }] };
  const out = parsePrizePicks(j); assert.equal(out.length, 1); assert.deepEqual([out[0].stat, out[0].line, out[0].key], ['pts', 24.5, 'jalenbrunson']);
});
test('Underdog: joins line → appearance → player', () => {
  const j = { over_under_lines: [{ stat_value: '7.5', status: 'active', over_under: { appearance_stat: { appearance_id: 'a1', stat: 'rebounds' } } }], appearances: [{ id: 'a1', player_id: 'p1' }], players: [{ id: 'p1', first_name: 'Evan', last_name: 'Mobley', sport_id: 'NBA' }] };
  const out = parseUnderdog(j); assert.deepEqual(out.map((x) => [x.key, x.stat, x.line]), [['evanmobley', 'reb', 7.5]]);
  assert.deepEqual(dfsIndex(out)['evanmobley|reb'], [{ src: 'Underdog', line: 7.5 }]);
});
test('Kalshi markets match a player by name in the title', () => {
  const m = kalshiMarkets({ markets: [{ status: 'active', title: 'Jalen Brunson: 25+ points', ticker: 'X', yes_bid: 41, yes_ask: 44 }, { status: 'active', title: 'Knicks win', ticker: 'Y' }] });
  assert.equal(marketsFor(m, 'Jalen Brunson').length, 1); assert.equal(marketsFor(m, 'Josh Hart').length, 0);
});
test('line history adds a point only on a change, or every 30 minutes', () => {
  const o = [{ eventId: '1', playerId: '2', stat: 'pts', line: 20.5, pOverFair: 0.5 }];
  let h = mergeHistory({}, o, 0); h = mergeHistory(h, o, 60000); assert.equal(h['1|2|pts'].length, 1);
  h = mergeHistory(h, [{ ...o[0], line: 21.5 }], 120000); assert.equal(h['1|2|pts'].length, 2);
  h = mergeHistory(h, [{ ...o[0], line: 21.5 }], 120000 + 31 * 60000); assert.equal(h['1|2|pts'].length, 3);
});
test('rate-only projection for steals uses per-36 times minutes', () => {
  const p = { proj: { pts: { mean: 10 } }, min: { mean: 36, p10: 30, p90: 40 }, v2: { rates: { per36: { STL: 1.5, BLK: 0.5 } } } };
  assert.ok(Math.abs(M.projectionFor(p, 'stl').mean - 1.5) < 1e-9); assert.ok(Math.abs(M.projectionFor(p, 'stlblk').mean - 2) < 1e-9); assert.equal(M.projectionFor(p, 'stl').rateOnly, true);
});
test('game-log profile: windows, hit counts, DNPs left out', () => {
  const log = Array.from({ length: 12 }, (_, i) => ({ date: `2026-12-${String(20 - i).padStart(2, '0')}`, min: 30, pts: i < 5 ? 30 : 20, reb: 5, ast: 5, home: i % 2 === 0 }));
  log.push({ date: '2026-11-30', min: 0, pts: 0 });
  const lp = logProfile({ log }, 'pts', 24.5);
  assert.equal(lp.n, 12); assert.equal(lp.l5.avg, 30); assert.equal(lp.l5.overs, 5); assert.equal(lp.season.overs, 5); assert.equal(lp.per36, 29);
  assert.equal(statOf({ pts: 10, reb: 4, ast: 3 }, 'pra'), 17);
});
test('report: builds cards and renders every ranked prop', () => {
  const player = { id: '7', name: 'Test Guard', team: 'AAA', status: 'Active', pPlay: 1, starter: true, min: { mean: 34, p10: 30, p90: 38 }, proj: { pts: { mean: 26 } }, form: { season: { n: 20 } }, v2: { rates: { per36: { PTS: 27 }, se36: { PTS: 3 } } }, splits: [] };
  const snapshot = { generatedAt: '2026-12-14T23:00:00Z', slateDate: '2026-12-14', games: [{ id: '1', odds: { details: 'AAA -4', total: 230 }, injuries: [], analysis: { pBlowout15: 0.2, players: [player] } }] };
  const log = Array.from({ length: 15 }, (_, i) => ({ date: `2026-12-${String(13 - (i % 13)).padStart(2, '0')}`, min: 34, pts: 27, reb: 3, ast: 5, home: true }));
  const daily = { generatedAt: '2026-12-14T22:00:00Z', teams: { AAA: { abbr: 'AAA', players: [{ id: '7', name: 'Test Guard', log }] } } };
  const lines = { at: '2026-12-15T00:00:00Z', slateDate: '20261214', games: [{ id: '1', state: 'pre', date: '2026-12-15T01:00:00Z', matchup: 'BBB @ AAA', odds: {} }], perGame: { 1: { ok: true, items: 2 } },
    offers: [{ eventId: '1', playerId: '7', stat: 'pts', line: 22.5, openLine: 22.5, overDec: 1.91, underDec: 1.91, overAm: '-110', underAm: '-110', pOverFair: 0.5, pOverOpenFair: 0.5, margin: 0.047, labelBy: 'ladder', updated: '2026-12-14T23:50Z', ladder: [] }],
    names: {}, dfs: [{ src: 'PrizePicks', key: 'testguard', stat: 'pts', line: 24.5 }], sources: { 'espn-scoreboard': { status: 200, bytes: 100 } } };
  const R = buildReport({ lines, snapshot, daily, history: {}, record: null, nowMs: Date.parse('2026-12-15T00:01:00Z') });
  assert.equal(R.ranked.length, 1); const r = R.ranked[0];
  assert.equal(r.side, 'over'); assert.ok(r.edge > 0, `edge ${r.edge}`);
  assert.ok(r.card.support.some((s) => /PrizePicks has the line higher/.test(s)), JSON.stringify(r.card.support));
  assert.ok(r.card.facts.some((f) => f.k === 'This season' && /cleared 22.5 in 15 of 15/.test(f.v)), JSON.stringify(r.card.facts));
  const html = renderReport(R); assert.ok(html.includes('Test Guard') && html.includes('How the number is made') && html.includes('Not built yet'));
});
import { parseEspnTime, lastChange } from '../web/board.js';
test('ESPN times without seconds parse as UTC', () => {
  assert.equal(parseEspnTime('2026-12-14T20:51Z'), Date.parse('2026-12-14T20:51:00Z')); assert.equal(parseEspnTime('2026-12-14T20:51'), Date.parse('2026-12-14T20:51:00Z')); assert.ok(Number.isNaN(parseEspnTime(null)));
});
test('last real change ignores the 30-minute keep-alive points', () => {
  assert.equal(lastChange([{ t: 1, line: 5.5, p: 0.5 }, { t: 2, line: 5.5, p: 0.5 }, { t: 3, line: 6.5, p: 0.5 }, { t: 4, line: 6.5, p: 0.5 }]), 3);
});
test('live game: a pregame line the player already cleared is held, not ranked', () => {
  const player = { id: '7', name: 'Shooter', team: 'AAA', status: 'Active', pPlay: 1, starter: true, min: { mean: 32, p10: 28, p90: 36 }, proj: { fg3m: { mean: 2.5 } }, form: { season: { n: 20 } } };
  const snapshot = { games: [{ id: '1', injuries: [], analysis: { players: [player] } }] };
  const offer = { eventId: '1', playerId: '7', stat: 'fg3m', line: 1.5, openLine: 1.5, overDec: 2.58, underDec: 1.48, overAm: '+158', underAm: '-210', pOverFair: 0.35, pOverOpenFair: 0.35, margin: 0.06, labelBy: 'ladder', updated: '2026-12-15T02:31Z' };
  const gs = { 1: { id: '1', state: 'in', date: '2026-12-15T00:00Z', period: 2, clockSec: 95, margin: 5 } };
  const b = buildBoard({ offers: [offer], snapshot, gameState: gs, live: { 7: { pts: 9, reb: 0, ast: 1, fg3m: 3, min: 14, pf: 0 } }, propStats: [], history: {}, nowMs: Date.parse('2026-12-15T00:40:00Z') });
  assert.equal(b.rows[0].verdict, 'held'); assert.ok(b.rows[0].flags.some((f) => f.t === 'Pregame line, game live'));
});
test('slate bias: a model sitting 20% under the market is rescaled toward it', () => {
  const players = Array.from({ length: 6 }, (_, i) => ({ id: String(i), name: `P${i}`, team: 'AAA', status: 'Active', pPlay: 1, starter: true, min: { mean: 32, p10: 28, p90: 36 }, proj: { pts: { mean: 16 } }, form: { season: { n: 20 } } }));
  const snapshot = { games: [{ id: '1', injuries: [], analysis: { players } }] };
  const offers = players.map((p) => ({ eventId: '1', playerId: p.id, stat: 'pts', line: 19.5, overDec: 1.91, underDec: 1.91, overAm: '-110', underAm: '-110', pOverFair: 0.5, margin: 0.047, labelBy: 'ladder' }));
  const b = buildBoard({ offers, snapshot, gameState: { 1: { state: 'pre' } }, live: {}, propStats: [], history: {} });
  assert.ok(b.bias.pts.medianRatio > 0.75 && b.bias.pts.medianRatio < 0.85, `ratio ${b.bias.pts.medianRatio}`);
  assert.ok(Math.abs(b.rows[0].model.mean - 19.5) < 1.5, `rescaled mean ${b.rows[0].model.mean}`);
  assert.ok(b.rows.every((r) => Math.abs(r.edge) < 0.05), 'no edge left once the bias is removed');
});
