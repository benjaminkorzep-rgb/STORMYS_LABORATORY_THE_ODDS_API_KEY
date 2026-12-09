// Home-court advantage (module `home-court`).
//
// What it does
//   1. Reconstructs this season's game results from daily.json (player game
//      logs grouped by the row's own `team` field, summed and cross-checked
//      against the box totals carried on each row; team schedules fill gaps).
//   2. Fits ONE Gaussian linear model to home-perspective margins:
//         margin = r_home - r_away + h + δ_venue + a_venue·s(home,away) + ε
//      r = team strength, h = league HCA, δ = venue-specific HCA deviation,
//      a = altitude term (DEN, UTA only), s = elevation-gap scale in [0,1].
//      Every parameter has a Gaussian prior, so the fit is a ridge / MAP
//      solve whose posterior covariance is σ²(XᵀX + σ²P)⁻¹.
//        • "likelihood" fit: h has a flat prior  -> data-only ĥ and its SE.
//        • "posterior" fit: h ~ N(prior)        -> Bayesian blend.
//      δ is shrunk hard (prior SD 0.5 pt), altitude is a separate cited term.
//   3. Returns, per game, the HCA used, its components, and prior/posterior.
//
// Status: UNBACKTESTED. Priors are sourced (docs/research/home-court.md) or
// labelled UNVERIFIED. Nothing here is an "edge".
//
// Plain ES module, zero dependencies, deterministic, no platform APIs.

import { ARENAS } from '../context.js';

export const VERSION = '2.0.0-home-court';

/**
 * Published league-wide HCA by season (regular season, home perspective, points).
 * `rawMargin` = mean home-minus-away final score; `linesFit` / `scoresFit` =
 * one league HCA fitted jointly with team ratings to closing spreads / final
 * margins (Boyd's Bets). Seasons keyed by start year (2024 = 2024-25).
 * All are secondary analyses of NBA.com/ESPN data, read via search excerpts
 * on 2026-12-08; none re-derived here. See docs/research/home-court.md §2.
 */
export const LITERATURE_BY_SEASON = Object.freeze([
  { season: '2015-16', homeWinPct: 0.589, rawMargin: 2.7, linesFit: 2.6, scoresFit: 2.5 },
  { season: '2016-17', homeWinPct: 0.583, rawMargin: 3.1, linesFit: 2.9, scoresFit: 2.8 },
  { season: '2017-18', homeWinPct: 0.579, rawMargin: 2.1, linesFit: 2.5, scoresFit: 1.9 },
  { season: '2018-19', homeWinPct: 0.593, rawMargin: 2.7, linesFit: 2.6, scoresFit: 2.5 },
  { season: '2019-20', homeWinPct: 0.551, rawMargin: 2.1, linesFit: 2.5, scoresFit: 1.9, note: 'bubble games excluded/neutral' },
  { season: '2020-21', homeWinPct: 0.544, rawMargin: 1.0, linesFit: 1.2, scoresFit: 0.9, note: 'mostly empty arenas; Vertize +0.94' },
  { season: '2021-22', homeWinPct: 0.544, rawMargin: 1.7, linesFit: 2.3, scoresFit: 1.5 },
  { season: '2022-23', homeWinPct: 0.580, rawMargin: 2.5, linesFit: 2.2, scoresFit: 2.4 },
  { season: '2023-24', homeWinPct: 0.545, rawMargin: 2.2, linesFit: 2.1, scoresFit: 1.6 },
  { season: '2024-25', homeWinPct: 0.543, rawMargin: 1.6, linesFit: 1.9, scoresFit: 1.5 },
  { season: '2025-26', homeWinPct: 0.555, rawMargin: 1.8, linesFit: 1.9, scoresFit: 1.6, note: 'Vertize (NBA.com logs) 55.4%, +1.73' },
  { season: '2026-27*', homeWinPct: 0.512, rawMargin: 1.4, linesFit: 1.7, scoresFit: 0.9, note: 'in progress: NBAScope 293 g, Boyd 336 g; NOT used in the prior (overlaps our data)' },
]);

