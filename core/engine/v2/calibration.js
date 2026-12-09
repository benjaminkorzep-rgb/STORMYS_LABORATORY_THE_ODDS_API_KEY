// core/engine/v2/calibration.js
// Probabilistic forecast evaluation and recalibration toolkit (module: `calibration`).
//
// Pure ES module, zero dependencies, deterministic. Runs in Node 22, Cloudflare Workers, browsers.
// Every public function returns either a result object or `{ value: null, reason }`-style nulls on
// unusable input; nothing throws on real-world gaps (empty arrays, NaN, mismatched lengths).
//
// Primary references (full list in docs/research/calibration.md):
//   Gneiting & Raftery (2007) "Strictly proper scoring rules, prediction, and estimation", JASA 102:359-378.
//   Gneiting, Balabdaoui & Raftery (2007) "Probabilistic forecasts, calibration and sharpness", JRSS-B 69:243-268.
//   Murphy (1973) "A new vector partition of the probability score", J. Appl. Meteor. 12:595-600.
//   Stephenson, Coelho & Jolliffe (2008) "Two extra components in the Brier score decomposition", Wea. Forecasting 23:752-757.
//   Wilson (1927) "Probable inference, the law of succession, and statistical inference", JASA 22:209-212.
//   Gneiting, Raftery, Westveld & Goldman (2005) closed-form CRPS of a normal, Mon. Wea. Rev. 133:1098-1118.
//   Hersbach (2000) CRPS for ensembles, Wea. Forecasting 15:559-570.  Ferro (2014) fair scores, QJRMS 140:1917-1923.
//   Platt (1999) "Probabilistic outputs for SVMs..."; Lin, Lin & Weng (2007) "A note on Platt's probabilistic outputs".
//   Ayer et al. (1955) / Barlow et al. (1972) pool-adjacent-violators; Zadrozny & Elkan (2002) isotonic calibration.
//   Naeini, Cooper & Hauskrecht (2015) ECE/MCE, AAAI.  Guo et al. (2017) "On calibration of modern neural networks", ICML.
//   Diebold & Mariano (1995) JBES 13:253-263.  Harvey, Leybourne & Newbold (1997) IJF 13:281-291.
//   Czado, Gneiting & Held (2009) PIT for count data, Biometrics 65:1254-1261.

const EPS_DEFAULT = 1e-12;

/** @param {unknown} x */
const isNum = (x) => typeof x === 'number' && Number.isFinite(x);

// ===================================================================== special functions

/**
 * Complementary error function, Chebyshev fit with fractional error < 1.2e-7 everywhere
 * (Press et al., Numerical Recipes 3rd ed., §6.2 `erfcc`).
 * @param {number} x
 * @returns {number}
 */
export function erfc(x) {
  const z = Math.abs(x);
  const t = 1 / (1 + 0.5 * z);
  const r = t * Math.exp(-z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 +
    t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 +
    t * (-0.82215223 + t * 0.17087277)))))))));
  return x >= 0 ? r : 2 - r;
}

/** Standard normal CDF. @param {number} z @returns {number} */
export const normCdf = (z) => 0.5 * erfc(-z / Math.SQRT2);
/** Standard normal PDF. @param {number} z @returns {number} */
export const normPdf = (z) => Math.exp(-0.5 * z * z) / Math.sqrt(2 * Math.PI);

/**
 * Standard normal quantile (Acklam's rational approximation, rel. error 1.15e-9, plus one Halley step).
 * @param {number} p in (0,1)
 * @returns {number|null}
 */
