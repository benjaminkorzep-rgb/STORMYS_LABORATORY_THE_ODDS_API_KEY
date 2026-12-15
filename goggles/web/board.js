// Builds the Goggle$ board: every ESPN two-way player prop on the slate, priced by the model, blended with the
// market, flagged for risk and ranked. Pure: the phone app and the Node verifier both call buildBoard().
import * as M from './model.js';
import { hybridCall } from './hybrid.js';

const AB = (t) => String(t || '').toUpperCase();
const statusRank = (s) => { const x = String(s || '').toLowerCase(); return /out|suspend|inactive/.test(x) ? 'out' : /doubt/.test(x) ? 'doubtful' : /question|game.?time|gtd|day.?to.?day|probable/.test(x) ? (/probable/.test(x) ? 'probable' : 'questionable') : 'active'; };

export function indexSnapshot(snapshot) {
  const players = new Map(), games = new Map();
  for (const g of snapshot?.games || []) {
    games.set(String(g.id), g);
    const injured = new Map((g.injuries || []).map((i) => [String(i.id), i]));
    for (const p of g.analysis?.players || []) players.set(String(p.id), { ...p, gameId: String(g.id), injury: injured.get(String(p.id)) || null });
    for (const i of g.injuries || []) if (!players.has(String(i.id))) players.set(String(i.id), { id: String(i.id), name: i.name, team: i.team, status: i.status, gameId: String(g.id), injury: i, noProjection: true });
  }
  return { players, games };
}

// live: { [playerId]: { pts, reb, ast, fg3m, min, pf } } from an ESPN summary box score
export function liveLinesFromSummary(summary) {
  const out = {}; const box = summary?.boxscore?.players || [];
  for (const team of box) for (const st of team.statistics || []) {
    const keys = (st.keys || st.labels || []).map((k) => String(k).toLowerCase());
    for (const a of st.athletes || []) {
      const v = a.stats || []; const get = (re) => { const i = keys.findIndex((k) => re.test(k)); return i >= 0 ? v[i] : null; };
      const n = (x) => { const m = String(x ?? '').match(/^-?\d+(\.\d+)?/); return m ? Number(m[0]) : 0; };
      const threes = String(get(/^3pt|threepoint|3pm|fieldgoalsmade-fieldgoalsattempted3/) ?? get(/3pt/) ?? '0').split('-')[0];
      out[String(a.athlete?.id)] = { pts: n(get(/^points$|^pts$/)), reb: n(get(/^rebounds$|^reb$/)), ast: n(get(/^assists$|^ast$/)), fg3m: n(threes), min: n(get(/^minutes$|^min$/)), pf: n(get(/^fouls$|^pf$/)),
        stl: n(get(/^steals$|^stl$/)), blk: n(get(/^blocks$|^blk$/)), tov: n(get(/^turnovers$|^to$|^tov$/)), dnp: !!a.didNotPlay };
    }
  }
  return out;
}
// ESPN writes lastUpdated as e.g. 2026-12-14T20:51Z (no seconds).
export const parseEspnTime = (u) => { if (!u) return NaN; const x = /T\d\d:\d\dZ$/.test(u) ? u.replace(/Z$/, ':00Z') : /T\d\d:\d\d$/.test(u) ? u + ':00Z' : u; return Date.parse(x); };
// Time of the last real change (line moved or over chance moved >= 0.5 pt) in a feed history series.
export const lastChange = (a) => { if (!a?.length) return null; let t = a[0].t; for (let i = 1; i < a.length; i++) if (a[i].line !== a[i - 1].line || Math.abs(a[i].p - a[i - 1].p) >= 0.005) t = a[i].t; return t; };
const liveVal = (L, stat) => stat === 'pra' ? L.pts + L.reb + L.ast : stat === 'pr' ? L.pts + L.reb : stat === 'pa' ? L.pts + L.ast : stat === 'ra' ? L.reb + L.ast : stat === 'stlblk' ? (L.stl || 0) + (L.blk || 0) : L[stat];

