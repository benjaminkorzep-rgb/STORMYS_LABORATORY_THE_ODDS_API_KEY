// core/engine/v2/pace-v2.js
// Pace & possession engine v2: box-score possessions from summed player logs,
// opponent-adjusted pace ratings (multiplicative or additive), matchup pace
// projection with an uncertainty band, recency weighting and back-to-back effect.
//
// Pure ES module. No I/O, no `node:` imports, deterministic. Runs in Node 22,
// Cloudflare Workers and browsers. UNBACKTESTED beyond the walk-forward check
// in validatePace() on the 2026-27 fixture slice; see docs/research/pace-v2.md.

export const PACE_V2_VERSION = 'pace-v2.0.0';

/**
 * Default options. Every numeric prior is either sourced or labelled.
 * - ftaWeight 0.44: Hollinger's FTA weight (Kubatko, Oliver, Pelton, Rosenbaum 2007,
 *   JQAS 3(3), "A Starting Point for Analyzing Basketball Statistics").
 * - priorGames: ridge strength in "games of league-average pace". UNVERIFIED prior,
 *   chosen by the walk-forward table in validatePace (same-season data, so selection-biased).
 * - halfLifeDays: recency half-life. UNVERIFIED prior, same caveat.
 * - b2bPriorGames: ridge on the back-to-back coefficient (shrinks it toward 0). UNVERIFIED prior.
 * - homeSplitPriorGames: ridge on team home/road split. UNVERIFIED prior.
 */
export const PACE_DEFAULTS = Object.freeze({
  model: 'multiplicative',
  ftaWeight: 0.44,
  priorGames: 8,
  halfLifeDays: Infinity,
  useB2B: true,
  b2bPriorGames: 20,
  useHomeSplit: false,
  homeSplitPriorGames: 30,
  iterations: 60,
  z80: 1.2815515655446004, // standard normal 90th percentile
});

const DAY_MS = 86400000;
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const dayIndex = (d) => {
  if (typeof d !== 'string') return NaN;
  const t = Date.parse(d.slice(0, 10) + 'T00:00:00Z');
  return Number.isFinite(t) ? Math.round(t / DAY_MS) : NaN;
};

/**
 * Sum box-score counting stats over player log lines.
 * @param {Array<object>} lines player game-log lines (fields fga,fta,fgm,oreb,dreb,tov,min,pts)
 * @returns {{fga:number,fgm:number,fta:number,ftm:number,oreb:number,dreb:number,tov:number,min:number,pts:number,n:number}}
 */
export function sumBox(lines) {
  const b = { fga: 0, fgm: 0, fta: 0, ftm: 0, oreb: 0, dreb: 0, reb: 0, tov: 0, min: 0, pts: 0, n: 0 };
  for (const l of lines || []) {
    if (!l) continue;
    for (const k of ['fga', 'fgm', 'fta', 'ftm', 'oreb', 'dreb', 'reb', 'tov', 'min', 'pts']) b[k] += num(l[k]);
    b.n++;
  }
  return b;
}

/**
 * Single-side possession estimate: FGA + w·FTA − OREB + TOV (Hollinger/Oliver "possessions lost").
 * @param {object} box summed box (see sumBox)
 * @param {number} [ftaWeight=0.44]
 * @returns {number|null}
 */
export function simplePossessions(box, ftaWeight = PACE_DEFAULTS.ftaWeight) {
  if (!box || !isNum(box.fga) || box.fga <= 0) return null;
  return box.fga + ftaWeight * num(box.fta) - num(box.oreb) + num(box.tov);
}

/**
 * Basketball-Reference / Oliver team half: FGA + 0.4·FTA − 1.07·ORB%·(FGA − FG) + TOV,
 * ORB% = ORB / (ORB + Opp DRB). Needs the opponent's DRB.
 * @param {object} box team box
 * @param {object} oppBox opponent box
 * @returns {number|null}
 */
export function oliverPossessionsHalf(box, oppBox) {
  if (!box || !oppBox || !(box.fga > 0)) return null;
  const denom = num(box.oreb) + num(oppBox.dreb);
  const orbPct = denom > 0 ? num(box.oreb) / denom : 0;
  return box.fga + 0.4 * num(box.fta) - 1.07 * orbPct * (box.fga - num(box.fgm)) + num(box.tov);
}

