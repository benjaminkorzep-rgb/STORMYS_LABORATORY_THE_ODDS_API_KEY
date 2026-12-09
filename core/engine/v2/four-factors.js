// core/engine/v2/four-factors.js
// Dean Oliver Four Factors + style profile + matchup edges, computed from daily.json player game logs.
// Plain ES module, zero dependencies, deterministic. No `node:` imports (runs in Node, Workers, browsers).
//
// STATUS: unbacktested. Nothing here is a betting "edge"; "matchup edge" means a modelled factor
// mismatch with an expected-point translation fitted in-sample on this season's games. See
// docs/research/four-factors.md.
//
// Sources:
//  - Factor formulas and Oliver's approximate weights (40/25/20/15):
//    https://www.basketball-reference.com/about/factors.html
//  - Possession estimate FGA + 0.44*FTA - ORB + TOV, averaged over both teams; FTM/FGA free-throw factor:
//    Kubatko, Oliver, Pelton, Rosenbaum (2007) "A Starting Point for Analyzing Basketball Statistics",
//    JQAS 3(3), doi:10.2202/1559-0410.1070
//  - Regression of margin on factor differentials as the way to convert factors to points:
//    Oliver (2004) "Basketball on Paper"; discussion of competing weightings in arXiv:2305.13032.

/** Oliver's approximate importance weights (Basketball-Reference, About > Four Factors). Not point values. */
export const OLIVER_WEIGHTS = Object.freeze({ efg: 0.40, tov: 0.25, orb: 0.20, ftr: 0.15 });

/** FTA weight in the possession estimate (Kubatko et al. 2007). */
export const FTA_POSS_WEIGHT = 0.44;

/** Minimum share of the real team score covered by summed player logs for a team-game to be used.
 *  UNVERIFIED prior (data-quality filter, not a modelling parameter). In the 2026-12-07 fixture the
 *  10th percentile coverage is 1.00 and the 5th is 0.955; settle by checking edge stability at 0.85/0.95. */
export const MIN_COVERAGE = 0.9;

/** Minimum paired games for the in-season regression; below this we fall back to Oliver weights
 *  (ranking only, no points). UNVERIFIED prior: 5 coefficients need comfortably > 5 rows; settle with
 *  leave-one-out RMSE as n grows. */
export const MIN_REGRESSION_GAMES = 40;

export const FACTORS = Object.freeze(['efg', 'tov', 'orb', 'ftr']);
export const STYLE = Object.freeze(['fg3aRate', 'twoPtRate', 'twoPtPct', 'astRate']);

// higherBetter for the OFFENSE that owns the stat
const OFF_GOOD = { efg: true, tov: false, orb: true, ftr: true, fg3aRate: null, twoPtRate: null, twoPtPct: true, astRate: null };

const LABEL = {
  efg: 'eFG%', tov: 'TOV%', orb: 'ORB%', ftr: 'FT rate',
  fg3aRate: '3PA rate', twoPtRate: '2PA share (rim/paint proxy)', twoPtPct: '2P%', astRate: 'AST rate',
};
const DEF_NOUN = { efg: 'shooting defense', tov: 'turnover forcing', orb: 'DRB', ftr: 'foul avoidance' };

const STATS = ['reb', 'pts', 'fgm', 'fga', 'fg3m', 'fg3a', 'ftm', 'fta', 'oreb', 'dreb', 'tov', 'ast'];
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const r1 = v => (v == null ? null : Math.round(v * 10) / 10);
const r3 = v => (v == null ? null : Math.round(v * 1000) / 1000);
const pctStr = v => (v * 100).toFixed(1);

/**
 * Aggregate player logs into team box scores per game.
 * @param {object} daily daily.json ({ teams: { ABBR: { players: [{ log: [...] }] } } })
 * @param {{asOf?: string}} [opts] only dates strictly before asOf (YYYY-MM-DD) are used (no leakage)
 * @returns {Map<string, object>} key `${team}|${date}` -> box
 */