export function normInv(p) {
  if (!isNum(p) || p <= 0 || p >= 1) return null;
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const pl = 0.02425;
  let x;
  if (p < pl) {
    const q = Math.sqrt(-2 * Math.log(p));
    x = (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  } else if (p <= 1 - pl) {
    const q = p - 0.5; const r = q * q;
    x = (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  } else {
    const q = Math.sqrt(-2 * Math.log(1 - p));
    x = -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  const e = normCdf(x) - p;
  const u = e * Math.sqrt(2 * Math.PI) * Math.exp(x * x / 2);
  return x - u / (1 + x * u / 2);
}

/** log Gamma (Lanczos, g=7, n=9). @param {number} x @returns {number} */
export function lgamma(x) {
  const g = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059,
    12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (x < 0.5) return Math.log(Math.PI / Math.abs(Math.sin(Math.PI * x))) - lgamma(1 - x);
  x -= 1;
  let s = g[0];
  for (let i = 1; i < 9; i++) s += g[i] / (x + i);
  const t = x + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(s);
}

function betacf(a, b, x) {
  const FPMIN = 1e-300; let qab = a + b, qap = a + 1, qam = a - 1, c = 1, d = 1 - qab * x / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN; d = 1 / d; let h = d;
  for (let m = 1; m <= 300; m++) {
    const m2 = 2 * m;
    let aa = m * (b - m) * x / ((qam + m2) * (a + m2));
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN; c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN; d = 1 / d; h *= d * c;
    aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2));
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN; c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN; d = 1 / d;
    const del = d * c; h *= del; if (Math.abs(del - 1) < 3e-16) break;
  }
  return h;
}

/** Regularized incomplete beta I_x(a,b) (Numerical Recipes §6.4). @returns {number} */
export function betaInc(x, a, b) {
  if (x <= 0) return 0; if (x >= 1) return 1;
  const bt = Math.exp(lgamma(a + b) - lgamma(a) - lgamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2) ? bt * betacf(a, b, x) / a : 1 - bt * betacf(b, a, 1 - x) / b;
}

/** Student-t CDF with `df` degrees of freedom. @param {number} t @param {number} df @returns {number} */
export function tCdf(t, df) {
  const x = df / (df + t * t);
  const tail = 0.5 * betaInc(x, df / 2, 0.5);
  return t >= 0 ? 1 - tail : tail;
}

/** Regularized lower incomplete gamma P(a,x) (series / continued fraction, NR §6.2). @returns {number} */
export function gammaP(a, x) {
  if (x <= 0) return 0;
  if (x < a + 1) {
    let ap = a, sum = 1 / a, del = sum;
    for (let n = 0; n < 500; n++) { ap += 1; del *= x / ap; sum += del; if (Math.abs(del) < Math.abs(sum) * 1e-15) break; }
    return sum * Math.exp(-x + a * Math.log(x) - lgamma(a));
  }
  const FPMIN = 1e-300; let b = x + 1 - a, c = 1 / FPMIN, d = 1 / b, h = d;
  for (let i = 1; i < 500; i++) {
    const an = -i * (i - a); b += 2;
    d = an * d + b; if (Math.abs(d) < FPMIN) d = FPMIN; c = b + an / c; if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d; const del = d * c; h *= del; if (Math.abs(del - 1) < 1e-15) break;
  }
  return 1 - Math.exp(-x + a * Math.log(x) - lgamma(a)) * h;
}

/** Chi-square upper-tail p-value. @param {number} x @param {number} df @returns {number} */
export const chiSqSf = (x, df) => 1 - gammaP(df / 2, x / 2);

const logit = (p) => Math.log(p / (1 - p));
const sigmoid = (z) => (z >= 0 ? 1 / (1 + Math.exp(-z)) : Math.exp(z) / (1 + Math.exp(z)));
const clip = (p, eps) => Math.min(1 - eps, Math.max(eps, p));

// ===================================================================== input hygiene

/**
 * Keep only aligned pairs where the probability is a finite number in [0,1] and the outcome is 0/1 (or boolean).
 * @param {Array<number>} probs
 * @param {Array<number|boolean>} outcomes
 * @returns {{p:number[], y:number[], dropped:number, reason?:string}}
 */
export function cleanBinary(probs, outcomes) {
  if (!Array.isArray(probs) || !Array.isArray(outcomes)) return { p: [], y: [], dropped: 0, reason: 'inputs must be arrays' };
  const n = Math.min(probs.length, outcomes.length);
  const p = [], y = [];
  for (let i = 0; i < n; i++) {
    const pi = probs[i]; let yi = outcomes[i];
    if (typeof yi === 'boolean') yi = yi ? 1 : 0;
    if (!isNum(pi) || pi < 0 || pi > 1 || (yi !== 0 && yi !== 1)) continue;
    p.push(pi); y.push(yi);
  }
  const dropped = Math.max(probs.length, outcomes.length) - p.length;
  return p.length ? { p, y, dropped } : { p, y, dropped, reason: 'no valid (probability, outcome) pairs' };
}

// ===================================================================== binary scores

/**
 * Mean logarithmic score (negative log-likelihood, natural log). Strictly proper (Good 1952; G&R 2007 §3).
 * Probabilities are clipped to [eps, 1-eps] so a confident miss is large but finite.
 * @param {number[]} probs  P(outcome = 1)
 * @param {Array<0|1|boolean>} outcomes
 * @param {{eps?:number}} [opts]
 * @returns {{value:number|null, n:number, perItem?:number[], reason?:string}}
 */
export function logLoss(probs, outcomes, { eps = 1e-15 } = {}) {
  const { p, y, reason } = cleanBinary(probs, outcomes);
  if (!p.length) return { value: null, n: 0, reason };
  const perItem = p.map((pi, i) => -(y[i] ? Math.log(clip(pi, eps)) : Math.log(1 - clip(pi, eps))));
  return { value: perItem.reduce((s, v) => s + v, 0) / perItem.length, n: perItem.length, perItem };
}

/**
 * Brier score (Brier 1950): mean squared error of a probability forecast. Strictly proper.
 * @param {number[]} probs @param {Array<0|1|boolean>} outcomes
 * @returns {{value:number|null, n:number, perItem?:number[], reason?:string}}
 */
export function brierScore(probs, outcomes) {
  const { p, y, reason } = cleanBinary(probs, outcomes);
  if (!p.length) return { value: null, n: 0, reason };
  const perItem = p.map((pi, i) => (pi - y[i]) ** 2);
  return { value: perItem.reduce((s, v) => s + v, 0) / perItem.length, n: perItem.length, perItem };
}

/**
 * Wilson score interval for a binomial proportion (Wilson 1927). Well behaved for small n and k∈{0,n}.
 * @param {number} k successes @param {number} n trials @param {number} [z=1.959964] normal quantile
 * @returns {{lo:number, hi:number, center:number}|null}
 */
export function wilsonInterval(k, n, z = 1.959963984540054) {
  if (!isNum(k) || !isNum(n) || n <= 0 || k < 0 || k > n) return null;
  const ph = k / n, z2 = z * z, den = 1 + z2 / n;
  const center = (ph + z2 / (2 * n)) / den;
  const half = (z / den) * Math.sqrt(ph * (1 - ph) / n + z2 / (4 * n * n));
  return { lo: Math.max(0, center - half), hi: Math.min(1, center + half), center };
}

/**
 * Reliability (calibration) bins with Wilson intervals on the observed frequency.
 * strategy 'uniform' = equal-width bins on [0,1]; 'quantile' = equal-count bins (ties kept together).
 * @param {number[]} probs @param {Array<0|1|boolean>} outcomes
 * @param {{nBins?:number, strategy?:'uniform'|'quantile', z?:number}} [opts]
 * @returns {{bins:Array<{lo:number,hi:number,n:number,meanForecast:number|null,observed:number|null,wilson:{lo:number,hi:number}|null,gap:number|null,insideWilson:boolean|null}>, n:number, reason?:string}}
 */
export function reliabilityBins(probs, outcomes, { nBins = 10, strategy = 'uniform', z = 1.959963984540054 } = {}) {
  const { p, y, reason } = cleanBinary(probs, outcomes);
  if (!p.length) return { bins: [], n: 0, reason };
  nBins = Math.max(1, Math.floor(nBins));
  let edges;
  if (strategy === 'quantile') {
    const s = [...p].sort((a, b) => a - b);
    edges = [0];
    for (let k = 1; k < nBins; k++) {
      const q = s[Math.min(s.length - 1, Math.floor((k * s.length) / nBins))];
      if (q > edges[edges.length - 1]) edges.push(q);
    }
    edges.push(1);
  } else {
    edges = Array.from({ length: nBins + 1 }, (_, k) => k / nBins);
  }
  const B = edges.length - 1;
  const acc = Array.from({ length: B }, () => ({ n: 0, sp: 0, sy: 0 }));
  for (let i = 0; i < p.length; i++) {
    // bin k holds [edges[k], edges[k+1]); last bin closed at 1
    let k = B - 1;
    for (let j = 0; j < B; j++) if (p[i] < edges[j + 1]) { k = j; break; }
    acc[k].n++; acc[k].sp += p[i]; acc[k].sy += y[i];
  }
  const bins = acc.map((a, k) => {
    if (!a.n) return { lo: edges[k], hi: edges[k + 1], n: 0, meanForecast: null, observed: null, wilson: null, gap: null, insideWilson: null };
    const mf = a.sp / a.n, ob = a.sy / a.n, w = wilsonInterval(a.sy, a.n, z);
    return { lo: edges[k], hi: edges[k + 1], n: a.n, meanForecast: mf, observed: ob, wilson: w && { lo: w.lo, hi: w.hi },
      gap: mf - ob, insideWilson: w ? mf >= w.lo && mf <= w.hi : null };
  });
  return { bins, n: p.length };
}

/**
 * Expected and maximum calibration error over reliability bins (Naeini et al. 2015; Guo et al. 2017).
 * ECE = Σ_k (n_k/N)|p̄_k − ō_k|, MCE = max_k |p̄_k − ō_k| over non-empty bins.
 * Both are binning-dependent and biased upward at small n; report bin count and strategy with them.
 * @param {number[]} probs @param {Array<0|1|boolean>} outcomes
 * @param {{nBins?:number, strategy?:'uniform'|'quantile'}} [opts]
 * @returns {{ece:number|null, mce:number|null, n:number, nBins:number, strategy:string, reason?:string}}
 */
export function calibrationError(probs, outcomes, { nBins = 10, strategy = 'uniform' } = {}) {
  const rb = reliabilityBins(probs, outcomes, { nBins, strategy });
  if (!rb.n) return { ece: null, mce: null, n: 0, nBins, strategy, reason: rb.reason };
  let ece = 0, mce = 0;
  for (const b of rb.bins) if (b.n) { const g = Math.abs(b.gap); ece += (b.n / rb.n) * g; mce = Math.max(mce, g); }
  return { ece, mce, n: rb.n, nBins: rb.bins.length, strategy };
}

/**
 * Murphy (1973) decomposition of the Brier score over forecast bins, with the two extra terms of
 * Stephenson, Coelho & Jolliffe (2008) so the identity is exact:
 *   BS = REL − RES + UNC + WBV − WBC
 * REL reliability (lower better), RES resolution (higher better), UNC = ō(1−ō),
 * WBV within-bin forecast variance, WBC within-bin covariance term.
 * If the forecasts take only K distinct values and nBins isolates them, WBV = WBC = 0 (Murphy's original).
 * @param {number[]} probs @param {Array<0|1|boolean>} outcomes
 * @param {{nBins?:number, strategy?:'uniform'|'quantile'}} [opts]
 * @returns {{brier:number|null, reliability?:number, resolution?:number, uncertainty?:number, withinBinVariance?:number, withinBinCovariance?:number, identityError?:number, baseRate?:number, n:number, reason?:string}}
 */
export function brierDecomposition(probs, outcomes, { nBins = 10, strategy = 'uniform' } = {}) {
  const { p, y, reason } = cleanBinary(probs, outcomes);
  if (!p.length) return { brier: null, n: 0, reason };
  const rb = reliabilityBins(p, y, { nBins, strategy });
  const N = p.length, obar = y.reduce((s, v) => s + v, 0) / N;
  // assign items to bins with the same rule as reliabilityBins
  const edges = rb.bins.map((b) => b.lo).concat([1]);
  const B = rb.bins.length;
  const binOf = (pi) => { for (let j = 0; j < B; j++) if (pi < edges[j + 1]) return j; return B - 1; };
  let rel = 0, res = 0, wbv = 0, wbc = 0;
  for (const b of rb.bins) if (b.n) { rel += b.n * (b.meanForecast - b.observed) ** 2; res += b.n * (b.observed - obar) ** 2; }
  for (let i = 0; i < N; i++) {
    const b = rb.bins[binOf(p[i])];
    wbv += (p[i] - b.meanForecast) ** 2;
    wbc += 2 * (p[i] - b.meanForecast) * (y[i] - b.observed);
  }
  rel /= N; res /= N; wbv /= N; wbc /= N;
  const unc = obar * (1 - obar);
  const brier = p.reduce((s, pi, i) => s + (pi - y[i]) ** 2, 0) / N;
  return { brier, reliability: rel, resolution: res, uncertainty: unc, withinBinVariance: wbv, withinBinCovariance: wbc,
    identityError: brier - (rel - res + unc + wbv - wbc), baseRate: obar, n: N, nBins: B, strategy };
}

/**
 * Skill score relative to a reference: 1 − S/S_ref (positive = better than reference; negatively oriented scores).
 * @param {number|null} score @param {number|null} ref @returns {number|null}
 */
export const skillScore = (score, ref) => (isNum(score) && isNum(ref) && ref !== 0 ? 1 - score / ref : null);

// ===================================================================== continuous: CRPS, PIT, intervals

/**
 * CRPS of a normal predictive distribution N(mu, sigma²) at observation y (closed form,
 * Gneiting et al. 2005, eq. 5): σ[ z(2Φ(z)−1) + 2φ(z) − 1/√π ], z=(y−μ)/σ. Same units as y; lower is better.
 * @param {number} mu @param {number} sigma @param {number} y @returns {number|null}
 */
export function crpsNormal(mu, sigma, y) {
  if (!isNum(mu) || !isNum(sigma) || !isNum(y) || sigma <= 0) return null;
  const z = (y - mu) / sigma;
  return sigma * (z * (2 * normCdf(z) - 1) + 2 * normPdf(z) - 1 / Math.sqrt(Math.PI));
}

/**
 * CRPS of an empirical (ensemble / sample) predictive distribution:
 *   CRPS = E|X − y| − ½ E|X − X'|  (G&R 2007 eq. 21; Hersbach 2000).
 * Uses the O(n log n) sorted-sample identity Σ_i (2i − n − 1) x_(i). `fair:true` uses the
 * n(n−1) denominator for the spread term (Ferro 2014), unbiased for the CRPS of the underlying distribution.
 * @param {number[]} samples @param {number} y @param {{fair?:boolean}} [opts] @returns {number|null}
 */
export function crpsEmpirical(samples, y, { fair = false } = {}) {
  if (!Array.isArray(samples) || !isNum(y)) return null;
  const x = samples.filter(isNum).sort((a, b) => a - b);
  const n = x.length;
  if (!n) return null;
  let e1 = 0, s = 0;
  for (let i = 0; i < n; i++) { e1 += Math.abs(x[i] - y); s += (2 * (i + 1) - n - 1) * x[i]; }
  e1 /= n;
  // Σ_i Σ_j |x_i − x_j| = 2 Σ_i (2i − n − 1) x_(i)
  const pairSum = 2 * s;
  if (fair) return n > 1 ? e1 - pairSum / (2 * n * (n - 1)) : e1;
  return e1 - pairSum / (2 * n * n);
}

/**
 * PIT value F(y) for a normal forecast. For integer-valued outcomes pass `discrete:true` to get the
 * non-randomized mid-PIT ½[F(y−½) + F(y+½)] (continuity correction; cf. Czado, Gneiting & Held 2009).
 * @param {number} mu @param {number} sigma @param {number} y @param {{discrete?:boolean}} [opts] @returns {number|null}
 */
export function pitNormal(mu, sigma, y, { discrete = false } = {}) {
  if (!isNum(mu) || !isNum(sigma) || !isNum(y) || sigma <= 0) return null;
  if (!discrete) return normCdf((y - mu) / sigma);
  return 0.5 * (normCdf((y - 0.5 - mu) / sigma) + normCdf((y + 0.5 - mu) / sigma));
}

/**
 * PIT histogram with a chi-square test of uniformity (Dawid 1984; Gneiting, Balabdaoui & Raftery 2007).
 * A U shape = underdispersed (too sharp), hump = overdispersed, slope = biased. The chi-square
 * p-value assumes independent PITs; treat it as descriptive when forecasts share information.
 * @param {number[]} pits values in [0,1] @param {{nBins?:number}} [opts]
 * @returns {{counts:number[], density:number[], n:number, chiSq:number|null, df:number, pValue:number|null, mean:number|null, variance:number|null, reason?:string}}
 */
export function pitHistogram(pits, { nBins = 10 } = {}) {
  const v = Array.isArray(pits) ? pits.filter((x) => isNum(x) && x >= 0 && x <= 1) : [];
  nBins = Math.max(2, Math.floor(nBins));
  const counts = new Array(nBins).fill(0);
  for (const x of v) counts[Math.min(nBins - 1, Math.floor(x * nBins))]++;
  const n = v.length;
  if (!n) return { counts, density: counts.slice(), n: 0, chiSq: null, df: nBins - 1, pValue: null, mean: null, variance: null, reason: 'no valid PIT values' };
  const e = n / nBins;
  const chiSq = counts.reduce((s, c) => s + (c - e) ** 2 / e, 0);
  const mean = v.reduce((s, x) => s + x, 0) / n;
  const variance = v.reduce((s, x) => s + (x - mean) ** 2, 0) / n; // uniform: 1/12 ≈ 0.0833
  return { counts, density: counts.map((c) => (c / n) * nBins), n, chiSq, df: nBins - 1, pValue: chiSqSf(chiSq, nBins - 1), mean, variance };
}

/**
 * Central prediction-interval coverage for normal forecasts at several nominal levels, with Wilson
 * intervals on the empirical coverage and the mean interval score (G&R 2007 §6.2, eq. 43):
 *   IS_α(l,u;y) = (u−l) + (2/α)(l−y)1{y<l} + (2/α)(y−u)1{y>u}.
 * @param {number[]} mus @param {number[]} sigmas @param {number[]} ys
 * @param {{levels?:number[]}} [opts]
 * @returns {{n:number, levels:Array<{nominal:number, covered:number, empirical:number|null, wilson:{lo:number,hi:number}|null, meanWidth:number|null, intervalScore:number|null}>, reason?:string}}
 */
export function intervalCoverage(mus, sigmas, ys, { levels = [0.5, 0.8, 0.9, 0.95] } = {}) {
  const rows = [];
  const n0 = Math.min(mus?.length ?? 0, sigmas?.length ?? 0, ys?.length ?? 0);
  for (let i = 0; i < n0; i++) if (isNum(mus[i]) && isNum(sigmas[i]) && sigmas[i] > 0 && isNum(ys[i])) rows.push([mus[i], sigmas[i], ys[i]]);
  const n = rows.length;
  const out = levels.map((L) => {
    const alpha = 1 - L, zq = normInv(1 - alpha / 2);
    if (!n || zq === null) return { nominal: L, covered: 0, empirical: null, wilson: null, meanWidth: null, intervalScore: null };
    let k = 0, w = 0, is = 0;
    for (const [m, s, y] of rows) {
      const lo = m - zq * s, hi = m + zq * s;
      if (y >= lo && y <= hi) k++;
      w += hi - lo;
      is += (hi - lo) + (y < lo ? (2 / alpha) * (lo - y) : 0) + (y > hi ? (2 / alpha) * (y - hi) : 0);
    }
    const wi = wilsonInterval(k, n);
    return { nominal: L, covered: k, empirical: k / n, wilson: wi && { lo: wi.lo, hi: wi.hi }, meanWidth: w / n, intervalScore: is / n };
  });
  return n ? { n, levels: out } : { n: 0, levels: out, reason: 'no valid (mu, sigma, y) triples' };
}

// ===================================================================== recalibration

/**
 * Platt scaling, fitted by hand with Newton–Raphson + backtracking on the regularized targets of
 * Platt (1999) as corrected by Lin, Lin & Weng (2007):
 *   P(y=1|s) = σ(a·s + b), targets t₊=(N₊+1)/(N₊+2), t₋=1/(N₋+2).
 * By default the score s is logit(p) of the raw probability (so a=1,b=0 is the identity map).
 * @param {number[]} scores raw probabilities (input:'prob') or real-valued scores (input:'score')
 * @param {Array<0|1|boolean>} outcomes
 * @param {{input?:'prob'|'score', maxIter?:number, eps?:number, ridge?:number}} [opts]
 * @returns {{a:number|null, b:number|null, n:number, iterations?:number, converged?:boolean, input:string, reason?:string}}
 */
export function plattFit(scores, outcomes, { input = 'prob', maxIter = 100, eps = 1e-6, ridge = 1e-10 } = {}) {
  const xs = [], ys = [];
  const n0 = Math.min(scores?.length ?? 0, outcomes?.length ?? 0);
  for (let i = 0; i < n0; i++) {
    let yi = outcomes[i]; if (typeof yi === 'boolean') yi = yi ? 1 : 0;
    const si = scores[i];
    if (!isNum(si) || (yi !== 0 && yi !== 1)) continue;
    if (input === 'prob' && (si < 0 || si > 1)) continue;
    xs.push(input === 'prob' ? logit(clip(si, eps)) : si); ys.push(yi);
  }
  const n = xs.length;
  const nPos = ys.reduce((s, v) => s + v, 0), nNeg = n - nPos;
  if (n < 2 || nPos === 0 || nNeg === 0) return { a: null, b: null, n, input, reason: 'need ≥2 points with both classes' };
  const tPos = (nPos + 1) / (nPos + 2), tNeg = 1 / (nNeg + 2);
  const t = ys.map((v) => (v ? tPos : tNeg));
  const nll = (a, b) => { let f = 0; for (let i = 0; i < n; i++) { const z = a * xs[i] + b; // stable log(1+e^z)
    const l1p = z > 0 ? z + Math.log1p(Math.exp(-z)) : Math.log1p(Math.exp(z)); f += l1p - t[i] * z; } return f; };
  let a = input === 'prob' ? 1 : 0, b = input === 'prob' ? 0 : Math.log((nPos + 1) / (nNeg + 1));
  let f = nll(a, b), it = 0, converged = false;
  for (; it < maxIter; it++) {
    let g1 = 0, g2 = 0, h11 = ridge, h22 = ridge, h21 = 0;
    for (let i = 0; i < n; i++) {
      const pi = sigmoid(a * xs[i] + b), d = pi - t[i], w = pi * (1 - pi);
      g1 += xs[i] * d; g2 += d; h11 += xs[i] * xs[i] * w; h22 += w; h21 += xs[i] * w;
    }
    if (Math.abs(g1) < 1e-9 && Math.abs(g2) < 1e-9) { converged = true; break; }
    const det = h11 * h22 - h21 * h21;
    if (!(det > 0)) break;
    const da = -(h22 * g1 - h21 * g2) / det, db = -(-h21 * g1 + h11 * g2) / det;
    let step = 1, fNew;
    while (step > 1e-10) { fNew = nll(a + step * da, b + step * db); if (fNew <= f + 1e-4 * step * (g1 * da + g2 * db)) break; step /= 2; }
    if (step <= 1e-10) { converged = true; break; }
    a += step * da; b += step * db;
    if (Math.abs(f - fNew) < 1e-12 * Math.max(1, Math.abs(f))) { f = fNew; converged = true; break; }
    f = fNew;
  }
  return { a, b, n, iterations: it, converged, input };
}

/**
 * Apply a Platt model. @param {{a:number|null,b:number|null,input?:string}} model @param {number} x
 * @param {{eps?:number}} [opts] @returns {number|null}
 */
export function plattApply(model, x, { eps = 1e-6 } = {}) {
  if (!model || !isNum(model.a) || !isNum(model.b) || !isNum(x)) return null;
  const s = model.input === 'score' ? x : logit(clip(x, eps));
  return sigmoid(model.a * s + model.b);
}

/**
 * Isotonic regression by the pool-adjacent-violators algorithm (Ayer et al. 1955; Barlow et al. 1972),
 * written by hand, weighted, non-decreasing. Used as a non-parametric recalibration map
 * (Zadrozny & Elkan 2002). Ties in x are pooled first so the map is a function of x.
 * @param {number[]} xs raw forecasts @param {number[]} ys targets (0/1 for calibration) @param {number[]} [weights]
 * @returns {{x:number[], y:number[], blocks:Array<{xMin:number,xMax:number,y:number,w:number}>, n:number, reason?:string}}
 */
export function isotonicFit(xs, ys, weights) {
  const pts = [];
  const n0 = Math.min(xs?.length ?? 0, ys?.length ?? 0);
  for (let i = 0; i < n0; i++) {
    let yi = ys[i]; if (typeof yi === 'boolean') yi = yi ? 1 : 0;
    const wi = weights ? weights[i] : 1;
    if (isNum(xs[i]) && isNum(yi) && isNum(wi) && wi > 0) pts.push([xs[i], yi, wi]);
  }
  if (!pts.length) return { x: [], y: [], blocks: [], n: 0, reason: 'no valid points' };
  pts.sort((a, b) => a[0] - b[0]);
  // pool exact ties in x
  const base = [];
  for (const [x, y, w] of pts) {
    const last = base[base.length - 1];
    if (last && last.xMax === x) { last.y = (last.y * last.w + y * w) / (last.w + w); last.w += w; }
    else base.push({ xMin: x, xMax: x, y, w });
  }
  // PAV with a stack
  const st = [];
  for (const b of base) {
    st.push({ ...b });
    while (st.length > 1 && st[st.length - 2].y > st[st.length - 1].y) {
      const r = st.pop(), l = st.pop();
      st.push({ xMin: l.xMin, xMax: r.xMax, y: (l.y * l.w + r.y * r.w) / (l.w + r.w), w: l.w + r.w });
    }
  }
  // knots: both ends of each block (gives a monotone piecewise-linear interpolant between blocks)
  const kx = [], ky = [];
  for (const b of st) { kx.push(b.xMin); ky.push(b.y); if (b.xMax > b.xMin) { kx.push(b.xMax); ky.push(b.y); } }
  return { x: kx, y: ky, blocks: st, n: pts.length };
}

/**
 * Evaluate an isotonic map at x: linear interpolation between knots, constant beyond the ends.
 * @param {{x:number[], y:number[]}} model @param {number} x @param {{clipEps?:number}} [opts] @returns {number|null}
 */
export function isotonicApply(model, x, { clipEps = 0 } = {}) {
  if (!model || !model.x?.length || !isNum(x)) return null;
  const X = model.x, Y = model.y;
  let v;
  if (x <= X[0]) v = Y[0];
  else if (x >= X[X.length - 1]) v = Y[Y.length - 1];
  else {
    let lo = 0, hi = X.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (X[m] <= x) lo = m; else hi = m; }
    v = X[hi] === X[lo] ? Y[hi] : Y[lo] + ((Y[hi] - Y[lo]) * (x - X[lo])) / (X[hi] - X[lo]);
  }
  return clipEps > 0 ? clip(v, clipEps) : v;
}

