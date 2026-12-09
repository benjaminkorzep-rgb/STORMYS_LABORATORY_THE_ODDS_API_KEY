// v2 fouls module: personal-foul rates, foul-trouble probabilities and expected minutes lost to foul trouble.
//
// Method (see docs/research/fouls.md for sources and the full derivation):
//   1. Player PF-per-minute rate: Gamma-Poisson empirical Bayes. The Gamma prior is fitted per position bucket
//      (G / F / C) by method of moments on every player-minute available before the game; the posterior mean is
//      (alpha + PF) / (beta + MIN), i.e. a prior worth `beta` minutes.
//   2. Opponent drawn-foul tendency: the opponent's free-throw rate FTr = FTA / FGA, and the PF per player-minute
//      that opponents commit against it, both relative to league and shrunk toward 1. The multiplier applied to
//      the player's rate is the shrunk PF-allowed index (the FTr index is reported for display).
//   3. P(PF >= 4), P(PF >= 5), P(PF >= 6 = foul-out) by Poisson mixed over a minutes distribution, plus a
//      "Q+1 policy" model (Maymin, Maymin & Shen 2012) solved exactly by dynamic programming over the 48 minutes:
//      coaches bench a player whose fouls exceed the current quarter, and players in trouble foul less often.
//   4. Expected minutes lost to foul trouble = intended minutes - E[minutes played under the policy].
//
// Pure functions, no I/O, deterministic, no `node:` imports. Missing data returns `{ value: null, reason }`-style
// objects instead of throwing. Everything here is UNBACKTESTED as a betting signal; the only validation is the
// walk-forward foul-frequency calibration in validateFoulModel().

export const FOUL_OUT = 6;                 // NBA Rule 3, Section I(a) / Rule 12B: disqualification on the 6th personal foul
export const REG_MINUTES = 48;
export const QUARTER_MIN = 12;

// Fallback Gamma priors on PF per minute, used only when fitPositionPriors() cannot fit (too few players).
// Fitted by fitPositionPriors() on tests/fixtures/live/daily.json (2026-10-20 .. 2026-12-06, 212 players);
// they are season-to-date estimates of this fixture, not literature values. Re-fit nightly.
export const FALLBACK_PRIORS = {
  G: { mean: 2.99 / 36, k: 400 },          // PF/36 2.99, prior worth 400 minutes (UNVERIFIED k: settle by refit)
  F: { mean: 3.22 / 36, k: 400 },
  C: { mean: 4.08 / 36, k: 400 },
};

// Policy model parameters. All are priors; see fouls.md "Parameters" for sources and the test that settles each.
export const POLICY_DEFAULTS = {
  compliance: 0.7,     // P(coach benches a player above Q+1 in a given minute). UNVERIFIED prior (Maymin et al. 2012
                       // document Q+1 as the coaching norm; the compliance share is not published). Settle: PBP stint data.
  restraint: 0.73,     // foul-rate multiplier while on court in foul trouble. Source: Pomeroy (kenpom.com, 2008): NCAA
                       // first-half starters with 2 PF foul 27% less than with 1 PF. UNVERIFIED for the NBA.
  q4FreeMinutes: 6,    // in the last N minutes of Q4 the rule is lifted (stars close games). UNVERIFIED prior.
  makeUp: 0.0,         // share of benched minutes made up later. Walco (2018) finds benching lowers total minutes;
                       // the make-up share is unpublished, 0 is the conservative end. UNVERIFIED.
};

const POS_KEYS = ['G', 'F', 'C'];

/** Map an ESPN position string to a prior bucket. 'C', 'F-C', 'C-F' -> C; 'F', 'SF', 'PF', 'G-F' -> F; else G. */
export function positionKey(pos) {
  const s = String(pos || '').toUpperCase();
  if (/C/.test(s)) return 'C';
  if (/F/.test(s)) return 'F';
  return 'G';
}

