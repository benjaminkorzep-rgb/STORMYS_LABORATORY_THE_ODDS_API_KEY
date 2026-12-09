// v2/usage — player usage rate (USG%), decayed + shrunk estimate, redistribution of a missing player's
// possessions (proportional / positional / learned-from-WOWY) and the usage–efficiency (TS%) tradeoff.
//
// Pure ES module, zero dependencies, deterministic, no `node:` imports. Every function returns
// `null` / `{ ok:false, reason }` on missing data instead of throwing.
// UNBACKTESTED: nothing here is an "edge"; see docs/research/usage.md for sources and open tests.

/** Default parameters. Each one is sourced or labelled UNVERIFIED in docs/research/usage.md. */
export const USAGE_PARAMS = Object.freeze({
  halfLifeGames: 17,      // UNVERIFIED prior: copied from v1 HALF_LIFE.usage (core/engine/ratings.js); settle by split-half log-loss on next-10-game USG.
  kUsgPlays: 200,         // UNVERIFIED prior: shrinkage weight, in team plays the player was on court for (~3 games of 30 min).
  kTsa: 100,              // UNVERIFIED prior: TS% shrinkage weight in true-shooting attempts (v1 uses ~75 TSA).
  kTovPlays: 150,         // UNVERIFIED prior: shrinkage for turnover share of plays.
  kWowyGames: 8,          // UNVERIFIED prior: games-without needed for the learned WOWY delta to get 50% weight.
  minCompleteMin: 230,    // a team-date counts as complete when summed player minutes ≥ 230 of 240 (regulation).
  maxMinutes: 40,         // fallback minutes redistribution cap per player.
  maxAbsTsShift: 0.08,    // clamp on the usage-driven TS change (guard rail, not a finding).
  fallbackUsg: 0.20,      // exact league mean by construction (five players share 100% of plays).
  fallbackTs: 0.57,       // used only when the league baseline cannot be computed from data.
  fallbackTovShare: 0.12, // UNVERIFIED; used only when no league baseline is available.
  ftaFactor: 0.44,        // Basketball-Reference USG% / TS% FTA weight.
});

/** Positional affinity for the 'positional' redistribution (UNVERIFIED prior; settle with WOWY fits by position pair). */
export const POS_AFFINITY = Object.freeze({
  G: { G: 2, F: 1, C: 0.5 },
  F: { G: 1, F: 2, C: 1 },
  C: { G: 0.5, F: 1, C: 2 },
});

/**
 * Usage–efficiency curves: ORtg points (per 100 possessions used) lost per +1 usage percentage point,
 * as a function of the player's usage (in %). Sources in docs/research/usage.md.
 *  - 'witus-paine': Witus (2008) 1.25 average, split 2:1 low/high usage per Oliver (2005) as combined by Paine (2010):
 *                   1.667 at USG ≤ 18%, 0.833 at USG ≥ 23%, linear in between.
 *  - 'oliver':      Oliver (2005) quick study, 0.6 flat.
 *  - 'none':        no tradeoff (TS held constant).
 */
export const USAGE_CURVES = Object.freeze({
  'witus-paine': u => (u <= 18 ? 1.6667 : u >= 23 ? 0.8333 : 1.6667 + (u - 18) * (0.8333 - 1.6667) / 5),
  oliver: () => 0.6,
  none: () => 0,
});

/** Witus (2008) lineup-level result: lineup ORtg changes by −0.25 per +1 point of required lineup usage. */
export const WITUS_LINEUP_SLOPE = 0.25;

const r = (x, d = 3) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d);
const plays = (g, ft) => (g.fga || 0) + ft * (g.fta || 0) + (g.tov || 0);
const normName = s => String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '');
const posGroup = p => { const s = String(p || '').toUpperCase(); return s.includes('C') ? 'C' : s.includes('F') ? 'F' : s.includes('G') ? 'G' : 'F'; };
const pad = (x, n, K, mu) => (x + K * mu) / (n + K);

function teamRows(team, abbr) {
  const out = [];
  for (const p of team?.players || []) for (const g of p.log || []) {
    if (!g || !g.date) continue;
    if (abbr && g.team && g.team !== abbr) continue;
    out.push([p, g]);
  }
  return out;
}

/**
 * Team totals per date, derived by summing the team's player logs (the brief's required method).
 * @param {object} team daily.json team ({abbr, players:[{log:[]}]})
 * @param {object} [opts] { minCompleteMin, ftaFactor }
 * @returns {{ok:boolean, reason?:string, dates:string[], byDate:Object<string,{mp:number,fga:number,fta:number,tov:number,pts:number,plays:number,n:number,teamPts:number|null,complete:boolean}>}}
 */
