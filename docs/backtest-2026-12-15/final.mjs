import { run, roi, bootCI, tune, oos, fitDispersion, E } from './tourney.mjs';
import { writeFileSync } from 'node:fs';
const D = { incumbent: fitDispersion('incumbent'), ewma: fitDispersion('ewma'), minimalist: fitDispersion('minimalist'), maximalist: fitDispersion('maximalist') };
const F = {
  'F0 incumbent (season rate x minutes, NB, blend 0.35, EV>=3%)': { s1: 'incumbent', s2: 'incumbent', w: 0.35, thr: 0.03 },
  'F1 hybrid (EWMA mean + fitted spread + incumbent blend, EV>=15%)': { s1: 'ewma', s2: 'fittedDispersion', w: 0.35, thr: 0.15 },
  'F2 maximalist (EWMA x opponent x pace x blowout, EV>=15%)': { s1: 'maximalist', s2: 'fittedDispersion', w: 0.35, thr: 0.15 },
  'F3 minimalist (last-10 average, EV>=15%)': { s1: 'minimalist', s2: 'fittedDispersion', w: 0.35, thr: 0.15 },
  'F4 player-variance distribution (EV>=15%)': { s1: 'maximalist', s2: 'playerVariance', w: 0.35, thr: 0.15 },
};
const pct = (x) => (x * 100).toFixed(1) + '%';
const ll = (ps, k) => ps.reduce((a, p) => a - Math.log(p.won ? p[k] : 1 - p[k]), 0) / ps.length;
const out = {};
function cases(name, cfg, set, priceKey) {
  const ps = run(cfg, set, priceKey); const n = ps.length; if (!n) return { n };
  const r = roi(ps); const ci = bootCI(ps);
  const byM = {}; for (const m of ['pts', 'reb', 'ast', 'fg3m', 'pra']) { const s = ps.filter((p) => p.market === m); byM[m] = [s.length, s.length ? pct(roi(s)) : '-']; }
  const byS = {}; for (const s of ['over', 'under']) { const q = ps.filter((p) => p.side === s); byS[s] = [q.length, q.length ? pct(roi(q)) : '-']; }
  const sorted = [...ps].sort((a, b) => a.ev - b.ev); const t3 = Math.floor(n / 3); const lowT = roi(sorted.slice(0, t3)), topT = roi(sorted.slice(-t3));
  const stress = ps.reduce((a, p) => a + (p.profit > 0 ? (p.price * 0.98 - 1) : p.profit), 0) / n;
  const dayP = {}; for (const p of ps) dayP[p.day] = (dayP[p.day] || 0) + p.profit; const top5 = Object.entries(dayP).sort((a, b) => b[1] - a[1]).slice(0, 5).map((x) => x[0]);
  const no5 = roi(ps.filter((p) => !top5.includes(p.day)));
  const wk = {}; for (const p of ps) { const w = p.day < '20261201' ? 'Nov24-30' : p.day < '20261208' ? 'Dec1-7' : 'Dec8-14'; (wk[w] ||= []).push(p); } const weeks = Object.fromEntries(Object.entries(wk).map(([k, v]) => [k, [v.length, pct(roi(v))]]));
  // random baseline: same count of random sides on the same eligible lines
  const pool = set.filter((r) => r[priceKey]); let seed = 11; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648); const rr = [];
  for (let b = 0; b < 1000; b++) { let s = 0; for (let i = 0; i < n; i++) { const x = pool[(rnd() * pool.length) | 0]; const px = x[priceKey]; const side = rnd() < 0.5 ? 'over' : 'under'; const y = x.actual > px.line ? 'over' : x.actual < px.line ? 'under' : 'push'; s += y === 'push' ? 0 : y === side ? (side === 'over' ? px.over : px.under) - 1 : -1; } rr.push(s / n); }
  rr.sort((a, b) => a - b);
  const bench = pool.reduce((a, x) => { const px = x[priceKey]; const y = x.actual > px.line ? 'over' : x.actual < px.line ? 'under' : 'push'; return a + (y === 'push' ? 0 : (y === 'over' ? px.over - 1 : -1) + (y === 'under' ? px.under - 1 : -1)); }, 0) / (2 * pool.length);
  const bench1 = ps.filter((p) => p.min < 20);
  return { n, roi: pct(r), ci95: ci.map(pct), C2_target18: r >= 0.18, C4_logloss: { strategy: ll(ps, 'p').toFixed(4), market: ll(ps, 'pm').toFixed(4) }, C5_byMarket: byM, C6_bySide: byS,
    C7_edgeThirds: { bottom: pct(lowT), top: pct(topT) }, C8_price2pctWorse: pct(stress), C10_without5BestDays: pct(no5), C11_weeks: weeks, C12_random95th: pct(rr[950]), C13_betEveryLine: pct(bench),
    C14_under20min: [bench1.length, bench1.length ? pct(roi(bench1)) : '-'] };
}
for (const [name, c] of Object.entries(F)) { const cfg = { ...c, side: null, D: D[c.s1] };
  const t = run(cfg, tune, 'open');
  out[name] = { tune: { n: t.length, roi: pct(roi(t)) }, oosOpen: cases(name, cfg, oos, 'open'), oosPreTipClose: cases(name, cfg, oos, 'close') };
  // C9: same picks, opening vs closing price where both exist
}
writeFileSync('/tmp/bt/final.json', JSON.stringify(out, null, 1));
for (const [k, v] of Object.entries(out)) console.log(k, '\n  tune', JSON.stringify(v.tune), '\n  OOS open', JSON.stringify({ n: v.oosOpen.n, roi: v.oosOpen.roi, ci: v.oosOpen.ci95, ll: v.oosOpen.C4_logloss, side: v.oosOpen.C6_bySide, weeks: v.oosOpen.C11_weeks, rnd95: v.oosOpen.C12_random95th, all: v.oosOpen.C13_betEveryLine }), '\n  OOS close', JSON.stringify({ n: v.oosPreTipClose.n, roi: v.oosPreTipClose.roi, ci: v.oosPreTipClose.ci95 }));
