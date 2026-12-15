// Bake-off metrics (FROZEN). Every case metric is a per-row loss averaged over rows, so a paired bootstrap on the
// row-level differences gives a confidence interval for "challenger minus incumbent". Lower is better everywhere.
const EPS = 1e-6;
export const logloss = (p, y) => { const q = Math.min(1 - EPS, Math.max(EPS, p)); return -(y ? Math.log(q) : Math.log(1 - q)); };
export const absErr = (pred, y) => Math.abs(pred - y);
const SQRT2 = Math.SQRT2, INV_SQRT_PI = 1 / Math.sqrt(Math.PI);
function phi(z) { return Math.exp(-z * z / 2) / Math.sqrt(2 * Math.PI); }
function Phi(z) { // Abramowitz–Stegun erf, |err| < 1.5e-7
  const x = Math.abs(z) / SQRT2, t = 1 / (1 + 0.3275911 * x);
  const e = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return z >= 0 ? 0.5 * (1 + e) : 0.5 * (1 - e);
}
// CRPS of a normal forecast N(mu, sd) for outcome y (closed form, Gneiting & Raftery 2007).
export function crpsNormal(mu, sd, y) { const z = (y - mu) / sd; return sd * (z * (2 * Phi(z) - 1) + 2 * phi(z) - INV_SQRT_PI); }
export const mean = a => a.reduce((s, x) => s + x, 0) / a.length;

// Seeded mulberry32 so the bootstrap is reproducible.
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
// Paired bootstrap of mean(d), d = challengerLoss - incumbentLoss per row. Returns mean and 95% interval.
export function pairedBootstrap(d, { B = 2000, seed = 20261215 } = {}) {
  const n = d.length; if (!n) return { mean: null, lo: null, hi: null, n: 0 };
  const r = rng(seed); const ms = new Float64Array(B);
  for (let b = 0; b < B; b++) { let s = 0; for (let i = 0; i < n; i++) s += d[(r() * n) | 0]; ms[b] = s / n; }
  ms.sort();
  return { mean: mean(d), lo: ms[Math.floor(0.025 * B)], hi: ms[Math.floor(0.975 * B) - 1], n };
}
// Pre-registered verdict: WIN if the whole 95% interval is below 0, LOSS if above, else TIE.
export const verdict = ci => (ci.n === 0 ? 'NO-DATA' : ci.hi < 0 ? 'WIN' : ci.lo > 0 ? 'LOSS' : 'TIE');
