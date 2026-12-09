// team-ratings-v2: opponent- and home-adjusted team ratings per 100 possessions.
//
// Three layers, all pure functions, zero dependencies, deterministic:
//   1. reconstructGames(daily)  — rebuild each game (points for/against, possessions) from player logs,
//      cross-checked against each team's schedule; deduped per player-date and across both teams' views.
//   2. fitRidgeRatings(games)   — weighted ridge regression (closed form, hand-written Cholesky) of
//      per-team-game offensive efficiency on offense/defense/home indicators, with recency weights and a
//      preseason prior; posterior covariance gives SEs (Bayesian reading of ridge, Hoerl & Kennard 1970).
//      fitSRS(games)            — classic Simple Rating System / Massey least squares on point margin.
//   3. predictMatchup(), leaveFutureOut() — matchup margins and walk-forward validation.
// Docs: docs/research/team-ratings-v2.md. UNBACKTESTED beyond the in-season leave-future-out check there.

import { normCdf } from '../math.js';

/** Priors. Every value is either sourced or labelled UNVERIFIED (see docs/research/team-ratings-v2.md §5). */
export const DEFAULTS = Object.freeze({
  halfLifeDays: 45,        // UNVERIFIED prior: recency half-life. Sensitivity grid in docs.
  sigmaObs: 11,            // UNVERIFIED prior: SD of one team-game offensive efficiency (pts/100) around expectation.
  tauTeam: 3.0,            // UNVERIFIED prior: SD across teams of off (and of def) rating, pts/100.
  hcaPrior: 1.8,           // net home edge, pts/100 ≈ pts/game. Derived: Φ⁻¹(0.554)·13 ≈ 1.8 (55.4% home wins 2025-26, B-Ref via Splash Sports).
  hcaSd: 1.5,              // UNVERIFIED prior SD on net home edge.
  marginSdPrior: 13,       // UNVERIFIED prior: SD of single-game margin (pts) if residuals are too few to estimate.
  paceTau: 2.5,            // UNVERIFIED prior: SD across teams of possession contribution.
  paceSigma: 5,            // UNVERIFIED prior: SD of game possessions around expectation.
  orebShare: 0.25,         // UNVERIFIED prior: OREB/(total REB) used only when logs carry reb but no oreb/dreb split (true for the live fixture). Settle: league OREB/REB from NBA.com team stats.
  ftaCoef: 0.44,           // Kubatko, Oliver, Pelton & Rosenbaum (2007), JQAS 3(3): poss ≈ FGA − ORB + TOV + 0.44·FTA.
  minMinutesBox: 235,      // a box is "complete" if logged minutes ≥ 235 (regulation = 240) and points reconcile.
});

const r1 = (x, d = 2) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d);
const dayNum = d => Math.floor(Date.parse(String(d).slice(0, 10) + 'T00:00:00Z') / 86400000);

// ---------------------------------------------------------------- linear algebra (hand-written)

/** Cholesky factor L (lower) of SPD matrix A (array of rows). Returns null if not positive definite. */
export function cholesky(A) {
  const n = A.length; const L = Array.from({ length: n }, () => new Float64Array(n));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let s = A[i][j];
      for (let k = 0; k < j; k++) s -= L[i][k] * L[j][k];
      if (i === j) { if (!(s > 0)) return null; L[i][i] = Math.sqrt(s); } else L[i][j] = s / L[j][j];
    }
  }
  return L;
}
/** Solve L Lᵀ x = b. */
export function cholSolve(L, b) {
  const n = L.length; const y = new Float64Array(n); const x = new Float64Array(n);
  for (let i = 0; i < n; i++) { let s = b[i]; for (let k = 0; k < i; k++) s -= L[i][k] * y[k]; y[i] = s / L[i][i]; }
  for (let i = n - 1; i >= 0; i--) { let s = y[i]; for (let k = i + 1; k < n; k++) s -= L[k][i] * x[k]; x[i] = s / L[i][i]; }
  return x;
}
/** Inverse from Cholesky factor. */
export function cholInverse(L) {
  const n = L.length; const inv = Array.from({ length: n }, () => new Float64Array(n));
  for (let j = 0; j < n; j++) { const e = new Float64Array(n); e[j] = 1; const c = cholSolve(L, e); for (let i = 0; i < n; i++) inv[i][j] = c[i]; }
  return inv;
}

