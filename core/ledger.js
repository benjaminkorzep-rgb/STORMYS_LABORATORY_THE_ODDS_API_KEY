// Pick ledger: the app locks its own player-prop picks before tip-off and never edits them afterwards.
// Pure functions (no I/O) so the same code runs in Node, Workers and the browser.
//
//   lockPicks(ledger, snapshot, offers, { now })   -> append new frozen picks for games about to tip
//   recordCloses(ledger, offers, { now })           -> latest same-line price seen before tip (for CLV)
//   gradePicks(ledger, results, { now })            -> append grades in a separate list (picks untouched)
//   verifyLedger(ledger)                            -> every pick still matches its hash and was locked pre-tip
//   summarize(ledger, baseline)                     -> hit rate, ROI, Brier, log loss, CLV vs the market baseline
//   toSheetRows(ledger)                             -> rows for the "Pick ledger" tab, same column order
//
// Rules ("Append grading separately; never overwrite snapshots"):
//   * a pick is written once; its fields are frozen and covered by a sha256 hash
//   * one pick per game + player + market, ever (a later line move does not create a second pick)
//   * a pick is only accepted when confirmedUtc < startUtc and the game is still "pre"
//   * closes and grades live outside the pick, keyed by pick id
import { createHash } from 'node:crypto';

export const LEDGER_SCHEMA = 'pick-ledger/1';
export const MARKETS = ['pts', 'reb', 'ast', 'fg3m', 'pra'];
export const DEFAULTS = Object.freeze({
  lockWindowMin: 360, // lock picks in the last 6 hours before tip: scheduled runs land hours apart, a tighter window misses games
  minLeadMin: 2,      // never lock inside 2 minutes of tip
  maxSnapshotAgeMin: 45, // refuse to lock from a stale snapshot
  minEdge: 0.03,      // model probability must beat the no-vig market by 3 points
  minPActive: 0.85,   // hold back players who might not play
  minFormGames: 5,    // real recent minutes need at least this many logged games
  minutesTolMin: 3,   // projected vs recent minutes: gap allowed before a lean counts as minutes-driven...
  minutesTolPct: 0.10, // ...or this share of recent minutes, whichever is larger
  sides: ['over', 'under'],
  league: 'NBA',
});
// Market baseline from the "NFL NBA Backtest and Operations" sheet (2,278 graded NBA OVER props, Oct 24–31, 2026).
export const MARKET_BASELINE = Object.freeze({
  n: 2278, hitRate: 0.4750, flatRoi: -0.0814, brier: 0.24679, logLoss: 0.68672, ece: 0.0129, clv: -0.0783,
  promotion: { minGraded: 300, beat: ['logLoss', 'clv'] },
});
export const SHEET_COLUMNS = ['Pick occurrence ID', 'Snapshot or list ID', 'League', 'Game ID', 'Start UTC', 'Player ID', 'Player', 'Prop type', 'Side', 'Line', 'Decimal price', 'Book', 'Source', 'Fetched UTC', 'As-of UTC', 'Confirmed UTC', 'Model version', 'P model', 'P market power', 'P active', 'Opportunity mean', 'P >=1 carry', '3-game snaps', 'Reliability error', 'Edge', 'EV', 'Result', 'Actual', 'Close original-line odds'];

const FROZEN = ['id', 'snapshotId', 'league', 'gameId', 'startUtc', 'playerId', 'player', 'team', 'market', 'side', 'line', 'decimalPrice', 'otherDecimalPrice', 'book', 'source', 'fetchedUtc', 'asOfUtc', 'confirmedUtc', 'modelVersion', 'pModel', 'pMarket', 'pActive', 'oppMean', 'edge', 'ev', 'sidesLabelled'];

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const round = (x, d = 4) => (isNum(x) ? Math.round(x * 10 ** d) / 10 ** d : null);
const sha = (s) => createHash('sha256').update(s).digest('hex');
export function canonical(v) {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
  return JSON.stringify(v === undefined ? null : v);
}
export const pickHash = (p) => sha(canonical(Object.fromEntries(FROZEN.map((k) => [k, p[k] ?? null]))));
export const pickKey = (gameId, playerId, market) => `${gameId}|${playerId}|${market}`;