export function buildTeamBoxes(daily, opts = {}) {
  const out = new Map();
  const teams = daily && daily.teams;
  if (!teams || typeof teams !== 'object') return out;
  const asOf = opts.asOf || null;
  for (const [abbr, t] of Object.entries(teams)) {
    for (const p of (t && t.players) || []) {
      for (const g of (p && p.log) || []) {
        if (!g || !g.date || !g.oppAbbr) continue;
        if (asOf && g.date >= asOf) continue;
        const key = `${abbr}|${g.date}`;
        let b = out.get(key);
        if (!b) {
          b = { team: abbr, opp: g.oppAbbr, date: g.date, home: !!g.home, teamPts: num(g.teamPts), oppPts: num(g.oppPts), players: 0 };
          for (const s of STATS) b[s] = 0;
          out.set(key, b);
        }
        b.players++;
        for (const s of STATS) b[s] += num(g[s]);
      }
    }
  }
  for (const b of out.values()) b.coverage = b.teamPts > 0 ? b.pts / b.teamPts : 0;
  return out;
}

/** Basic possession estimate for one side (Kubatko et al. 2007, simple form). */
export function possessions(b) {
  return b.fga + FTA_POSS_WEIGHT * b.fta - b.oreb + b.tov;
}

/**
 * Pair each team-game with the opponent's box on the same date. Both sides must pass coverage.
 * @returns {Array<{date, home: object, away: object, poss: number}>} one row per game
 */
export function pairGames(boxes, opts = {}) {
  const minCov = opts.minCoverage ?? MIN_COVERAGE;
  const games = [];
  for (const b of boxes.values()) {
    if (!b.home) continue;
    const o = boxes.get(`${b.opp}|${b.date}`);
    if (!o || o.opp !== b.team) continue;
    if (b.coverage < minCov || o.coverage < minCov || b.coverage > 1.2 || o.coverage > 1.2) continue;
    const poss = 0.5 * (possessions(b) + possessions(o));
    if (!(poss > 50)) continue;
    games.push({ date: b.date, home: b, away: o, poss });
  }
  games.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.home.team < b.home.team ? -1 : 1));
  return games;
}

/** Factor + style values from summed totals (own box `s`, opponent box `o`). Null where undefined. */
export function factorsFromTotals(s, o) {
  const d = (a, b) => (b > 0 ? a / b : null);
  return {
    efg: d(s.fgm + 0.5 * s.fg3m, s.fga),
    tov: d(s.tov, s.fga + FTA_POSS_WEIGHT * s.fta + s.tov),
    orb: d(s.oreb, s.oreb + o.dreb),
    ftr: d(s.ftm, s.fga),
    fg3aRate: d(s.fg3a, s.fga),
    twoPtRate: d(s.fga - s.fg3a, s.fga),
    twoPtPct: d(s.fgm - s.fg3m, s.fga - s.fg3a),
    astRate: d(s.ast, s.fgm),
  };
}

function addInto(acc, b) { for (const s of STATS) acc[s] += b[s]; }
function zeros() { const z = {}; for (const s of STATS) z[s] = 0; return z; }

function percentileMap(values, higherIsHigh = true) {
  // values: [{k, v}] ; returns k -> 0..100 percentile of raw value (100 = highest)
  const arr = values.filter(x => x.v != null).sort((a, b) => a.v - b.v);
  const n = arr.length, out = {};
  arr.forEach((x, i) => { out[x.k] = n > 1 ? Math.round((100 * i) / (n - 1)) : 50; });
  return higherIsHigh ? out : Object.fromEntries(Object.entries(out).map(([k, p]) => [k, 100 - p]));
}

/**
 * Per-team offensive factors, opponent-allowed (defensive) factors, style profile and league percentiles.
 * @param {object} daily daily.json
 * @param {{asOf?: string, minCoverage?: number}} [opts]
 * @returns {{ok: boolean, reason?: string, nGames: number, league: object, leagueSd: object, pace: number,
 *            teams: Object<string, object>, games: Array}}
 */