/**
 * Generic weighted ridge with per-coefficient prior mean/precision, sparse rows.
 * Minimises Σ w_i (y_i − x_iᵀβ)² + Σ_j λ_j (β_j − m_j)²  ⇒  β = (XᵀWX + Λ)⁻¹ (XᵀWy + Λm).
 * @param {{idx:number[], val:number[], y:number, w:number}[]} rows
 * @param {number} p number of coefficients
 * @param {Float64Array|number[]} lambda per-coefficient precision (in units of observation weights)
 * @param {Float64Array|number[]} priorMean
 * @returns {{beta:Float64Array, inv:Float64Array[], XtWX:Float64Array[], ok:boolean}}
 */
export function ridgeSolve(rows, p, lambda, priorMean) {
  const A = Array.from({ length: p }, () => new Float64Array(p)); const b = new Float64Array(p);
  for (const r of rows) {
    for (let a = 0; a < r.idx.length; a++) {
      const ia = r.idx[a], va = r.val[a] * r.w; b[ia] += va * r.y;
      for (let c = 0; c < r.idx.length; c++) A[ia][r.idx[c]] += va * r.val[c];
    }
  }
  const XtWX = A.map(row => Float64Array.from(row));
  for (let j = 0; j < p; j++) { A[j][j] += lambda[j]; b[j] += lambda[j] * priorMean[j]; }
  const L = cholesky(A);
  if (!L) return { beta: null, inv: null, XtWX, ok: false };
  return { beta: cholSolve(L, b), inv: cholInverse(L), XtWX, ok: true };
}

// ---------------------------------------------------------------- 1. reconstruction

/**
 * Rebuild completed games from daily.json: per team and date, sum the players' logs (deduped per player+date),
 * keep only logs whose (date, opponent) match the team's schedule (drops logs carried over from a player's
 * previous team), reconcile points with the schedule score, estimate possessions, then merge both teams'
 * views of the same game.
 * @param {object} daily daily.json ({ teams: { ABBR: { players:[{id,log:[]}], schedule:[] } } })
 * @param {object} [opts] { ftaCoef, minMinutesBox, before: 'YYYY-MM-DD' (exclusive) }
 * @returns {{games:object[], diagnostics:object, reason?:string}}
 */
