// v2 blowout module: blowout probabilities from the spread, and garbage-time minute curves
// fitted on this season's game logs (player minutes vs own leave-one-out average, against the
// team's final margin teamPts − oppPts). Pure ES module, zero dependencies, deterministic.
// Research write-up and citations: docs/research/blowout.md. UNBACKTESTED.
import { normCdf } from '../math.js';

/** Margin SD around the spread. 12.5 is the engine's existing prior (market.js MARGIN_SD_PRIOR);
 *  Winston (2018, waynewinston.com/wordpress/p_2333) puts NBA margin-vs-spread SD "near 12";
 *  Stern (1994, JASA 89:1128) measured 13.18 for raw home margin in 1991-92. */
export const DEFAULT_MARGIN_SD = 12.5;
/** Blowout thresholds reported (points, absolute final margin). */
export const THRESHOLDS = [15, 20, 25];
/** Role cut-offs in minutes per game played (design choices, see docs/research/blowout.md §4). */
export const ROLE_CUTS = { closerMpg: 30, deepBenchMpg: 12 };
/** Knot grid (points of |margin|) searched when fitting the hinge. */
export const KNOT_GRID = [6, 8, 10, 12, 14, 16, 18, 20];
/** Minimum rows per role to report a fit. */
export const MIN_ROWS = 40;

/** UNVERIFIED prior used only when no fit is available. Mirrors engine v1 minutes.js
 *  (start 13, 0.9 min/pt for starters; bench gains 0.4× of that). Settle by fitFromDaily() on a full season. */
export const PRIOR_CURVES = Object.freeze({
  source: 'UNVERIFIED prior (engine v1 minutes.js BLOWOUT_START=13, BLOWOUT_SLOPE=0.9)',
  knot: 13,
  roles: {
    closer: { a: 0, bWin: -0.9, bLoss: -0.9, cov: null },
    starter: { a: 0, bWin: -0.9, bLoss: -0.9, cov: null },
    bench: { a: 0, bWin: 0.36, bLoss: 0.36, cov: null },
    deepBench: { a: 0, bWin: 0.36, bLoss: 0.36, cov: null },
  },
});

const phi = z => 0.3989422804014327 * Math.exp(-z * z / 2);
const r = (x, d = 3) => (x == null || !isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d);

/**
 * P(|final margin| ≥ k) for k in THRESHOLDS, with home/away split, under M ~ N(mu, sd²).
 * Integer margins: continuity correction, P(M ≥ k) = 1 − Φ((k − 0.5 − mu)/sd).
 * @param {{spreadHome?: number|null, marginMean?: number|null, sd?: number|null, thresholds?: number[]}} o
 *   marginMean is home minus away; if absent, −spreadHome is used.
 * @returns {{ok: true, mu: number, sd: number, pAbs: Object, home: Object, away: Object, method: string}|{ok: false, reason: string}}
 */
export function blowoutProbabilities({ spreadHome = null, marginMean = null, sd = null, thresholds = THRESHOLDS } = {}) {
  const mu = marginMean != null && isFinite(marginMean) ? marginMean : spreadHome != null && isFinite(spreadHome) ? -spreadHome : null;
  if (mu == null) return { ok: false, reason: 'no spread or margin mean' };
  const s = sd != null && isFinite(sd) && sd > 0 ? sd : DEFAULT_MARGIN_SD;
  const pAbs = {}, home = {}, away = {};
  for (const k of thresholds) {
    const pH = 1 - normCdf((k - 0.5 - mu) / s), pA = normCdf((-k + 0.5 - mu) / s);
    home['win' + k] = r(pH, 4); away['win' + k] = r(pA, 4); pAbs[k] = r(pH + pA, 4);
  }
  return { ok: true, mu: r(mu, 2), sd: r(s, 2), pAbs, home, away, method: 'normal margin around spread, continuity-corrected' };
}

/**
 * Role of a player from season minutes per game played and the starter flag.
 * closer: ≥30 mpg (closing-lineup proxy); starter: starter flag, <30 mpg; bench: reserve 12–30 mpg; deepBench: reserve <12 mpg.
 * @param {{starter?: boolean}} p @param {number} mpg @param {typeof ROLE_CUTS} [cuts]
 * @returns {'closer'|'starter'|'bench'|'deepBench'|null}
 */
export function classifyRole(p, mpg, cuts = ROLE_CUTS) {
  if (mpg == null || !isFinite(mpg)) return null;
  if (mpg >= cuts.closerMpg) return 'closer';
  if (p && p.starter) return 'starter';
  return mpg >= cuts.deepBenchMpg ? 'bench' : 'deepBench';
}

