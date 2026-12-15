import * as H from './lib.mjs'; import { probs, picks, INC, evalProb, evalMkt, M } from './pipe.mjs';
import { blend } from '/tmp/bt/model.js';
import { fitNormal } from './round2.mjs';
import { stackFor, built } from './hybrid.mjs';
import { writeFileSync } from 'node:fs';
const normCdf = (z) => 0.5 * (1 + Math.tanh(Math.sqrt(2 / Math.PI) * (z + 0.044715 * z ** 3)));
const NAinc = fitNormal(H.S1.inc); const EMPinc = H.fitEmpirical(H.tune, H.S1.inc); const g128 = H.S1.grid(1, 2, 8); const Dg = H.fitNB(H.tune, g128, [1, 1.5, 2, 2.5, 3, 4, 5, 7, 9]);
const wGrid = { pts: 0.1, reb: 0.1, ast: 0.2, fg3m: 0.1, pra: 0.2 };
const F = {
  'incumbent (shipped)': INC,
  'market only (minimalist)': { ...INC, comb: (a, b) => b },
  'S3 multiplicative de-vig': { ...INC, pm: H.S3.mult },
  'S1 short EWMA (hr1,hm2,k8)': { ...INC, mean: g128, pModel: (r, mu, L) => H.nbOver(mu, Dg[r.market], L) },
  'S2 normal wide': { ...INC, pModel: (r, mu, L) => 1 - normCdf((L - mu) / (NAinc[r.market] * Math.sqrt(mu))) },
  'S2 empirical': { ...INC, pModel: (r, mu, L) => H.empOver(EMPinc, r.market, mu, L) },
  'S4 per-market weight': { ...INC, comb: (a, b, r) => blend(a, b, wGrid[r.market]) },
  'S4 stacked logistic': { ...INC, comb: stackFor(INC).comb },
  'S4 minimal (market + z)': { ...INC, comb: stackFor(INC, 'minimal').comb },
  'hybrid: short EWMA + empirical + stack': built['grid1_2_8|empirical'].cfg,
  'hybrid: short EWMA + NB + stack': built['grid1_2_8|nbShipped'].cfg,
};
const res = {};
for (const [k, cfg] of Object.entries(F)) { const Pt = probs(cfg, H.tune), Po = probs(cfg, H.oos);
  const o = evalProb(Po), mk = evalMkt(Po); const perM = Object.fromEntries(M.map((m) => [m, +(evalProb(Po, (x) => x.r.market === m).ll - evalMkt(Po, (x) => x.r.market === m).ll).toFixed(4)]));
  const thin = evalProb(Po, (x) => x.r.st.length <= 6).ll - evalMkt(Po, (x) => x.r.st.length <= 6).ll;
  const dec = evalProb(Po, (x) => Math.abs(x.mu - x.px.line) > 1.5 * Math.sqrt(x.mu)).ll - evalMkt(Po, (x) => Math.abs(x.mu - x.px.line) > 1.5 * Math.sqrt(x.mu)).ll;
  const long = evalProb(Po, (x) => x.px.over >= 2.5 || x.px.under >= 2.5).ll - evalMkt(Po, (x) => x.px.over >= 2.5 || x.px.under >= 2.5).ll;
  const ps = picks(cfg, Po); const rs = H.roiStats(ps); const pc = picks(cfg, probs(cfg, H.oos, 'close'));
  res[k] = { B17_tuneLL: evalProb(Pt).ll, B1_oosLL: o.ll, marketLL: mk.ll, B2_brier: o.brier, B3_ece: o.ece, B4_auc: o.auc, B5_perMarketVsMkt: perM, B6_thinVsMkt: thin, B7_deceptiveVsMkt: dec, B8_longshotVsMkt: long,
    B9: { n: rs.n, roi: rs.roi, ci: rs.ci }, B10_stress: rs.stress, B11_no5: rs.no5, B12_weeks: rs.weeks, B13_close: { n: pc.length, roi: pc.length ? pc.reduce((a, p) => a + p.profit, 0) / pc.length : null }, B14_rand95: rs.n ? H.randomP95(H.oos, rs.n) : null }; }
writeFileSync('/tmp/bt2/oos.json', JSON.stringify(res, null, 1));
const p = (x) => (x == null || Number.isNaN(x) ? '-' : (x * 100).toFixed(1) + '%');
console.table(Object.entries(res).map(([k, v]) => ({ design: k.slice(0, 38), tuneLL: v.B17_tuneLL.toFixed(5), oosLL: v.B1_oosLL.toFixed(5), vsMkt: (v.B1_oosLL - v.marketLL).toFixed(5), auc: v.B4_auc.toFixed(4), ece: v.B3_ece.toFixed(4), picks: v.B9.n, roi: p(v.B9.roi), ci: v.B9.n ? p(v.B9.ci[0]) + '..' + p(v.B9.ci[1]) : '-', stress: p(v.B10_stress), rnd95: p(v.B14_rand95) })));
