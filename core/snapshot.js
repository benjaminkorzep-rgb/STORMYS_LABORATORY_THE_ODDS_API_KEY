// Snapshot builder shared by Writer B (GitHub Actions), Writer C (Supabase) and the browser.
// Writer A (Cloudflare Worker, 10 ms CPU) uses lightRefresh(): it re-fetches live ESPN state and merges it onto
// the newest full snapshot published by B/C, recomputing alerts, changes and line history only.
import { espnScoreboard, espnSummary, espnInjuries } from './adapters/espn.js';
import { gameFromEvent, applySummary, injuriesIndex, engineInput, slateDateET, shiftDate } from './normalize.js';
import { analyzeGame, STATUS_LINE, DEFAULT_LEAGUE, ENGINE_VERSION } from './engine/index.js';
import { LAMBDA_PRIOR } from './engine/market.js';
import { gameParagraphs, slateParagraphs, reasoningEntry } from './narrative.js';
import { applyV2 } from './engine/v2/slate.js';

export const SCHEMA_VERSION = 2;
// Module census from the payload (counting rule W-2 tier: named block present, non-null, not an "unavailable" stub,
// varying across games/players, honesty label present). Calibration is slate-level, REPORTING-ONLY, never in the
// numerator. W-1 (import chain) and W-3 (deployed + live after a cycle) are proven outside the gate, in STATE.md.
export const V2_MODULES = [
  ['pace-v2', 'game', 'pace'], ['four-factors', 'game', 'fourFactors'], ['situational', 'game', 'situational'],
  ['blowout', 'game', 'blowout'], ['wowy', 'game', 'wowy'], ['dvp', 'player', 'dvp'], ['home-court', 'game', 'homeCourt'],
  ['referees', 'game', 'referees'], ['fouls', 'game', 'fouls'], ['team-ratings-v2', 'game', 'teamRatings'],
  ['elo-v2', 'game', 'elo'], ['minutes-v2', 'game', 'minutes'], ['player-rates-v2', 'player', 'rates'],
  ['usage', 'game', 'usage'], ['shooting', 'game', 'shooting'], ['score-dist', 'game', 'scoreDist'],
  ['market-v2', 'game', 'market'], ['calibration', 'slate', 'calibration'],
];
const isStub = b => b == null || (typeof b === 'object' && (b.ok === false || (Object.keys(b).length <= 2 && 'reason' in b)));
export function moduleCensus(snap) {
  const games = (snap?.games || []).filter(g => g.analysis);
  const live = [];
  for (const [name, level, key] of V2_MODULES) {
    if (level === 'slate') continue;
    let blocks;
    if (level === 'game') blocks = games.map(g => (g.analysis.v2?.label ? g.analysis.v2?.[key] : null));
    else blocks = games.flatMap(g => (g.analysis.v2?.label ? (g.analysis.players || []).map(p => p.v2?.[key]).filter(b => b != null) : [null]));
    if (!blocks.length || blocks.some(isStub)) continue;
    if (new Set(blocks.map(b => JSON.stringify(b))).size < 2) continue; // constant = placeholder
    live.push(name);
  }
  const cal = snap?.method?.v2?.calibration;
  return { count: live.length, of: V2_MODULES.length, modules: live, tier: 'payload (W-2)', calibration: isStub(cal) ? 'absent' : 'present (reporting-only, not counted)' };
}

// League-feed status override for a per-game injury row: only when the feed record's team crosswalks to the row's team.
const leagueStatus = (injIdx, x, g) => {
  const r = injIdx.get(x.id); if (!r) return null;
  const side = x.team === g.home?.abbr ? g.home : x.team === g.away?.abbr ? g.away : null;
  return side && ((r.teamId && r.teamId === String(side.id)) || (r.teamAbbr && r.teamAbbr === side.abbr)) ? r.status : null;
};

// Market completeness: a game without a spread, a total and a no-vig price is explicitly excluded, never shown as "–".
export function marketStatus(g) {
  const o = g.odds || {}; const missing = ['spreadHome', 'total', 'noVigHome'].filter(k => !Number.isFinite(o[k]));
  return missing.length ? { code: 'MARKET_UNAVAILABLE', missing } : { code: 'OK' };
}


