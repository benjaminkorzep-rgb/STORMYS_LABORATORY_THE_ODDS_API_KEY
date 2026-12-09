// minutes-v2: per-player projected minutes for one NBA game from daily.json game logs.
//
// Pipeline (see docs/research/minutes-v2.md for sources and formulas):
//   1. team history: completed schedule games before the game date, de-duplicated, OT inferred from roster minutes
//   2. per-player series on the team calendar: played / absent, minutes normalised to a 48-minute game
//   3. blowout-adjusted history: regulars get back the minutes a blowout costs them; low-minute games in
//      blowouts (garbage-time inflation) are down-weighted
//   4. recency-weighted baseline (EWMA, half-life 10 player-games) blended with last-5, blend weight raised
//      when a trend (last 5 vs last 15) is detected
//   5. absence spells -> games-since-return ramp-up
//   6. role detection (starter / rotation / fringe / dnp-cd) and appearance probability
//   7. availability (injury status) -> hard outs and questionable scenarios
//   8. team constraint: expected team minutes = 240 + 25·E[OT periods] (iterative fit with caps, position affinity)
//   9. game-script shift: expected blowout loss for regulars handed to the bench (conserves the team total)
//  10. distribution: point mass at 0 (does not play) + normal truncated to [0, 48]; mean, sd, p10/p50/p90
//
// Pure, deterministic, no I/O, no `node:` imports. UNBACKTESTED except the small in-fixture walk-forward in
// backtestMinutes(); every coefficient below is a prior with its source or an UNVERIFIED label.
import { clamp, normCdf } from '../math.js';
import { normStatus, STATUS_PRIOR, baselineMinutes as v1Baseline, solveTeamMinutes as v1Solve } from '../minutes.js';

export const MINUTES_V2_VERSION = '2.0.0-priors';
export const STATUS_LINE = 'minutes-v2 has not been backtested beyond a small in-fixture walk-forward; every coefficient is a prior.';

/**
 * Model parameters. Sources: docs/research/minutes-v2.md §Parameters.
 * @type {Readonly<Record<string, any>>}
 */
export const PARAMS = Object.freeze({
  regulationMinutes: 240,            // 5 players × 48 min
  otMinutes: 25,                     // 5 players × 5 min per OT period
  defaultPOT: 0.06,                  // engine v1 sim P(OT) on the live slate is 0.051–0.060
  marginSd: 12.5,                    // engine v1 sim MARGIN_SD (Winston: final margins ~12 pts around the spread)
  // Minutes a 30+ mpg regular loses vs a close game, by |final margin|. Anchors from Project Punt 2025-26 count:
  // within 10 = +1.8, 11–19 = −0.4/0.0, 20+ = −3.8 (vs own average) → 0 / 2.0 / 5.6 relative to close games.
  // x positions of the anchors (15, 22) are bin midpoints: UNVERIFIED.
  blowoutCurve: [[10, 0], [15, 2.0], [22, 5.6]],
  regularLo: 12, regularHi: 30,      // share of the regular effect a player carries: 0 at 12 min, 1 at 30 min (UNVERIFIED)
  regularGameMin: 20,                // a played game with ≥ 20 min gets the additive correction (UNVERIFIED)
  garbageDownweight: 0.6,            // low-minute game weight × (1 − 0.6·clamp((|m|−10)/12)) (UNVERIFIED)
  seasonHalfLife: 10,                // player-games (UNVERIFIED; v1 uses 3)
  maxHistory: 30,
  recentWeight: 0.25,                // RotoGrinders baseline: 0.75·season + 0.25·last-5
  recentWeightTrend: 0.6,            // when a role is changing "recent games beat the season line" (Stokastic); 0.6 UNVERIFIED
  trendZ: 1.64, trendMinDelta: 3, trendMinGames: 8,
  gapGames: 3,                       // ≥ 3 consecutive team games missed = absence spell (UNVERIFIED)
  rampPreMin: 20,                    // ramp only for players whose pre-absence baseline ≥ 20 min
  ramp: [0.72, 0.85, 0.93],          // multiplier on pre-absence baseline for return games 1, 2, 3 (UNVERIFIED; "34 → 24 first week back" anecdote = 0.71)
  rampSdFrac: 0.15,
  roleStarterMin: 26, roleRotationMin: 12, roleRotationApp: 0.6, roleDnpApp: 0.25, appWindow: 10, dnpWindow: 8,
  sdPrior: { starter: 4.5, rotation: 5.5, fringe: 5.0, 'dnp-cd': 4.0 }, // UNVERIFIED
  sdShrinkK: 5, sdFloor: 2.0,
  capMax: 44, capOverMax: 4,         // per-player ceiling: min(44, max observed + 4) (v1 uses min(42, p95 + 4))
  posSim: { same: 1.0, adjacent: 0.6, far: 0.35 }, // UNVERIFIED (v1: 1 / 0.55 / 0.2)
  hardOutP: 0.05,                    // status prior ≤ 0.05 → treated as out
  certainP: 0.95,                    // status prior ≥ 0.95 → treated as playing
  maxMinutes: 48,
});