export const SOURCES = Object.freeze({
  nbascope: 'https://nbascope.com/analysis/home-court-advantage (homeWinPct, rawMargin)',
  boyd: 'https://www.boydsbets.com/nba-home-court-advantage/ (linesFit, scoresFit)',
  vertize: 'https://vertizesports.com/blog/nba-home-court-advantage (NBA.com logs; 2021-26 +1.96, 2020-21 +0.94)',
  mrbridge: 'https://mr-bridge.com/studies/nba-home-court-advantage-2026 (ESPN feed 2016-26; UTA/DEN home edge)',
  lopez2018: 'Lopez, Matthews & Baumer (2018) Ann. Appl. Stat. 12(4); arXiv:1701.05976 (venue-specific HA; DEN 66.1%, BKN 60%, league 62.0%)',
  pelechrinis2022: 'Pelechrinis (2022) arXiv:2210.13687 (Sagarin HCA 2.74 in 2015-19 vs 1.75 in 2020-22)',
  sportico2024: 'https://www.sportico.com/leagues/basketball/2024/denver-nuggets-home-court-advantage-1234777526 (DEN home-road net rtg 8.6 vs league 6.0 since 1999-00)',
  pelton2017: 'https://www.espn.co.uk/nba/story/_/id/19205183 (most team HCA differences attributable to randomness except DEN/UTA)',
  jurpress: 'https://jurpress.squarespace.com/s/Beware-in-Air-Altitudes-Infuence-on-NBA-Game-Outcomes.pdf (+0.2 pt per 1,000 ft elevation gap, 2010-11)',
});

/**
 * Priors. Each carries its basis; SDs that are judgment calls say so.
 */
export const PRIORS = Object.freeze({
  league: {
    mean: 1.8, sd: 0.5,
    basis: 'Last two completed seasons (2024-25, 2025-26): closing-line fits 1.9/1.9 (Boyd), raw margins 1.6-1.8 (NBAScope, Vertize 1.73), score fits 1.5/1.6 (Boyd). Mean = midpoint of market (1.9) and on-floor (~1.7) measures.',
    sdBasis: 'UNVERIFIED judgment: covers the 2021-26 season range 1.5–2.5 (ex 2020-21). Settle by walk-forward log-loss of the blended h on 2021-26 seasons.',
  },
  teamDelta: {
    mean: 0, sd: 0.5,
    basis: 'Lopez et al. 2018 venue effects: BKN 60% vs league 62% ≈ −17% of league HA ≈ −0.55 pt at the era HCA ~3.2; non-altitude venues mostly inside ±0.6. Pelton 2017: outside DEN/UTA, differences mostly noise.',
    sdBasis: 'UNVERIFIED prior (derived, not fitted). Settle: hierarchical fit of venue effects on 2016-26 ESPN game file (MrBridge/Kaggle) and compare τ.',
  },
  altitude: {
    DEN: { mean: 1.1, sd: 0.5, elevationFt: 5280,
      basis: 'Lopez 2018: DEN 66.1% vs 62.0% ≈ +36% of league HA ≈ +1.1 pt at era HCA; Sportico 2024: (8.6−6.0)/2 = +1.3 per 100 poss; Jurpress +0.2/1,000 ft → +1.06.' },
    UTA: { mean: 0.9, sd: 0.5, elevationFt: 4300,
      basis: 'Lopez 2018: UTA 2nd-best venue; MrBridge 2016-26: UTA home edge +18.2 pp (DEN +17.6, league ≈ +12.4); Jurpress +0.2/1,000 ft → +0.86.' },
    assumption: 'Altitude is physiological and NOT scaled down with the post-2020 crowd-driven HCA decline (UNVERIFIED; test: DEN/UTA venue excess in 2020-21 empty arenas vs 2016-19).',
    scaling: 's = clamp((elevHome − elevAway)/elevHome, 0, 1): full effect vs sea-level visitors, ~0 for UTA at DEN... (UNVERIFIED functional form).',
  },
  rating: { mean: 0, sd: 5.0, basis: 'UNVERIFIED ridge prior on team strength (pts vs average); NBA net ratings span roughly ±10.' },
  sigma: { value: 12.5, basis: 'v1 core/engine/sim.js MARGIN_SD (UNVERIFIED); used only when < 40 games.' },
});