const playedRows = (log, asOf) => (Array.isArray(log) ? log : [])
  .filter(r => r && Number(r.min) > 0 && Number.isFinite(Number(r.pf)) && (!asOf || String(r.date) < String(asOf)));

/** Poisson upper tail P(X >= k) for X ~ Poisson(lam). */
export function poissonTail(lam, k) {
  if (!(lam > 0)) return k <= 0 ? 1 : 0;
  if (k <= 0) return 1;
  let term = Math.exp(-lam), cdf = 0;
  for (let i = 0; i < k; i++) { cdf += term; term *= lam / (i + 1); }
  return Math.max(0, 1 - cdf);
}

/** Poisson pmf vector truncated at `cap` (last cell holds the tail mass P(X >= cap)). */
function poissonPmfCapped(lam, cap) {
  const out = new Array(cap + 1).fill(0);
  let term = Math.exp(-lam), acc = 0;
  for (let i = 0; i < cap; i++) { out[i] = term; acc += term; term *= lam / (i + 1); }
  out[cap] = Math.max(0, 1 - acc);
  return out;
}

/**
 * Fit Gamma priors on PF-per-minute per position bucket by method of moments (Gamma-Poisson / negative binomial).
 * tau^2 = [sum m_j (r_j - mu)^2 - (J - 1) mu] / (M - sum m_j^2 / M); alpha = mu^2 / tau^2; beta = mu / tau^2 (minutes).
 * @param {Array<{pos?:string,log?:Array}>} players
 * @param {{asOf?:string, minMinutes?:number, minPlayers?:number, kCap?:[number,number]}} [opt]
 * @returns {{G:object,F:object,C:object, league:{mean:number,minutes:number}}} each bucket {alpha,beta,mean,pf36,k,players,minutes,fitted,reason?}
 */
export function fitPositionPriors(players, { asOf = null, minMinutes = 60, minPlayers = 8, kCap = [60, 3000] } = {}) {
  const acc = { G: [], F: [], C: [] };
  let tPf = 0, tMin = 0;
  for (const p of players || []) {
    const rows = playedRows(p?.log, asOf);
    const m = rows.reduce((s, r) => s + Number(r.min), 0), x = rows.reduce((s, r) => s + Number(r.pf), 0);
    tPf += x; tMin += m;
    if (m >= minMinutes) acc[positionKey(p?.pos)].push({ m, x });
  }
  const out = { league: { mean: tMin ? tPf / tMin : null, minutes: tMin } };
  for (const k of POS_KEYS) {
    const a = acc[k], fb = FALLBACK_PRIORS[k];
    const M = a.reduce((s, r) => s + r.m, 0), X = a.reduce((s, r) => s + r.x, 0);
    if (a.length < minPlayers || !M) {
      out[k] = { alpha: fb.mean * fb.k, beta: fb.k, mean: fb.mean, pf36: fb.mean * 36, k: fb.k, players: a.length, minutes: M, fitted: false, reason: `only ${a.length} players with >= ${minMinutes} min; fallback prior` };
      continue;
    }
    const mu = X / M;
    const ss = a.reduce((s, r) => s + r.m * (r.x / r.m - mu) ** 2, 0);
    const denom = M - a.reduce((s, r) => s + r.m * r.m, 0) / M;
    const tau2 = (ss - (a.length - 1) * mu) / denom;
    let beta = tau2 > 0 ? mu / tau2 : kCap[1];
    beta = Math.min(kCap[1], Math.max(kCap[0], beta));
    out[k] = { alpha: mu * beta, beta, mean: mu, pf36: mu * 36, k: beta, players: a.length, minutes: M, fitted: true, tau2: tau2 > 0 ? tau2 : 0 };
  }
  return out;
}

/**
 * Empirical-Bayes PF-per-minute rate for one player.
 * @param {{pos?:string, log?:Array}} player
 * @param {{priors?:object, asOf?:string, maxGames?:number}} [opt] priors from fitPositionPriors(); asOf excludes games on/after that date
 * @returns {{ratePerMin:number|null, pf36:number|null, rawPf36:number|null, pf:number, minutes:number, games:number,
 *           priorPf36:number, priorK:number, shrinkWeight:number, posKey:string, reason?:string}}
 */