// ===================================================================== forecast comparison

/**
 * Diebold–Mariano test of equal predictive accuracy (Diebold & Mariano 1995) with the
 * Harvey–Leybourne–Newbold (1997) small-sample correction and Student-t(n−1) reference.
 * d_t = lossA_t − lossB_t; negative mean ⇒ A has lower loss. Long-run variance uses
 * autocovariances up to lag h−1 (rectangular, as in DM's h-step setting) unless `maxLag`
 * is given, in which case Bartlett (Newey–West 1987) weights are used.
 * @param {number[]} lossA @param {number[]} lossB
 * @param {{h?:number, maxLag?:number, hln?:boolean}} [opts]
 * @returns {{stat:number|null, pValue:number|null, meanDiff:number|null, n:number, better:'A'|'B'|'tie'|null, h:number, method:string, reason?:string}}
 */
export function dieboldMariano(lossA, lossB, { h = 1, maxLag, hln = true } = {}) {
  const d = [];
  const n0 = Math.min(lossA?.length ?? 0, lossB?.length ?? 0);
  for (let i = 0; i < n0; i++) if (isNum(lossA[i]) && isNum(lossB[i])) d.push(lossA[i] - lossB[i]);
  const n = d.length;
  const method = hln ? 'DM with HLN correction, t(n-1)' : 'DM, asymptotic N(0,1)';
  if (n < 3) return { stat: null, pValue: null, meanDiff: null, n, better: null, h, method, reason: 'need ≥3 paired losses' };
  const mean = d.reduce((s, v) => s + v, 0) / n;
  const gamma = (k) => { let s = 0; for (let t = k; t < n; t++) s += (d[t] - mean) * (d[t - k] - mean); return s / n; };
  let lrv = gamma(0);
  if (isNum(maxLag) && maxLag > 0) for (let k = 1; k <= Math.min(maxLag, n - 1); k++) lrv += 2 * (1 - k / (maxLag + 1)) * gamma(k);
  else for (let k = 1; k < Math.min(h, n); k++) lrv += 2 * gamma(k);
  if (!(lrv > 0)) return { stat: null, pValue: null, meanDiff: mean, n, better: mean === 0 ? 'tie' : null, h, method, reason: 'non-positive long-run variance (identical losses?)' };
  let stat = mean / Math.sqrt(lrv / n);
  let pValue;
  if (hln) {
    stat *= Math.sqrt((n + 1 - 2 * h + (h * (h - 1)) / n) / n);
    pValue = 2 * (1 - tCdf(Math.abs(stat), n - 1));
  } else pValue = 2 * (1 - normCdf(Math.abs(stat)));
  return { stat, pValue, meanDiff: mean, n, better: mean < 0 ? 'A' : mean > 0 ? 'B' : 'tie', h, method };
}