export function teamGameTotals(team, opts = {}) {
  const P = { ...USAGE_PARAMS, ...opts };
  if (!team || !Array.isArray(team.players)) return { ok: false, reason: 'no team/players', dates: [], byDate: {} };
  const byDate = {};
  for (const [, g] of teamRows(team, team.abbr)) {
    const t = (byDate[g.date] ??= { mp: 0, fga: 0, fta: 0, tov: 0, pts: 0, plays: 0, n: 0, teamPts: g.teamPts ?? null });
    t.mp += g.min || 0; t.fga += g.fga || 0; t.fta += g.fta || 0; t.tov += g.tov || 0; t.pts += g.pts || 0; t.n++;
    if (t.teamPts == null && g.teamPts != null) t.teamPts = g.teamPts;
  }
  for (const t of Object.values(byDate)) {
    t.plays = t.fga + P.ftaFactor * t.fta + t.tov;
    // complete when minutes cover regulation and (if known) summed points equal the team score
    t.complete = t.mp >= P.minCompleteMin && t.plays > 0 && (t.teamPts == null || Math.abs(t.teamPts - t.pts) <= 1);
  }
  const dates = Object.keys(byDate).sort().reverse(); // newest first
  if (!dates.length) return { ok: false, reason: 'no game logs', dates, byDate };
  return { ok: true, dates, byDate };
}

/**
 * Single-game USG% (Basketball-Reference): 100*((FGA+0.44FTA+TOV)*(TmMP/5)) / (MP*(TmFGA+0.44TmFTA+TmTOV)).
 * Returned as a fraction (0.20 = 20%).
 * @returns {number|null}
 */
export function gameUsg(g, tot, ftaFactor = USAGE_PARAMS.ftaFactor) {
  if (!g || !tot || !(g.min > 0) || !(tot.plays > 0) || !(tot.mp > 0)) return null;
  return (plays(g, ftaFactor) * (tot.mp / 5)) / (g.min * tot.plays);
}

/**
 * League baselines from every team in daily.json: minute-weighted USG by position group, pooled TS%, turnover share.
 * @param {object} daily daily.json ({teams:{ABBR:team}})
 * @returns {{ok:boolean, reason?:string, ts:number, tovShare:number, usgByPos:{G:number,F:number,C:number}, usg:number, teams:number}}
 */
export function leagueBaselines(daily, opts = {}) {
  const P = { ...USAGE_PARAMS, ...opts };
  const teams = daily?.teams ? Object.values(daily.teams) : [];
  let pts = 0, tsa = 0, tov = 0, pl = 0, n = 0;
  const pos = { G: { n: 0, d: 0 }, F: { n: 0, d: 0 }, C: { n: 0, d: 0 } };
  for (const team of teams) {
    const tt = teamGameTotals(team, P); if (!tt.ok) continue; n++;
    for (const [p, g] of teamRows(team, team.abbr)) {
      const tot = tt.byDate[g.date]; if (!tot?.complete || !(g.min > 0)) continue;
      pts += g.pts || 0; tsa += (g.fga || 0) + P.ftaFactor * (g.fta || 0); tov += g.tov || 0; pl += plays(g, P.ftaFactor);
      const k = posGroup(p.pos); pos[k].n += plays(g, P.ftaFactor) * tot.mp / 5; pos[k].d += g.min * tot.plays;
    }
  }
  if (!n || !tsa) return { ok: false, reason: 'no usable league logs', ts: P.fallbackTs, tovShare: P.fallbackTovShare, usgByPos: { G: P.fallbackUsg, F: P.fallbackUsg, C: P.fallbackUsg }, usg: P.fallbackUsg, teams: 0 };
  const usgByPos = {}; for (const k of ['G', 'F', 'C']) usgByPos[k] = pos[k].d ? pos[k].n / pos[k].d : P.fallbackUsg;
  const allN = pos.G.n + pos.F.n + pos.C.n, allD = pos.G.d + pos.F.d + pos.C.d;
  return { ok: true, ts: pts / (2 * tsa), tovShare: tov / pl, usgByPos, usg: allD ? allN / allD : P.fallbackUsg, teams: n };
}

