// market-v2 — no-vig math, cross-book consensus, implied team totals, spread<->ML consistency,
// line-movement classification and closing-line value. Pure ES module, zero deps, deterministic.
// Write-up, sources and integration note: docs/research/market-v2.md.
// The engine is UNBACKTESTED. Nothing here is an "edge"; every unsourced constant is labelled UNVERIFIED prior.

/* ------------------------------------------------------------------ constants */

/**
 * SD of NBA final margin around the closing spread, in points.
 * Source: RMSE of closing spread vs final margin = 11.851, NBA regular season 2012-13..2016-17
 * ("Predicting Score Differences in NBA Regular Season Basketball Games", ACM, doi 10.1145/3588155.3588169).
 * Consistent with the 7-7.5 pt band of the empirical table below (72.7% => sd ~12.0).
 */
export const NBA_MARGIN_SD = 11.85;

/**
 * Empirical favourite win rate by closing-spread band, NBA regular season 2018-19..2025-26, 9,455 games.
 * Source: https://predictionengine.app/learn/nba-spread-win-probability (secondary source, consensus closes).
 * [band midpoint in points, favourite win rate]. Band "1-1.5" means 1 to <2, so midpoint 1.5 is used conservatively
 * as the band centre of mass is unknown; we use (lo+hi)/2 with hi = next band start - 0.5.
 */
export const NBA_EMPIRICAL_SPREAD_TABLE = Object.freeze([
  [0, 0.5],
  [1.25, 0.513], [2.25, 0.550], [3.25, 0.595], [4.25, 0.612], [5.25, 0.648],
  [6.25, 0.701], [7.25, 0.727], [8.25, 0.764], [9.25, 0.773], [10.25, 0.782],
  [11.25, 0.820], [12.25, 0.833], [13.75, 0.881],
]);

/** UNVERIFIED prior: flag a book when its ML-implied spread differs from its posted spread by more than this (points).
 *  Settle with: distribution of |mlImpliedSpread - spread| over a season of closing lines; set at its 95th pct. */
export const SPREAD_ML_GAP_FLAG_PTS = 1.5;
/** UNVERIFIED prior: minimum open->current spread move (points) to call a move "material". */
export const MATERIAL_SPREAD_MOVE = 1.0;
/** UNVERIFIED prior: minimum open->current no-vig move (prob) to call an ML move "material". */
export const MATERIAL_PROB_MOVE = 0.02;
/** UNVERIFIED prior: minimum open->current total move (points) to call a total move "material". */
export const MATERIAL_TOTAL_MOVE = 1.5;
/** UNVERIFIED prior: a "jump" is >= this spread move (pts) between consecutive snapshots <= JUMP_WINDOW_MIN apart. */
export const JUMP_SPREAD_PTS = 1.0;
export const JUMP_PROB = 0.03;
export const JUMP_WINDOW_MIN = 30;

export const NOVIG_METHODS = Object.freeze(['multiplicative', 'additive', 'power', 'shin', 'oddsRatio']);
/** Default method for NBA retail moneylines. See docs: on 18.9k NBA retail closing MLs multiplicative beat power
 *  (vigged.com/learn/de-vig-methods); Shin == additive for two outcomes (Clarke, Kovalchik & Ingram 2017). */
export const DEFAULT_NOVIG_METHOD = 'multiplicative';

/* ------------------------------------------------------------------ helpers */

const isNum = x => typeof x === 'number' && Number.isFinite(x);
const toNum = x => { if (x == null || x === '') return null; const n = Number(String(x).replace('+', '')); return Number.isFinite(n) ? n : null; };
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const logit = p => { const q = clamp(p, 1e-9, 1 - 1e-9); return Math.log(q / (1 - q)); };
const expit = x => 1 / (1 + Math.exp(-x));
const median = a => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const r4 = x => (isNum(x) ? Math.round(x * 1e4) / 1e4 : null);
const r2 = x => (isNum(x) ? Math.round(x * 100) / 100 : null);

/** Standard normal CDF (Abramowitz-Stegun 7.1.26 via erf; |err| < 1.5e-7). */
export function normCdf(x) {
  const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(x * x) / 2);
  return x >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}