export function playerFoulRate(player, { priors = null, asOf = null, maxGames = 82 } = {}) {
  const posKey = positionKey(player?.pos);
  const pr = priors?.[posKey] || { alpha: FALLBACK_PRIORS[posKey].mean * FALLBACK_PRIORS[posKey].k, beta: FALLBACK_PRIORS[posKey].k, mean: FALLBACK_PRIORS[posKey].mean };
  const rows = playedRows(player?.log, asOf).sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, maxGames);
  const minutes = rows.reduce((s, r) => s + Number(r.min), 0), pf = rows.reduce((s, r) => s + Number(r.pf), 0);
  const rate = (pr.alpha + pf) / (pr.beta + minutes);
  const res = {
    ratePerMin: rate, pf36: rate * 36, rawPf36: minutes ? pf / minutes * 36 : null, pf, minutes, games: rows.length,
    priorPf36: pr.mean * 36, priorK: pr.beta, shrinkWeight: pr.beta / (pr.beta + minutes), posKey,
  };
  if (!rows.length) res.reason = 'no played games in log; rate is the position prior';
  return res;
}

/**
 * Opponent drawn-foul tendency from season logs.
 * - ftr: opponent FTA / FGA from its own players' logs, vs league FTr.
 * - pfAllowed: PF per player-minute committed by all other teams' logged players in games vs the opponent.
 * factor = shrunk pfAllowed index: (PF_vs + K*leagueRate) / ((MIN_vs + K) * leagueRate), K in player-minutes.
 * @param {{teams:Object}} daily
 * @param {string} oppAbbr
 * @param {{asOf?:string, k?:number}} [opt] k = shrinkage minutes (UNVERIFIED prior 1500, see fouls.md)
 */
export function opponentDrawFactor(daily, oppAbbr, { asOf = null, k = 1500 } = {}) {
  const teams = daily?.teams;
  if (!teams || !oppAbbr) return { factor: 1, ftrIndex: null, reason: 'no daily data or opponent' };
  let lPf = 0, lMin = 0, vPf = 0, vMin = 0, lFta = 0, lFga = 0, oFta = 0, oFga = 0;
  for (const [abbr, t] of Object.entries(teams)) {
    for (const p of t?.players || []) {
      for (const r of playedRows(p?.log, asOf)) {
        const mn = Number(r.min), pf = Number(r.pf), fta = Number(r.fta) || 0, fga = Number(r.fga) || 0;
        lPf += pf; lMin += mn; lFta += fta; lFga += fga;
        if (r.oppAbbr === oppAbbr && abbr !== oppAbbr) { vPf += pf; vMin += mn; }
        if (abbr === oppAbbr) { oFta += fta; oFga += fga; }
      }
    }
  }
  if (!lMin) return { factor: 1, ftrIndex: null, reason: 'no logged minutes before asOf' };
  const lr = lPf / lMin, lftr = lFga ? lFta / lFga : null;
  const factor = (vPf + k * lr) / ((vMin + k) * lr);
  const ftr = oFga ? oFta / oFga : null;
  return {
    factor, pfAllowed36: vMin ? vPf / vMin * 36 : null, leaguePf36: lr * 36, minutesVs: vMin,
    ftr, leagueFtr: lftr, ftrIndex: ftr != null && lftr ? ftr / lftr : null, shrinkK: k,
    ...(vMin ? {} : { reason: 'no logged games vs opponent; factor = 1' }),
  };
}

/**
 * Discretised minutes distribution. Accepts {mean, sd}, an array of minute samples, or a number.
 * Returns [{m, w}] with weights summing to 1 over [0, 48].
 */
