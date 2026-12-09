// core/engine/v2/wowy.js — With-Or-Without-You (WOWY) game-level absence analysis.
//
// For every rotation player we find the team games he did not play (team game date missing from his log,
// or a 0-minute entry), then compare team and teammate box production in games WITH him vs WITHOUT him.
// Raw differences are shrunk toward zero with parametric empirical Bayes (Morris 1983, JASA 78:47-55,
// https://doi.org/10.1080/01621459.1983.10477920): delta_i ~ N(theta_i, V_i), theta_i ~ N(0, A),
// posterior mean = (1 - B_i) * delta_i with B_i = V_i / (V_i + A), A estimated by method of moments
// across all (out player, teammate) pairs of the same metric.
//
// Usage proxy = FGA + 0.44*FTA + TOV: the numerator of Basketball-Reference's USG%
// (https://www.basketball-reference.com/about/glossary.html).
//
// Pure ES module, no dependencies, deterministic. UNBACKTESTED: nothing here is an "edge".
// See docs/research/wowy.md.

/** Stats compared per game played and per 36 minutes. */
export const WOWY_STATS = ['min', 'fga', 'usg', 'pts', 'reb', 'ast'];
/** Per-minute stats (minutes itself is excluded). */
export const RATE_STATS = ['fga', 'usg', 'pts', 'reb', 'ast'];

/** Defaults. Thresholds are UNVERIFIED priors (see docs/research/wowy.md §Parameters). */
export const DEFAULTS = Object.freeze({
  minMpg: 15,          // rotation: mean minutes in games played >= 15 ...
  minGames: 3,         // ... over at least 3 games (or flagged starter with >= 1 game)
  minPriorPairs: 5,    // need >= 5 raw deltas of a metric to estimate the EB prior variance A
  minJoint: 3,         // redistribute(): use joint WOWY when >= 3 games had all requested players out
  smallN: 5,           // n_without < 5 is flagged smallSample
  window: 'season',    // 'season' | 'sinceDebut' (ignore games before the out player's first log)
});

const r2 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 100) / 100);
const r3 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 1000) / 1000);
const num = (x) => (Number.isFinite(+x) ? +x : 0);

/** Usage proxy for one box line: FGA + 0.44*FTA + TOV. */
export function usageProxy(l) {
  if (!l) return null;
  return num(l.fga) + 0.44 * num(l.fta) + num(l.tov);
}

function statOf(l, k) {
  if (k === 'usg') return usageProxy(l);
  return num(l[k]);
}

function mean(a) { return a.length ? a.reduce((s, x) => s + x, 0) / a.length : null; }
function variance(a) {
  if (a.length < 2) return null;
  const m = mean(a);
  return a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1);
}

/**
 * Raw difference of means (without - with) with a Welch standard error; falls back to a pooled
 * variance when one group has < 2 observations.
 * @param {number[]} w values with the player
 * @param {number[]} wo values without the player
 * @returns {{with:number|null, without:number|null, delta:number|null, v:number|null, n_with:number, n_without:number, reason?:string}}
 */
export function diffOfMeans(w, wo) {
  const out = { with: mean(w), without: mean(wo), delta: null, v: null, n_with: w.length, n_without: wo.length };
  if (!w.length || !wo.length) { out.reason = !wo.length ? 'no games without' : 'no games with'; return out; }
  out.delta = out.without - out.with;
  const vw = variance(w), vwo = variance(wo);
  if (vw != null && vwo != null) out.v = vw / w.length + vwo / wo.length;
  else {
    const all = w.concat(wo);
    const s2 = variance(all);
    if (s2 != null && all.length >= 3) out.v = s2 * (1 / w.length + 1 / wo.length);
    else out.reason = 'variance not estimable';
  }
  return out;
}

/**
 * Ratio (per-36) estimator difference: sum(stat)/sum(min)*36, delta-method variance.
 * @param {{x:number, m:number}[]} w
 * @param {{x:number, m:number}[]} wo
 */