export function emptyLedger(now = new Date()) {
  return { schema: LEDGER_SCHEMA, createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(), picks: [], closes: {}, grades: [], log: [] };
}

// ------------------------------------------------------------ odds helpers
export function toDecimal(price) {
  if (price == null || price === '') return null;
  if (typeof price === 'string') {
    const s = price.trim().toUpperCase();
    if (s === 'EVEN' || s === 'EV') return 2;
    price = Number(s.replace(/^\+/, ''));
    if (!Number.isFinite(price)) return null;
    if (Math.abs(price) >= 100) return price > 0 ? 1 + price / 100 : 1 + 100 / -price; // american
    return price > 1 ? price : null;
  }
  if (!isNum(price)) return null;
  if (Math.abs(price) >= 100) return price > 0 ? 1 + price / 100 : 1 + 100 / -price;
  return price > 1 ? price : null; // already decimal
}
// Power-method no-vig probability: solve q1^k + q2^k = 1 for k, return q1^k.
export function powerNoVig(dec1, dec2) {
  if (!(dec1 > 1) || !(dec2 > 1)) return null;
  const q1 = 1 / dec1, q2 = 1 / dec2;
  if (q1 + q2 <= 1) return q1 / (q1 + q2); // no overround: plain normalisation
  let lo = 1, hi = 10;
  for (let i = 0; i < 80; i++) { const k = (lo + hi) / 2; (q1 ** k + q2 ** k > 1 ? (lo = k) : (hi = k)); }
  return q1 ** ((lo + hi) / 2);
}

// ------------------------------------------------------------ model probability
function erf(x) { // Abramowitz-Stegun 7.1.26
  const s = Math.sign(x); x = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * x);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return s * y;
}
const normCdf = (z) => 0.5 * (1 + erf(z / Math.SQRT2));
// P(stat > line | plays), from the engine's mean and 10th–90th band. Integer lines: pushes removed.
export function pOverFromBand(band, line) {
  if (!band || !isNum(band.mean) || !isNum(line)) return null;
  const sd = isNum(band.p10) && isNum(band.p90) && band.p90 > band.p10 ? (band.p90 - band.p10) / (2 * 1.2815516) : Math.max(1, Math.sqrt(Math.max(band.mean, 0.5)));
  const cdf = (x) => normCdf((x - band.mean) / sd);
  let p;
  if (Number.isInteger(line)) { const over = 1 - cdf(line + 0.5), under = cdf(line - 0.5); p = over + under > 0 ? over / (over + under) : null; }
  else p = 1 - cdf(line);
  return p == null ? null : Math.min(0.98, Math.max(0.02, p));
}

// ------------------------------------------------------------ offers
// Offer = { gameId, playerId, player, market, line, overPrice, underPrice, book, source, fetchedUtc }
// Prices may be American (-115) or decimal (1.87). Offers from snapshot game.props / player.props are accepted too.
export function offersFromSnapshot(snap) {
  const out = [];
  for (const g of snap?.games || []) {
    for (const pr of g.props || []) out.push({ gameId: g.id, ...pr, market: pr.market || pr.stat, playerId: pr.playerId, source: pr.source || 'snapshot', fetchedUtc: pr.fetchedUtc || snap.generatedAt });
    for (const p of g.analysis?.players || []) for (const m of MARKETS) {
      const x = p.props?.[m]; if (!x || !isNum(x.line)) continue;
      out.push({ gameId: g.id, playerId: p.id, player: p.name, market: m, line: x.line, overPrice: x.overPrice ?? x.over, underPrice: x.underPrice ?? x.under, book: x.book || null, source: 'snapshot', fetchedUtc: snap.generatedAt });
    }
  }
  return out;
}