const UTA_ALIASES = new Set(['UTA', 'UTAH']);
const canon = (a) => (a == null ? null : (UTA_ALIASES.has(String(a).toUpperCase()) ? 'UTA' : String(a).toUpperCase()));
const altKey = (a) => (canon(a) === 'DEN' ? 'DEN' : canon(a) === 'UTA' ? 'UTA' : null);
const elev = (a) => { const c = canon(a); const ar = ARENAS[c] || (c === 'UTA' ? ARENAS.UTAH : null); return ar && Number.isFinite(ar.alt) ? ar.alt : null; };
const r2 = (x) => (x == null || !Number.isFinite(x) ? null : (Math.round(x * 100) / 100) || 0);
const r3 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 1000) / 1000);

/**
 * Elevation-gap scale for the altitude term.
 * @param {string} home @param {string} away
 * @returns {number} 0..1 (0 when the home venue is not DEN/UTA)
 */
export function altitudeScale(home, away) {
  const k = altKey(home); if (!k) return 0;
  const eh = elev(home) ?? PRIORS.altitude[k].elevationFt;
  const ea = elev(away) ?? 0;
  return Math.max(0, Math.min(1, (eh - ea) / eh));
}

// ---------------------------------------------------------------- reconstruction

/**
 * Reconstruct this season's game results from daily.json.
 * Player log rows are grouped by their own (team, date) — a traded player's
 * row belongs to the team he played for. Per (team,date) the summed player
 * points are compared with the box total `teamPts` carried on the rows
 * (`verified` when equal). Both teams' rows and both teams' schedules are
 * merged per (date, home, away); disagreeing sources are flagged and the
 * game is kept only when a verified log source exists.
 * @param {object} daily daily.json
 * @param {{asOf?: string}} [opts] keep games strictly before asOf (YYYY-MM-DD); default daily.date
 * @returns {{games: Array<{date:string,home:string,away:string,homePts:number,awayPts:number,margin:number,neutral:boolean,sources:string[],verified:boolean}>, conflicts: object[], stats: object, reason: string|null}}
 */