const pdf = z => Math.exp(-z * z / 2) / Math.sqrt(2 * Math.PI);
const r1 = x => (x == null || !isFinite(x) ? null : Math.round(x * 10) / 10);
const r3 = x => (x == null || !isFinite(x) ? null : Math.round(x * 1000) / 1000);
const dateOf = d => (d ? String(d).slice(0, 10) : null);

/** Position group: guard / wing / big. @param {string} pos */
export function posGroup(pos) { const p = String(pos || '').toUpperCase(); if (p.includes('C')) return 'big'; if (p.includes('F')) return 'wing'; return 'guard'; }
function posSim(a, b, P = PARAMS) { const ga = posGroup(a), gb = posGroup(b); if (ga === gb) return P.posSim.same; if (ga === 'wing' || gb === 'wing') return P.posSim.adjacent; return P.posSim.far; }

/**
 * Overtime periods implied by the summed roster minutes of one game. Logs are integer minutes, so a regulation
 * game sums to ~236–242; one OT adds 25. Below 255 we assume no OT (traded-away players are missing from rosters).
 * @param {number} sumMin
 * @returns {number}
 */
export function inferOT(sumMin) { if (!(sumMin >= 255)) return 0; return Math.max(1, Math.round((sumMin - 240) / 25)); }

/**
 * Minutes a full regular loses versus a close game, by absolute final margin (piecewise-linear, flat beyond 22).
 * @param {number} absMargin
 * @param {Readonly<Record<string, any>>} [P]
 */
export function blowoutShift(absMargin, P = PARAMS) {
  const c = P.blowoutCurve; const a = Math.abs(absMargin || 0);
  if (a <= c[0][0]) return 0;
  for (let i = 1; i < c.length; i++) if (a <= c[i][0]) { const [x0, y0] = c[i - 1], [x1, y1] = c[i]; return y0 + (y1 - y0) * (a - x0) / (x1 - x0); }
  return c[c.length - 1][1];
}
/** Share (0..1) of the regular blowout effect a player with `min` minutes carries. */
export const regularShare = (min, P = PARAMS) => clamp((min - P.regularLo) / (P.regularHi - P.regularLo), 0, 1);

/**
 * Mean and variance of blowoutShift(|M|) for M ~ N(mu, sd) (41-point grid over ±4 sd).
 * @param {number} mu expected margin (team perspective; sign irrelevant)
 * @param {number} sd
 */
export function expectedBlowout(mu = 0, sd = PARAMS.marginSd, P = PARAMS) {
  let w = 0, m1 = 0, m2 = 0; const n = 41;
  for (let i = 0; i < n; i++) { const z = -4 + 8 * i / (n - 1); const wt = pdf(z); const d = blowoutShift(Math.abs(mu + sd * z), P); w += wt; m1 += wt * d; m2 += wt * d * d; }
  const mean = m1 / w; return { mean, var: Math.max(0, m2 / w - mean * mean) };
}

/**
 * Completed team games strictly before `beforeDate`, newest first, de-duplicated by date, with margin and OT.
 * @param {{schedule?: any[], players?: any[]}} team daily.json team
 * @param {string|null} beforeDate YYYY-MM-DD (exclusive); null = all
 * @returns {{date:string, margin:number, ot:number, scale:number, oppAbbr?:string}[]}
 */
export function teamGames(team, beforeDate = null) {
  const seen = new Set(); const games = [];
  const sched = [...(team?.schedule || [])].filter(s => s && s.date).sort((a, b) => String(b.date).localeCompare(String(a.date)));
  for (const s of sched) {
    const d = dateOf(s.date);
    if (s.pts == null || s.opp == null || seen.has(d) || (beforeDate && d >= beforeDate)) continue;
    seen.add(d); games.push({ date: d, margin: s.pts - s.opp, oppAbbr: s.oppAbbr });
  }
  const sums = {};
  for (const p of team?.players || []) { const dd = new Set(); for (const r of p.log || []) { const d = dateOf(r?.date); if (!d || dd.has(d)) continue; dd.add(d); sums[d] = (sums[d] || 0) + (+r.min || 0); } }
  for (const g of games) { g.ot = inferOT(sums[g.date]); g.scale = PARAMS.regulationMinutes / (PARAMS.regulationMinutes + PARAMS.otMinutes * g.ot); }
  return games;
}

