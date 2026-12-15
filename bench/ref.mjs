// Frozen reference projection (FROZEN). A verbatim copy of the incumbent minutes / per-minute-rate / stat construction
// from core/engine at commit 79ac41d, so S5 (prop probability) is judged on fixed inputs even if S3/S4 winners later
// change core/engine. Do not edit: it is covered by bench/MANIFEST.sha256.
const HALF_LIFE = { start: 1, minutes: 2, played: 3, fg3aShare: 13, usage: 17, ast: 24, pts: 31, blk: 41, dreb: 46, oreb: 54, stl: 75, tov: 90, ft: 115, fg3pct: 120 };
const LG = { fg3pct: 0.36, ftpct: 0.78, pts36: 15.5, reb36: 6.0, ast36: 3.5, fg3a36: 4.5, tov36: 2.0 };
function ewma(values, halfLife) { let num = 0, den = 0; const k = Math.pow(0.5, 1 / halfLife); values.forEach((v, i) => { if (v == null || !isFinite(v)) return; const w = Math.pow(k, i); num += w * v; den += w; }); return den ? num / den : NaN; }
function ewmaPair(nums, dens, halfLife) { let n = 0, d = 0; const k = Math.pow(0.5, 1 / halfLife); for (let i = 0; i < nums.length; i++) { const w = Math.pow(k, i); n += w * (nums[i] || 0); d += w * (dens[i] || 0); } return { n, d }; }
const pad = (x, n, K, mu) => (x + K * mu) / (n + K);
export function refMinutes(p) {
  const played = (p.log || []).filter(r => r.min > 0);
  if (!played.length) return { mean: p.starter ? 28 : 8, cv: 0.6 };
  const mins = played.map(r => r.min);
  const m = ewma(mins.slice(0, 15), 3);
  const avg = mins.slice(0, 10).reduce((s, x) => s + x, 0) / Math.min(10, mins.length);
  const sdv = Math.sqrt(mins.slice(0, 10).reduce((s, x) => s + (x - avg) ** 2, 0) / Math.max(1, Math.min(10, mins.length) - 1));
  return { mean: m, cv: avg ? sdv / avg : 0.4 };
}
export function refRates(p) {
  const g = (p.log || []).filter(r => r.min > 0);
  const pair = (key, hl) => ewmaPair(g.map(r => r[key] || 0), g.map(r => r.min), hl);
  const r36 = (key, hl, lg, Kmin) => { const { n, d } = pair(key, hl); return pad(36 * n, d, Kmin, lg); };
  return { pts36: r36('pts', HALF_LIFE.pts, LG.pts36, 250), reb36: r36('reb', HALF_LIFE.dreb, LG.reb36, 300), ast36: r36('ast', HALF_LIFE.ast, LG.ast36, 400) };
}
// Engine minutes spread for a projected player: max(2.5, cv × minutes) (core/engine/index.js).
export function refProjection(p) {
  const m = refMinutes(p), r = refRates(p);
  const minMean = m.mean, minSd = Math.max(2.5, (m.cv || 0.3) * minMean), f = minMean / 36;
  return { minMean, minSd, pts: r.pts36 * f, reb: r.reb36 * f, ast: r.ast36 * f };
}