export function reconstructGames(daily, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const diag = { teamsWithData: 0, duplicatePlayerLogs: 0, foreignLogsDropped: 0, boxComplete: 0, boxIncomplete: 0, scoreFromSchedule: 0, scoreFromLogs: 0, boxScoreMismatch: [], duplicateScheduleRows: 0, sidesMerged: 0, sideConflicts: [] };
  const teams = daily && daily.teams;
  if (!teams || typeof teams !== 'object') return { games: [], diagnostics: diag, reason: 'no teams in daily input' };
  const sides = []; // one per team-game perspective
  const orebOf = b => (b.oreb + b.dreb > 0 ? b.oreb : o.orebShare * b.reb);
  for (const ab of Object.keys(teams).sort()) {
    const t = teams[ab] || {};
    const sched = new Map(); // key date|opp
    for (const s of t.schedule || []) {
      if (!s || !s.date || !s.oppAbbr) continue;
      const k = s.date.slice(0, 10) + '|' + s.oppAbbr;
      if (sched.has(k)) { diag.duplicateScheduleRows++; continue; }
      sched.set(k, s);
    }
    const box = new Map(); const seen = new Set();
    for (const p of t.players || []) {
      for (const l of p.log || []) {
        if (!l || !l.date || !l.oppAbbr) continue;
        const date = l.date.slice(0, 10);
        const pk = (p.id ?? p.name) + '|' + date;
        if (seen.has(pk)) { diag.duplicatePlayerLogs++; continue; }
        seen.add(pk);
        const k = date + '|' + l.oppAbbr;
        if ((l.team && l.team !== ab) || (sched.size && !sched.has(k))) { diag.foreignLogsDropped++; continue; }
        let g = box.get(k);
        if (!g) box.set(k, g = { date, opp: l.oppAbbr, home: !!l.home, pts: 0, fga: 0, fta: 0, oreb: 0, dreb: 0, reb: 0, tov: 0, min: 0, n: 0, teamPts: l.teamPts, oppPts: l.oppPts });
        g.pts += +l.pts || 0; g.fga += +l.fga || 0; g.fta += +l.fta || 0; g.oreb += +l.oreb || 0; g.dreb += +l.dreb || 0; g.reb += +l.reb || 0; g.tov += +l.tov || 0; g.min += +l.min || 0; g.n++;
        if (g.teamPts == null && l.teamPts != null) { g.teamPts = l.teamPts; g.oppPts = l.oppPts; }
      }
    }
    const keys = new Set([...sched.keys(), ...box.keys()]);
    if (keys.size) diag.teamsWithData++;
    for (const k of [...keys].sort()) {
      const s = sched.get(k), b = box.get(k);
      const date = k.split('|')[0]; if (o.before && date >= o.before) continue;
      let pf = null, pa = null, src = null;
      if (s && s.pts != null && s.opp != null) { pf = +s.pts; pa = +s.opp; src = 'schedule'; diag.scoreFromSchedule++; }
      else if (b && b.teamPts != null && b.oppPts != null) { pf = +b.teamPts; pa = +b.oppPts; src = 'logs'; diag.scoreFromLogs++; }
      else if (b && b.min >= o.minMinutesBox) { pf = b.pts; pa = null; src = 'box'; }
      if (pf == null || pa == null) continue; // not a completed game we can score
      const complete = !!b && b.min >= o.minMinutesBox && b.pts === pf;
      if (b && !complete) { diag.boxIncomplete++; if (b.pts !== pf) diag.boxScoreMismatch.push({ team: ab, date, boxPts: b.pts, score: pf }); } else if (complete) diag.boxComplete++;
      const home = s ? !!s.home : !!(b && b.home);
      const venue = s && s.venueTeam;
      const neutral = !!venue && venue !== ab && venue !== s.oppAbbr;
      sides.push({ team: ab, opp: k.split('|')[1], date, home: neutral ? null : home, neutral, ptsFor: pf, ptsAgainst: pa, scoreSource: src,
        poss: complete ? b.fga - orebOf(b) + b.tov + o.ftaCoef * b.fta : null, orebEstimated: complete && !(b.oreb + b.dreb > 0), minutes: b ? b.min : null });
      if (complete && !(b.oreb + b.dreb > 0)) diag.orebEstimated = (diag.orebEstimated || 0) + 1;
    }
  }
  // merge both perspectives
  const byKey = new Map();
  for (const s of sides) {
    const [a, b] = [s.team, s.opp].sort(); const key = s.date + '|' + a + '|' + b;
    const cur = byKey.get(key);
    if (!cur) { byKey.set(key, { key, date: s.date, sides: [s] }); continue; }
    cur.sides.push(s);
  }
  const games = [];
  for (const g of [...byKey.values()].sort((x, y) => x.key.localeCompare(y.key))) {
    const [s1, s2] = g.sides;
    // orient: home team first when known, else alphabetical
    const a = s1; let homeTeam = null, awayTeam = null, neutral = a.neutral;
    if (!neutral) { homeTeam = a.home ? a.team : a.opp; awayTeam = a.home ? a.opp : a.team; } else { [homeTeam, awayTeam] = [a.team, a.opp].sort(); }
    const ptsOf = (side, team) => (side.team === team ? side.ptsFor : side.ptsAgainst);
    let homePts = ptsOf(a, homeTeam), awayPts = ptsOf(a, awayTeam);
    const possEst = []; const homeSide = g.sides.find(x => x.team === homeTeam), awaySide = g.sides.find(x => x.team === awayTeam);
    if (homeSide && homeSide.poss != null) possEst.push(homeSide.poss);
    if (awaySide && awaySide.poss != null) possEst.push(awaySide.poss);
    if (s2) {
      diag.sidesMerged++;
      if (ptsOf(s2, homeTeam) !== homePts || ptsOf(s2, awayTeam) !== awayPts) {
        diag.sideConflicts.push({ key: g.key, a: [homePts, awayPts], b: [ptsOf(s2, homeTeam), ptsOf(s2, awayTeam)] });
        // prefer the schedule-sourced side
        if (s2.scoreSource === 'schedule' && a.scoreSource !== 'schedule') { homePts = ptsOf(s2, homeTeam); awayPts = ptsOf(s2, awayTeam); }
      }
    }
    const maxMin = Math.max(...g.sides.map(x => x.minutes || 0));
    games.push({ id: g.key, date: g.date, home: homeTeam, away: awayTeam, neutral, homePts, awayPts,
      poss: possEst.length ? possEst.reduce((x, y) => x + y, 0) / possEst.length : null,
      possSource: possEst.length === 2 ? 'box-both' : possEst.length === 1 ? 'box-one' : null,
      overtime: maxMin > 250, observedBy: g.sides.map(x => x.team).sort() });
  }
  return { games, diagnostics: diag };
}