/**
 * Player's game-by-game series aligned to the team calendar (newest first). Log rows on dates outside the team
 * schedule (e.g. games for a previous team) are kept as played games with `team:false`.
 * Each played row carries `min` (normalised to 48-minute game), `adjMin` (blowout-adjusted) and `w` (garbage weight).
 */
export function playerSeries(player, games, beforeDate = null, P = PARAMS) {
  const byDate = new Map();
  for (const r of player?.log || []) { const d = dateOf(r?.date); if (d && !byDate.has(d) && (!beforeDate || d < beforeDate)) byDate.set(d, r); }
  const teamDates = new Set(games.map(g => g.date)); const rows = [];
  for (const g of games) { const r = byDate.get(g.date); const played = !!r && +r.min > 0; rows.push({ date: g.date, team: true, played, rawMin: played ? +r.min : 0, min: played ? +r.min * g.scale : 0, margin: g.margin, ot: g.ot }); }
  for (const [d, r] of byDate) if (!teamDates.has(d) && +r.min > 0) {
    const m = r.teamPts != null && r.oppPts != null ? r.teamPts - r.oppPts : 0;
    rows.push({ date: d, team: false, played: true, rawMin: +r.min, min: +r.min, margin: m, ot: 0 });
  }
  rows.sort((a, b) => b.date.localeCompare(a.date));
  for (const r of rows) if (r.played) {
    const a = Math.abs(r.margin);
    if (r.min >= P.regularGameMin) { r.adjMin = Math.min(P.maxMinutes, r.min + blowoutShift(a, P) * regularShare(r.min, P)); r.w = 1; }
    else { r.adjMin = r.min; r.w = 1 - P.garbageDownweight * clamp((a - 10) / 12, 0, 1); }
  }
  return rows;
}

function wMean(rows, hl, key = 'adjMin') {
  let n = 0, d = 0; rows.forEach((r, k) => { const w = Math.pow(0.5, k / hl) * (r.w ?? 1); n += w * r[key]; d += w; });
  return d ? n / d : NaN;
}
function wSd(rows, mu, hl) {
  let n = 0, d = 0; rows.forEach((r, k) => { const w = Math.pow(0.5, k / hl) * (r.w ?? 1); n += w * (r.adjMin - mu) ** 2; d += w; });
  return d && rows.length > 1 ? Math.sqrt(n / d * rows.length / (rows.length - 1)) : NaN;
}
const avg = a => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN);

/**
 * Absence spells on the team calendar. Returns the most recent spell of ≥ gapGames consecutive missed team games,
 * how many games the player has played since (0 = the upcoming game would be the first back), and the
 * pre-absence baseline (weighted adjusted minutes before the spell).
 * @returns {{gamesBack:number, gap:number, preBaseline:number|null, preRows:any[], postRows:any[], spellDates:string[]}|null}
 */
export function detectReturn(rows, P = PARAMS) {
  const t = rows.filter(r => r.team); if (!t.length || !t.some(r => r.played)) return null;
  let i = 0, back = 0; const post = [];
  while (i < t.length) {
    if (t[i].played) { back++; post.push(t[i]); i++; continue; }
    let L = 0; while (i + L < t.length && !t[i + L].played) L++;
    if (L >= P.gapGames) {
      const olderDates = new Set(t.slice(i + L).map(r => r.date));
      const preRows = rows.filter(r => r.played && (olderDates.has(r.date) || (!r.team && r.date < t[i + L - 1].date))).slice(0, 10);
      const pre = preRows.length ? wMean(preRows, P.seasonHalfLife) : null;
      return { gamesBack: back, gap: L, preBaseline: pre, preRows, postRows: post, spellDates: t.slice(i, i + L).map(r => r.date) };
    }
    i += L;
  }
  return null;
}

/**
 * Trend: mean of last 5 vs last 15 played games (adjusted minutes). z uses Var(m5 − m15) = σ²(1/5 − 1/15).
 * @returns {{last5:number, last15:number, delta:number, z:number, label:'rising'|'falling'|'stable'|'insufficient'}}
 */