export function diffOfRates(w, wo) {
  const rate = (g) => {
    const M = g.reduce((s, o) => s + o.m, 0);
    if (!g.length || M <= 0) return { r: null, v: null, n: g.length };
    const R = g.reduce((s, o) => s + o.x, 0) / M;
    if (g.length < 2) return { r: R * 36, v: null, n: g.length };
    const mbar = M / g.length;
    const ss = g.reduce((s, o) => s + (o.x - R * o.m) ** 2, 0) / (g.length - 1);
    return { r: R * 36, v: (36 * 36 * ss) / (g.length * mbar * mbar), n: g.length };
  };
  const a = rate(w), b = rate(wo);
  const out = { with: a.r, without: b.r, delta: null, v: null, n_with: a.n, n_without: b.n };
  if (a.r == null || b.r == null) { out.reason = b.r == null ? 'no minutes without' : 'no minutes with'; return out; }
  out.delta = b.r - a.r;
  if (a.v != null && b.v != null) out.v = a.v + b.v;
  else out.reason = 'variance not estimable';
  return out;
}

/** Difference of proportions (play rate) with binomial variance (+0.5 continuity in the variance only). */
export function diffOfProps(kw, nw, kwo, nwo) {
  const out = { with: nw ? kw / nw : null, without: nwo ? kwo / nwo : null, delta: null, v: null, n_with: nw, n_without: nwo };
  if (!nw || !nwo) { out.reason = 'empty group'; return out; }
  out.delta = out.without - out.with;
  const pv = (k, n) => { const p = (k + 0.5) / (n + 1); return p * (1 - p) / n; };
  out.v = pv(kw, nw) + pv(kwo, nwo);
  return out;
}

// ---------------------------------------------------------------------------------------------------
// Data access

/** Played team game dates (sorted asc). Uses schedule rows with a score; else union of player log dates. */
export function teamGameDates(team) {
  if (!team) return [];
  const sched = Array.isArray(team.schedule) ? team.schedule.filter((g) => g && g.date && g.pts != null) : [];
  let dates = sched.map((g) => g.date);
  if (!dates.length) {
    const s = new Set();
    for (const p of team.players || []) for (const l of p.log || []) if (l && l.date) s.add(l.date);
    dates = [...s];
  }
  return [...new Set(dates)].sort();
}

function logMap(p, abbr) {
  const m = new Map();
  for (const l of p.log || []) {
    if (!l || !l.date) continue;
    if (abbr && l.team && l.team !== abbr) continue; // a line for another team is not a game for this team
    m.set(l.date, l);
  }
  return m;
}

const playedIn = (m, d) => { const l = m.get(d); return !!(l && num(l.min) > 0); };

/**
 * Rotation players and the team games each did not play.
 * @param {object} team daily.json team ({abbr, players[], schedule[]})
 * @param {object} [opts] {minMpg, minGames, window}
 * @returns {{dates:string[], players:object[], reason?:string}}
 */
export function findAbsences(team, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const dates = teamGameDates(team);
  if (!team || !dates.length) return { dates: [], players: [], reason: 'no team games' };
  const players = [];
  for (const p of team.players || []) {
    const m = logMap(p, team.abbr);
    const played = dates.filter((d) => playedIn(m, d));
    const gp = played.length;
    const mpg = gp ? mean(played.map((d) => num(m.get(d).min))) : 0;
    const rotation = (gp >= o.minGames && mpg >= o.minMpg) || (!!p.starter && gp >= 1);
    const debut = played[0] || null;
    const window = o.window === 'sinceDebut' && debut ? dates.filter((d) => d >= debut) : dates;
    const missing = [], zeroMin = [];
    for (const d of window) {
      const l = m.get(d);
      if (!l) missing.push(d); else if (!(num(l.min) > 0)) zeroMin.push(d);
    }
    players.push({
      id: String(p.id), name: p.name, starter: !!p.starter, gp, mpg: r2(mpg), rotation,
      absences: missing.concat(zeroMin).sort(), missing, zeroMin, windowGames: window.length,
    });
  }
  return { dates, players };
}

// ---------------------------------------------------------------------------------------------------
// Raw WOWY for one team

function oppNet(daily, abbr) {
  const t = daily && daily.teams && daily.teams[abbr];
  if (!t || t.ppg == null || t.oppg == null) return null;
  return num(t.ppg) - num(t.oppg);
}

/**
 * Raw (unshrunk) WOWY for every rotation player of one team. Each metric object carries
 * {with, without, delta, v, n_with, n_without}; call applyShrinkage() to add {shrink, shrunk, se}.
 * @param {object} team daily.json team
 * @param {object} [opts] DEFAULTS overrides; opts.daily (full daily.json) enables opponent-strength diagnostics
 */