/**
 * Join every player-game in daily.json with the team's final margin and the player's leave-one-out average.
 * Rows: {role, team, date, margin, dMin, min, looAvg}. Games with min 0 (DNP rows) are skipped;
 * players with < minGames played games are skipped.
 * @param {{teams?: Object}} daily @param {{minGames?: number, cuts?: typeof ROLE_CUTS}} [o]
 * @returns {{rows: Array, skipped: number}}
 */
export function buildRows(daily, { minGames = 5, cuts = ROLE_CUTS } = {}) {
  const rows = []; let skipped = 0;
  const teams = daily && daily.teams ? daily.teams : {};
  for (const [abbr, t] of Object.entries(teams)) {
    for (const p of t.players || []) {
      const g = (p.log || []).filter(x => x && x.min > 0 && isFinite(x.teamPts) && isFinite(x.oppPts));
      if (g.length < minGames) { skipped++; continue; }
      const tot = g.reduce((s, x) => s + x.min, 0), mpg = tot / g.length;
      const role = classifyRole(p, mpg, cuts);
      for (const x of g) {
        const loo = (tot - x.min) / (g.length - 1);
        rows.push({ role, team: x.team || abbr, date: x.date, margin: x.teamPts - x.oppPts, dMin: x.min - loo, min: x.min, looAvg: loo });
      }
    }
  }
  return { rows, skipped };
}

// --- small linear algebra (3×3 at most) ---
function solve(A, b) {
  const n = b.length, M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c; for (let i = c + 1; i < n; i++) if (Math.abs(M[i][c]) > Math.abs(M[piv][c])) piv = i;
    if (Math.abs(M[piv][c]) < 1e-12) return null;
    [M[c], M[piv]] = [M[piv], M[c]];
    for (let i = 0; i < n; i++) if (i !== c) { const f = M[i][c] / M[c][c]; for (let j = c; j <= n; j++) M[i][j] -= f * M[c][j]; }
  }
  return M.map((row, i) => row[n] / row[i]);
}
function inverse(A) {
  const n = A.length, cols = [];
  for (let j = 0; j < n; j++) { const e = Array(n).fill(0); e[j] = 1; const c = solve(A, e); if (!c) return null; cols.push(c); }
  return A.map((_, i) => cols.map(c => c[i]));
}
const hinge = (x, k) => (x > k ? x - k : 0);
const design = (m, k) => [1, hinge(m, k), hinge(-m, k)];

/**
 * OLS of dMin on [1, (m−k)+, (−m−k)+] with game-clustered (team+date) sandwich covariance (CR1).
 * @param {Array<{margin:number,dMin:number,team:string,date:string}>} rows @param {number} k
 * @returns {{a:number,bWin:number,bLoss:number,se:{a:number,bWin:number,bLoss:number},cov:number[][],n:number,clusters:number,sse:number}|null}
 */
export function fitHinge(rows, k) {
  const n = rows.length; if (n < 10) return null;
  const XtX = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], Xty = [0, 0, 0];
  for (const w of rows) { const x = design(w.margin, k); for (let i = 0; i < 3; i++) { Xty[i] += x[i] * w.dMin; for (let j = 0; j < 3; j++) XtX[i][j] += x[i] * x[j]; } }
  // Drop an unidentified side (no rows beyond the knot) by ridge-free fallback: tiny jitter would hide it, so report null slope.
  const idW = XtX[1][1] > 0, idL = XtX[2][2] > 0;
  const keep = [0, ...(idW ? [1] : []), ...(idL ? [2] : [])];
  const A = keep.map(i => keep.map(j => XtX[i][j])), bb = keep.map(i => Xty[i]);
  const Ainv = inverse(A); if (!Ainv) return null;
  const betaK = Ainv.map(row => row.reduce((s, v, j) => s + v * bb[j], 0));
  const beta = [0, 0, 0]; keep.forEach((i, ii) => { beta[i] = betaK[ii]; });
  const clusters = new Map(); let sse = 0;
  for (const w of rows) {
    const x = design(w.margin, k), e = w.dMin - (beta[0] + beta[1] * x[1] + beta[2] * x[2]); sse += e * e;
    const key = w.team + '|' + w.date, s = clusters.get(key) || [0, 0, 0];
    keep.forEach((i, ii) => { s[ii] += x[i] * e; }); clusters.set(key, s);
  }
  const p = keep.length, G = clusters.size;
  const meat = keep.map(() => keep.map(() => 0));
  for (const s of clusters.values()) for (let i = 0; i < p; i++) for (let j = 0; j < p; j++) meat[i][j] += s[i] * s[j];
  const adj = G > 1 ? (G / (G - 1)) * ((n - 1) / (n - p)) : 1;
  const Vk = Ainv.map((row, i) => Ainv.map((_, j) => adj * row.reduce((s, v, a) => s + v * meat[a].reduce((t, m, b) => t + m * Ainv[b][j], 0), 0)));
  const cov = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]; keep.forEach((i, ii) => keep.forEach((j, jj) => { cov[i][j] = Vk[ii][jj]; }));
  const se = i => (keep.includes(i) ? Math.sqrt(Math.max(0, cov[i][i])) : null);
  return { a: beta[0], bWin: idW ? beta[1] : null, bLoss: idL ? beta[2] : null, se: { a: se(0), bWin: se(1), bLoss: se(2) }, cov, n, clusters: G, sse };
}

