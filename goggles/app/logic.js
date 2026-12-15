// Goggle$ phone app: pure helpers (no DOM), so every rule the screen shows is tested in goggles/test/app.test.mjs.

export const MARKET_ORDER = ['pts', 'reb', 'ast', 'fg3m', 'pra', 'pr', 'pa', 'ra', 'stl', 'blk', 'tov', 'stlblk'];
export const SHORT = { pts: 'PTS', reb: 'REB', ast: 'AST', fg3m: '3PM', pra: 'PRA', pr: 'P+R', pa: 'P+A', ra: 'R+A', stl: 'STL', blk: 'BLK', tov: 'TOV', stlblk: 'STL+BLK' };
export const DEFAULT_UI = { tab: 'picks', market: 'all', game: 'all', side: 'any', minScore: 0, sort: 'bt', show: 'all' };

// The call a card shows: the backtest model's when it has one, else the old engine's.
export function callOf(r) {
  if (r?.bt) return { side: r.bt.side, pSide: r.bt.pSide, pMkt: r.bt.pMkt, ev: r.bt.ev, price: r.bt.price, src: 'bt', pick: r.bt.pick, rank: r.bt.rank };
  return { side: r?.side ?? null, pSide: r?.pSide ?? null, pMkt: r?.pMkt ?? null, ev: r?.ev ?? null, price: r?.price ?? null, src: 'engine', pick: false, rank: null };
}

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ESPN writes times like "2026-12-15T03:00Z" (no seconds), which Date.parse rejects in Safari.
export function parseTime(s) {
  if (!s) return NaN;
  const x = /T\d\d:\d\dZ$/.test(s) ? s.replace(/Z$/, ':00Z') : s;
  return Date.parse(x);
}

export function fmtPct(p) {
  if (p == null || !Number.isFinite(p)) return '–';
  const v = Math.round(p * 100);
  if (v <= 0 && p > 0) return '<1%';
  if (v >= 100 && p < 1) return '>99%';
  return `${v}%`;
}
export const fmtEdge = (e) => (e == null || !Number.isFinite(e) ? '–' : `${e > 0 ? '+' : ''}${(e * 100).toFixed(1)} pts`);
export const fmtEv = (e) => (e == null || !Number.isFinite(e) ? '–' : `${e > 0 ? '+' : ''}${Math.round(e * 100)}%`);
export function fmtOdds(a) {
  if (a == null || a === '') return '–';
  const n = Number(a);
  if (!Number.isFinite(n)) return String(a);
  return n > 0 ? `+${n}` : `${n}`;
}
export function fmtTimeET(iso) {
  const t = parseTime(iso);
  if (!Number.isFinite(t)) return '–';
  return new Date(t).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' }) + ' ET';
}
export function fmtSlateDate(d) {
  const m = String(d || '').replace(/-/g, '').match(/^(\d{4})(\d{2})(\d{2})$/);
  if (!m) return d || '';
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 12)).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });
}
export function ageMinutes(iso, now = Date.now()) {
  const t = parseTime(iso);
  return Number.isFinite(t) ? Math.max(0, Math.round((now - t) / 60000)) : null;
}
export function ageLabel(min) {
  if (min == null) return 'time unknown';
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  return h < 48 ? `${h} h ${min % 60} min ago` : `${Math.floor(h / 24)} days ago`;
}
// ok up to 10 minutes, amber past 10, red past 30.
export const staleLevel = (min) => (min == null ? 'red' : min > 30 ? 'red' : min > 10 ? 'amber' : 'ok');

export const WORD_ORDER = { Elite: 6, Strong: 5, Solid: 4, Lean: 3, Thin: 2, Pass: 1, Held: 0 };

export function splitRows(rows) {
  const ranked = []; const held = [];
  for (const r of rows || []) (r.verdict === 'ranked' ? ranked : held).push(r);
  return { ranked, held };
}

