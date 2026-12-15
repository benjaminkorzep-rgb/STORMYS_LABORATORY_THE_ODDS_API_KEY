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
