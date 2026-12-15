// Fits negative-binomial dispersion per stat on a graded slate (players who played), and prints 10-90 band coverage.
// Usage: node test/calibrate.mjs   (reads test/fixture-*-2026-12-12.json)
import fs from 'node:fs';
import * as M from '../web/model.js';
const G = JSON.parse(fs.readFileSync(new URL('./fixture-grades-2026-12-12.json', import.meta.url)));
const P = JSON.parse(fs.readFileSync(new URL('./fixture-proj-2026-12-12.json', import.meta.url)));
const byId = new Map(); for (const g of P.games) for (const p of g.players || []) byId.set(p.id + '|' + g.id, p);
const projById = new Map(); for (const g of P.games) for (const p of g.players || []) projById.set(p.id, p);
const rows = [];
for (const r of G.players) { if (!r.played) continue; const p = projById.get(r.id); if (!p) continue;
  for (const s of ['pts', 'reb', 'ast', 'fg3m', 'pra']) { const a = r.stats?.[s]?.actual; if (a == null) continue; rows.push({ p, s, a }); } }
const res = {};
for (const s of ['pts', 'reb', 'ast', 'fg3m', 'pra']) {
  let best = null;
  for (const k of [4, 6, 8, 9, 10, 12, 14, 16, 20, 25, 30, 40, 60, 1e9]) {
    M.DISPERSION[s] = k; let ll = 0, inBand = 0, n = 0;
    for (const { p, s: ss, a } of rows) { if (ss !== s) continue; const pr = M.projectionFor(p, s); if (!pr) continue;
      const pm = M.statPmf({ ...pr, stat: s, nMax: 120 }); ll += -Math.log(Math.max(1e-9, pm[Math.min(a, 120)]));
      const lo = M.quantile(pm, 0.1), hi = M.quantile(pm, 0.9); if (a >= lo && a <= hi) inBand++; n++; }
    const r = { k, ll: ll / n, band: inBand / n, n };
    if (!best || r.ll < best.ll) best = r;
  }
  res[s] = best;
}
console.log(JSON.stringify(res, null, 1));
