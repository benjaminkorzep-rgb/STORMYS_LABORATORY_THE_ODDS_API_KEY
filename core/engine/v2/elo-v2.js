// elo-v2: team rating systems over this season's games, reconstructed from daily.json player logs.
//   (1) FiveThirtyEight "pure Elo" for the NBA (K=20, MOV multiplier with autocorrelation term, HCA=100,
//       spread = Elo diff / 28, season carryover 0.75 toward 1505).
//   (2) Glicko-2 (Glickman, "Example of the Glicko-2 system", 2022 revision), with a home-court shift.
// Plus a rolling (prequential, one-step-ahead) out-of-sample evaluation vs a naive 50% baseline.
// Pure ES module, zero dependencies, deterministic, no node: imports. See docs/research/elo-v2.md.
// UNBACKTESTED beyond the in-season prequential evaluation reported by evaluateRatings().

/** FiveThirtyEight NBA pure-Elo constants.
 * Sources: https://fivethirtyeight.com/features/how-we-calculate-nba-elo-ratings/ (2015; K, MOV, HCA, /28, carryover)
 * and https://fivethirtyeight.com/methodology/how-our-nba-predictions-work/ (K=20, revert 1/4 toward 1505). */
export const ELO_538 = Object.freeze({
  init: 1500,          // UNVERIFIED prior: uniform start (no prior-season ratings in fixtures; see carryover option)
  K: 20,
  hca: 100,            // Elo points ≈ 3.5 NBA points
  eloPerPoint: 28,
  carry: 0.75,
  revertMean: 1505,
  movOffset: 3, movExp: 0.8, movBase: 7.5, movSlope: 0.006,
});

/** Glicko-2 constants. Source: http://www.glicko.net/glicko/glicko2.pdf (Glickman, rev. 2022-03-22).
 * tau "between 0.3 and 1.2 ... tested to decide" → 0.5 is an UNVERIFIED prior (settle with tau sweep in evaluateRatings).
 * hca: UNVERIFIED extension (Glickman's system has no home term) — 538's 100 Elo pts reused on the same 400/ln10 scale. */
export const GLICKO2 = Object.freeze({
  r0: 1500, rd0: 350, sigma0: 0.06, tau: 0.5, eps: 1e-6, scale: 173.7178, hca: 100, periodDays: 1,
});

// ESPN codes are the fixture convention; map common alternates onto them.
const ALIAS = { GSW: 'GS', NOP: 'NO', SAS: 'SA', NYK: 'NY', UTA: 'UTAH', WAS: 'WSH', PHO: 'PHX', BRK: 'BKN', CHO: 'CHA' };
const norm = a => (a == null ? null : (ALIAS[String(a).toUpperCase()] || String(a).toUpperCase()));

const MIN_OK = [225, 335]; // summed minutes for a complete box score (240 regulation, +25 per OT); outside → sum unreliable

function modeOf(vals) {
  const c = new Map(); for (const v of vals) if (v != null) c.set(v, (c.get(v) || 0) + 1);
  let best = null, n = 0; for (const [v, k] of c) if (k > n) { best = v; n = k; }
  return best;
}

/**
 * Reconstruct this season's games from daily.json: sum player logs per team & date (logs tagged to another
 * team are dropped, each player-date counted once), dedupe the two sides of a game, sort by date.
 * Scores are reconciled by vote across sources {sum of player points (only when summed minutes look complete),
 * log teamPts/oppPts, team schedule, opponent's view}; ties broken sum > schedule > log.
 * @param {object} daily daily.json ({teams:{ABBR:{players:[{id,log:[]}],schedule:[]}}})
 * @param {{asOf?:string}} [opts] only games strictly before asOf (YYYY-MM-DD) are kept
 * @returns {{games:Array<{date:string,home:string,away:string,homePts:number,awayPts:number,neutral:boolean,src:string,agree:boolean}>,
 *   dropped:Array<{team:string,date:string,reason:string}>, stats:object}|{games:null,reason:string}}
 */
