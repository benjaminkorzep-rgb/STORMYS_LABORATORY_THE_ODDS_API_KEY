import * as H from './lib.mjs'; import { probs, picks, INC, evalProb, evalMkt, M } from './pipe.mjs';
import { blend, logit, sigmoid } from '/tmp/bt/model.js';
import { stackFor } from './hybrid.mjs';
import { writeFileSync } from 'node:fs';
const pct = (x) => (x * 100).toFixed(1) + '%'; const out = {};
const ll2 = (cfg) => [evalProb(probs(cfg, H.tune)).ll, evalProb(probs(cfg, H.oos)).ll];
const STK = { ...INC, comb: stackFor(INC).comb }; out.stackRef = ll2(STK);
// W2-S1: minutes paradigm: role-aware minutes (EWMA hl 2 of minutes, plus last-game starter flag lift fitted on tune)
const ew = (a, hl) => { const k = Math.pow(0.5, 1 / hl); let w = 0, s = 0; for (let i = a.length - 1, j = 0; i >= 0; i--, j++) { const wi = Math.pow(k, j); w += wi; s += wi * a[i]; } return s / w; };
const role = (r) => { const h = r.h; const last = h[h.length - 1]; const starts = h.slice(-5).filter((x) => x.starter).length; return { minE2: ew(r.mins, 2), startLast: !!last.starter, starts }; };
// learn minutes ratio actual/minE2 by (startLast) on tune
const acc = { true: [0, 0], false: [0, 0] }; for (const r of H.tune) { const ro = role(r); acc[ro.startLast][0] += r.min; acc[ro.startLast][1] += ro.minE2; }
const lift = { true: acc.true[0] / acc.true[1], false: acc.false[0] / acc.false[1] }; out.minutesLift = lift;
const roleMean = (r) => { const ro = role(r); return r.f.rateE * ro.minE2 * lift[ro.startLast]; };
const base1 = { ...INC, mean: roleMean }; out.W2S1_roleMinutes = ll2({ ...base1, comb: stackFor(base1).comb });
// W2-S2: empirical residual distribution under the stack
const EMP = H.fitEmpirical(H.tune, H.S1.inc); const base2 = { ...INC, pModel: (r, mu, L) => H.empOver(EMP, r.market, mu, L) }; out.W2S2_empirical = ll2({ ...base2, comb: stackFor(base2).comb });
// W2-S3: favorite-longshot calibrated market prob (per market logistic on logit(power)), used inside the incumbent blend
const Pt = probs(INC, H.tune).filter((x) => x.y !== null); const C = {}; for (const m of M) { const s = Pt.filter((x) => x.r.market === m); C[m] = H.fitLogit(s.map((x) => [1, logit(x.pm)]), s.map((x) => x.y)); }
const calPm = (o, u, m) => { const p = H.S3.power(o, u); return p == null ? null : sigmoid(C[m][0] + C[m][1] * logit(p)); };
const P3 = (set) => probs(INC, set).map((x) => { const pm = calPm(x.px.over, x.px.under, x.r.market); return { ...x, pm, p: blend(x.pM, pm, 0.35) }; });
out.W2S3_calibratedMarket = { tuneFinal: evalProb(P3(H.tune)).ll, oosFinal: evalProb(P3(H.oos)).ll, tuneMkt: evalMkt(P3(H.tune)).ll, oosMkt: evalMkt(P3(H.oos)).ll, incTuneMkt: evalMkt(probs(INC, H.tune)).ll, incOosMkt: evalMkt(probs(INC, H.oos)).ll };
// W2-S5: pick rule on incumbent probabilities, chosen on tune only (n >= 200)
const PT = probs(INC, H.tune), PO = probs(INC, H.oos); const rules = {};
for (const t of [0.08, 0.1, 0.12, 0.15, 0.18, 0.2, 0.25]) { rules[`ev>=${t}`] = (c) => c.ev >= t; rules[`ev>=${t} unders`] = (c) => c.ev >= t && c.side === 'under'; }
const tuneM = {}; for (const m of M) { const ps = picks({ sel: (c) => c.ev >= 0.15 && c.market === m }, PT); tuneM[m] = [ps.length, ps.reduce((a, p) => a + p.profit, 0) / ps.length]; }
const keep = new Set(M.filter((m) => tuneM[m][1] > 0)); rules['ev>=0.15 tune-positive markets'] = (c) => c.ev >= 0.15 && keep.has(c.market); out.tuneByMarket = tuneM;
const rows = Object.entries(rules).map(([k, sel]) => { const ps = picks({ sel }, PT); return { rule: k, n: ps.length, roi: ps.reduce((a, p) => a + p.profit, 0) / ps.length }; });
console.table(rows.map((r) => ({ ...r, roi: pct(r.roi) }))); const best = rows.filter((r) => r.n >= 200).sort((a, b) => b.roi - a.roi)[0];
const O = (name) => { const ps = picks({ sel: rules[name] }, PO); const s = H.roiStats(ps); return { rule: name, n: s.n, roi: s.roi, ci: s.ci, stress: s.stress, no5: s.no5, weeks: s.weeks, rand95: H.randomP95(H.oos, s.n) }; };
out.W2S5 = { chosenOnTune: best, oos: O(best.rule), incumbentOos: O('ev>=0.15') };
writeFileSync('/tmp/bt2/wave2.json', JSON.stringify(out, null, 1));
console.log(JSON.stringify({ stackRef: out.stackRef, role: out.W2S1_roleMinutes, lift, emp: out.W2S2_empirical, s3: out.W2S3_calibratedMarket }, null, 0));
for (const k of ['oos', 'incumbentOos']) { const v = out.W2S5[k]; console.log(k, v.rule, v.n, pct(v.roi), v.ci.map(pct), 'stress', pct(v.stress), 'no5', pct(v.no5), 'rand95', pct(v.rand95), JSON.stringify(v.weeks)); }
