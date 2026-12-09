// v2 shooting module: stabilization points, empirical-Bayes beta-binomial shooting estimates,
// team "3P luck", per-game expected 3PM with uncertainty, and a split-half reliability validator.
// Pure ES module, zero dependencies, deterministic. UNBACKTESTED: nothing here is an "edge".
// Research + sources: docs/research/shooting.md

/** Published padding numbers ("stabilization points": attempts of league-average performance to add;
 *  under a beta-binomial model this is the prior concentration K, and reliability(n) = n/(n+K) = 0.5 at n = K). */
export const SOURCES = {
  darko2026: 'https://www.darko.app/research/stabilization-rates-and-the-padding-approach (Medvedovsky, updated 2026-11-17, seasons 2000-01..2025-26)',
  kmedved2020: 'https://kmedved.com/2020/08/06/nba-stabilization-rates-and-the-padding-approach (Medvedovsky 2020)',
  blackport2014: 'https://fansided.com/2014/08/29/long-take-three-point-shooting-stabilize/ (Blackport 2014, KR-21 = 0.7 at ~750 3PA)',
  narsu2017: 'https://fansided.com/2017/12/21/nylon-calculus-team-stats-noise-stabilization-thunder (Narsu 2017, team R^2>0.5 games)',
};

export const PLAYER_PADDING = {
  fg3: { k: 263, unit: '3PA', source: SOURCES.darko2026, note: '242 in the 2020 original; Blackport 750 3PA at KR-21 0.7 implies K~321 (750*0.3/0.7)' },
  ft: { k: 26, unit: 'FTA', source: SOURCES.darko2026 },
  fg2: { k: 128, unit: '2PA', source: SOURCES.darko2026, note: '150 in 2020; ~80 on recent seasons per DARKO update' },
  fg: { k: 92, unit: 'FGA', source: SOURCES.darko2026 },
  ts: { k: null, unit: 'TSA', source: 'UNVERIFIED prior: no published TS% padding found; fitted from fixtures (fitBetaBinomial) — settle with reliabilityCurve on multi-season logs' },
};
export const TEAM_PADDING = {
  fg3: { k: 1711, unit: '3PA', source: SOURCES.darko2026 },
  oppFg3: { k: 9010, unit: 'opp 3PA', source: SOURCES.darko2026, note: '~3 seasons of attempts; Narsu: 33 games to R^2 0.5, slowest team stat' },
  ft: { k: 473, unit: 'FTA', source: SOURCES.darko2026 },
  fg2: { k: 1705, unit: '2PA', source: SOURCES.darko2026 },
  oppFg2: { k: 1786, unit: 'opp 2PA', source: SOURCES.darko2026 },
};
/** 3PA-per-100-possessions padding (38 poss, DARKO 2026) converted to minutes at 99.8 poss/48 (DARKO league pace) => 18.3 min. */
export const FG3A_RATE_PAD_MIN = 38 / (99.8 / 48);
/** UNVERIFIED priors (settle with splitHalfValidation 'posRole' vs 'pos' RMSE on multi-season data). */
export const ROLE_TIERS = { nonShooter: 1.5, volume: 5 };          // 3PA per 36 minutes cutoffs
export const ROLE_POOL_K = 400;                                    // attempts shrinking role-bucket mean toward position mean
export const MIN_SD_FRAC = 0.2;                                     // minutes sd as fraction of projected minutes, when unknown

const STATS = ['fg3', 'ft', 'fg2', 'ts'];
const r4 = x => (x == null || !isFinite(x) ? null : Math.round(x * 1e4) / 1e4);