export function reconstructGames(daily, opts = {}) {
  const teams = daily && daily.teams;
  if (!teams || typeof teams !== 'object' || !Object.keys(teams).length) return { games: null, reason: 'daily.teams missing or empty' };
  const asOf = opts.asOf || null;
  const sides = []; const dropped = [];
  for (const [rawAbbr, t] of Object.entries(teams)) {
    const abbr = norm(t && t.abbr || rawAbbr);
    const sched = new Map(); for (const s of (t && t.schedule) || []) if (s && s.date) sched.set(s.date, s);
    const by = new Map(); const seen = new Set();
    for (const p of (t && t.players) || []) for (const l of (p && p.log) || []) {
      if (!l || !l.date) continue;
      if (l.team && norm(l.team) !== abbr) continue;
      const sk = (p.id ?? p.name) + '|' + l.date; if (seen.has(sk)) continue; seen.add(sk);
      let g = by.get(l.date);
      if (!g) { g = { pts: 0, min: 0, teamPts: [], oppPts: [], opp: [], home: [] }; by.set(l.date, g); }
      g.pts += +l.pts || 0; g.min += +l.min || 0;
      g.teamPts.push(l.teamPts); g.oppPts.push(l.oppPts); g.opp.push(norm(l.oppAbbr)); g.home.push(l.home);
    }
    for (const [date, g] of by) {
      if (asOf && date >= asOf) continue;
      const s = sched.get(date);
      if (sched.size && !s) { dropped.push({ team: abbr, date, reason: 'date not in team schedule (mis-tagged log)' }); continue; }
      const opp = norm(s && s.oppAbbr) || modeOf(g.opp);
      if (!opp) { dropped.push({ team: abbr, date, reason: 'no opponent' }); continue; }
      const home = s && s.home != null ? !!s.home : modeOf(g.home);
      sides.push({ team: abbr, opp, date, home, sumPts: g.pts, sumOk: g.min >= MIN_OK[0] && g.min <= MIN_OK[1], min: g.min,
        logPts: modeOf(g.teamPts), logOpp: modeOf(g.oppPts), schedPts: s ? s.pts : null, schedOpp: s ? s.opp : null });
    }
    for (const s of sched.values()) if (!by.has(s.date) && !(asOf && s.date >= asOf) && s.pts != null)
      sides.push({ team: abbr, opp: norm(s.oppAbbr), date: s.date, home: !!s.home, sumPts: null, sumOk: false, min: 0,
        logPts: null, logOpp: null, schedPts: s.pts, schedOpp: s.opp });
  }
  const games = new Map();
  for (const sd of sides) {
    const key = sd.date + '|' + [sd.team, sd.opp].sort().join('|');
    let g = games.get(key); if (!g) { g = { date: sd.date, views: [] }; games.set(key, g); }
    g.views.push(sd);
  }
  const PRI = { sum: 3, schedule: 2, log: 1 };
  const pick = cands => {
    const tally = new Map();
    for (const c of cands) if (c.v != null && Number.isFinite(+c.v)) {
      const e = tally.get(+c.v) || { n: 0, pri: 0, src: c.src }; e.n++; if (PRI[c.src] > e.pri) { e.pri = PRI[c.src]; e.src = c.src; } tally.set(+c.v, e);
    }
    let best = null; for (const [v, e] of tally) if (!best || e.n > best.n || (e.n === best.n && e.pri > best.pri)) best = { v, ...e };
    return best;
  };
  const out = []; let disagree = 0, sumUsed = 0, bothSides = 0;
  for (const g of games.values()) {
    const v0 = g.views[0];
    const homeView = g.views.find(v => v.home === true) || g.views.find(v => v.home === false && false);
    let homeTeam, awayTeam, neutral = false;
    if (homeView) { homeTeam = homeView.team; awayTeam = homeView.opp; }
    else if (g.views.some(v => v.home === false)) { const a = g.views.find(v => v.home === false); homeTeam = a.opp; awayTeam = a.team; }
    else { homeTeam = v0.team; awayTeam = v0.opp; neutral = true; }
    const hc = [], ac = [];
    for (const v of g.views) {
      const mine = v.team === homeTeam ? hc : ac, theirs = v.team === homeTeam ? ac : hc;
      if (v.sumOk) mine.push({ v: v.sumPts, src: 'sum' });
      mine.push({ v: v.schedPts, src: 'schedule' }, { v: v.logPts, src: 'log' });
      theirs.push({ v: v.schedOpp, src: 'schedule' }, { v: v.logOpp, src: 'log' });
    }
    const h = pick(hc), a = pick(ac);
    if (!h || !a || h.v === a.v) { dropped.push({ team: homeTeam, date: g.date, reason: !h || !a ? 'no score' : 'tie score (impossible in NBA)' }); continue; }
    const agree = h.n >= 2 && a.n >= 2;
    if (!agree) disagree++; if (h.src === 'sum' || a.src === 'sum') sumUsed++; if (g.views.length > 1) bothSides++;
    out.push({ date: g.date, home: homeTeam, away: awayTeam, homePts: h.v, awayPts: a.v, neutral, src: h.src + '/' + a.src, agree });
  }
  out.sort((x, y) => x.date.localeCompare(y.date) || x.home.localeCompare(y.home));
  return { games: out, dropped, stats: { games: out.length, sidesSeen: sides.length, bothSidesInFixture: bothSides,
    sumSourced: sumUsed, lowAgreement: disagree, dropped: dropped.length,
    firstDate: out[0] ? out[0].date : null, lastDate: out.length ? out[out.length - 1].date : null } };
}

