// Engine v2 integrator: runs the 18 v2 research modules on a finished snapshot and attaches their output,
// additively, as `game.analysis.v2` (per game), `player.v2` (per player) and `snapshot.method.v2` (per slate).
// v1 numbers (win probability, margin, total, minutes, projections) are never changed here: every v2 block is
// display-only and labelled UNBACKTESTED until a walk-forward backtest says otherwise (docs/research/*.md).
// Pure, deterministic, zero dependencies, no `node:` imports. Never throws: a module that fails or lacks data
// yields { ok: false, reason } in its slot and the rest still run.

import { fitFromDaily, gameBlowout } from './blowout.js';
import { runBaselineEvaluation } from './calibration.js';
import { buildDvP, playerDvP } from './dvp.js';
import { buildEloV2, eloMatchup, glickoMatchup } from './elo-v2.js';
import { analyzeGameFouls } from './fouls.js';
import { fourFactorsSlate } from './four-factors.js';
import { buildHomeCourtModel, hcaForGame } from './home-court.js';
import { analyzeMarket } from './market-v2.js';
import { fromSnapshotGame } from './minutes-v2.js';
import { buildPaceGames, fitPaceRatings, gameCalendar, projectGamePace, restDays, PACE_V2_VERSION } from './pace-v2.js';
import { buildContext, playerRatesV2, summarizeRates } from './player-rates-v2.js';
import { crewRefereeEffects } from './referees.js';
import { scoreDist } from './score-dist.js';
import { fitPriors, shootingForGame } from './shooting.js';
import { tagSlate } from './situational.js';
import { teamRatingsV2 } from './team-ratings-v2.js';
import { leagueBaselines, usageScenarios } from './usage.js';
import { computeLeagueWowy, redistribute } from './wowy.js';

export const V2_VERSION = '2.0.0-integrated';
export const V2_LABEL = 'UNBACKTESTED — v2 research modules, display only; v1 numbers unchanged';
export const MODULES = Object.freeze(['market', 'scoreDist', 'homeCourt', 'teamRatings', 'elo', 'pace', 'fourFactors',
  'referees', 'situational', 'blowout', 'minutes', 'fouls', 'shooting', 'dvp', 'rates', 'usage', 'wowy', 'calibration']);

const UNCERTAIN = /questionable|doubtful|day-to-day|probable|gtd/i;
const r = (x, d = 3) => (Number.isFinite(x) ? Math.round(x * 10 ** d) / 10 ** d : null);
const errText = e => String((e && e.message) || e || 'error');

/** Run fn; on throw return { ok:false, reason }. Records timing in `timings`. */
function safe(name, fn, timings) {
  const t0 = Date.now();
  try { return fn(); } catch (e) { return { ok: false, reason: `${name} threw: ${errText(e)}` }; }
  finally { if (timings) timings[name] = (timings[name] || 0) + (Date.now() - t0); }
}

/** Was the module's result usable? Modules use different shapes for "no data". */
function usable(x) {
  if (!x || typeof x !== 'object') return false;
  if (x.ok === false || x.available === false) return false;
  if ('ctx' in x && x.ctx === null) return false;
  if ('teams' in x && x.teams === null) return false;
  if ('ratings' in x && x.ratings === null) return false;
  if ('league' in x && x.league === null) return false;
  return true;
}

/**
 * Fit everything that is fitted once per slate.
 * @param {object} daily daily.json
 * @param {Array<object>} games snapshot games (need id, home.abbr, away.abbr, neutral)
 * @param {{slateDate?: string, runCalibration?: boolean}} [opts]
 * @returns {object} context for gameV2(); every slot is a module result or { ok:false, reason }
 */