// Market view of one offer, per side. Labelled offers: power no-vig on over/under.
// Unlabelled pair (ESPN today: two prices, no side named, order not fixed): nothing is guessed. Each side is
// judged against the dearer of the two prices, so the market chance used is the higher one and the price used
// is the shorter one. A pick from such a pair can only understate its edge, never overstate it.
export function marketSides(of) {
  const dOver = toDecimal(of.overPrice), dUnder = toDecimal(of.underPrice);
  const mOver = powerNoVig(dOver, dUnder);
  if (mOver != null) return { labelled: true, over: { p: mOver, dec: dOver, other: dUnder }, under: { p: 1 - mOver, dec: dUnder, other: dOver } };
  const pair = Array.isArray(of.prices) && of.prices.length === 2 ? of.prices.map(toDecimal) : null;
  if (!pair || !(pair[0] > 1) || !(pair[1] > 1)) return null;
  const qa = powerNoVig(pair[0], pair[1]);
  if (qa == null) return null;
  const worst = { p: Math.max(qa, 1 - qa), dec: Math.min(pair[0], pair[1]), other: Math.max(pair[0], pair[1]) };
  return { labelled: false, over: worst, under: worst };
}

// Minutes check, run on a lean before it may lock. The projection's minutes are compared with the player's real
// recent minutes from the box-score game logs in the snapshot (form.decayed.min, weighted toward the last 5 games).
// A lean is held back, never locked, when:
//   status    the player has any injury designation (Day-To-Day, Questionable, ...) or a play chance under minPActive
//   noSource  there are no real recent minutes to check against (no game log, or fewer than minFormGames games)
//   minutes   the projection gives materially fewer minutes than recently played and the lean is an under, or
//             materially more and the lean is an over: the lean rests on a minutes call no source confirms.
export function minutesCheck(pl, side, o = DEFAULTS) {
  const proj = pl?.min?.mean, recent = pl?.form?.decayed?.min, n = pl?.form?.season?.n;
  const info = { projectedMin: isNum(proj) ? proj : null, recentMin: isNum(recent) ? recent : null, games: isNum(n) ? n : null, status: pl?.status || null };
  const st = String(pl?.status || 'Active');
  if (!/^active$/i.test(st) || (isNum(pl?.pPlay) && pl.pPlay < o.minPActive)) return { ok: false, reason: 'status', detail: `${st}, play chance ${pl?.pPlay ?? 'n/a'}`, ...info };
  if (!isNum(proj) || !isNum(recent) || !(n >= o.minFormGames)) return { ok: false, reason: 'noSource', detail: 'no recent box-score minutes to check the projection against', ...info };
  const gap = proj - recent, tol = Math.max(o.minutesTolMin, o.minutesTolPct * recent);
  if ((side === 'under' && gap < -tol) || (side === 'over' && gap > tol)) return { ok: false, reason: 'minutes', detail: `projected ${proj} min vs ${recent} recent (${gap > 0 ? '+' : ''}${round(gap, 1)})`, ...info };
  return { ok: true, ...info };
}

const minutesTo = (iso, now) => (Date.parse(iso) - now.getTime()) / 60000;