// ---------- Elo (538) ----------

/** Logistic Elo win probability for a rating difference (incl. HCA). @param {number} diff @returns {number} */
export const eloWinProb = diff => 1 / (1 + Math.pow(10, -diff / 400));

/** 538 MOV multiplier: ((MOV+3)^0.8)/(7.5+0.006·eloDiffWinner); eloDiffWinner includes HCA and is negative for upsets. */
export function movMultiplier(mov, eloDiffWinner, P = ELO_538) {
  const m = Math.abs(mov);
  return Math.pow(m + P.movOffset, P.movExp) / (P.movBase + P.movSlope * eloDiffWinner);
}

/** Preseason prior: carry·last + (1−carry)·1505 when last-season finals are supplied, else uniform init. */
export function eloPrior(team, priors, P = ELO_538) {
  const last = priors && Number.isFinite(priors[team]) ? priors[team] : null;
  return last == null ? P.init : P.carry * last + (1 - P.carry) * P.revertMean;
}

/**
 * Run 538 Elo over games (date order). Predictions are recorded before each game's update.
 * @param {Array} games from reconstructGames
 * @param {{priors?:Object<string,number>, params?:object}} [opts] priors = LAST SEASON's final Elo per team
 * @returns {{ratings:Object<string,number>, history:Object<string,Array<{date:string,rating:number,opp:string}>>, predictions:Array}}
 */
export function runElo(games, opts = {}) {
  const P = { ...ELO_538, ...(opts.params || {}) };
  const R = {}, H = {}; const preds = [];
  const get = t => { if (!(t in R)) { R[t] = eloPrior(t, opts.priors, P); H[t] = [{ date: null, rating: R[t], opp: null }]; } return R[t]; };
  for (const g of games || []) {
    const rh = get(g.home), ra = get(g.away);
    const hca = g.neutral ? 0 : P.hca;
    const diff = rh + hca - ra; const pHome = eloWinProb(diff);
    const homeWon = g.homePts > g.awayPts; const mov = g.homePts - g.awayPts;
    preds.push({ date: g.date, home: g.home, away: g.away, pHome, spreadHome: diff / P.eloPerPoint, homeWon, margin: mov });
    const mult = movMultiplier(mov, homeWon ? diff : -diff, P);
    const shift = P.K * mult * ((homeWon ? 1 : 0) - pHome);
    R[g.home] = rh + shift; R[g.away] = ra - shift;
    H[g.home].push({ date: g.date, rating: R[g.home], opp: g.away }); H[g.away].push({ date: g.date, rating: R[g.away], opp: g.home });
  }
  return { ratings: R, history: H, predictions: preds };
}

/** Elo matchup. @returns {{pHome:number,spreadHome:number,diff:number}|{pHome:null,reason:string}} spreadHome = expected home margin (pts) */
export function eloMatchup(ratings, home, away, { neutral = false, params } = {}) {
  const P = { ...ELO_538, ...(params || {}) };
  const h = ratings && ratings[norm(home)], a = ratings && ratings[norm(away)];
  if (!Number.isFinite(h) || !Number.isFinite(a)) return { pHome: null, spreadHome: null, reason: 'team not rated: ' + (!Number.isFinite(h) ? home : away) };
  const diff = h - a + (neutral ? 0 : P.hca);
  return { pHome: eloWinProb(diff), spreadHome: diff / P.eloPerPoint, diff };
}