export function rawTeamWowy(team, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const abs = findAbsences(team, o);
  if (abs.reason) return { team: team?.abbr ?? null, players: [], reason: abs.reason };
  const abbr = team.abbr;
  const maps = new Map((team.players || []).map((p) => [String(p.id), logMap(p, abbr)]));
  const sched = new Map((team.schedule || []).filter((g) => g && g.date).map((g) => [g.date, g]));
  const rot = abs.players.filter((p) => p.rotation);
  const rotIds = rot.map((p) => p.id);

  const teamRow = (d) => {
    const g = sched.get(d);
    let fga = 0, usg = 0;
    for (const m of maps.values()) { const l = m.get(d); if (l && num(l.min) > 0) { fga += num(l.fga); usg += usageProxy(l); } }
    return {
      pts: g && g.pts != null ? num(g.pts) : null,
      oppPts: g && g.opp != null ? num(g.opp) : null,
      fga, usg,
      oppNet: g ? oppNet(o.daily, g.oppAbbr) : null,
      home: g ? (g.home ? 1 : 0) : null,
    };
  };
  const rows = new Map(abs.dates.map((d) => [d, teamRow(d)]));
  const coOut = (d, exclude) => rotIds.filter((id) => !exclude.includes(id) && !playedIn(maps.get(id), d)).length;

  const players = [];
  for (const P of rot) {
    const m = maps.get(P.id);
    const debut = abs.dates.find((d) => playedIn(m, d));
    const window = o.window === 'sinceDebut' && debut ? abs.dates.filter((d) => d >= debut) : abs.dates;
    const W = window.filter((d) => playedIn(m, d));
    const WO = window.filter((d) => !playedIn(m, d));
    const col = (ds, k) => ds.map((d) => rows.get(d)[k]).filter((x) => x != null);
    const margin = (ds) => ds.map((d) => rows.get(d)).filter((r) => r.pts != null && r.oppPts != null).map((r) => r.pts - r.oppPts);
    const teamBlock = {
      pts: diffOfMeans(col(W, 'pts'), col(WO, 'pts')),
      oppPts: diffOfMeans(col(W, 'oppPts'), col(WO, 'oppPts')),
      margin: diffOfMeans(margin(W), margin(WO)),
      fga: diffOfMeans(col(W, 'fga'), col(WO, 'fga')),
      usg: diffOfMeans(col(W, 'usg'), col(WO, 'usg')),
    };
    const context = {
      oppNetWith: r2(mean(col(W, 'oppNet'))), oppNetWithout: r2(mean(col(WO, 'oppNet'))),
      homeWith: r2(mean(col(W, 'home'))), homeWithout: r2(mean(col(WO, 'home'))),
      coOutWith: r2(mean(W.map((d) => coOut(d, [P.id])))), coOutWithout: r2(mean(WO.map((d) => coOut(d, [P.id])))),
    };
    const teammates = [];
    for (const tp of team.players || []) {
      const id = String(tp.id);
      if (id === P.id) continue;
      const tm = maps.get(id);
      const tw = W.filter((d) => playedIn(tm, d)), two = WO.filter((d) => playedIn(tm, d));
      if (!tw.length && !two.length) continue;
      const perGame = {}, per36 = {};
      for (const k of WOWY_STATS) perGame[k] = diffOfMeans(tw.map((d) => statOf(tm.get(d), k)), two.map((d) => statOf(tm.get(d), k)));
      for (const k of RATE_STATS) {
        const pick = (ds) => ds.map((d) => ({ x: statOf(tm.get(d), k), m: num(tm.get(d).min) }));
        per36[k] = diffOfRates(pick(tw), pick(two));
      }
      teammates.push({
        id, name: tp.name, n_with: tw.length, n_without: two.length,
        playRate: diffOfProps(tw.length, W.length, two.length, WO.length),
        perGame, per36,
      });
    }
    players.push({
      id: P.id, name: P.name, gp: P.gp, mpg: P.mpg, n_with: W.length, n_without: WO.length,
      smallSample: WO.length < o.smallN, absenceDates: WO,
      team: teamBlock, context, teammates,
      reason: WO.length ? undefined : 'never missed a team game in window',
    });
  }
  return { team: abbr, nGames: abs.dates.length, rotation: rot.map((p) => ({ id: p.id, name: p.name, gp: p.gp, mpg: p.mpg })), players };
}

// ---------------------------------------------------------------------------------------------------
// Empirical Bayes shrinkage

function* metricObjects(res) {
  for (const P of res.players || []) {
    for (const [k, v] of Object.entries(P.team || {})) yield [`team.${k}`, v];
    for (const T of P.teammates || []) {
      yield ['playRate', T.playRate];
      for (const [k, v] of Object.entries(T.perGame || {})) yield [`perGame.${k}`, v];
      for (const [k, v] of Object.entries(T.per36 || {})) yield [`per36.${k}`, v];
    }
  }
}