/**
 * One-call summary for a binary probability forecast.
 * @param {number[]} probs @param {Array<0|1|boolean>} outcomes
 * @param {{nBins?:number, strategy?:'uniform'|'quantile'}} [opts]
 * @returns {object}
 */
export function evaluateBinary(probs, outcomes, { nBins = 10, strategy = 'uniform' } = {}) {
  const { p, y, dropped, reason } = cleanBinary(probs, outcomes);
  if (!p.length) return { n: 0, reason };
  const base = y.reduce((s, v) => s + v, 0) / y.length;
  const ll = logLoss(p, y).value, bs = brierScore(p, y).value;
  const climLL = logLoss(p.map(() => base), y).value, climBS = base * (1 - base);
  return {
    n: p.length, dropped, baseRate: base,
    logLoss: ll, brier: bs,
    brierSkillVsClimatology: skillScore(bs, climBS), logLossSkillVsClimatology: skillScore(ll, climLL),
    accuracy: p.reduce((s, pi, i) => s + ((pi > 0.5 ? 1 : pi < 0.5 ? 0 : 0.5) === y[i] ? 1 : 0), 0) / p.length,
    meanForecast: p.reduce((s, v) => s + v, 0) / p.length,
    decomposition: brierDecomposition(p, y, { nBins, strategy }),
    calibration: calibrationError(p, y, { nBins, strategy }),
    reliability: reliabilityBins(p, y, { nBins, strategy }).bins,
    note: 'climatology reference uses the in-sample base rate (an oracle); the out-of-sample climatology forecaster is reported separately where available',
  };
}