export function trendOf(played, P = PARAMS) {
  const xs = played.map(r => r.adjMin); const l5 = avg(xs.slice(0, 5)), l15 = avg(xs.slice(0, 15));
  if (xs.length < P.trendMinGames) return { last5: l5, last15: l15, delta: l5 - l15, z: 0, label: 'insufficient' };
  const s15 = Math.sqrt(xs.slice(0, 15).reduce((s, x) => s + (x - l15) ** 2, 0) / (Math.min(15, xs.length) - 1)) || 1;
  const n15 = Math.min(15, xs.length); const se = s15 * Math.sqrt(1 / 5 - 1 / n15) || 1;
  const delta = l5 - l15, z = delta / se;
  const label = Math.abs(delta) >= P.trendMinDelta && Math.abs(z) >= P.trendZ ? (delta > 0 ? 'rising' : 'falling') : 'stable';
  return { last5: l5, last15: l15, delta, z, label };
}

/**
 * Per-player history summary before the projection (no team constraint, no availability).
 * @param {object} player daily.json player
 * @param {object[]} games output of teamGames()
 * @param {{beforeDate?: string|null, params?: object}} [opts]
 */
export function playerBaseline(player, games, { beforeDate = null, params = PARAMS } = {}) {
  const P = params; const rows = playerSeries(player, games, beforeDate, P);
  const played = rows.filter(r => r.played).slice(0, P.maxHistory);
  const teamRows = rows.filter(r => r.team);
  if (!played.length) {
    return { games: 0, role: 'dnp-cd', pApp: 0.05, mu: 4, sdHist: P.sdPrior['dnp-cd'], cap: 20, trend: { label: 'insufficient' }, ret: null, appRate: 0, eligible: teamRows.length,
      seasonEwma: null, last5: null, last15: null, rgBaseline: null, ramp: null, reason: 'no games logged' };
  }
  const ret = detectReturn(rows, P);
  const injurySpell = ret && ret.preBaseline != null && ret.preBaseline >= P.rampPreMin;
  // Appearance rate over the last appWindow eligible team games: skip an injury spell of a rotation player and
  // the team games before the player's first appearance (signing / debut).
  const firstPlayed = [...rows].reverse().find(r => r.played)?.date;
  const skip = new Set(injurySpell ? ret.spellDates : []);
  const eligible = teamRows.filter(r => !skip.has(r.date) && r.date >= firstPlayed).slice(0, P.appWindow);
  const appeared = eligible.filter(r => r.played).length;
  const appRate = eligible.length ? appeared / eligible.length : 1;
  const recentAppear = eligible.slice(0, P.dnpWindow).some(r => r.played);

  const tr = trendOf(played, P);
  const seasonEwma = wMean(played, P.seasonHalfLife);
  const wR = tr.label === 'rising' || tr.label === 'falling' ? P.recentWeightTrend : P.recentWeight;
  let mu = (1 - wR) * seasonEwma + wR * tr.last5;
  const rawSeason = avg(played.map(r => r.rawMin)), rawL5 = avg(played.slice(0, 5).map(r => r.rawMin));
  const rgBaseline = 0.75 * rawSeason + 0.25 * rawL5;

  let ramp = null, sdRows = played;
  if (injurySpell && ret.gamesBack < P.ramp.length) {
    const f = P.ramp[ret.gamesBack]; const lastPost = ret.postRows.length ? ret.postRows[0].played && playedAdj(ret.postRows[0]) : null;
    const rampMu = f * ret.preBaseline;
    mu = Math.max(rampMu, lastPost || 0);
    ramp = { gamesBack: ret.gamesBack, gap: ret.gap, factor: f, preBaseline: ret.preBaseline };
    sdRows = ret.preRows.length >= 3 ? ret.preRows : played;
  }
  const sdObs = wSd(sdRows, wMean(sdRows, P.seasonHalfLife), P.seasonHalfLife);
  let role;
  if (!recentAppear || appRate < P.roleDnpApp) role = injurySpell && ret.gamesBack === 0 ? (player.starter || ret.preBaseline >= P.roleStarterMin ? 'starter' : 'rotation') : 'dnp-cd';
  else if (player.starter || mu >= P.roleStarterMin) role = 'starter';
  else if (mu >= P.roleRotationMin && appRate >= P.roleRotationApp) role = 'rotation';
  else role = 'fringe';
  const n = sdRows.length; const prior = P.sdPrior[role];
  const sdHist = Math.max(P.sdFloor, isFinite(sdObs) ? Math.sqrt((n * sdObs ** 2 + P.sdShrinkK * prior ** 2) / (n + P.sdShrinkK)) : prior);
  const pApp = role === 'starter' ? 1 : role === 'rotation' ? Math.max(0.85, (appeared + 2) / (eligible.length + 2)) : (appeared + 0.5) / (eligible.length + 1);
  const maxObs = Math.max(...played.map(r => r.min));
  const cap = Math.min(P.capMax, maxObs + P.capOverMax, P.maxMinutes);
  return { games: played.length, role, pApp, mu: Math.min(mu, cap), sdHist, cap, trend: tr, ret, ramp, appRate, eligible: eligible.length,
    seasonEwma, last5: tr.last5, last15: tr.last15, rgBaseline, wRecent: wR, reason: null };
}
const playedAdj = r => (r.played ? r.adjMin : null);

