import * as H from './lib.mjs'; import { probs, picks, INC, evalProb, evalMkt, M } from './pipe.mjs';
import { blend, logit, sigmoid } from '/tmp/bt/model.js';
import { writeFileSync } from 'node:fs';
const normCdf = (z) => 0.5 * (1 + Math.tanh(Math.sqrt(2 / Math.PI) * (z + 0.044715 * z ** 3)));
const tuneLL = (cfg) => evalProb(probs(cfg, H.tune)).ll;
// S1 grid extended below the old edge (hr 3, hm 2)
let g = null; for (const hr of [1, 1.5, 2, 3, 4]) for (const hm of [1, 1.5, 2, 3]) for (const k of [3, 5, 8]) { const fn = H.S1.grid(hr, hm, k); const D = H.fitNB(H.tune, fn, [2, 3, 5]);
  const ll = tuneLL({ ...INC, mean: fn, pModel: (r, mu, L) => H.nbOver(mu, D[r.market], L) }); if (!g || ll < g.ll) g = { hr, hm, k, ll }; }
console.log('S1 grid2', g);
// S2 normal: per-market spread multiplier a (sd = a*sqrt(mu)), grid widened past the old edge 2.8
export function fitNormal(meanFn, set = H.tune) { const NA = {}; for (const m of M) { let best = null; for (let a = 1; a <= 8; a += 0.25) { let l = 0, n = 0; for (const r of set) { if (r.market !== m) continue; const mu = meanFn(r); if (!(mu > 0)) continue; const L = r.open.line; const y = H.yOf(r, r.open); if (y === null) continue; const p = Math.min(1 - 1e-6, Math.max(1e-6, 1 - normCdf((L - mu) / (a * Math.sqrt(mu))))); l -= Math.log(y ? p : 1 - p); n++; } if (!best || l / n < best[1]) best = [a, l / n]; } NA[m] = best[0]; } return NA; }
const NA = fitNormal(H.S1.inc); console.log('normal a', NA, 'tuneLL', tuneLL({ ...INC, pModel: (r, mu, L) => 1 - normCdf((L - mu) / (NA[r.market] * Math.sqrt(mu))) }));
