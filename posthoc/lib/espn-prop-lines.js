// Line-only reader for ESPN core-API propBets. ESPN serves each two-way player prop as TWO items with the same
// athlete, type and target line and no over/under label (seen 2026-12-13: keys competition, athlete, provider, type,
// odds, lastUpdated, current, open). The line is unambiguous; which price belongs to which side is not, so prices are
// kept as an unlabelled pair. Only "Total ..." markets are read; "... Milestones" are alternate one-sided ladders.
import { marketOf } from './ledger-sources.js';

const idOf = a => (a?.id != null ? String(a.id) : String(a?.$ref || '').match(/athletes\/(\d+)/)?.[1] || null);
const num = x => (x == null || x === '' || !Number.isFinite(Number(x)) ? null : Number(x));

export function readPropLines(json, { gameId } = {}) {
  const items = Array.isArray(json?.items) ? json.items : [];
  const stats = { items: items.length, read: 0, skippedType: 0, noAthlete: 0, noLine: 0, notAPair: 0 };
  const groups = new Map();
  for (const it of items) {
    const type = it.type?.name || ''; const market = /^total\b/i.test(type) ? marketOf(type) : null;
    if (!market) { stats.skippedType++; continue; }
    const playerId = idOf(it.athlete); if (!playerId) { stats.noAthlete++; continue; }
    const line = num(it.current?.target?.value ?? it.odds?.total?.value); if (line == null) { stats.noLine++; continue; }
    const k = `${playerId}|${market}|${line}`;
    const g = groups.get(k) || { gameId: String(gameId), playerId, market, line, openLine: num(it.open?.target?.value), prices: [], lastUpdated: it.lastUpdated || null, sidesLabelled: false, source: 'espn.propBets (line only)' };
    g.prices.push(it.odds?.american?.value ?? null); groups.set(k, g);
  }
  const offers = [];
  for (const g of groups.values()) { if (g.prices.length !== 2) { stats.notAPair++; continue; } offers.push(g); }
  stats.read = offers.length;
  return { offers, stats };
}