export function minutesGrid(minutes, { points = 15 } = {}) {
  if (minutes == null) return null;
  if (typeof minutes === 'number') return Number.isFinite(minutes) && minutes > 0 ? [{ m: Math.min(REG_MINUTES, minutes), w: 1 }] : null;
  if (Array.isArray(minutes)) {
    const xs = minutes.map(Number).filter(x => Number.isFinite(x) && x > 0);
    return xs.length ? xs.map(m => ({ m: Math.min(REG_MINUTES, m), w: 1 / xs.length })) : null;
  }
  const mu = Number(minutes.mean), sd = Number(minutes.sd);
  if (!Number.isFinite(mu) || mu <= 0) return null;
  if (!Number.isFinite(sd) || sd <= 0) return [{ m: Math.min(REG_MINUTES, mu), w: 1 }];
  const out = [];
  for (let i = 0; i < points; i++) {
    const z = -3 + 6 * i / (points - 1), m = mu + sd * z;
    if (m <= 0 || m > REG_MINUTES) continue;
    out.push({ m, w: Math.exp(-z * z / 2) });
  }
  const W = out.reduce((s, x) => s + x.w, 0);
  return W ? out.map(x => ({ m: x.m, w: x.w / W })) : [{ m: Math.min(REG_MINUTES, Math.max(1, mu)), w: 1 }];
}

/** Plain Poisson mixed over the minutes grid. Returns P(>=4), P(>=5), P(>=6), E[PF]. */
export function poissonFoulProbs(ratePerMin, grid) {
  let p4 = 0, p5 = 0, p6 = 0, e = 0;
  for (const { m, w } of grid) {
    const lam = ratePerMin * m;
    p4 += w * poissonTail(lam, 4); p5 += w * poissonTail(lam, 5); p6 += w * poissonTail(lam, FOUL_OUT); e += w * lam;
  }
  return { pGe4: p4, pGe5: p5, pFoulOut: p6, expectedPf: e };
}

/**
 * Exact DP of a game under the Q+1 benching policy for one intended-minutes value.
 * Minute t (0..47) is quarter q = floor(t/12)+1; the player is "in trouble" when fouls >= q+1 (Q4: >= 5, lifted in
 * the last q4FreeMinutes). Intended on-court share per minute s = intended/48. In trouble: on court with prob
 * s*(1-compliance) and fouls at rate*restraint; otherwise on court with prob s at rate. Six fouls absorb.
 * Fouls within a minute are Poisson (capped). Returns the foul-count distribution and expected minutes played.
 */
export function policyDp(ratePerMin, intended, policy = POLICY_DEFAULTS) {
  const P = { ...POLICY_DEFAULTS, ...policy };
  const s = Math.min(1, Math.max(0, intended / REG_MINUTES));
  let dist = new Array(FOUL_OUT + 1).fill(0); dist[0] = 1;
  const pmfFree = poissonPmfCapped(ratePerMin, FOUL_OUT), pmfTr = poissonPmfCapped(ratePerMin * P.restraint, FOUL_OUT);
  let played = 0, benchedMass = 0;
  for (let t = 0; t < REG_MINUTES; t++) {
    const q = Math.floor(t / QUARTER_MIN) + 1, late = t >= REG_MINUTES - P.q4FreeMinutes;
    const thr = q < 4 ? q + 1 : 5;
    const next = new Array(FOUL_OUT + 1).fill(0);
    next[FOUL_OUT] += dist[FOUL_OUT];
    for (let f = 0; f < FOUL_OUT; f++) {
      const pm = dist[f]; if (!pm) continue;
      const trouble = f >= thr && !late;
      const danger = f >= thr || f >= FOUL_OUT - 1;      // restraint applies whenever over Q+1 or on 5 fouls
      // on-court probability this minute; benched share optionally made up at the same share later (approx.)
      const onP = trouble ? s * (1 - P.compliance) + s * P.compliance * P.makeUp : s;
      if (trouble) benchedMass += pm * s * P.compliance * (1 - P.makeUp);
      played += pm * onP;
      const pmf = danger ? pmfTr : pmfFree;
      next[f] += pm * (1 - onP);
      for (let j = 0; j <= FOUL_OUT; j++) { const to = Math.min(FOUL_OUT, f + j); next[to] += pm * onP * pmf[j]; }
    }
    dist = next;
  }
  const tail = k => dist.slice(k).reduce((a, b) => a + b, 0);
  const expectedPf = dist.reduce((a, p, i) => a + p * i, 0);
  return { dist, pGe4: tail(4), pGe5: tail(5), pFoulOut: dist[FOUL_OUT], expectedPf, expectedMinutes: played, intended, minutesLost: Math.max(0, intended - played), benchedMinutes: benchedMass };
}