// ---------- Glicko-2 ----------
const gfn = phi => 1 / Math.sqrt(1 + 3 * phi * phi / (Math.PI * Math.PI));
const Efn = (mu, muj, phij) => 1 / (1 + Math.exp(-gfn(phij) * (mu - muj)));

/**
 * One Glicko-2 rating-period update (Glickman steps 3–7), on the Glicko-2 scale.
 * @param {{mu:number,phi:number,sigma:number}} p
 * @param {Array<{mu:number,phi:number,s:number}>} results opponents (mu already shifted for venue) and scores
 * @param {number} tau @param {number} [eps]
 * @returns {{mu:number,phi:number,sigma:number}}
 */
export function glicko2Update(p, results, tau, eps = GLICKO2.eps) {
  if (!results || !results.length) return { mu: p.mu, phi: Math.sqrt(p.phi * p.phi + p.sigma * p.sigma), sigma: p.sigma };
  let vinv = 0, dsum = 0;
  for (const r of results) { const g = gfn(r.phi), E = Efn(p.mu, r.mu, r.phi); vinv += g * g * E * (1 - E); dsum += g * (r.s - E); }
  const v = 1 / vinv, delta = v * dsum;
  const a = Math.log(p.sigma * p.sigma), phi2 = p.phi * p.phi;
  const f = x => { const ex = Math.exp(x); return ex * (delta * delta - phi2 - v - ex) / (2 * (phi2 + v + ex) ** 2) - (x - a) / (tau * tau); };
  let A = a, B;
  if (delta * delta > phi2 + v) B = Math.log(delta * delta - phi2 - v);
  else { let k = 1; while (f(a - k * tau) < 0 && k < 1000) k++; B = a - k * tau; }
  let fA = f(A), fB = f(B), it = 0;
  while (Math.abs(B - A) > eps && it++ < 200) {
    const C = A + (A - B) * fA / (fB - fA), fC = f(C);
    if (fC * fB <= 0) { A = B; fA = fB; } else fA /= 2;   // "<=" per the 2022-03-22 revision
    B = C; fB = fC;
  }
  const sigma = Math.exp(A / 2);
  const phiStar = Math.sqrt(phi2 + sigma * sigma);
  const phiNew = 1 / Math.sqrt(1 / (phiStar * phiStar) + 1 / v);
  return { mu: p.mu + phiNew * phiNew * dsum, phi: phiNew, sigma };
}

const dayIndex = d => Math.floor(Date.parse(d + 'T00:00:00Z') / 86400000);

/**
 * Run Glicko-2 with rating periods of `periodDays` days. All games in a period use pre-period ratings.
 * Idle periods apply step 6 only (phi² += sigma²); RD is capped at rd0.
 * @param {Array} games @param {{params?:object, priors?:Object<string,{r:number,rd?:number}>}} [opts]
 * @returns {{ratings:Object<string,{r:number,rd:number,sigma:number}>, history:Object, predictions:Array, lastPeriod:number|null}}
 */