// ===================================================================== season baseline (rolling, out-of-sample)

/**
 * Rebuild unique completed games from daily.json team schedules (deduplicated by date|home|away).
 * Only teams present in `daily.teams` have schedules, so games between two untracked teams are absent.
 * @param {{teams?:Record<string,{schedule?:Array<{date:string,home:boolean,oppAbbr:string,pts:number,opp:number,venueTeam?:string}>}>}} daily
 * @returns {{games:Array<{id:string,date:string,home:string,away:string,homePts:number,awayPts:number,margin:number,bothTracked:boolean}>, tracked:string[], conflicts:number, reason?:string}}
 */
export function reconstructGames(daily) {
  const teams = daily && daily.teams && typeof daily.teams === 'object' ? daily.teams : null;
  if (!teams) return { games: [], tracked: [], conflicts: 0, reason: 'daily.teams missing' };
  const tracked = Object.keys(teams);
  const map = new Map(); let conflicts = 0;
  for (const ab of tracked) {
    for (const g of teams[ab]?.schedule ?? []) {
      if (!g || typeof g.date !== 'string' || !g.oppAbbr || !isNum(g.pts) || !isNum(g.opp)) continue;
      const home = g.home ? ab : g.oppAbbr, away = g.home ? g.oppAbbr : ab;
      const hp = g.home ? g.pts : g.opp, ap = g.home ? g.opp : g.pts;
      const id = `${g.date}|${home}|${away}`;
      const prev = map.get(id);
      if (prev) { if (prev.homePts !== hp || prev.awayPts !== ap) conflicts++; continue; }
      map.set(id, { id, date: g.date, home, away, homePts: hp, awayPts: ap, margin: hp - ap,
        bothTracked: tracked.includes(home) && tracked.includes(away) });
    }
  }
  const games = [...map.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id < b.id ? -1 : 1));
  return { games, tracked, conflicts };
}