/**
 * Method-of-moments prior variance A per metric key across raw results (Morris 1983 eq. 1.20, prior mean 0):
 * A = max(0, mean(delta^2 - V)). Keys with fewer than minPriorPairs usable deltas get null.
 * @param {object[]} raws outputs of rawTeamWowy
 * @param {object} [opts]
 * @returns {Object<string,{A:number|null,k:number}>}
 */
export function estimatePriors(raws, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const acc = {};
  for (const res of raws || []) for (const [key, m] of metricObjects(res)) {
    if (!m || m.delta == null || m.v == null) continue;
    (acc[key] ||= []).push(m.delta * m.delta - m.v);
  }
  const out = {};
  for (const [key, a] of Object.entries(acc)) out[key] = { A: a.length >= o.minPriorPairs ? Math.max(0, mean(a)) : null, k: a.length };
  return out;
}

function shrinkOne(m, prior) {
  const base = {
    with: r2(m.with), without: r2(m.without), delta: r2(m.delta),
    se: m.v != null ? r2(Math.sqrt(m.v)) : null, n_with: m.n_with, n_without: m.n_without,
    shrink: null, shrunk: null,
  };
  if (m.delta == null) return { ...base, reason: m.reason || 'no delta' };
  if (!prior || prior.A == null) return { ...base, reason: 'no prior for metric' };
  if (m.v == null) return { ...base, reason: m.reason || 'variance not estimable' };
  const B = m.v + prior.A > 0 ? m.v / (m.v + prior.A) : 1;
  return { ...base, shrink: r3(B), shrunk: r2((1 - B) * m.delta) };
}

/**
 * Attach EB-shrunk deltas to a raw result. Returns a new object; metric objects become
 * {with, without, delta, se, n_with, n_without, shrink(B), shrunk}.
 */
export function applyShrinkage(raw, priors) {
  const sh = (key, m) => shrinkOne(m, priors && priors[key]);
  return {
    ...raw,
    players: (raw.players || []).map((P) => ({
      ...P,
      team: Object.fromEntries(Object.entries(P.team || {}).map(([k, v]) => [k, sh(`team.${k}`, v)])),
      teammates: (P.teammates || []).map((T) => ({
        ...T,
        playRate: (() => { const s = sh('playRate', T.playRate); for (const f of ['with', 'without', 'delta', 'se', 'shrunk']) s[f] = r3(T.playRate[f] ?? null) ?? s[f]; if (s.shrink != null) s.shrunk = r3((1 - s.shrink) * T.playRate.delta); return s; })(),
        perGame: Object.fromEntries(Object.entries(T.perGame).map(([k, v]) => [k, sh(`perGame.${k}`, v)])),
        per36: Object.fromEntries(Object.entries(T.per36).map(([k, v]) => [k, sh(`per36.${k}`, v)])),
      })).sort((a, b) => num(b.perGame.min.shrunk ?? b.perGame.min.delta) - num(a.perGame.min.shrunk ?? a.perGame.min.delta)),
    })),
  };
}

/**
 * WOWY for one team. Priors default to those estimated from this team alone; pass opts.priors
 * (from computeLeagueWowy) for league-pooled shrinkage.
 * @param {object} team daily.json team
 * @param {object} [opts] {priors, daily, minMpg, minGames, window, ...}
 * @returns {object} {team, nGames, rotation[], players[], priors, priorScope, reason?}
 */
export function computeTeamWowy(team, opts = {}) {
  if (!team || !Array.isArray(team.players)) return { team: team?.abbr ?? null, players: [], reason: 'missing team or players' };
  const raw = rawTeamWowy(team, opts);
  if (raw.reason) return { ...raw, priors: null };
  const priors = opts.priors || estimatePriors([raw], opts);
  return { ...applyShrinkage(raw, priors), priors, priorScope: opts.priors ? 'supplied' : 'team' };
}

/**
 * League-wide WOWY: priors estimated across all 30 teams, then applied to every team.
 * @param {object} daily daily.json
 * @param {object} [opts]
 * @returns {{priors:object, teams:Object<string,object>, reason?:string}}
 */