export function buildSlateV2(daily, games = [], opts = {}) {
  const timings = {};
  const asOf = opts.slateDate || daily?.date || null;
  if (!daily || !daily.teams || !Object.keys(daily.teams).length) {
    return { ok: false, reason: 'daily.json missing or has no teams', asOf, timings };
  }
  const list = (games || []).filter(g => g?.home?.abbr && g?.away?.abbr);
  const matchups = list.map(g => ({ id: g.id, home: g.home.abbr, away: g.away.abbr, neutral: !!g.neutral }));
  const ctx = { ok: true, asOf, daily, timings };
  ctx.blowCurves = safe('blowout', () => fitFromDaily(daily), timings);
  ctx.homeCourt = safe('homeCourt', () => buildHomeCourtModel(daily, { asOf }), timings);
  ctx.teamRatings = safe('teamRatings', () => teamRatingsV2(daily, { asOf, matchups }), timings);
  ctx.elo = safe('elo', () => buildEloV2(daily, { asOf }), timings);
  ctx.fourFactors = safe('fourFactors', () => fourFactorsSlate(daily, matchups, { asOf }), timings);
  ctx.situational = safe('situational', () => tagSlate({ games: list }, daily), timings);
  ctx.pace = safe('pace', () => fitSlatePace(daily, asOf), timings);
  ctx.dvp = safe('dvp', () => buildDvP(daily, asOf ? { before: asOf } : {}), timings);
  ctx.rates = safe('rates', () => buildContext(daily, asOf ? { before: asOf } : {}), timings);
  ctx.shootPriors = safe('shooting', () => fitPriors(daily), timings);
  ctx.usageLeague = safe('usage', () => leagueBaselines(daily), timings);
  ctx.wowy = safe('wowy', () => computeLeagueWowy(daily), timings);
  ctx.calibration = opts.runCalibration !== true ? { ok: false, reason: 'skipped' } : safe('calibration', () => runBaselineEvaluation(daily), timings);
  return ctx;
}

/** Pace ratings fitted once per slate on games strictly before the ET slate date (paceMatchup does this per game). */
function fitSlatePace(daily, asOf) {
  if (!asOf) return { ok: false, reason: 'no slate date for the pace cutoff' };
  const day = Math.round(Date.parse(String(asOf).slice(0, 10) + 'T00:00:00Z') / 86400000);
  if (!Number.isFinite(day)) return { ok: false, reason: `bad slate date ${asOf}` };
  const { games } = buildPaceGames(daily);
  const calendar = gameCalendar(daily);
  const ratings = fitPaceRatings(games, { calendar, asOfDay: day });
  if (!ratings) return { ok: false, reason: 'fewer than 5 played games with complete logs' };
  return { ok: true, day, calendar, ratings, orebMissing: games.some(g => g.orebMissing) };
}

/** Per-game pace from the slate fit; same output fields as paceMatchup(). */
function paceFor(P, home, away) {
  if (!usable(P)) return { pace: null, reason: P?.reason || 'pace fit unavailable' };
  const homeRest = restDays(P.calendar, home, P.day), awayRest = restDays(P.calendar, away, P.day);
  const p = projectGamePace(P.ratings, { home, away, homeRest, awayRest });
  if (p.pace == null) return { pace: null, reason: p.reason || 'no projection' };
  return {
    pace: p.pace, sd: p.sd, lo80: p.lo80, hi80: p.hi80, possessions: p.pace, model: P.ratings.model, leaguePace: P.ratings.leaguePace,
    homeAdjPace: p.components?.homeAdjPace ?? null, awayAdjPace: p.components?.awayAdjPace ?? null, homeRest, awayRest,
    b2bEffectPerTeam: P.ratings.b2b, sample: { games: P.ratings.nGames },
    scale: P.orebMissing ? 'plays (OREB missing in source; biased high by ~team OREB)' : 'possessions', version: PACE_V2_VERSION, label: 'unbacktested',
  };
}

/** Situational spots without the long literature text (that lives in docs/research/situational.md). */
function slimSituational(s) {
  if (!s || s.ok === false) return s || { ok: false, reason: 'not tagged' };
  const side = x => x ? { abbr: x.abbr, spots: (x.spots || []).map(sp => ({ key: sp.key, label: sp.label, verdict: sp.literature?.verdict ?? null, detail: sp.detail ?? null })) } : null;
  return { displayOnly: true, version: s.version, date: s.date, home: side(s.home), away: side(s.away) };
}