export function reconstructGames(daily, opts = {}) {
  const out = { games: [], conflicts: [], stats: { logGroups: 0, logGroupsVerified: 0, scheduleRows: 0, keys: 0 }, reason: null };
  const teams = daily && daily.teams;
  if (!teams || typeof teams !== 'object' || !Object.keys(teams).length) { out.reason = 'daily.teams missing or empty'; return out; }
  const asOf = opts.asOf ?? daily.date ?? null;
  const cand = new Map(); // key -> [{homePts, awayPts, src, verified, neutral}]
  const push = (date, home, away, hp, ap, src, verified, neutral) => {
    if (!date || !home || !away || !Number.isFinite(hp) || !Number.isFinite(ap)) return;
    if (asOf && !(date < asOf)) return;
    const key = `${date}|${home}|${away}`;
    if (!cand.has(key)) cand.set(key, []);
    cand.get(key).push({ homePts: hp, awayPts: ap, src, verified, neutral: !!neutral });
  };

  // 1. summed player logs, grouped by row.team
  const groups = new Map();
  for (const [abbr, t] of Object.entries(teams)) {
    for (const p of (t && t.players) || []) {
      for (const l of (p && p.log) || []) {
        if (!l || !l.date) continue;
        const team = canon(l.team || abbr);
        const k = `${team}|${l.date}`;
        let g = groups.get(k);
        if (!g) { g = { team, date: l.date, sum: 0, n: 0, ids: new Set(), row: l }; groups.set(k, g); }
        const pid = p.id ?? p.name;
        if (g.ids.has(pid)) continue; // same player listed twice
        g.ids.add(pid); g.sum += Number(l.pts) || 0; g.n++;
      }
    }
  }
  for (const g of groups.values()) {
    out.stats.logGroups++;
    const l = g.row; const num = (v) => (v == null || v === "" ? NaN : Number(v)); const tp = num(l.teamPts), op = num(l.oppPts);
    const verified = Number.isFinite(tp) && g.sum === tp;
    if (verified) out.stats.logGroupsVerified++;
    const teamPts = Number.isFinite(tp) ? tp : (g.sum > 0 ? g.sum : NaN); // box total; sum is the cross-check / fallback
    if (!Number.isFinite(op) || !l.oppAbbr || typeof l.home !== 'boolean') continue;
    const opp = canon(l.oppAbbr);
    if (l.home) push(g.date, g.team, opp, teamPts, op, `logs:${g.team}`, verified, false);
    else push(g.date, opp, g.team, op, teamPts, `logs:${g.team}`, verified, false);
  }
  // 2. schedules
  for (const [abbr, t] of Object.entries(teams)) {
    const me = canon(abbr);
    for (const s of (t && t.schedule) || []) {
      if (!s || !Number.isFinite(s.pts) || !Number.isFinite(s.opp) || !s.oppAbbr) continue;
      out.stats.scheduleRows++;
      const opp = canon(s.oppAbbr); const venue = canon(s.venueTeam);
      const neutral = venue != null && venue !== me && venue !== opp;
      if (s.home) push(s.date, me, opp, s.pts, s.opp, `schedule:${me}`, false, neutral);
      else push(s.date, opp, me, s.opp, s.pts, `schedule:${me}`, false, neutral);
    }
  }
  // 3. merge
  const byDatePair = new Map(); // detect home/away flips between sources
  for (const [key, cs] of cand) {
    out.stats.keys++;
    const [date, home, away] = key.split('|');
    const pairKey = `${date}|${[home, away].sort().join('|')}`;
    if (!byDatePair.has(pairKey)) byDatePair.set(pairKey, []);
    byDatePair.get(pairKey).push({ key, date, home, away, cs });
  }
  for (const [pairKey, entries] of byDatePair) {
    const all = entries.flatMap(e => e.cs.map(c => ({ ...c, home: e.home, away: e.away })));
    const sig = (c) => `${c.home}|${c.away}|${c.homePts}|${c.awayPts}`;
    const distinct = new Set(all.map(sig));
    let pick = null;
    if (distinct.size === 1) pick = all[0];
    else {
      const ver = all.filter(c => c.verified); const verSig = new Set(ver.map(sig));
      if (verSig.size === 1) pick = ver[0];
      out.conflicts.push({ game: pairKey, versions: [...distinct], resolved: pick ? 'verified log source' : 'dropped', sources: all.map(c => c.src) });
    }
    if (!pick) continue;
    const agreeing = all.filter(c => sig(c) === sig(pick));
    out.games.push({
      date: entries[0].date, home: pick.home, away: pick.away, homePts: pick.homePts, awayPts: pick.awayPts,
      margin: pick.homePts - pick.awayPts, neutral: agreeing.some(c => c.neutral),
      sources: [...new Set(agreeing.map(c => c.src))].sort(), verified: agreeing.some(c => c.verified),
    });
  }
  out.games.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.home < b.home ? -1 : 1)));
  if (!out.games.length) out.reason = 'no complete game results found before asOf';
  return out;
}

// ---------------------------------------------------------------- linear algebra

function solveInverse(A) { // Gauss-Jordan with partial pivoting; returns inverse or null
  const n = A.length; const M = A.map((row, i) => [...row, ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))]);
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    const d = M[c][c]; for (let j = 0; j < 2 * n; j++) M[c][j] /= d;
    for (let r = 0; r < n; r++) if (r !== c && M[r][c] !== 0) { const f = M[r][c]; for (let j = 0; j < 2 * n; j++) M[r][j] -= f * M[c][j]; }
  }
  return M.map(row => row.slice(n));
}

/**
 * Gaussian MAP fit: minimise Σ(y − xβ)²/σ² + Σ_k (β_k − m_k)²/s_k² (s_k = Infinity -> flat).
 * @returns {{beta:number[], cov:number[][], rss:number, edf:number}|null}
 */
