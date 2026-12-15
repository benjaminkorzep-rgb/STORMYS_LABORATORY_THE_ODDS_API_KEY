import { rows } from './dataset.mjs';
import { pinIdx } from './label.mjs';
import { name, gameOf } from './pairs.mjs';
import { norm } from './load.mjs';
import { roi, bootCI } from './tourney.mjs';
const out = { open: [], close: [] };
for (const r of rows()) { const d = new Date(r.t).toISOString().slice(0, 10); const p = pinIdx.get(`${d}|${norm(name[r.pid])}|${r.market}`); if (!p) continue;
  for (const [k, pk, fk] of [['open', 'open', 'open'], ['close', 'close', 'close']]) { const px = r[pk]; if (!px || Number(p[fk + '_line']) !== px.line) continue;
    const fo = Number(p[fk + '_fair_over']); const evO = fo * px.over - 1, evU = (1 - fo) * px.under - 1; const ev = Math.max(evO, evU); if (ev < 0.03) continue;
    const s = evO > evU ? 'over' : 'under'; const y = r.actual > px.line ? 'over' : r.actual < px.line ? 'under' : 'push';
    out[k].push({ day: r.day, ev, profit: y === 'push' ? 0 : y === s ? (s === 'over' ? px.over : px.under) - 1 : -1 }); } }
for (const k of ['open', 'close']) { const ps = out[k]; console.log(`ESPN vs Pinnacle fair (${k}), EV>=3%:`, ps.length, ps.length ? (roi(ps) * 100).toFixed(1) + '%' : '-', ps.length > 5 ? bootCI(ps).map((x) => (x * 100).toFixed(1)) : ''); }
