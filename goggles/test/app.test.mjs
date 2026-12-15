import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../app/logic.js';
import { heldReason as feedHeldReason, rowPayload } from '../web/app-data.js';
import { iconPng, indexHtml } from '../app/build.mjs';

const row = (o) => ({ id: o.id, e: 'g1', pid: o.pid || o.id, player: o.player || o.id, team: 'LAL', matchup: 'NO @ LAL', stat: 'pts', short: 'PTS', statLabel: 'Points', line: 20.5, side: 'over', score: 50, edge: 0.05, verdict: 'ranked', tip: '2026-12-15T03:00Z', ...o });

test('formatting: percent, edge, EV, odds', () => {
  assert.equal(L.fmtPct(0.654), '65%');
  assert.equal(L.fmtPct(0.003), '<1%');
  assert.equal(L.fmtPct(0.998), '>99%');
  assert.equal(L.fmtPct(null), '–');
  assert.equal(L.fmtEdge(0.093), '+9.3 pts');
  assert.equal(L.fmtEdge(-0.021), '-2.1 pts');
  assert.equal(L.fmtEv(-0.016), '-2%');
  assert.equal(L.fmtOdds('145'), '+145');
  assert.equal(L.fmtOdds('-140'), '-140');
  assert.equal(L.fmtOdds(null), '–');
});

test('times: ESPN short ISO parses; ET clock and slate date', () => {
  assert.equal(L.parseTime('2026-12-15T03:00Z'), Date.parse('2026-12-15T03:00:00Z'));
  assert.equal(L.fmtTimeET('2026-12-15T03:00Z'), '10:00 PM ET');
  assert.equal(L.fmtSlateDate('20261214'), 'Mon, Dec 14');
  assert.equal(L.ageMinutes('2026-12-15T03:00:00Z', Date.parse('2026-12-15T03:12:00Z')), 12);
  assert.equal(L.ageLabel(0), 'just now');
  assert.equal(L.ageLabel(75), '1 h 15 min ago');
});

test('staleness: ok to 10 min, amber past 10, red past 30 or unknown', () => {
  assert.equal(L.staleLevel(10), 'ok');
  assert.equal(L.staleLevel(11), 'amber');
  assert.equal(L.staleLevel(30), 'amber');
  assert.equal(L.staleLevel(31), 'red');
  assert.equal(L.staleLevel(null), 'red');
});

test('held props never mix into the ranked list', () => {
  const { ranked, held } = L.splitRows([row({ id: 'a' }), row({ id: 'b', verdict: 'held' }), row({ id: 'c' })]);
  assert.deepEqual(ranked.map((r) => r.id), ['a', 'c']);
  assert.deepEqual(held.map((r) => r.id), ['b']);
});

test('filters: market, game, side, min score, text', () => {
  const rows = [row({ id: 'a', stat: 'reb', short: 'REB', score: 70 }), row({ id: 'b', side: 'under', score: 40 }), row({ id: 'c', e: 'g2', score: 55, player: 'Saddiq Bey' })];
  assert.deepEqual(L.filterRows(rows, { market: 'reb' }).map((r) => r.id), ['a']);
  assert.deepEqual(L.filterRows(rows, { game: 'g2' }).map((r) => r.id), ['c']);
  assert.deepEqual(L.filterRows(rows, { side: 'under' }).map((r) => r.id), ['b']);
  assert.deepEqual(L.filterRows(rows, { minScore: 50 }).map((r) => r.id), ['a', 'c']);
  assert.deepEqual(L.filterRows(rows, { q: 'bey' }).map((r) => r.id), ['c']);
  assert.equal(L.filterRows(rows, { market: 'all', game: 'all', side: 'any', minScore: 0 }).length, 3);
});

test('sorting by score, edge and tip time', () => {
  const rows = [row({ id: 'a', score: 40, edge: 0.09, tip: '2026-12-15T02:00Z' }), row({ id: 'b', score: 80, edge: 0.03, tip: '2026-12-15T03:00Z' }), row({ id: 'c', score: 60, edge: 0.05, tip: '2026-12-15T00:30Z' })];
  assert.deepEqual(L.sortRows(rows, 'score').map((r) => r.id), ['b', 'c', 'a']);
  assert.deepEqual(L.sortRows(rows, 'edge').map((r) => r.id), ['a', 'c', 'b']);
  assert.deepEqual(L.sortRows(rows, 'tip').map((r) => r.id), ['c', 'a', 'b']);
});

test('markets come out in a fixed order; player search ignores accents', () => {
  assert.deepEqual(L.marketsPresent([row({ id: 'a', stat: 'ast' }), row({ id: 'b', stat: 'pts' })]), ['pts', 'ast']);
  const ps = L.searchPlayers([row({ id: 'a', pid: '1', player: 'Nikola Jokić' }), row({ id: 'b', pid: '2', player: 'Bey', verdict: 'held' })], 'jokic');
  assert.equal(ps.length, 1);
  assert.equal(ps[0].player, 'Nikola Jokić');
});