// ---------- special functions ----------
function lgamma(x) {
  const g = 7, c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (x < 0.5) return Math.log(Math.PI / Math.abs(Math.sin(Math.PI * x))) - lgamma(1 - x);
  x -= 1; let a = c[0]; const t = x + g + 0.5;
  for (let i = 1; i < 9; i++) a += c[i] / (x + i);
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}
const lbeta = (a, b) => lgamma(a) + lgamma(b) - lgamma(a + b);
function betacf(a, b, x) {
  let c = 1, d = 1 - (a + b) * x / (a + 1); d = 1 / (Math.abs(d) < 1e-30 ? 1e-30 : d); let h = d;
  for (let m = 1; m <= 300; m++) {
    const m2 = 2 * m; let aa = m * (b - m) * x / ((a + m2 - 1) * (a + m2));
    d = 1 + aa * d; d = 1 / (Math.abs(d) < 1e-30 ? 1e-30 : d); c = 1 + aa / c; if (Math.abs(c) < 1e-30) c = 1e-30; h *= d * c;
    aa = -(a + m) * (a + b + m) * x / ((a + m2) * (a + m2 + 1));
    d = 1 + aa * d; d = 1 / (Math.abs(d) < 1e-30 ? 1e-30 : d); c = 1 + aa / c; if (Math.abs(c) < 1e-30) c = 1e-30;
    const del = d * c; h *= del; if (Math.abs(del - 1) < 1e-12) break;
  }
  return h;
}
/** Regularized incomplete beta I_x(a,b). */
export function betaCdf(x, a, b) {
  if (x <= 0) return 0; if (x >= 1) return 1;
  const bt = Math.exp(a * Math.log(x) + b * Math.log(1 - x) - lbeta(a, b));
  return x < (a + 1) / (a + b + 2) ? bt * betacf(a, b, x) / a : 1 - bt * betacf(b, a, 1 - x) / b;
}
/** Beta quantile by bisection (deterministic, 60 iterations). */
export function betaQuantile(p, a, b) {
  let lo = 0, hi = 1;
  for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (betaCdf(m, a, b) < p) lo = m; else hi = m; }
  return (lo + hi) / 2;
}
/** Beta-binomial pmf P(K=k | n, a, b). */
export function betaBinomPmf(k, n, a, b) {
  if (k < 0 || k > n) return 0;
  return Math.exp(lgamma(n + 1) - lgamma(k + 1) - lgamma(n - k + 1) + lbeta(k + a, n - k + b) - lbeta(a, b));
}

// ---------- totals ----------
/** Sum a game log (optionally only games before `before` / within `filter`). */
export function aggregateLog(log = [], { before = null, filter = null } = {}) {
  const t = { games: 0, min: 0, pts: 0, fgm: 0, fga: 0, fg3m: 0, fg3a: 0, ftm: 0, fta: 0 };
  for (const l of log || []) {
    if (!l || !(l.min > 0)) continue;
    if (before && l.date >= before) continue;
    if (filter && !filter(l)) continue;
    t.games++; for (const k of ['min', 'pts', 'fgm', 'fga', 'fg3m', 'fg3a', 'ftm', 'fta']) t[k] += +l[k] || 0;
  }
  t.fg2m = t.fgm - t.fg3m; t.fg2a = t.fga - t.fg3a; t.tsa = t.fga + 0.44 * t.fta;
  return t;
}
/** makes/attempts for a stat from totals. TS: "makes" = PTS/2 over TSA (pseudo-binomial). */
export function statPair(t, stat) {
  switch (stat) {
    case 'fg3': return { m: t.fg3m, a: t.fg3a };
    case 'ft': return { m: t.ftm, a: t.fta };
    case 'fg2': return { m: t.fg2m, a: t.fg2a };
    case 'fg': return { m: t.fgm, a: t.fga };
    case 'ts': return { m: t.pts / 2, a: t.tsa };
    default: return { m: 0, a: 0 };
  }
}
/** Role bucket from 3PA per 36 minutes (UNVERIFIED cutoffs ROLE_TIERS). */
export function roleOf(t) {
  if (!t || !(t.min > 0)) return 'unknown';
  const r = 36 * t.fg3a / t.min;
  return r < ROLE_TIERS.nonShooter ? 'nonShooter' : r < ROLE_TIERS.volume ? 'role' : 'volume';
}
const posOf = p => (['G', 'F', 'C'].includes(p?.pos) ? p.pos : 'F');
const allPlayers = daily => Object.values(daily?.teams || {}).flatMap(T => (T.players || []).map(p => ({ ...p, teamAbbr: T.abbr })));