/**
 * Iterative fit of expected minutes to a team target with caps and position affinity to the absent players.
 * Exported for tests. `entries`: [{id, e, cap, pos}] with e and cap in expected-minute units.
 * @returns {{alloc: Record<string, number>, met: boolean}}
 */
export function fitToTarget(entries, outSet, target, P = PARAMS) {
  const avail = entries.filter(x => !outSet.has(x.id)), outs = entries.filter(x => outSet.has(x.id));
  const V = outs.reduce((s, x) => s + x.e, 0);
  const aff = {}; for (const x of avail) aff[x.id] = V > 0 ? outs.reduce((s, k) => s + k.e * posSim(x.pos, k.pos, P), 0) / V : 1;
  const m = {}; for (const x of avail) m[x.id] = Math.min(x.e, x.cap);
  for (let it = 0; it < 80; it++) {
    const total = avail.reduce((s, x) => s + m[x.id], 0); const diff = target - total;
    if (Math.abs(diff) < 0.01) break;
    let W = 0; const w = {};
    for (const x of avail) {
      w[x.id] = diff > 0 ? (m[x.id] < x.cap - 1e-9 ? (m[x.id] + 1) * aff[x.id] : 0) : m[x.id];
      W += w[x.id];
    }
    if (W <= 0) break;
    for (const x of avail) m[x.id] = clamp(m[x.id] + diff * w[x.id] / W, 0, x.cap);
  }
  const total = avail.reduce((s, x) => s + m[x.id], 0);
  return { alloc: m, met: Math.abs(total - target) < 0.5 };
}

/**
 * Quantiles of the mixture "0 with prob 1−p, else N(mu, sd) truncated to [0, max]".
 * @param {number} p probability of playing
 * @param {number} mu conditional mean (pre-truncation location)
 * @param {number} sd
 * @param {number[]} qs quantile levels
 */
export function mixtureQuantiles(p, mu, sd, qs = [0.1, 0.5, 0.9], max = PARAMS.maxMinutes) {
  if (!(p > 0) || !(sd > 0)) return qs.map(() => (p > 0 ? clamp(mu, 0, max) : 0));
  const lo = normCdf((0 - mu) / sd), hi = normCdf((max - mu) / sd), Z = hi - lo || 1e-12;
  const F = x => (1 - p) + p * (normCdf((x - mu) / sd) - lo) / Z;
  return qs.map(q => {
    if (q <= 1 - p) return 0;
    let a = 0, b = max; for (let i = 0; i < 50; i++) { const c = (a + b) / 2; if (F(c) < q) a = c; else b = c; }
    return (a + b) / 2;
  });
}

/**
 * Project minutes for one team in one game.
 * @param {object} team daily.json team ({abbr, players, schedule})
 * @param {object} [opts]
 * @param {string} [opts.gameDate] YYYY-MM-DD of the game (history strictly before it); default: after all games
 * @param {Record<string,string>} [opts.statuses] player id → injury status (ESPN wording); missing = Active
 * @param {number} [opts.expMargin] expected final margin for this team (+ = favoured); default 0
 * @param {number} [opts.marginSd]
 * @param {number} [opts.pOT]
 * @param {object} [opts.params]
 * @returns {object|null} team projection, or {players:[], reason} when data is missing
 */