export function evaluateOffer(o, ctx) {
  const { idx, gameState = {}, live = {}, nowMs = Date.now() } = ctx;
  const pl = idx.players.get(o.playerId) || null;
  const game = idx.games.get(o.eventId) || null;
  const row = { ...o, player: pl?.name || ctx.names?.[o.playerId] || `#${o.playerId}`, team: pl?.team || ctx.teams?.[o.playerId] || '', flags: [], why: [] };
  const st = gameState[o.eventId] || { state: game?.state || 'pre' };
  row.gameState = st.state; row.matchup = st.matchup || (game ? `${game.away?.abbr} @ ${game.home?.abbr}` : ''); row.tip = st.date || game?.date || null;
  if (st.state === 'post') { row.verdict = 'final'; row.score = 0; row.word = 'Final'; return row; }
  // Backtest model (design F1): pregame only, from the player's games before tip.
  if (st.state === 'pre' && ctx.hist) { const tipMs0 = Date.parse(st.date || game?.date || ''); const games = (ctx.hist[o.playerId] || []).filter((x) => !Number.isFinite(tipMs0) || x.t < tipMs0);
    row.bt = hybridCall({ games, stat: o.stat, line: o.line, overDec: o.overDec, underDec: o.underDec, pOverFair: o.pOverFair }); }
  const status = statusRank(pl?.injury?.status || pl?.status);
  row.status = pl?.injury?.status || pl?.status || 'Active';
  const proj0 = pl && !pl.noProjection ? M.projectionFor(pl, o.stat) : null;
  const scale = ctx.scale?.[o.stat] ?? 1;
  const proj = proj0 && { ...proj0, mean: proj0.mean * scale };
  if (status === 'out') { row.verdict = 'out'; row.score = 0; row.word = 'Out'; row.flags.push({ t: 'Ruled out', k: 'bad' }); return row; }
  if (!proj) { row.verdict = 'unmodelled'; row.score = 0; row.word = 'No model'; row.why.push('No Hoop Goggles projection for this player (outside the 26-man rotation list).'); return row; }
  let dist = proj, already = 0, liveNote = null;
  const L = live[o.playerId];
  if (st.state === 'in' && L) {
    already = liveVal(L, o.stat) ?? 0;
    dist = M.liveRemaining(proj, { cur: already, minPlayed: L.min, fouls: L.pf, period: st.period || 1, clockSec: st.clockSec ?? 720, margin: st.margin || 0 });
    liveNote = `Live: ${already} so far in ${L.min} min, about ${dist.minLeft.toFixed(0)} min left`;
  }
  const pmf = M.statPmf({ ...dist, stat: o.stat });
  const need = o.line - already;
  const pModel = need < 0 ? 1 : M.probOver(pmf, need);
  const expFinal = already + dist.mean;
  row.model = { raw: +(proj0.mean).toFixed(1), scale, mean: +expFinal.toFixed(1), p10: already + M.quantile(pmf, 0.1), p90: already + M.quantile(pmf, 0.9), median: already + M.quantile(pmf, 0.5), pOver: pModel, minutes: proj.minMean, live: liveNote };
  // Frozen line during a live game: ESPN may stop updating pregame lines at tip.
  const lineTime = parseEspnTime(o.updated);
  const tipMs = Date.parse(row.tip || '');
  // In a live game a pregame line that ESPN left up is not a price: treat it as frozen when it was last set
  // before tip, when the player has already cleared it but the over is not priced near-certain, or when the
  // feed has seen no change to it for 15 minutes of game time.
  const lastMove = lastChange(ctx.history?.[`${o.eventId}|${o.playerId}|${o.stat}`]);
  const frozen = st.state === 'in' && ((Number.isFinite(lineTime) && Number.isFinite(tipMs) && lineTime < tipMs)
    || (already > o.line && (o.pOverFair ?? 0) < 0.9)
    || (Number.isFinite(tipMs) && nowMs - tipMs > 15 * 60000 && (lastMove == null || nowMs - lastMove > 15 * 60000)));
  const pFair = o.pOverFair;
  const pBlend = frozen ? pModel : M.blend(pModel, pFair);
  const side = pBlend >= pFair ? 'over' : 'under';
  const pSide = side === 'over' ? pBlend : 1 - pBlend;
  const pMktSide = side === 'over' ? pFair : 1 - pFair;
  const dec = side === 'over' ? o.overDec : o.underDec;
  row.side = side; row.pBlend = pBlend; row.pSide = pSide; row.pMarketSide = pMktSide; row.edge = pSide - pMktSide; row.ev = pSide * dec - 1; row.price = side === 'over' ? o.overAm : o.underAm;
  // Market's own view of the player: implied mean from the de-vigged main line.
  row.marketMean = M.impliedMean(o.stat, [{ L: o.line, p: pFair }], proj.minMean, proj.minSd);
  // ---- line movement ----
  let move = 0; const lm = o.openLine != null ? o.line - o.openLine : 0;
  if (lm) move = Math.sign(lm); else if (o.pOverOpenFair != null && Math.abs(pFair - o.pOverOpenFair) >= 0.025) move = Math.sign(pFair - o.pOverOpenFair);
  row.move = { line: lm, pOver: o.pOverOpenFair != null ? pFair - o.pOverOpenFair : null, dir: move };
  const local = ctx.history?.[`${o.eventId}|${o.playerId}|${o.stat}`];
  if (local?.length > 1) { const first = local[0]; row.move.sinceFirstSeen = { line: o.line - first.line, pOver: pFair - first.p, at: first.t }; }
  // ---- flags and quality ----
  let q = 1; const add = (t, k, mult, why) => { row.flags.push({ t, k }); q *= mult; if (why) row.why.push(why); };
  if (status === 'doubtful') add('Doubtful', 'bad', 0.15, `Listed doubtful (${row.status}).`);
  if (status === 'questionable') add(row.status, 'warn', 0.55, `Injury tag: ${row.status}. Props void if he sits, but minutes can be capped.`);
  if ((pl.pPlay ?? 1) < 0.9) add(`Play ${Math.round(pl.pPlay * 100)}%`, 'warn', 0.7);
  const spread = (pl.min?.p90 - pl.min?.p10) / (pl.min?.mean || 1);
  if (spread > 0.45) add('Volatile minutes', 'warn', 0.85, `Minutes band ${pl.min.p10}–${pl.min.p90}.`);
  const v2m = pl.v2?.minutes?.mean; if (Number.isFinite(v2m) && Math.abs(v2m - proj.minMean) > 4) add('Minutes models split', 'warn', 0.85, `Base minutes ${proj.minMean} vs v2 minutes ${v2m.toFixed(1)}.`);
  if ((pl.min?.foulRisk ?? 0) > 0.12) add('Foul risk', 'warn', 0.9);
  const n = pl.form?.season?.n ?? 0; if (n < 5) add(`Only ${n} games`, 'warn', 0.65, 'Small sample this season.');
  const pBlow = game?.analysis?.pBlowout15; if (pBlow > 0.3 && side === 'over' && pl.starter) add(`Blowout ${Math.round(pBlow * 100)}%`, 'warn', 0.85, 'Starters lose late minutes in blowouts.');
  if (proj.rateOnly) add('Rate-only projection', 'info', 0.6, 'No engine projection for this stat: per-36 rate times projected minutes, with an unfitted spread.');
  if (o.labelBy === 'order') add('Side by order', 'info', 0.95, 'ESPN does not label over/under here and no ladder confirmed it; side taken from item order (which agreed with the ladder every time it could be checked tonight).');
  if ((o.margin ?? 0) > 0.09) add(`Vig ${(o.margin * 100).toFixed(1)}%`, 'info', 0.9);
  if (move) { const agree = (move > 0) === (side === 'over'); if (agree) add('Market moving our way', 'good', 1.1, 'Line or price has moved toward this side since open.'); else add('Market moving against', 'bad', 0.7, 'Line or price has moved away from this side since open.'); }
  const teamOut = (game?.injuries || []).filter((i) => AB(i.team) === AB(pl.team) && statusRank(i.status) === 'out').length;
  if (teamOut >= 2) row.flags.push({ t: `${teamOut} teammates out`, k: 'info' });
  if (frozen) { add('Pregame line, game live', 'info', 0, 'This is a pregame line ESPN has not updated for the game in progress; shown for tracking, not ranked.'); }
  if (!frozen && Math.abs(pModel - pFair) > 0.3) add('Model and market far apart', 'warn', 0.5, `Model ${Math.round(pModel * 100)}% vs market ${Math.round(pFair * 100)}% on the over: a gap this big usually means news or a role change the model missed.`);
  if (st.state === 'in' && !frozen) add('Live: in-game model unvalidated', 'warn', 0.7, 'In-game pricing uses a simple minutes-left model that has not been tested on graded games.');
  if (L?.dnp) add('Not playing', 'bad', 0);
  row.quality = q;
  row.score = M.confidenceScore(row.edge, q);
  row.word = M.wordFor(row.score);
  row.verdict = q < 0.3 ? 'held' : 'ranked';
  if (row.verdict === 'held') { row.word = 'Held'; }
  row.why.unshift(`Goggle$ ${Math.round(pSide * 100)}% vs market ${Math.round(pMktSide * 100)}% on the ${side} ${o.line}. Model mean ${row.model.mean} (10–90%: ${row.model.p10}–${row.model.p90}); market implies about ${row.marketMean.toFixed(1)}.`);
  if (liveNote) row.why.push(liveNote);
  return row;
}