export function filterRows(rows, f = {}) {
  const q = (f.q || '').trim().toLowerCase();
  return (rows || []).filter((r) => (!f.market || f.market === 'all' || r.stat === f.market)
    && (!f.game || f.game === 'all' || r.e === f.game)
    && (!f.side || f.side === 'any' || callOf(r).side === f.side)
    && (!(f.minScore > 0) || (r.score ?? 0) >= f.minScore)
    && (!f.show || f.show === 'all' || (f.show === 'picks' ? !!r.bt?.pick : f.show === 'engine50' ? r.verdict === 'ranked' && (r.score ?? 0) >= 50 : true))
    && (!q || `${r.player} ${r.team} ${r.matchup} ${r.short} ${r.statLabel}`.toLowerCase().includes(q)));
}

export function sortRows(rows, by = 'score') {
  const a = [...(rows || [])];
  const tip = (r) => { const t = parseTime(r.tip); return Number.isFinite(t) ? t : Infinity; };
  if (by === 'bt') a.sort((x, y) => (y.bt ? 1 : 0) - (x.bt ? 1 : 0) || (y.bt?.ev ?? -9) - (x.bt?.ev ?? -9) || (y.score ?? 0) - (x.score ?? 0));
  else if (by === 'edge') a.sort((x, y) => (y.edge ?? -9) - (x.edge ?? -9) || (y.score ?? 0) - (x.score ?? 0));
  else if (by === 'tip') a.sort((x, y) => tip(x) - tip(y) || (y.score ?? 0) - (x.score ?? 0));
  else a.sort((x, y) => (y.score ?? 0) - (x.score ?? 0) || (y.edge ?? -9) - (x.edge ?? -9));
  return a;
}

export function marketsPresent(rows) {
  const s = new Set((rows || []).map((r) => r.stat));
  return MARKET_ORDER.filter((m) => s.has(m));
}

export function groupBy(rows, key) {
  const m = new Map();
  for (const r of rows || []) { const k = key(r); if (!m.has(k)) m.set(k, []); m.get(k).push(r); }
  return m;
}

const fold = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
export function searchPlayers(rows, q) {
  const qq = fold(q).trim();
  const byPlayer = groupBy(rows, (r) => r.pid);
  const out = [];
  for (const [, list] of byPlayer) {
    const p = list[0];
    if (qq && !fold(`${p.player} ${p.team} ${p.matchup}`).includes(qq)) continue;
    const best = sortRows(list, 'score')[0];
    out.push({ pid: p.pid, player: p.player, team: p.team, matchup: p.matchup, e: p.e, rows: sortRows(list, 'score'), best: best.score ?? 0, ranked: list.filter((r) => r.verdict === 'ranked').length });
  }
  return out.sort((a, b) => b.ranked - a.ranked || b.best - a.best || a.player.localeCompare(b.player));
}

export function gameLabel(g) {
  if (!g) return '';
  if (g.state === 'post') return 'Final';
  if (g.state === 'in') return g.detail || 'Live';
  return fmtTimeET(g.date);
}

export function heldReason(r) {
  if (r.heldReason) return r.heldReason;
  const f = r.flags || [];
  return (f.find((x) => x.k === 'bad') || f.find((x) => x.k === 'warn') || f[0] || { t: 'Too many risk flags' }).t;
}

// Plain explanations of the hold reasons the feed uses.
export const HOLD_HELP = {
  'Pregame line, game live': 'The book stopped moving this pregame line after tip-off, so its price no longer reflects the game.',
  'Market moving against': 'The line or price has moved away from this side since it opened.',
  'Not playing': 'The player is listed out or not active.',
  'Minutes models split': 'Our two minutes projections disagree by more than 4 minutes.',
  'Model and market far apart': 'The model and the market disagree by more than 30 points, which usually means the model is missing something.',
};

export function factValue(row, label) {
  const f = (row.card?.facts || []).find((x) => x.k === label);
  return f ? f.v : null;
}

// Where the projected 10–90% range, the median and the line sit on a 0–100 scale.
export function rangeGeometry(model, line) {
  if (!model || model.p10 == null || model.p90 == null || line == null) return null;
  const lo = Math.min(model.p10, line); const hi = Math.max(model.p90, line);
  const pad = Math.max(1, (hi - lo) * 0.12); const a = lo - pad; const b = hi + pad; const w = b - a || 1;
  const at = (x) => Math.round(((x - a) / w) * 1000) / 10;
  return { p10: at(model.p10), p90: at(model.p90), median: at(model.median ?? model.mean), line: at(line), min: a, max: b };
}