/** Policy DP mixed over a minutes grid. */
export function policyFoulProbs(ratePerMin, grid, policy = POLICY_DEFAULTS) {
  let p4 = 0, p5 = 0, p6 = 0, e = 0, em = 0, lost = 0, bench = 0;
  for (const { m, w } of grid) {
    const r = policyDp(ratePerMin, m, policy);
    p4 += w * r.pGe4; p5 += w * r.pGe5; p6 += w * r.pFoulOut; e += w * r.expectedPf; em += w * r.expectedMinutes; lost += w * r.minutesLost; bench += w * r.benchedMinutes;
  }
  return { pGe4: p4, pGe5: p5, pFoulOut: p6, expectedPf: e, expectedMinutes: em, minutesLost: lost, benchedMinutes: bench };
}

function minutesFromLog(log, asOf, n = 15) {
  const rows = playedRows(log, asOf).sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, n);
  if (!rows.length) return null;
  const xs = rows.map(r => Number(r.min));
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  const sd = xs.length > 1 ? Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / (xs.length - 1)) : 0.25 * mean;
  return { mean, sd: Math.max(2, sd), games: xs.length };
}

/**
 * Full foul analysis for one player.
 * @param {{id?:string,name?:string,pos?:string,log?:Array}} player
 * @param {{daily?:object, oppAbbr?:string, minutes?:({mean:number,sd:number}|number|number[]), asOf?:string,
 *          priors?:object, oppFactor?:object, policy?:object, useOpp?:boolean}} [opt]
 * @returns {object} { id, name, pf36, pf36Raw, oppFactor, minutes:{mean,sd,source}, poisson:{...}, policy:{...},
 *                     pGe4, pGe5, pFoulOut, expMinutesLost, reason? } headline probabilities are from the policy model.
 */
export function analyzePlayerFouls(player, { daily = null, oppAbbr = null, minutes = null, asOf = null, priors = null, oppFactor = null, policy = POLICY_DEFAULTS, useOpp = true } = {}) {
  if (!player) return { value: null, reason: 'no player' };
  const pri = priors || (daily ? fitPositionPriors(Object.values(daily.teams || {}).flatMap(t => t.players || []), { asOf }) : null);
  const rate = playerFoulRate(player, { priors: pri, asOf });
  const opp = oppFactor || (useOpp && daily && oppAbbr ? opponentDrawFactor(daily, oppAbbr, { asOf }) : { factor: 1, reason: 'opponent not supplied' });
  const f = useOpp && Number.isFinite(opp.factor) ? opp.factor : 1;
  let minSrc = 'input', mins = minutes;
  if (mins == null) { const fl = minutesFromLog(player.log, asOf); mins = fl; minSrc = fl ? 'log(last 15)' : null; }
  const grid = minutesGrid(mins);
  const base = { id: player.id ?? null, name: player.name ?? null, posKey: rate.posKey, pf36: rate.pf36, pf36Raw: rate.rawPf36, shrinkWeight: rate.shrinkWeight, games: rate.games, oppFactor: f, oppFtrIndex: opp.ftrIndex ?? null };
  if (!grid) return { ...base, pGe4: null, pGe5: null, pFoulOut: null, expMinutesLost: null, reason: 'no minutes projection and no played games' };
  const lam = rate.ratePerMin * f;
  const po = poissonFoulProbs(lam, grid), pol = policyFoulProbs(lam, grid, policy);
  const mMean = grid.reduce((s, g) => s + g.m * g.w, 0);
  return {
    ...base, ratePerMin: lam,
    minutes: { mean: mMean, sd: typeof mins === 'object' && !Array.isArray(mins) ? mins.sd ?? null : null, source: minSrc },
    poisson: po, policy: pol,
    pGe4: pol.pGe4, pGe5: pol.pGe5, pFoulOut: pol.pFoulOut, expMinutesLost: pol.minutesLost,
    ...(rate.reason ? { reason: rate.reason } : {}),
  };
}