export function projectTeamMinutes(team, { gameDate = null, statuses = {}, expMargin = 0, marginSd = PARAMS.marginSd, pOT = PARAMS.defaultPOT, params = PARAMS } = {}) {
  const P = params;
  if (!team || !Array.isArray(team.players) || !team.players.length) return { team: team?.abbr ?? null, players: [], reason: 'no roster in daily.json' };
  const gd = dateOf(gameDate);
  const games = teamGames(team, gd);
  if (!games.length) return { team: team.abbr, players: [], reason: 'no completed team games before the game date' };
  const target = P.regulationMinutes + P.otMinutes * (isFinite(pOT) ? pOT : P.defaultPOT);

  // 1. baselines + availability
  const pl = team.players.map(p => {
    const b = playerBaseline(p, games, { beforeDate: gd, params: P });
    const st = normStatus(statuses?.[String(p.id)] ?? p.status);
    const pStatus = STATUS_PRIOR[st] ?? 0.995;
    const hardOut = pStatus <= P.hardOutP;
    const q = !hardOut && pStatus < P.certainP;
    // pPlayStatus: status prior used for play probability; near-certain statuses count as 1 so the team sum holds.
    return { p, id: String(p.id), b, status: st, pStatus, pS: hardOut ? 0 : q ? pStatus : 1, hardOut, q, e: b.pApp * b.mu, capE: b.pApp * b.cap };
  });
  const entries = pl.map(x => ({ id: x.id, e: x.e, cap: x.capE, pos: x.p.pos }));
  const hardOuts = new Set(pl.filter(x => x.hardOut).map(x => x.id));
  const Q = pl.filter(x => x.q);

  // 2. constraint: all-questionables-in fit + first-order correction for each questionable player sitting
  const base = fitToTarget(entries, hardOuts, target, P);
  const ifOut = {};
  for (const j of Q) ifOut[j.id] = fitToTarget(entries, new Set([...hardOuts, j.id]), target, P).alloc;
  const cond = {}; // expected minutes conditional on own status = playing
  for (const x of pl) {
    if (x.hardOut) { cond[x.id] = 0; continue; }
    let v = base.alloc[x.id];
    for (const j of Q) if (j.id !== x.id) v += (1 - j.pStatus) * ((ifOut[j.id][x.id] ?? 0) - base.alloc[x.id]);
    cond[x.id] = Math.max(0, v);
  }

  // 3. game script: expected blowout loss for regulars, handed to the bench (expected-minute conservation)
  const eb = expectedBlowout(expMargin, marginSd, P);
  const live = pl.filter(x => !x.hardOut);
  const muPlay = {}, loss = {}, gain = {};
  for (const x of live) { muPlay[x.id] = x.b.pApp > 0 ? cond[x.id] / x.b.pApp : 0; }
  let Ltot = 0;
  for (const x of live) {
    const s = regularShare(muPlay[x.id], P); loss[x.id] = s * eb.mean;
    const pp = x.pS * x.b.pApp; Ltot += pp * loss[x.id];
    x.gw = pp * (1 - s) * (x.b.role === 'dnp-cd' ? 0.5 : 1);
  }
  // hand the expected loss to the bench in proportion to gw, respecting caps (overflow re-distributed)
  for (const x of live) gain[x.id] = 0;
  let rem = Ltot;
  for (let it = 0; it < 20 && rem > 1e-6; it++) {
    const open = live.filter(x => x.gw > 0 && muPlay[x.id] - loss[x.id] + gain[x.id] < x.b.cap - 1e-6);
    const W = open.reduce((s, x) => s + x.gw, 0); if (W <= 0) break;
    let used = 0;
    for (const x of open) {
      const pp = x.pS * x.b.pApp; const head = x.b.cap - (muPlay[x.id] - loss[x.id] + gain[x.id]);
      const addCond = Math.min(head, rem * x.gw / W / pp); gain[x.id] += addCond; used += addCond * pp;
    }
    rem -= used;
  }

  // 4. per-player output
  const players = pl.map(x => {
    const b = x.b; const pPlay = x.hardOut ? 0 : x.pS * b.pApp;
    const preScript = x.hardOut ? 0 : muPlay[x.id];
    let mu = x.hardOut ? 0 : Math.min(b.cap, Math.max(0, preScript - loss[x.id] + gain[x.id]));
    const s = regularShare(preScript, P);
    const gainSd = eb.mean > 0 ? (gain[x.id] || 0) * Math.sqrt(eb.var) / eb.mean : 0;
    const rampVar = b.ramp ? (P.rampSdFrac * mu) ** 2 : 0;
    const sd = x.hardOut ? 0 : Math.sqrt(b.sdHist ** 2 + s * s * eb.var + gainSd ** 2 + rampVar);
    const [p10, p50, p90] = mixtureQuantiles(pPlay, mu, sd);
    const redistribution = x.hardOut ? 0 : preScript - (b.pApp > 0 ? Math.min(b.mu, b.cap) : 0);
    const comp = { seasonEwma: r1(b.seasonEwma), last5: r1(b.last5), last15: r1(b.last15), rgBaseline: r1(b.rgBaseline), historyMean: r1(b.mu),
      trend: b.trend?.label ?? 'insufficient', trendDelta: r1(b.trend?.delta), trendZ: r1(b.trend?.z), appRate: r3(b.appRate), pApp: r3(b.pApp),
      gamesSinceReturn: b.ret ? b.ret.gamesBack : null, absenceGames: b.ret ? b.ret.gap : null, ramp: b.ramp ? r3(b.ramp.factor) : null,
      preAbsenceBaseline: b.ramp ? r1(b.ramp.preBaseline) : null, redistribution: r1(redistribution), blowoutAdj: x.hardOut ? 0 : r1(gain[x.id] - loss[x.id]), cap: r1(b.cap) };
    return { id: x.id, name: x.p.name, pos: x.p.pos ?? null, starter: !!x.p.starter, status: x.status, pStatus: r3(x.pStatus), role: x.hardOut ? 'out' : b.role,
      pPlay: r3(pPlay), mean: r1(pPlay * mu), meanIfPlays: r1(mu), sd: r1(sd), p10: r1(p10), p50: r1(p50), p90: r1(p90), games: b.games,
      components: comp, reason: reasonOf(x, comp, b) };
  }).sort((a, b) => b.mean - a.mean);

  // 5. "if X sits" panels for questionable players: who gains (conditional minutes)
  const ifSits = Q.map(j => {
    const deltas = pl.filter(x => !x.hardOut && x.id !== j.id).map(x => ({ id: x.id, name: x.p.name, delta: r1(x.b.pApp > 0 ? ((ifOut[j.id][x.id] ?? 0) - base.alloc[x.id]) / x.b.pApp : 0) }))
      .filter(d => d.delta >= 0.5).sort((a, b) => b.delta - a.delta).slice(0, 5);
    return { id: j.id, name: j.p.name, status: j.status, pStatus: r3(j.pStatus), minutesIfPlays: r1(muPlay[j.id]), beneficiaries: deltas };
  });

  const hist = games.filter(g => Math.abs(g.margin) < 15).slice(0, 10).map(g => team.players.filter(p => (p.log || []).some(r => dateOf(r.date) === g.date && +r.min >= 10)).length);
  const sumMean = players.reduce((s, x) => s + (x.mean || 0), 0);
  return {
    team: team.abbr ?? null, version: MINUTES_V2_VERSION, gameDate: gd, target: r1(target), pOT: r3(pOT), expMargin: r1(expMargin),
    pBlowoutLoss: r1(eb.mean), sumMean: r1(sumMean), constraintMet: base.met,
    rotationSize: { projected: players.filter(x => x.pPlay >= 0.5 && x.meanIfPlays >= 10).length, historical: hist.length ? r1(avg(hist)) : null },
    players, ifSits, reason: base.met ? null : 'available players hit their caps before the team target; team total below target',
  };
}