/**
 * Decayed, shrunk usage and efficiency for one player.
 * Decay weight = 0.5^(gamesAgo/halfLife) where gamesAgo counts TEAM games (so long absences decay too).
 * USG shrinks toward the league positional mean with weight kUsgPlays (team plays while on court).
 * @param {object} player daily.json player
 * @param {object} totals output of teamGameTotals
 * @param {object} [opts] { league, teamAbbr, halfLifeGames, kUsgPlays, kTsa, kTovPlays }
 * @returns {object|null} { usg, usgRaw, usgDecayed, ts, tsRaw, tovShare, mpg, games, onCourtPlays, reason? }
 */
export function playerUsage(player, totals, opts = {}) {
  const P = { ...USAGE_PARAMS, ...opts };
  if (!player || !totals?.ok) return null;
  const lg = opts.league || {};
  const prior = lg.usgByPos?.[posGroup(player.pos)] ?? P.fallbackUsg;
  const lgTs = lg.ts ?? P.fallbackTs, lgTov = lg.tovShare ?? P.fallbackTovShare;
  const idx = new Map(totals.dates.map((d, i) => [d, i]));
  const k = Math.pow(0.5, 1 / P.halfLifeGames);
  let rn = 0, rd = 0, dn = 0, dd = 0, pts = 0, tsa = 0, dpts = 0, dtsa = 0, tov = 0, pl = 0, games = 0, mins = 0, wmin = 0, w0 = 0, onCourt = 0;
  for (const g of player.log || []) {
    if (!(g?.min > 0)) continue;
    if (opts.teamAbbr && g.team && g.team !== opts.teamAbbr) continue;
    const tot = totals.byDate[g.date]; if (!tot?.complete) continue;
    const w = Math.pow(k, idx.get(g.date) ?? 0);
    const num = plays(g, P.ftaFactor) * tot.mp / 5, den = g.min * tot.plays;
    rn += num; rd += den; dn += w * num; dd += w * den;
    const a = (g.fga || 0) + P.ftaFactor * (g.fta || 0);
    pts += g.pts || 0; tsa += a; dpts += w * (g.pts || 0); dtsa += w * a;
    tov += w * (g.tov || 0); pl += w * plays(g, P.ftaFactor);
    games++; mins += g.min; wmin += w * g.min; w0 += w;
    onCourt += w * den / (tot.mp / 5); // decayed team plays while on court
  }
  if (!games) return { id: player.id, name: player.name, pos: posGroup(player.pos), usg: null, ts: null, reason: 'no complete-game minutes in log' };
  const usgDecayed = dd ? dn / dd : null;
  const usg = pad(usgDecayed * onCourt, onCourt, P.kUsgPlays, prior);
  const ts = pad(2 * dtsa * (dpts / (2 * dtsa || 1)), 2 * dtsa, 2 * P.kTsa, lgTs) || lgTs;
  return {
    id: player.id, name: player.name, pos: posGroup(player.pos), starter: !!player.starter,
    usgRaw: rn / rd, usgDecayed, usg, usgPrior: prior,
    tsRaw: tsa ? pts / (2 * tsa) : null, ts, tovShare: pad(tov, pl, P.kTovPlays, lgTov),
    mpg: wmin / w0, mpgSeason: mins / games, games, onCourtPlays: onCourt, shrinkWeight: onCourt / (onCourt + P.kUsgPlays),
  };
}

/**
 * Usage profile for a whole team: totals, per-player estimates, decayed team plays per game.
 * @param {object} team daily.json team
 * @param {object} [opts] { league, ...USAGE_PARAMS }
 */
export function teamUsageProfile(team, opts = {}) {
  const P = { ...USAGE_PARAMS, ...opts };
  const totals = teamGameTotals(team, P);
  if (!totals.ok) return { ok: false, reason: totals.reason, team: team?.abbr ?? null, players: [] };
  const complete = totals.dates.filter(d => totals.byDate[d].complete);
  if (!complete.length) return { ok: false, reason: 'no complete team-games (log coverage gap)', team: team.abbr, players: [] };
  const k = Math.pow(0.5, 1 / P.halfLifeGames);
  let n = 0, d = 0; totals.dates.forEach((dt, i) => { const t = totals.byDate[dt]; if (t.complete) { const w = k ** i; n += w * t.plays * 240 / t.mp; d += w; } });
  const players = []; const skipped = [];
  for (const p of team.players) {
    const u = playerUsage(p, totals, { ...P, teamAbbr: team.abbr });
    if (u && u.usg != null) players.push(u); else skipped.push({ id: p.id, name: p.name, reason: u?.reason || 'no data' });
  }
  return { ok: true, team: team.abbr, games: totals.dates.length, completeGames: complete.length, incompleteDates: totals.dates.filter(d2 => !totals.byDate[d2].complete), teamPlaysPerGame: n / d, totals, players, skipped };
}

