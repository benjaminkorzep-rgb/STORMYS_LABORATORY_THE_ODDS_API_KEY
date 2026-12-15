// Goggle$ Worker: serves the phone app and passes free public NBA data through to it. The Worker does no math
// (the Workers free plan allows ~10 ms CPU per request); the phone parses and prices everything.
import { FILES } from './static.js';

const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const CORS = { 'access-control-allow-origin': '*' };
const SNAP_MAIN = 'https://nba-matchup.benkorzep13.workers.dev/api/snapshot.json';
const SNAP_RAW = 'https://raw.githubusercontent.com/benjaminkorzep-rgb/STORMYS_LABORATORY_THE_ODDS_API_KEY/snapshot-data/latest.json';
const RECORD = 'https://raw.githubusercontent.com/benjaminkorzep-rgb/STORMYS_LABORATORY_THE_ODDS_API_KEY/snapshot-data/ledger-summary.json';
const ESPN = 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba';
const CORE = 'https://sports.core.api.espn.com/v2/sports/basketball/leagues/nba';
const id = (s) => (/^\d{1,12}$/.test(s || '') ? s : null);

function upstream(path, q) {
  const m = path.match(/^\/api\/([a-z]+)(?:\/([^/]+))?$/); if (!m) return null;
  const [, kind, arg] = m;
  switch (kind) {
    case 'scoreboard': { const d = q.get('dates'); return [`${ESPN}/scoreboard${d && /^\d{8}$/.test(d) ? '?dates=' + d : ''}`, 30]; }
    case 'summary': return id(arg) && [`${ESPN}/summary?event=${arg}`, 20];
    case 'props': { const p = Math.max(1, Math.min(9, Number(q.get('page')) || 1)); const book = id(q.get('book')) || '100';
      return id(arg) && [`${CORE}/events/${arg}/competitions/${arg}/odds/${book}/propBets?limit=1000&page=${p}`, 30]; }
    case 'odds': return id(arg) && [`${CORE}/events/${arg}/competitions/${arg}/odds?limit=100`, 60];
    case 'injuries': return [`${ESPN}/injuries`, 120];
    case 'roster': return id(arg) && [`${ESPN}/teams/${arg}/roster`, 21600];
    case 'record': return [RECORD, 300];
    case 'underdog': return ['https://api.underdogfantasy.com/beta/v5/over_under_lines', 60];
    case 'prizepicks': return ['https://api.prizepicks.com/projections?league_id=7&per_page=1000&single_stat=true', 60];
    default: return null;
  }
}

async function pass(url, ttl) {
  const r = await fetch(url, { headers: { 'user-agent': UA, accept: 'application/json,text/plain,*/*', 'accept-language': 'en-US,en;q=0.9' }, cf: { cacheTtl: ttl, cacheEverything: true }, signal: AbortSignal.timeout(12000) });
  return new Response(r.body, { status: r.status, headers: { 'content-type': r.headers.get('content-type') || 'application/json', 'cache-control': `public, max-age=${Math.min(ttl, 60)}`, 'x-upstream-status': String(r.status), ...CORS } });
}

async function snapshot() {
  for (const u of [SNAP_MAIN, SNAP_RAW]) {
    try { const r = await fetch(u, { headers: { 'user-agent': UA }, cf: { cacheTtl: 60, cacheEverything: true }, signal: AbortSignal.timeout(12000) });
      if (r.ok) return new Response(r.body, { headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=60', 'x-snapshot-from': u, ...CORS } }); } catch {}
  }
  return new Response('{"error":"no snapshot reachable","games":[]}', { status: 502, headers: { 'content-type': 'application/json', ...CORS } });
}

// One request to each source, reporting status, size and time. Used by the phone's Sources panel and the deploy check.
async function diag(q) {
  const ev = id(q.get('event'));
  const list = [['scoreboard', `${ESPN}/scoreboard`], ['injuries', `${ESPN}/injuries`], ['snapshot', SNAP_MAIN], ['snapshot-raw', SNAP_RAW], ['record', RECORD],
    ['underdog', 'https://api.underdogfantasy.com/beta/v5/over_under_lines'], ['prizepicks', 'https://api.prizepicks.com/projections?league_id=7&per_page=10'],
    ['site.web.api', 'https://site.web.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard']];
  if (ev) list.push(['props:100', `${CORE}/events/${ev}/competitions/${ev}/odds/100/propBets?limit=5`], ['odds', `${CORE}/events/${ev}/competitions/${ev}/odds?limit=100`], ['summary', `${ESPN}/summary?event=${ev}`]);
  const out = await Promise.all(list.map(async ([name, u]) => { const t = Date.now();
    try { const r = await fetch(u, { headers: { 'user-agent': UA, accept: 'application/json' }, signal: AbortSignal.timeout(10000) }); const b = await r.arrayBuffer();
      return { name, status: r.status, bytes: b.byteLength, ms: Date.now() - t }; } catch (e) { return { name, status: 'error', error: String(e?.message || e), ms: Date.now() - t }; } }));
  return new Response(JSON.stringify({ at: new Date().toISOString(), colo: q.get('colo') || null, sources: out }), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...CORS } });
}

const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export default {
  async fetch(req) {
    const url = new URL(req.url);
    if (req.method === 'OPTIONS') return new Response(null, { headers: { ...CORS, 'access-control-allow-headers': '*' } });
    if (url.pathname === '/api/snapshot') return snapshot();
    if (url.pathname === '/api/diag') return diag(url.searchParams);
    if (url.pathname === '/api/version') return new Response(JSON.stringify({ app: 'Goggle$', build: FILES.__build || null }), { headers: { 'content-type': 'application/json', ...CORS } });
    const up = upstream(url.pathname, url.searchParams);
    if (up) { try { return await pass(up[0], up[1]); } catch (e) { return new Response(JSON.stringify({ error: String(e?.message || e) }), { status: 502, headers: { 'content-type': 'application/json', ...CORS } }); } }
    if (url.pathname.startsWith('/api/')) return new Response('{"error":"unknown route"}', { status: 404, headers: { 'content-type': 'application/json', ...CORS } });
    const path = url.pathname === '/' ? '/index.html' : url.pathname;
    const f = FILES[path];
    if (f) return new Response(b64(f[1]), { headers: { 'content-type': f[0], 'cache-control': /\.(html|json)$|sw\.js$/.test(path) ? 'no-cache' : 'public, max-age=300' } });
    return new Response(b64(FILES['/index.html'][1]), { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' } });
  },
};
