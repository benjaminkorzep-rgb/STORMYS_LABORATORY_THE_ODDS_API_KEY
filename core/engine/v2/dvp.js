// v2/dvp.js — opponent-adjusted, empirically-Bayes-shrunk defense-vs-position (DvP) and a capped matchup multiplier.
//
// Why not raw DvP: "points allowed to guards per game" mixes (a) who the defense happened to face, (b) minutes,
// and (c) noise from ~5-30 games. This module instead computes, per defending team T and position group g,
// an observed/expected (O/E) index: O = what g-players actually produced vs T, E = what those same players
// were expected to produce in those same minutes from their own per-minute rates (leave-one-game-out).
// League average is 1.0 by construction. Indices are then shrunk toward 1.0 with a normal-means empirical
// Bayes estimator (Efron & Morris 1975), the multiplier is blended at weight <= 0.25 and hard-capped.
// See docs/research/dvp.md. Pure ES module, zero deps, deterministic, no node: imports.

/** Stats handled. fg3m maps onto projectPlayer's oppAdj.fg3a (3PM = 3PA x 3P%, 3P% left unadjusted). */
export const DVP_STATS = ['pts', 'reb', 'ast', 'fg3m'];

/**
 * Defaults. Every number is a labelled prior or a cap, not a fitted coefficient.
 * - weight 0.25: maximum blend weight of the matchup signal (task spec: "<=25% weight").
 * - cap 0.10: final multiplier clamped to [0.90, 1.10]. UNVERIFIED prior; settle by sweeping cap in validateDvP.
 * - playerPriorMin 200: minutes of padding pulling a player's per-minute rate toward his group's league rate
 *   when forming E. UNVERIFIED prior (same order as K in core/engine/players.js, 200-400); settle via validateDvP.
 * - minGameMin 5: rows with fewer minutes are ignored (garbage time / injury exits). UNVERIFIED prior.
 */
export const DVP_DEFAULTS = Object.freeze({ weight: 0.25, cap: 0.10, playerPriorMin: 200, minGameMin: 5, grouping: 'pos' });

const r3 = x => (x == null || !isFinite(x) ? null : Math.round(x * 1000) / 1000);
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

/**
 * Map an ESPN position label to a group G/F/C. "G-F" -> G, "F-C" -> F, "PG"/"SG" -> G, "SF"/"PF" -> F.
 * @param {string} pos
 * @returns {'G'|'F'|'C'|null}
 */
export function positionGroup(pos) {
  if (!pos || typeof pos !== 'string') return null;
  const p = pos.toUpperCase().trim();
  if (p === 'C') return 'C';
  if (p.endsWith('G') && p.length <= 2 && p !== 'G-F') return 'G'; // PG, SG, G
  const c = p[0];
  if (c === 'G' || c === 'P' && p === 'PG') return 'G';
  if (c === 'F' || c === 'S' || c === 'P') return 'F'; // F, SF, PF, F-C, F-G
  if (c === 'C') return 'C';
  return null;
}

/**
 * Positionless role from the player's own box-score profile (per-minute AST and REB shares), in the spirit of
 * Alagappan (2012) "From 5 to 13". Three roles keep sample sizes usable: 'G' = creator, 'C' = big, 'F' = wing.
 * Thresholds are UNVERIFIED priors (ast/36 >= 5 creator, reb/36 >= 9.5 big); falls back to positionGroup.
 * @param {{pos?:string, log?:Array<object>}} player
 * @returns {'G'|'F'|'C'|null}
 */
export function roleGroup(player) {
  const g = (player?.log || []).filter(r => (r.min || 0) > 0);
  const min = g.reduce((s, r) => s + r.min, 0);
  if (min < 60) return positionGroup(player?.pos);
  const ast36 = 36 * g.reduce((s, r) => s + (r.ast || 0), 0) / min;
  const reb36 = 36 * g.reduce((s, r) => s + (r.reb || 0), 0) / min;
  if (ast36 >= 5 && ast36 * 1.2 >= reb36 * 0.6) return 'G';
  if (reb36 >= 9.5) return 'C';
  return 'F';
}