// ── Job 1 data-integrity gate (G1–G10). Runs on every built snapshot before publish; any FAIL blocks the publish and
// the caller keeps the prior good snapshot live. Gates not yet built report NOT_BUILT (they never pass silently).
export const GATE_IDS = ['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'G8', 'G9', 'G10'];
const ET_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
const gateResult = (violations) => ({ status: violations.length ? 'FAIL' : 'PASS', violation_count: violations.length, examples: violations.slice(0, 5) });
const GATES = {
  // G1 slate identity: every game's tip date (America/New_York calendar day) equals today's slate date, ids unique.
  G1(snap, { now }) {
    const today = ET_DAY.format(now); const v = []; const seen = new Set(); // America/New_York calendar day (directive G1), not the 06:00 rollover
    if (snap.slateDate !== today) v.push({ rule: 'slateDate', slateDate: snap.slateDate, today });
    for (const g of snap.games || []) {
      const t = g.date ? new Date(g.date) : null;
      const d = t && !Number.isNaN(t.getTime()) ? ET_DAY.format(t) : null;
      if (d !== today) v.push({ rule: 'gameDate', id: g.id, date: g.date || null, etDate: d, today });
      if (seen.has(g.id)) v.push({ rule: 'duplicateId', id: g.id }); seen.add(g.id);
    }
    return gateResult(v);
  },
  // G2 freshness: age at publish ≤ 300 s; the ESPN scoreboard call that produced the slate returned HTTP 200;
  // game count == ESPN slate count for that date (missing count = cannot verify = FAIL).
  G2(snap, { now }) {
    const v = []; const gen = Date.parse(snap.generatedAt);
    const age = Number.isNaN(gen) ? null : Math.round((now - gen) / 1000);
    if (age == null || age > 300 || age < -60) v.push({ rule: 'age', snapshot_age_sec: age, max: 300 });
    const sb = (snap.source?.calls || []).filter(c => /^espn\.scoreboard/.test(c.name)).at(-1);
    if (!sb || sb.status !== 200) v.push({ rule: 'espnStatus', call: sb?.name || null, status: sb?.status ?? null });
    const n = (snap.games || []).length; const want = snap.source?.espnSlateCount;
    if (!Number.isInteger(want) || want !== n) v.push({ rule: 'gameCount', games: n, espnSlateCount: want ?? null });
    return gateResult(v);
  },
  // G3 team affiliation: every analysed player's team equals his team in the roster source of truth (daily.teams,
  // built per team from ESPN's roster endpoint by scripts/build-daily.mjs), keyed by athleteId; and the team is one of
  // the two teams in the game. No roster source = cannot verify = FAIL.
  G3(snap, { daily }) {
    const v = []; const truth = new Map();
    for (const [abbr, t] of Object.entries(daily?.teams || {})) for (const p of t.players || []) truth.set(String(p.id), abbr);
    if (!truth.size) return gateResult([{ rule: 'noRosterSource' }]);
    for (const g of snap.games || []) {
      const sides = [g.home?.abbr, g.away?.abbr];
      for (const p of g.analysis?.players || []) {
        const want = truth.get(String(p.id));
        if (!sides.includes(p.team)) v.push({ rule: 'teamNotInGame', game: g.id, id: p.id, name: p.name, team: p.team, starter: !!p.starter });
        else if (want !== p.team) v.push({ rule: 'rosterMismatch', game: g.id, id: p.id, name: p.name, team: p.team, rosterTeam: want ?? null, starter: !!p.starter });
      }
    }
    return gateResult(v);
  },
  // G4 cardinality: exactly 5 starters per team, no duplicate player in a game, no player on both teams.
  G4(snap) {
    const v = [];
    for (const g of snap.games || []) {
      const pl = g.analysis?.players || []; const seen = new Map();
      for (const abbr of [g.home?.abbr, g.away?.abbr]) {
        const n = pl.filter(p => p.team === abbr && p.starter).length;
        if (n !== 5) v.push({ rule: 'starterCount', game: g.id, team: abbr, starters: n });
      }
      for (const p of pl) {
        const id = String(p.id);
        if (seen.has(id)) v.push({ rule: seen.get(id) === p.team ? 'duplicatePlayer' : 'bothTeams', game: g.id, id, name: p.name, teams: [seen.get(id), p.team] });
        else seen.set(id, p.team);
      }
    }
    return gateResult(v);
  },
  // G5 minutes coherence: per-team sum of projected minutes 240.0 ±1.0; every player 0 ≤ min ≤ 48; no player above
  // the solver's 42-minute clamp (core/engine/minutes.js:92) — a value above it means the clamp was undone after the
  // final adjustment. Per-team sums are emitted on every run.
  G5(snap) {
    const v = []; const team_sums = [];
    for (const g of snap.games || []) for (const abbr of [g.home?.abbr, g.away?.abbr]) {
      const pl = (g.analysis?.players || []).filter(p => p.team === abbr);
      const mins = pl.map(p => p.min?.mean);
      const sum = Math.round(mins.reduce((t, m) => t + (Number.isFinite(m) ? m : 0), 0) * 10) / 10;
      team_sums.push({ game: g.id, team: abbr, sum, max: pl.length ? Math.max(...mins.filter(Number.isFinite)) : null, players: pl.length });
      if (!(Math.abs(sum - 240) <= 1.0)) v.push({ rule: 'teamSum', game: g.id, team: abbr, sum });
      pl.forEach((p, i) => {
        const m = mins[i];
        if (!Number.isFinite(m) || m < 0 || m > 48) v.push({ rule: 'range', game: g.id, team: abbr, id: p.id, name: p.name, min: m ?? null });
        else if (m > 42) v.push({ rule: 'aboveClamp', game: g.id, team: abbr, id: p.id, name: p.name, min: m });
      });
    }
    return { ...gateResult(v), team_sums };
  },
  // G6 market completeness: spread, total and no-vig present, OR the game is explicitly excluded with reason code
  // MARKET_UNAVAILABLE (set by marketStatus()). An unexplained gap is a FAIL.
  G6(snap) {
    const v = [];
    for (const g of snap.games || []) {
      const m = marketStatus(g);
      if (m.code === 'OK') continue;
      if (g.marketStatus?.code !== 'MARKET_UNAVAILABLE') v.push({ rule: 'unexplainedGap', game: g.id, missing: m.missing });
    }
    return gateResult(v);
  },
  // G7 engine coverage: every game carries an analysis object from the engine (engineVersion set), and the placeholder
  // WHY text (site/app.js:360) appears nowhere in the published snapshot.
  G7(snap) {
    const v = [];
    for (const g of snap.games || []) if (!g.analysis || typeof g.analysis !== 'object' || !g.analysis.engineVersion) v.push({ rule: 'noAnalysis', game: g.id, engineError: g.engineError || null });
    const hits = (JSON.stringify(snap).match(PLACEHOLDER_WHY) || []).length;
    if (hits) v.push({ rule: 'placeholderWhy', occurrences: hits });
    return gateResult(v);
  },
  // G8 module wiring: count computed once from the payload (moduleCensus); a board claiming analysis is BLOCKED
  // while fewer than 10 of the 18 modules are live.
  G8(snap) {
    const c = moduleCensus(snap); const claims = (snap.games || []).some(g => g.analysis);
    return { ...gateResult(claims && c.count < 10 ? [{ rule: 'tooFewModules', count: c.count, of: c.of, min: 10 }] : []), census: c };
  },
  // G9 reference validity: the caller proves engine/params.prior.json exists and parses, and the backtest smoke run
  // exited 0 (ctx.reference = { paramsParsed, backtestSmokeExit }). Missing proof = FAIL. Until Job 2 passes this gate
  // fails by design and analysis-bearing publishes stay blocked.
  G9(snap, { reference }) {
    const v = [];
    if (reference?.paramsParsed !== true) v.push({ rule: 'params', file: 'engine/params.prior.json', paramsParsed: reference?.paramsParsed ?? null, error: reference?.paramsError ?? null });
    if (reference?.backtestSmokeExit !== 0) v.push({ rule: 'backtestSmoke', exit: reference?.backtestSmokeExit ?? null });
    return gateResult(v);
  },
  // G10 reconciliation: the ESPN roster source (daily.teams), the internal roster (analysis.players) and the market
  // slate (odds.details team token) agree on team and player sets for every game.
  G10(snap, { daily }) {
    const v = []; const teams = daily?.teams || {};
    if (!Object.keys(teams).length) return gateResult([{ rule: 'noRosterSource' }]);
    for (const g of snap.games || []) {
      const sides = [g.home?.abbr, g.away?.abbr];
      for (const abbr of sides) {
        const espn = new Set((teams[abbr]?.players || []).map(p => String(p.id)));
        if (!espn.size) { v.push({ rule: 'teamMissingFromRoster', game: g.id, team: abbr }); continue; }
        const extra = (g.analysis?.players || []).filter(p => p.team === abbr && !espn.has(String(p.id)));
        if (extra.length) v.push({ rule: 'internalNotInEspn', game: g.id, team: abbr, ids: extra.map(p => p.id) });
      }
      const tok = String(g.odds?.details || '').match(/^([A-Z]{2,4})\s/)?.[1];
      if (tok && !sides.includes(tok)) v.push({ rule: 'marketTeam', game: g.id, details: g.odds.details, teams: sides });
    }
    return gateResult(v);
  },
};
const PLACEHOLDER_WHY = /No engine analysis for this game[^"]*|showing the live market only/gi;
export function runGates(snap, ctx = {}) {
  const now = ctx.now || new Date();
  const gen = Date.parse(snap?.generatedAt);
  const per_gate = {};
  for (const id of GATE_IDS) per_gate[id] = GATES[id] ? GATES[id](snap, { ...ctx, now }) : { status: 'NOT_BUILT', violation_count: null, examples: [] };
  const st = Object.values(per_gate).map(r => r.status);
  const totals = { pass: st.filter(x => x === 'PASS').length, fail: st.filter(x => x === 'FAIL').length, not_built: st.filter(x => x === 'NOT_BUILT').length, total: st.length };
  if (totals.pass + totals.fail + totals.not_built !== totals.total) throw new Error('gate report totals do not reconcile');
  return { timestamp: now.toISOString(), snapshot_age_sec: Number.isNaN(gen) ? null : Math.round((now - gen) / 1000), per_gate, totals, publish_blocked: totals.fail > 0 || totals.not_built > 0 };
}
const callRow = (name, r) => ({ name, url: r.url, host: r.host, status: r.status, bytes: r.bytes, ms: r.ms, ok: r.ok, error: r.error || null, attempts: r.attempts || null });

export async function fetchSlate(f, { now = new Date(), calls = [] } = {}) {
  let date = slateDateET(now);
  let sb = await espnScoreboard(f, { date }); calls.push(callRow('espn.scoreboard', sb));
  let events = sb.ok ? sb.data.events || [] : [];
  // Tonight is empty or fully final → show the next slate (up to 3 days ahead).
  for (let k = 1; k <= 3 && sb.ok && (events.length === 0 || events.every(e => e.status?.type?.state === 'post')) && now.getUTCHours() >= 0; k++) {
    if (events.length && !events.every(e => e.status?.type?.state === 'post')) break;
    const next = shiftDate(date, 1); const sb2 = await espnScoreboard(f, { date: next }); calls.push(callRow('espn.scoreboard.next', sb2));
    if (!sb2.ok) break; if ((sb2.data.events || []).length) { if (!events.length || events.every(e => e.status?.type?.state === 'post')) { date = next; events = sb2.data.events; } break; } date = next;
  }
  return { ok: sb.ok, date, events, host: sb.host, count: events.length };
}

function lineHistory(prevGame, g, at) {
  const h = [...(prevGame?.odds?.history || [])];
  const o = g.odds; if (!o) return h;
  const last = h[h.length - 1];
  const pt = { at, spreadHome: o.spreadHome ?? null, total: o.total ?? null, noVigHome: o.noVigHome != null ? Math.round(o.noVigHome * 1000) / 1000 : null };
  if (!last || last.spreadHome !== pt.spreadHome || last.total !== pt.total || last.noVigHome !== pt.noVigHome) h.push(pt);
  return h.slice(-150);
}

export function computeAlerts(games, now = new Date()) {
  const out = []; const t = now.toISOString();
  for (const g of games) {
    const o = g.odds, id = g.id, nm = `${g.away.abbr} @ ${g.home.abbr}`;
    if (g.state === 'pre') {
      const mins = (new Date(g.date) - now) / 60000;
      if (mins <= 60 && mins > -5) out.push({ id: `${id}:lock`, gameId: id, type: 'lock', severity: 'crit', text: `${nm}: lineup lock in ${Math.max(0, Math.round(mins))} min`, at: t });
      if (o?.open) {
        if (o.open.spreadHome != null && o.spreadHome != null && Math.abs(o.spreadHome - o.open.spreadHome) >= 2) out.push({ id: `${id}:spread`, gameId: id, type: 'line', severity: 'warn', text: `${nm}: spread moved ${o.open.spreadHome} → ${o.spreadHome} (home)`, at: t });
        if (o.open.total != null && o.total != null && Math.abs(o.total - o.open.total) >= 3) out.push({ id: `${id}:total`, gameId: id, type: 'line', severity: 'warn', text: `${nm}: total moved ${o.open.total} → ${o.total}`, at: t });
        if (o.open.noVigHome != null && o.noVigHome != null && Math.abs(o.noVigHome - o.open.noVigHome) >= 0.05) out.push({ id: `${id}:ml`, gameId: id, type: 'line', severity: 'warn', text: `${nm}: home win chance ${Math.round(o.open.noVigHome * 100)}% → ${Math.round(o.noVigHome * 100)}% since open`, at: t });
      }
      for (const i of g.injuries || []) if (/question|doubt|day-to-day|game-time/i.test(i.status || '')) out.push({ id: `${id}:inj:${i.id || i.name}`, gameId: id, type: 'injury', severity: /doubt/i.test(i.status) ? 'crit' : 'warn', text: `${i.team} ${i.name}: ${i.status}${i.detail ? ` (${i.detail})` : ''}`, at: t });
    }
  }
  return out;
}

export function diffChanges(prev, next, now = new Date()) {
  const out = []; const at = now.toISOString();
  const pg = new Map((prev?.games || []).map(g => [g.id, g]));
  for (const g of next.games) {
    const p = pg.get(g.id); if (!p) continue;
    const cmp = (field, a, b, why) => { if (a !== b && !(a == null && b == null)) out.push({ gameId: g.id, field, from: a, to: b, why, at }); };
    cmp('state', p.state, g.state, 'game status');
    cmp('spreadHome', p.odds?.spreadHome, g.odds?.spreadHome, 'line move (market)');
    cmp('total', p.odds?.total, g.odds?.total, 'total move (market)');
    const r3 = x => (x == null ? null : Math.round(x * 1000) / 1000);
    cmp('noVigHome', r3(p.odds?.noVigHome), r3(g.odds?.noVigHome), 'moneyline move (market)');
    const pi = new Map((p.injuries || []).map(i => [i.id || i.name, i.status])); for (const i of g.injuries || []) cmp(`status:${i.name}`, pi.get(i.id || i.name) ?? 'not listed', i.status, 'injury report change');
    const w0 = p.analysis?.wp?.headline, w1 = g.analysis?.wp?.headline;
    if (w0 != null && w1 != null && Math.abs(w1 - w0) >= 0.01) out.push({ gameId: g.id, field: 'wpHeadline', from: r3(w0), to: r3(w1), why: 'engine re-run (availability/market inputs changed)', at });
  }
  return out;
}

// Full snapshot (Writers B/C). daily = per-team rosters/logs/schedules built nightly; prev = last published snapshot.
export async function buildSnapshot({ fetchImpl, writer = 'actions', now = new Date(), prev = null, daily = null, trends = null, maxSummaries = 8, league = DEFAULT_LEAGUE, runEngine = true } = {}) {
  const f = fetchImpl || fetch; const calls = [];
  const slate = await fetchSlate(f, { now, calls });
  const inj = await espnInjuries(f); calls.push(callRow('espn.injuries', inj));
  const injIdx = inj.ok ? injuriesIndex(inj.data) : new Map();
  const prevGames = new Map((prev?.games || []).map(g => [g.id, g]));
  let games = slate.events.map(gameFromEvent);
  // Summary rotation: live and soon-tipping games first, then the stalest summaries (≤ maxSummaries ESPN calls).
  const order = [...games].sort((a, b) => rank(a, now) - rank(b, now) || (prevGames.get(a.id)?.summaryAt || '').localeCompare(prevGames.get(b.id)?.summaryAt || ''));
  const fetchIds = new Set(order.filter(g => g.state !== 'post' || !prevGames.get(g.id)?.summaryAt).slice(0, maxSummaries).map(g => g.id));
  const summaries = await Promise.all(games.map(async g => {
    if (!fetchIds.has(g.id)) return null;
    const r = await espnSummary(f, { eventId: g.id }); calls.push(callRow(`espn.summary.${g.id}`, r)); return r.ok ? r.data : null;
  }));
  const at = now.toISOString();
  games = games.map((g, i) => {
    const p = prevGames.get(g.id);
    if (summaries[i]) { applySummary(g, summaries[i]); g.summaryAt = at; }
    else if (p) { // carry forward summary-derived fields
      for (const k of ['bpiHome', 'officials', 'injuries', 'h2h', 'summaryAt']) if (g[k] == null && p[k] != null) g[k] = p[k];
      if (p.odds?.books && g.odds) g.odds.books = g.odds.books?.length > 1 ? g.odds.books : p.odds.books;
      if (p.home?.last5) g.home.last5 = p.home.last5; if (p.away?.last5) g.away.last5 = p.away.last5;
    }
    // league-injury feed overrides per-game injury rows for status (fresher)
    g.injuries = (g.injuries || []).map(x => ({ ...x, status: leagueStatus(injIdx, x, g) || x.status }));
    if (g.odds) g.odds.history = lineHistory(p, g, at);
    g.dataAgeSec = g.summaryAt ? Math.round((now - new Date(g.summaryAt)) / 1000) : null;
    g.marketStatus = marketStatus(g);
    return g;
  });
  // Engine (§1 game-day loop)
  for (const g of games) {
    if (!runEngine) { g.analysis = prevGames.get(g.id)?.analysis || null; continue; }
    try {
      const input = engineInput(g, daily, injIdx, { league, now });
      g.inputsSummary = { homePlayers: input.home.players.length, awayPlayers: input.away.players.length, market: !!input.market, dailyFile: !!daily };
      g.analysis = analyzeGame(input);
    } catch (e) { g.analysis = prevGames.get(g.id)?.analysis || null; g.engineError = String(e && e.message || e); }
  }
  const snap = {
    schemaVersion: SCHEMA_VERSION, generatedAt: at, slateDate: slate.date,
    source: { writer, espnHost: slate.host, espnSlateCount: slate.count, status: calls.every(c => c.ok) ? 'ok' : calls.some(c => c.ok) ? 'partial' : 'error', calls },
    method: { status: 'priors — backtest pending', statusLine: STATUS_LINE, engineVersion: ENGINE_VERSION, lambda: LAMBDA_PRIOR, alphaPlayer: '0.75 → 0.55 by game 40', hca: league.hca, leagueOrtg: league.ortg, leaguePace: league.pace, dailyFileDate: daily?.date || null },
    league, games, narrative: null, alerts: [], changes: [],
    trends: trends || { validated: [], exploratory: [], narrative: [], registrySize: null, lastRetest: null },
  };
  // Engine v2 research modules: additive, display-only (analysis.v2, players[].v2, method.v2). Never blocks v1.
  // Not in the Worker: its 10 ms CPU budget kills the isolate before any catch runs. Calibration runs in Actions only.
  if (runEngine && daily && writer !== 'worker') {
    try { applyV2(snap, daily, { runCalibration: writer === 'actions' }); } catch (e) { snap.method.v2 = { ok: false, reason: `v2 failed: ${String(e && e.message || e)}` }; }
  }
  finalize(snap, prev, now);
  return snap;
}

export function finalize(snap, prev, now = new Date()) {
  snap.method = { ...(snap.method || {}), modulesLive: moduleCensus(snap) };
  snap.alerts = computeAlerts(snap.games, now);
  snap.changes = diffChanges(prev, snap, now).concat((prev?.changes || []).filter(c => (now - new Date(c.at)) < 24 * 3600e3)).slice(0, 300);
  const pg = new Map((prev?.games || []).map(g => [g.id, g]));
  for (const g of snap.games) {
    try { g.narrative = { paras: gameParagraphs(g, snap), source: 'rules' }; } catch (e) { g.narrative = { paras: [], source: 'rules', error: String(e) }; }
    const p = pg.get(g.id); const entry = p ? reasoningEntry(p, g) : null;
    g.reasoning = [...(p?.reasoning || [])]; if (entry) g.reasoning.push({ at: snap.generatedAt, text: entry });
    if (!p) g.reasoning.push({ at: snap.generatedAt, text: 'First analysis of this game today: engine run on priors with the current injury report and market line.' });
    g.reasoning = g.reasoning.slice(-60);
  }
  try { snap.narrative = { slate: slateParagraphs(snap, prev), source: 'rules' }; } catch (e) { snap.narrative = { slate: [], source: 'rules', error: String(e) }; }
  return snap;
}

function rank(g, now) {
  if (g.state === 'in') return 0;
  if (g.state === 'pre') { const h = (new Date(g.date) - now) / 3.6e6; return h < 3 ? 1 : 2; }
  return 3;
}

// Writer A: cheap refresh. Fetch scoreboard + injuries (2 calls), merge onto `base` (newest full snapshot).
export async function lightRefresh({ fetchImpl, base, prev, now = new Date(), writer = 'worker' }) {
  const f = fetchImpl || fetch; const calls = [];
  const slate = await fetchSlate(f, { now, calls });
  const inj = await espnInjuries(f); calls.push(callRow('espn.injuries', inj));
  const injIdx = inj.ok ? injuriesIndex(inj.data) : new Map();
  const baseGames = new Map((base?.games || []).map(g => [g.id, g]));
  const prevGames = new Map((prev?.games || []).map(g => [g.id, g]));
  const at = now.toISOString();
  const games = slate.events.map(ev => {
    const live = gameFromEvent(ev); const b = baseGames.get(live.id) || {}; const p = prevGames.get(live.id) || b;
    const g = { ...b, ...live, venue: b.venue || live.venue, home: { ...b.home, ...live.home }, away: { ...b.away, ...live.away } };
    if (live.odds) g.odds = { ...b.odds, ...live.odds, books: b.odds?.books || live.odds.books };
    g.injuries = (b.injuries || []).map(x => ({ ...x, status: leagueStatus(injIdx, x, g) || x.status }));
    if (g.odds) g.odds.history = lineHistory(p, g, at);
    g.dataAgeSec = b.summaryAt ? Math.round((now - new Date(b.summaryAt)) / 1000) : null;
    g.marketStatus = marketStatus(g);
    return g;
  });
  const snap = { ...(base || {}), schemaVersion: SCHEMA_VERSION, generatedAt: at, slateDate: slate.date, games,
    source: { writer, espnHost: slate.host, espnSlateCount: slate.count, status: calls.every(c => c.ok) ? 'ok' : 'partial', calls, analysisFrom: base ? { writer: base.source?.writer, generatedAt: base.generatedAt } : null } };
  snap.method = base?.method || { status: 'priors — backtest pending', statusLine: STATUS_LINE };
  finalize(snap, prev, now);
  return snap;
}