function gaussFit(rows, y, priorMean, priorSd, sigma) {
  const p = priorMean.length; const s2 = sigma * sigma;
  const A = Array.from({ length: p }, () => new Array(p).fill(0)); const b = new Array(p).fill(0);
  for (let g = 0; g < rows.length; g++) {
    const x = rows[g];
    for (const [i, xi] of x) { b[i] += xi * y[g] / s2; for (const [j, xj] of x) A[i][j] += xi * xj / s2; }
  }
  const XtX = A.map(r => r.map(v => v * s2));
  for (let k = 0; k < p; k++) if (Number.isFinite(priorSd[k])) { const prec = 1 / (priorSd[k] ** 2); A[k][k] += prec; b[k] += prec * priorMean[k]; }
  const cov = solveInverse(A); if (!cov) return null;
  const beta = cov.map(row => row.reduce((acc, v, j) => acc + v * b[j], 0));
  let rss = 0; for (let g = 0; g < rows.length; g++) { let f = 0; for (const [i, xi] of rows[g]) f += xi * beta[i]; rss += (y[g] - f) ** 2; }
  let edf = 0; for (let i = 0; i < p; i++) for (let j = 0; j < p; j++) edf += cov[i][j] * XtX[j][i] / s2; // tr((XᵀX/σ²+P)⁻¹ XᵀX/σ²)
  return { beta, cov, rss, edf };
}

// ---------------------------------------------------------------- model

/**
 * Normal-normal blend (closed form), reported alongside the joint fit for transparency.
 * @param {{mean:number,sd:number}} prior @param {{estimate:number,se:number}|null} lik
 */
export function blendNormal(prior, lik) {
  if (!lik || !Number.isFinite(lik.estimate) || !Number.isFinite(lik.se) || lik.se <= 0) return { mean: prior.mean, sd: prior.sd, weightOnData: 0 };
  const wp = 1 / prior.sd ** 2, wd = 1 / lik.se ** 2;
  return { mean: (prior.mean * wp + lik.estimate * wd) / (wp + wd), sd: Math.sqrt(1 / (wp + wd)), weightOnData: wd / (wp + wd) };
}

/**
 * Build the season home-court model from daily.json.
 * @param {object} daily
 * @param {{asOf?:string, priors?:object, minGames?:number}} [opts]
 * @returns {object} model (see docs/research/home-court.md §5); `reason` set when data are missing
 */