// ---------------------------------------------------------------- 2a. ridge ratings

function fillPossessions(games) {
  const box = games.filter(g => g.poss > 0);
  const ppp = box.length ? box.reduce((s, g) => s + g.homePts + g.awayPts, 0) / box.reduce((s, g) => s + 2 * g.poss, 0) : 1.12;
  return { ppp, games: games.map(g => (g.poss > 0 ? g : { ...g, poss: (g.homePts + g.awayPts) / (2 * ppp), possSource: 'scoreline' })) };
}

/**
 * Fit opponent/home-adjusted offensive and defensive ratings (pts/100) by weighted ridge regression.
 * Model per team-game: 100·pts/poss = μ + off_A − def_B + η·s + ε, s = +1 home offense, −1 away, 0 neutral.
 * Net home edge = 2η. Prior: off,def ~ N(preseason, τ²); η ~ N(hca/2, (hcaSd/2)²); μ effectively flat.
 * @param {object[]} games from reconstructGames().games
 * @param {object} [opts] { asOf, halfLifeDays (Infinity = no decay), sigmaObs, tauTeam, hcaPrior, hcaSd, preseason:{ABBR:{net?,off?,def?}} }
 * @returns {object|null} model (or { model:null, reason })
 */
export function fitRidgeRatings(games, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const valid = (games || []).filter(g => g && g.home && g.away && Number.isFinite(g.homePts) && Number.isFinite(g.awayPts));
  if (!valid.length) return { model: null, reason: 'no completed games' };
  const { ppp, games: gs } = fillPossessions(valid);
  const teams = [...new Set(gs.flatMap(g => [g.home, g.away]))].sort();
  const T = teams.length, ix = Object.fromEntries(teams.map((t, i) => [t, i]));
  const p = 2 * T + 2, MU = 2 * T, ETA = 2 * T + 1; // off_i = i, def_i = T + i
  const asOf = dayNum(o.asOf || gs.reduce((m, g) => (g.date > m ? g.date : m), '')) ;
  const hl = o.halfLifeDays;
  const wOf = g => (Number.isFinite(hl) && hl > 0 ? Math.pow(0.5, Math.max(0, asOf - dayNum(g.date)) / hl) : 1);
  const rows = []; const paceRows = [];
  for (const g of gs) {
    const w = wOf(g), s = g.neutral ? 0 : 1;
    rows.push({ idx: [MU, ix[g.home], T + ix[g.away], ETA], val: [1, 1, -1, s], y: 100 * g.homePts / g.poss, w, g, side: 'home' });
    rows.push({ idx: [MU, ix[g.away], T + ix[g.home], ETA], val: [1, 1, -1, -s], y: 100 * g.awayPts / g.poss, w, g, side: 'away' });
    if (g.possSource && g.possSource !== 'scoreline') paceRows.push({ idx: [2 * T, ix[g.home], ix[g.away]].map((v, k) => (k === 0 ? T : v)), val: [1, 1, 1], y: g.poss, w });
  }
  const s2 = o.sigmaObs ** 2;
  const lambda = new Float64Array(p), prior = new Float64Array(p);
  const pre = o.preseason || {};
  for (const t of teams) {
    const q = pre[t] || {};
    const off = q.off ?? (q.net != null ? q.net / 2 : 0), def = q.def ?? (q.net != null ? q.net / 2 : 0);
    prior[ix[t]] = off; prior[T + ix[t]] = def;
    lambda[ix[t]] = lambda[T + ix[t]] = s2 / o.tauTeam ** 2;
  }
  prior[MU] = 100 * ppp; lambda[MU] = 1e-6;
  prior[ETA] = o.hcaPrior / 2; lambda[ETA] = s2 / (o.hcaSd / 2) ** 2;
  const fit = ridgeSolve(rows, p, lambda, prior);
  if (!fit.ok) return { model: null, reason: 'ridge system not positive definite' };
  const beta = fit.beta;
  // residual variance (weighted), effective dof = tr((XᵀWX+Λ)⁻¹ XᵀWX)
  let sw = 0, sw2 = 0, swr2 = 0;
  const pred = r => r.idx.reduce((s, j, k) => s + beta[j] * r.val[k], 0);
  for (const r of rows) { const e = r.y - pred(r); sw += r.w; sw2 += r.w * r.w; swr2 += r.w * e * e; }
  let trH = 0; for (let i = 0; i < p; i++) for (let k = 0; k < p; k++) trH += fit.inv[i][k] * fit.XtWX[k][i];
  const nEff = sw * sw / sw2;
  const sigmaHat = nEff - trH > 10 ? Math.sqrt((swr2 / sw) * nEff / (nEff - trH)) : o.sigmaObs;
  const cov = fit.inv.map(row => Array.from(row, v => v * sigmaHat ** 2));
  // NB: Λ was set with the prior σ; posterior covariance uses σ̂² · (XᵀWX + Λ)⁻¹ (documented approximation).
  // margin residual SD (pts/game), for predictive intervals
  let mr2 = 0, mw = 0;
  for (const g of gs) {
    const w = wOf(g), s = g.neutral ? 0 : 1, H = ix[g.home], A = ix[g.away];
    const netPer100 = (beta[H] + beta[T + H]) - (beta[A] + beta[T + A]) + 2 * beta[ETA] * s;
    const e = (g.homePts - g.awayPts) - netPer100 * g.poss / 100; mr2 += w * e * e; mw += w;
  }
  const nG = nEff / 2; // two rows per game
  const marginSd = gs.length >= 20 && nG - trH / 2 > 5 ? Math.sqrt((mr2 / mw) * nG / (nG - trH / 2)) : o.marginSdPrior;
  // pace ridge: poss = π + p_A + p_B
  const pace = fitPace(paceRows, teams, ix, o, ppp, gs);
  const out = {};
  const games_ = Object.fromEntries(teams.map(t => [t, 0]));
  for (const g of gs) { games_[g.home]++; games_[g.away]++; }
  // Adding c to every off and every def leaves all fitted values unchanged (only the prior pins it), so we
  // report league-centred ratings and take SEs of the centred contrasts, which are identified by the data.
  const mOff = teams.reduce((s, t) => s + beta[ix[t]], 0) / T, mDef = teams.reduce((s, t) => s + beta[T + ix[t]], 0) / T;
  const quadC = c => { let q = 0; for (const [i, a] of c) for (const [j, b] of c) q += a * cov[i][j] * b; return Math.sqrt(Math.max(0, q)); };
  const contrast = (t, wOff, wDef) => { const m = new Map(); const add = (k, v) => m.set(k, (m.get(k) || 0) + v);
    for (const u of teams) { if (wOff) add(ix[u], -wOff / T); if (wDef) add(T + ix[u], -wDef / T); }
    if (wOff) add(ix[t], wOff); if (wDef) add(T + ix[t], wDef); return [...m]; };
  const muC = beta[MU] + mOff - mDef;
  for (const t of teams) {
    const i = ix[t], j = T + i;
    const off = beta[i] - mOff, def = beta[j] - mDef;
    out[t] = {
      ortg: r1(muC + off), drtg: r1(muC - def), off: r1(off), def: r1(def), net: r1(off + def),
      offSe: r1(quadC(contrast(t, 1, 0))), defSe: r1(quadC(contrast(t, 0, 1))), netSe: r1(quadC(contrast(t, 1, 1))),
      pace: r1(pace.teamPace[t]), games: games_[t], prior: { off: prior[i], def: prior[j] },
    };
  }
  return { model: { kind: 'ridge', teams: out, teamList: teams, ix, beta: Array.from(beta), cov, mu: r1(muC), hca: r1(2 * beta[ETA]), hcaSe: r1(2 * Math.sqrt(cov[ETA][ETA])),
    sigmaObs: r1(sigmaHat), marginSd: r1(marginSd), ppp: r1(ppp, 4), leaguePace: r1(pace.league), paceBeta: pace, nGames: gs.length, nEff: r1(nEff, 1), dof: r1(trH, 1),
    lambdaTeam: r1(s2 / o.tauTeam ** 2), halfLifeDays: Number.isFinite(hl) ? hl : null, asOf: new Date(asOf * 86400000).toISOString().slice(0, 10),
    possFromScoreline: gs.filter(g => g.possSource === 'scoreline').length, preseasonSupplied: Object.keys(pre).length > 0 }, reason: null };
}