/** Inverse standard normal CDF by bisection on normCdf (deterministic, ~1e-10). */
export function normInv(p) {
  if (!isNum(p) || p <= 0 || p >= 1) return null;
  let lo = -10, hi = 10;
  for (let i = 0; i < 100; i++) { const m = (lo + hi) / 2; (normCdf(m) < p) ? (lo = m) : (hi = m); }
  return (lo + hi) / 2;
}
/** Bisection root finder for monotone f on [lo,hi]. */
function bisect(f, lo, hi, iters = 200) {
  let flo = f(lo);
  for (let i = 0; i < iters; i++) {
    const m = (lo + hi) / 2, fm = f(m);
    if ((fm > 0) === (flo > 0)) { lo = m; flo = fm; } else hi = m;
  }
  return (lo + hi) / 2;
}

/* ------------------------------------------------------------------ odds conversion */

/** American odds -> implied probability (with vig). Returns null for invalid input. */
export function americanToProb(a) {
  const n = toNum(a);
  if (n == null || n === 0 || Math.abs(n) < 100) return null;
  return n < 0 ? -n / (-n + 100) : 100 / (n + 100);
}
/** Probability -> fair American odds. */
export function probToAmerican(p) {
  if (!isNum(p) || p <= 0 || p >= 1) return null;
  return p >= 0.5 ? -Math.round(100 * p / (1 - p)) : Math.round(100 * (1 - p) / p);
}
/** American odds -> decimal odds. */
export function americanToDecimal(a) {
  const n = toNum(a);
  if (n == null || n === 0 || Math.abs(n) < 100) return null;
  return n > 0 ? 1 + n / 100 : 1 + 100 / -n;
}

/* ------------------------------------------------------------------ no-vig methods (two-way) */
// Inputs qH, qA are implied probabilities WITH vig (sum = 1 + hold). Outputs are fair P(home).

/** Multiplicative / basic normalisation: p = q / (qH + qA). */
export function noVigMultiplicative(qH, qA) { return isNum(qH) && isNum(qA) ? qH / (qH + qA) : null; }

/** Additive: subtract half the overround from each side. Can go < 0 for extreme longshots (clamped, flagged by caller). */
export function noVigAdditive(qH, qA) { return isNum(qH) && isNum(qA) ? qH - (qH + qA - 1) / 2 : null; }

/** Power: p_i = q_i^k with k solved so sum = 1 (Clarke, Kovalchik & Ingram 2017). */
export function noVigPower(qH, qA) {
  if (!isNum(qH) || !isNum(qA)) return null;
  const k = bisect(k => Math.pow(qH, k) + Math.pow(qA, k) - 1, 0.2, 5);
  return Math.pow(qH, k);
}

/** Shin (1993) via Jullien & Salanie form: p_i = (sqrt(z^2 + 4(1-z) q_i^2 / B) - z) / (2(1-z)), z solved so sum = 1.
 *  For two outcomes this equals the additive method exactly (Clarke et al. 2017, appendix). */
export function noVigShin(qH, qA) {
  if (!isNum(qH) || !isNum(qA)) return null;
  const B = qH + qA;
  if (B <= 1) return qH / B; // no overround: nothing to remove
  const sp = (q, z) => (Math.sqrt(z * z + 4 * (1 - z) * q * q / B) - z) / (2 * (1 - z));
  const z = bisect(z => sp(qH, z) + sp(qA, z) - 1, 0, 0.99);
  return sp(qH, z);
}

/** Odds-ratio (Cheung 2015; R package `implied`): p_i = q_i / (OR + q_i - OR q_i), OR solved so sum = 1. */
export function noVigOddsRatio(qH, qA) {
  if (!isNum(qH) || !isNum(qA)) return null;
  const f = (q, o) => q / (o + q - o * q);
  const o = bisect(o => f(qH, o) + f(qA, o) - 1, 0.5, 50);
  return f(qH, o);
}

/** Worst case for a bettor: the whole margin charged to the side being evaluated.
 *  p_fair(home) >= 1 - qA is the hard lower bound; also returns the minimum across the five methods
 *  (the "worst case devig" used by e.g. Outlier: help.outlier.bet). Home and away bounds do NOT sum to 1 by design. */
export function noVigWorstCase(qH, qA) {
  if (!isNum(qH) || !isNum(qA)) return null;
  const all = [noVigMultiplicative, noVigAdditive, noVigPower, noVigShin, noVigOddsRatio].map(fn => fn(qH, qA));
  return {
    homeBound: clamp(1 - qA, 0, 1),
    awayBound: clamp(1 - qH, 0, 1),
    homeMinMethod: Math.min(...all),
    awayMinMethod: Math.min(...all.map(p => 1 - p)),
  };
}