/** Defaults for the baseline. Each is sourced or labelled UNVERIFIED in docs/research/calibration.md. */
export const BASELINE_DEFAULTS = Object.freeze({
  hca: 2.0,          // points; recent-era league HCA ~1.7–2.1 (secondary sources cited in the doc)
  sigmaPrior: 13.69, // points; single-game SD around a pre-game rating forecast (secondary source cited); UNVERIFIED for 2026-27
  sigmaPriorGames: 20, // pseudo-games weight of sigmaPrior when blending with realised residuals — UNVERIFIED prior
  shrinkGames: 0,    // k in rating = Σ adj.margin / (n + k); 0 = raw season MOV
  minGames: 3,       // both teams need ≥ minGames prior games for a forecast
});

/**
 * Rolling out-of-sample baseline: for each date, ratings use only games strictly before that date.
 *   rating_T = Σ_g (margin_T,g − HCA·s_T,g) / (n_T + k)   with s = +1 home, −1 away (HCA-neutralised MOV,
 *   a per-game point-differential proxy for net rating — no possession data in daily.json schedules)
 *   μ_home = HCA + rating_home − rating_away
 *   σ² = (k_σ·σ₀² + Σ past residual²) / (k_σ + m)   (past residuals of this same forecaster)
 *   P(home win) = Φ(μ/σ)
 * @param {Array<{id:string,date:string,home:string,away:string,margin:number,bothTracked?:boolean}>} games
 * @param {Partial<typeof BASELINE_DEFAULTS>} [opts]
 * @returns {{forecasts:Array<{id:string,date:string,home:string,away:string,mu:number,sigma:number,pHome:number,margin:number,homeWin:0|1,bothTracked:boolean,nHome:number,nAway:number}>, skipped:number, params:object}}
 */