export function computeLeagueWowy(daily, opts = {}) {
  if (!daily || !daily.teams) return { priors: null, teams: {}, reason: 'missing daily.teams' };
  const raws = Object.values(daily.teams).map((t) => rawTeamWowy(t, { ...opts, daily }));
  const priors = estimatePriors(raws, opts);
  const teams = {};
  for (const raw of raws) if (raw.team) teams[raw.team] = raw.reason ? { ...raw } : { ...applyShrinkage(raw, priors), priorScope: 'league' };
  return { priors, teams };
}

// ---------------------------------------------------------------------------------------------------
// "If X sits" redistribution

const pickDelta = (m) => (m == null ? 0 : m.shrunk != null ? m.shrunk : 0); // no prior/variance => no claimed change

/**
 * Expected teammate stat deltas when the given players sit.
 *
 * Method: if >= opts.minJoint team games had ALL requested players out, use joint WOWY
 * (with = games all of them played). Otherwise sum the individual EB-shrunk deltas (additive).
 * Expected per-team-game value = playRate * perGamePlayed. Positive teammate minute gains are scaled
 * down if they exceed the expected minutes vacated (240-minute conservation); the gap is reported.
 *
 * @param {object[]|object} teamPlayers daily.json team players[] (or the team object itself)
 * @param {string[]|string} outPlayerIds ids that sit
 * @param {object} [opts] {schedule, abbr, priors, minJoint, ...}
 * @returns {{method:string|null, out:object[], teammates:object[]|null, conservation:object|null, reason?:string}}
 */