/** Compact summaries so the snapshot stays a phone-sized payload. */
function slimMarket(m) {
  if (!m || m.available === false) return m || { available: false, reason: 'no market' };
  const { books, history, ...rest } = m; // per-book detail already lives in game.odds
  return rest;
}

function slimScoreDist(sd) {
  if (!sd || !sd.ok) return sd;
  const { joint, ...rest } = sd; // the full joint lattice is thousands of cells
  return rest;
}

function slimFourFactors(ff, id) {
  if (!usable(ff)) return { ok: false, reason: ff?.reason || 'four factors unavailable' };
  const g = ff.games.find(x => x.id === id);
  if (!g) return { ok: false, reason: 'game not in four-factors slate' };
  return { ...g, edges: (g.edges || []).slice(0, 4) };
}

function wowyFor(ctx, game) {
  if (!usable(ctx.wowy)) return { ok: false, reason: ctx.wowy?.reason || 'wowy unavailable' };
  const out = {};
  for (const side of ['home', 'away']) {
    const abbr = game[side].abbr; const team = ctx.daily.teams[abbr];
    const flagged = (game.injuries || []).filter(i => i.team === abbr && i.id && (UNCERTAIN.test(i.status || '') || /out/i.test(i.status || '')));
    const panels = [];
    for (const inj of flagged.slice(0, 4)) {
      if (!team) break;
      const red = safe('wowy', () => redistribute(team, [String(inj.id)], { priors: ctx.wowy.priors, abbr, schedule: team.schedule }), ctx.timings);
      if (!red || red.reason || !Array.isArray(red.teammates)) { panels.push({ id: String(inj.id), name: inj.name, status: inj.status, ok: false, reason: red?.reason || 'no wowy rows' }); continue; }
      const top = red.teammates.filter(t => t.hasSample !== false)
        .sort((x, y) => Math.abs(y.delta?.pts ?? 0) - Math.abs(x.delta?.pts ?? 0)).slice(0, 5)
        .map(t => ({ id: t.id, name: t.name, delta: t.delta, nWith: t.n_with ?? null, nWithout: t.n_without ?? null }));
      panels.push({ id: String(inj.id), name: inj.name, status: inj.status, ok: true, method: red.method, gamesMissed: red.out?.[0]?.gp === 0 ? 'no games played this season' : null, teammates: top, conservation: red.conservation });
    }
    out[side] = panels;
  }
  return { ok: true, label: 'unbacktested, shrunk', ...out };
}

function usageFor(ctx, game) {
  if (!usable(ctx.usageLeague)) return { ok: false, reason: ctx.usageLeague?.reason || 'usage baselines unavailable' };
  const out = { ok: true };
  for (const side of ['home', 'away']) {
    const team = ctx.daily.teams[game[side].abbr];
    if (!team) { out[side] = { ok: false, reason: `${game[side].abbr} not in daily.json` }; continue; }
    const u = safe('usage', () => usageScenarios(team, { injuries: (game.injuries || []).filter(i => i.team === game[side].abbr), league: ctx.usageLeague }), ctx.timings);
    if (!u || !u.ok) { out[side] = { ok: false, reason: u?.reason || 'no scenarios' }; continue; }
    out[side] = {
      ok: true, out: u.out, uncertain: u.uncertain,
      scenarios: (u.scenarios || []).slice(0, 6).map(s => {
        const m = s.byMethod?.proportional || Object.values(s.byMethod || {})[0];
        const players = (m?.players || []).filter(p => Math.abs((p.usg ?? 0) - (p.usgBase ?? p.usg ?? 0)) > 0.002).slice(0, 6)
          .map(p => ({ id: p.id, name: p.name, usgBase: r(p.usgBase), usg: r(p.usg), ts: r(p.ts) }));
        return { key: s.key, label: s.label, absent: s.absent, teamOrtgDelta: m?.teamOrtgDeltaWitus ?? null, players };
      }),
    };
  }
  return out;
}