/** Flatten daily.json into rows {pid, group, team, opp, date, min, pts, reb, ast, fg3m}. */
function flatten(daily, { grouping = 'pos', minGameMin = 5, before = null } = {}) {
  const rows = []; const teams = daily?.teams;
  if (!teams || typeof teams !== 'object') return rows;
  for (const t of Object.values(teams)) {
    for (const p of t?.players || []) {
      const pr = before ? { ...p, log: (p.log || []).filter(r => r.date < before) } : p;
      const group = grouping === 'role' ? roleGroup(pr) : positionGroup(p.pos);
      if (!group) continue;
      for (const r of p.log || []) {
        if (!r || !r.oppAbbr || !r.date || !((r.min || 0) >= minGameMin)) continue;
        if (before && r.date >= before) continue;
        rows.push({ pid: p.id ?? p.name, group, team: r.team ?? t.abbr, opp: r.oppAbbr, date: r.date, min: r.min,
          pts: r.pts || 0, reb: r.reb || 0, ast: r.ast || 0, fg3m: r.fg3m || 0 });
      }
    }
  }
  return rows;
}

/** League per-minute rate by group and stat. */
function leagueRates(rows) {
  const acc = {};
  for (const r of rows) {
    const a = acc[r.group] ||= { min: 0, pts: 0, reb: 0, ast: 0, fg3m: 0 };
    a.min += r.min; for (const s of DVP_STATS) a[s] += r[s];
  }
  const out = {};
  for (const [g, a] of Object.entries(acc)) { out[g] = {}; for (const s of DVP_STATS) out[g][s] = a.min ? a[s] / a.min : 0; }
  return out;
}

/** Per-player totals for leave-one-out expected rates. */
function playerTotals(rows) {
  const tot = new Map();
  for (const r of rows) {
    const t = tot.get(r.pid) || { min: 0, pts: 0, reb: 0, ast: 0, fg3m: 0 };
    t.min += r.min; for (const s of DVP_STATS) t[s] += r[s]; tot.set(r.pid, t);
  }
  return tot;
}

/** Expected per-minute rate for player in a row, excluding that row, shrunk toward the group's league rate. */
function looRate(tot, lg, r, s, K) {
  const t = tot.get(r.pid); const lr = lg[r.group]?.[s] ?? 0;
  const n = t[s] - r[s]; const m = t.min - r.min;
  return (n + K * lr) / (m + K);
}

/**
 * Build opponent-adjusted DvP indices from daily.json logs.
 *
 * For each defending team T, group g, stat s:  O = sum actual, E = sum (looRate x minutes) over rows with oppAbbr = T.
 * raw = O/E. Per-game O/E values give a pooled within-team variance sigma2_w (minutes-weighted); the sampling
 * variance of team i is v_i = sigma2_w * meanE / E_i (more expected volume -> less noise). Between-team true
 * variance tau2 = max(0, var(raw_i) - mean(v_i)) (method of moments, Efron & Morris). Shrunk index:
 *   B_i = v_i / (v_i + tau2);  idx_i = 1 + (1 - B_i) * (raw_i - 1).
 *
 * @param {object} daily  daily.json ({teams:{ABBR:{players:[{id,pos,log:[...]}]}}})
 * @param {{before?:string, grouping?:'pos'|'role', playerPriorMin?:number, minGameMin?:number}} [opts]
 *        before: ISO date; only logs strictly before it are used (for honest backtests).
 * @returns {{teams:object, league:object, meta:object}|{teams:null, reason:string}}
 */