// Which way the market moved relative to the pick. A line that moved is read by its direction (a lower line
// means the market expects less: toward the under); an unchanged line is read by its over chance.
export function lineMove(r) {
  const moved = r.openLine != null && r.line != null && r.openLine !== r.line;
  let toward = null;
  if (moved) { const down = r.line < r.openLine; toward = (r.side === 'under') === down ? 'toward' : 'away'; }
  else if (r.pOver != null && r.pOverOpen != null) {
    const dp = r.pOver - r.pOverOpen;
    toward = Math.abs(dp) <= 0.005 ? 'flat' : (r.side === 'over') === (dp > 0) ? 'toward' : 'away';
  }
  return { moved, from: r.openLine, to: r.line, overFrom: r.pOverOpen, overTo: r.pOver, toward };
}

export function summary(P) {
  const f = P?.funnel || {};
  const { ranked } = splitRows(P?.rows || []);
  const solid = ranked.filter((r) => (r.score ?? 0) >= 50).length;
  const w = P?.modelWeight ?? 0.35;
  const rec = P?.record;
  const lines = [
    `${(f.twoWayOffers ?? 0).toLocaleString('en-US')} props priced from ${(f.itemsRead ?? 0).toLocaleString('en-US')} ESPN BET prices across ${(P?.games || []).length} games.`,
    `${ranked.length} ranked, ${f.held ?? 0} held back for risk, ${f.out ?? 0} ruled out. ${solid} score Solid (50) or better.`,
  ];
  const unproven = rec?.modelLogLoss != null
    ? `Unproven: on ${rec.graded} graded picks the model scored ${rec.modelLogLoss} against the market's ${rec.marketLogLoss} (lower is better), so each chance is ${Math.round(w * 100)}% model and ${Math.round((1 - w) * 100)}% market. Treat edges as leads to check.`
    : `Each chance is ${Math.round(w * 100)}% model and ${Math.round((1 - w) * 100)}% market. Treat edges as leads to check.`;
  return { lines, unproven, ranked: ranked.length, solid };
}

export function normalizeUi(saved) {
  const u = { ...DEFAULT_UI, ...(saved && typeof saved === 'object' ? saved : {}) };
  if (!['picks', 'games', 'markets', 'players', 'roi', 'info'].includes(u.tab)) u.tab = 'picks';
  if (!['all', 'picks', 'engine50'].includes(u.show)) u.show = 'all';
  if (!['any', 'over', 'under'].includes(u.side)) u.side = 'any';
  if (!['bt', 'score', 'edge', 'tip'].includes(u.sort)) u.sort = 'bt';
  u.minScore = [0, 35, 50, 65].includes(Number(u.minScore)) ? Number(u.minScore) : 0;
  return u;
}
// Drop saved filters that point at markets or games missing from today's payload.
export function reconcileUi(u, P) {
  const out = { ...u };
  if (out.market !== 'all' && !marketsPresent(P?.rows).includes(out.market)) out.market = 'all';
  if (out.game !== 'all' && !(P?.games || []).some((g) => g.id === out.game)) out.game = 'all';
  return out;
}

// What to say when nothing is ranked, depending on where the slate is.
export function emptyMessage(P) {
  const g = P?.games || [];
  if (!g.length) return 'No NBA games on this slate.';
  if (g.every((x) => x.state === 'post')) return "Tonight's games are over. The next slate's lines load from 10 AM ET.";
  if (!(P.rows || []).length) return 'ESPN BET has not posted player props for these games yet. The feed checks every 2 minutes.';
  if (g.some((x) => x.state === 'in')) return 'Nothing ranked right now. Once a game tips off its pregame lines are held back; ranked picks return with the next slate.';
  return 'Nothing clears the bar right now. Every priced prop is in Held back below, with the reason.';
}

// Counts for the top of the rankings.
export function rankSummary(P) {
  const rows = P?.rows || [];
  const bt = rows.filter((r) => r.bt);
  return { total: rows.length, withBt: bt.length, picks: bt.filter((r) => r.bt.pick).length, positive: bt.filter((r) => r.bt.ev > 0).length };
}