export function computeTeamFactors(daily, opts = {}) {
  const boxes = buildTeamBoxes(daily, opts);
  const games = pairGames(boxes, opts);
  if (!games.length) return { ok: false, reason: 'no paired team-games with sufficient box-score coverage', nGames: 0, teams: {}, league: null, leagueSd: null, pace: null, games };

  // Offense uses every coverage-passing team-game (opponent box not needed except for ORB%);
  // defense ("allowed") and rebounding need the opponent's box, so they use paired games only.
  const minCov = opts.minCoverage ?? MIN_COVERAGE;
  let rebSplit = 0, rebTotal = 0;
  for (const b of boxes.values()) { rebSplit += b.oreb + b.dreb; rebTotal += b.reb; }
  const reboundSplit = rebSplit > 0 || rebTotal === 0;
  const agg = {};
  const A = t => (agg[t] ??= { nOff: 0, nDef: 0, offOwn: zeros(), offPoss: 0, ptsFor: 0, own: zeros(), opp: zeros(), poss: 0, ptsAgainst: 0 });
  const lgOff = zeros(), lgOwn = zeros(), lgOpp = zeros();
  let lgPoss = 0, lgPossN = 0;
  for (const b of boxes.values()) {
    if (b.coverage < minCov || b.coverage > 1.2) continue;
    const a = A(b.team), ps = possessions(b);
    a.nOff++; addInto(a.offOwn, b); a.offPoss += ps; a.ptsFor += b.pts;
    addInto(lgOff, b); lgPoss += ps; lgPossN++;
  }
  for (const g of games) {
    for (const [me, op] of [[g.home, g.away], [g.away, g.home]]) {
      const a = A(me.team);
      a.nDef++; addInto(a.own, me); addInto(a.opp, op); a.poss += g.poss; a.ptsAgainst += op.pts;
      addInto(lgOwn, me); addInto(lgOpp, op);
    }
  }
  const league = { ...factorsFromTotals(lgOff, lgOff), orb: factorsFromTotals(lgOwn, lgOpp).orb };
  const teams = {};
  for (const [abbr, a] of Object.entries(agg)) {
    if (!a.nOff) continue;
    const off = factorsFromTotals(a.offOwn, a.offOwn);
    off.orb = a.nDef ? factorsFromTotals(a.own, a.opp).orb : null;
    const def = a.nDef ? factorsFromTotals(a.opp, a.own) : Object.fromEntries([...FACTORS, ...STYLE].map(k => [k, null]));
    teams[abbr] = {
      abbr, n: a.nOff, nDef: a.nDef,
      pace: a.offPoss / a.nOff,
      ortg: (100 * a.ptsFor) / a.offPoss,
      drtg: a.nDef ? (100 * a.ptsAgainst) / a.poss : null,
      off, def, // def = what opponents did against this team ("allowed"); paired games only
    };
  }
  if (!reboundSplit) { league.orb = null; for (const t of Object.values(teams)) { t.off.orb = null; t.def.orb = null; } }
  // League SD across teams (offense side) per metric, used for z-scores in the fallback and style notes.
  const leagueSd = {};
  const keys = [...FACTORS, ...STYLE];
  for (const k of keys) {
    const vs = Object.values(teams).map(t => t.off[k]).filter(v => v != null);
    const m = vs.reduce((s, v) => s + v, 0) / (vs.length || 1);
    leagueSd[k] = vs.length > 1 ? Math.sqrt(vs.reduce((s, v) => s + (v - m) ** 2, 0) / (vs.length - 1)) : null;
  }
  // Percentiles: `pct` = rank of raw value (100 = highest); `good` = oriented so 100 = best for that team.
  for (const k of keys) {
    const offP = percentileMap(Object.values(teams).map(t => ({ k: t.abbr, v: t.off[k] })));
    const defP = percentileMap(Object.values(teams).map(t => ({ k: t.abbr, v: t.def[k] })));
    for (const t of Object.values(teams)) {
      (t.pct ??= { off: {}, def: {} });
      (t.good ??= { off: {}, def: {} });
      t.pct.off[k] = offP[t.abbr] ?? null;
      t.pct.def[k] = defP[t.abbr] ?? null;
      const hb = OFF_GOOD[k];
      t.good.off[k] = hb == null || offP[t.abbr] == null ? null : hb ? offP[t.abbr] : 100 - offP[t.abbr];
      // defender is good when the opponent's stat is bad for the opponent
      t.good.def[k] = hb == null || defP[t.abbr] == null ? null : hb ? 100 - defP[t.abbr] : defP[t.abbr];
    }
  }
  const warnings = [];
  if (!reboundSplit) warnings.push('OREB/DREB are zero in the logs: ORB% unavailable and possessions (FGA+0.44FTA-OREB+TOV) are overstated by the missing OREB');
  const thin = Object.values(teams).filter(t => t.nDef < 5).map(t => t.abbr);
  if (thin.length) warnings.push(`opponent-allowed factors rest on < 5 paired games for: ${thin.join(', ')}`);
  return { ok: true, nGames: games.length, nTeamGames: lgPossN, reboundSplit, warnings, league, leagueSd, pace: lgPossN ? lgPoss / lgPossN : null, teams, games };
}

