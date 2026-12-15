// Goggle$ model: pure functions shared by the phone app and the Node tests. No network, no DOM.
// Probabilities here are research estimates. The final number always leans on the market (see blend()).

export const STATS = ['pts', 'reb', 'ast', 'fg3m', 'pra', 'pr', 'pa', 'ra', 'stl', 'blk', 'tov', 'stlblk'];
export const STAT_LABEL = { pts: 'Points', reb: 'Rebounds', ast: 'Assists', fg3m: '3-Pointers', pra: 'Pts+Reb+Ast', pr: 'Pts+Reb', pa: 'Pts+Ast', ra: 'Reb+Ast', stl: 'Steals', blk: 'Blocks', tov: 'Turnovers', stlblk: 'Steals+Blocks' };
// Negative-binomial dispersion per stat (var = mu + mu^2/k). Best log score on the 2026-12-12 graded slate
// (test/calibrate.mjs): pts 6, reb 10, ast 6, fg3m 9, pra 9; values below are lightly shrunk toward those.
export const DISPERSION = { pts: 7, reb: 11, ast: 9, fg3m: 12, pra: 10, pr: 9, pa: 9, ra: 10, stl: 8, blk: 5, tov: 15, stlblk: 8 }; // stl/blk/tov: priors, not yet fitted on graded slates // one slate (n=156 per stat), shrunk toward wider
// Weight on the model when blending with the de-vigged market, in logit space. The repo's own record says the
// model alone is worse than the market (pick ledger log loss 0.792 vs 0.707, BLACKBOX 0.846 vs 0.687), so the
// market carries most of the weight. Raised only when graded picks show the model adds information.
export const MODEL_WEIGHT = 0.35;
export const MINUTES_WIDEN = 1.35; // the snapshot's minute bands were too narrow on graded slates

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
export const logit = (p) => Math.log(clamp(p, 1e-6, 1 - 1e-6) / (1 - clamp(p, 1e-6, 1 - 1e-6)));
export const sigmoid = (z) => 1 / (1 + Math.exp(-z));

// ---------- prices ----------
export function americanToDecimal(a) {
  const x = Number(String(a).replace('+', ''));
  if (!Number.isFinite(x) || x === 0) return null;
  return x > 0 ? 1 + x / 100 : 1 + 100 / -x;
}
export function toDecimal(price) {
  if (price == null) return null;
  if (typeof price === 'object') return toDecimal(price.decimal ?? price.american);
  const s = String(price).trim();
  if (/^[+-]\d+$/.test(s) || (Math.abs(Number(s)) >= 100 && /^-?\d+(\.\d+)?$/.test(s))) return americanToDecimal(s);
  const d = Number(s);
  return Number.isFinite(d) && d > 1 ? d : null;
}
export const decimalToAmerican = (d) => (d >= 2 ? '+' + Math.round((d - 1) * 100) : String(Math.round(-100 / (d - 1))));

// Power de-vig: find k with p1^k + p2^k = 1. Returns fair [p1, p2] and the book margin.
export function devigPower(d1, d2) {
  const p1 = 1 / d1, p2 = 1 / d2, over = p1 + p2;
  if (!(p1 > 0 && p2 > 0)) return null;
  let lo = 0.5, hi = 3, k = 1;
  for (let i = 0; i < 60; i++) { k = (lo + hi) / 2; const s = p1 ** k + p2 ** k; if (s > 1) lo = k; else hi = k; }
  return { p1: p1 ** k, p2: p2 ** k, k, margin: over - 1 };
}

// ---------- distributions ----------
// P(X = n) for negative binomial with mean mu and dispersion r (r -> inf is Poisson).
export function nbPmfArray(mu, r, nMax) {
  const out = new Float64Array(nMax + 1);
  if (!(mu > 0)) { out[0] = 1; return out; }
  if (!Number.isFinite(r) || r > 1e6) { // Poisson
    let p = Math.exp(-mu); out[0] = p;
    for (let n = 1; n <= nMax; n++) { p *= mu / n; out[n] = p; }
    return out;
  }
  const q = r / (r + mu); // success prob
  let p = Math.exp(r * Math.log(q)); out[0] = p;
  for (let n = 1; n <= nMax; n++) { p *= ((n - 1 + r) / n) * (1 - q); out[n] = p; }
  return out;
}
const SQ = [-1.6448, -1.0364, -0.5244, 0, 0.5244, 1.0364, 1.6448]; // 7-point minutes grid (quantiles 5..95)
const SW = [0.1, 0.15, 0.15, 0.2, 0.15, 0.15, 0.1];
// Distribution of a stat for a player who plays: a mixture over minutes of NB(rate * minutes).
export function statPmf({ mean, minMean, minSd, stat, nMax }) {
  const r = DISPERSION[stat] ?? 12;
  nMax = nMax ?? Math.max(20, Math.ceil(mean * 3 + 15));
  const out = new Float64Array(nMax + 1);
  if (!(mean > 0)) { out[0] = 1; return out; }
  if (!(minMean > 0) || !(minSd > 0)) return nbPmfArray(mean, r, nMax);
  const rate = mean / minMean;
  let wsum = 0;
  for (let i = 0; i < SQ.length; i++) {
    const m = clamp(minMean + SQ[i] * minSd, 1, 48);
    const pm = nbPmfArray(rate * m, r, nMax);
    for (let n = 0; n <= nMax; n++) out[n] += SW[i] * pm[n];
    wsum += SW[i];
  }
  for (let n = 0; n <= nMax; n++) out[n] /= wsum;
  return out;
}
export function probOver(pmf, line) { // P(X > line); a whole-number line counts a tie as push (excluded)
  let over = 0, push = 0;
  for (let n = 0; n < pmf.length; n++) { if (n > line) over += pmf[n]; else if (n === line) push += pmf[n]; }
  const decided = 1 - push;
  return decided > 0 ? over / decided : 0.5;
}
export function quantile(pmf, q) { let c = 0; for (let n = 0; n < pmf.length; n++) { c += pmf[n]; if (c >= q) return n; } return pmf.length - 1; }