// ---------- prior fitting ----------
/**
 * Method-of-moments beta-binomial fit across units. Returns mean, between-unit variance tau2 and K = mu(1-mu)/tau2 - 1.
 * @param {{m:number,a:number}[]} rows
 */
export function fitBetaBinomial(rows) {
  const R = (rows || []).filter(r => r && r.a > 0);
  if (R.length < 5) return { mean: null, tau2: null, k: null, n: R.length, reason: 'fewer than 5 units with attempts' };
  const N = R.reduce((s, r) => s + r.a, 0), M = R.reduce((s, r) => s + r.m, 0), mu = M / N;
  const ss = R.reduce((s, r) => s + r.a * (r.m / r.a - mu) ** 2, 0);
  const denom = N - R.reduce((s, r) => s + r.a * r.a, 0) / N;
  const tau2 = (ss - (R.length - 1) * mu * (1 - mu)) / denom;
  if (!(tau2 > 0)) return { mean: mu, tau2: 0, k: null, n: R.length, reason: 'no between-unit variance detectable above binomial noise' };
  return { mean: mu, tau2, k: mu * (1 - mu) / tau2 - 1, n: R.length, reason: null };
}

/**
 * Fit league / position / position×role prior means from the fixtures (players with min>0 games before `asOf`).
 * K defaults to published padding; `fitted` holds the fixture MoM K for comparison.
 * @param {object} daily daily.json shape
 * @param {{asOf?:string, logFilter?:Function}} [opts]
 */
export function fitPriors(daily, { asOf = null, logFilter = null } = {}) {
  const players = allPlayers(daily);
  if (!players.length) return { league: null, reason: 'no players in daily' };
  const acc = {}, rows = Object.fromEntries(STATS.map(s => [s, []]));
  const add = (key, stat, m, a) => { const o = (acc[key] ||= {}); const s = (o[stat] ||= { m: 0, a: 0 }); s.m += m; s.a += a; };
  let minSum = 0, f3aSum = 0; const posRate = {};
  for (const p of players) {
    const t = aggregateLog(p.log, { before: asOf, filter: logFilter }); if (!t.games) continue;
    const pos = posOf(p), role = roleOf(t);
    for (const s of STATS) { const { m, a } = statPair(t, s); if (!(a > 0)) continue; add('league', s, m, a); add(pos, s, m, a); if (s === 'fg3') add(pos + '|' + role, s, m, a); rows[s].push({ m, a }); }
    minSum += t.min; f3aSum += t.fg3a; const pr = (posRate[pos] ||= { m: 0, a: 0 }); pr.m += t.fg3a; pr.a += t.min;
  }
  if (!acc.league) return { league: null, reason: 'no attempts in logs' };
  const mean = o => (o && o.a > 0 ? o.m / o.a : null);
  const league = Object.fromEntries(STATS.map(s => [s, { mean: r4(mean(acc.league[s])), att: Math.round(acc.league[s]?.a || 0) }]));
  const byPos = {};
  for (const pos of ['G', 'F', 'C']) byPos[pos] = Object.fromEntries(STATS.map(s => {
    const o = acc[pos]?.[s]; const lg = league[s].mean;
    // shrink position mean toward league with K = 1 player's padding to avoid tiny-C noise
    const k = PLAYER_PADDING[s].k || 100; const mu = o ? (o.m + k * lg) / (o.a + k) : lg;
    return [s, { mean: r4(mu), att: Math.round(o?.a || 0) }];
  }));
  const byPosRole = {};
  for (const pos of ['G', 'F', 'C']) for (const role of ['nonShooter', 'role', 'volume']) {
    const o = acc[pos + '|' + role]?.fg3; const base = byPos[pos].fg3.mean;
    byPosRole[pos + '|' + role] = { mean: r4(o ? (o.m + ROLE_POOL_K * base) / (o.a + ROLE_POOL_K) : base), att: Math.round(o?.a || 0) };
  }
  const fitted = Object.fromEntries(STATS.map(s => { const f = fitBetaBinomial(rows[s]); return [s, { k: f.k == null ? null : Math.round(f.k), units: f.n, reason: f.reason }]; }));
  const k = Object.fromEntries(STATS.map(s => [s, PLAYER_PADDING[s].k ?? fitted[s].k ?? 200]));
  return { league, byPos, byPosRole, k, kSource: Object.fromEntries(STATS.map(s => [s, PLAYER_PADDING[s].k ? 'published' : fitted[s].k ? 'fixture-fit (UNVERIFIED)' : 'fallback 200 (UNVERIFIED)'])),
    fitted, fg3aPerMin: { league: r4(f3aSum / minSum), byPos: Object.fromEntries(Object.entries(posRate).map(([k2, v]) => [k2, r4(v.m / v.a)])) }, asOf, reason: null };
}