test('range geometry puts the line and the 10–90% band on one 0–100 scale', () => {
  const g = L.rangeGeometry({ p10: 10, p90: 30, median: 20 }, 20);
  assert.equal(g.median, g.line);
  assert.ok(g.p10 < g.median && g.median < g.p90, `expected p10 < median < p90, got ${JSON.stringify(g)}`);
  assert.equal(L.rangeGeometry({ p10: null, p90: 30 }, 20), null);
});

test('line movement says whether it moved toward the pick', () => {
  assert.equal(L.lineMove({ side: 'under', line: 39.5, openLine: 40.5, pOver: 0.51, pOverOpen: 0.48 }).toward, 'toward');
  assert.equal(L.lineMove({ side: 'over', line: 39.5, openLine: 40.5, pOver: 0.51, pOverOpen: 0.48 }).toward, 'away');
  assert.equal(L.lineMove({ side: 'over', line: 20.5, openLine: 20.5, pOver: 0.45, pOverOpen: 0.5 }).toward, 'away');
  assert.equal(L.lineMove({ side: 'over', line: 20.5, openLine: 20.5, pOver: 0.5, pOverOpen: 0.5 }).moved, false);
});

test('summary counts ranked, Solid+ and states the model weight', () => {
  const P = { modelWeight: 0.35, games: [{}, {}], funnel: { twoWayOffers: 774, itemsRead: 4281, held: 1, out: 2 }, record: { graded: 18, modelLogLoss: 0.79213, marketLogLoss: 0.70716 },
    rows: [row({ id: 'a', score: 81 }), row({ id: 'b', score: 40 }), row({ id: 'c', verdict: 'held' })] };
  const S = L.summary(P);
  assert.equal(S.ranked, 2);
  assert.equal(S.solid, 1);
  assert.equal(S.lines[0], '774 props priced from 4,281 ESPN BET prices across 2 games.');
  assert.match(S.unproven, /18 graded picks .* 0\.79213 .* 0\.70716 .* 35% model and 65% market/);
});

test('saved UI state is cleaned against today\'s payload', () => {
  assert.equal(L.normalizeUi({ tab: 'nope', minScore: 7, sort: 'x' }).tab, 'picks');
  assert.equal(L.normalizeUi({ minScore: 7 }).minScore, 0);
  const u = L.reconcileUi({ ...L.DEFAULT_UI, market: 'blk', game: 'old' }, { rows: [row({ id: 'a' })], games: [{ id: 'g1' }] });
  assert.equal(u.market, 'all');
  assert.equal(u.game, 'all');
});

test('feed: held reason prefers a hard problem, then a frozen line, then a warning', () => {
  assert.equal(feedHeldReason({ flags: [{ t: 'Side by order', k: 'info' }, { t: 'Pregame line, game live', k: 'info' }, { t: 'Not playing', k: 'bad' }] }), 'Not playing');
  assert.equal(feedHeldReason({ flags: [{ t: 'Side by order', k: 'info' }, { t: 'Pregame line, game live', k: 'info' }] }), 'Pregame line, game live');
  assert.equal(feedHeldReason({ flags: [{ t: 'Side by order', k: 'info' }, { t: 'Market moving against', k: 'warn' }] }), 'Market moving against');
  assert.equal(feedHeldReason({ flags: [] }), 'Too many risk flags');
});

test('feed: phone row keeps projected minutes and drops priceless Kalshi noise', () => {
  const p = rowPayload({ eventId: 'g', playerId: '1', stat: 'pts', line: 20.5, verdict: 'ranked', model: { mean: 21.04, p10: 12, p90: 30, median: 21, minutes: 33.27 },
    card: { facts: [{ k: 'Kalshi', v: 'X: 30+ points: yes bid –¢, ask –¢' }, { k: 'Kalshi', v: 'X: 30+ points: yes bid 31¢, ask 33¢' }, { k: 'Last 5', v: '22' }] } });
  assert.equal(p.model.minMean, 33.3);
  assert.equal(p.model.mean, 21);
  assert.deepEqual(p.card.facts.map((f) => f.v), ['X: 30+ points: yes bid 31¢, ask 33¢', '22']);
  assert.equal(p.id, 'g-1-pts-20.5');
});