function fitPace(paceRows, teams, ix, o, ppp, gs) {
  const T = teams.length;
  const fallbackLeague = gs.length ? gs.reduce((s, g) => s + g.poss, 0) / gs.length : 99;
  if (paceRows.length < 5) return { league: fallbackLeague, teamPace: Object.fromEntries(teams.map(t => [t, fallbackLeague])), beta: null, cov: null };
  const lambda = new Float64Array(T + 1).fill((o.paceSigma / o.paceTau) ** 2), prior = new Float64Array(T + 1);
  lambda[T] = 1e-6; prior[T] = fallbackLeague;
  const fit = ridgeSolve(paceRows, T + 1, lambda, prior);
  if (!fit.ok) return { league: fallbackLeague, teamPace: Object.fromEntries(teams.map(t => [t, fallbackLeague])), beta: null };
  const b = fit.beta;
  // team pace = expected possessions vs an average opponent
  return { league: b[T], teamPace: Object.fromEntries(teams.map(t => [t, b[T] + b[ix[t]]])), beta: Array.from(b) };
}

// ---------------------------------------------------------------- 2b. SRS (Massey least squares)

/**
 * Simple Rating System: margin_g = r_home − r_away + h·s, ratings centred to sum to zero; unweighted, no prior
 * (Drinen 2006 / Kubatko 2008 at Sports-Reference; equivalent to Massey 1997 least squares with home term).
 * A 1e-6 ridge only fixes the rank deficiency; the solution is then re-centred.
 * @param {object[]} games
 * @param {object} [opts] { fitHome: true }
 */