// ---------- estimates ----------
/**
 * Beta posterior from makes/attempts and a prior mean + concentration K (= padding attempts).
 * @returns {{mean,sd,ci90:[number,number],a,b,weight,raw,att}}
 */
export function betaPosterior(m, a, priorMean, k) {
  if (priorMean == null || !(k > 0)) return null;
  const mm = Math.max(0, +m || 0), aa = Math.max(mm, +a || 0);
  const A = priorMean * k + mm, B = (1 - priorMean) * k + (aa - mm), mean = A / (A + B);
  return { mean: r4(mean), sd: r4(Math.sqrt(A * B / ((A + B) ** 2 * (A + B + 1)))), ci90: [r4(betaQuantile(0.05, A, B)), r4(betaQuantile(0.95, A, B))],
    a: A, b: B, weight: r4(aa / (aa + k)), raw: aa > 0 ? r4(mm / aa) : null, att: Math.round(aa * 10) / 10, prior: r4(priorMean), k };
}

/**
 * Empirical-Bayes shooting profile for one player.
 * @param {object} player daily.json player ({id,name,pos,log})
 * @param {object} priors fitPriors() output
 * @param {{asOf?:string, useRole?:boolean, logFilter?:Function}} [opts]
 */
export function playerShooting(player, priors, { asOf = null, useRole = true, logFilter = null } = {}) {
  if (!player) return { value: null, reason: 'no player' };
  if (!priors?.league) return { value: null, reason: 'no priors' };
  const t = aggregateLog(player.log, { before: asOf, filter: logFilter });
  const pos = posOf(player), role = roleOf(t);
  const out = { id: player.id, name: player.name, pos, role, games: t.games, min: t.min, reason: t.games ? null : 'no games with minutes (prior only)' };
  for (const s of STATS) {
    const { m, a } = statPair(t, s);
    const prior = s === 'fg3' && useRole && priors.byPosRole[pos + '|' + role] ? priors.byPosRole[pos + '|' + role].mean : priors.byPos[pos][s].mean;
    out[s] = betaPosterior(m, a, prior, priors.k[s]);
  }
  // composite TS% from shrunk components at the player's observed attempt mix (prior mix if no attempts)
  if (t.tsa > 0) {
    const pts = 2 * out.fg2.mean * t.fg2a + 3 * out.fg3.mean * t.fg3a + out.ft.mean * t.fta;
    out.tsComposite = r4(pts / (2 * t.tsa));
  } else out.tsComposite = null;
  const rp = priors.fg3aPerMin.byPos[pos] ?? priors.fg3aPerMin.league;
  out.fg3aPerMin = r4((t.fg3a + FG3A_RATE_PAD_MIN * rp) / (t.min + FG3A_RATE_PAD_MIN));
  out.fg3aPerMinRaw = t.min > 0 ? r4(t.fg3a / t.min) : null;
  return out;
}

// ---------- per-game expected 3PM ----------
/**
 * Distribution of made threes in one game: 3PA ~ negative binomial (Poisson rate×minutes, gamma-mixed by minutes
 * uncertainty) and 3PM|3PA ~ BetaBinomial(3PA, a, b). Moments are exact under independence of 3PA and p.
 * @param {{a:number,b:number}} post 3P% beta posterior
 * @param {number} rate 3PA per minute
 * @param {number} minutes projected minutes
 * @param {{minutesSd?:number, lines?:number[]}} [opts]
 */
