// player-rates-v2 — per-minute player rate projection with per-stat exponential decay,
// empirical-Bayes shrinkage toward a role/position prior, opponent-pace adjustment and standard errors.
// Plain ES module, zero dependencies, deterministic. See docs/research/player-rates-v2.md.
//
// Stats: PTS REB AST STL BLK TOV 3PM FGA FTA OREB DREB.
// Inputs are `daily.json`-shaped players: { id, name, pos, starter, log: [{date, min, pts, ..., team, oppAbbr}] }.
// Logs may be in any order; this module sorts newest-first itself.

export const STATS = ['PTS', 'REB', 'AST', 'STL', 'BLK', 'TOV', '3PM', 'FGA', 'FTA', 'OREB', 'DREB'];

/** Box-score field behind each stat (3PM is built as 3PA-rate × 3P%, see rate3PM). */
export const FIELD = { PTS: 'pts', REB: 'reb', AST: 'ast', STL: 'stl', BLK: 'blk', TOV: 'tov', '3PM': 'fg3m', FGA: 'fga', FTA: 'fta', OREB: 'oreb', DREB: 'dreb', '3PA': 'fg3a' };

/**
 * DARKO in-season half-lives in games (darko.app/about, "How long DARKO remembers", read 2026-12-08).
 * DARKO states them for a 31-year-old and adjusts with age; we use them flat. Turnovers "about 1.1 seasons",
 * 3P% "about 1.5 seasons" are converted at 82 games/season. FGA uses DARKO's "Usage" (17), FTA uses
 * "Points" (31) and REB uses "Defensive rebounds" (46): DARKO lists no exact entry for them (mapping = UNVERIFIED).
 */
export const DARKO_HALF_LIFE = { PTS: 31, REB: 46, AST: 24, STL: 75, BLK: 41, TOV: 90, '3PA': 13, '3P%': 123, FGA: 17, FTA: 31, OREB: 54, DREB: 46 };

/**
 * Half-lives chosen by the rolling out-of-sample tuning on the 2026-27 fixture (2026-10-20 .. 2026-12-06), using a
 * one-standard-error rule toward the DARKO value (see docs/research/player-rates-v2.md, table "Tuning").
 * Regenerate with `tuneHalfLives(daily)`.
 */
export const HALF_LIFE_V2 = { PTS: 31, REB: 46, AST: 24, STL: 75, BLK: 41, TOV: 90, '3PA': 13, '3P%': 123, FGA: 17, FTA: 8, OREB: 54, DREB: 46 };

/**
 * DARKO padding values in possessions (darko.app/research/stabilization-rates-and-the-padding-approach,
 * updated 2026-11-17, seasons 2000-01..2025-26). PTS has no row there: we proxy it with "Shot attempts per 100"
 * (88) — UNVERIFIED prior. 3P% padding is in attempts (263). Team pace padding is 11 games.
 */
export const DARKO_PADDING_POSS = { PTS: 88, REB: 60, AST: 60, STL: 671, BLK: 160, TOV: 400, '3PA': 38, FGA: 88, FTA: 194, OREB: 103, DREB: 107 };
export const PAD_3PCT_ATTEMPTS = 263;
export const PAD_TEAM_PACE_GAMES = 11;
/** League references from the same DARKO page (2025-26): pace 99.8 poss/game, 3P% .360, team OREB% .260. */
export const LEAGUE_REF = { pace: 99.8, fg3pct: 0.36, orebPct: 0.26 };

const POS_GROUPS = ['G', 'F', 'C'];
const ROLE_CUTS = [{ role: 'core', min: 28 }, { role: 'rotation', min: 18 }, { role: 'fringe', min: 0 }];
const MIN_PRIOR_MINUTES = 400; // a prior cell needs this many minutes or it falls back (UNVERIFIED, engineering choice)

const isNum = x => typeof x === 'number' && isFinite(x);
const r3 = x => (isNum(x) ? Math.round(x * 1000) / 1000 : null);

