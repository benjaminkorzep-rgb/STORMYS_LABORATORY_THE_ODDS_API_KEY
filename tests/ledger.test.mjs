// node --test tests/ledger.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../core/ledger.js';
import { parseEspnPropBets, parseEspnBoxscore, marketOf } from '../core/ledger-sources.js';

const TIP = '2026-12-13T00:00:00.000Z';
const at = (minBefore) => new Date(Date.parse(TIP) - minBefore * 60000);
const player = (over = {}) => ({ id: '111', name: 'Test Guard', team: 'IND', status: 'Active', pPlay: 0.99, min: { mean: 32 }, form: { season: { min: 32, n: 20 }, decayed: { min: 32.5 } }, proj: { pts: { mean: 24, p10: 16, p90: 32 }, reb: { mean: 4, p10: 1, p90: 7 }, ast: { mean: 6, p10: 3, p90: 9 }, fg3m: { mean: 2.5, p10: 0.5, p90: 4.5 }, pra: { mean: 34, p10: 24, p90: 44 } }, ...over });
const snapAt = (now, game = {}) => ({ generatedAt: new Date(now - 60000).toISOString(), method: { engineVersion: '1.0.0-priors' }, games: [{ id: '900', date: TIP, state: 'pre', home: {}, away: {}, analysis: { players: [player()] }, ...game }] });
const offer = (o = {}) => ({ gameId: '900', playerId: '111', market: 'pts', line: 20.5, overPrice: -110, underPrice: -110, book: 'ESPN BET', source: 'test', fetchedUtc: at(60).toISOString(), ...o });

test('odds helpers: american/decimal conversion and power no-vig', () => {
  assert.equal(L.toDecimal(-110).toFixed(4), '1.9091');
  assert.equal(L.toDecimal('+150'), 2.5);
  assert.equal(L.toDecimal(1.87), 1.87);
  assert.equal(L.toDecimal('EVEN'), 2);
  assert.ok(Math.abs(L.powerNoVig(1.9091, 1.9091) - 0.5) < 1e-9);
  const p = L.powerNoVig(L.toDecimal(-150), L.toDecimal(130));
  assert.ok(p > 0.55 && p < 0.6);
});

test('model probability from the projection band', () => {
  assert.ok(Math.abs(L.pOverFromBand({ mean: 20, p10: 12, p90: 28 }, 20.5) - 0.475) < 0.02);
  assert.ok(L.pOverFromBand({ mean: 24, p10: 16, p90: 32 }, 20.5) > 0.6);
  const integer = L.pOverFromBand({ mean: 20, p10: 12, p90: 28 }, 20); // push removed -> 0.5
  assert.ok(Math.abs(integer - 0.5) < 1e-6);
});

test('locks a pick inside the window with frozen fields and a valid hash', () => {
  const now = at(60);
  const { ledger, added } = L.lockPicks(L.emptyLedger(now), snapAt(now), [offer()], { now });
  assert.equal(added.length, 1);
  const p = added[0];
  assert.equal(p.side, 'over');
  assert.equal(p.confirmedUtc, now.toISOString());
  assert.ok(new Date(p.confirmedUtc) < new Date(p.startUtc));
  assert.ok(p.edge >= 0.03 && Math.abs(p.pMarket - 0.5) < 1e-4);
  assert.ok(Object.isFrozen(p));
  assert.equal(p.hash, L.pickHash(p));
  assert.deepEqual(L.verifyLedger(ledger), { ok: true, problems: [] });
});