export function expected3PM(post, rate, minutes, { minutesSd = null, lines = [0.5, 1.5, 2.5, 3.5] } = {}) {
  if (!post || !(rate >= 0) || !(minutes >= 0)) return { value: null, reason: 'missing posterior, rate or minutes' };
  const mu = rate * minutes, msd = minutesSd ?? MIN_SD_FRAC * minutes;
  const varA = mu + (rate * msd) ** 2;                     // Poisson + minutes uncertainty
  const { a, b } = post, p = a / (a + b), ep2 = p * p + a * b / ((a + b) ** 2 * (a + b + 1));
  const mean = mu * p, eA2 = varA + mu * mu;
  const variance = mu * (p - ep2) + eA2 * ep2 - mu * mu * p * p;
  // pmf over A (NB or Poisson), then mixture of beta-binomials
  const maxA = Math.max(5, Math.ceil(mu + 8 * Math.sqrt(varA) + 5));
  const pA = []; let s = 0;
  if (varA > mu * 1.0001 && mu > 0) {
    const r = mu * mu / (varA - mu), q = r / (r + mu);
    for (let k = 0; k <= maxA; k++) { const v = Math.exp(lgamma(k + r) - lgamma(r) - lgamma(k + 1) + r * Math.log(q) + k * Math.log(1 - q)); pA.push(v); s += v; }
  } else for (let k = 0; k <= maxA; k++) { const v = mu > 0 ? Math.exp(-mu + k * Math.log(mu) - lgamma(k + 1)) : (k === 0 ? 1 : 0); pA.push(v); s += v; }
  const pmf = new Array(maxA + 1).fill(0);
  pA.forEach((w, n) => { if (w / s < 1e-10) return; for (let k = 0; k <= n; k++) pmf[k] += (w / s) * betaBinomPmf(k, n, a, b); });
  const cdf = []; let c = 0; for (const v of pmf) { c += v; cdf.push(c); }
  const q = pp => cdf.findIndex(v => v >= pp);
  return { mean: r4(mean), sd: r4(Math.sqrt(Math.max(0, variance))), exp3PA: r4(mu), p10: q(0.1), p50: q(0.5), p90: q(0.9),
    pOver: Object.fromEntries(lines.map(L => [String(L), r4(1 - (cdf[Math.floor(L)] ?? 1))])), pmf: pmf.slice(0, 11).map(r4), reason: null };
}

/** Recent mean minutes (last n games with minutes). */
export function recentMinutes(player, n = 5, asOf = null) {
  const g = (player?.log || []).filter(l => l.min > 0 && (!asOf || l.date < asOf)).sort((x, y) => (x.date < y.date ? 1 : -1)).slice(0, n);
  return g.length ? g.reduce((s, l) => s + l.min, 0) / g.length : null;
}

/** Per-player per-game 3PM projection. opts.minutes overrides the recent-minutes fallback (integrator: pass v1 minutes engine output). */
export function playerGame3PM(player, priors, { minutes = null, minutesSd = null, asOf = null } = {}) {
  const sh = playerShooting(player, priors, { asOf });
  if (!sh.fg3) return { value: null, reason: sh.reason || 'no estimate' };
  const min = minutes ?? recentMinutes(player, 5, asOf);
  if (min == null) return { value: null, reason: 'no minutes projection and no recent minutes' };
  return { id: player.id, name: player.name, minutes: r4(min), fg3pct: sh.fg3.mean, fg3pctCi90: sh.fg3.ci90, fg3aPerMin: sh.fg3aPerMin, ...expected3PM(sh.fg3, sh.fg3aPerMin, min, { minutesSd }) };
}

// ---------- team luck ----------
/**
 * Per-team-game totals built from player logs: own (l.team) and opponent (players whose oppAbbr is the team).
 * A side counts as complete when summed player points are within max(3, 3%) of the schedule score (fixtures only hold
 * current rosters of the teams present, so many opponent sides are incomplete and are excluded, never imputed).
 */