/** Rows usable for OREB/DREB: the fixture often reports oreb=dreb=0 while reb>0 (89% of rows on 2026-12-07). */
// A row informs the OREB/DREB split only if reb > 0 and oreb + dreb === reb (reb=0 rows carry no split information,
// and keeping them while the reb>0 rows are dropped would bias the split toward zero).
export const orebDrebValid = r => isNum(r.oreb) && isNum(r.dreb) && (r.reb || 0) > 0 && r.oreb + r.dreb === r.reb;
/** League OREB share of rebounds: DARKO 2025-26 OREB/100 ÷ REB/100 = 2.3 / 8.8 (stabilization page). */
export const LEAGUE_OREB_SHARE = 2.3 / 8.8;
/** Padding for a player's OREB share, in rebounds. UNVERIFIED prior: settle by rolling OOS once OREB/DREB data is complete. */
export const PAD_OREB_SHARE_REB = 40;

/** Position letter → G/F/C group. */
export function posGroup(pos) {
  const p = String(pos || '').toUpperCase();
  if (p.includes('C')) return 'C';
  if (p.includes('F')) return 'F';
  if (p.includes('G')) return 'G';
  return null;
}

/** Role bucket from decayed recent minutes (half-life 3 games, as v1 minutes.js baseline). */
export function roleOf(minutesNewestFirst) {
  if (!minutesNewestFirst.length) return 'fringe';
  const k = Math.pow(0.5, 1 / 3); let n = 0, d = 0;
  minutesNewestFirst.forEach((m, i) => { const w = k ** i; n += w * m; d += w; });
  const m = n / d;
  return ROLE_CUTS.find(c => m >= c.min).role;
}