// ------------------------------------------------------------ lock
export function lockPicks(ledger, snap, offers, { now = new Date(), ...opts } = {}) {
  const o = { ...DEFAULTS, ...opts };
  now = new Date(now);
  const L = ledger || emptyLedger(now);
  const taken = new Set(L.picks.map((p) => pickKey(p.gameId, p.playerId, p.market)));
  const added = [], skipped = {}, heldBack = [];
  const skip = (why) => { skipped[why] = (skipped[why] || 0) + 1; };
  if (!snap || !Array.isArray(snap.games)) return { ledger: L, added, heldBack, skipped: { noSnapshot: 1 } };
  const asOf = snap.generatedAt;
  if (!asOf || minutesTo(asOf, now) < -o.maxSnapshotAgeMin) return { ledger: L, added, heldBack, skipped: { staleSnapshot: 1 } };
  const games = new Map(snap.games.map((g) => [String(g.id), g]));
  const modelVersion = snap.method?.engineVersion || null;
  for (const of of offers || []) {
    const g = games.get(String(of.gameId));
    if (!g) { skip('unknownGame'); continue; }
    if (g.state !== 'pre') { skip('notPre'); continue; }
    const mins = minutesTo(g.date, now);
    if (!(mins >= o.minLeadMin)) { skip('tooLate'); continue; }
    if (mins > o.lockWindowMin) { skip('tooEarly'); continue; }
    const market = String(of.market || '').toLowerCase();
    if (!MARKETS.includes(market)) { skip('market'); continue; }
    const pl = (g.analysis?.players || []).find((p) => String(p.id) === String(of.playerId)) ||
      (of.player ? (g.analysis?.players || []).find((p) => p.name === of.player) : null);
    if (!pl) { skip('noProjection'); continue; }
    const key = pickKey(g.id, pl.id, market);
    if (taken.has(key)) { skip('alreadyLocked'); continue; }
    const line = Number(of.line);
    const mk = marketSides(of);
    if (!isNum(line) || !mk) { skip('noTwoSidedPrice'); continue; }
    const pOver = pOverFromBand(pl.proj?.[market], line);
    if (pOver == null) { skip('noBand'); continue; }
    let best = null;
    for (const side of o.sides) {
      const pModel = side === 'over' ? pOver : 1 - pOver;
      const pMarket = mk[side].p;
      const edge = pModel - pMarket;
      if (edge >= o.minEdge && (!best || edge > best.edge)) best = { side, pModel, pMarket, edge, dec: mk[side].dec, other: mk[side].other };
    }
    if (!best) { skip('noEdge'); continue; }
    const mc = minutesCheck(pl, best.side, o);
    if (!mc.ok) {
      skip(`held:${mc.reason}`);
      heldBack.push({ gameId: String(g.id), playerId: String(pl.id), player: pl.name, team: pl.team || null, market, side: best.side, line, edge: round(best.edge), pModel: round(best.pModel), pMarket: round(best.pMarket), reason: mc.reason, detail: mc.detail, projectedMin: mc.projectedMin, recentMin: mc.recentMin });
      continue; // not added to `taken`: a later run with confirmed minutes may still lock it before tip
    }
    const confirmedUtc = now.toISOString();
    const pick = {
      id: sha(`${key}|${best.side}|${line}|${confirmedUtc}`).slice(0, 16),
      snapshotId: asOf, league: o.league, gameId: String(g.id), startUtc: new Date(g.date).toISOString(),
      playerId: String(pl.id), player: pl.name, team: pl.team || null, market, side: best.side, line,
      decimalPrice: round(best.dec, 4), otherDecimalPrice: round(best.other, 4), book: of.book || null, source: of.source || null,
      fetchedUtc: of.fetchedUtc || null, asOfUtc: asOf, confirmedUtc, modelVersion,
      pModel: round(best.pModel), pMarket: round(best.pMarket), pActive: isNum(pl.pPlay) ? pl.pPlay : null,
      oppMean: isNum(pl.min?.mean) ? pl.min.mean : null, edge: round(best.edge), ev: round(best.pModel * best.dec - 1), sidesLabelled: mk.labelled,
    };
    pick.hash = pickHash(pick);
    L.picks.push(Object.freeze(pick));
    taken.add(key); added.push(pick);
  }
  L.updatedAt = now.toISOString();
  if (added.length || Object.keys(skipped).length) L.log = (L.log || []).concat([{ at: L.updatedAt, op: 'lock', added: added.length, skipped }]).slice(-500);
  return { ledger: L, added, heldBack, skipped };
}