const METHOD_FN = { multiplicative: noVigMultiplicative, additive: noVigAdditive, power: noVigPower, shin: noVigShin, oddsRatio: noVigOddsRatio };

/**
 * De-vig one two-way moneyline with every method.
 * @param {number|string} mlHome American odds, home
 * @param {number|string} mlAway American odds, away
 * @param {{method?: string}} [opts]
 * @returns {{pHome:number|null, method:string, hold:number|null, methods:Object<string,number>, spread:number|null,
 *            worstCase:Object|null, reason?:string}}
 */
export function devig(mlHome, mlAway, opts = {}) {
  const method = METHOD_FN[opts.method] ? opts.method : DEFAULT_NOVIG_METHOD;
  const qH = americanToProb(mlHome), qA = americanToProb(mlAway);
  if (qH == null || qA == null) return { pHome: null, method, hold: null, methods: {}, spread: null, worstCase: null, reason: 'missing or invalid moneyline' };
  const hold = qH + qA - 1;
  const methods = {};
  for (const m of NOVIG_METHODS) methods[m] = r4(clamp(METHOD_FN[m](qH, qA), 0, 1));
  const vals = Object.values(methods);
  const out = { pHome: methods[method], method, hold: r4(hold), methods, spread: r4(Math.max(...vals) - Math.min(...vals)), worstCase: null };
  const wc = noVigWorstCase(qH, qA); out.worstCase = Object.fromEntries(Object.entries(wc).map(([k, v]) => [k, r4(v)]));
  if (hold < 0) out.reason = 'negative hold (arbitrage or stale/mixed quote)';
  return out;
}

/* ------------------------------------------------------------------ spread <-> win probability */

/** Spread (home perspective, negative = home favoured) -> P(home wins) under N(-spreadHome, sd) (Stern 1991). */
export function spreadToWinProb(spreadHome, sd = NBA_MARGIN_SD) {
  const s = toNum(spreadHome);
  if (s == null || !isNum(sd) || sd <= 0) return null;
  return normCdf(-s / sd);
}
/** P(home wins) -> fair home spread under the same normal model. */
export function winProbToSpread(pHome, sd = NBA_MARGIN_SD) {
  const z = normInv(pHome);
  return z == null ? null : -sd * z;
}
/** Spread -> P(home wins) by linear interpolation in the empirical NBA table; beyond the table, falls back to normal. */
export function spreadToWinProbEmpirical(spreadHome, table = NBA_EMPIRICAL_SPREAD_TABLE) {
  const s = toNum(spreadHome);
  if (s == null) return null;
  const a = Math.abs(s);
  const last = table[table.length - 1];
  let pFav;
  if (a >= last[0]) pFav = Math.max(last[1], spreadToWinProb(-a));
  else {
    let i = 0; while (i < table.length - 1 && table[i + 1][0] <= a) i++;
    const [x0, y0] = table[i], [x1, y1] = table[i + 1];
    pFav = y0 + (y1 - y0) * (a - x0) / (x1 - x0);
  }
  return s <= 0 ? pFav : 1 - pFav;
}

/* ------------------------------------------------------------------ implied team totals */

/**
 * Implied team totals from a game total and home spread: home = (T - s)/2, away = (T + s)/2.
 * @returns {{home:number, away:number, margin:number}|null}
 */
export function impliedTeamTotals(total, spreadHome) {
  const T = toNum(total), s = toNum(spreadHome);
  if (T == null || s == null || T <= 0) return null;
  return { home: (T - s) / 2, away: (T + s) / 2, margin: -s };
}

/* ------------------------------------------------------------------ per-book consistency */

/**
 * Compare a book's moneyline with its spread. Flags books whose ML-implied spread is far from the posted spread.
 * @param {{name?:string, mlHome?:number, mlAway?:number, spreadHome?:number}} book
 * @param {{sd?:number, method?:string, gapFlagPts?:number}} [opts]
 */