function playedRows(player, before) {
  return (player?.log || [])
    .filter(r => r && isNum(r.min) && r.min > 0 && typeof r.date === 'string' && (!before || r.date < before))
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

/**
 * Estimate possessions for every team-game present in the logs: Σ(FGA + 0.44·FTA + TOV − OREB) over the team's
 * listed players (Oliver/Basketball-Reference possession formula), scaled by teamPts / Σpts to cover players missing
 * from the roster snapshot. OREB comes from the box when every row is valid, else LEAGUE_REF.orebPct × team misses.
 * @param {object} daily daily.json
 * @param {{before?: string}} [opt] only games strictly before this ISO date
 * @returns {Map<string, {team:string, opp:string, date:string, poss:number, coverage:number}>} key `${team}|${date}`
 */
export function estimateTeamGames(daily, { before } = {}) {
  const acc = new Map();
  for (const [abbr, team] of Object.entries(daily?.teams || {})) {
    for (const p of team.players || []) {
      for (const r of p.log || []) {
        if (!r || !isNum(r.min) || r.min <= 0 || (before && r.date >= before)) continue;
        const t = r.team || abbr; const key = `${t}|${r.date}`;
        let g = acc.get(key);
        if (!g) { g = { team: t, opp: r.oppAbbr, date: r.date, teamPts: r.teamPts, fga: 0, fgm: 0, fta: 0, tov: 0, oreb: 0, pts: 0, allValid: true, seen: new Set() }; acc.set(key, g); }
        if (g.seen.has(p.id)) continue; g.seen.add(p.id);
        g.fga += r.fga || 0; g.fgm += r.fgm || 0; g.fta += r.fta || 0; g.tov += r.tov || 0; g.pts += r.pts || 0;
        if (orebDrebValid(r)) g.oreb += r.oreb; else g.allValid = false;
      }
    }
  }
  const out = new Map();
  for (const [key, g] of acc) {
    if (!(g.pts > 0) || !(g.fga > 0)) continue;
    const coverage = isNum(g.teamPts) && g.teamPts > 0 ? g.pts / g.teamPts : 1;
    if (coverage < 0.6) continue; // too much of the box missing to trust
    const oreb = g.allValid ? g.oreb : LEAGUE_REF.orebPct * (g.fga - g.fgm);
    const raw = g.fga + 0.44 * g.fta + g.tov - oreb;
    out.set(key, { team: g.team, opp: g.opp, date: g.date, poss: raw / Math.min(1, coverage), coverage: r3(coverage) });
  }
  return out;
}

/**
 * Team pace table: own possessions per game and opponent possessions allowed (games against that team), each padded
 * toward league average by PAD_TEAM_PACE_GAMES (DARKO team pace padding = 11 games).
 * @returns {{lgPoss:number, teams:Object<string,{pace:number,n:number}>, source:string}}
 */
export function teamPaceTable(teamGames) {
  const vals = [...teamGames.values()];
  if (!vals.length) return { lgPoss: LEAGUE_REF.pace, teams: {}, source: 'no team games: DARKO 2025-26 league pace' };
  const lgPoss = vals.reduce((s, g) => s + g.poss, 0) / vals.length;
  const by = {};
  const add = (t, poss) => { if (!t) return; (by[t] ||= { s: 0, n: 0 }); by[t].s += poss; by[t].n += 1; };
  for (const g of vals) { add(g.team, g.poss); add(g.opp, g.poss); } // both sides of a game share its possessions
  const teams = {};
  for (const [t, { s, n }] of Object.entries(by)) teams[t] = { pace: (s + PAD_TEAM_PACE_GAMES * lgPoss) / (n + PAD_TEAM_PACE_GAMES), n };
  return { lgPoss, teams, source: `estimated from ${vals.length} team-games in the logs` };
}

/** Expected game possessions: own × opp / league (multiplicative pace model). */
export function expectedGamePace(paceTable, team, opp) {
  const lg = paceTable.lgPoss; const a = paceTable.teams[team]?.pace ?? lg; const b = paceTable.teams[opp]?.pace ?? lg;
  return { poss: a * b / lg, factor: (a * b / lg) / lg, known: { team: !!paceTable.teams[team], opp: !!paceTable.teams[opp] } };
}

function paceFactorOf(ctx, r) {
  const g = ctx.teamGames.get(`${r.team}|${r.date}`);
  return g ? g.poss / ctx.pace.lgPoss : 1;
}

/** Decayed, pace-neutral sums for one stat; `valid` filters rows. Returns n (stat), d (pace-adj minutes), eff (Kish). */
function decayed(rows, ctx, field, hl, valid = () => true) {
  const k = isFinite(hl) ? Math.pow(0.5, 1 / hl) : 1;
  let n = 0, d = 0, d2 = 0, raw = 0, i = 0;
  for (const r of rows) {
    const w = k ** i; i++;
    if (!valid(r)) continue;
    const e = r.min * paceFactorOf(ctx, r);
    n += w * (r[field] || 0); d += w * e; d2 += (w * e) ** 2; raw += r.min;
  }
  return { n, d, eff: d2 > 0 ? d * d / d2 : 0, rawMinutes: raw };
}

/**
 * Role/position priors: pooled pace-neutral per-minute rates for each (pos group × role) cell, falling back to the
 * position group, then the league, when a cell has fewer than MIN_PRIOR_MINUTES minutes. Uses only games before `before`.
 */
export function buildRolePriors(daily, ctx) {
  const cells = {};
  const bump = (key, r, pf, validOD) => {
    const c = (cells[key] ||= { min: 0, odMin: 0, f3a: 0, f3m: 0, s: {} });
    const e = r.min * pf; c.min += e;
    for (const st of STATS) {
      if (st === 'OREB' || st === 'DREB') continue;
      c.s[st] = (c.s[st] || 0) + (r[FIELD[st]] || 0);
    }
    c.s['3PA'] = (c.s['3PA'] || 0) + (r.fg3a || 0);
    c.f3a += r.fg3a || 0; c.f3m += r.fg3m || 0;
    if (validOD) { c.odMin += e; c.s.OREB = (c.s.OREB || 0) + r.oreb; c.s.DREB = (c.s.DREB || 0) + r.dreb; }
  };
  for (const team of Object.values(daily?.teams || {})) {
    for (const p of team.players || []) {
      const g = posGroup(p.pos); const rows = playedRows(p, ctx.before);
      if (!rows.length) continue;
      const role = roleOf(rows.map(r => r.min));
      for (const r of rows) {
        const pf = paceFactorOf(ctx, r); const v = orebDrebValid(r);
        bump('LG', r, pf, v); if (g) { bump(g, r, pf, v); bump(`${g}:${role}`, r, pf, v); }
      }
    }
  }
  const rate = c => {
    if (!c) return null;
    const out = {};
    for (const st of [...STATS, '3PA']) {
      if (st === 'OREB' || st === 'DREB') out[st] = c.odMin > 0 ? c.s[st] / c.odMin : null;
      else out[st] = c.min > 0 ? (c.s[st] || 0) / c.min : null;
    }
    out['3P%'] = c.f3a > 0 ? c.f3m / c.f3a : LEAGUE_REF.fg3pct;
    return { rates: out, minutes: c.min, odMinutes: c.odMin };
  };
  const priors = {}; for (const [k, c] of Object.entries(cells)) priors[k] = rate(c);
  return priors;
}

/** Pick the most specific prior cell with enough minutes for this stat. */
function priorFor(ctx, pos, role, st) {
  const g = posGroup(pos);
  const chain = [g && `${g}:${role}`, g, 'LG'].filter(Boolean);
  for (const key of chain) {
    const c = ctx.priors[key]; if (!c) continue;
    const mins = st === 'OREB' || st === 'DREB' ? c.odMinutes : c.minutes;
    if (mins >= MIN_PRIOR_MINUTES && isNum(c.rates[st])) return { mu: c.rates[st], cell: key };
  }
  const lg = ctx.priors.LG;
  if (lg && isNum(lg.rates[st])) return { mu: lg.rates[st], cell: 'LG(thin)' };
  return null;
}

/**
 * Overdispersion φ per stat (Var = φ·mean for game counts), Pearson estimate pooled over players with ≥5 games,
 * using each player's own pooled per-minute rate. Leak-free when ctx.before is set. Floor 1 (Poisson).
 */
export function estimateDispersion(daily, ctx) {
  const acc = {}; for (const st of [...STATS, '3PA']) acc[st] = { chi: 0, df: 0 };
  for (const team of Object.values(daily?.teams || {})) {
    for (const p of team.players || []) {
      const rows = playedRows(p, ctx.before); if (rows.length < 5) continue;
      for (const st of [...STATS, '3PA']) {
        const valid = st === 'OREB' || st === 'DREB' ? orebDrebValid : () => true;
        const rs = rows.filter(valid); if (rs.length < 5) continue;
        const f = FIELD[st]; const tot = rs.reduce((s, r) => s + (r[f] || 0), 0); const m = rs.reduce((s, r) => s + r.min, 0);
        if (!(tot > 0)) continue;
        for (const r of rs) { const mu = tot / m * r.min; if (mu > 0.05) acc[st].chi += ((r[f] || 0) - mu) ** 2 / mu; }
        acc[st].df += rs.length - 1;
      }
    }
  }
  const phi = {}; for (const [st, a] of Object.entries(acc)) phi[st] = a.df > 30 ? Math.max(1, a.chi / a.df) : 1.5;
  return phi;
}

/**
 * Build the leak-free context used by playerRatesV2: team-game possessions, pace table, role priors, dispersion.
 * @param {object} daily daily.json
 * @param {{before?: string}} [opt] use only games strictly before this ISO date (YYYY-MM-DD)
 * @returns {{before?:string, teamGames:Map, pace:object, priors:object, phi:object}|{ctx:null, reason:string}}
 */
export function buildContext(daily, { before } = {}) {
  if (!daily || !daily.teams || !Object.keys(daily.teams).length) return { ctx: null, reason: 'daily.teams missing or empty' };
  const ctx = { before, teamGames: estimateTeamGames(daily, { before }) };
  ctx.pace = teamPaceTable(ctx.teamGames);
  ctx.priors = buildRolePriors(daily, ctx);
  ctx.phi = estimateDispersion(daily, ctx);
  return ctx;
}

/**
 * Per-minute rates for one player, pace-adjusted to a specific opponent.
 * rate_neutral = (Σ wᵢ xᵢ + K·μ) / (Σ wᵢ mᵢ·πᵢ + K), wᵢ = 0.5^(i/h), πᵢ = game poss / league poss, K = padding in
 * possessions × 48 / league poss (minutes), μ = role/position prior. rate_vs_opp = rate_neutral × expected game pace factor.
 * SE = sqrt(φ · rate_neutral / (Kish effective minutes + K)) × pace factor.
 * @param {object} player daily.json player
 * @param {object} ctx from buildContext
 * @param {{team?:string, opp?:string, halfLives?:object, kScale?:number, usePace?:boolean, usePrior?:boolean}} [opt]
 * @returns {{stats:object, paceFactor:number, role:string, games:number}|{stats:null, reason:string}}
 */
export function playerRatesV2(player, ctx, { team, opp, halfLives = HALF_LIFE_V2, kScale = 1, usePace = true, usePrior = true } = {}) {
  if (!ctx || !ctx.priors) return { stats: null, reason: 'context missing (buildContext failed)' };
  if (!player) return { stats: null, reason: 'player missing' };
  const rows = playedRows(player, ctx.before);
  const role = roleOf(rows.map(r => r.min));
  const lg = ctx.pace.lgPoss; const kMin = poss => poss * 48 / lg * kScale;
  const teamAbbr = team || rows[0]?.team || null;
  const gp = usePace && opp ? expectedGamePace(ctx.pace, teamAbbr, opp) : { factor: 1, poss: lg, known: { team: false, opp: false } };
  const pf = gp.factor;
  const phi = ctx.phi || {};
  const one = (st, valid) => {
    const pr = priorFor(ctx, player.pos, role, st);
    const mu = usePrior ? pr?.mu : ctx.priors.LG?.rates?.[st];
    if (!isNum(mu)) return { rate: null, reason: `no prior for ${st}` };
    const K = kMin(DARKO_PADDING_POSS[st]);
    const s = decayed(rows, ctx, FIELD[st], halfLives[st], valid);
    const neutral = (s.n + K * mu) / (s.d + K);
    const se = Math.sqrt((phi[st] || 1.5) * neutral / (s.eff + K));
    return { neutral, rate: neutral * pf, se: se * pf, prior: mu, priorCell: usePrior ? pr?.cell : 'LG', shrink: K / (s.d + K), effMinutes: s.eff, minutes: s.rawMinutes, halfLife: halfLives[st], K };
  };
  const out = {};
  for (const st of STATS) {
    if (st === '3PM' || st === 'OREB' || st === 'DREB') continue;
    out[st] = one(st);
  }
  // OREB/DREB = REB rate × OREB share. The share is padded toward the role/position prior share and estimated only from
  // rows that pass orebDrebValid (on the 2026-12-07 fixture most rows report oreb=dreb=0 while reb>0).
  if (isNum(out.REB.rate)) {
    const pO = priorFor(ctx, player.pos, role, 'OREB'), pD = priorFor(ctx, player.pos, role, 'DREB');
    const s0 = pO && pD && pO.mu + pD.mu > 0 ? pO.mu / (pO.mu + pD.mu) : LEAGUE_OREB_SHARE;
    const kd = isFinite(halfLives.OREB) ? Math.pow(0.5, 1 / halfLives.OREB) : 1;
    let o = 0, t = 0, t2 = 0;
    rows.forEach((r, i) => { if (!orebDrebValid(r)) return; const w = kd ** i; o += w * r.oreb; t += w * r.reb; t2 += (w * r.reb) ** 2; });
    const share = (o + PAD_OREB_SHARE_REB * s0) / (t + PAD_OREB_SHARE_REB);
    const nEff = t2 > 0 ? t * t / t2 : 0;
    const varS = share * (1 - share) / (nEff + PAD_OREB_SHARE_REB);
    for (const [st, sh] of [['OREB', share], ['DREB', 1 - share]]) {
      out[st] = { neutral: out.REB.neutral * sh, rate: out.REB.rate * sh, se: Math.sqrt(sh * sh * out.REB.se ** 2 + out.REB.rate ** 2 * varS), prior: out.REB.prior * (st === 'OREB' ? s0 : 1 - s0),
        priorCell: out.REB.priorCell, shrink: PAD_OREB_SHARE_REB / (t + PAD_OREB_SHARE_REB), effMinutes: out.REB.effMinutes, minutes: out.REB.minutes, halfLife: { REB: halfLives.REB, share: halfLives.OREB },
        components: { orebShare: share, orebSharePrior: s0, validSplitRebounds: t }, derived: t > 0 ? null : 'REB × prior OREB share (no valid split rows)' };
    }
  } else { out.OREB = { rate: null, reason: 'no REB rate' }; out.DREB = { rate: null, reason: 'no REB rate' }; }
  // 3PM = 3PA rate × 3P% (3P% padded 263 attempts toward the prior's 3P%, DARKO).
  const a = one('3PA');
  const k3 = isFinite(halfLives['3P%']) ? Math.pow(0.5, 1 / halfLives['3P%']) : 1;
  let m3 = 0, a3 = 0, a3sq = 0; rows.forEach((r, i) => { const w = k3 ** i; m3 += w * (r.fg3m || 0); a3 += w * (r.fg3a || 0); a3sq += (w * (r.fg3a || 0)) ** 2; });
  const p0 = (usePrior ? priorFor(ctx, player.pos, role, '3P%')?.mu : ctx.priors.LG?.rates?.['3P%']) ?? LEAGUE_REF.fg3pct;
  const p = (m3 + PAD_3PCT_ATTEMPTS * p0) / (a3 + PAD_3PCT_ATTEMPTS);
  const nEff3 = a3sq > 0 ? a3 * a3 / a3sq : 0;
  const varP = p * (1 - p) / (nEff3 + PAD_3PCT_ATTEMPTS);
  if (isNum(a.rate)) {
    const rate = a.rate * p;
    out['3PM'] = { neutral: a.neutral * p, rate, se: Math.sqrt(p * p * a.se ** 2 + a.rate ** 2 * varP), prior: a.prior * p0, priorCell: a.priorCell, shrink: a.shrink, effMinutes: a.effMinutes, minutes: a.minutes,
      halfLife: { '3PA': halfLives['3PA'], '3P%': halfLives['3P%'] }, components: { fg3aRate: a.rate, fg3pct: p, fg3pctPrior: p0, fg3aEff: nEff3 } };
  } else out['3PM'] = { rate: null, reason: a.reason };
  return { stats: out, paceFactor: pf, expectedPoss: gp.poss, paceKnown: gp.known, role, games: rows.length, posGroup: posGroup(player.pos) };
}

/**
 * Snapshot-ready summary: per-36 means and SEs, rounded.
 * @returns {{per36:object, se36:object, paceFactor:number, role:string, games:number}|{per36:null, reason:string}}
 */
export function summarizeRates(res) {
  if (!res || !res.stats) return { per36: null, reason: res?.reason || 'no rates' };
  const per36 = {}, se36 = {}, shrink = {};
  for (const st of STATS) { const s = res.stats[st]; per36[st] = isNum(s?.rate) ? Math.round(s.rate * 360) / 10 : null; se36[st] = isNum(s?.se) ? Math.round(s.se * 360) / 10 : null; shrink[st] = r3(s?.shrink); }
  return { per36, se36, shrink, paceFactor: r3(res.paceFactor), role: res.role, games: res.games };
}

// ---------- v1 baseline (core/engine/players.js) per-minute rates, for the comparison only ----------
function v1PerMin(rates) {
  return { PTS: rates.pts36 / 36, REB: rates.reb36 / 36, AST: rates.ast36 / 36, '3PM': rates.fg3a36 * rates.fg3pct / 36 };
}

function allPlayers(daily) {
  const seen = new Map();
  for (const team of Object.values(daily?.teams || {})) for (const p of team.players || []) if (!seen.has(p.id)) seen.set(p.id, p);
  return [...seen.values()];
}

/**
 * Rolling out-of-sample evaluation: for every target date D ≥ startDate and every player-game on D, rates are built
 * from games strictly before D and multiplied by the player's ACTUAL minutes (isolating rate error from minutes error).
 * @param {object} daily
 * @param {{startDate?:string, minPriorGames?:number, configs:Object<string,object>, v1?:Function}} opt configs:
 *   name → playerRatesV2 options. `v1` = players.js playerRates for the baseline.
 * @returns {{rows:number, dates:number, byConfig:Object<string,Object<string,{n,mse,mae,cov90}>>, paired:Function}}
 */
export function rollingEvaluate(daily, { startDate = '2026-11-05', minPriorGames = 3, configs, v1 } = {}) {
  const players = allPlayers(daily);
  const dates = [...new Set(players.flatMap(p => (p.log || []).filter(r => r.min > 0).map(r => r.date)))].filter(d => d >= startDate).sort();
  const err = {}; // config → stat → array of squared errors (aligned by row index)
  const push = (c, st, v) => { ((err[c] ||= {})[st] ||= []).push(v); };
  let rowsN = 0;
  for (const D of dates) {
    const ctx = buildContext(daily, { before: D });
    if (!ctx.priors) continue;
    for (const p of players) {
      const r = (p.log || []).find(x => x.date === D && x.min > 0); if (!r) continue;
      const hist = playedRows(p, D); if (hist.length < minPriorGames) continue;
      rowsN++;
      for (const [name, opt] of Object.entries(configs)) {
        const res = playerRatesV2(p, ctx, { team: r.team, opp: r.oppAbbr, ...opt });
        for (const st of STATS) {
          const s = res.stats?.[st]; const y = st === 'OREB' || st === 'DREB' ? (orebDrebValid(r) ? r[FIELD[st]] : null) : r[FIELD[st]];
          if (!isNum(s?.rate) || !isNum(y)) { push(name, st, null); continue; }
          const yhat = s.rate * r.min; const v = (ctx.phi[st === '3PM' ? '3PA' : st] || 1.5) * yhat + (s.se * r.min) ** 2;
          push(name, st, { e: y - yhat, z: (y - yhat) / Math.sqrt(Math.max(v, 1e-9)) });
        }
      }
      if (v1) {
        const pv = v1PerMin(v1({ ...p, log: hist }));
        for (const st of STATS) {
          if (!(st in pv) || !isNum(pv[st])) { push('v1', st, null); continue; }
          push('v1', st, { e: r[FIELD[st]] - pv[st] * r.min, z: null });
        }
      }
    }
  }
  const byConfig = {};
  for (const [c, m] of Object.entries(err)) {
    byConfig[c] = {};
    for (const [st, arr] of Object.entries(m)) {
      const ok = arr.filter(Boolean); if (!ok.length) { byConfig[c][st] = null; continue; }
      const mse = ok.reduce((s, x) => s + x.e * x.e, 0) / ok.length;
      const mae = ok.reduce((s, x) => s + Math.abs(x.e), 0) / ok.length;
      const zs = ok.filter(x => isNum(x.z));
      byConfig[c][st] = { n: ok.length, mse: r3(mse), rmse: r3(Math.sqrt(mse)), mae: r3(mae), cov90: zs.length ? r3(zs.filter(x => Math.abs(x.z) <= 1.645).length / zs.length) : null };
    }
  }
  /** Paired MSE difference a − b for one stat with its standard error (rows where both exist). */
  const paired = (a, b, st) => {
    const A = err[a]?.[st] || [], B = err[b]?.[st] || []; const d = [];
    for (let i = 0; i < Math.min(A.length, B.length); i++) if (A[i] && B[i]) d.push(A[i].e ** 2 - B[i].e ** 2);
    if (d.length < 2) return null;
    const m = d.reduce((s, x) => s + x, 0) / d.length; const v = d.reduce((s, x) => s + (x - m) ** 2, 0) / (d.length - 1);
    return { n: d.length, diff: m, se: Math.sqrt(v / d.length) };
  };
  return { rows: rowsN, dates: dates.length, byConfig, paired };
}

/** Half-life grid (games) used by tuneHalfLives. Infinity = no decay (season-to-date). */
export const HALF_LIFE_GRID = [2, 4, 8, 13, 24, 46, 90, Infinity];

/**
 * Tune each stat's half-life by rolling OOS MSE. Selection: the grid value with the lowest MSE, unless the DARKO
 * value's paired MSE excess over it is within one standard error, in which case DARKO's value is kept
 * (one-SE rule toward the published prior; our season is ≤ 25 games, DARKO's fit covers 1996-2026).
 * @returns {{chosen:object, table:object, rows:number}}
 */
export function tuneHalfLives(daily, { grid = HALF_LIFE_GRID, startDate } = {}) {
  const tuned = ['PTS', 'REB', 'AST', 'STL', 'BLK', 'TOV', 'FGA', 'FTA', 'OREB', 'DREB', '3PA'];
  const configs = { darko: { halfLives: DARKO_HALF_LIFE } };
  for (const h of grid) { const hl = {}; for (const st of tuned) hl[st] = h; hl['3P%'] = DARKO_HALF_LIFE['3P%']; configs[`h${h}`] = { halfLives: hl }; }
  const ev = rollingEvaluate(daily, { startDate, configs });
  const chosen = { '3P%': DARKO_HALF_LIFE['3P%'] }; const table = {};
  for (const st of tuned) {
    const key = st === '3PA' ? '3PM' : st; // 3PA is tuned through 3PM error
    const rows = grid.map(h => ({ h, mse: ev.byConfig[`h${h}`]?.[key]?.mse ?? null })).filter(x => isNum(x.mse));
    if (!rows.length) { chosen[st] = DARKO_HALF_LIFE[st]; table[st] = { reason: 'no evaluable rows' }; continue; }
    const best = rows.reduce((a, b) => (b.mse < a.mse ? b : a));
    const pd = ev.paired('darko', `h${best.h}`, key);
    const keepDarko = !pd || pd.diff <= pd.se;
    chosen[st] = keepDarko ? DARKO_HALF_LIFE[st] : best.h;
    table[st] = { grid: rows, best: best.h, darko: DARKO_HALF_LIFE[st], darkoMse: ev.byConfig.darko?.[key]?.mse, darkoMinusBest: pd && { diff: r3(pd.diff), se: r3(pd.se), n: pd.n }, chosen: chosen[st] };
  }
  return { chosen, table, rows: ev.rows };
}

/**
 * Hot-hand diagnostic: does the last-3-game per-minute deviation from the long-run shrunk rate predict the next game's
 * deviation? Returns the pooled OLS slope (through the origin) per stat with its SE. Slope ≈ 0 ⇒ regression wins.
 */
export function hotHandDiagnostic(daily, { startDate = '2026-11-05', stats = ['PTS', 'REB', 'AST', 'FGA', '3PM'] } = {}) {
  const players = allPlayers(daily); const out = {};
  const dates = [...new Set(players.flatMap(p => (p.log || []).filter(r => r.min > 0).map(r => r.date)))].filter(d => d >= startDate).sort();
  const xy = {}; for (const st of stats) xy[st] = [];
  for (const D of dates) {
    const ctx = buildContext(daily, { before: D });
    for (const p of players) {
      const r = (p.log || []).find(x => x.date === D && x.min >= 10); if (!r) continue;
      const hist = playedRows(p, D); if (hist.length < 8) continue;
      const base = playerRatesV2(p, ctx, { team: r.team, opp: r.oppAbbr, usePace: false });
      const last3 = hist.slice(0, 3); const m3 = last3.reduce((s, x) => s + x.min, 0);
      for (const st of stats) {
        const b = base.stats?.[st]?.rate; if (!isNum(b)) continue;
        const f = FIELD[st];
        const x = last3.reduce((s, q) => s + (q[f] || 0), 0) / m3 - b;
        const y = (r[f] || 0) / r.min - b;
        xy[st].push([x, y, r.min]);
      }
    }
  }
  for (const st of stats) {
    const a = xy[st]; if (a.length < 20) { out[st] = null; continue; }
    const sxx = a.reduce((s, [x, , w]) => s + w * x * x, 0), sxy = a.reduce((s, [x, y, w]) => s + w * x * y, 0);
    const b = sxy / sxx; const res = a.reduce((s, [x, y, w]) => s + w * (y - b * x) ** 2, 0) / (a.length - 1);
    out[st] = { n: a.length, slope: r3(b), se: r3(Math.sqrt(res / sxx)) };
  }
  return out;
}