export function buildDvP(daily, opts = {}) {
  const o = { ...DVP_DEFAULTS, ...opts };
  const rows = flatten(daily, o);
  if (rows.length < 50) return { teams: null, reason: `only ${rows.length} usable log rows (need >= 50)` };
  const lg = leagueRates(rows); const tot = playerTotals(rows);
  // cell key opp|group -> per-game buckets
  const cells = new Map();
  for (const r of rows) {
    const k = `${r.opp}|${r.group}`;
    const c = cells.get(k) || { opp: r.opp, group: r.group, games: new Map(), min: 0 };
    const gk = `${r.date}|${r.team}`;
    const g = c.games.get(gk) || { O: {}, E: {} };
    for (const s of DVP_STATS) { g.O[s] = (g.O[s] || 0) + r[s]; g.E[s] = (g.E[s] || 0) + looRate(tot, lg, r, s, o.playerPriorMin) * r.min; }
    c.games.set(gk, g); c.min += r.min; cells.set(k, c);
  }
  const teams = {}; const league = {};
  for (const grp of ['G', 'F', 'C']) {
    const list = [...cells.values()].filter(c => c.group === grp);
    league[grp] = {};
    for (const s of DVP_STATS) {
      const items = list.map(c => {
        let O = 0, E = 0; const per = [];
        for (const g of c.games.values()) { O += g.O[s]; E += g.E[s]; if (g.E[s] > 0) per.push({ x: g.O[s] / g.E[s], w: g.E[s] }); }
        return { c, O, E, raw: E > 0 ? O / E : null, per };
      }).filter(i => i.raw != null);
      // pooled within-team variance of per-game O/E around each team's mean, weighted by E (so var of a game ~ sigma2/E)
      let ss = 0, df = 0;
      for (const i of items) for (const p of i.per) { ss += p.w * (p.x - i.raw) ** 2; df += 1; }
      df -= items.length;
      const sigma2E = df > 0 ? ss / df : null;             // variance x E units
      const v = i => (sigma2E != null && i.E > 0 ? sigma2E / i.E : Infinity);
      const raws = items.map(i => i.raw);
      const mr = raws.length ? raws.reduce((a, b) => a + b, 0) / raws.length : 1;
      const varRaw = raws.length > 1 ? raws.reduce((a, b) => a + (b - mr) ** 2, 0) / (raws.length - 1) : 0;
      const meanV = items.length ? items.reduce((a, i) => a + Math.min(v(i), 10), 0) / items.length : 0;
      const tau2 = Math.max(0, varRaw - meanV);
      league[grp][s] = { lgRate36: r3(36 * (lg[grp]?.[s] ?? 0)), teams: items.length, tau2: r3(tau2 * 1e3) / 1e3, sigma2E: r3(sigma2E), meanRaw: r3(mr) };
      for (const i of items) {
        const vi = v(i); const B = tau2 > 0 && isFinite(vi) ? vi / (vi + tau2) : 1;
        const t = (teams[i.c.opp] ||= {}); const cell = (t[grp] ||= { n: i.c.games.size, minutes: Math.round(i.c.min) });
        cell[s] = { raw: r3(i.raw), idx: r3(1 + (1 - B) * (i.raw - 1)), shrink: r3(B), O: r3(i.O), E: r3(i.E) };
      }
    }
  }
  return { teams, league, meta: { rows: rows.length, before: o.before || null, grouping: o.grouping, playerPriorMin: o.playerPriorMin, method: 'O/E per-minute, LOO player rates, normal-means EB (Efron-Morris MoM)', label: 'unbacktested in production; see validateDvP' } };
}

/**
 * Capped matchup multiplier for one player vs one opponent.
 *   mult_s = clamp(1 + weight * (idx_s - 1), 1 - cap, 1 + cap),  weight <= 0.25 enforced.
 * @param {object} dvp   output of buildDvP
 * @param {string} oppAbbr  defending team abbreviation
 * @param {'G'|'F'|'C'} group
 * @param {{weight?:number, cap?:number}} [opts]
 * @returns {{mult:null, reason:string}|{group:string, opp:string, n:number, minutes:number, weight:number, cap:number,
 *   stats:Object<string,{mult:number, idx:number, raw:number, shrink:number}>, oppAdj:{pts:number,reb:number,ast:number,fg3a:number}}}
 */
