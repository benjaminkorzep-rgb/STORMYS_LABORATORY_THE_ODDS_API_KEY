import * as H from './lib.mjs'; import { probs, picks, INC, M } from './pipe.mjs';
import { logit, sigmoid } from '/tmp/bt/model.js';
import { writeFileSync } from 'node:fs';
// Out-of-fold stacked probabilities on tune: fit stack on even days, score odd days, and vice versa.
const fitW = (P) => { const W = {}; for (const m of M) { const s = P.filter((x) => x.r.market === m && x.y !== null); W[m] = H.fitLogit(s.map((x) => [1, logit(x.pm), logit(x.pM)]), s.map((x) => x.y)); } return W; };
const apply = (P, W) => P.map((x) => { const w = W[x.r.market]; return { ...x, p: sigmoid(w[0] + w[1] * logit(x.pm) + w[2] * logit(x.pM)) }; });
const Pt = probs(INC, H.tune); const odd = (x) => Number(x.r.day.slice(-2)) % 2;
const oof = [...apply(Pt.filter(odd), fitW(Pt.filter((x) => !odd(x)))), ...apply(Pt.filter((x) => !odd(x)), fitW(Pt.filter(odd)))];
const Wfull = fitW(Pt); const Po = apply(probs(INC, H.oos), Wfull);
const rules = {}; for (const t of [0, 0.01, 0.02, 0.03, 0.04, 0.05, 0.075, 0.1, 0.15]) rules[`ev>=${t}`] = (c) => c.ev >= t;
for (const e of [0.01, 0.02, 0.03, 0.05]) rules[`edge>=${e}`] = (c) => c.edge >= e;
for (const t of [0.02, 0.03, 0.05]) rules[`ev>=${t} unders`] = (c) => c.ev >= t && c.side === 'under';
const pct = (x) => (x * 100).toFixed(1) + '%'; const rows = [];
for (const [k, sel] of Object.entries(rules)) { const ps = picks({ sel }, oof); const r = ps.length ? ps.reduce((a, p) => a + p.profit, 0) / ps.length : NaN; rows.push({ rule: k, tuneOOFn: ps.length, tuneOOFroi: r }); }
console.table(rows.map((r) => ({ ...r, tuneOOFroi: pct(r.tuneOOFroi) })));
const eligible = rows.filter((r) => r.tuneOOFn >= 150).sort((a, b) => b.tuneOOFroi - a.tuneOOFroi); const best = eligible[0]; console.log('chosen on tune (n>=150):', best);
const run = (name) => { const ps = picks({ sel: rules[name] }, Po); const s = H.roiStats(ps); const pc = picks({ sel: rules[name] }, apply(probs(INC, H.oos, 'close'), Wfull)); return { rule: name, ...s, rand95: H.randomP95(H.oos, s.n), close: [pc.length, pc.length ? pc.reduce((a, p) => a + p.profit, 0) / pc.length : null] }; };
const res = { chosen: run(best.rule), stackAtShipped15: run('ev>=0.15'), W: Wfull, tuneRows: rows };
writeFileSync('/tmp/bt2/s5.json', JSON.stringify(res, null, 1));
for (const k of ['chosen', 'stackAtShipped15']) { const v = res[k]; console.log(k, v.rule, 'n', v.n, 'roi', pct(v.roi), 'ci', v.ci?.map(pct), 'stress', pct(v.stress), 'no5', pct(v.no5), 'weeks', JSON.stringify(v.weeks), 'rand95', pct(v.rand95), 'close', JSON.stringify(v.close)); }