function reasonOf(x, c, b) {
  if (x.hardOut) return `${x.status}: not projected to play`;
  const parts = [`${b.role}`];
  if (b.reason) parts.push(b.reason);
  if (b.games) parts.push(`EWMA ${c.seasonEwma} (blowout-adj), L5 ${c.last5}`);
  if (c.trend === 'rising' || c.trend === 'falling') parts.push(`trend ${c.trend} ${c.trendDelta > 0 ? '+' : ''}${c.trendDelta} (L5 vs L15, z=${c.trendZ})`);
  if (b.ramp) parts.push(`return game ${b.ramp.gamesBack + 1} after ${b.ramp.gap} missed: ×${c.ramp} of ${c.preAbsenceBaseline}`);
  if (b.role === 'fringe' || b.role === 'dnp-cd') parts.push(`appears in ${Math.round(100 * b.appRate)}% of recent games`);
  if (Math.abs(c.redistribution) >= 0.5) parts.push(`${c.redistribution > 0 ? '+' : ''}${c.redistribution} team-total fit${c.redistribution > 0 ? ' (absences)' : ''}`);
  if (Math.abs(c.blowoutAdj) >= 0.3) parts.push(`${c.blowoutAdj > 0 ? '+' : ''}${c.blowoutAdj} game script`);
  if (x.q) parts.push(`${x.status} (plays ${Math.round(100 * x.pStatus)}%)`);
  return parts.join('; ');
}

/**
 * Project both teams of a game.
 * @param {{home: object, away: object, gameDate?: string, statuses?: Record<string,string>, expMarginHome?: number, marginSd?: number, pOT?: number, params?: object}} args
 * @returns {{home: object|null, away: object|null, version: string, status: string}}
 */
export function projectGameMinutes({ home, away, gameDate = null, statuses = {}, expMarginHome = 0, marginSd = PARAMS.marginSd, pOT = PARAMS.defaultPOT, params = PARAMS } = {}) {
  const em = isFinite(expMarginHome) ? expMarginHome : 0;
  return {
    version: MINUTES_V2_VERSION, status: STATUS_LINE,
    home: home ? projectTeamMinutes(home, { gameDate, statuses, expMargin: em, marginSd, pOT, params }) : null,
    away: away ? projectTeamMinutes(away, { gameDate, statuses, expMargin: -em, marginSd, pOT, params }) : null,
  };
}