// ------------------------------------------------------------ closes (latest same-line price seen before tip)
export function recordCloses(ledger, offers, { now = new Date() } = {}) {
  now = new Date(now);
  let n = 0;
  const byKey = new Map();
  for (const of of offers || []) byKey.set(`${of.gameId}|${of.playerId}|${String(of.market).toLowerCase()}|${Number(of.line)}`, of);
  for (const p of ledger.picks) {
    if (!(now < new Date(p.startUtc))) continue; // frozen once the game tips
    const of = byKey.get(`${p.gameId}|${p.playerId}|${p.market}|${p.line}`);
    if (!of) continue;
    const mk = marketSides(of);
    if (!mk || !(mk[p.side].dec > 1)) continue;
    ledger.closes[p.id] = { decimalPrice: round(mk[p.side].dec), pMarket: round(mk[p.side].p), sidesLabelled: mk.labelled, at: now.toISOString(), book: of.book || null };
    n++;
  }
  return n;
}

// ------------------------------------------------------------ grading
// results: Map or object gameId -> { final: bool, players: { [playerId]: { played: bool, pts, reb, ast, fg3m } } }
export const statValue = (row, market) => (market === 'pra' ? (row.pts ?? NaN) + (row.reb ?? NaN) + (row.ast ?? NaN) : row[market]);
export function gradePicks(ledger, results, { now = new Date() } = {}) {
  now = new Date(now);
  const get = (id) => (results instanceof Map ? results.get(String(id)) : results?.[id]);
  const done = new Set(ledger.grades.map((g) => g.id));
  const added = [];
  for (const p of ledger.picks) {
    if (done.has(p.id)) continue;
    const r = get(p.gameId);
    if (!r || !r.final) continue;
    const row = r.players?.[p.playerId];
    let result, actual = null;
    if (!row || row.played === false) result = 'void';
    else {
      actual = statValue(row, p.market);
      if (!isNum(actual)) continue;
      result = actual === p.line ? 'push' : (actual > p.line) === (p.side === 'over') ? 'win' : 'loss';
    }
    const g = { id: p.id, result, actual, gradedUtc: now.toISOString() };
    ledger.grades.push(g); added.push(g);
  }
  if (added.length) ledger.log = (ledger.log || []).concat([{ at: now.toISOString(), op: 'grade', added: added.length }]).slice(-500);
  ledger.updatedAt = now.toISOString();
  return added;
}

// ------------------------------------------------------------ integrity
export function verifyLedger(ledger) {
  const problems = [];
  const keys = new Set(), ids = new Set();
  for (const p of ledger?.picks || []) {
    if (pickHash(p) !== p.hash) problems.push(`${p.id}: fields changed after locking`);
    if (!(new Date(p.confirmedUtc) < new Date(p.startUtc))) problems.push(`${p.id}: locked at or after tip-off`);
    const k = pickKey(p.gameId, p.playerId, p.market);
    if (keys.has(k)) problems.push(`${p.id}: second pick for ${k}`);
    if (ids.has(p.id)) problems.push(`${p.id}: duplicate id`);
    keys.add(k); ids.add(p.id);
  }
  const gid = new Set();
  for (const g of ledger?.grades || []) { if (!ids.has(g.id)) problems.push(`grade ${g.id}: no such pick`); if (gid.has(g.id)) problems.push(`grade ${g.id}: graded twice`); gid.add(g.id); }
  return { ok: problems.length === 0, problems };
}
// Merge a stored ledger with a new one without ever dropping or changing a stored pick or grade.
export function assertAppendOnly(before, after) {
  const a = new Map((after?.picks || []).map((p) => [p.id, p]));
  for (const p of before?.picks || []) { const q = a.get(p.id); if (!q || q.hash !== p.hash || pickHash(q) !== p.hash) throw new Error(`append-only violated: pick ${p.id} changed or removed`); }
  const ga = new Map((after?.grades || []).map((g) => [g.id, g]));
  for (const g of before?.grades || []) { const h = ga.get(g.id); if (!h || h.result !== g.result || h.actual !== g.actual) throw new Error(`append-only violated: grade ${g.id} changed or removed`); }
  return true;
}