/**
 * TS% after a usage change along a usage–efficiency curve. Slope taken at the midpoint usage.
 * Conversion ORtg→TS: ΔTS ≈ −slope/100/2 per usage point (points per possession ÷ 2 points per TSA; ignores
 * the TOV part of a possession) — the conversion is an UNVERIFIED approximation.
 * @param {number} ts baseline TS (fraction)
 * @param {number} usgFrom baseline USG (fraction)
 * @param {number} usgTo new USG (fraction)
 * @param {string} [curve='witus-paine']
 * @returns {number|null}
 */
export function tsAtUsage(ts, usgFrom, usgTo, curve = 'witus-paine', maxShift = USAGE_PARAMS.maxAbsTsShift) {
  if (![ts, usgFrom, usgTo].every(Number.isFinite)) return null;
  const f = USAGE_CURVES[curve]; if (!f) return null;
  const du = (usgTo - usgFrom) * 100; const mid = (usgTo + usgFrom) * 50;
  const shift = Math.max(-maxShift, Math.min(maxShift, -f(mid) / 100 / 2 * du));
  return ts + shift;
}

/**
 * Fallback scenario minutes: decayed MPG when playing, absent players removed, total rescaled to 240 with a cap.
 * Integrators should pass real minutes from the minutes module instead.
 * @returns {Object<string,number>} id → minutes
 */
export function fallbackMinutes(profile, absent = [], opts = {}) {
  const P = { ...USAGE_PARAMS, ...opts };
  const out = new Set(absent.map(String));
  const base = {}; for (const p of profile.players) if (!out.has(String(p.id)) && p.mpg > 0) base[p.id] = p.mpg;
  const ids = Object.keys(base); if (!ids.length) return {};
  let m = { ...base };
  for (let it = 0; it < 20; it++) {
    const capped = ids.filter(i => m[i] >= P.maxMinutes - 1e-9);
    const free = ids.filter(i => m[i] < P.maxMinutes - 1e-9);
    const rem = 240 - capped.length * P.maxMinutes; const fs = free.reduce((s, i) => s + base[i], 0);
    if (!free.length || fs <= 0) break;
    for (const i of free) m[i] = base[i] * rem / fs;
    for (const i of capped) m[i] = P.maxMinutes;
    if (!free.some(i => m[i] > P.maxMinutes)) break;
    for (const i of free) if (m[i] > P.maxMinutes) m[i] = P.maxMinutes;
  }
  return m;
}

/**
 * With-or-without-you usage deltas for every teammate of `absentId`, from the logs.
 * A team-date with no log row (or 0 min) for absentId counts as "without". Pooled USG (Σnum/Σden), not mean of ratios.
 * @returns {{ok:boolean, reason?:string, absentId:string, gamesWith:number, gamesWithout:number, teammates:Object<string,{usgWith:number|null, usgWithout:number|null, nWith:number, nWithout:number, deltaRaw:number|null}>}}
 */
export function wowyUsage(team, absentId, opts = {}) {
  const P = { ...USAGE_PARAMS, ...opts };
  const totals = opts.totals || teamGameTotals(team, P);
  if (!totals.ok) return { ok: false, reason: totals.reason, absentId, teammates: {} };
  const target = (team.players || []).find(p => String(p.id) === String(absentId));
  if (!target) return { ok: false, reason: 'absent player not on roster', absentId, teammates: {} };
  const played = new Set((target.log || []).filter(g => g.min > 0).map(g => g.date));
  const dates = totals.dates.filter(d => totals.byDate[d].complete);
  const gamesWith = dates.filter(d => played.has(d)).length, gamesWithout = dates.length - gamesWith;
  const teammates = {};
  for (const p of team.players) {
    if (String(p.id) === String(absentId)) continue;
    const acc = { w: { n: 0, d: 0, g: 0 }, o: { n: 0, d: 0, g: 0 } };
    for (const g of p.log || []) {
      const tot = totals.byDate[g.date]; if (!tot?.complete || !(g.min > 0)) continue;
      const a = played.has(g.date) ? acc.w : acc.o;
      a.n += plays(g, P.ftaFactor) * tot.mp / 5; a.d += g.min * tot.plays; a.g++;
    }
    const uw = acc.w.d ? acc.w.n / acc.w.d : null, uo = acc.o.d ? acc.o.n / acc.o.d : null;
    teammates[p.id] = { usgWith: uw, usgWithout: uo, nWith: acc.w.g, nWithout: acc.o.g, deltaRaw: uw != null && uo != null ? uo - uw : null };
  }
  return { ok: true, absentId: String(absentId), gamesWith, gamesWithout, teammates };
}