/**
 * Binned mean minute deviation by signed team margin, with game-clustered SE of the mean.
 * @param {Array} rows @param {number[]} [edges] signed margin bin edges
 * @returns {Array<{bin:string,n:number,mean:number|null,se:number|null}>}
 */
export function binnedCurve(rows, edges = [-Infinity, -25, -20, -15, -10, -5, 5, 10, 15, 20, 25, Infinity]) {
  const out = [];
  for (let i = 0; i < edges.length - 1; i++) {
    const lo = edges[i], hi = edges[i + 1];
    const sel = rows.filter(w => w.margin > lo && w.margin <= hi && !(lo === -5 && w.margin === -5));
    const label = lo === -Infinity ? `≤${hi}` : hi === Infinity ? `>${lo}` : `(${lo},${hi}]`;
    if (!sel.length) { out.push({ bin: label, n: 0, mean: null, se: null }); continue; }
    const m = sel.reduce((s, w) => s + w.dMin, 0) / sel.length;
    const cl = new Map(); for (const w of sel) { const k = w.team + '|' + w.date; cl.set(k, (cl.get(k) || 0) + (w.dMin - m)); }
    const G = cl.size; let ss = 0; for (const v of cl.values()) ss += v * v;
    const se = G > 1 ? Math.sqrt((G / (G - 1)) * ss) / sel.length : null;
    out.push({ bin: label, n: sel.length, mean: r(m, 2), se: r(se, 2) });
  }
  return out;
}

/**
 * Fit the blowout minute curves on a daily.json (this season's logs).
 * One knot k is chosen from KNOT_GRID by pooled SSE (each role has its own a, bWin, bLoss).
 * @param {{teams?: Object}} daily @param {{minGames?: number, cuts?: typeof ROLE_CUTS, knotGrid?: number[], minRows?: number}} [o]
 * @returns {{ok: true, knot: number, roles: Object, bins: Object, n: number, games: number, source: string, empirical: Object}|{ok: false, reason: string}}
 */
export function fitFromDaily(daily, { minGames = 5, cuts = ROLE_CUTS, knotGrid = KNOT_GRID, minRows = MIN_ROWS } = {}) {
  if (!daily || !daily.teams) return { ok: false, reason: 'daily.teams missing' };
  const { rows } = buildRows(daily, { minGames, cuts });
  if (rows.length < minRows) return { ok: false, reason: `only ${rows.length} player-games` };
  const byRole = { closer: [], starter: [], bench: [], deepBench: [] };
  for (const w of rows) if (byRole[w.role]) byRole[w.role].push(w);
  let best = null;
  for (const k of knotGrid) {
    let sse = 0, ok = true;
    for (const rs of Object.values(byRole)) { if (rs.length < minRows) continue; const f = fitHinge(rs, k); if (!f) { ok = false; break; } sse += f.sse; }
    if (ok && (!best || sse < best.sse)) best = { k, sse };
  }
  if (!best) return { ok: false, reason: 'no knot fit' };
  const roles = {}, bins = {};
  for (const [role, rs] of Object.entries(byRole)) {
    bins[role] = binnedCurve(rs);
    if (rs.length < minRows) { roles[role] = { ok: false, reason: `only ${rs.length} rows`, n: rs.length }; continue; }
    const f = fitHinge(rs, best.k);
    roles[role] = f ? { ok: true, a: r(f.a), bWin: r(f.bWin), bLoss: r(f.bLoss), se: { a: r(f.se.a), bWin: r(f.se.bWin), bLoss: r(f.se.bLoss) }, cov: f.cov.map(row => row.map(v => r(v, 6))), n: f.n, clusters: f.clusters, players: new Set(rs.map(w => w.team + w.looAvg.toFixed(0))).size && undefined }
      : { ok: false, reason: 'singular fit', n: rs.length };
    if (roles[role].players === undefined) delete roles[role].players;
  }
  // Empirical share of team-games by |margin| (deduplicated by team+date).
  const tg = new Map(); for (const w of rows) tg.set(w.team + '|' + w.date, w.margin);
  const ms = [...tg.values()], empirical = { teamGames: ms.length };
  for (const k of THRESHOLDS) empirical['abs' + k] = r(ms.filter(m => Math.abs(m) >= k).length / Math.max(1, ms.length), 4);
  empirical.sdMargin = r(Math.sqrt(ms.reduce((s, m) => s + m * m, 0) / Math.max(1, ms.length)), 2);
  return { ok: true, knot: best.k, roles, bins, n: rows.length, games: ms.length, source: `fitted on daily.json logs (${daily.season ?? 'season'}, through ${daily.date ?? '?'})`, empirical };
}