export function buildHomeCourtModel(daily, opts = {}) {
  const P = { ...PRIORS, ...(opts.priors || {}) };
  const minGames = opts.minGames ?? 10;
  const rec = reconstructGames(daily, opts);
  const games = rec.games.filter(g => !g.neutral);
  const base = {
    version: VERSION, status: 'unbacktested', asOf: opts.asOf ?? daily?.date ?? null,
    data: { gamesUsed: games.length, neutralExcluded: rec.games.length - games.length, conflicts: rec.conflicts.length, reconstruction: rec.stats },
    priors: P,
  };
  const priorOnly = (reason) => ({
    ...base, reason,
    league: { prior: { mean: P.league.mean, sd: P.league.sd }, likelihood: null, raw: null, posterior: { mean: P.league.mean, sd: P.league.sd, weightOnData: 0 }, blendCheck: null },
    teams: {}, altitude: Object.fromEntries(['DEN', 'UTA'].map(k => [k, { prior: { mean: P.altitude[k].mean, sd: P.altitude[k].sd }, posterior: { mean: P.altitude[k].mean, sd: P.altitude[k].sd }, nHomeGames: 0 }])),
    _idx: null, _cov: null,
  });
  if (rec.reason) return priorOnly(rec.reason);
  if (games.length < minGames) return priorOnly(`only ${games.length} non-neutral games (< ${minGames}); prior used`);

  // raw home margin (no strength adjustment)
  const ms = games.map(g => g.margin); const n = ms.length;
  const mean = ms.reduce((a, b) => a + b, 0) / n;
  const sdRaw = Math.sqrt(ms.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, n - 1));
  const raw = { estimate: r3(mean), se: r3(sdRaw / Math.sqrt(n)), sd: r2(sdRaw), n, homeWinPct: r3(games.filter(g => g.margin > 0).length / n) };

  // design: [h, altDEN, altUTA, r_team..., δ_team...]
  const teams = [...new Set(games.flatMap(g => [g.home, g.away]))].sort();
  const iH = 0, iAlt = { DEN: 1, UTA: 2 }, iR = {}, iD = {};
  teams.forEach((t, k) => { iR[t] = 3 + k; iD[t] = 3 + teams.length + k; });
  const p = 3 + 2 * teams.length;
  const rows = games.map(g => {
    const x = [[iH, 1], [iR[g.home], 1], [iR[g.away], -1], [iD[g.home], 1]];
    const ak = altKey(g.home); const s = altitudeScale(g.home, g.away);
    if (ak && s > 0) x.push([iAlt[ak], s]);
    return x;
  });
  const priorMean = new Array(p).fill(0), priorSd = new Array(p).fill(Infinity);
  priorMean[iAlt.DEN] = P.altitude.DEN.mean; priorSd[iAlt.DEN] = P.altitude.DEN.sd;
  priorMean[iAlt.UTA] = P.altitude.UTA.mean; priorSd[iAlt.UTA] = P.altitude.UTA.sd;
  for (const t of teams) { priorSd[iR[t]] = P.rating.sd; priorSd[iD[t]] = P.teamDelta.sd; }

  // σ: residual SD from a flat-h fit at the prior σ, iterated once
  let sigma = P.sigma.value; let sigmaSource = 'prior';
  const fitLik0 = gaussFit(rows, ms, priorMean, priorSd, sigma);
  if (fitLik0 && n >= 40) { const s = Math.sqrt(fitLik0.rss / Math.max(1, n - fitLik0.edf)); if (Number.isFinite(s) && s > 5) { sigma = s; sigmaSource = 'residual'; } }
  const fitLik = gaussFit(rows, ms, priorMean, priorSd, sigma);
  const pm2 = [...priorMean], ps2 = [...priorSd]; pm2[iH] = P.league.mean; ps2[iH] = P.league.sd;
  const fitPost = gaussFit(rows, ms, pm2, ps2, sigma);
  if (!fitLik || !fitPost) return priorOnly('linear solve failed (singular design)');

  const likelihood = { estimate: r3(fitLik.beta[iH]), se: r3(Math.sqrt(fitLik.cov[iH][iH])), n, sigma: r2(sigma), sigmaSource, method: 'strength-adjusted (ridge team ratings, shrunk venue δ, altitude priors), flat prior on h' };
  const posterior = { mean: r3(fitPost.beta[iH]), sd: r3(Math.sqrt(fitPost.cov[iH][iH])) };
  posterior.weightOnData = r3(1 - (posterior.sd ** 2) / (P.league.sd ** 2));
  const blendCheck = blendNormal(P.league, { estimate: fitLik.beta[iH], se: Math.sqrt(fitLik.cov[iH][iH]) });

  const homeCount = {}, roadCount = {}, homeAdj = {};
  games.forEach((g, k) => {
    homeCount[g.home] = (homeCount[g.home] || 0) + 1; roadCount[g.away] = (roadCount[g.away] || 0) + 1;
    let f = 0; for (const [i, xi] of rows[k]) if (i !== iD[g.home]) f += xi * fitPost.beta[i];
    (homeAdj[g.home] = homeAdj[g.home] || []).push(g.margin - f);
  });
  const teamOut = {};
  for (const t of teams) {
    const d = iD[t]; const sd = Math.sqrt(fitPost.cov[d][d]); const nh = homeCount[t] || 0;
    const resid = homeAdj[t] ? homeAdj[t].reduce((a, b) => a + b, 0) / homeAdj[t].length : null;
    teamOut[t] = {
      nHome: nh, nRoad: roadCount[t] || 0,
      rawResidual: r2(resid), rawResidualSe: nh ? r2(sigma / Math.sqrt(nh)) : null,
      prior: { mean: 0, sd: P.teamDelta.sd },
      posterior: { mean: r3(fitPost.beta[d]), sd: r3(sd) },
      shrinkage: r3((sd ** 2) / (P.teamDelta.sd ** 2)), // 1 = all prior, 0 = all data
      rating: r2(fitPost.beta[iR[t]]),
    };
  }
  const altitude = {};
  for (const k of ['DEN', 'UTA']) {
    const i = iAlt[k];
    altitude[k] = { prior: { mean: P.altitude[k].mean, sd: P.altitude[k].sd }, posterior: { mean: r3(fitPost.beta[i]), sd: r3(Math.sqrt(fitPost.cov[i][i])) }, nHomeGames: homeCount[k] || 0, basis: P.altitude[k].basis };
  }
  return {
    ...base, reason: null,
    league: { prior: { mean: P.league.mean, sd: P.league.sd }, likelihood, raw, posterior, blendCheck: { mean: r3(blendCheck.mean), sd: r3(blendCheck.sd), weightOnData: r3(blendCheck.weightOnData) } },
    teams: teamOut, altitude,
    _idx: { iH, iAlt, iD }, _cov: fitPost.cov,
  };
}