test('never locks outside the window, after tip, from a stale snapshot, or without a two-sided price', () => {
  const early = at(400), late = at(1), tipped = at(-5);
  assert.equal(L.lockPicks(null, snapAt(early), [offer()], { now: early }).added.length, 0);
  assert.equal(L.lockPicks(null, snapAt(late), [offer()], { now: late }).added.length, 0);
  assert.equal(L.lockPicks(null, snapAt(tipped), [offer()], { now: tipped }).added.length, 0);
  const now = at(60);
  assert.equal(L.lockPicks(null, snapAt(now, { state: 'in' }), [offer()], { now }).added.length, 0);
  const stale = { ...snapAt(now), generatedAt: new Date(now - 3 * 3600e3).toISOString() };
  assert.equal(L.lockPicks(null, stale, [offer()], { now }).skipped.staleSnapshot, 1);
  assert.equal(L.lockPicks(null, snapAt(now), [offer({ underPrice: null })], { now }).skipped.noTwoSidedPrice, 1);
  assert.equal(L.lockPicks(null, snapAt(now), [offer({ line: 24 })], { now }).skipped.noEdge, 1);
});

test('one pick per game, player and market: a later line move does not add or change a pick', () => {
  const t1 = at(80), t2 = at(40);
  const first = L.lockPicks(L.emptyLedger(t1), snapAt(t1), [offer()], { now: t1 });
  const copy = JSON.stringify(first.ledger.picks);
  const second = L.lockPicks(first.ledger, snapAt(t2), [offer({ line: 19.5 })], { now: t2 });
  assert.equal(second.added.length, 0);
  assert.equal(second.skipped.alreadyLocked, 1);
  assert.equal(JSON.stringify(second.ledger.picks), copy);
});

test('tampering with a locked pick is detected', () => {
  const now = at(60);
  const { ledger } = L.lockPicks(L.emptyLedger(now), snapAt(now), [offer()], { now });
  const before = JSON.parse(JSON.stringify(ledger));
  const edited = JSON.parse(JSON.stringify(ledger));
  edited.picks[0].line = 18.5;
  assert.equal(L.verifyLedger(edited).ok, false);
  assert.throws(() => L.assertAppendOnly(before, edited), /append-only/);
  const dropped = { ...edited, picks: [] };
  assert.throws(() => L.assertAppendOnly(before, dropped), /append-only/);
});

test('closes update until tip, then freeze; grades are appended separately', () => {
  const t = at(60);
  const { ledger } = L.lockPicks(L.emptyLedger(t), snapAt(t), [offer()], { now: t });
  const id = ledger.picks[0].id;
  assert.equal(L.recordCloses(ledger, [offer({ overPrice: -125, underPrice: 105 })], { now: at(10) }), 1);
  const close = ledger.closes[id];
  assert.equal(L.recordCloses(ledger, [offer({ overPrice: +200, underPrice: -250 })], { now: at(-10) }), 0);
  assert.deepEqual(ledger.closes[id], close);
  const pickBefore = JSON.stringify(ledger.picks);
  const g = L.gradePicks(ledger, { 900: { final: true, players: { 111: { played: true, pts: 27, reb: 3, ast: 5, fg3m: 2 } } } }, { now: at(-200) });
  assert.equal(g[0].result, 'win');
  assert.equal(JSON.stringify(ledger.picks), pickBefore);
  assert.equal(L.gradePicks(ledger, { 900: { final: true, players: { 111: { played: true, pts: 3 } } } }, { now: at(-300) }).length, 0); // never regraded
  assert.ok(L.verifyLedger(ledger).ok);
});

test('void when the player sits, push on the number, PRA adds up', () => {
  const t = at(60);
  const snap = snapAt(t);
  const { ledger } = L.lockPicks(L.emptyLedger(t), snap, [offer(), offer({ market: 'pra', line: 30 })], { now: t });
  assert.equal(ledger.picks.length, 2);
  L.gradePicks(ledger, { 900: { final: true, players: { 111: { played: true, pts: 20, reb: 5, ast: 5 } } } }, { now: at(-200) });
  const byMarket = Object.fromEntries(ledger.picks.map((p) => [p.market, ledger.grades.find((g) => g.id === p.id)]));
  assert.equal(byMarket.pts.result, 'loss');
  assert.equal(byMarket.pra.result, 'push');
  const l2 = L.lockPicks(L.emptyLedger(t), snap, [offer()], { now: t }).ledger;
  L.gradePicks(l2, { 900: { final: true, players: { 111: { played: false } } } }, { now: at(-200) });
  assert.equal(l2.grades[0].result, 'void');
  assert.equal(L.gradePicks(L.lockPicks(L.emptyLedger(t), snap, [offer()], { now: t }).ledger, { 900: { final: false, players: {} } }, { now: at(-200) }).length, 0);
});