// ---------- small OLS (normal equations + Gauss-Jordan with partial pivoting) ----------
function solve(A, b) {
  const n = A.length, M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

/**
 * Fit margin-per-100 = b0 + sum_f b_f * (f_home - f_away) on this season's paired games (in-sample OLS).
 * Coefficients are points per 100 possessions per 1.0 (=100 percentage points) of factor differential.
 * @param {Array} games output of pairGames / computeTeamFactors().games
 * @param {{minGames?: number}} [opts]
 * @returns {{ok: boolean, reason?: string, n: number, coef?: object, intercept?: number, r2?: number,
 *            residSd?: number, se?: object, units: string}}
 */
export function fitFactorRegression(games, opts = {}) {
  const minGames = opts.minGames ?? MIN_REGRESSION_GAMES;
  const units = 'points per 100 possessions per 1.0 factor differential (home minus away)';
  const pairs = (games || []).map(g => ({ g, h: factorsFromTotals(g.home, g.away), a: factorsFromTotals(g.away, g.home) }));
  // Use only factors defined in (almost) every game, e.g. drop ORB% when the logs lack the OREB/DREB split.
  const FS = FACTORS.filter(f => pairs.length && pairs.filter(p => p.h[f] != null && p.a[f] != null).length >= 0.9 * pairs.length);
  const rows = [];
  for (const { g, h, a } of pairs) {
    if (FS.some(f => h[f] == null || a[f] == null)) continue;
    rows.push({ x: [1, ...FS.map(f => h[f] - a[f])], y: (100 * (g.home.pts - g.away.pts)) / g.poss });
  }
  if (rows.length < minGames) return { ok: false, reason: `only ${rows.length} usable games (< ${minGames})`, n: rows.length, units };
  const p = FS.length + 1, XtX = Array.from({ length: p }, () => Array(p).fill(0)), Xty = Array(p).fill(0);
  for (const { x, y } of rows) for (let i = 0; i < p; i++) { Xty[i] += x[i] * y; for (let j = 0; j < p; j++) XtX[i][j] += x[i] * x[j]; }
  const beta = solve(XtX, Xty);
  if (!beta) return { ok: false, reason: 'singular design matrix', n: rows.length, units };
  const ym = rows.reduce((s, r) => s + r.y, 0) / rows.length;
  let sse = 0, sst = 0;
  for (const { x, y } of rows) { const yh = x.reduce((s, v, i) => s + v * beta[i], 0); sse += (y - yh) ** 2; sst += (y - ym) ** 2; }
  const sigma2 = sse / (rows.length - p);
  // standard errors from diag((X'X)^-1) * sigma^2
  const se = {};
  FS.forEach((f, i) => {
    const e = Array(p).fill(0); e[i + 1] = 1;
    const col = solve(XtX, e);
    se[f] = col ? Math.sqrt(Math.max(0, col[i + 1] * sigma2)) : null;
  });
  return {
    ok: true, n: rows.length, units,
    intercept: beta[0],
    factors: FS, dropped: FACTORS.filter(f => !FS.includes(f)),
    coef: Object.fromEntries(FS.map((f, i) => [f, beta[i + 1]])),
    se, r2: sst > 0 ? 1 - sse / sst : null, residSd: Math.sqrt(sigma2),
  };
}

function ordinal(n) { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); }