export function spreadMlConsistency(book, opts = {}) {
  const sd = opts.sd ?? NBA_MARGIN_SD, gapFlag = opts.gapFlagPts ?? SPREAD_ML_GAP_FLAG_PTS;
  const name = book?.name ?? null;
  const dv = devig(book?.mlHome, book?.mlAway, opts);
  const s = toNum(book?.spreadHome);
  if (dv.pHome == null || s == null) return { name, flagged: null, reason: dv.pHome == null ? dv.reason : 'missing spread' };
  const pSpreadNormal = spreadToWinProb(s, sd), pSpreadEmp = spreadToWinProbEmpirical(s);
  const mlImpliedSpread = winProbToSpread(dv.pHome, sd);
  const gapPts = mlImpliedSpread - s; // >0: ML rates home weaker than the spread does
  return {
    name, spreadHome: s, pMl: dv.pHome, hold: dv.hold, pSpreadNormal: r4(pSpreadNormal), pSpreadEmpirical: r4(pSpreadEmp),
    mlImpliedSpread: r2(mlImpliedSpread), gapPts: r2(gapPts), gapProb: r4(dv.pHome - pSpreadNormal),
    flagged: Math.abs(gapPts) > gapFlag,
    leans: Math.abs(gapPts) <= 0.25 ? 'agree' : gapPts > 0 ? 'ml_cheaper_on_home_than_spread' : 'ml_richer_on_home_than_spread',
  };
}

/* ------------------------------------------------------------------ consensus */

/**
 * Consensus across books. Median of per-book no-vig P(home) (robust default) and a hold-weighted logit mean
 * (weights 1/hold: UNVERIFIED prior, carried from v1 market.js). Spread and total are book medians.
 * @param {Array<{name:string, mlHome?:number, mlAway?:number, spreadHome?:number, total?:number}>} books
 */
export function consensus(books, opts = {}) {
  const rows = (Array.isArray(books) ? books : []).map(b => ({ b, dv: devig(b?.mlHome, b?.mlAway, opts) }));
  const ok = rows.filter(r => r.dv.pHome != null);
  const spreads = rows.map(r => toNum(r.b?.spreadHome)).filter(isNum);
  const totals = rows.map(r => toNum(r.b?.total)).filter(isNum);
  if (!ok.length && !spreads.length) return { pHome: null, reason: 'no usable book quotes', nBooks: 0 };
  let num = 0, den = 0;
  for (const r of ok) { const w = 1 / Math.max(0.005, r.dv.hold); num += w * logit(r.dv.pHome); den += w; }
  const pMed = median(ok.map(r => r.dv.pHome));
  const pList = ok.map(r => r.dv.pHome);
  const spreadMed = median(spreads), totalMed = median(totals);
  return {
    pHome: r4(pMed),
    pHomeHoldWeighted: ok.length ? r4(expit(num / den)) : null,
    pHomeFromSpread: spreadMed == null ? null : r4(spreadToWinProb(spreadMed, opts.sd ?? NBA_MARGIN_SD)),
    spreadHome: spreadMed, total: totalMed,
    teamTotals: impliedTeamTotals(totalMed, spreadMed),
    bookDispersion: pList.length > 1 ? r4(Math.max(...pList) - Math.min(...pList)) : 0,
    nBooks: rows.length, nMlBooks: ok.length,
    method: ok[0]?.dv.method ?? (METHOD_FN[opts.method] ? opts.method : DEFAULT_NOVIG_METHOD),
    books: rows.map(r => ({ name: r.b?.name ?? null, pHome: r.dv.pHome, hold: r.dv.hold, methods: r.dv.methods })),
  };
}

/* ------------------------------------------------------------------ movement */

const dir = (d, eps) => (!isNum(d) || Math.abs(d) < eps ? 'none' : d > 0 ? 'toward_home' : 'toward_away');

/**
 * Classify open -> current movement from a snapshot `odds` object
 * ({spreadHome,total,mlHome,mlAway,noVigHome, open:{...}, history:[{at,spreadHome,total,noVigHome}], books:[...]}).
 * Spread direction: a more negative home spread = toward home. Probability direction: higher P(home) = toward home.
 * Reverse line movement needs public bet/handle splits, which the snapshot does not carry: always null + reason.
 * Steam needs simultaneous moves at >= 2 books: with one book we report single-book "jumps" only.
 */