/**
 * v2 block for one game. Also writes `player.v2` onto each analysis.players[] row it can match.
 * @param {object} ctx buildSlateV2 output
 * @param {object} game snapshot game (mutated: game.analysis.players[].v2)
 * @returns {object} the analysis.v2 block
 */
export function gameV2(ctx, game) {
  const base = { version: V2_VERSION, label: V2_LABEL };
  if (!ctx || !ctx.ok) return { ...base, ok: false, reason: ctx?.reason || 'no v2 context' };
  if (!game?.home?.abbr || !game?.away?.abbr) return { ...base, ok: false, reason: 'game teams missing' };
  const T = ctx.timings; const a = game.analysis || {}; const H = game.home.abbr, A = game.away.abbr;
  const out = { ...base, ok: true };

  out.market = slimMarket(safe('market', () => analyzeMarket(game.odds || null), T));
  out.scoreDist = slimScoreDist(safe('scoreDist', () => scoreDist({
    margin: a.margin?.mean, total: a.total?.mean, poss: a.poss,
    spreadLine: game.odds?.spreadHome ?? null, totalLine: game.odds?.total ?? null,
  }), T));
  out.homeCourt = usable(ctx.homeCourt) ? safe('homeCourt', () => hcaForGame(ctx.homeCourt, { home: H, away: A, neutral: !!game.neutral }), T) : { hca: null, reason: ctx.homeCourt?.reason || 'model unavailable' };
  out.teamRatings = usable(ctx.teamRatings) ? {
    matchup: (ctx.teamRatings.matchups || []).find(m => m.home === H && m.away === A) || null,
    home: ctx.teamRatings.ratings?.teams?.[H] ?? null, away: ctx.teamRatings.ratings?.teams?.[A] ?? null,
    leagueOrtg: ctx.teamRatings.ratings?.mu ?? null,
  } : { ok: false, reason: ctx.teamRatings?.reason || 'ratings unavailable' };
  out.elo = usable(ctx.elo) ? safe('elo', () => ({
    elo: ctx.elo.elo?.ratings ? eloMatchup(ctx.elo.elo.ratings, H, A, { neutral: !!game.neutral }) : null,
    glicko: ctx.elo.glicko?.ratings ? glickoMatchup(ctx.elo.glicko.ratings, H, A, { neutral: !!game.neutral }) : null,
  }), T) : { ok: false, reason: ctx.elo?.reason || 'elo unavailable' };
  out.pace = safe('pace', () => paceFor(ctx.pace, H, A), T);
  out.fourFactors = slimFourFactors(ctx.fourFactors, game.id);
  out.referees = safe('referees', () => crewRefereeEffects(game.officials || []), T);
  out.situational = slimSituational(ctx.situational?.byGame?.[game.id] ?? { ok: false, reason: ctx.situational?.reason || 'not tagged' });

  // per-player modules
  const players = Array.isArray(a.players) ? a.players : [];
  const minutesById = {}; for (const p of players) if (p?.id && Number.isFinite(p.min?.mean)) {
    minutesById[String(p.id)] = { mean: p.min.mean, sd: Math.max(1, ((p.min.p90 ?? p.min.mean) - (p.min.p10 ?? p.min.mean)) / 2.563) };
  }
  const minutesMean = Object.fromEntries(Object.entries(minutesById).map(([k, v]) => [k, v.mean]));
  const blow = safe('blowout', () => gameBlowout({
    spreadHome: game.odds?.spreadHome ?? null, marginMean: a.margin?.mean ?? null, sd: a.margin?.sd ?? null,
    home: ctx.daily.teams[H], away: ctx.daily.teams[A], curves: usable(ctx.blowCurves) ? ctx.blowCurves : undefined,
  }), T);
  out.blowout = blow?.probs ? { ...blow.probs, curves: usable(ctx.blowCurves) ? { knot: ctx.blowCurves.knot, source: ctx.blowCurves.source } : null } : { ok: false, reason: blow?.reason };
  const mins = safe('minutes', () => fromSnapshotGame(ctx.daily, game), T);
  out.minutes = mins && (mins.home || mins.away) ? { version: mins.version, status: mins.status } : { ok: false, reason: mins?.reason || 'minutes-v2 unavailable' };
  const fouls = safe('fouls', () => analyzeGameFouls(ctx.daily, H, A, { asOf: ctx.asOf, minutesById }), T);
  out.fouls = !fouls || fouls.ok === false || fouls.value === null || !fouls.home ? { ok: false, reason: fouls?.reason || 'no foul output' } : {
    ok: true, label: 'UNBACKTESTED', home: fouls?.home?.oppDraw ? { drawFactor: r(fouls.home.oppDraw.factor) } : null,
    away: fouls?.away?.oppDraw ? { drawFactor: r(fouls.away.oppDraw.factor) } : null,
  };
  const shoot = safe('shooting', () => shootingForGame(ctx.daily, H, A, { priors: usable(ctx.shootPriors) ? ctx.shootPriors : null, minutes: minutesMean }), T);
  const luck = side => { const L = shoot?.[side]?.luck; if (!L) return null; const pick = x => x ? { games: x.games, actual: x.actual, projected: x.projected, luckVsShooters: x.luckVsShooters, ptsPerGameVsShooters: x.pointsPerGameVsShooters, regressionPtsPerGame: x.regressionPtsPerGame } : null; return { team: L.team, defense: pick(L.defense), offense: pick(L.offense), note: L.note ?? null }; };
  const lH = luck('home'), lA = luck('away');
  out.shooting = !shoot || shoot.ok === false || shoot.value === null || (!lH && !lA)
    ? { ok: false, reason: shoot?.reason || 'no shooting output' }
    : { ok: true, label: shoot?.status || 'UNBACKTESTED', home: lH, away: lA, partial: !lH || !lA };
  out.usage = usageFor(ctx, game);
  out.wowy = wowyFor(ctx, game);

  const index = (list, key = 'id') => { const m = new Map(); for (const x of list || []) if (x && x[key] != null) m.set(String(x[key]), x); return m; };
  const blowIdx = index(blow?.players);
  const minIdx = new Map([...index(mins?.home?.players), ...index(mins?.away?.players)]);
  const foulIdx = new Map([...index(fouls?.home?.players), ...index(fouls?.away?.players)]);
  const shootIdx = new Map([...index(shoot?.home?.players), ...index(shoot?.away?.players)]);
  let attached = 0;
  for (const p of players) {
    if (!p?.id) continue;
    const id = String(p.id); const team = p.team === H ? H : p.team === A ? A : null; const opp = team === H ? A : team === A ? H : null;
    const dp = team ? (ctx.daily.teams[team]?.players || []).find(x => String(x.id) === id) : null;
    const v = {};
    if (dp && opp && usable(ctx.dvp)) {
      const mm = safe('dvp', () => playerDvP(ctx.dvp, dp, opp), T);
      if (mm && !mm.reason && mm.oppAdj) v.dvp = { group: mm.group, n: mm.n, oppAdj: mm.oppAdj };
    }
    if (dp && usable(ctx.rates)) {
      const rv = safe('rates', () => summarizeRates(playerRatesV2(dp, ctx.rates, { team, opp })), T);
      if (rv?.per36) { const k = ['PTS', 'REB', 'AST', '3PM', 'STL', 'BLK', 'TOV']; const pick = o => Object.fromEntries(k.map(x => [x, o?.[x] ?? null])); v.rates = { per36: pick(rv.per36), se36: pick(rv.se36), paceFactor: rv.paceFactor, role: rv.role, games: rv.games }; }
    }
    const b = blowIdx.get(id); if (b && b.ok !== false) v.blowout = { role: b.role, shift: b.shift, se: b.se, source: b.source };
    const m = minIdx.get(id); if (m) v.minutes = { mean: r(m.mean, 1), p10: r(m.p10, 1), p90: r(m.p90, 1), pPlay: r(m.pPlay, 3), role: m.role ?? null, why: typeof m.reason === 'string' ? m.reason.slice(0, 120) : null };
    const f = foulIdx.get(id); if (f) v.fouls = { pFoulOut: r(f.pFoulOut), pGe5: r(f.pGe5), expMinutesLost: r(f.expMinutesLost, 2), pf36: r(f.pf36, 2) };
    const s = shootIdx.get(id); if (s && Number.isFinite(s.mean)) v.shooting = { exp3pm: r(s.mean, 2), fg3pct: r(s.fg3pct, 3), p10: s.p10 ?? null, p90: s.p90 ?? null, pOver: s.pOver ?? null };
    if (Object.keys(v).length) { p.v2 = v; attached++; }
  }
  out.playersAttached = attached;
  const GAME_LEVEL = ['market', 'scoreDist', 'homeCourt', 'teamRatings', 'elo', 'pace', 'fourFactors', 'referees', 'situational', 'blowout', 'minutes', 'fouls', 'shooting', 'usage', 'wowy'];
  out.modulesOk = GAME_LEVEL.filter(k => { const x = out[k]; return !!x && x.ok !== false && x.available !== false && x.pace !== null && x.hca !== null && x.delta !== null; });
  return out;
}