/**
 * Matchup edges for one game: for each team's offense vs the opponent's defense and each of the four
 * factors, project the matchup value additively (team offense + opponent allowed - league) and convert
 * the deviation from league average to expected points with the fitted coefficient.
 * @param {object} tf computeTeamFactors() result
 * @param {object|null} reg fitFactorRegression() result (null/!ok -> Oliver-weight ranking, expPts null)
 * @param {string} homeAbbr
 * @param {string} awayAbbr
 * @param {{top?: number, poss?: number}} [opts]
 * @returns {{ok: boolean, reason?: string, home?: string, away?: string, poss?: number, method?: string,
 *            edges?: Array, styleNotes?: Array, netPtsHome?: number|null}}
 */
export function matchupEdges(tf, reg, homeAbbr, awayAbbr, opts = {}) {
  if (!tf || !tf.ok) return { ok: false, reason: (tf && tf.reason) || 'team factors unavailable' };
  const H = tf.teams[homeAbbr], A = tf.teams[awayAbbr];
  if (!H || !A) return { ok: false, reason: `no factor data for ${!H ? homeAbbr : awayAbbr}` };
  const top = opts.top ?? 5;
  const poss = opts.poss ?? (H.pace + A.pace) / 2;
  const useReg = !!(reg && reg.ok);
  const lg = tf.league;
  const cands = [];
  for (const [T, O] of [[H, A], [A, H]]) {
    for (const f of FACTORS) {
      const tv = T.off[f], ov = O.def[f], l = lg[f];
      if (tv == null || ov == null || l == null) continue;
      if (useReg && reg.coef[f] == null) continue;
      const proj = Math.min(1, Math.max(0, tv + ov - l));
      const dev = proj - l, own = tv - l, opp = ov - l;
      const k = useReg ? (reg.coef[f] * poss) / 100 : null;
      const expPts = useReg ? k * dev : null;
      const sd = tf.leagueSd[f];
      const signed = OFF_GOOD[f] ? dev : -dev;
      const score = useReg ? Math.abs(expPts) : (OLIVER_WEIGHTS[f] * Math.abs(dev)) / (sd || 1);
      const favours = (useReg ? expPts : signed) >= 0 ? T.abbr : O.abbr;
      const tGood = T.good.off[f], oGood = O.good.def[f];
      const oppWord = oGood != null && oGood < 50 ? 'weakness' : 'strength';
      const n = Object.keys(tf.teams).length;
      const oRank = oGood != null ? Math.round(1 + ((100 - oGood) / 100) * (n - 1)) : null;
      const ptsTxt = useReg ? `${expPts >= 0 ? '+' : ''}${expPts.toFixed(1)} pts ${T.abbr} vs league-average` : 'points not estimated (regression unavailable)';
      const text = `${T.abbr} ${LABEL[f]} ${pctStr(tv)} (${ordinal(tGood ?? 50)} pct) vs ${O.abbr} ${DEF_NOUN[f]} ${oppWord} ` +
        `(allows ${pctStr(ov)}, ${oRank != null ? `${ordinal(oRank)}-best of ${n}` : 'rank n/a'}): projected ${pctStr(proj)} vs league ${pctStr(l)} -> ${ptsTxt}.`;
      cands.push({
        team: T.abbr, opponent: O.abbr, factor: f, label: LABEL[f],
        teamValue: r3(tv), teamPct: tGood, oppAllowed: r3(ov), oppDefPct: oGood, league: r3(l), projected: r3(proj),
        expPts: useReg ? r1(expPts) : null,
        components: useReg ? { teamPts: r1(k * own), oppPts: r1(k * opp) } : null,
        favours, score, text,
      });
    }
  }
  cands.sort((a, b) => b.score - a.score || (a.team + a.factor < b.team + b.factor ? -1 : 1));
  const netPtsHome = useReg
    ? r1(cands.reduce((s, c) => s + (c.team === H.abbr ? c.expPts : -c.expPts), 0))
    : null;

  // Style clashes (no point translation: these are descriptive and mostly already inside eFG/FTr).
  const styleNotes = [];
  for (const [T, O] of [[H, A], [A, H]]) {
    for (const k of ['fg3aRate', 'twoPtRate', 'astRate']) {
      const tv = T.off[k], ov = O.def[k], l = lg[k], sd = tf.leagueSd[k];
      if (tv == null || ov == null || l == null || !sd) continue;
      const proj = tv + ov - l, z = (proj - l) / sd;
      styleNotes.push({
        team: T.abbr, opponent: O.abbr, metric: k, label: LABEL[k], teamValue: r3(tv), teamPctRaw: T.pct.off[k],
        oppAllowed: r3(ov), oppAllowedPctRaw: O.pct.def[k], projected: r3(proj), z: Math.round(z * 100) / 100,
        text: `${T.abbr} ${LABEL[k]} ${pctStr(tv)} (${ordinal(T.pct.off[k])} pct) vs ${O.abbr} allowing ${pctStr(ov)} (${ordinal(O.pct.def[k])} pct): projected ${pctStr(proj)} (${z >= 0 ? '+' : ''}${z.toFixed(1)} SD vs league).`,
      });
    }
  }
  styleNotes.sort((a, b) => Math.abs(b.z) - Math.abs(a.z));

  return {
    ok: true, home: H.abbr, away: A.abbr, poss: r1(poss),
    method: useReg ? 'additive matchup projection x in-season OLS factor coefficients' : 'additive matchup projection ranked by Oliver weights x |z| (no points)',
    edges: cands.slice(0, top).map(({ score, ...c }, i) => ({ rank: i + 1, ...c })),
    netPtsHome, styleNotes: styleNotes.slice(0, 3),
    sample: { home: { off: H.n, def: H.nDef }, away: { off: A.n, def: A.nDef } },
    warnings: tf.warnings || [],
  };
}