/**
 * Foul analysis for both teams of a game from daily.json.
 * @param {{teams:Object}} daily
 * @param {string} homeAbbr
 * @param {string} awayAbbr
 * @param {{asOf?:string, minutesById?:Object<string,{mean:number,sd:number}>, policy?:object}} [opt]
 *        minutesById: engine minute projections (players[].min.mean / derived sd) keyed by player id.
 */
export function analyzeGameFouls(daily, homeAbbr, awayAbbr, { asOf = null, minutesById = {}, policy = POLICY_DEFAULTS } = {}) {
  const H = daily?.teams?.[homeAbbr], A = daily?.teams?.[awayAbbr];
  if (!H || !A) return { value: null, reason: `team missing in daily: ${!H ? homeAbbr : awayAbbr}` };
  const priors = fitPositionPriors(Object.values(daily.teams).flatMap(t => t.players || []), { asOf });
  const oppH = opponentDrawFactor(daily, awayAbbr, { asOf }), oppA = opponentDrawFactor(daily, homeAbbr, { asOf });
  const side = (team, opp) => (team.players || []).map(p => {
    const mins = minutesById?.[p.id];
    if (mins && !(mins.mean > 0)) return null;           // engine says not playing
    const r = analyzePlayerFouls(p, { priors, oppFactor: opp, minutes: mins ?? null, asOf, policy });
    return r.pGe5 == null ? null : r;
  }).filter(Boolean).sort((a, b) => b.pGe5 - a.pGe5);
  const home = side(H, oppH), away = side(A, oppA);
  const sumLost = xs => xs.reduce((s, x) => s + x.expMinutesLost, 0);
  return {
    priors: { G: priors.G.pf36, F: priors.F.pf36, C: priors.C.pf36, k: { G: priors.G.k, F: priors.F.k, C: priors.C.k } },
    home: { abbr: homeAbbr, oppDraw: oppH, players: home, expMinutesLost: sumLost(home) },
    away: { abbr: awayAbbr, oppDraw: oppA, players: away, expMinutesLost: sumLost(away) },
  };
}

/**
 * Walk-forward validation of predicted vs actual foul-count frequencies on the season logs.
 * For each player-game with >= minPriorGames earlier games, predictions use only data dated before that game
 * (priors, player rate, opponent factor, minutes distribution from the last 15 games). Compares the plain-Poisson and
 * Q+1-policy models (each with and without the opponent factor) on P(>=4), P(>=5), P(>=6).
 * @returns {{n:number, actual:{ge4,ge5,ge6}, models:Object<string,{ge4,ge5,ge6,brier5,logloss5}>, byPos:object, deciles:Array}}
 */