/**
 * Game possessions: simple estimate averaged over both sides when the opponent box exists,
 * otherwise the single-side estimate. Also returns the BBRef/Oliver two-sided figure for reference.
 * @param {object} box team box
 * @param {object|null} [oppBox] opponent box
 * @param {{ftaWeight?:number}} [opts]
 * @returns {{poss:number|null, teamPoss:number|null, oppPoss:number|null, oliverPoss:number|null, method:string, reason?:string}}
 */
export function estimatePossessions(box, oppBox = null, opts = {}) {
  const w = opts.ftaWeight ?? PACE_DEFAULTS.ftaWeight;
  const teamPoss = simplePossessions(box, w);
  if (teamPoss == null) return { poss: null, teamPoss: null, oppPoss: null, oliverPoss: null, method: 'none', reason: 'no team FGA' };
  const oppPoss = oppBox ? simplePossessions(oppBox, w) : null;
  let oliverPoss = null;
  if (oppBox && oppPoss != null) {
    const a = oliverPossessionsHalf(box, oppBox), b = oliverPossessionsHalf(oppBox, box);
    if (a != null && b != null) oliverPoss = 0.5 * (a + b);
  }
  // Data-quality flag: rebounds recorded but the OREB/DREB split is all zero -> OREB unknown,
  // estimate is on the "plays" scale (FGA + 0.44·FTA + TOV), biased high by roughly team OREB.
  const orebMissing = orebSplitMissing(box) || (oppBox ? orebSplitMissing(oppBox) : false);
  if (orebMissing) oliverPoss = null;
  if (oppPoss != null) return { poss: 0.5 * (teamPoss + oppPoss), teamPoss, oppPoss, oliverPoss, method: 'two-sided', orebMissing };
  return { poss: teamPoss, teamPoss, oppPoss: null, oliverPoss: null, method: 'one-sided', orebMissing };
}

/** True when a box has rebounds but no OREB/DREB split (OREB unknown, not zero). */
export function orebSplitMissing(box) {
  return !!box && num(box.oreb) === 0 && num(box.dreb) === 0 && num(box.reb) > 0;
}

/** Regulation + OT game length in minutes inferred from summed player minutes (~240 per regulation). */
export function gameMinutesFromPlayerMinutes(sumMin) {
  if (!isNum(sumMin) || sumMin < 200) return null;
  const ot = Math.max(0, Math.round((sumMin - 240) / 25));
  return 48 + 5 * ot;
}

/**
 * Build per-team game boxes from daily.json by matching each player log line to the team's
 * schedule entry on (date, opponent). Lines whose opponent does not match the team's game that
 * day (traded players' logs with other clubs) are ignored. A game is `complete` when summed
 * player points equal the scheduled team score and summed minutes look like a full game.
 * @param {object} daily parsed daily.json ({teams:{ABBR:{players,schedule}}})
 * @returns {{boxes: Map<string, object>, reasons: string[]}} key `${team}|${date}`
 */
export function buildTeamBoxes(daily) {
  const boxes = new Map();
  const reasons = [];
  const teams = daily && daily.teams;
  if (!teams || typeof teams !== 'object') return { boxes, reasons: ['daily.teams missing'] };
  for (const [abbr, t] of Object.entries(teams)) {
    const sched = new Map();
    for (const s of (t && t.schedule) || []) if (s && s.date) sched.set(s.date.slice(0, 10), s);
    const lines = new Map();
    for (const p of (t && t.players) || []) {
      for (const l of (p && p.log) || []) {
        const d = l && typeof l.date === 'string' ? l.date.slice(0, 10) : null;
        const s = d && sched.get(d);
        if (!s || l.oppAbbr !== s.oppAbbr) continue;
        if (!lines.has(d)) lines.set(d, []);
        lines.get(d).push(l);
      }
    }
    for (const [d, s] of sched) {
      if (!isNum(s.pts) || !isNum(s.opp)) continue; // not played yet
      const ls = lines.get(d) || [];
      const box = sumBox(ls);
      const gameMin = gameMinutesFromPlayerMinutes(box.min);
      const ptsOk = box.pts === s.pts;
      const minOk = gameMin != null && box.min >= 5 * gameMin - 6 && box.min <= 5 * gameMin + 6;
      const complete = ls.length > 0 && ptsOk && minOk;
      if (!complete) reasons.push(`${abbr} ${d}: incomplete logs (pts ${box.pts}/${s.pts}, min ${box.min})`);
      boxes.set(`${abbr}|${d}`, {
        team: abbr, opp: s.oppAbbr, date: d, home: !!s.home, pts: s.pts, oppPts: s.opp,
        box, gameMin, complete,
      });
    }
  }
  return { boxes, reasons };
}

