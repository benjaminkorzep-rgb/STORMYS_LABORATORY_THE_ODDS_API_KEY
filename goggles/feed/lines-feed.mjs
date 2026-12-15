// Goggle$ line feed. Runs on a free GitHub Actions runner (ESPN serves its public prop feed to GitHub's network;
// it refuses Cloudflare's), reads every ESPN BET player prop on the slate plus the free PrizePicks and Underdog
// lines, and publishes them every ~2 minutes to the `goggles-lines` branch, which the Goggle$ Worker serves.
// It keeps going until every game is final or the time budget runs out. Usage: node goggles/feed/lines-feed.mjs [minutes]
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { parsePropBets } from '../web/lines.js';
import { parsePrizePicks, parseUnderdog, mergeHistory, kalshiMarkets, polymarketMarkets } from '../web/feed.js';
import { liveLinesFromSummary } from '../web/board.js';
import { htmlFor } from './build-html.mjs';
import { buildReport } from '../web/report.js';
import { appPayload } from '../web/app-data.js';
import { singleFile } from '../app/build.mjs';
import { seasonHistory } from './season.mjs';

const BUDGET_MIN = Number(process.argv[2] || 330);
const EVERY_MS = 120000;
const SITE = 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba';
const CORE = 'https://sports.core.api.espn.com/v2/sports/basketball/leagues/nba';
const RAW = 'https://raw.githubusercontent.com/benjaminkorzep-rgb/STORMYS_LABORATORY_THE_ODDS_API_KEY/goggles-lines';
const OUT = '/tmp/goggles-lines';
const SNAP = 'https://raw.githubusercontent.com/benjaminkorzep-rgb/STORMYS_LABORATORY_THE_ODDS_API_KEY/snapshot-data';
let daily = null, kalshiSeries = null, season = null, seasonAt = 0;
const started = Date.now();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const etDate = () => { const et = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/New_York' })); if (et.getHours() < 6) et.setDate(et.getDate() - 1); return `${et.getFullYear()}${String(et.getMonth() + 1).padStart(2, '0')}${String(et.getDate()).padStart(2, '0')}`; };

const sources = {};
async function getJ(name, url, ms = 20000, headers = {}) {
  const t = Date.now();
  try {
    const r = await fetch(url, { headers: { accept: 'application/json', ...headers }, signal: AbortSignal.timeout(ms) });
    const txt = await r.text();
    sources[name] = { status: r.status, bytes: txt.length, ms: Date.now() - t, cors: r.headers.get('access-control-allow-origin') || null };
    if (!r.ok) return null;
    return JSON.parse(txt);
  } catch (e) { sources[name] = { status: 'error', error: String(e.message || e).slice(0, 160), ms: Date.now() - t }; return null; }
}
async function pool(tasks, n = 6) { const out = []; let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < tasks.length) { const k = i++; out[k] = await tasks[k](); } })); return out; }

let history = {};
try { const r = await fetch(`${RAW}/history.json`, { signal: AbortSignal.timeout(15000) }); if (r.ok) history = await r.json(); } catch {}
const names = {}; const rosterDone = new Set();