export function buildTeamGames(daily) {
  const idx = {};
  for (const p of allPlayers(daily)) for (const l of p.log || []) {
    if (!(l.min > 0)) continue;
    const own = (idx[l.team + '|' + l.date] ||= { own: [], opp: [] }); own.own.push({ ...l, pid: p.id });
    const op = (idx[l.oppAbbr + '|' + l.date] ||= { own: [], opp: [] }); op.opp.push({ ...l, pid: p.id });
  }
  const out = {};
  for (const T of Object.values(daily?.teams || {})) {
    out[T.abbr] = (T.schedule || []).filter(g => g.pts != null && g.opp != null).map(g => {
      const e = idx[T.abbr + '|' + g.date] || { own: [], opp: [] };
      const sum = (arr, k) => arr.reduce((s, l) => s + (+l[k] || 0), 0);
      const tol = x => Math.max(3, 0.03 * x);
      return { date: g.date, oppAbbr: g.oppAbbr, pts: g.pts, oppPts: g.opp,
        own: { lines: e.own, complete: Math.abs(sum(e.own, 'pts') - g.pts) <= tol(g.pts), fg3m: sum(e.own, 'fg3m'), fg3a: sum(e.own, 'fg3a') },
        opp: { lines: e.opp, complete: Math.abs(sum(e.opp, 'pts') - g.opp) <= tol(g.opp), fg3m: sum(e.opp, 'fg3m'), fg3a: sum(e.opp, 'fg3a') } };
    });
  }
  return out;
}

/**
 * Team 3P luck. oppLuck = actual opp 3P% − expected (positive = defense unlucky). Two expectations:
 * league (regressed, K=9010 opp 3PA) and shooter-adjusted (each opponent shooter's EB 3P% × his 3PA vs this team).
 * pointsPerGame = luck × opp3PA/g × 3; regressionPtsPerGame = (projected − actual) × opp3PA/g × 3 (expected change
 * in opponent points from threes if future opp 3P% follows the regressed estimate).
 */
export function teamThreeLuck(daily, abbr, priors, { teamGames = null, asOf = null } = {}) {
  if (!daily?.teams?.[abbr]) return { value: null, reason: `team ${abbr} not in daily` };
  if (!priors?.league) return { value: null, reason: 'no priors' };
  const tg = (teamGames || buildTeamGames(daily))[abbr] || [];
  const played = tg.filter(g => !asOf || g.date < asOf);
  const lg = priors.league.fg3.mean;
  const byId = Object.fromEntries(allPlayers(daily).map(p => [p.id, p]));
  const shCache = {};
  const est = pid => (shCache[pid] ??= byId[pid] ? playerShooting(byId[pid], priors, { asOf }).fg3?.mean ?? lg : lg);
  const side = (key, k) => {
    const gs = played.filter(g => g[key].complete && g[key].fg3a > 0);
    if (!gs.length) return { games: 0, gamesPlayed: played.length, reason: 'no complete games for this side in fixtures' };
    const M = gs.reduce((s, g) => s + g[key].fg3m, 0), A = gs.reduce((s, g) => s + g[key].fg3a, 0);
    const expM = gs.reduce((s, g) => s + g[key].lines.reduce((t, l) => t + (l.fg3a > 0 ? est(l.pid) * l.fg3a : 0), 0), 0);
    const actual = M / A, perG = A / gs.length, post = betaPosterior(M, A, lg, k);
    const expShooter = expM / A;
    return { games: gs.length, gamesPlayed: played.length, coverage: r4(gs.length / played.length), fg3m: M, fg3a: A, fg3aPerGame: r4(perG),
      actual: r4(actual), expectedLeague: lg, expectedShooterAdj: r4(expShooter), projected: post.mean, projectedCi90: post.ci90,
      luckVsLeague: r4(actual - lg), luckVsShooters: r4(actual - expShooter),
      pointsPerGameVsShooters: r4((actual - expShooter) * perG * 3), regressionPtsPerGame: r4((post.mean - actual) * perG * 3), k, reason: null };
  };
  return { team: abbr, defense: side('opp', TEAM_PADDING.oppFg3.k), offense: side('own', TEAM_PADDING.fg3.k),
    note: 'defense.luck>0 = opponents hit more 3s than expected (defense unlucky); offense.luck>0 = team hot', reason: null };
}