/**
 * Unique played games with an observed pace (possessions per 48 minutes).
 * Pace = 48 · poss / gameMinutes (Basketball-Reference pace definition, OT-neutral).
 * @param {object} daily
 * @param {{ftaWeight?:number}} [opts]
 * @returns {{games: Array<object>, reasons: string[]}}
 */
export function buildPaceGames(daily, opts = {}) {
  const { boxes, reasons } = buildTeamBoxes(daily);
  const games = [];
  const seen = new Set();
  for (const g of boxes.values()) {
    const key = [g.date, ...[g.team, g.opp].sort()].join('|');
    if (seen.has(key)) continue;
    const other = boxes.get(`${g.opp}|${g.date}`);
    const useOther = other && other.complete && other.opp === g.team;
    // Prefer a complete side as primary.
    let prim = g, sec = useOther ? other : null;
    if (!g.complete) {
      if (useOther) { prim = other; sec = null; } else continue;
    }
    seen.add(key);
    const est = estimatePossessions(prim.box, sec ? sec.box : null, opts);
    const gameMin = prim.gameMin;
    if (est.poss == null || !gameMin) { reasons.push(`${key}: no possessions`); continue; }
    const homeTeam = prim.home ? prim.team : prim.opp;
    const awayTeam = prim.home ? prim.opp : prim.team;
    games.push({
      key, date: prim.date, day: dayIndex(prim.date), home: homeTeam, away: awayTeam,
      poss: est.poss, pace: (48 * est.poss) / gameMin, gameMin, method: est.method,
      teamPoss: est.teamPoss, oppPoss: est.oppPoss, oliverPoss: est.oliverPoss,
      oliverPace: est.oliverPoss != null ? (48 * est.oliverPoss) / gameMin : null,
      total: prim.pts + prim.oppPts, orebMissing: !!est.orebMissing,
    });
  }
  games.sort((a, b) => a.day - b.day || (a.key < b.key ? -1 : 1));
  return { games, reasons };
}

/**
 * Known game days per team from all schedules (fixture teams' own schedules plus every
 * appearance as an opponent). Used for rest/back-to-back flags.
 * @param {object} daily
 * @returns {Map<string, number[]>} abbr -> sorted unique day indices
 */
export function gameCalendar(daily) {
  const cal = new Map();
  const add = (t, d) => { if (!t || !Number.isFinite(d)) return; if (!cal.has(t)) cal.set(t, new Set()); cal.get(t).add(d); };
  for (const [abbr, t] of Object.entries((daily && daily.teams) || {})) {
    for (const s of (t && t.schedule) || []) { const d = dayIndex(s && s.date); add(abbr, d); add(s && s.oppAbbr, d); }
  }
  const out = new Map();
  for (const [t, s] of cal) out.set(t, [...s].sort((a, b) => a - b));
  return out;
}

/**
 * Days of rest before `date` for `team` (0 = back-to-back). `null` if no earlier game is known.
 * @param {Map<string, number[]>} calendar from gameCalendar
 * @param {string} team
 * @param {string|number} date ISO date or day index
 * @returns {number|null}
 */
export function restDays(calendar, team, date) {
  const d = typeof date === 'number' ? date : dayIndex(date);
  const days = calendar && calendar.get(team);
  if (!days || !Number.isFinite(d)) return null;
  let prev = null;
  for (const x of days) { if (x < d) prev = x; else break; }
  return prev == null ? null : d - prev - 1;
}

/**
 * Fit opponent-adjusted pace ratings by weighted ridge least squares (coordinate descent).
 * multiplicative: log(pace_g) = log(L) + a_home + a_away + β·b2bCount + s_home − s_away
 *   → team "adjusted pace" = L·exp(a_i)  (KenPom-style: expected = PaceA·PaceB / L)
 * additive:       pace_g = L + a_home + a_away + β·b2bCount + s_home − s_away
 *   → team adjusted pace = L + a_i       (expected = PaceA + PaceB − L)
 * @param {Array<object>} games from buildPaceGames (need home, away, pace, day)
 * @param {object} [opts] see PACE_DEFAULTS; plus asOfDay (exclusive cutoff), calendar
 * @returns {object|null} ratings object or null when fewer than 5 games
 */