export function validateFoulModel(daily, { minPriorGames = 5, policy = POLICY_DEFAULTS } = {}) {
  const players = Object.entries(daily?.teams || {}).flatMap(([abbr, t]) => (t.players || []).map(p => ({ ...p, team: abbr })));
  if (!players.length) return { n: 0, reason: 'no players' };
  const dates = [...new Set(players.flatMap(p => (p.log || []).map(r => r.date)))].sort();
  const priorCache = new Map(), oppCache = new Map();
  const priorsAt = d => { if (!priorCache.has(d)) priorCache.set(d, fitPositionPriors(players, { asOf: d })); return priorCache.get(d); };
  const oppAt = (d, o) => { const key = d + '|' + o; if (!oppCache.has(key)) oppCache.set(key, opponentDrawFactor(daily, o, { asOf: d })); return oppCache.get(key); };
  const names = ['poisson', 'poissonOpp', 'policy', 'policyOpp'];
  const agg = Object.fromEntries(names.map(n => [n, { ge4: 0, ge5: 0, ge6: 0, brier5: 0, ll5: 0, epf: 0, emin: 0 }]));
  const act = { ge4: 0, ge5: 0, ge6: 0, pf: 0, min: 0 }; let n = 0;
  const byPos = {}; const rows = [];
  for (const p of players) {
    for (const g of playedRows(p.log, null)) {
      if (!dates.includes(g.date)) continue;
      const prior = playedRows(p.log, g.date);
      if (prior.length < minPriorGames) continue;
      const pri = priorsAt(g.date), rate = playerFoulRate(p, { priors: pri, asOf: g.date });
      const grid = minutesGrid(minutesFromLog(p.log, g.date));
      if (!grid) continue;
      const of = oppAt(g.date, g.oppAbbr).factor || 1;
      const preds = {
        poisson: poissonFoulProbs(rate.ratePerMin, grid), poissonOpp: poissonFoulProbs(rate.ratePerMin * of, grid),
        policy: policyFoulProbs(rate.ratePerMin, grid, policy), policyOpp: policyFoulProbs(rate.ratePerMin * of, grid, policy),
      };
      const y5 = g.pf >= 5 ? 1 : 0;
      n++; act.ge4 += g.pf >= 4; act.ge5 += y5; act.ge6 += g.pf >= FOUL_OUT; act.pf += g.pf; act.min += g.min;
      for (const k of names) {
        const pr = preds[k], a = agg[k], p5 = Math.min(1 - 1e-6, Math.max(1e-6, pr.pGe5));
        a.ge4 += pr.pGe4; a.ge5 += pr.pGe5; a.ge6 += pr.pFoulOut; a.epf += pr.expectedPf; a.emin += pr.expectedMinutes ?? 0;
        a.brier5 += (pr.pGe5 - y5) ** 2; a.ll5 -= y5 ? Math.log(p5) : Math.log(1 - p5);
      }
      const pk = positionKey(p.pos); byPos[pk] = byPos[pk] || { n: 0, act5: 0, pred5: 0, act6: 0, pred6: 0 };
      byPos[pk].n++; byPos[pk].act5 += y5; byPos[pk].pred5 += preds.policyOpp.pGe5; byPos[pk].act6 += g.pf >= FOUL_OUT; byPos[pk].pred6 += preds.policyOpp.pFoulOut;
      rows.push({ p: preds.policyOpp.pGe5, y: y5 });
    }
  }
  if (!n) return { n: 0, reason: 'no player-games with enough history' };
  const models = Object.fromEntries(names.map(k => [k, { ge4: agg[k].ge4, ge5: agg[k].ge5, ge6: agg[k].ge6, expectedPf: agg[k].epf, brier5: agg[k].brier5 / n, logloss5: agg[k].ll5 / n }]));
  const base5 = act.ge5 / n;
  const climBrier = base5 * (1 - base5), climLL = -(base5 * Math.log(base5) + (1 - base5) * Math.log(1 - base5));
  rows.sort((a, b) => a.p - b.p);
  const bins = 5, deciles = [];
  for (let b = 0; b < bins; b++) {
    const s = rows.slice(Math.floor(b * rows.length / bins), Math.floor((b + 1) * rows.length / bins));
    deciles.push({ n: s.length, pred: s.reduce((t, r) => t + r.p, 0) / s.length, actual: s.reduce((t, r) => t + r.y, 0) / s.length });
  }
  return { n, actual: { ge4: act.ge4, ge5: act.ge5, ge6: act.ge6, pf: act.pf, minutes: act.min }, models, climatology: { brier5: climBrier, logloss5: climLL }, byPos, quintiles: deciles, dateRange: [dates[0], dates.at(-1)] };
}