/**
 * HCA used for one game (home perspective, points), with components and prior/posterior.
 * @param {object} model from buildHomeCourtModel
 * @param {{home:string, away:string, neutral?:boolean}} game
 * @returns {object|{hca:null, reason:string}}
 */
export function hcaForGame(model, game) {
  if (!model || !model.league) return { hca: null, reason: 'model missing' };
  if (!game || !game.home || !game.away) return { hca: null, reason: 'game.home/game.away missing' };
  const home = canon(game.home), away = canon(game.away);
  if (game.neutral) {
    return { home, away, neutral: true, hca: 0, sd: 0, components: { league: 0, team: 0, altitude: 0 }, note: 'neutral site: all home terms removed', status: model.status };
  }
  const P = model.priors;
  const L = model.league.posterior;
  const tm = model.teams[home];
  const team = tm ? tm.posterior : { mean: 0, sd: P.teamDelta.sd };
  const ak = altKey(home); const s = ak ? altitudeScale(home, away) : 0;
  const alt = ak ? model.altitude[ak].posterior : { mean: 0, sd: 0 };
  const altEff = s * alt.mean;
  const hca = L.mean + team.mean + altEff;
  // variance with covariances when all terms are in the fitted model
  let v = L.sd ** 2 + team.sd ** 2 + (s * alt.sd) ** 2;
  const C = model._cov, ix = model._idx;
  if (C && ix && tm) {
    const terms = [[ix.iH, 1], [ix.iD[home], 1]]; if (ak && s > 0) terms.push([ix.iAlt[ak], s]);
    v = 0; for (const [i, a] of terms) for (const [j, b] of terms) v += a * b * C[i][j];
  }
  return {
    home, away, neutral: false,
    hca: r2(hca), sd: r2(Math.sqrt(Math.max(0, v))),
    components: { league: r2(L.mean), team: r2(team.mean), altitude: r2(altEff) },
    league: { prior: model.league.prior, likelihood: model.league.likelihood, posterior: L },
    team: { abbr: home, prior: { mean: 0, sd: P.teamDelta.sd }, posterior: team, shrinkage: tm ? tm.shrinkage : 1, nHome: tm ? tm.nHome : 0, inData: !!tm },
    altitude: ak ? { venue: ak, scale: r3(s), elevationHome: elev(home), elevationAway: elev(away), prior: model.altitude[ak].prior, posterior: alt, effect: r2(altEff) } : null,
    status: model.status, reason: model.reason,
  };
}

/**
 * Convenience: model + per-game rows for a slate.
 * @param {object} daily @param {Array<{home:string,away:string,neutral?:boolean,id?:string}>} slate @param {object} [opts]
 */
export function homeCourtForSlate(daily, slate, opts = {}) {
  const model = buildHomeCourtModel(daily, opts);
  const games = (slate || []).map(g => ({ id: g.id ?? null, ...hcaForGame(model, g) }));
  const { _cov, _idx, ...pub } = model;
  return { model: pub, games };
}