export function buildBoard({ offers, snapshot, gameState, live, names, teams, history, propStats, hist = null, nowMs }) {
  const idx = indexSnapshot(snapshot);
  const ctx = { idx, gameState, live, names, teams, history, hist, nowMs };
  // Slate-level bias check: on pregame props, the median ratio of the model's mean to the market's implied mean,
  // per stat. The engine has run below the market slate-wide (and lost to it on graded picks), so each stat's
  // projections are rescaled by that median before pricing; what remains is player-relative disagreement.
  const first = offers.map((o) => evaluateOffer(o, ctx));
  const bias = {};
  for (const r of first) if (r.gameState === 'pre' && r.model && r.marketMean > 0) (bias[r.stat] = bias[r.stat] || []).push(r.model.mean / r.marketMean);
  // Stats with fewer than 6 pregame props (late in the night, one game left) borrow the all-stat median.
  const scale = {}; const all = Object.values(bias).flat().sort((x, y) => x - y); const allMed = all.length >= 6 ? all[Math.floor(all.length / 2)] : null;
  for (const [st, a] of Object.entries(bias)) { a.sort((x, y) => x - y); const med = a[Math.floor(a.length / 2)]; bias[st] = { n: a.length, medianRatio: +med.toFixed(3) }; scale[st] = a.length >= 6 ? 1 / med : allMed ? 1 / allMed : 1; }
  if (allMed) for (const st of new Set(offers.map((o) => o.stat))) if (scale[st] == null) scale[st] = 1 / allMed;
  const rows = offers.map((o) => evaluateOffer(o, { ...ctx, scale }));
  const order = { ranked: 0, held: 1, unmodelled: 2, out: 3, final: 4 };
  rows.sort((a, b) => order[a.verdict] - order[b.verdict] || b.score - a.score || (b.edge ?? -1) - (a.edge ?? -1));
  rows.forEach((r, i) => { r.rank = i + 1; });
  const ranked = rows.filter((r) => r.verdict === 'ranked');
  const funnel = {
    itemsRead: propStats.reduce((s, x) => s + (x.items || 0), 0),
    twoWayOffers: offers.length,
    finalGames: rows.filter((r) => r.verdict === 'final').length,
    out: rows.filter((r) => r.verdict === 'out').length,
    unmodelled: rows.filter((r) => r.verdict === 'unmodelled').length,
    held: rows.filter((r) => r.verdict === 'held').length,
    ranked: ranked.length,
    byWord: Object.fromEntries(M.WORDS.map(([, w]) => [w, ranked.filter((r) => r.word === w).length])),
  };
  funnel.check = funnel.finalGames + funnel.out + funnel.unmodelled + funnel.held + funnel.ranked === funnel.twoWayOffers;
  return { rows, funnel, bias, scale };
}
