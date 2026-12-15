import * as H from './lib.mjs'; import { probs, INC, evalProb, evalMkt, M } from './pipe.mjs';
import { stackFor } from './hybrid.mjs';
import { writeFileSync } from 'node:fs';
const st = stackFor(INC); const STK = { ...INC, comb: st.comb }; const out = { W: st.W };
const wk = (x) => x.r.day < '20261201' ? 'Nov24-30' : x.r.day < '20261208' ? 'Dec1-7' : 'Dec8-14';
const Pi = probs(INC, H.oos), Ps = probs(STK, H.oos);
out.byWeek = Object.fromEntries(['Nov24-30', 'Dec1-7', 'Dec8-14'].map((w) => [w, { inc: evalProb(Pi, (x) => wk(x) === w).ll, stack: evalProb(Ps, (x) => wk(x) === w).ll, mkt: evalMkt(Ps, (x) => wk(x) === w).ll }]));
const Pic = probs(INC, H.oos, 'close'), Psc = probs(STK, H.oos, 'close'); out.closePrices = { n: Psc.length, inc: evalProb(Pic).ll, stack: evalProb(Psc).ll, mkt: evalMkt(Psc).ll };
out.multDevig = { inc: evalProb(probs({ ...INC, pm: H.S3.mult }, H.oos)).ll, stack: evalProb(probs({ ...STK, pm: H.S3.mult }, H.oos)).ll };
for (const d of [-1, 1]) { const D = Object.fromEntries(M.map((m) => [m, Math.max(1, H.D_SHIPPED[m] + d)])); const pM = (r, mu, L) => H.nbOver(mu, D[r.market], L);
  out[`spread${d > 0 ? '+1' : '-1'}`] = { inc: evalProb(probs({ ...INC, pModel: pM }, H.oos)).ll, stackSameWeights: evalProb(probs({ ...STK, pModel: pM }, H.oos)).ll }; }
out.thin = { inc: evalProb(Pi, (x) => x.r.st.length <= 6).ll, stack: evalProb(Ps, (x) => x.r.st.length <= 6).ll, mkt: evalMkt(Ps, (x) => x.r.st.length <= 6).ll };
// B15 failure modes through the stack formula
const { logit, sigmoid } = await import('/tmp/bt/model.js'); const f = (pM, pm, m) => { const w = st.W[m]; return sigmoid(w[0] + w[1] * logit(pm) + w[2] * logit(pM)); };
out.failure = [[0, 0.5], [1, 0.5], [0.5, 0], [0.5, 1], [NaN, 0.5]].map(([a, b]) => f(a, b, 'pts'));
writeFileSync('/tmp/bt2/perturb.json', JSON.stringify(out, null, 1)); console.log(JSON.stringify(out, null, 1));