// Projection for a stat from the Hoop Goggles snapshot player record.
export const RATE_ONLY = { stl: ['STL'], blk: ['BLK'], tov: ['TOV'], stlblk: ['STL', 'BLK'] };
export function projectionFor(player, stat) {
  const P = player?.proj; if (!P) return null;
  const m = player.min || {};
  const minMean = Number(m.mean) || null;
  const minSd = minMean ? Math.max(1.5, ((Number(m.p90) - Number(m.p10)) / 2.563 || 3) * MINUTES_WIDEN) : null;
  // Steals, blocks and turnovers have no engine projection: per-36 rate (engine, shrunk) x projected minutes.
  if (RATE_ONLY[stat]) {
    const per36 = player.v2?.rates?.per36; if (!per36 || !minMean) return null;
    const r = RATE_ONLY[stat].reduce((s, k) => s + (Number(per36[k]) || 0), 0);
    return { mean: (r * minMean) / 36, minMean, minSd, rateOnly: true };
  }
  const get = (s) => P[s]?.mean;
  const mean = stat === 'pr' ? (get('pts') ?? NaN) + (get('reb') ?? NaN)
    : stat === 'pa' ? (get('pts') ?? NaN) + (get('ast') ?? NaN)
    : stat === 'ra' ? (get('reb') ?? NaN) + (get('ast') ?? NaN) : get(stat);
  if (!Number.isFinite(mean)) return null;
  return { mean, minMean, minSd };
}

// In-game: what is left to come, from the live box line. cur = { stat value so far, minutes played, fouls }.
export function liveRemaining({ mean, minMean, minSd }, { cur, minPlayed, fouls = 0, period = 1, clockSec = 720, margin = 0 }) {
  const elapsedGame = Math.min(48, (period - 1) * 12 + (12 - clockSec / 60));
  const gameLeft = Math.max(0, 48 - elapsedGame);
  let expTotal = minMean || 30;
  const shareLeft = gameLeft / 48;
  let minLeft = Math.max(0, Math.min(gameLeft, expTotal - minPlayed, expTotal * shareLeft * 1.15));
  if (Math.abs(margin) >= 20 && elapsedGame >= 30) minLeft *= 0.55; // blowout: starters sit
  if (fouls >= 5) minLeft *= 0.6; else if (fouls >= 4 && elapsedGame < 36) minLeft *= 0.8;
  const rate = minMean ? mean / minMean : 0;
  return { mean: rate * minLeft, minMean: minLeft, minSd: Math.max(0.5, minSd * Math.sqrt(shareLeft || 0.01)), minLeft, already: cur };
}

// ---------- market blend ----------
export function blend(pModel, pMarket, w = MODEL_WEIGHT) {
  if (pMarket == null) return pModel;
  return sigmoid(w * logit(pModel) + (1 - w) * logit(pMarket));
}

// ---------- ladders (ESPN "Milestones", one-sided "N+ X" prices) ----------
// points: [{ over: L (as an over line, e.g. 19.5 for "20+"), dec }]. Returns P(X > L) fair estimate using the
// main pair's de-vig exponent, or by logit interpolation between rungs.
export function ladderProb(rungs, L, k = 1.05) {
  const pts = rungs.filter((r) => r.dec > 1).map((r) => ({ x: r.over, z: logit((1 / r.dec) ** k) })).sort((a, b) => a.x - b.x);
  if (!pts.length) return null;
  const hit = pts.find((p) => Math.abs(p.x - L) < 1e-9); if (hit) return { p: sigmoid(hit.z), exact: true };
  if (pts.length < 2) return null;
  let a = pts[0], b = pts[1];
  for (let i = 0; i < pts.length - 1; i++) { if (pts[i].x <= L && pts[i + 1].x >= L) { a = pts[i]; b = pts[i + 1]; break; } if (pts[i + 1].x < L) { a = pts[i]; b = pts[i + 1]; } }
  if (L > pts[pts.length - 1].x) { a = pts[pts.length - 2]; b = pts[pts.length - 1]; }
  const t = (L - a.x) / (b.x - a.x || 1);
  return { p: sigmoid(a.z + t * (b.z - a.z)), exact: false };
}

// The market's implied mean: fit the NB mean that matches the fair over chance at the main line (and ladder).
export function impliedMean(stat, points /* [{L, p}] */, minMean, minSd) {
  if (!points.length) return null;
  let lo = 0.1, hi = 90;
  const err = (mu) => { let e = 0; for (const { L, p } of points) { const pm = statPmf({ mean: mu, minMean, minSd, stat }); e += probOver(pm, L) - p; } return e; };
  for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (err(mid) < 0) lo = mid; else hi = mid; }
  return (lo + hi) / 2;
}

// ---------- confidence ----------
export const WORDS = [[80, 'Elite'], [65, 'Strong'], [50, 'Solid'], [35, 'Lean'], [20, 'Thin'], [0, 'Pass']];
export const wordFor = (s) => WORDS.find(([t]) => s >= t)[1];
// edge: blended prob minus fair market prob on the chosen side. q: quality multiplier from risk flags (0..1.2).
export function confidenceScore(edge, q) {
  const e = Math.max(0, edge) * q;
  return Math.round(100 * (1 - Math.exp(-e / 0.045)));
}