/**
 * Convenience adapter for a snapshot game (latest.json `games[i]`) plus daily.json.
 * Statuses from game.injuries; expected margin from analysis.margin.mean, else −odds.spreadHome; pOT from analysis.
 * @returns {object|null} projectGameMinutes() result, or {home:null, away:null, reason}
 */
export function fromSnapshotGame(daily, game) {
  if (!daily?.teams || !game?.home?.abbr || !game?.away?.abbr) return { home: null, away: null, reason: 'missing daily.json teams or game teams' };
  const statuses = {}; for (const i of game.injuries || []) if (i?.id) statuses[String(i.id)] = i.status;
  const a = game.analysis || {};
  const expMarginHome = a.margin?.mean ?? (game.odds?.spreadHome != null ? -game.odds.spreadHome : 0);
  const out = projectGameMinutes({ home: daily.teams[game.home.abbr], away: daily.teams[game.away.abbr], gameDate: dateOf(game.date), statuses,
    expMarginHome, marginSd: a.margin?.sd ?? PARAMS.marginSd, pOT: a.pOT ?? PARAMS.defaultPOT });
  if (!out.home) out.reason = `no daily.json entry for ${game.home.abbr}`;
  else if (!out.away) out.reason = `no daily.json entry for ${game.away.abbr}`;
  return out;
}

/**
 * Walk-forward check on daily.json: for each team's last `lastN` completed games, project with history strictly
 * before the game, using oracle availability (players who logged minutes = Active, everyone else = Out) and a
 * neutral expected margin. Scores minutes-if-plays against actual minutes for players who played.
 * Comparators: engine v1 (baselineMinutes + solveTeamMinutes, rotation filter as in index.js), last-5 average,
 * RotoGrinders 0.75·season + 0.25·last-5.
 * @returns {{n:number, games:number, models: Record<string, {mae:number, rmse:number, bias:number}>}}
 */
export function backtestMinutes(daily, { lastN = 5, pOT = PARAMS.defaultPOT } = {}) {
  const err = { v2: [], v1: [], last5: [], rg: [] }; let nGames = 0;
  for (const team of Object.values(daily?.teams || {})) {
    const dates = teamGames(team).slice(0, lastN).map(g => g.date);
    for (const D of dates) {
      const actual = {}; for (const p of team.players || []) { const r = (p.log || []).find(x => dateOf(x.date) === D); if (r && +r.min > 0) actual[String(p.id)] = +r.min; }
      if (!Object.keys(actual).length) continue;
      const statuses = {}; for (const p of team.players || []) if (actual[String(p.id)] == null) statuses[String(p.id)] = 'Out';
      const v2 = projectTeamMinutes(team, { gameDate: D, statuses, pOT });
      if (!v2.players?.length) continue; nGames++;
      // v1 as wired in index.js prepTeam/evalScenario
      const prep = (team.players || []).map(p => { const log = (p.log || []).filter(r => dateOf(r.date) < D); return { ...p, id: String(p.id), log, base: v1Baseline({ ...p, log }) }; })
        .filter(p => p.base.mean >= 6 || p.starter).sort((a, b) => b.base.mean - a.base.mean).slice(0, 13);
      const outIds = new Set(prep.filter(p => actual[p.id] == null).map(p => p.id));
      const v1 = v1Solve(prep, outIds, { pOT });
      for (const [id, act] of Object.entries(actual)) {
        const pv = v2.players.find(x => x.id === id); const p = team.players.find(x => String(x.id) === id);
        const hist = (p.log || []).filter(r => dateOf(r.date) < D && +r.min > 0).sort((a, b) => b.date.localeCompare(a.date));
        const l5 = hist.length ? avg(hist.slice(0, 5).map(r => +r.min)) : 0;
        const rg = hist.length ? 0.75 * avg(hist.map(r => +r.min)) + 0.25 * l5 : 0;
        err.v2.push((pv?.meanIfPlays ?? 0) - act); err.v1.push((v1[id] ?? 0) - act); err.last5.push(l5 - act); err.rg.push(rg - act);
      }
    }
  }
  const stat = e => ({ mae: r3(avg(e.map(Math.abs))), rmse: r3(Math.sqrt(avg(e.map(x => x * x)))), bias: r3(avg(e)) });
  return { n: err.v2.length, games: nGames, models: Object.fromEntries(Object.entries(err).map(([k, e]) => [k, stat(e)])) };
}