/** E[(X − k)+] for X ~ N(mu, s²). */
export function expectedHinge(mu, s, k) { const z = (mu - k) / s; return (mu - k) * normCdf(z) + s * phi(z); }

/**
 * Expected minute change vs the player's own season average, given the team-perspective margin distribution.
 * shift = a + bWin·E[(M−k)+] + bLoss·E[(−M−k)+]; SE from the clustered covariance (delta method, knot fixed).
 * @param {{role: string|null, teamMarginMean: number|null, sd?: number|null, curves?: Object}} o
 *   curves is fitFromDaily() output or PRIOR_CURVES; teamMarginMean is this team's points minus opponent's.
 * @returns {{ok: true, role: string, shift: number, se: number|null, eWinTail: number, eLossTail: number, source: string}|{ok: false, reason: string}}
 */
export function expectedMinuteShift({ role, teamMarginMean, sd = null, curves = PRIOR_CURVES } = {}) {
  if (!role) return { ok: false, reason: 'no role (too few games)' };
  if (teamMarginMean == null || !isFinite(teamMarginMean)) return { ok: false, reason: 'no margin mean' };
  const c = curves && curves.roles && curves.roles[role];
  const useFit = c && c.ok !== false && c.a != null;
  const cc = useFit ? c : PRIOR_CURVES.roles[role];
  if (!cc) return { ok: false, reason: `unknown role ${role}` };
  const k = useFit ? curves.knot : PRIOR_CURVES.knot, s = sd != null && sd > 0 ? sd : DEFAULT_MARGIN_SD;
  const eW = expectedHinge(teamMarginMean, s, k), eL = expectedHinge(-teamMarginMean, s, k);
  const bW = cc.bWin ?? 0, bL = cc.bLoss ?? 0;
  // A prior curve has no intercept centring; express it relative to an average game (mu=0) so it is a deviation from own average.
  const base = useFit ? cc.a : -(bW + bL) * expectedHinge(0, s, k);
  const shift = base + bW * eW + bL * eL;
  let se = null;
  if (useFit && cc.cov) { const g = [1, eW, eL]; let v = 0; for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) v += g[i] * g[j] * (cc.cov[i][j] || 0); se = Math.sqrt(Math.max(0, v)); }
  return { ok: true, role, shift: r(shift, 2), se: r(se, 2), eWinTail: r(eW, 3), eLossTail: r(eL, 3), source: useFit ? (curves.source || 'fit') : PRIOR_CURVES.source };
}

/**
 * Convenience for one game: blowout probabilities plus per-player expected minute shifts.
 * @param {{spreadHome?: number|null, marginMean?: number|null, sd?: number|null, home?: {players?: Array}, away?: {players?: Array}, curves?: Object, cuts?: typeof ROLE_CUTS}} o
 *   players: daily.json player objects (with log) or {id, name, starter, mpg}.
 * @returns {{ok: boolean, reason?: string, probs: Object, players: Array}}
 */
export function gameBlowout({ spreadHome = null, marginMean = null, sd = null, home = null, away = null, curves = PRIOR_CURVES, cuts = ROLE_CUTS } = {}) {
  const probs = blowoutProbabilities({ spreadHome, marginMean, sd });
  if (!probs.ok) return { ok: false, reason: probs.reason, probs, players: [] };
  const players = [];
  for (const [side, team, sign] of [['home', home, 1], ['away', away, -1]]) {
    for (const p of (team && team.players) || []) {
      let mpg = p.mpg;
      if (mpg == null) { const g = (p.log || []).filter(x => x && x.min > 0); mpg = g.length >= 3 ? g.reduce((s, x) => s + x.min, 0) / g.length : null; }
      const role = classifyRole(p, mpg, cuts);
      const s = expectedMinuteShift({ role, teamMarginMean: sign * probs.mu, sd: probs.sd, curves });
      players.push({ id: p.id ?? null, name: p.name ?? null, side, role, mpg: r(mpg, 1), shift: s.ok ? s.shift : null, se: s.ok ? s.se : null, reason: s.ok ? undefined : s.reason });
    }
  }
  return { ok: true, probs, players };
}