/** Slate-level summary for snapshot.method.v2. */
export function slateSummaryV2(ctx) {
  if (!ctx || !ctx.ok) return { version: V2_VERSION, label: V2_LABEL, ok: false, reason: ctx?.reason || 'no context' };
  const cal = ctx.calibration;
  const ff = ctx.fourFactors;
  return {
    version: V2_VERSION, label: V2_LABEL, ok: true, asOf: ctx.asOf,
    modules: Object.fromEntries([
      ['blowoutCurves', ctx.blowCurves], ['homeCourt', ctx.homeCourt], ['teamRatings', ctx.teamRatings], ['elo', ctx.elo],
      ['fourFactors', ff], ['situational', ctx.situational], ['dvp', ctx.dvp], ['rates', ctx.rates],
      ['shootingPriors', ctx.shootPriors], ['usageLeague', ctx.usageLeague], ['wowy', ctx.wowy], ['calibration', cal],
    ].map(([k, v]) => [k, usable(v) ? 'ok' : `unavailable: ${v?.reason || 'no data'}`])),
    homeCourtLeague: usable(ctx.homeCourt) ? ctx.homeCourt.league?.posterior ?? null : null,
    fourFactors: usable(ff) ? { status: ff.status, asOf: ff.asOf, nGames: ff.nGames, weights: ff.weights ?? null } : null,
    calibration: usable(cal) ? {
      label: 'unbacktested', n: cal.data?.forecastable ?? null,
      logLoss: r(cal.binary?.raw?.logLoss, 4), brier: r(cal.binary?.raw?.brier, 4),
      ece: r(cal.binary?.raw?.calibration?.ece, 4), crps: r(cal.margin?.crpsNormalMean, 3), asOf: cal.data?.asOf ?? null,
    } : null,
    timingsMs: ctx.timings,
  };
}

/**
 * One call for core/snapshot.js: attach v2 to every game of a snapshot in place.
 * @param {object} snap snapshot { games, slateDate, method }
 * @param {object} daily daily.json
 * @param {{runCalibration?: boolean}} [opts]
 * @returns {object} snap (same object)
 */
export function applyV2(snap, daily, opts = {}) {
  if (!snap || !Array.isArray(snap.games)) return snap;
  const ctx = buildSlateV2(daily, snap.games, { slateDate: snap.slateDate, ...opts });
  for (const g of snap.games) {
    if (!g.analysis) continue;
    g.analysis.v2 = safe('game', () => gameV2(ctx, g), ctx.timings);
  }
  snap.method = { ...(snap.method || {}), v2: slateSummaryV2(ctx) };
  return snap;
}