/** Compact per-team profile for output (rounded). */
export function teamProfile(tf, abbr) {
  const t = tf && tf.teams && tf.teams[abbr];
  if (!t) return null;
  const pick = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, r3(v)]));
  return { abbr, n: t.n, pace: r1(t.pace), ortg: r1(t.ortg), drtg: r1(t.drtg), off: pick(t.off), def: pick(t.def), pct: t.pct, good: t.good };
}

/**
 * Whole-slate entry point.
 * @param {object} daily daily.json
 * @param {Array<{id?: string, home: string|{abbr:string}, away: string|{abbr:string}}>} games
 * @param {{asOf?: string, top?: number, minCoverage?: number, minGames?: number}} [opts]
 * @returns {{ok: boolean, reason?: string, status: string, asOf: string|null, nGames: number,
 *            league: object|null, regression: object, games: Array}}
 */
export function fourFactorsSlate(daily, games, opts = {}) {
  const status = 'unbacktested: in-sample season fit, descriptive only';
  const tf = computeTeamFactors(daily, opts);
  if (!tf.ok) return { ok: false, reason: tf.reason, status, asOf: opts.asOf || null, nGames: 0, league: null, regression: null, games: [] };
  const reg = fitFactorRegression(tf.games, opts);
  const abbr = x => (typeof x === 'string' ? x : x && x.abbr);
  const out = (games || []).map(g => {
    const h = abbr(g.home), a = abbr(g.away);
    const m = matchupEdges(tf, reg, h, a, opts);
    return { id: g.id ?? null, home: h, away: a, ...m, profiles: m.ok ? { home: teamProfile(tf, h), away: teamProfile(tf, a) } : null };
  });
  const pickL = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, r3(v)]));
  const regOut = reg.ok
    ? { ok: true, n: reg.n, units: reg.units, factors: reg.factors, dropped: reg.dropped, intercept: r3(reg.intercept), coef: pickL(reg.coef), se: pickL(reg.se), r2: r3(reg.r2), residSd: r3(reg.residSd) }
    : reg;
  return { ok: true, status, asOf: opts.asOf || null, nGames: tf.nGames, nTeamGames: tf.nTeamGames, warnings: tf.warnings, league: { ...pickL(tf.league), pace: r1(tf.pace) }, regression: regOut, weights: OLIVER_WEIGHTS, games: out };
}