export function classifyMovement(odds, opts = {}) {
  if (!odds || typeof odds !== 'object') return { available: false, reason: 'no odds object' };
  const open = odds.open || null;
  if (!open) return { available: false, reason: 'no open line in snapshot' };
  const cur = { spreadHome: toNum(odds.spreadHome), total: toNum(odds.total) };
  const op = { spreadHome: toNum(open.spreadHome), total: toNum(open.total) };
  const pCur = devig(odds.mlHome, odds.mlAway, opts).pHome ?? (isNum(odds.noVigHome) ? odds.noVigHome : null);
  const pOpen = devig(open.mlHome, open.mlAway, opts).pHome ?? (isNum(open.noVigHome) ? open.noVigHome : null);

  const dSpread = isNum(cur.spreadHome) && isNum(op.spreadHome) ? cur.spreadHome - op.spreadHome : null;
  const dTotal = isNum(cur.total) && isNum(op.total) ? cur.total - op.total : null;
  const dProb = isNum(pCur) && isNum(pOpen) ? pCur - pOpen : null;
  const spreadDir = dir(dSpread == null ? null : -dSpread, 0.25);
  const probDir = dir(dProb, 0.005);

  const material = {
    spread: dSpread != null && Math.abs(dSpread) >= MATERIAL_SPREAD_MOVE,
    ml: dProb != null && Math.abs(dProb) >= MATERIAL_PROB_MOVE,
    total: dTotal != null && Math.abs(dTotal) >= MATERIAL_TOTAL_MOVE,
  };
  let agreement = null;
  if (spreadDir !== 'none' && probDir !== 'none') agreement = spreadDir === probDir ? 'aligned' : 'divergent';
  else if (spreadDir !== 'none' || probDir !== 'none') agreement = 'one_market_only';

  // Path analysis on history (single book).
  const hist = (Array.isArray(odds.history) ? odds.history : [])
    .map(h => ({ t: Date.parse(h?.at), s: toNum(h?.spreadHome), tot: toNum(h?.total), p: isNum(h?.noVigHome) ? h.noVigHome : null }))
    .filter(h => isNum(h.t)).sort((a, b) => a.t - b.t);
  const jumps = []; let reversals = 0, lastSign = 0, steps = 0;
  for (let i = 1; i < hist.length; i++) {
    const a = hist[i - 1], b = hist[i], mins = (b.t - a.t) / 60000;
    const ds = isNum(a.s) && isNum(b.s) ? b.s - a.s : null, dp = isNum(a.p) && isNum(b.p) ? b.p - a.p : null;
    if (mins <= JUMP_WINDOW_MIN && ((ds != null && Math.abs(ds) >= JUMP_SPREAD_PTS) || (dp != null && Math.abs(dp) >= JUMP_PROB)))
      jumps.push({ at: new Date(b.t).toISOString(), minutes: r2(mins), dSpread: ds, dProb: r4(dp), direction: dir(dp ?? (ds == null ? null : -ds), 1e-9) });
    const sign = dp != null && Math.abs(dp) >= 0.005 ? Math.sign(dp) : 0;
    if (sign) { if (lastSign && sign !== lastSign) reversals++; lastSign = sign; steps++; }
  }
  const nBooks = Array.isArray(odds.books) ? odds.books.length : 0;

  let label = 'stable';
  if (material.spread || material.ml) label = agreement === 'divergent' ? 'divergent' : `moved_${spreadDir !== 'none' ? spreadDir : probDir}`;
  else if (spreadDir !== 'none' || probDir !== 'none') label = 'drift';

  return {
    available: true, label,
    open: { spreadHome: op.spreadHome, total: op.total, pHome: r4(pOpen) },
    current: { spreadHome: cur.spreadHome, total: cur.total, pHome: r4(pCur) },
    delta: { spread: dSpread, total: dTotal, prob: r4(dProb), probAsPoints: isNum(pCur) && isNum(pOpen) ? r2(winProbToSpread(pCur) - winProbToSpread(pOpen)) : null },
    direction: { spread: spreadDir, ml: probDir, total: dTotal == null || Math.abs(dTotal) < 0.25 ? 'none' : dTotal > 0 ? 'up' : 'down' },
    agreement, material,
    path: { snapshots: hist.length, jumps, reversals, directionalSteps: steps },
    steam: nBooks >= 2 ? { candidate: null, reason: 'multi-book timestamps not in snapshot history' } : { candidate: null, reason: 'needs >= 2 books moving together; snapshot has ' + nBooks },
    reverseLineMovement: { value: null, reason: 'requires public ticket/handle split, not in snapshot' },
    caveat: 'Unbacktested descriptive labels. Evidence on predictiveness is mixed; see docs/research/market-v2.md.',
  };
}

/* ------------------------------------------------------------------ CLV */

