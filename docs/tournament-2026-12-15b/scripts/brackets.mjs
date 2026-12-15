import * as H from './lib.mjs'; import { probs, picks, INC, evalProb, evalMkt, M } from './pipe.mjs';
import { blend, logit, sigmoid } from '/tmp/bt/model.js';
import { writeFileSync } from 'node:fs';
const f4 = (x) => x.toFixed(5); const out = {};
const tuneLL = (cfg) => evalProb(probs(cfg, H.tune)).ll;
const both = (cfg) => { const t = evalProb(probs(cfg, H.tune)); return { tuneLL: t.ll }; };
// ===== S3 bracket (market probability) =====
out.S3 = {}; for (const [k, fn] of Object.entries(H.S3)) { const cfg = { ...INC, pm: fn }; const Pt = probs(cfg, H.tune); out.S3[k] = { tuneMarketLL: evalMkt(Pt).ll, tuneFinalLL: evalProb(Pt).ll }; }
console.log('S3', JSON.stringify(out.S3));
// ===== S1 bracket (mean). For fairness each mean gets its own NB spread fitted on tune. =====
const G = [1, 2, 3, 4, 5, 7, 9, 12, 16, 25, 50];
const s1c = { inc: H.S1.inc, robust: H.S1.robust, pooled: H.S1.pooled };
let bestGrid = null; for (const hr of [3, 6, 10, 20, 60]) for (const hm of [2, 4, 8, 20]) for (const k of [2, 5, 10, 20]) { const fn = H.S1.grid(hr, hm, k); const D = H.fitNB(H.tune, fn, [2, 3, 5, 7]);
  const ll = tuneLL({ ...INC, mean: fn, pModel: (r, mu, L) => H.nbOver(mu, D[r.market], L) }); if (!bestGrid || ll < bestGrid.ll) bestGrid = { hr, hm, k, ll }; }
console.log('S1 grid best on tune', bestGrid); s1c.tunedGrid = H.S1.grid(bestGrid.hr, bestGrid.hm, bestGrid.k);
out.S1 = { gridChoice: bestGrid }; const S1D = {};
for (const [k, fn] of Object.entries(s1c)) { const D = k === 'inc' ? H.D_SHIPPED : H.fitNB(H.tune, fn, G); S1D[k] = D; out.S1[k] = { D, tuneLL: tuneLL({ ...INC, mean: fn, pModel: (r, mu, L) => H.nbOver(mu, D[r.market], L) }) }; }
console.log('S1', JSON.stringify(out.S1));
// ===== S2 bracket (distribution), mean fixed at incumbent =====
const Dwide = H.fitNB(H.tune, H.S1.inc, [0.5, 1, 1.5, 2, 2.5, 3, 4, 5, 7, 9, 12]);
const EMP = H.fitEmpirical(H.tune, H.S1.inc);
// normal with sd = a*sqrt(mu) per market (fit a on tune grid)
const normCdf = (z) => 0.5 * (1 + Math.tanh(Math.sqrt(2 / Math.PI) * (z + 0.044715 * z ** 3)));
const NA = {}; for (const m of M) { let best = null; for (const a of [0.6, 0.8, 1, 1.2, 1.4, 1.6, 1.8, 2, 2.4, 2.8]) { let l = 0, n = 0; for (const r of H.tune) { if (r.market !== m) continue; const mu = H.S1.inc(r); if (!(mu > 0)) continue; const L = r.open.line; const y = H.yOf(r, r.open); if (y === null) continue; const p = Math.min(1 - 1e-6, Math.max(1e-6, 1 - normCdf((L - mu) / (a * Math.sqrt(mu))))); l -= Math.log(y ? p : 1 - p); n++; } if (!best || l / n < best[1]) best = [a, l / n]; } NA[m] = best[0]; }
const s2c = { inc: (r, mu, L) => H.nbOver(mu, H.D_SHIPPED[r.market], L), nbWideGrid: (r, mu, L) => H.nbOver(mu, Dwide[r.market], L), empirical: (r, mu, L) => H.empOver(EMP, r.market, mu, L),
  normal: (r, mu, L) => 1 - normCdf((L - mu) / (NA[r.market] * Math.sqrt(mu))) };
out.S2 = { Dwide, NA }; for (const [k, fn] of Object.entries(s2c)) out.S2[k] = { tuneLL: tuneLL({ ...INC, pModel: fn }) };
console.log('S2', JSON.stringify(out.S2));
// ===== S4 bracket (combination), S1-S3 at incumbent =====
const P4 = probs(INC, H.tune).filter((x) => x.y !== null);
const wGrid = {}; for (const m of M) { let best = null; for (const w of [0, 0.1, 0.2, 0.3, 0.35, 0.4, 0.5, 0.6, 0.8, 1]) { const ll = H.probMetrics(P4.filter((x) => x.r.market === m).map((x) => ({ p: blend(x.pM, x.pm, w), y: x.y }))).ll; if (!best || ll < best[1]) best = [w, ll]; } wGrid[m] = best[0]; }
const feat = { stack: (x) => [1, logit(x.pm), logit(x.pM)],
  max: (x) => { const f = x.r.f; return [1, logit(x.pm), logit(x.pM), (x.mu - x.px.line) / Math.sqrt(Math.max(x.mu, 0.5)), Math.log(x.r.st.length), (f.minE - f.sMin) / Math.max(f.sMin, 1), f.oppF - 1, f.total ? f.total / 229 - 1 : 0]; },
  minimal: (x) => [1, logit(x.pm), (x.mu - x.px.line) / Math.sqrt(Math.max(x.mu, 0.5))] };
const W = {}; for (const [k, ff] of Object.entries(feat)) { W[k] = {}; for (const m of M) { const s = P4.filter((x) => x.r.market === m); W[k][m] = H.fitLogit(s.map(ff), s.map((x) => x.y), k === 'max' ? 1e-2 : 1e-3); } }
const combFromFeat = (k) => (pM, pm, r, mu, L) => { const x = { pM, pm, r, mu, px: { line: L } }; const ff = feat[k](x); const w = W[k][r.market]; let z = 0; for (let i = 0; i < ff.length; i++) z += w[i] * ff[i]; return sigmoid(z); };
const s4c = { inc: INC.comb, marketOnly: (a, b) => b, perMarketW: (a, b, r) => blend(a, b, wGrid[r.market]), stack: combFromFeat('stack'), maxStack: combFromFeat('max'), minimal: combFromFeat('minimal') };
out.S4 = { wGrid, W }; for (const [k, fn] of Object.entries(s4c)) out.S4[k] = { tuneLL: tuneLL({ ...INC, comb: fn }) };
console.log('S4', JSON.stringify(Object.fromEntries(Object.entries(out.S4).filter(([k]) => !['W'].includes(k)))));
writeFileSync('/tmp/bt2/tune.json', JSON.stringify(out, null, 1));
export { s1c, S1D, s2c, s4c, Dwide, EMP, NA, wGrid, W, feat };
