// Second-opinion market lines and line history. Pure functions shared by the GitHub line feed (Node) and the phone.
// PrizePicks and Underdog post free public pick'em lines for the same NBA players; they have no prices, so they
// are a cross-check on ESPN BET's number (is the line itself where other markets put it?), never a price.

export const normName = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/\b(jr|sr|ii|iii|iv)\b\.?/g, '').replace(/[^a-z]/g, '');

const PP_STAT = { points: 'pts', rebounds: 'reb', assists: 'ast', '3-pt made': 'fg3m', 'pts+rebs+asts': 'pra', 'pts+rebs': 'pr', 'pts+asts': 'pa', 'rebs+asts': 'ra',
  steals: 'stl', 'blocked shots': 'blk', turnovers: 'tov', 'blks+stls': 'stlblk' };
const UD_STAT = { points: 'pts', rebounds: 'reb', assists: 'ast', three_points_made: 'fg3m', pts_rebs_asts: 'pra', pts_rebs: 'pr', pts_asts: 'pa', rebs_asts: 'ra',
  steals: 'stl', blocks: 'blk', turnovers: 'tov', blks_stls: 'stlblk' };

// PrizePicks /projections (JSON:API). Keeps only standard lines (not the boosted "demon"/"goblin" alt lines).
export function parsePrizePicks(j) {
  const players = new Map((j?.included || []).filter((x) => x.type === 'new_player').map((x) => [String(x.id), x.attributes || {}]));
  const out = [];
  for (const d of j?.data || []) {
    const a = d.attributes || {}; const stat = PP_STAT[String(a.stat_type || '').toLowerCase()];
    if (!stat || (a.odds_type && a.odds_type !== 'standard') || a.is_promo) continue;
    const p = players.get(String(d.relationships?.new_player?.data?.id)); if (!p || (p.league && p.league !== 'NBA')) continue;
    const line = Number(a.line_score); if (!Number.isFinite(line)) continue;
    out.push({ src: 'PrizePicks', name: p.display_name || p.name, key: normName(p.display_name || p.name), team: p.team || null, stat, line, start: a.start_time || null });
  }
  return out;
}

// Underdog /beta/v5/over_under_lines.
export function parseUnderdog(j) {
  const players = new Map((j?.players || []).map((p) => [String(p.id), p]));
  const apps = new Map((j?.appearances || []).map((a) => [String(a.id), a]));
  const out = [];
  for (const l of j?.over_under_lines || []) {
    if (l.status && l.status !== 'active') continue;
    const as = l.over_under?.appearance_stat || {}; const stat = UD_STAT[String(as.stat || '').toLowerCase()]; if (!stat) continue;
    const app = apps.get(String(as.appearance_id)); const p = app && players.get(String(app.player_id));
    if (!p || (p.sport_id && p.sport_id !== 'NBA')) continue;
    const line = Number(l.stat_value); if (!Number.isFinite(line)) continue;
    const name = `${p.first_name || ''} ${p.last_name || ''}`.trim();
    out.push({ src: 'Underdog', name, key: normName(name), team: null, stat, line });
  }
  return out;
}

// { 'name|stat': [{src, line}] }, one entry per source (first seen wins).
export function dfsIndex(lines) {
  const idx = {};
  for (const l of lines || []) { const k = `${l.key}|${l.stat}`; const a = idx[k] || (idx[k] = []); if (!a.some((x) => x.src === l.src)) a.push({ src: l.src, line: l.line }); }
  return idx;
}

// Line history kept by the feed: one point per change (line moved or no-vig over chance moved >= 0.5 pt), and at
// least one point every 30 minutes. Keys older than 2 days are dropped.
export function mergeHistory(hist, offers, t) {
  const h = hist || {};
  for (const o of offers) {
    if (o.pOverFair == null) continue;
    const k = `${o.eventId}|${o.playerId}|${o.stat}`; const a = h[k] || (h[k] = []); const last = a[a.length - 1];
    if (!last || last.line !== o.line || Math.abs(last.p - o.pOverFair) >= 0.005 || t - last.t > 30 * 60000) a.push({ t, line: o.line, p: +o.pOverFair.toFixed(4) });
    if (a.length > 120) a.splice(0, a.length - 120);
  }
  for (const k of Object.keys(h)) if (t - (h[k].at(-1)?.t || 0) > 2 * 86400000) delete h[k];
  return h;
}

// Kalshi and Polymarket publish free, read-only market data. Their NBA player markets come and go, so Goggle$
// only matches them to a prop by the player's name appearing in the market title and shows them as context.
export function kalshiMarkets(j) {
  return (j?.markets || []).filter((m) => m.status === 'active' || m.status === 'open').map((m) => ({ src: 'Kalshi', title: m.title || m.subtitle || m.ticker, ticker: m.ticker,
    yesBid: m.yes_bid ?? null, yesAsk: m.yes_ask ?? null, last: m.last_price ?? null, key: normName(`${m.title || ''} ${m.subtitle || ''} ${m.yes_sub_title || ''}`) }));
}
export function polymarketMarkets(events) {
  const out = [];
  for (const e of Array.isArray(events) ? events : []) for (const m of e.markets || []) {
    let prices = m.outcomePrices; try { if (typeof prices === 'string') prices = JSON.parse(prices); } catch { prices = null; }
    out.push({ src: 'Polymarket', title: m.question || e.title, yes: prices ? Number(prices[0]) : null, key: normName(`${m.question || ''} ${e.title || ''}`) });
  }
  return out;
}
export const marketsFor = (list, playerName) => { const k = normName(playerName); return k.length >= 6 ? (list || []).filter((m) => m.key.includes(k)).slice(0, 4) : []; };