export function fitPaceRatings(games, opts = {}) {
  const o = { ...PACE_DEFAULTS, ...opts };
  const mult = o.model !== 'additive';
  const asOf = isNum(o.asOfDay) ? o.asOfDay : Infinity;
  const rows = (games || []).filter((g) => g && isNum(g.pace) && g.pace > 50 && g.day < asOf && g.home && g.away);
  if (rows.length < 5) return null;
  const lastDay = Math.max(...rows.map((g) => g.day));
  const ref = Number.isFinite(asOf) ? asOf : lastDay + 1;
  const hl = o.halfLifeDays;
  const obs = rows.map((g) => {
    const w = Number.isFinite(hl) && hl > 0 ? Math.pow(0.5, (ref - g.day) / hl) : 1;
    let b2b = 0;
    if (o.useB2B && o.calendar) {
      if (restDays(o.calendar, g.home, g.day) === 0) b2b++;
      if (restDays(o.calendar, g.away, g.day) === 0) b2b++;
    }
    return { h: g.home, a: g.away, y: mult ? Math.log(g.pace) : g.pace, w, b2b };
  });
  const W = obs.reduce((s, r) => s + r.w, 0);
  const mu = obs.reduce((s, r) => s + r.w * r.y, 0) / W;
  const teams = new Set(); obs.forEach((r) => { teams.add(r.h); teams.add(r.a); });
  const a = {}, s = {}, wsum = {}, nGames = {}, nHome = {}, nAway = {};
  for (const t of teams) { a[t] = 0; s[t] = 0; wsum[t] = 0; nGames[t] = 0; nHome[t] = 0; nAway[t] = 0; }
  for (const r of obs) { wsum[r.h] += r.w; wsum[r.a] += r.w; nGames[r.h]++; nGames[r.a]++; nHome[r.h]++; nAway[r.a]++; }
  let beta = 0;
  const lam = o.priorGames, lamB = o.b2bPriorGames, lamS = o.homeSplitPriorGames;
  const pred = (r) => mu + a[r.h] + a[r.a] + beta * r.b2b + (o.useHomeSplit ? s[r.h] - s[r.a] : 0);
  for (let it = 0; it < o.iterations; it++) {
    for (const t of teams) {
      let num_ = 0;
      for (const r of obs) {
        if (r.h !== t && r.a !== t) continue;
        num_ += r.w * (r.y - pred(r) + a[t]);
      }
      a[t] = num_ / (wsum[t] + lam);
    }
    if (o.useHomeSplit) {
      for (const t of teams) {
        let num_ = 0, den = 0;
        for (const r of obs) {
          if (r.h === t) { num_ += r.w * (r.y - pred(r) + s[t]); den += r.w; }
          else if (r.a === t) { num_ -= r.w * (r.y - pred(r) - s[t]); den += r.w; }
        }
        s[t] = num_ / (den + lamS);
      }
    }
    if (o.useB2B && o.calendar) {
      let num_ = 0, den = 0;
      for (const r of obs) { if (!r.b2b) continue; num_ += r.w * r.b2b * (r.y - pred(r) + beta * r.b2b); den += r.w * r.b2b * r.b2b; }
      beta = den > 0 ? num_ / (den + lamB) : 0;
    }
  }
  // Residual scale (on pace scale), effective-dof corrected.
  let sse = 0;
  for (const r of obs) {
    const p = pred(r);
    const e = mult ? Math.exp(r.y) - Math.exp(p) : r.y - p;
    sse += e * e;
  }
  const pEff = 1 + [...teams].reduce((acc, t) => acc + wsum[t] / (wsum[t] + lam), 0) / 2;
  const n = obs.length;
  const sigma = Math.sqrt(sse / Math.max(1, n - pEff));
  const L = mult ? Math.exp(mu) : mu;
  const out = {};
  for (const t of teams) {
    const se = sigma / Math.sqrt(wsum[t] + lam); // on pace scale (mult: approx via delta method, sigma ≈ L·σ_log)
    out[t] = {
      adjPace: mult ? L * Math.exp(a[t]) : L + a[t],
      effect: a[t],
      homeSplit: o.useHomeSplit ? s[t] : 0,
      games: nGames[t], homeGames: nHome[t], awayGames: nAway[t], weight: wsum[t], se,
    };
  }
  return {
    version: PACE_V2_VERSION, model: mult ? 'multiplicative' : 'additive', leaguePace: L, mu,
    b2b: o.useB2B && o.calendar ? (mult ? L * (Math.exp(beta) - 1) : beta) : null,
    b2bRaw: beta, sigma, nGames: n, teams: out, asOfDay: Number.isFinite(asOf) ? asOf : null,
    opts: { priorGames: lam, halfLifeDays: hl, useB2B: !!(o.useB2B && o.calendar), useHomeSplit: !!o.useHomeSplit },
  };
}