export function rollingBaseline(games, opts = {}) {
  const P = { ...BASELINE_DEFAULTS, ...opts };
  const hist = new Map(); // team -> {sum, n}
  const forecasts = []; let skipped = 0, sumR2 = 0, m = 0;
  const list = Array.isArray(games) ? games.filter((g) => g && isNum(g.margin) && g.home && g.away && g.date) : [];
  let i = 0;
  while (i < list.length) {
    const date = list[i].date; let j = i;
    while (j < list.length && list[j].date === date) j++;
    const day = list.slice(i, j);
    const sigma = Math.sqrt((P.sigmaPriorGames * P.sigmaPrior ** 2 + sumR2) / (P.sigmaPriorGames + m));
    const dayF = [];
    for (const g of day) {
      const h = hist.get(g.home) ?? { sum: 0, n: 0 }, a = hist.get(g.away) ?? { sum: 0, n: 0 };
      if (h.n < P.minGames || a.n < P.minGames) { skipped++; continue; }
      const rH = h.sum / (h.n + P.shrinkGames), rA = a.sum / (a.n + P.shrinkGames);
      const mu = P.hca + rH - rA;
      const f = { id: g.id, date, home: g.home, away: g.away, mu, sigma, pHome: normCdf(mu / sigma), margin: g.margin,
        homeWin: g.margin > 0 ? 1 : 0, bothTracked: !!g.bothTracked, nHome: h.n, nAway: a.n };
      forecasts.push(f); dayF.push(f);
    }
    // update state only after the whole date is forecast (no same-day leakage)
    for (const f of dayF) { sumR2 += (f.margin - f.mu) ** 2; m++; }
    for (const g of day) {
      for (const [t, s] of [[g.home, 1], [g.away, -1]]) {
        const st = hist.get(t) ?? { sum: 0, n: 0 };
        st.sum += s * g.margin - P.hca; st.n++; hist.set(t, st);
      }
    }
    i = j;
  }
  return { forecasts, skipped, params: P };
}

/**
 * Expanding-window, out-of-sample recalibration: for each date, fit Platt and isotonic maps on all
 * earlier forecasts (only), then apply to that date. Dates before `minTrain` earlier forecasts keep the raw p.
 * @param {Array<{date:string,pHome:number,homeWin:0|1}>} forecasts sorted by date
 * @param {{minTrain?:number}} [opts]
 * @returns {{platt:number[], isotonic:number[], fitted:boolean[]}}
 */
export function rollingRecalibration(forecasts, { minTrain = 40 } = {}) {
  const platt = [], iso = [], fitted = [];
  let i = 0;
  while (i < forecasts.length) {
    let j = i; while (j < forecasts.length && forecasts[j].date === forecasts[i].date) j++;
    const train = forecasts.slice(0, i);
    const ok = train.length >= minTrain && train.some((f) => f.homeWin) && train.some((f) => !f.homeWin);
    const pm = ok ? plattFit(train.map((f) => f.pHome), train.map((f) => f.homeWin)) : null;
    const im = ok ? isotonicFit(train.map((f) => f.pHome), train.map((f) => f.homeWin)) : null;
    for (let k = i; k < j; k++) {
      const p = forecasts[k].pHome;
      platt.push(ok && pm.a !== null ? plattApply(pm, p) : p);
      iso.push(ok ? isotonicApply(im, p) : p);
      fitted.push(!!ok);
    }
    i = j;
  }
  return { platt, isotonic: iso, fitted };
}

const r6 = (x) => (isNum(x) ? Math.round(x * 1e6) / 1e6 : x);
function roundDeep(o) {
  if (Array.isArray(o)) return o.map(roundDeep);
  if (o && typeof o === 'object') { const r = {}; for (const [k, v] of Object.entries(o)) r[k] = roundDeep(v); return r; }
  return r6(o);
}

/**
 * Full baseline evaluation on a daily.json payload: reconstruct games, produce rolling out-of-sample
 * forecasts (raw MOV and shrunk MOV), score them, recalibrate them out-of-sample, and compare with
 * Diebold–Mariano tests. Deterministic; the output is what docs/research/calibration-baseline.json stores.
 * @param {object} daily daily.json
 * @param {{shrinkGames?:number, minTrain?:number, nBins?:number}} [opts]
 * @returns {object}
 */