test('icon is a valid 180×180 PNG and the shell has the Home Screen tags', () => {
  const png = iconPng(180);
  assert.equal(png.subarray(1, 4).toString(), 'PNG');
  assert.equal(png.readUInt32BE(16), 180);
  assert.equal(png.readUInt32BE(20), 180);
  const html = indexHtml({ css: '', js: '', payload: { a: '</script>' } });
  for (const tag of ['apple-mobile-web-app-capable', 'viewport-fit=cover', 'apple-touch-icon', 'manifest.webmanifest']) assert.ok(html.includes(tag), `missing ${tag}`);
  assert.ok(!html.includes('</script>"'), 'inlined payload must not close the script tag');
});

test('empty state explains where the slate is', () => {
  assert.equal(L.emptyMessage({ games: [] }), 'No NBA games on this slate.');
  assert.match(L.emptyMessage({ games: [{ state: 'post' }], rows: [] }), /games are over/);
  assert.match(L.emptyMessage({ games: [{ state: 'pre' }], rows: [] }), /not posted player props/);
  assert.match(L.emptyMessage({ games: [{ state: 'in' }, { state: 'post' }], rows: [{}] }), /tips off/);
});

test('saved fixture renders through the app helpers', async () => {
  const fs = await import('node:fs');
  const P = JSON.parse(fs.readFileSync(new URL('./fixture-app-report.json', import.meta.url), 'utf8'));
  assert.equal(P.rows.length, 40);
  const { ranked, held } = L.splitRows(P.rows);
  assert.equal(ranked.length + held.length, 40);
  for (const r of held) assert.ok(L.heldReason(r).length > 0, `held row ${r.id} has no reason`);
});

test('feed: engine ticket codes become plain words', async () => {
  const { plain } = await import('../web/app-data.js');
  assert.equal(plain('+1.5 raw (n=7) — not used: personal splits failed out of sample (FV-2026-05) and must pass §10 first'), '+1.5 raw (n=7) — not used: personal splits did not hold up when tested on past games');
  assert.equal(plain('x (FV-2026-07) y'), 'x y');
});

// ---- Backtest model rankings and the ROI tab ----
import { hybridMean, hybridCall, HYBRID, calibratedChance } from '../web/hybrid.js';
import { boxRows, playerHistory } from '../web/boxscore.js';
import { BACKTEST } from '../app/backtest.js';

const gms = (n, o = {}) => Array.from({ length: n }, (_, i) => ({ t: i, min: 30, pts: 20, reb: 6, ast: 4, fg3m: 2, ...o }));

test('hybrid model: needs 3 games and a known market', () => {
  assert.equal(hybridMean(gms(2), 'pts'), null);
  assert.equal(hybridMean(gms(5), 'stl'), null);
  const m = hybridMean(gms(10), 'pts');
  assert.ok(Math.abs(m.mean - 20) < 1e-9 && m.n === 10);
  assert.ok(Math.abs(hybridMean(gms(10), 'pra').mean - 30) < 1e-9);
});

test('hybrid model: a line far under the player mean is an over pick, blended toward the market', () => {
  const c = hybridCall({ games: gms(10, { pts: 28 }), stat: 'pts', line: 20.5, overDec: 1.91, underDec: 1.91, pOverFair: 0.5 });
  assert.equal(c.side, 'over');
  assert.ok(c.pModel > c.pSide && c.pSide > 0.5, 'market weight pulls the model chance toward 50%');
  assert.equal(c.pick, c.ev >= HYBRID.thr);
  assert.equal(hybridCall({ games: gms(10), stat: 'pts', line: 20.5, overDec: 1, underDec: 1.91, pOverFair: 0.5 }), null);
});

test('box scores: rows parse and history keeps played games in date order', () => {
  const sum = { boxscore: { players: [{ team: { abbreviation: 'LAL' }, statistics: [{ keys: ['minutes', 'points', 'rebounds', 'assists', 'threePointFieldGoalsMade-threePointFieldGoalsAttempted'],
    athletes: [{ athlete: { id: 7, displayName: 'A' }, stats: ['31', '22', '5', '3', '2-6'] }, { athlete: { id: 8, displayName: 'B' }, didNotPlay: true, stats: [] }] }] }] } };
  const rows = boxRows(sum);
  assert.deepEqual(rows[0], { pid: '7', name: 'A', team: 'LAL', starter: false, dnp: false, min: 31, pts: 22, reb: 5, ast: 3, fg3m: 2 });
  assert.equal(rows[1].dnp, true);
  const h = playerHistory([{ id: 'b', start: '2026-12-02T00:00Z' }, { id: 'a', start: '2026-12-01T00:00Z' }], { a: rows, b: [{ ...rows[0], pts: 10 }] });
  assert.deepEqual(h['7'].map((x) => x.pts), [22, 10]);
  assert.equal(h['8'], undefined);
});

