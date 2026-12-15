// Tournament 2 harness: one pipeline S1 mean -> S2 P(over) -> S3 market prob -> S4 combine -> S5 select.
import { E, tune, oos } from '/tmp/bt/tourney.mjs';
import { before } from '/tmp/bt/dataset.mjs';
import { nbPmfArray, probOver, blend, devigPower, logit, sigmoid } from '/tmp/bt/model.js';
export { E, tune, oos, before, logit, sigmoid };
const sv = (h, m) => (m === 'pra' ? h.pts + h.reb + h.ast : h[m]);
const ewma = (a, hl) => { const k = Math.pow(0.5, 1 / hl); let w = 0, s = 0; for (let i = a.length - 1, j = 0; i >= 0; i--, j++) { const wi = Math.pow(k, j); w += wi; s += wi * a[i]; } return s / w; };
const med = (a) => { const b = [...a].sort((x, y) => x - y); const n = b.length; return n % 2 ? b[(n - 1) / 2] : (b[n / 2 - 1] + b[n / 2]) / 2; };
for (const r of E) { const h = before(r.pid, r.t); r.h = h; r.st = h.map((x) => sv(x, r.market)); r.mins = h.map((x) => x.min); }
// ---------- S1: mean ----------
export const S1 = {
  inc: (r) => r.f.rateE * r.f.minE, // shipped hybridMean
  robust: (r) => { const n = r.st.length, k = Math.min(10, n); const rates = r.st.slice(-k).map((v, i) => v / Math.max(r.mins.slice(-k)[i], 1)); const s = n / (n + 5);
    return (s * med(rates) + (1 - s) * r.f.rateS) * med(r.mins.slice(-Math.min(5, n))); },
  pooled: (r) => { const n = r.st.length, s = n / (n + 5); const rp = ewma(r.st, 6) / Math.max(ewma(r.mins, 6), 1); return (s * rp + (1 - s) * r.f.rateS) * r.f.minE; },
  grid: (hr, hm, k) => (r) => { const n = r.st.length, s = n / (n + k); const re = ewma(r.st.map((v, i) => v / Math.max(r.mins[i], 1)), hr); return (s * re + (1 - s) * r.f.rateS) * ewma(r.mins, hm); },
};
// ---------- S2: distribution ----------
export const D_SHIPPED = { pts: 3, reb: 3, ast: 5, fg3m: 3, pra: 3 };
export const nbOver = (mean, rr, L) => probOver(nbPmfArray(mean, rr, Math.ceil(mean * 3 + 15)), L);
export function fitNB(set, meanFn, grid) { const D = {}; for (const m of ['pts', 'reb', 'ast', 'fg3m', 'pra']) { let best = null;
  for (const rr of grid) { let l = 0, n = 0; for (const r of set) { if (r.market !== m) continue; const mu = meanFn(r); if (!(mu > 0)) continue; const L = r.open.line; const y = r.actual > L ? 1 : r.actual < L ? 0 : null; if (y === null) continue;
      const p = Math.min(1 - 1e-6, Math.max(1e-6, nbOver(mu, rr, L))); l -= Math.log(y ? p : 1 - p); n++; } if (!best || l / n < best[1]) best = [rr, l / n]; } D[m] = best[0]; } return D; }
// empirical ratio distribution: actual/mean on tune, per market and mean tercile
export function fitEmpirical(set, meanFn) { const B = {}; for (const r of set) { const mu = meanFn(r); if (!(mu > 0)) continue; const k = r.market; (B[k] ||= []).push([mu, r.actual / mu]); }
  const out = {}; for (const [k, a] of Object.entries(B)) { a.sort((x, y) => x[0] - y[0]); const t = Math.floor(a.length / 3); const cuts = [a[t][0], a[2 * t][0]];
    out[k] = { cuts, bins: [a.slice(0, t), a.slice(t, 2 * t), a.slice(2 * t)].map((b) => b.map((x) => x[1]).sort((x, y) => x - y)) }; } return out; }
export function empOver(EMP, m, mu, L) { const e = EMP[m]; const b = e.bins[mu < e.cuts[0] ? 0 : mu < e.cuts[1] ? 1 : 2]; const thr = L / mu; let lo = 0, hi = b.length; while (lo < hi) { const md = (lo + hi) >> 1; if (b[md] <= thr) lo = md + 1; else hi = md; }
  let eq = 0; for (let i = lo - 1; i >= 0 && b[i] * mu === L; i--) eq++; const over = (b.length - lo) / b.length; const push = eq / b.length; return Math.min(0.995, Math.max(0.005, over / Math.max(1e-9, 1 - push))); }