// ------------------------------------------------------------ comparison with the market baseline
export function summarize(ledger, baseline = MARKET_BASELINE) {
  const grade = new Map(ledger.grades.map((g) => [g.id, g]));
  const rows = ledger.picks.map((p) => ({ p, g: grade.get(p.id), c: ledger.closes[p.id] }));
  const decided = rows.filter((r) => r.g && (r.g.result === 'win' || r.g.result === 'loss'));
  const n = decided.length;
  const y = decided.map((r) => (r.g.result === 'win' ? 1 : 0));
  const clamp = (q) => Math.min(1 - 1e-6, Math.max(1e-6, q));
  const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
  const ll = (ps) => mean(ps.map((q, i) => -(y[i] ? Math.log(clamp(q)) : Math.log(1 - clamp(q)))));
  const brier = (ps) => mean(ps.map((q, i) => (q - y[i]) ** 2));
  const pm = decided.map((r) => r.p.pModel), pk = decided.map((r) => r.p.pMarket);
  const withClose = rows.filter((r) => r.c && r.c.decimalPrice > 1);
  const clvPrice = mean(withClose.map((r) => r.p.decimalPrice / r.c.decimalPrice - 1)); // >0 = got a better price than the close
  const clvProb = mean(withClose.map((r) => r.c.pMarket - r.p.pMarket)); // >0 = market moved toward the pick
  const model = { logLoss: round(ll(pm), 5), brier: round(brier(pm), 5) };
  const market = { logLoss: round(ll(pk), 5), brier: round(brier(pk), 5) };
  const s = {
    locked: ledger.picks.length,
    graded: rows.filter((r) => r.g).length,
    decided: n,
    pushes: rows.filter((r) => r.g?.result === 'push').length,
    voids: rows.filter((r) => r.g?.result === 'void').length,
    bySide: Object.fromEntries(['over', 'under'].map((sd) => [sd, decided.filter((r) => r.p.side === sd).length])),
    // Picks priced from an unlabelled pair carry the dearer side's market chance, which flatters the market in the
    // log-loss comparison: the promotion test stays conservative while this count is above zero.
    unlabelledMarket: decided.filter((r) => r.p.sidesLabelled === false).length,
    hitRate: round(mean(y)),
    flatRoi: round(mean(decided.map((r) => (r.g.result === 'win' ? r.p.decimalPrice - 1 : -1)))),
    model, marketOnSamePicks: market,
    clv: { price: round(clvPrice), prob: round(clvProb), n: withClose.length },
    baseline,
  };
  const need = baseline.promotion.minGraded;
  s.promotion = {
    gradedNeeded: need, gradedSoFar: n, ready: n >= need,
    beatsMarketLogLoss: n ? model.logLoss < market.logLoss : null,
    beatsCloseOnClv: withClose.length ? clvPrice > 0 : null,
  };
  s.promotion.passes = s.promotion.ready && !!s.promotion.beatsMarketLogLoss && !!s.promotion.beatsCloseOnClv;
  s.promotion.status = !s.promotion.ready ? `collecting: ${n}/${need} graded` : s.promotion.passes ? 'beats the market on log loss and CLV' : 'does not beat the market yet';
  return s;
}

// ------------------------------------------------------------ Sheet export
export function toSheetRows(ledger) {
  const grade = new Map(ledger.grades.map((g) => [g.id, g]));
  return ledger.picks.map((p) => {
    const g = grade.get(p.id), c = ledger.closes[p.id];
    return [p.id, p.snapshotId, p.league, p.gameId, p.startUtc, p.playerId, p.player, p.market, p.side, p.line, p.decimalPrice, p.book ?? '', p.source ?? '', p.fetchedUtc ?? '', p.asOfUtc, p.confirmedUtc, p.modelVersion ?? '', p.pModel, p.pMarket, p.pActive ?? '', p.oppMean ?? '', '', '', '', p.edge, p.ev, g?.result ?? '', g?.actual ?? '', c?.decimalPrice ?? ''];
  });
}
export function toCsv(ledger) {
  const esc = (v) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return [SHEET_COLUMNS, ...toSheetRows(ledger)].map((r) => r.map(esc).join(',')).join('\n') + '\n';
}
