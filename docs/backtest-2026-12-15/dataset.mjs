// Builds graded rows from ESPN archived props: one row per (game, player, market) with the opening line and prices
// (always pre-game) and, when both items were last updated before tip, the pre-tip closing line and prices.
// Side labelling: the first item of a pair is the over (matches Pinnacle's favoured side on 95.6% of 451 clear checks).
import { G } from './load.mjs';
import { pairs, start, gameOf, boxOf } from './pairs.mjs';
const val = (b, m) => (m === 'pra' ? (b.pts ?? NaN) + (b.reb ?? NaN) + (b.ast ?? NaN) : b[m]);
export function rows() {
  const out = [];
  for (const p of pairs()) {
    const g = gameOf[p.gid]; const b = boxOf[p.gid]?.[p.pid]; if (!b || b.dnp || !(b.min > 0)) continue;
    const actual = val(b, p.market); if (!Number.isFinite(actual)) continue;
    const t0 = start[p.gid]; const pre = (r) => Date.parse(r[8].replace(/Z$/, ':00Z')) <= t0;
    const row = { gid: p.gid, day: g.day, t: t0, pid: p.pid, team: b.team, market: p.market, actual, min: b.min,
      open: { line: p.a[2], over: Number(p.a[4]), under: Number(p.b[4]) } };
    if (p.a[2] !== p.b[2]) continue;
    if (pre(p.a) && pre(p.b) && p.a[3] === p.b[3]) row.close = { line: p.a[3], over: Number(p.a[5]), under: Number(p.b[5]) };
    out.push(row);
  }
  return out.sort((x, y) => x.t - y.t);
}
// Player history strictly before time t: [{t, min, pts, reb, ast, fg3m, gid, team, starter}]
export const hist = {};
for (const gm of G.games) { const rs = G.box[gm.id]; if (!rs) continue; const t = Date.parse(gm.start);
  for (const r of rs) { if (r.dnp || !(r.min > 0)) continue; (hist[r.pid] ||= []).push({ t, gid: gm.id, ...r }); } }
for (const k in hist) hist[k].sort((a, b) => a.t - b.t);
export const before = (pid, t) => { const h = hist[pid] || []; let i = 0; while (i < h.length && h[i].t < t) i++; return h.slice(0, i); };