export function runGlicko2(games, opts = {}) {
  const P = { ...GLICKO2, ...(opts.params || {}) }; const S = P.scale, cap = P.rd0 / S, h = P.hca / S;
  const st = {}, H = {}; const preds = [];
  const list = games || []; if (!list.length) return { ratings: {}, history: {}, predictions: [], lastPeriod: null };
  const d0 = dayIndex(list[0].date); const per = d => Math.floor((dayIndex(d) - d0) / P.periodDays);
  const init = t => {
    if (st[t]) return; const pr = opts.priors && opts.priors[t];
    st[t] = { mu: ((pr && pr.r) ?? P.r0) / S - P.r0 / S + 0, phi: Math.min(cap, ((pr && pr.rd) ?? P.rd0) / S), sigma: P.sigma0, last: null };
    st[t].mu = (((pr && pr.r) ?? P.r0) - P.r0) / S;
    H[t] = [{ date: null, r: P.r0 + S * st[t].mu, rd: S * st[t].phi }];
  };
  const pre = (t, p) => { const x = st[t]; const idle = x.last == null ? 0 : Math.max(0, p - x.last - 1); return Math.min(cap, Math.sqrt(x.phi * x.phi + idle * x.sigma * x.sigma)); };
  let i = 0;
  while (i < list.length) {
    const p = per(list[i].date); const batch = [];
    while (i < list.length && per(list[i].date) === p) batch.push(list[i++]);
    for (const g of batch) { init(g.home); init(g.away); }
    const snap = {}; for (const t of new Set(batch.flatMap(g => [g.home, g.away]))) snap[t] = { mu: st[t].mu, phi: pre(t, p), sigma: st[t].sigma };
    const res = {};
    for (const g of batch) {
      const hh = g.neutral ? 0 : h; const A = snap[g.home], B = snap[g.away];
      const pHome = 1 / (1 + Math.exp(-gfn(Math.hypot(A.phi, B.phi)) * (A.mu + hh - B.mu)));
      const homeWon = g.homePts > g.awayPts;
      preds.push({ date: g.date, home: g.home, away: g.away, pHome, spreadHome: S * gfn(Math.hypot(A.phi, B.phi)) * (A.mu + hh - B.mu) / ELO_538.eloPerPoint, homeWon, margin: g.homePts - g.awayPts });
      (res[g.home] ||= []).push({ mu: B.mu - hh, phi: B.phi, s: homeWon ? 1 : 0 });
      (res[g.away] ||= []).push({ mu: A.mu + hh, phi: A.phi, s: homeWon ? 0 : 1 });
    }
    for (const t of Object.keys(res)) {
      const u = glicko2Update(snap[t], res[t], P.tau, P.eps);
      st[t] = { mu: u.mu, phi: Math.min(cap, u.phi), sigma: u.sigma, last: p };
      H[t].push({ date: batch.find(g => g.home === t || g.away === t).date, r: P.r0 + S * u.mu, rd: S * Math.min(cap, u.phi) });
    }
  }
  const lastPeriod = per(list[list.length - 1].date);
  const ratings = {};
  for (const [t, x] of Object.entries(st)) ratings[t] = { r: P.r0 + S * x.mu, rd: S * pre(t, lastPeriod + 1), sigma: x.sigma };
  return { ratings, history: H, predictions: preds, lastPeriod };
}

/** Glicko-2 matchup: p = 1/(1+exp(−g(√(φA²+φB²))·(μA+h−μB))); spread = Elo-scale effective diff / 28 (538 conversion, UNVERIFIED for Glicko). */
export function glickoMatchup(ratings, home, away, { neutral = false, params } = {}) {
  const P = { ...GLICKO2, ...(params || {}) }; const S = P.scale;
  const A = ratings && ratings[norm(home)], B = ratings && ratings[norm(away)];
  if (!A || !B) return { pHome: null, spreadHome: null, reason: 'team not rated: ' + (!A ? home : away) };
  const d = (A.r - B.r + (neutral ? 0 : P.hca)) / S; const gg = gfn(Math.hypot(A.rd, B.rd) / S);
  return { pHome: 1 / (1 + Math.exp(-gg * d)), spreadHome: S * gg * d / ELO_538.eloPerPoint, rdHome: A.rd, rdAway: B.rd };
}

// ---------- evaluation ----------
const clip = p => Math.min(1 - 1e-12, Math.max(1e-12, p));

/** Log loss / Brier / accuracy (p=0.5 scores half credit) over prediction rows. */
export function scorePredictions(rows) {
  if (!rows || !rows.length) return { n: 0, logLoss: null, brier: null, accuracy: null, spreadMAE: null };
  let ll = 0, br = 0, ac = 0, mae = 0, nm = 0;
  for (const r of rows) {
    const y = r.homeWon ? 1 : 0, p = clip(r.pHome);
    ll += -(y * Math.log(p) + (1 - y) * Math.log(1 - p)); br += (p - y) ** 2;
    ac += r.pHome === 0.5 ? 0.5 : ((r.pHome > 0.5) === !!r.homeWon ? 1 : 0);
    if (Number.isFinite(r.spreadHome) && Number.isFinite(r.margin)) { mae += Math.abs(r.spreadHome - r.margin); nm++; }
  }
  const n = rows.length;
  return { n, logLoss: ll / n, brier: br / n, accuracy: ac / n, spreadMAE: nm ? mae / nm : null };
}