async function cycle() {
  const date = etDate();
  const sb = await getJ('espn-scoreboard', `${SITE}/scoreboard?dates=${date}`);
  if (!sb) return { open: 1 };
  const games = (sb.events || []).map((e) => { const c = e.competitions?.[0] || {}; const t = (h) => c.competitors?.find((x) => x.homeAway === h) || {};
    const o = c.odds?.[0] || {};
    return { id: String(e.id), date: e.date, state: e.status?.type?.state, detail: e.status?.type?.shortDetail, matchup: `${t('away').team?.abbreviation} @ ${t('home').team?.abbreviation}`,
      teams: [t('away').team?.id, t('home').team?.id].filter(Boolean), odds: { details: o.details || null, total: o.overUnder ?? null, spread: o.spread ?? null, provider: o.provider?.name || null } }; });
  const open = games.filter((g) => g.state !== 'post');
  // Player names (once per team per run) so the phone can show anyone the book lists.
  const tids = [...new Set(open.flatMap((g) => g.teams))].filter((t) => !rosterDone.has(t));
  await pool(tids.map((tid) => async () => { const r = await getJ(`roster`, `${SITE}/teams/${tid}/roster`); for (const a of r?.athletes || []) names[String(a.id)] = { name: a.displayName || a.fullName, team: r?.team?.abbreviation || null }; if (r) rosterDone.add(tid); }));
  const offers = [], ladderOnly = [], perGame = {};
  await pool(open.map((g) => async () => {
    const first = await getJ(`props-${g.id}`, `${CORE}/events/${g.id}/competitions/${g.id}/odds/100/propBets?limit=1000&page=1`, 25000, { origin: 'https://goggles.benkorzep13.workers.dev' });
    let items = first?.items || [];
    for (let p = 2; p <= Math.min(9, first?.pageCount || 1); p++) items = items.concat((await getJ(`props-${g.id}-p${p}`, `${CORE}/events/${g.id}/competitions/${g.id}/odds/100/propBets?limit=1000&page=${p}`, 25000))?.items || []);
    const r = parsePropBets(items, { eventId: g.id });
    offers.push(...r.offers); ladderOnly.push(...r.ladderOnly.map((x) => ({ ...x, eventId: g.id })));
    perGame[g.id] = { matchup: g.matchup, state: g.state, pages: first?.pageCount || (first ? 1 : 0), ok: !!first, ...r.stats };
  }), 4);
  const [pp, ud] = await Promise.all([
    getJ('prizepicks', 'https://api.prizepicks.com/projections?league_id=7&per_page=1000&single_stat=true', 20000, { 'user-agent': 'Mozilla/5.0' }),
    getJ('underdog', 'https://api.underdogfantasy.com/beta/v5/over_under_lines', 20000, { 'user-agent': 'Mozilla/5.0' }),
  ]).then(async ([a, b]) => [a, b || (sources.underdog?.status === 426 ? await getJ('underdog-v6', 'https://api.underdogfantasy.com/beta/v6/over_under_lines', 20000, { 'user-agent': 'Mozilla/5.0' }) : null)]);
  const dfs = [...(pp ? parsePrizePicks(pp) : []), ...(ud ? parseUnderdog(ud) : [])];
  // Kalshi: find NBA player-stat series once per run, then read their open markets each cycle.
  if (!kalshiSeries) { const ser = await getJ('kalshi-series', 'https://api.elections.kalshi.com/trade-api/v2/series?category=Sports', 20000);
    kalshiSeries = (ser?.series || []).filter((x) => /\bnba\b|pro basketball/i.test(`${x.title} ${x.ticker}`) && !/wnba|draft|summer|mvp|series|conference|contest|season/i.test(`${x.title} ${x.ticker}`) && /point|rebound|assist|three|3-point|player|steal|block/i.test(x.title || '')).map((x) => x.ticker).slice(0, 12); }
  const kalshi = []; for (const t of kalshiSeries || []) { const j = await getJ(`kalshi-${t}`, `https://api.elections.kalshi.com/trade-api/v2/markets?series_ticker=${encodeURIComponent(t)}&status=open&limit=1000`, 20000); kalshi.push(...kalshiMarkets(j)); }
  const poly = polymarketMarkets(await getJ('polymarket', 'https://gamma-api.polymarket.com/events?tag_slug=nba&closed=false&limit=200', 20000)).filter((m) => /points|rebounds|assists|threes|3-pointers|o\/u/i.test(m.title || ''));
  // Live box scores for games in progress.
  const live = {}; for (const g of open.filter((x) => x.state === 'in')) { const s = await getJ(`summary-${g.id}`, `${SITE}/summary?event=${g.id}`); if (s) Object.assign(live, liveLinesFromSummary(s)); }
  for (const g of games) { const s = (sb.events || []).find((e) => String(e.id) === g.id); const c = s?.competitions?.[0]; const clock = String(s?.status?.displayClock || '12:00').split(':').map(Number);
    g.period = s?.status?.period || 0; g.clockSec = (clock[0] || 0) * 60 + (clock[1] || 0); const sc = (h) => Number(c?.competitors?.find((x) => x.homeAway === h)?.score) || 0; g.margin = sc('home') - sc('away'); }
  const now = Date.now();
  history = mergeHistory(history, offers, now);
  const usedNames = Object.fromEntries([...new Set(offers.map((o) => o.playerId))].filter((id) => names[id]).map((id) => [id, names[id]]));
  const doc = { at: new Date(now).toISOString(), slateDate: date, runStarted: new Date(started).toISOString(), games, perGame, offers, ladderOnly, names: usedNames, dfs, kalshi, polymarket: poly, live, sources };
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(`${OUT}/lines.json`, JSON.stringify(doc));
  fs.writeFileSync(`${OUT}/history.json`, JSON.stringify(history));
  try {
    if (!daily || daily.date !== date.replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3')) daily = await getJ('daily-logs', `${SNAP}/daily.json`, 30000);
    const snapshot = await getJ('engine-snapshot', `${SNAP}/latest.json`, 30000); const record = await getJ('pick-ledger', `${SNAP}/ledger-summary.json`, 20000);
    if (!season || now - seasonAt > 3 * 3600e3) { try { season = await seasonHistory(getJ, now); seasonAt = now; console.log(`season history: ${season.games} games (${season.added} new since the archive)`); } catch (e) { console.log('season history failed:', e.message); }
      for (const k of Object.keys(sources)) if (/^season-(sb|box)-/.test(k)) delete sources[k]; }
    const R = buildReport({ lines: doc, snapshot, daily, history, record, hist: season?.hist || null, nowMs: now });
    // report.json feeds the iPhone app (GitHub Pages); goggles.html is the single downloadable file.
    const payload = appPayload(R);
    fs.writeFileSync(`${OUT}/report.json`, JSON.stringify(payload));
    fs.writeFileSync(`${OUT}/goggles.html`, singleFile(payload));
    fs.writeFileSync(`${OUT}/goggles-report.html`, htmlFor(R)); // the older long-form page, readable with no JavaScript
  } catch (e) { console.log('html build failed:', e.message); }
  publish(`lines ${doc.at} ${offers.length} props ${dfs.length} dfs`);
  console.log(`${doc.at} games ${games.length} open ${open.length} props ${offers.length} dfs ${dfs.length} pp ${sources.prizepicks?.status} ud ${sources.underdog?.status}`);
  return { open: open.length };
}

function publish(msg) {
  const tok = process.env.GH_TOKEN, repo = process.env.GITHUB_REPOSITORY; if (!tok || !repo) return;
  const git = (...a) => execFileSync('git', a, { cwd: OUT, stdio: 'pipe' });
  if (!fs.existsSync(`${OUT}/.git`)) { git('init', '-q', '-b', 'goggles-lines'); git('config', 'user.name', 'goggles-bot'); git('config', 'user.email', 'actions@users.noreply.github.com'); }
  git('add', '-A');
  // One commit only (amended each cycle): history lives inside history.json, so the branch never grows.
  let hasHead = true; try { git('rev-parse', 'HEAD'); } catch { hasHead = false; }
  try { git('commit', '-q', ...(hasHead ? ['--amend'] : []), '-m', msg); } catch { return; }
  git('push', '-fq', `https://x-access-token:${tok}@github.com/${repo}.git`, 'goggles-lines');
}

while (Date.now() - started < BUDGET_MIN * 60000) {
  const t0 = Date.now(); let r = { open: 1 };
  try { r = await cycle(); } catch (e) { console.log('cycle failed:', e.message); }
  if (r.open === 0) { console.log('every game is final; stopping'); break; }
  await sleep(Math.max(15000, EVERY_MS - (Date.now() - t0)));
}