/**
 * Redistribute possessions for one availability scenario.
 * Share identity: share_i = USG_i × min_i / 48, and Σ share = 1 (five players always use 100% of plays).
 * Deficit 1 − Σ USG_i·m'_i/48 is reallocated by the chosen method, then each player's TS moves along the curve.
 * @param {object} profile teamUsageProfile output
 * @param {object} sc { absent:string[], minutes?:Object<id,number>, method:'proportional'|'positional'|'learned', alpha?:number, curve?:string }
 * @returns {object} { ok, method, deficit, teamOrtgDeltaWitus, players:[{id,name,pos,min,usgBase,usg,dUsg,share,tsBase,ts,dTs,plays,tsa,pts}] }
 */
export function redistribute(profile, sc = {}, opts = {}) {
  const P = { ...USAGE_PARAMS, ...opts };
  if (!profile?.ok) return { ok: false, reason: profile?.reason || 'no profile', players: [] };
  const method = sc.method || 'proportional'; const curve = sc.curve || 'witus-paine'; const alpha = sc.alpha ?? 1;
  const absent = (sc.absent || []).map(String); const out = new Set(absent);
  const mins = sc.minutes || fallbackMinutes(profile, absent, P);
  const live = profile.players.filter(p => !out.has(String(p.id)) && mins[p.id] > 0);
  if (!live.length) return { ok: false, reason: 'no available players with minutes', method, players: [] };
  const share0 = Object.fromEntries(live.map(p => [p.id, p.usg * mins[p.id] / 48]));
  const D = Object.values(share0).reduce((s, x) => s + x, 0);
  const deficit = 1 - D;
  const byId = Object.fromEntries(profile.players.map(p => [String(p.id), p]));
  const absentP = absent.map(id => byId[id]).filter(Boolean);
  let share = { ...share0 }; let note = null;

  const spread = (amount, weightFn) => {
    const w = Object.fromEntries(live.map(p => [p.id, Math.max(0, weightFn(p))]));
    const ws = Object.values(w).reduce((s, x) => s + x, 0) || 1;
    for (const p of live) share[p.id] += amount * w[p.id] / ws;
  };
  const propW = p => Math.pow(p.usg, alpha) * mins[p.id] / 48;

  if (method === 'proportional') spread(deficit, propW);
  else if (method === 'positional') {
    const vac = absentP.map(a => ({ a, v: a.usg * (a.mpg || 0) / 48 })); const vs = vac.reduce((s, x) => s + x.v, 0);
    if (!vs) { spread(deficit, propW); note = 'no absent usage to attribute; proportional used'; }
    else for (const { a, v } of vac) spread(deficit * v / vs, p => (POS_AFFINITY[a.pos]?.[p.pos] ?? 1) * propW(p));
  } else if (method === 'learned') {
    if (!profile.team || !opts.team) { spread(deficit, propW); note = 'team logs not passed; proportional used'; }
    else {
      const usgNew = Object.fromEntries(live.map(p => [p.id, p.usg]));
      let used = 0;
      for (const a of absentP) {
        const wy = wowyUsage(opts.team, a.id, { ...P, totals: profile.totals });
        if (!wy.ok || !wy.gamesWithout) continue;
        used++;
        // proportional-implied delta for this single absence (the shrinkage target)
        const m1 = fallbackMinutes(profile, [a.id], P);
        const D1 = profile.players.filter(p => p.id !== a.id && m1[p.id] > 0).reduce((s, p) => s + p.usg * m1[p.id] / 48, 0) || 1;
        for (const p of live) {
          const t = wy.teammates[p.id]; const prop = p.usg * (1 / D1 - 1);
          const raw = t?.deltaRaw; const n = t?.nWithout || 0; const wgt = raw == null ? 0 : n / (n + P.kWowyGames);
          // the baseline USG is already a mix of with/without games: USG ≈ fw·U_with + (1−fw)·U_without,
          // so the step from baseline to "without" is fw·(U_without − U_with), not the full raw delta.
          const fw = t && (t.nWith + t.nWithout) ? t.nWith / (t.nWith + t.nWithout) : 1;
          usgNew[p.id] += wgt * fw * (raw ?? 0) + (1 - wgt) * prop;
        }
      }
      if (!used) { spread(deficit, propW); note = 'no games without the absent player(s) in logs; proportional used'; }
      else {
        for (const p of live) share[p.id] = Math.max(0, usgNew[p.id]) * mins[p.id] / 48;
        const S = Object.values(share).reduce((s, x) => s + x, 0) || 1;
        for (const p of live) share[p.id] /= S; // enforce Σ share = 1
        note = `learned from ${used} absent player(s); WOWY deltas shrunk toward proportional with k=${P.kWowyGames} games`;
      }
    }
  } else return { ok: false, reason: `unknown method ${method}`, players: [] };

  const tpg = profile.teamPlaysPerGame;
  const players = live.map(p => {
    const usg = share[p.id] * 48 / mins[p.id];
    const ts = tsAtUsage(p.ts, p.usg, usg, curve, P.maxAbsTsShift);
    const pl = share[p.id] * tpg; const tsa = pl * (1 - p.tovShare);
    return { id: p.id, name: p.name, pos: p.pos, min: r(mins[p.id], 1), usgBase: r(p.usg), usg: r(usg), dUsg: r(usg - p.usg), share: r(share[p.id]), tsBase: r(p.ts), ts: r(ts), dTs: r(ts - p.ts), plays: r(pl, 1), tsa: r(tsa, 1), pts: r(2 * ts * tsa, 1) };
  }).sort((a, b) => b.share - a.share);
  return { ok: true, method, curve, absent, deficit: r(deficit, 4), teamOrtgDeltaWitus: r(-WITUS_LINEUP_SLOPE * deficit * 100, 2), note, players };
}