/**
 * Closing-line value of a moneyline bet: expected ROI if the de-vigged close is the true probability,
 * EV = decimal(bet) * pCloseFair(side) - 1 (Buchdahl/Pinnacle; tested slope ~1 on football, see docs).
 * @param {{betAmerican:number, side:'home'|'away', closeMlHome:number, closeMlAway:number, method?:string}} a
 */
export function closingLineValue(a = {}) {
  const dec = americanToDecimal(a.betAmerican);
  const dv = devig(a.closeMlHome, a.closeMlAway, a);
  if (dec == null || dv.pHome == null || (a.side !== 'home' && a.side !== 'away')) return { clv: null, reason: dec == null ? 'invalid bet price' : dv.pHome == null ? dv.reason : 'side must be home|away' };
  const pFair = a.side === 'home' ? dv.pHome : 1 - dv.pHome;
  return { clv: r4(dec * pFair - 1), pCloseFair: r4(pFair), pBetImplied: r4(1 / dec), logClv: r4(Math.log(dec * pFair)), method: dv.method };
}

/** Spread CLV in points for the side bet: positive = you got a better number than the close. */
export function spreadClvPoints(betSpreadHome, closeSpreadHome, side) {
  const b = toNum(betSpreadHome), c = toNum(closeSpreadHome);
  if (b == null || c == null || (side !== 'home' && side !== 'away')) return null;
  return side === 'home' ? b - c : c - b;
}

/* ------------------------------------------------------------------ top level */

/**
 * Full market-v2 analysis for one snapshot game's `odds` object. Never throws.
 * @param {object} odds snapshot odds (see classifyMovement)
 * @param {{method?:string, sd?:number}} [opts]
 * @returns {object} see docs/research/market-v2.md "Proposed output fields"
 */
export function analyzeMarket(odds, opts = {}) {
  try {
    if (!odds || typeof odds !== 'object') return { available: false, reason: 'no odds object' };
    const books = Array.isArray(odds.books) && odds.books.length ? odds.books
      : [{ name: odds.provider ?? 'primary', mlHome: odds.mlHome, mlAway: odds.mlAway, spreadHome: odds.spreadHome, total: odds.total }];
    const primary = devig(odds.mlHome, odds.mlAway, opts);
    const cons = consensus(books, opts);
    const consistency = books.map(b => spreadMlConsistency(b, opts));
    const flags = consistency.filter(c => c.flagged).map(c => c.name);
    const warnings = [];
    // Cross-check the provider's display string against the numeric spread (seen in the 2026-12-07 fixture).
    const m = typeof odds.details === 'string' ? odds.details.match(/(-?\d+(?:\.\d+)?)\s*$/) : null;
    if (m && isNum(toNum(odds.spreadHome)) && Math.abs(Math.abs(Number(m[1])) - Math.abs(toNum(odds.spreadHome))) > 0.01)
      warnings.push(`details "${odds.details}" disagrees with spreadHome ${odds.spreadHome}`);
    if (isNum(odds.noVigHome) && primary.pHome != null && primary.method === 'multiplicative' && Math.abs(odds.noVigHome - primary.pHome) > 1e-3)
      warnings.push('snapshot noVigHome differs from recomputed multiplicative value');
    const openClv = odds.open && isNum(toNum(odds.open.mlHome)) ? {
      home: closingLineValue({ betAmerican: odds.open.mlHome, side: 'home', closeMlHome: odds.mlHome, closeMlAway: odds.mlAway, method: opts.method }).clv,
      away: closingLineValue({ betAmerican: odds.open.mlAway, side: 'away', closeMlHome: odds.mlHome, closeMlAway: odds.mlAway, method: opts.method }).clv,
      note: 'value of the opening price measured against the CURRENT (not closing) line',
    } : null;
    return {
      available: primary.pHome != null || cons.pHome != null,
      devig: primary,
      consensus: cons,
      teamTotals: impliedTeamTotals(odds.total, odds.spreadHome),
      spreadWinProb: { normal: r4(spreadToWinProb(odds.spreadHome, opts.sd ?? NBA_MARGIN_SD)), empirical: r4(spreadToWinProbEmpirical(odds.spreadHome)), sd: opts.sd ?? NBA_MARGIN_SD },
      consistency, flaggedBooks: flags,
      movement: classifyMovement(odds, opts),
      openClv,
      warnings,
      label: 'unbacktested',
    };
  } catch (e) {
    return { available: false, reason: 'market-v2 internal error: ' + (e && e.message) };
  }
}