/**
 * Game-level shooting block for analyzeGame: team luck for both sides + per-player expected 3PM for rotation players.
 * @param {object} daily
 * @param {string} homeAbbr
 * @param {string} awayAbbr
 * @param {{minutes?:Object<string,number>, priors?:object, asOf?:string, minMinutes?:number}} [opts]
 */
export function shootingForGame(daily, homeAbbr, awayAbbr, { minutes = {}, priors = null, asOf = null, minMinutes = 10 } = {}) {
  const pr = priors || fitPriors(daily, { asOf });
  if (!pr.league) return { value: null, reason: pr.reason };
  const teamGames = buildTeamGames(daily);
  const team = abbr => {
    const T = daily?.teams?.[abbr]; if (!T) return { team: abbr, value: null, reason: `team ${abbr} not in daily` };
    const players = (T.players || []).map(p => playerGame3PM(p, pr, { minutes: minutes[p.id] ?? null, asOf }))
      .filter(x => x.mean != null && x.minutes >= minMinutes).sort((x, y) => y.mean - x.mean);
    const mean = players.reduce((s, x) => s + x.mean, 0), sd = Math.sqrt(players.reduce((s, x) => s + x.sd ** 2, 0));
    return { team: abbr, luck: teamThreeLuck(daily, abbr, pr, { teamGames, asOf }), expected3PM: r4(mean), expected3PMSd: r4(sd),
      sdNote: 'player sum assumes independence (understates team sd; minutes are negatively correlated, shooting positively)', players, reason: null };
  };
  return { home: team(homeAbbr), away: team(awayAbbr), priors: { league: pr.league, k: pr.k, kSource: pr.kSource }, status: 'UNBACKTESTED' };
}

// ---------- validation ----------
function pearson(x, y) {
  const n = x.length; if (n < 3) return null;
  const mx = x.reduce((s, v) => s + v, 0) / n, my = y.reduce((s, v) => s + v, 0) / n;
  let sxy = 0, sxx = 0, syy = 0; for (let i = 0; i < n; i++) { sxy += (x[i] - mx) * (y[i] - my); sxx += (x[i] - mx) ** 2; syy += (y[i] - my) ** 2; }
  return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : null;
}
const gameStat = (l, stat) => statPair(aggregateLog([l]), stat);
/** Rate over the first n attempts of an ordered game sequence (last game pro-rated by expectation). */
function firstN(games, n, stat) {
  let a = 0, m = 0;
  for (const g of games) { const s = gameStat(g, stat); if (!(s.a > 0)) continue; if (a + s.a >= n) { m += s.m * (n - a) / s.a; return m / n; } a += s.a; m += s.m; }
  return null;
}
const DEFAULT_GRID = { fg3: [10, 20, 30, 40, 60, 80, 100, 130], ft: [5, 10, 15, 20, 30, 40, 60], fg2: [10, 25, 50, 75, 100, 150, 200], ts: [20, 40, 60, 100, 150, 200, 300] };

/**
 * Split-half reliability curve: each player's games are split odd/even (default) or chronologically; for each n,
 * players with ≥n attempts in both halves contribute their rate over the first n attempts of each half; r(n) is the
 * Pearson correlation across players. Implied K = n(1−r)/r; stabilization (r=0.5) interpolated on the grid.
 * Also reports the beta-binomial model curve n/(n+K) for published K.
 */
