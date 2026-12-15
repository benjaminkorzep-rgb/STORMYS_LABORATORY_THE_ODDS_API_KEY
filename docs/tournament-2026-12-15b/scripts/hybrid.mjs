import * as H from './lib.mjs'; import { probs, picks, INC, evalProb, evalMkt, M } from './pipe.mjs';
import { blend, logit, sigmoid } from '/tmp/bt/model.js';
import { fitNormal } from './round2.mjs';
import { writeFileSync } from 'node:fs';
const normCdf = (z) => 0.5 * (1 + Math.tanh(Math.sqrt(2 / Math.PI) * (z + 0.044715 * z ** 3)));
export function stackFor(cfg, feat = 'stack') { const P = probs(cfg, H.tune).filter((x) => x.y !== null); const W = {};
  const ff = feat === 'stack' ? (x) => [1, logit(x.pm), logit(x.pM)] : (x) => [1, logit(x.pm), (x.mu - x.px.line) / Math.sqrt(Math.max(x.mu, 0.5))];
  for (const m of M) { const s = P.filter((x) => x.r.market === m); W[m] = H.fitLogit(s.map(ff), s.map((x) => x.y)); }
  return { W, comb: (pM, pm, r, mu, L) => { const f = ff({ pM, pm, mu, px: { line: L } }); const w = W[r.market]; return sigmoid(f.reduce((a, v, i) => a + v * w[i], 0)); } }; }
const means = { inc: H.S1.inc, pooled: H.S1.pooled, grid3_2_5: H.S1.grid(3, 2, 5), grid1_2_8: H.S1.grid(1, 2, 8) };
const res = []; export const built = {};
for (const [mk, mfn] of Object.entries(means)) {
  const Dn = H.fitNB(H.tune, mfn, [1, 1.5, 2, 2.5, 3, 4, 5, 7, 9]); const NA = fitNormal(mfn); const EMP = H.fitEmpirical(H.tune, mfn);
  const dists = { nbShipped: (r, mu, L) => H.nbOver(mu, H.D_SHIPPED[r.market], L), nbRefit: (r, mu, L) => H.nbOver(mu, Dn[r.market], L), normal: (r, mu, L) => 1 - normCdf((L - mu) / (NA[r.market] * Math.sqrt(mu))), empirical: (r, mu, L) => H.empOver(EMP, r.market, mu, L) };
  for (const [dk, dfn] of Object.entries(dists)) { const base = { ...INC, mean: mfn, pModel: dfn }; const st = stackFor(base); const cfg = { ...base, comb: st.comb };
    const ll = evalProb(probs(cfg, H.tune)).ll; res.push({ mean: mk, dist: dk, tuneLL: ll }); built[`${mk}|${dk}`] = { cfg, W: st.W, Dn, NA }; } }
res.sort((a, b) => a.tuneLL - b.tuneLL); console.table(res.map((r) => ({ ...r, tuneLL: r.tuneLL.toFixed(5) })));
writeFileSync('/tmp/bt2/hybrid-tune.json', JSON.stringify(res, null, 1));