export function fitSRS(games, opts = {}) {
  const gs = (games || []).filter(g => g && g.home && g.away && Number.isFinite(g.homePts) && Number.isFinite(g.awayPts));
  if (!gs.length) return { model: null, reason: 'no completed games' };
  const teams = [...new Set(gs.flatMap(g => [g.home, g.away]))].sort(); const T = teams.length;
  const ix = Object.fromEntries(teams.map((t, i) => [t, i]));
  const fitHome = opts.fitHome !== false;
  const rows = gs.map(g => ({ idx: fitHome ? [ix[g.home], ix[g.away], T] : [ix[g.home], ix[g.away]], val: fitHome ? [1, -1, g.neutral ? 0 : 1] : [1, -1], y: g.homePts - g.awayPts, w: 1 }));
  const p = T + (fitHome ? 1 : 0);
  const fit = ridgeSolve(rows, p, new Float64Array(p).fill(1e-6), new Float64Array(p));
  if (!fit.ok) return { model: null, reason: 'SRS system singular' };
  const b = Array.from(fit.beta); const c = b.slice(0, T).reduce((s, x) => s + x, 0) / T;
  const out = {};
  for (const t of teams) {
    const mine = gs.filter(g => g.home === t || g.away === t);
    const mov = mine.reduce((s, g) => s + (g.home === t ? 1 : -1) * (g.homePts - g.awayPts), 0) / mine.length;
    out[t] = { srs: r1(b[ix[t]] - c), mov: r1(mov), sos: r1(b[ix[t]] - c - mov), games: mine.length };
  }
  return { model: { kind: 'srs', teams: out, hca: fitHome ? r1(b[T]) : 0, nGames: gs.length }, reason: null };
}