export function matchupMultiplier(dvp, oppAbbr, group, opts = {}) {
  const weight = Math.min(0.25, Math.max(0, opts.weight ?? DVP_DEFAULTS.weight));
  const cap = Math.max(0, opts.cap ?? DVP_DEFAULTS.cap);
  if (!dvp?.teams) return { mult: null, reason: dvp?.reason || 'no DvP table' };
  if (!group) return { mult: null, reason: 'player has no position group' };
  const cell = dvp.teams[oppAbbr]?.[group];
  if (!cell) return { mult: null, reason: `no ${group} sample vs ${oppAbbr}` };
  const stats = {};
  for (const s of DVP_STATS) {
    const c = cell[s]; if (!c) continue;
    stats[s] = { mult: r3(clamp(1 + weight * (c.idx - 1), 1 - cap, 1 + cap)), idx: c.idx, raw: c.raw, shrink: c.shrink };
  }
  const m = s => stats[s]?.mult ?? 1;
  return { group, opp: oppAbbr, n: cell.n, minutes: cell.minutes, weight, cap, stats,
    oppAdj: { pts: m('pts'), reb: m('reb'), ast: m('ast'), fg3a: m('fg3m') } };
}

/**
 * Apply a matchup multiplier to a projection {pts, reb, ast, fg3m}. Returns a new object; pra recomputed.
 * Missing multiplier -> projection unchanged with matchup:null.
 * @param {{pts:number,reb:number,ast:number,fg3m?:number}} proj
 * @param {ReturnType<typeof matchupMultiplier>} mm
 */
export function applyMatchup(proj, mm) {
  if (!proj) return null;
  if (!mm || mm.mult === null || !mm.oppAdj) return { ...proj, matchup: null };
  const out = { ...proj };
  out.pts = proj.pts * mm.oppAdj.pts; out.reb = proj.reb * mm.oppAdj.reb; out.ast = proj.ast * mm.oppAdj.ast;
  if (proj.fg3m != null) out.fg3m = proj.fg3m * mm.oppAdj.fg3a;
  out.pra = out.pts + out.reb + out.ast;
  out.matchup = { opp: mm.opp, group: mm.group, n: mm.n, minutes: mm.minutes, mult: { pts: mm.oppAdj.pts, reb: mm.oppAdj.reb, ast: mm.oppAdj.ast, fg3m: mm.oppAdj.fg3a } };
  return out;
}

/**
 * Convenience: the DvP block for one player in a game (for snapshot `players[].dvp`).
 * @param {object} dvp  buildDvP output
 * @param {{pos?:string, log?:Array}} player
 * @param {string} oppAbbr
 * @param {{grouping?:'pos'|'role', weight?:number, cap?:number}} [opts]
 */
export function playerDvP(dvp, player, oppAbbr, opts = {}) {
  const group = (opts.grouping ?? dvp?.meta?.grouping) === 'role' ? roleGroup(player) : positionGroup(player?.pos);
  return matchupMultiplier(dvp, oppAbbr, group, opts);
}

/**
 * Rolling-origin out-of-sample test. For each test date d (after `warmupDays` of season), DvP is built from logs
 * strictly before d; each player's baseline per-minute rate is his own pre-d rate padded toward the pre-d group
 * rate; prediction = rate x ACTUAL minutes (isolates the rate effect from minutes error). Compares MAE/RMSE of
 * baseline vs baseline x matchup multiplier for several (weight, cap, shrink) variants.
 * @param {object} daily
 * @param {{warmupDays?:number, minPriorMin?:number, grouping?:'pos'|'role', variants?:Array<{name:string,weight:number,cap:number,shrink?:boolean}>}} [opts]
 * @returns {{n:number, dates:number, results:Object<string,Object<string,{mae:number,rmse:number,dMae:number,dRmse:number,winRate:number,seDMae:number}>>}|{n:0, reason:string}}
 */