/**
 * Project the pace of one game from fitted ratings.
 * @param {object} ratings from fitPaceRatings
 * @param {{home:string, away:string, homeRest?:number|null, awayRest?:number|null}} game
 * @param {{z80?:number}} [opts]
 * @returns {{pace:number|null, sd:number|null, lo80:number|null, hi80:number|null, components?:object, reason?:string}}
 */
export function projectGamePace(ratings, game, opts = {}) {
  if (!ratings) return { pace: null, sd: null, lo80: null, hi80: null, reason: 'no ratings' };
  if (!game || !game.home || !game.away) return { pace: null, sd: null, lo80: null, hi80: null, reason: 'missing teams' };
  const z = opts.z80 ?? PACE_DEFAULTS.z80;
  const mult = ratings.model === 'multiplicative';
  const unk = { effect: 0, homeSplit: 0, se: ratings.sigma / Math.sqrt(ratings.opts.priorGames || 1), games: 0, adjPace: ratings.leaguePace };
  const H = ratings.teams[game.home] || unk, A = ratings.teams[game.away] || unk;
  const b2bCount = (game.homeRest === 0 ? 1 : 0) + (game.awayRest === 0 ? 1 : 0);
  const lin = ratings.mu + H.effect + A.effect + (H.homeSplit || 0) - (A.homeSplit || 0) + (ratings.opts.useB2B ? ratings.b2bRaw * b2bCount : 0);
  const pace = mult ? Math.exp(lin) : lin;
  const sd = Math.sqrt(ratings.sigma ** 2 + H.se ** 2 + A.se ** 2);
  return {
    pace, sd, lo80: pace - z * sd, hi80: pace + z * sd,
    components: {
      model: ratings.model, leaguePace: ratings.leaguePace, homeAdjPace: H.adjPace, awayAdjPace: A.adjPace,
      b2bCount, b2bEffectPerTeam: ratings.b2b, homeGames: H.games, awayGames: A.games,
      unknownTeams: [!ratings.teams[game.home] && game.home, !ratings.teams[game.away] && game.away].filter(Boolean),
    },
  };
}

/**
 * Convenience: fit on all games in `daily` played before `date` and project home vs away.
 * Output is the proposed `analysis.pace` snapshot block.
 * @param {object} daily parsed daily.json
 * @param {{home:string, away:string, date:string}} game
 * @param {object} [opts] PACE_DEFAULTS overrides
 * @returns {object} {pace, sd, lo80, hi80, possessions, model, leaguePace, homeAdjPace, awayAdjPace, homeRest, awayRest, b2bEffectPerTeam, sample, label} or {pace:null, reason}
 */
export function paceMatchup(daily, game, opts = {}) {
  if (!daily || !daily.teams) return { pace: null, reason: 'daily.json missing teams' };
  if (!game || !game.home || !game.away || !game.date) return { pace: null, reason: 'game needs home, away, date' };
  const { games } = buildPaceGames(daily, opts);
  const calendar = gameCalendar(daily);
  const day = dayIndex(game.date);
  const ratings = fitPaceRatings(games, { ...opts, calendar, asOfDay: day });
  if (!ratings) return { pace: null, reason: 'fewer than 5 played games with complete logs' };
  const homeRest = restDays(calendar, game.home, day), awayRest = restDays(calendar, game.away, day);
  const p = projectGamePace(ratings, { home: game.home, away: game.away, homeRest, awayRest }, opts);
  return {
    pace: p.pace, sd: p.sd, lo80: p.lo80, hi80: p.hi80,
    possessions: p.pace, // per 48 min; regulation game possessions per team ≈ pace
    model: ratings.model, leaguePace: ratings.leaguePace,
    homeAdjPace: p.components.homeAdjPace, awayAdjPace: p.components.awayAdjPace,
    homeRest, awayRest, b2bEffectPerTeam: ratings.b2b,
    sample: { games: ratings.nGames, homeGames: p.components.homeGames, awayGames: p.components.awayGames, unknownTeams: p.components.unknownTeams },
    scale: games.some((g) => g.orebMissing) ? 'plays (OREB missing in source; biased high by ~team OREB)' : 'possessions',
    version: PACE_V2_VERSION, label: 'unbacktested',
  };
}