// ---------------------------------------------------------------- 3. predictions

/**
 * Predicted home margin for any matchup from a ridge model.
 * @param {object} model fitRidgeRatings(...).model
 * @param {string} home @param {string} away
 * @param {object} [opts] { neutral:false, poss } poss overrides the pace forecast.
 * @returns {{margin:number, marginSe:number, sdPred:number, winProbHome:number, homePts:number, awayPts:number, total:number, poss:number}|{margin:null, reason:string}}
 */
export function predictMatchup(model, home, away, opts = {}) {
  if (!model || model.kind !== 'ridge') return { margin: null, reason: 'no ridge model' };
  const ix = model.ix, T = model.teamList.length, b = model.beta, C = model.cov;
  if (ix[home] == null || ix[away] == null) return { margin: null, reason: `no games for ${ix[home] == null ? home : away}` };
  const s = opts.neutral ? 0 : 1, H = ix[home], A = ix[away], MU = 2 * T, ETA = 2 * T + 1;
  const pp = model.paceBeta;
  const poss = opts.poss ?? (pp && pp.beta ? pp.beta[T] + pp.beta[H] + pp.beta[A] : model.leaguePace);
  // contrast vectors (per 100) for home and away offensive efficiency
  const cH = new Float64Array(b.length), cA = new Float64Array(b.length);
  cH[MU] = 1; cH[H] = 1; cH[T + A] = -1; cH[ETA] = s;
  cA[MU] = 1; cA[A] = 1; cA[T + H] = -1; cA[ETA] = -s;
  const dot = (c) => c.reduce((acc, v, j) => acc + v * b[j], 0);
  const quad = (c) => { let q = 0; for (let i = 0; i < c.length; i++) if (c[i]) for (let j = 0; j < c.length; j++) if (c[j]) q += c[i] * C[i][j] * c[j]; return q; };
  const eH = dot(cH), eA = dot(cA);
  const cM = cH.map((v, j) => v - cA[j]);
  const margin = (eH - eA) * poss / 100;
  const marginSe = Math.sqrt(Math.max(0, quad(cM))) * poss / 100;
  const sdPred = Math.sqrt(marginSe ** 2 + model.marginSd ** 2);
  return { margin: r1(margin), marginSe: r1(marginSe), sdPred: r1(sdPred), winProbHome: r1(normCdf(margin / sdPred), 4),
    homePts: r1(eH * poss / 100, 1), awayPts: r1(eA * poss / 100, 1), total: r1((eH + eA) * poss / 100, 1), poss: r1(poss, 1), reason: null };
}

/** SRS prediction: margin = r_home − r_away + h (0 if neutral). */
export function predictSRS(model, home, away, opts = {}) {
  if (!model || !model.teams[home] || !model.teams[away]) return { margin: null, reason: 'team not in SRS model' };
  return { margin: r1(model.teams[home].srs - model.teams[away].srs + (opts.neutral ? 0 : model.hca)) };
}

// ---------------------------------------------------------------- validation

function metrics(rows) {
  const n = rows.length; if (!n) return { n: 0, mae: null, rmse: null, accuracy: null, decided: 0 };
  let ae = 0, se = 0, hit = 0, dec = 0;
  for (const r of rows) {
    const e = r.pred - r.actual; ae += Math.abs(e); se += e * e;
    if (r.actual !== 0) { dec++; if ((r.pred >= 0) === (r.actual > 0)) hit++; } // pred 0 counts as home pick
  }
  return { n, mae: r1(ae / n), rmse: r1(Math.sqrt(se / n)), accuracy: dec ? r1(hit / dec, 3) : null, decided: dec };
}

/**
 * Leave-future-out (walk-forward): for each date D, fit on games dated < D only, predict games on D.
 * Models: ridge (default opts), ridge without recency, SRS, home-only baseline (fitted HCA), raw MOV difference.
 * @param {object[]} games
 * @param {object} [opts] ridge options + { minTrainGames: 20, warmGames: 5 }
 * @returns {{overall:object, warm:object, predictions:object[], dates:number}}
 */