export function reliabilityCurve(daily, stat = 'fg3', { grid = DEFAULT_GRID[stat], split = 'oddEven', minPlayers = 15 } = {}) {
  const players = allPlayers(daily);
  if (!players.length) return { value: null, reason: 'no players' };
  const halves = players.map(p => {
    const g = (p.log || []).filter(l => l.min > 0).sort((x, y) => (x.date < y.date ? -1 : 1));
    if (split === 'chrono') { const h = Math.ceil(g.length / 2); return [g.slice(0, h), g.slice(h)]; }
    return [g.filter((_, i) => i % 2 === 0), g.filter((_, i) => i % 2 === 1)];
  });
  const curve = (grid || []).map(n => {
    const x = [], y = [];
    for (const [A, B] of halves) { const ra = firstN(A, n, stat), rb = firstN(B, n, stat); if (ra != null && rb != null) { x.push(ra); y.push(rb); } }
    const r = pearson(x, y), N = x.length;
    let ci = null; if (r != null && N > 3 && Math.abs(r) < 1) { const z = Math.atanh(r), se = 1 / Math.sqrt(N - 3); ci = [r4(Math.tanh(z - 1.645 * se)), r4(Math.tanh(z + 1.645 * se))]; }
    const K = PLAYER_PADDING[stat]?.k;
    return { n, players: N, r: r4(r), ci90: ci, impliedK: r > 0 ? Math.round(n * (1 - r) / r) : null, model: K ? r4(n / (n + K)) : null, usable: N >= minPlayers };
  });
  const u = curve.filter(c => c.usable && c.r != null);
  let stabilization = null;
  for (let i = 0; i < u.length; i++) if (u[i].r >= 0.5) { stabilization = i === 0 ? u[0].n : Math.round(u[i - 1].n + (0.5 - u[i - 1].r) / (u[i].r - u[i - 1].r) * (u[i].n - u[i - 1].n)); break; }
  const ks = u.filter(c => c.impliedK != null && c.r > 0.05);
  const wK = ks.length ? Math.round(ks.reduce((s, c) => s + c.impliedK * c.players, 0) / ks.reduce((s, c) => s + c.players, 0)) : null;
  return { stat, split, curve, stabilizationN: stabilization, reason: stabilization ? null : 'reliability 0.5 not reached on usable grid points (sample too small this early in season)',
    pooledImpliedK: wK, publishedK: PLAYER_PADDING[stat]?.k ?? null, playersTotal: players.length };
}

/**
 * Out-of-sample check: fit priors on games before the midpoint date, predict each player's second-half rate,
 * report attempt-weighted RMSE of raw / league / position-prior EB / position×role EB (3P only) predictions.
 */
export function splitHalfValidation(daily, { stats = ['fg3', 'ft', 'fg2', 'ts'], minAtt = 10 } = {}) {
  const dates = allPlayers(daily).flatMap(p => (p.log || []).map(l => l.date)).sort();
  if (!dates.length) return { value: null, reason: 'no logs' };
  const mid = dates[Math.floor(dates.length / 2)];
  const pr = fitPriors(daily, { asOf: mid });
  if (!pr.league) return { value: null, reason: pr.reason };
  const res = {};
  for (const s of stats) {
    const acc = { raw: [0, 0], league: [0, 0], eb: [0, 0], ebRole: [0, 0] }; let n = 0;
    for (const p of allPlayers(daily)) {
      const h1 = aggregateLog(p.log, { before: mid }), h2 = aggregateLog(p.log, { filter: l => l.date >= mid });
      const a1 = statPair(h1, s), a2 = statPair(h2, s);
      if (!(a1.a >= minAtt) || !(a2.a >= minAtt)) continue;
      const truth = a2.m / a2.a, w = a2.a; n++;
      const shA = playerShooting(p, pr, { asOf: mid, useRole: false }), shB = playerShooting(p, pr, { asOf: mid, useRole: true });
      const preds = { raw: a1.m / a1.a, league: pr.league[s].mean, eb: shA[s].mean, ebRole: shB[s].mean };
      for (const k of Object.keys(acc)) { acc[k][0] += w * (preds[k] - truth) ** 2; acc[k][1] += w; }
    }
    res[s] = { players: n, rmse: Object.fromEntries(Object.entries(acc).map(([k, [e, w]]) => [k, w ? r4(Math.sqrt(e / w)) : null])) };
    if (s !== 'fg3') delete res[s].rmse.ebRole;
  }
  return { midpoint: mid, minAtt, results: res, note: 'second-half rates are themselves noisy; RMSE floors at binomial noise' };
}