test('summary compares with the market baseline and gates promotion at 300 graded', () => {
  const ledger = L.emptyLedger();
  for (let i = 0; i < 300; i++) {
    const p = { id: `p${i}`, side: 'over', pModel: 0.6, pMarket: 0.5, decimalPrice: 1.91 };
    ledger.picks.push(p);
    ledger.grades.push({ id: p.id, result: i % 10 < 6 ? 'win' : 'loss', actual: 0 });
    ledger.closes[p.id] = { decimalPrice: 1.85, pMarket: 0.52 };
  }
  const s = L.summarize(ledger);
  assert.equal(s.decided, 300);
  assert.equal(s.hitRate, 0.6);
  assert.ok(s.model.logLoss < s.marketOnSamePicks.logLoss);
  assert.ok(s.clv.price > 0);
  assert.equal(s.promotion.passes, true);
  ledger.grades.pop();
  assert.equal(L.summarize(ledger).promotion.status, 'collecting: 299/300 graded');
});

test('Sheet rows follow the Pick ledger tab columns', () => {
  const t = at(60);
  const { ledger } = L.lockPicks(L.emptyLedger(t), snapAt(t), [offer()], { now: t });
  const rows = L.toSheetRows(ledger);
  assert.equal(L.SHEET_COLUMNS.length, 29);
  assert.equal(rows[0].length, 29);
  const csv = L.toCsv(ledger).split('\n');
  assert.equal(csv[0].split(',')[0], 'Pick occurrence ID');
  assert.equal(csv[1].split(',')[7], 'pts');
});

test('ESPN prop parser: both-sides shape, per-side shape, unknown markets skipped', () => {
  const a = parseEspnPropBets({ items: [
    { athlete: { $ref: 'http://x/athletes/111?lang=en' }, type: { name: 'Total Points' }, current: { target: { value: 20.5 }, over: { american: '-115' }, under: { american: '-105' } } },
    { athlete: { $ref: 'http://x/athletes/111' }, type: { name: 'Total Rebounds' }, current: { target: { value: 4.5 }, over: { american: '+100' } } },
    { athlete: { $ref: 'http://x/athletes/111' }, type: { name: 'Double Double' }, current: { target: { value: 0.5 } } },
  ] }, { gameId: 900 });
  assert.equal(a.offers.length, 1);
  assert.deepEqual([a.offers[0].market, a.offers[0].line, a.offers[0].overPrice], ['pts', 20.5, '-115']);
  assert.equal(a.stats.oneSided, 1);
  assert.equal(a.stats.unknownMarket, 1);
  const b = parseEspnPropBets({ items: [
    { athlete: { id: 222 }, name: 'Total Assists Over', line: 6.5, odds: { american: '-120' } },
    { athlete: { id: 222 }, name: 'Total Assists Under', line: 6.5, odds: { american: '+100' } },
  ] }, { gameId: 900 });
  assert.equal(b.offers.length, 1);
  assert.equal(b.offers[0].market, 'ast');
  assert.equal(marketOf('Points + Rebounds + Assists'), 'pra');
  assert.equal(marketOf('Total 3-Point Field Goals Made'), 'fg3m');
  assert.equal(marketOf('Points + Rebounds'), null);
});