export function redistribute(teamPlayers, outPlayerIds, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const team = Array.isArray(teamPlayers)
    ? { abbr: o.abbr || null, players: teamPlayers, schedule: o.schedule || [] }
    : teamPlayers;
  const fail = (reason) => ({ method: null, out: [], teammates: null, conservation: null, reason });
  if (!team || !Array.isArray(team.players) || !team.players.length) return fail('no team players');
  const outIds = [...new Set([].concat(outPlayerIds || []).map(String))];
  if (!outIds.length) return fail('no out players');
  const byId = new Map(team.players.map((p) => [String(p.id), p]));
  const known = outIds.filter((id) => byId.has(id));
  if (!known.length) return fail('out players not on roster');
  const dates = teamGameDates(team);
  if (!dates.length) return fail('no team games');
  const maps = new Map(team.players.map((p) => [String(p.id), logMap(p, team.abbr)]));

  // Baselines of the out players: minutes / usage they leave behind per team game.
  const out = known.map((id) => {
    const m = maps.get(id);
    const pl = dates.filter((d) => playedIn(m, d));
    return {
      id, name: byId.get(id).name, gp: pl.length,
      playRate: r3(pl.length / dates.length),
      mpg: r2(mean(pl.map((d) => num(m.get(d).min)))),
      usgPg: r2(mean(pl.map((d) => usageProxy(m.get(d))))),
    };
  });

  const jointWO = dates.filter((d) => known.every((id) => !playedIn(maps.get(id), d)));
  const jointW = dates.filter((d) => known.every((id) => playedIn(maps.get(id), d)));
  let method, deltaFor; // deltaFor(id) -> {playRate, perGame{k}} shrunk deltas, plus n info
  const notes = [];

  const priors = o.priors || null;
  if (jointWO.length >= o.minJoint && jointW.length >= 1) {
    method = 'joint';
    const tm = {};
    for (const tp of team.players) {
      const id = String(tp.id);
      if (known.includes(id)) continue;
      const mm = maps.get(id);
      const tw = jointW.filter((d) => playedIn(mm, d)), two = jointWO.filter((d) => playedIn(mm, d));
      const perGame = {};
      for (const k of WOWY_STATS) perGame[k] = diffOfMeans(tw.map((d) => statOf(mm.get(d), k)), two.map((d) => statOf(mm.get(d), k)));
      tm[id] = { playRate: diffOfProps(tw.length, jointW.length, two.length, jointWO.length), perGame, n_with: tw.length, n_without: two.length };
    }
    const pri = priors || estimatePriors([rawTeamWowy(team, o)], o);
    deltaFor = (id) => {
      const x = tm[id]; if (!x) return null;
      return {
        playRate: shrinkOne(x.playRate, pri.playRate),
        perGame: Object.fromEntries(WOWY_STATS.map((k) => [k, shrinkOne(x.perGame[k], pri[`perGame.${k}`])])),
        n_with: x.n_with, n_without: x.n_without,
      };
    };
    notes.push(`${jointWO.length} games with all of [${known.join(',')}] out`);
  } else {
    method = known.length === 1 ? 'single' : 'additive';
    const res = computeTeamWowy(team, { ...o, priors: priors || undefined });
    const per = known.map((id) => (res.players || []).find((P) => P.id === id));
    known.forEach((id, i) => { if (!per[i]) notes.push(`${id}: not a rotation player or no WOWY sample`); });
    deltaFor = (id) => {
      const parts = per.filter(Boolean).map((P) => P.teammates.find((T) => T.id === id)).filter(Boolean);
      if (!parts.length) return null;
      const sum = (get) => parts.reduce((s, T) => s + pickDelta(get(T)), 0);
      return {
        playRate: { shrunk: sum((T) => T.playRate), with: parts[0].playRate.with },
        perGame: Object.fromEntries(WOWY_STATS.map((k) => [k, { shrunk: sum((T) => T.perGame[k]), with: parts[0].perGame[k].with }])),
        n_with: Math.min(...parts.map((T) => T.n_with)), n_without: Math.min(...parts.map((T) => T.n_without)),
      };
    };
    if (known.length > 1) notes.push(`only ${jointWO.length} joint absences (< ${o.minJoint}); individual deltas summed — interaction ignored`);
  }

  // Baselines: games where all out players played (fallback: all games).
  const baseDates = jointW.length ? jointW : dates;
  const teammates = [];
  for (const tp of team.players) {
    const id = String(tp.id);
    if (known.includes(id)) continue;
    const mm = maps.get(id);
    const pl = baseDates.filter((d) => playedIn(mm, d));
    if (!pl.length && !dates.some((d) => playedIn(mm, d))) continue;
    const pr = baseDates.length ? pl.length / baseDates.length : 0;
    const basePlayed = Object.fromEntries(WOWY_STATS.map((k) => [k, pl.length ? mean(pl.map((d) => statOf(mm.get(d), k))) : 0]));
    const dl = deltaFor(id);
    const dPr = dl ? pickDelta(dl.playRate) : 0;
    const pr2 = Math.min(1, Math.max(0, pr + dPr));
    const baseline = {}, expected = {}, delta = {}, deltaWhenPlaying = {};
    for (const k of WOWY_STATS) {
      const dk = dl ? pickDelta(dl.perGame[k]) : 0;
      const played2 = Math.max(0, basePlayed[k] + dk);
      baseline[k] = pr * basePlayed[k];
      expected[k] = pr2 * played2;
      delta[k] = expected[k] - baseline[k];
      deltaWhenPlaying[k] = r2(dk);
    }
    teammates.push({ id, name: tp.name, baseline, expected, delta, deltaWhenPlaying, playRate: { base: r3(pr), expected: r3(pr2) }, n_with: dl?.n_with ?? null, n_without: dl?.n_without ?? null, hasSample: !!dl });
  }

  // Minutes conservation: teammates cannot absorb more minutes than are vacated.
  const vacatedMin = out.reduce((s, p) => s + num(p.playRate) * num(p.mpg), 0);
  const vacatedUsg = out.reduce((s, p) => s + num(p.playRate) * num(p.usgPg), 0);
  const gainMin = teammates.reduce((s, t) => s + Math.max(0, t.delta.min), 0);
  const netMin = teammates.reduce((s, t) => s + t.delta.min, 0);
  let scale = 1;
  if (vacatedMin > 0 && netMin > vacatedMin && gainMin > 0) {
    scale = Math.max(0, (vacatedMin - (netMin - gainMin)) / gainMin);
    for (const t of teammates) if (t.delta.min > 0) { t.delta.min *= scale; t.expected.min = t.baseline.min + t.delta.min; }
    notes.push(`minute gains scaled by ${r3(scale)} to respect vacated minutes`);
  }
  for (const t of teammates) for (const f of ['baseline', 'expected', 'delta']) for (const k of WOWY_STATS) t[f][k] = r2(t[f][k]);
  teammates.sort((a, b) => b.delta.min - a.delta.min || b.delta.usg - a.delta.usg);
  const redistributedMin = teammates.reduce((s, t) => s + t.delta.min, 0);
  const redistributedUsg = teammates.reduce((s, t) => s + t.delta.usg, 0);
  return {
    method, out, jointGamesOut: jointWO.length, teammates,
    conservation: {
      vacatedMin: r2(vacatedMin), redistributedMin: r2(redistributedMin), minScale: r3(scale),
      vacatedUsg: r2(vacatedUsg), redistributedUsg: r2(redistributedUsg),
    },
    notes,
  };
}