export function runBaselineEvaluation(daily, { shrinkGames = 5, minTrain = 40, nBins = 10 } = {}) {
  const rec = reconstructGames(daily);
  if (!rec.games.length) return { ok: false, reason: rec.reason ?? 'no completed games' };
  const raw = rollingBaseline(rec.games, { shrinkGames: 0 });
  const shr = rollingBaseline(rec.games, { shrinkGames });
  const F = raw.forecasts;
  if (F.length < 10) return { ok: false, reason: `only ${F.length} forecastable games` };
  const S = new Map(shr.forecasts.map((f) => [f.id, f]));
  const y = F.map((f) => f.homeWin), pRaw = F.map((f) => f.pHome);
  const pShr = F.map((f) => S.get(f.id)?.pHome ?? null);

  // out-of-sample climatology: running home-win rate over all earlier games (Laplace-smoothed)
  const pClim = []; { let w = 0, n = 0, gi = 0; const G = rec.games;
    for (const f of F) { while (gi < G.length && G[gi].date < f.date) { w += G[gi].margin > 0 ? 1 : 0; n++; gi++; } pClim.push((w + 1) / (n + 2)); } }

  const recal = rollingRecalibration(F, { minTrain });
  const idxFit = recal.fitted.map((v, i) => (v ? i : -1)).filter((i) => i >= 0);
  const sub = (arr, idx) => idx.map((i) => arr[i]);

  const llPer = (p) => logLoss(p, y).perItem, bsPer = (p) => brierScore(p, y).perItem;
  const dm = (a, b, idx) => ({
    brier: dieboldMariano(sub(bsPer(a), idx), sub(bsPer(b), idx)),
    logLoss: dieboldMariano(sub(llPer(a), idx), sub(llPer(b), idx)),
  });
  const all = F.map((_, i) => i);

  // margin distribution
  const mus = F.map((f) => f.mu), sigs = F.map((f) => f.sigma), ms = F.map((f) => f.margin);
  const crpsN = F.map((f) => crpsNormal(f.mu, f.sigma, f.margin));
  // empirical alternative: μ + past residuals of this forecaster (only once ≥ 20 residuals exist)
  const crpsE = [], idxEmp = []; { const res = []; let i = 0;
    while (i < F.length) { let j = i; while (j < F.length && F[j].date === F[i].date) j++;
      for (let k = i; k < j; k++) if (res.length >= 20) { crpsE[k] = crpsEmpirical(res.map((r) => F[k].mu + r), F[k].margin, { fair: true }); idxEmp.push(k); }
      for (let k = i; k < j; k++) res.push(F[k].margin - F[k].mu);
      i = j; } }
  const pits = F.map((f) => pitNormal(f.mu, f.sigma, f.margin, { discrete: true }));
  const resid = F.map((f) => f.margin - f.mu);
  const meanRes = resid.reduce((s, v) => s + v, 0) / resid.length;
  const sdRes = Math.sqrt(resid.reduce((s, v) => s + (v - meanRes) ** 2, 0) / (resid.length - 1));
  const rmse = Math.sqrt(resid.reduce((s, v) => s + v * v, 0) / resid.length);
  const mae = resid.reduce((s, v) => s + Math.abs(v), 0) / resid.length;
  const homeMargin = rec.games.reduce((s, g) => s + g.margin, 0) / rec.games.length;

  const both = all.filter((i) => F[i].bothTracked);
  const out = {
    ok: true,
    module: 'calibration',
    label: 'UNBACKTESTED engine; this file evaluates only a simple season-MOV + HCA baseline, not engine v1',
    data: { source: 'tests/fixtures/live/daily.json', asOf: daily.date ?? null, season: daily.season ?? null,
      trackedTeams: rec.tracked, uniqueGames: rec.games.length, scheduleConflicts: rec.conflicts,
      gamesBothTracked: rec.games.filter((g) => g.bothTracked).length,
      firstDate: rec.games[0].date, lastDate: rec.games[rec.games.length - 1].date,
      forecastable: F.length, skippedColdStart: raw.skipped,
      observedHomeWinRate: rec.games.filter((g) => g.margin > 0).length / rec.games.length,
      observedMeanHomeMargin: homeMargin,
      caveat: 'Only 12 teams have schedules; ratings of the other 18 teams come only from games vs these 12 (selection bias, small n).' },
    model: { description: 'P(home win)=Φ(μ/σ), μ=HCA+rating_home−rating_away, rating=Σ(margin−HCA·side)/(n+k), σ from prior blended with past residuals; strictly rolling by date',
      params: raw.params, shrunkVariantShrinkGames: shrinkGames, recalibrationMinTrain: minTrain },
    binary: {
      raw: evaluateBinary(pRaw, y, { nBins }),
      rawQuantileBins: { calibration: calibrationError(pRaw, y, { nBins: 5, strategy: 'quantile' }),
        reliability: reliabilityBins(pRaw, y, { nBins: 5, strategy: 'quantile' }).bins },
      shrunk: evaluateBinary(pShr, y, { nBins }),
      climatologyOOS: evaluateBinary(pClim, y, { nBins }),
      bothTrackedSubset: evaluateBinary(sub(pRaw, both), sub(y, both), { nBins: 5 }),
    },
    recalibration: {
      nScored: idxFit.length,
      note: 'scored only on games after ≥minTrain earlier forecasts existed; maps refit each date on earlier forecasts only',
      rawOnSameGames: evaluateBinary(sub(pRaw, idxFit), sub(y, idxFit), { nBins: 5 }),
      platt: evaluateBinary(sub(recal.platt, idxFit), sub(y, idxFit), { nBins: 5 }),
      isotonic: evaluateBinary(sub(recal.isotonic, idxFit).map((p) => clip(p, 1e-3)), sub(y, idxFit), { nBins: 5 }),
      finalPlattFit: plattFit(pRaw, y),
    },
    margin: {
      n: F.length, meanResidual: meanRes, sdResidual: sdRes, rmse, mae,
      meanSigmaUsed: sigs.reduce((s, v) => s + v, 0) / sigs.length,
      crpsNormalMean: crpsN.reduce((s, v) => s + v, 0) / crpsN.length,
      crpsEmpiricalMean: idxEmp.length ? idxEmp.reduce((s, k) => s + crpsE[k], 0) / idxEmp.length : null,
      crpsNormalMeanOnEmpiricalSubset: idxEmp.length ? idxEmp.reduce((s, k) => s + crpsN[k], 0) / idxEmp.length : null,
      nEmpirical: idxEmp.length,
      pit: pitHistogram(pits, { nBins: 10 }),
      coverage: intervalCoverage(mus, sigs, ms),
    },
    dieboldMariano: {
      convention: 'A vs B; meanDiff = mean(loss_A − loss_B); negative ⇒ A better; HLN-corrected, t(n−1), h=1',
      rawVsShrunk: dm(pRaw, pShr, all),
      rawVsClimatologyOOS: dm(pRaw, pClim, all),
      plattVsRaw: dm(recal.platt, pRaw, idxFit),
      isotonicVsRaw: dm(recal.isotonic.map((p) => clip(p, 1e-3)), pRaw, idxFit),
      crpsNormalVsEmpirical: dieboldMariano(sub(crpsN, idxEmp), sub(crpsE, idxEmp)),
    },
  };
  return roundDeep(out);
}