test('ESPN box score parser reads stats and DNPs', () => {
  const r = parseEspnBoxscore({ header: { competitions: [{ status: { type: { completed: true, state: 'post' } } }] }, boxscore: { players: [{ statistics: [{ labels: ['MIN', 'FG', '3PT', 'FT', 'OREB', 'DREB', 'REB', 'AST', 'STL', 'BLK', 'TO', 'PF', '+/-', 'PTS'], athletes: [
    { athlete: { id: '111' }, stats: ['34', '9-17', '3-7', '4-4', '1', '4', '5', '7', '1', '0', '2', '3', '+6', '25'] },
    { athlete: { id: '333' }, stats: [], didNotPlay: true },
  ] }] }] } });
  assert.equal(r.final, true);
  assert.deepEqual(r.players['111'], { played: true, pts: 25, reb: 5, ast: 7, fg3m: 3 });
  assert.deepEqual(r.players['333'], { played: false });
});

// ---------------------------------------------------------------- ESPN today: unlabelled price pairs
import { readFileSync } from 'node:fs';
const REAL = JSON.parse(readFileSync(new URL('./fixtures/espn-propbets-sample.json', import.meta.url)));

test('real ESPN prop items: two unlabelled items per line become one line-only offer; milestones and combos skipped', () => {
  const g = REAL.games['401910098'];
  const { offers, stats } = parseEspnPropBets({ items: g.items }, { gameId: '401910098' });
  assert.equal(stats.unlabelledPairs, 5);
  assert.equal(stats.offers, 5);
  assert.deepEqual(offers.map((o) => o.market).sort(), ['ast', 'fg3m', 'pra', 'pts', 'reb']);
  const pts = offers.find((o) => o.market === 'pts');
  assert.equal(pts.line, 18.5);
  assert.equal(pts.sidesLabelled, false);
  assert.deepEqual([...pts.prices].sort(), ['-106', '-121']);
  assert.equal('overPrice' in pts || 'underPrice' in pts, false); // no side guessed
  const all = Object.entries(REAL.games).flatMap(([id, v]) => parseEspnPropBets({ items: v.items }, { gameId: id }).offers);
  assert.ok(all.length >= 25 && all.every((o) => o.sidesLabelled === false && o.prices.length === 2));
});

test('unlabelled pair: both sides judged against the dearer price, so the edge is never overstated', () => {
  const mk = L.marketSides({ prices: ['-106', '-121'] });
  assert.equal(mk.labelled, false);
  const qa = L.powerNoVig(L.toDecimal(-106), L.toDecimal(-121));
  assert.ok(Math.abs(mk.over.p - Math.max(qa, 1 - qa)) < 1e-12 && mk.over.p > 0.5);
  assert.deepEqual(mk.over, mk.under);
  assert.equal(mk.over.dec, Math.min(L.toDecimal(-106), L.toDecimal(-121)));
  // labelled offers keep their sides
  const lab = L.marketSides({ overPrice: -150, underPrice: 130 });
  assert.ok(lab.labelled && lab.over.p > 0.55 && Math.abs(lab.over.p + lab.under.p - 1) < 1e-12);
  assert.equal(L.marketSides({ prices: ['-110'] }), null);
});

test('locks from an unlabelled pair with the conservative market chance, and records it', () => {
  const now = at(60);
  const pair = offer({ overPrice: undefined, underPrice: undefined, prices: ['-121', '-106'], sidesLabelled: false });
  const { added } = L.lockPicks(L.emptyLedger(now), snapAt(now), [pair], { now });
  assert.equal(added.length, 1);
  const p = added[0];
  const worst = L.marketSides(pair).over;
  assert.equal(p.sidesLabelled, false);
  assert.ok(Math.abs(p.pMarket - worst.p) < 1e-4 && p.pMarket > 0.5);
  assert.equal(p.decimalPrice, Math.round(worst.dec * 1e4) / 1e4);
  assert.ok(Math.abs(p.edge - (p.pModel - p.pMarket)) < 1e-4);
  assert.equal(p.hash, L.pickHash(p));
  // a pair whose dearer side leaves under 3 points of edge is skipped, even if the cheaper side would have cleared it
  const tight = offer({ line: 22.5, overPrice: undefined, underPrice: undefined, prices: ['-150', '+125'] });
  assert.equal(L.lockPicks(L.emptyLedger(now), snapAt(now), [tight], { now }).added.length, 0);
});