export function leaveFutureOut(games, opts = {}) {
  const gs = (games || []).filter(g => g && g.home && g.away).slice().sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const minTrain = opts.minTrainGames ?? 20, warmN = opts.warmGames ?? 5;
  const dates = [...new Set(gs.map(g => g.date))];
  const preds = [];
  for (const D of dates) {
    const train = gs.filter(g => g.date < D); if (train.length < minTrain) continue;
    const test = gs.filter(g => g.date === D);
    const rm = fitRidgeRatings(train, { ...opts, asOf: D }).model;
    const rmFlat = fitRidgeRatings(train, { ...opts, asOf: D, halfLifeDays: Infinity }).model;
    const sm = fitSRS(train).model;
    const cnt = {}; for (const g of train) { cnt[g.home] = (cnt[g.home] || 0) + 1; cnt[g.away] = (cnt[g.away] || 0) + 1; }
    const mov = t => { const m = train.filter(g => g.home === t || g.away === t); return m.length ? m.reduce((s, g) => s + (g.home === t ? 1 : -1) * (g.homePts - g.awayPts), 0) / m.length : 0; };
    for (const g of test) {
      const actual = g.homePts - g.awayPts;
      const r = rm ? predictMatchup(rm, g.home, g.away, { neutral: g.neutral }) : { margin: null };
      const rf = rmFlat ? predictMatchup(rmFlat, g.home, g.away, { neutral: g.neutral }) : { margin: null };
      const s = sm ? predictSRS(sm, g.home, g.away, { neutral: g.neutral }) : { margin: null };
      const hca = sm ? (g.neutral ? 0 : sm.hca) : 0;
      preds.push({ date: D, home: g.home, away: g.away, actual, homeGames: cnt[g.home] || 0, awayGames: cnt[g.away] || 0,
        ridge: r.margin ?? hca, ridgeWp: r.winProbHome ?? null, ridgeFlat: rf.margin ?? hca, srs: s.margin ?? hca, homeOnly: hca, mov: r1(mov(g.home) - mov(g.away) + hca) });
    }
  }
  const summarise = rows => Object.fromEntries(['ridge', 'ridgeFlat', 'srs', 'homeOnly', 'mov'].map(k => [k, metrics(rows.map(p => ({ pred: p[k], actual: p.actual })))]));
  const warm = preds.filter(p => p.homeGames >= warmN && p.awayGames >= warmN);
  const brier = rows => { const q = rows.filter(p => p.ridgeWp != null && p.actual !== 0); return q.length ? r1(q.reduce((s, p) => s + (p.ridgeWp - (p.actual > 0 ? 1 : 0)) ** 2, 0) / q.length, 4) : null; };
  return { overall: { ...summarise(preds), ridgeBrier: brier(preds) }, warm: { ...summarise(warm), ridgeBrier: brier(warm) }, predictions: preds, dates: new Set(preds.map(p => p.date)).size };
}

// ---------------------------------------------------------------- convenience

/**
 * One-call entry for the snapshot: reconstruct, fit ridge + SRS as of `asOf` (default daily.date), optional
 * predictions for listed matchups.
 * @param {object} daily @param {object} [opts] { asOf, matchups:[{home,away,neutral}], ...ridge opts }
 */
export function teamRatingsV2(daily, opts = {}) {
  const asOf = opts.asOf || (daily && daily.date) || null;
  const rec = reconstructGames(daily, { ...opts, before: asOf || undefined });
  if (!rec.games.length) return { ratings: null, srs: null, matchups: [], diagnostics: rec.diagnostics, reason: rec.reason || 'no completed games' };
  const ridge = fitRidgeRatings(rec.games, { ...opts, asOf });
  const srs = fitSRS(rec.games);
  const matchups = (opts.matchups || []).map(m => ({ home: m.home, away: m.away, ...predictMatchup(ridge.model, m.home, m.away, m), srsMargin: predictSRS(srs.model, m.home, m.away, m).margin ?? null }));
  return { ratings: ridge.model, srs: srs.model, matchups, diagnostics: rec.diagnostics, nGames: rec.games.length, reason: ridge.reason || null,
    label: 'unbacktested beyond in-season leave-future-out; see docs/research/team-ratings-v2.md' };
}