// ---------- S3: de-vig ----------
export const S3 = {
  power: (o, u) => { const d = devigPower(o, u); return d ? d.p1 : null; },
  mult: (o, u) => (1 / o) / (1 / o + 1 / u),
  additive: (o, u) => { const a = 1 / o, b = 1 / u, v = (a + b - 1) / 2; return Math.min(0.999, Math.max(0.001, a - v)); },
  shin: (o, u) => { const a = 1 / o, b = 1 / u, S = a + b; let z = 0; for (let i = 0; i < 50; i++) { const pa = (Math.sqrt(z * z + 4 * (1 - z) * a * a / S) - z) / (2 * (1 - z)); const pb = (Math.sqrt(z * z + 4 * (1 - z) * b * b / S) - z) / (2 * (1 - z)); const f = pa + pb - 1; z = Math.max(0, Math.min(0.5, z + f)); if (Math.abs(f) < 1e-10) break; }
    return (Math.sqrt(z * z + 4 * (1 - z) * a * a / S) - z) / (2 * (1 - z)); },
};
// ---------- logistic regression (ridge, Newton) ----------
export function fitLogit(X, y, lam = 1e-3, iters = 30) { const d = X[0].length; let w = new Array(d).fill(0);
  for (let it = 0; it < iters; it++) { const g = new Array(d).fill(0); const H = Array.from({ length: d }, () => new Array(d).fill(0));
    for (let i = 0; i < X.length; i++) { const x = X[i]; let z = 0; for (let j = 0; j < d; j++) z += w[j] * x[j]; const p = sigmoid(z); const e = p - y[i]; const v = p * (1 - p);
      for (let j = 0; j < d; j++) { g[j] += e * x[j]; for (let k = 0; k < d; k++) H[j][k] += v * x[j] * x[k]; } }
    for (let j = 0; j < d; j++) { g[j] += lam * w[j] * X.length; H[j][j] += lam * X.length; }
    const step = solve(H, g); let mx = 0; for (let j = 0; j < d; j++) { w[j] -= step[j]; mx = Math.max(mx, Math.abs(step[j])); } if (mx < 1e-8) break; } return w; }
function solve(A, b) { const n = b.length; const M = A.map((r, i) => [...r, b[i]]); for (let c = 0; c < n; c++) { let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r; [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; } } return M.map((r, i) => r[n] / r[i]); }
// ---------- metrics ----------
export const yOf = (r, px) => (r.actual > px.line ? 1 : r.actual < px.line ? 0 : null);
export function probMetrics(rows) { // rows: [{p, y}]
  const n = rows.length; let ll = 0, br = 0; for (const { p, y } of rows) { const q = Math.min(1 - 1e-6, Math.max(1e-6, p)); ll -= Math.log(y ? q : 1 - q); br += (q - y) ** 2; }
  const s = [...rows].sort((a, b) => a.p - b.p); let ece = 0; for (let b = 0; b < 10; b++) { const sl = s.slice(Math.floor(b * n / 10), Math.floor((b + 1) * n / 10)); if (!sl.length) continue; const mp = sl.reduce((a, x) => a + x.p, 0) / sl.length, my = sl.reduce((a, x) => a + x.y, 0) / sl.length; ece += sl.length / n * Math.abs(mp - my); }
  let pos = 0, neg = 0, auc = 0; for (const x of s) { if (x.y) pos++; else { neg++; auc += pos; } } // pairs (neg after pos) counted inverse; compute properly:
  let rank = 0, sumR = 0, P = 0; s.forEach((x, i) => { if (x.y) { sumR += i + 1; P++; } }); const N = n - P; const AUC = (sumR - P * (P + 1) / 2) / (P * N);
  return { n, ll: ll / n, brier: br / n, ece, auc: AUC }; }
export function roiStats(ps) { const n = ps.length; if (!n) return { n: 0 }; const r = ps.reduce((a, p) => a + p.profit, 0) / n;
  const days = [...new Set(ps.map((p) => p.day))]; const by = Object.fromEntries(days.map((d) => [d, ps.filter((p) => p.day === d)])); let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648); const res = [];
  for (let b = 0; b < 2000; b++) { let s = 0, k = 0; for (let i = 0; i < days.length; i++) for (const p of by[days[(rnd() * days.length) | 0]]) { s += p.profit; k++; } res.push(s / k); } res.sort((a, b) => a - b);
  const stress = ps.reduce((a, p) => a + (p.profit > 0 ? p.price * 0.98 - 1 : p.profit), 0) / n;
  const dayP = {}; for (const p of ps) dayP[p.day] = (dayP[p.day] || 0) + p.profit; const top5 = new Set(Object.entries(dayP).sort((a, b) => b[1] - a[1]).slice(0, 5).map((x) => x[0])); const rest = ps.filter((p) => !top5.has(p.day));
  const wk = {}; for (const p of ps) { const w = p.day < '20261201' ? 'Nov24-30' : p.day < '20261208' ? 'Dec1-7' : 'Dec8-14'; (wk[w] ||= []).push(p); }
  return { n, roi: r, ci: [res[50], res[1950]], stress, no5: rest.reduce((a, p) => a + p.profit, 0) / rest.length, weeks: Object.fromEntries(Object.entries(wk).map(([k, v]) => [k, [v.length, v.reduce((a, p) => a + p.profit, 0) / v.length]])) }; }
export function randomP95(set, n, priceKey = 'open') { const pool = set.filter((r) => r[priceKey]); let seed = 11; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648); const rr = [];
  for (let b = 0; b < 1000; b++) { let s = 0; for (let i = 0; i < n; i++) { const x = pool[(rnd() * pool.length) | 0]; const px = x[priceKey]; const side = rnd() < 0.5; const y = yOf(x, px); s += y === null ? 0 : (y === 1) === side ? (side ? px.over : px.under) - 1 : -1; } rr.push(s / n); } rr.sort((a, b) => a - b); return rr[950]; }
