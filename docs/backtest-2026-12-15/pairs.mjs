import { G, P, MK, norm } from './load.mjs';
// Build ESPN pairs: two items, same pid, market, openLine, consecutive in list.
export const start = {}; for (const g of G.games) start[g.id] = Date.parse(g.start);
export const gameOf = {}; for (const g of G.games) gameOf[g.id] = g;
export const name = {}; export const boxOf = {};
for (const [gid, rows] of Object.entries(G.box)) { boxOf[gid] = {}; for (const r of rows) { name[r.pid] = r.name; boxOf[gid][r.pid] = r; } }
export function pairs() {
  const out = [];
  for (const [gid, items] of Object.entries(P.props)) {
    const grp = new Map();
    items.forEach((r, i) => { const m = MK(r[1]); if (!m || !r[0]) return; const k = `${r[0]}|${m}`; if (!grp.has(k)) grp.set(k, []); grp.get(k).push({ r, i }); });
    for (const [k, arr] of grp) { if (arr.length !== 2) continue; const [a, b] = arr; const [pid, market] = k.split('|');
      out.push({ gid, pid, market, a: a.r, b: b.r, ia: a.i, ib: b.i }); }
  }
  return out;
}