// ---------------------------------------------------------------- minutes check before any lock
test('minutes check: injury designation, missing game logs and minutes-driven leans are held back', () => {
  const ok = L.minutesCheck(player(), 'under');
  assert.equal(ok.ok, true);
  const dtd = L.minutesCheck(player({ status: 'Day-To-Day', pPlay: 0.7 }), 'over');
  assert.deepEqual([dtd.ok, dtd.reason], [false, 'status']);
  assert.equal(L.minutesCheck(player({ pPlay: 0.6 }), 'over').reason, 'status');
  assert.equal(L.minutesCheck(player({ form: { season: { min: 30, n: 3 }, decayed: { min: 30 } } }), 'over').reason, 'noSource');
  assert.equal(L.minutesCheck(player({ form: null }), 'over').reason, 'noSource');
  // Zubac on Sunday's slate: projected 23.1 min against 26.5 recent; an under rests on that cut
  const zubac = player({ min: { mean: 23.1 }, form: { season: { min: 25.3, n: 19 }, decayed: { min: 26.5 } } });
  const z = L.minutesCheck(zubac, 'under');
  assert.deepEqual([z.ok, z.reason, z.projectedMin, z.recentMin], [false, 'minutes', 23.1, 26.5]);
  assert.equal(L.minutesCheck(zubac, 'over').ok, true); // an over is not helped by the cut
  // the mirror case: projected minutes well above recent, an over is held
  assert.equal(L.minutesCheck(player({ min: { mean: 36 }, form: { season: { min: 30, n: 20 }, decayed: { min: 30 } } }), 'over').reason, 'minutes');
  // inside tolerance (max of 3 min or 10%) is fine
  assert.equal(L.minutesCheck(player({ min: { mean: 30 }, form: { season: { min: 32, n: 20 }, decayed: { min: 32.5 } } }), 'under').ok, true);
});

test('held-back leans are reported, not locked, and can still lock on a later run once minutes check out', () => {
  const t1 = at(120), t2 = at(40);
  const cut = snapAt(t1, { analysis: { players: [player({ min: { mean: 25 }, proj: { ...player().proj, pts: { mean: 17, p10: 10, p90: 24 } } })] } });
  const r1 = L.lockPicks(L.emptyLedger(t1), cut, [offer()], { now: t1 });
  assert.equal(r1.added.length, 0);
  assert.equal(r1.heldBack.length, 1);
  assert.deepEqual([r1.heldBack[0].reason, r1.heldBack[0].side, r1.heldBack[0].projectedMin, r1.heldBack[0].recentMin], ['minutes', 'under', 25, 32.5]);
  assert.equal(r1.skipped['held:minutes'], 1);
  const dtd = L.lockPicks(L.emptyLedger(t1), snapAt(t1, { analysis: { players: [player({ status: 'Day-To-Day', pPlay: 0.7 })] } }), [offer()], { now: t1 });
  assert.deepEqual([dtd.added.length, dtd.heldBack[0].reason], [0, 'status']);
  // later run: player confirmed active with normal minutes -> locks
  const r2 = L.lockPicks(r1.ledger, snapAt(t2), [offer()], { now: t2 });
  assert.equal(r2.added.length, 1);
  assert.ok(L.verifyLedger(r2.ledger).ok);
});

test('a game with no posted prop lines locks nothing: no placeholder picks', () => {
  const now = at(60);
  const twoGames = snapAt(now);
  twoGames.games.push({ ...twoGames.games[0], id: '901' }); // like LAC at SA: projections, no lines
  const { ledger } = L.lockPicks(L.emptyLedger(now), twoGames, [offer()], { now });
  assert.deepEqual(ledger.picks.map((p) => p.gameId), ['900']);
  assert.equal(L.offersFromSnapshot(twoGames).length, 0);
});