function pairedLL(a, b) { // mean and SE of per-game log-loss difference a−b
  const d = a.map((r, i) => { const y = r.homeWon ? 1 : 0, p = clip(r.pHome), q = clip(b[i].pHome);
    return -(y * Math.log(p) + (1 - y) * Math.log(1 - p)) + (y * Math.log(q) + (1 - y) * Math.log(1 - q)); });
  const n = d.length; if (n < 2) return null; const m = d.reduce((s, x) => s + x, 0) / n;
  const sd = Math.sqrt(d.reduce((s, x) => s + (x - m) ** 2, 0) / (n - 1));
  return { meanDiff: m, se: sd / Math.sqrt(n), n };
}

/**
 * Rolling out-of-sample (prequential) evaluation: each game is predicted from ratings built only on earlier games.
 * @param {Array} games @param {{warmupGames?:number, elo?:object, glicko?:object, tauGrid?:number[]}} [opts]
 * warmupGames: also report the subset where both teams had ≥ this many prior games (default 5).
 */
export function evaluateRatings(games, opts = {}) {
  if (!games || !games.length) return { n: 0, reason: 'no games' };
  const warm = opts.warmupGames ?? 5;
  const E = runElo(games, opts.elo || {}), G = runGlicko2(games, opts.glicko || {});
  const base = games.map(g => ({ pHome: 0.5, homeWon: g.homePts > g.awayPts, margin: g.homePts - g.awayPts, spreadHome: 0 }));
  const cnt = {}; const mask = games.map(g => { const ok = (cnt[g.home] || 0) >= warm && (cnt[g.away] || 0) >= warm; cnt[g.home] = (cnt[g.home] || 0) + 1; cnt[g.away] = (cnt[g.away] || 0) + 1; return ok; });
  const sub = arr => arr.filter((_, i) => mask[i]);
  const block = (e, gl, b) => ({ elo: scorePredictions(e), glicko: scorePredictions(gl), baseline50: scorePredictions(b),
    eloMinusBaselineLL: pairedLL(e, b), glickoMinusBaselineLL: pairedLL(gl, b), eloMinusGlickoLL: pairedLL(e, gl) });
  const tauSweep = (opts.tauGrid || [0.3, 0.5, 0.8, 1.2]).map(tau => ({ tau, ...scorePredictions(runGlicko2(games, { params: { ...(opts.glicko && opts.glicko.params), tau } }).predictions) }));
  return { method: 'prequential one-step-ahead, date order', homeWinRate: base.filter(r => r.homeWon).length / base.length,
    all: block(E.predictions, G.predictions, base), afterWarmup: { warmupGames: warm, ...block(sub(E.predictions), sub(G.predictions), sub(base)) }, tauSweep };
}

/**
 * One-call entry: reconstruct → Elo + Glicko-2 → evaluation, with a matchup helper.
 * @param {object} daily daily.json @param {{asOf?:string, eloPriors?:object, glickoPriors?:object, warmupGames?:number}} [opts]
 * @returns {object|{ok:false,reason:string}}
 */
export function buildEloV2(daily, opts = {}) {
  const rec = reconstructGames(daily, { asOf: opts.asOf });
  if (!rec.games) return { ok: false, reason: rec.reason };
  if (!rec.games.length) return { ok: false, reason: 'no completed games reconstructed' };
  const elo = runElo(rec.games, { priors: opts.eloPriors });
  const glicko = runGlicko2(rec.games, { priors: opts.glickoPriors });
  const evaluation = evaluateRatings(rec.games, { warmupGames: opts.warmupGames, elo: { priors: opts.eloPriors }, glicko: { priors: opts.glickoPriors } });
  return {
    ok: true, label: 'UNBACKTESTED (in-season prequential eval only)', season: daily.season ?? null, asOf: opts.asOf || daily.date || null,
    prior: opts.eloPriors ? '538 carryover 0.75·last + 0.25·1505' : 'uniform 1500 (UNVERIFIED prior; no prior-season ratings supplied)',
    data: rec.stats, dropped: rec.dropped,
    elo: { ratings: elo.ratings, history: elo.history },
    glicko: { ratings: glicko.ratings, history: glicko.history },
    evaluation,
    matchup: (home, away, o = {}) => ({ elo: eloMatchup(elo.ratings, home, away, o), glicko: glickoMatchup(glicko.ratings, home, away, o) }),
  };
}