test('rankings: backtest call wins over the engine call, sorted by expected return', () => {
  const a = row({ id: 'a', score: 80 });
  const b = row({ id: 'b', score: 20, bt: { side: 'under', pSide: 0.6, pMkt: 0.5, ev: 0.2, price: -110, pick: true, rank: 1 } });
  const c = row({ id: 'c', score: 10, bt: { side: 'over', pSide: 0.52, pMkt: 0.5, ev: 0.01, price: -110, pick: false, rank: 2 } });
  assert.deepEqual(L.sortRows([a, c, b], 'bt').map((r) => r.id), ['b', 'c', 'a']);
  assert.equal(L.callOf(b).side, 'under');
  assert.equal(L.callOf(a).src, 'engine');
  assert.deepEqual(L.filterRows([a, b, c], { show: 'picks' }).map((r) => r.id), ['b']);
  assert.deepEqual(L.filterRows([a, b, c], { side: 'under' }).map((r) => r.id), ['b']);
  assert.deepEqual(L.rankSummary({ rows: [a, b, c] }), { total: 3, withBt: 2, picks: 1, positive: 2 });
});

test('rankings: payload carries the backtest call and rank', () => {
  const p = rowPayload({ ...row({ id: 'x' }), overAm: -115, underAm: -105, btRank: 4, bt: { side: 'under', pSide: 0.61234, pMkt: 0.5, ev: 0.1666, mean: 18.44, min: 31.27, n: 12, pick: true, pCal: 0.52345, evCal: 0.00051 } });
  assert.deepEqual(p.bt, { side: 'under', pSide: 0.612, pMkt: 0.5, ev: 0.167, mean: 18.4, min: 31.3, n: 12, pick: true, pCal: 0.523, evCal: 0.001, price: -105, rank: 4 });
});

test('ui: ROI tab accepted; sorts and filters of the defeated old model fall back to the ranking', () => {
  assert.equal(L.normalizeUi({ tab: 'roi' }).tab, 'roi');
  assert.equal(L.normalizeUi({}).sort, 'bt');
  assert.equal(L.normalizeUi({ sort: 'score' }).sort, 'bt');
  assert.equal(L.normalizeUi({ sort: 'tip' }).sort, 'tip');
  assert.equal(L.normalizeUi({ show: 'engine50' }).show, 'all');
});

test('calibrated chance: market-led, model nudges it, junk in gives null', () => {
  const c = calibratedChance(0.7, 0.5, 'ast');
  assert.ok(c > 0.5 && c < 0.6, 'a 70% model and a 50% market gives a small lean, not 60%');
  assert.ok(calibratedChance(0.5, 0.7, 'ast') > 0.6, 'the market carries most of the weight');
  assert.equal(calibratedChance(NaN, 0.5, 'pts'), null);
  assert.equal(calibratedChance(0.5, 0.5, 'stl'), null);
  for (const [a, b] of [[0, 0.5], [1, 0.5], [0.5, 0], [0.5, 1]]) { const v = calibratedChance(a, b, 'pts'); assert.ok(v >= 0 && v <= 1); }
  const h = hybridCall({ games: gms(10, { ast: 9 }), stat: 'ast', line: 6.5, overDec: 1.91, underDec: 1.91, pOverFair: 0.5 });
  assert.ok(h.pCal > 0.5 && h.pCal < h.pSide, 'calibrated chance sits between the market and the blend');
  assert.ok(Math.abs(h.evCal - (h.pCal * 1.91 - 1)) < 1e-12);
});

test('calibrated chance: failure inputs never throw (frozen case B15)', () => {
  for (const g of [[], gms(2), gms(5, { min: 0 }), gms(5, { pts: NaN })]) assert.equal(hybridCall({ games: g, stat: 'pts', line: 20.5, overDec: 1.9, underDec: 1.9, pOverFair: 0.5 }), null);
  for (const [o, u, f] of [[1, 1.9, 0.5], [1.9, 1.9, 0], [1.9, 1.9, 1]]) assert.equal(hybridCall({ games: gms(10), stat: 'pts', line: 20.5, overDec: o, underDec: u, pOverFair: f }), null);
  const big = hybridCall({ games: gms(10, { pts: 60 }), stat: 'pts', line: 20, overDec: 1.9, underDec: 1.9, pOverFair: 0.5 });
  const tiny = hybridCall({ games: gms(10, { fg3m: 0.2 }), stat: 'fg3m', line: 0.5, overDec: 1.9, underDec: 1.9, pOverFair: 0.5 });
  for (const c of [big, tiny]) assert.ok(c.pCal >= 0 && c.pCal <= 1 && Number.isFinite(c.ev));
});

test('ROI tab: the live model is the one with the best held-out return', () => {
  const live = BACKTEST.designs.find((d) => d.live);
  assert.equal(Math.max(...BACKTEST.designs.map((d) => d.test[1])), live.test[1]);
  assert.ok(BACKTEST.designs.every((d) => d.test[1] < 18), 'no design reached the +18% target, and the tab must not say otherwise');
});