const UNCERTAIN = /questionable|doubtful|day-to-day|gtd|game.time|probable/i;

/**
 * Availability scenarios for one team: baseline (all uncertain play), each uncertain player sitting, all sitting
 * (full 2^n enumeration when n ≤ 4). 'Out' players are absent in every scenario.
 * @param {object} team daily.json team
 * @param {object} [o] { injuries:[{id,name,team,status}], league, methods:string[], curve, minutesFor:(absentIds)=>minutes|null }
 * @returns {object} { ok, team, out:[], uncertain:[], scenarios:[{key,label,absent,byMethod:{method: redistribute()}}] }
 */
export function usageScenarios(team, o = {}) {
  const P = { ...USAGE_PARAMS, ...(o.params || {}) };
  const profile = teamUsageProfile(team, { ...P, league: o.league });
  if (!profile.ok) return { ok: false, reason: profile.reason, team: team?.abbr ?? null, scenarios: [] };
  const roster = team.players || [];
  const find = inj => roster.find(p => inj.id != null && String(p.id) === String(inj.id)) || roster.find(p => normName(p.name) === normName(inj.name));
  const out = [], uncertain = [], unmatched = [];
  for (const inj of (o.injuries || []).filter(i => !i.team || i.team === team.abbr)) {
    const p = find(inj); if (!p) { unmatched.push(inj.name); continue; }
    if (/^out$/i.test(inj.status || '')) out.push(String(p.id)); else if (UNCERTAIN.test(inj.status || '')) uncertain.push(String(p.id));
  }
  const unc = uncertain.slice(0, 6);
  const sets = [[]];
  if (unc.length <= 4) { for (let mask = 1; mask < 1 << unc.length; mask++) sets.push(unc.filter((_, i) => mask & (1 << i))); }
  else { for (const u of unc) sets.push([u]); sets.push(unc.slice()); }
  const nameOf = id => roster.find(p => String(p.id) === id)?.name || id;
  const methods = o.methods || ['proportional', 'positional', 'learned'];
  const scenarios = sets.map(sit => {
    const absent = [...out, ...sit];
    const minutes = o.minutesFor ? o.minutesFor(absent) || undefined : undefined;
    const byMethod = {};
    for (const m of methods) byMethod[m] = redistribute(profile, { absent, minutes, method: m, curve: o.curve }, { ...P, team });
    return { key: sit.length ? `sit:${sit.join('+')}` : 'base', label: sit.length ? `${sit.map(nameOf).join(' + ')} sit` : 'All questionable players play', sit, absent, byMethod };
  });
  return { ok: true, team: team.abbr, out, uncertain, unmatchedInjuries: unmatched, teamPlaysPerGame: r(profile.teamPlaysPerGame, 1), completeGames: profile.completeGames, incompleteDates: profile.incompleteDates, skipped: profile.skipped, scenarios };
}