export function validateDvP(daily, opts = {}) {
  const warmupDays = opts.warmupDays ?? 21; const minPriorMin = opts.minPriorMin ?? 60; const grouping = opts.grouping ?? 'pos';
  const K = DVP_DEFAULTS.playerPriorMin;
  const variants = opts.variants ?? [
    { name: 'spec w=0.25 cap=0.10', weight: 0.25, cap: 0.10 },
    { name: 'w=0.25 uncapped', weight: 0.25, cap: 1 },
    { name: 'w=1 (full shrunk idx)', weight: 1, cap: 1, allowFull: true },
    { name: 'w=0.25 raw (no EB)', weight: 0.25, cap: 1, raw: true },
    { name: 'w=1 raw (classic DvP)', weight: 1, cap: 1, raw: true, allowFull: true },
  ];
  const all = flatten(daily, { grouping: 'pos', minGameMin: DVP_DEFAULTS.minGameMin });
  if (!all.length) return { n: 0, reason: 'no log rows' };
  const dates = [...new Set(all.map(r => r.date))].sort();
  const start = new Date(new Date(dates[0] + 'T00:00:00Z').getTime() + warmupDays * 864e5).toISOString().slice(0, 10);
  const testDates = dates.filter(d => d >= start);
  const err = {}; for (const v of ['baseline', ...variants.map(v => v.name)]) { err[v] = {}; for (const s of DVP_STATS) err[v][s] = []; }
  let n = 0;
  for (const d of testDates) {
    const dvp = buildDvP(daily, { before: d, grouping });
    if (!dvp.teams) continue;
    const prior = flatten(daily, { before: d, grouping, minGameMin: DVP_DEFAULTS.minGameMin });
    const lg = leagueRates(prior); const tot = playerTotals(prior);
    const today = flatten(daily, { grouping, minGameMin: DVP_DEFAULTS.minGameMin, before: null }).filter(r => r.date === d);
    // re-derive group using pre-d info for 'role' grouping
    const grpOf = new Map(prior.map(r => [r.pid, r.group]));
    for (const r of today) {
      const t = tot.get(r.pid); if (!t || t.min < minPriorMin) continue;
      const g = grpOf.get(r.pid) || r.group;
      const cell = dvp.teams[r.opp]?.[g];
      n++;
      for (const s of DVP_STATS) {
        const base = ((t[s] + K * (lg[g]?.[s] ?? 0)) / (t.min + K)) * r.min;
        err.baseline[s].push(base - r[s]);
        for (const v of variants) {
          const c = cell?.[s]; let mult = 1;
          if (c) {
            const idx = v.raw ? c.raw : c.idx;
            const w = v.allowFull ? v.weight : Math.min(0.25, v.weight);
            mult = clamp(1 + w * (idx - 1), 1 - v.cap, 1 + v.cap);
          }
          err[v.name][s].push(base * mult - r[s]);
        }
      }
    }
  }
  if (!n) return { n: 0, reason: 'no test rows after warm-up' };
  const results = {};
  for (const [name, byStat] of Object.entries(err)) {
    results[name] = {};
    for (const s of DVP_STATS) {
      const e = byStat[s]; const b = err.baseline[s];
      const mae = e.reduce((a, x) => a + Math.abs(x), 0) / e.length;
      const rmse = Math.sqrt(e.reduce((a, x) => a + x * x, 0) / e.length);
      const dif = e.map((x, i) => Math.abs(x) - Math.abs(b[i]));
      const dm = dif.reduce((a, x) => a + x, 0) / dif.length;
      const sd = Math.sqrt(dif.reduce((a, x) => a + (x - dm) ** 2, 0) / Math.max(1, dif.length - 1));
      const wins = dif.filter(x => x < 0).length, losses = dif.filter(x => x > 0).length;
      results[name][s] = { mae: r3(mae), rmse: r3(rmse), dMae: r3(dm), seDMae: r3(sd / Math.sqrt(dif.length)),
        dRmse: r3(rmse - Math.sqrt(b.reduce((a, x) => a + x * x, 0) / b.length)), winRate: wins + losses ? r3(wins / (wins + losses)) : null };
    }
  }
  return { n, dates: testDates.length, firstTest: testDates[0], lastTest: testDates[testDates.length - 1], grouping, results };
}