/**
 * Walk-forward validation: for each game day, fit on strictly earlier games and predict that
 * day's games. Reports MAE/RMSE/bias/80% coverage per configuration plus naive baselines.
 * @param {object} daily
 * @param {{minTrainGames?:number, configs?:Array<{name:string, opts:object}>}} [opts]
 * @returns {{n:number, firstDate:string|null, lastDate:string|null, results:Array<object>}}
 */
export function validatePace(daily, opts = {}) {
  const { games } = buildPaceGames(daily, opts);
  const calendar = gameCalendar(daily);
  const minTrain = opts.minTrainGames ?? 40;
  const configs = opts.configs || [
    { name: 'multiplicative (default)', opts: {} },
    { name: 'additive', opts: { model: 'additive' } },
    { name: 'multiplicative, no b2b', opts: { useB2B: false } },
    { name: 'multiplicative, half-life 21d', opts: { halfLifeDays: 21 } },
    { name: 'multiplicative, half-life 45d', opts: { halfLifeDays: 45 } },
    { name: 'multiplicative, prior 3 games', opts: { priorGames: 3 } },
    { name: 'multiplicative, prior 15 games', opts: { priorGames: 15 } },
    { name: 'multiplicative, home/road split', opts: { useHomeSplit: true } },
  ];
  const days = [...new Set(games.map((g) => g.day))].sort((a, b) => a - b);
  const acc = new Map();
  const push = (name, err, covered) => {
    if (!acc.has(name)) acc.set(name, { name, n: 0, abs: 0, sq: 0, bias: 0, cov: 0, covN: 0 });
    const a = acc.get(name); a.n++; a.abs += Math.abs(err); a.sq += err * err; a.bias += err;
    if (covered != null) { a.covN++; if (covered) a.cov++; }
  };
  let tested = 0, firstDate = null, lastDate = null;
  for (const d of days) {
    const train = games.filter((g) => g.day < d);
    if (train.length < minTrain) continue;
    const test = games.filter((g) => g.day === d);
    const lg = train.reduce((s, g) => s + g.pace, 0) / train.length;
    const raw = new Map();
    for (const g of train) for (const t of [g.home, g.away]) { if (!raw.has(t)) raw.set(t, []); raw.get(t).push(g.pace); }
    const rawAvg = (t) => (raw.has(t) ? raw.get(t).reduce((s, x) => s + x, 0) / raw.get(t).length : lg);
    const fits = configs.map((c) => fitPaceRatings(games, { ...c.opts, calendar, asOfDay: d }));
    for (const g of test) {
      tested++; firstDate = firstDate || g.date; lastDate = g.date;
      push('baseline: league mean', lg - g.pace, null);
      push('baseline: mean of raw team paces', 0.5 * (rawAvg(g.home) + rawAvg(g.away)) - g.pace, null);
      configs.forEach((c, i) => {
        const p = projectGamePace(fits[i], { home: g.home, away: g.away, homeRest: restDays(calendar, g.home, g.day), awayRest: restDays(calendar, g.away, g.day) });
        if (p.pace == null) return;
        push(c.name, p.pace - g.pace, g.pace >= p.lo80 && g.pace <= p.hi80);
      });
    }
  }
  const results = [...acc.values()].map((a) => ({
    name: a.name, n: a.n, mae: a.abs / a.n, rmse: Math.sqrt(a.sq / a.n), bias: a.bias / a.n,
    coverage80: a.covN ? a.cov / a.covN : null,
  }));
  return { n: tested, firstDate, lastDate, totalGames: games.length, results };
}
