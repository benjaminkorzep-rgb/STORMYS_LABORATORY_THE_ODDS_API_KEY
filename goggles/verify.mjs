// Post-deploy check: drives the LIVE Goggle$ Worker exactly as the phone does (same modules) and writes
// verify/verify.json with sources, funnel and the top of the board. Usage: node goggles/verify.mjs https://goggles.<sub>.workers.dev
import fs from 'node:fs';
import { parsePropBets } from './web/lines.js';
import { buildBoard, liveLinesFromSummary } from './web/board.js';
const BASE = process.argv[2]; const out = { base: BASE, at: new Date().toISOString(), checks: [] };
const get = async (p, ms = 20000) => { const t = Date.now(); const r = await fetch(BASE + p, { signal: AbortSignal.timeout(ms) }); const txt = await r.text(); out.checks.push({ path: p.replace(/\?.*/, ''), status: r.status, bytes: txt.length, ms: Date.now() - t }); if (!r.ok) throw new Error(`${p} ${r.status} ${txt.slice(0, 200)}`); return txt; };
const getJ = async (p, ms) => JSON.parse(await get(p, ms));
const etDate = () => { const et = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/New_York' })); if (et.getHours() < 6) et.setDate(et.getDate() - 1); return `${et.getFullYear()}${String(et.getMonth() + 1).padStart(2, '0')}${String(et.getDate()).padStart(2, '0')}`; };
try {
  const html = await get('/'); out.page = { hasTitle: html.includes('Goggle'), build: (html.match(/build ([^>]+) -->/) || [])[1] || null };
  await get('/app.js'); await get('/model.js'); await get('/lines.js'); await get('/board.js');
  const date = etDate(); out.slateDate = date;
  const sb = await getJ(`/api/scoreboard?dates=${date}`);
  const games = (sb.events || []).map((e) => { const c = e.competitions[0]; const t = (h) => c.competitors.find((x) => x.homeAway === h); const clock = String(e.status?.displayClock || '12:00').split(':').map(Number);
    return { id: String(e.id), date: e.date, state: e.status.type.state, detail: e.status.type.shortDetail, period: e.status.period, clockSec: (clock[0] || 0) * 60 + (clock[1] || 0), matchup: `${t('away').team.abbreviation} @ ${t('home').team.abbreviation}`, margin: Number(t('home').score) - Number(t('away').score) }; });
  out.games = games.map((g) => ({ id: g.id, matchup: g.matchup, state: g.state, detail: g.detail }));
  const snap = await getJ('/api/snapshot', 30000); out.snapshot = { generatedAt: snap.generatedAt, slateDate: snap.slateDate, games: snap.games?.length, players: snap.games?.reduce((s, g) => s + (g.analysis?.players?.length || 0), 0) };
  const offers = [], propStats = []; let sampleSaved = false;
  for (const g of games.filter((x) => x.state !== 'post')) {
    const first = await getJ(`/api/props/${g.id}?page=1`); let items = first.items || [];
    for (let p = 2; p <= Math.min(9, first.pageCount || 1); p++) items = items.concat((await getJ(`/api/props/${g.id}?page=${p}`)).items || []);
    const r = parsePropBets(items, { eventId: g.id }); offers.push(...r.offers); propStats.push({ gameId: g.id, matchup: g.matchup, pageCount: first.pageCount, count: first.count, ...r.stats });
    if (!sampleSaved && items.length) { fs.mkdirSync('verify', { recursive: true }); fs.writeFileSync('verify/props-sample.json', JSON.stringify({ gameId: g.id, at: out.at, count: first.count, pageCount: first.pageCount, items: items.slice(0, 400) })); sampleSaved = true; }
  }
  const live = {}; for (const g of games.filter((x) => x.state === 'in')) Object.assign(live, liveLinesFromSummary(await getJ(`/api/summary/${g.id}`)));
  out.liveGames = Object.keys(live).length;
  const board = buildBoard({ offers, snapshot: snap, gameState: Object.fromEntries(games.map((g) => [g.id, g])), live, propStats, history: {} });
  out.funnel = board.funnel; out.propStats = propStats;
  out.top = board.rows.slice(0, 40).map((r) => ({ rank: r.rank, player: r.player, team: r.team, matchup: r.matchup, state: r.gameState, stat: r.stat, line: r.line, side: r.side, price: r.price, pGoggles: r.pSide && +r.pSide.toFixed(3), pMarket: r.pMarketSide && +r.pMarketSide.toFixed(3), edge: r.edge && +r.edge.toFixed(3), ev: r.ev && +r.ev.toFixed(3), score: r.score, word: r.word, verdict: r.verdict, labelBy: r.labelBy, flags: r.flags.map((f) => f.t), modelMean: r.model?.mean, marketMean: r.marketMean && +r.marketMean.toFixed(1), open: r.openLine }));
  out.movers = board.rows.filter((r) => r.move?.line).slice(0, 15).map((r) => ({ player: r.player, stat: r.stat, open: r.openLine, now: r.line }));
  out.diag = await getJ(`/api/diag?event=${games.find((g) => g.state !== 'post')?.id || ''}`, 40000);
  out.ok = true;
} catch (e) { out.ok = false; out.error = String(e.stack || e); }
fs.mkdirSync('verify', { recursive: true }); fs.writeFileSync('verify/verify.json', JSON.stringify(out, null, 1));
console.log(JSON.stringify({ ok: out.ok, error: out.error, funnel: out.funnel, games: out.games?.length }, null, 1));
if (!out.ok) process.exit(1);
