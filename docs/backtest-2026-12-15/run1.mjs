import { run, roi, bootCI, tune, oos, fitDispersion, S1, S2 } from './tourney.mjs';
const res = [];
const Dcache = {};
for (const s1 of Object.keys(S1)) { Dcache[s1] = fitDispersion(s1); }
console.log('fitted dispersion', JSON.stringify(Dcache));
for (const s1 of Object.keys(S1)) for (const s2 of Object.keys(S2)) for (const w of [0.35, 1, 0.15, 0.6]) for (const thr of [0.03, 0.08, 0.15, 0.25]) for (const side of [null, 'under', 'over']) {
  const cfg = { s1, s2, w, thr, side, D: Dcache[s1] }; const t = run(cfg, tune); if (t.length < 150) continue; res.push({ cfg, n: t.length, roi: roi(t) }); }
res.sort((a, b) => b.roi - a.roi);
console.log('configs', res.length); for (const r of res.slice(0, 12)) console.log(r.cfg.s1, r.cfg.s2, 'w', r.cfg.w, 'thr', r.cfg.thr, r.cfg.side, 'tune n', r.n, 'roi', (r.roi * 100).toFixed(1));
const inc = res.find((r) => r.cfg.s1 === 'incumbent' && r.cfg.s2 === 'incumbent' && r.cfg.w === 0.35 && r.cfg.thr === 0.03 && !r.cfg.side);
console.log('INCUMBENT tune', inc && inc.n, inc && (inc.roi * 100).toFixed(1));
import('node:fs').then((fs) => fs.writeFileSync('/tmp/bt/tune-results.json', JSON.stringify(res.map((r) => ({ ...r, cfg: { ...r.cfg, D: undefined } })))));
