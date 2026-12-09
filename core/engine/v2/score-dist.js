// core/engine/v2/score-dist.js — calibrated joint distribution of final (home pts, away pts) for one NBA game.
//
// Model (see docs/research/score-dist.md for derivations and sources):
//   1. Regulation scores: (M, T) = (home − away, home + away) ~ bivariate normal with means from the engine/market,
//      SDs σM, σT scaled by sqrt(poss / refPoss), and correlation ρ (home orientation). Mapped to (H, A) and
//      discretised onto the integer lattice (2×2 Gauss–Legendre per unit cell, renormalised).
//   2. End-of-game "tie pull": a fraction κ of regulation mass at |M| ∈ {1,2,3} is moved to a tie (the trailing team
//      scores the tying basket, so the total rises by |M|). κ is solved, not hand-set, so that the league-average
//      tie rate matches an observed overtime rate (Vertize 2021-22..2025-26 ≈ 5.0 %).
//   3. Overtime: each tied lattice point is convolved with a 5-minute OT increment drawn from the same model with
//      Brownian time scaling (Stern 1994: variance ∝ elapsed time), repeated up to `maxOT` periods.
//   The result is an exact PMF over integer (home, away) final scores, from which every line probability
//   (half points, pushes, team totals, joint cover×over) and quantile is read without Monte-Carlo noise.
//
// Pure, deterministic, no dependencies beyond ../math.js. Never throws on data gaps: returns { ok:false, reason }.
// STATUS: engine is UNBACKTESTED. Nothing here is an "edge".
import { normCdf } from '../math.js';

/** @typedef {{h:number,a:number,p:number}} Cell */

export const SCORE_DIST_VERSION = '2.0.0-score-dist';

/**
 * Default parameters. Every number carries its source or an UNVERIFIED tag (see docs/research/score-dist.md §3).
 */
export const DEFAULTS = Object.freeze({
  // SD of (final margin − closing spread). nbabettingatlas.com (969 games, 2025-26, DraftKings close): mean abs miss
  // 11.1 → σ = 11.1·√(π/2) = 13.9 under normality; nebulainsights.net (6,341 games 2020-24): MAE ≈ 10.8 → 13.5.
  // Midpoint 13.7. Fixture residual check: see validateSeason().
  sdMargin: 13.7,
  // SD of (final total − closing total). nbabettingatlas.com 2025-26 mean abs miss 14.6 → 14.6·√(π/2) = 18.3.
  sdTotal: 18.3,
  // Correlation of margin and total residuals in HOME orientation. UNVERIFIED prior: 0 by home/away symmetry;
  // the fixture fit (validateSeason) is the settling test. A favourite-oriented ρ can be supplied as rhoFav.
  rho: 0.0,
  // Correlation in FAVOURITE orientation (favourite margin vs total). UNVERIFIED prior 0.0; practitioner claims
  // that "covers come with high scoring" (bettingonline.org) are unquantified. Settled by validateSeason().rhoFav
  // on ≥1 season of closing lines. Applied as ρ_home = sign(μM)·rhoFav·min(1,|μM|/3) when rho is not given.
  rhoFav: 0.0,
  // Reference possessions at which sdMargin/sdTotal apply. UNVERIFIED prior: v1 sim.js uses 99 (≈ league pace);
  // σ ∝ √poss follows from scoring being a sum of ~independent possessions (Winston 2018; Stern 1994 Brownian).
  refPoss: 99,
  // Observed share of regular-season games tied after 48 min. Vertize Sports (NBA.com team logs): 5.9 % 1996-2026,
  // 4.4-4.9 % in four of the last five seasons, 5.0 % over the last five. We target the last-five-season 5.0 %.
  otTarget: 0.050,
  // SD of closing spreads across a season, used only to average the tie rate over matchups when solving κ.
  // UNVERIFIED prior 6.5 pts (predictionengine.app 2018-26 band counts are consistent with ≈6-7); test: SD of
  // closing spreads in the backfill.
  spreadSd: 6.5,
  // Margins that feed the tie pull (|M| ≤ pullMax). Cheap Talk (Hinnosaar & Ely 2009, NBA 1997-2009): ties are
  // more frequent than 2-pt finishes and > 2× 1-pt finishes, i.e. mass is pulled from small margins.
  pullMax: 3,
  // Length of an OT period in minutes (NBA rule) and maximum OTs modelled (remainder split by win prob).
  otMinutes: 5,
  maxOT: 4,
  // Scoring rate in OT relative to regulation per minute. UNVERIFIED prior 1.0; test: OT points / OT minutes in backfill.
  otRate: 1.0,
});

const GL2 = [-0.5 / Math.sqrt(3), 0.5 / Math.sqrt(3)]; // 2-point Gauss–Legendre nodes on a unit cell (weights ¼)

/**
 * Pace multiplier for the SDs: σ(poss) = σ_ref · √(poss / refPoss).
 * @param {number|null|undefined} poss expected possessions per team
 * @param {number} [refPoss]
 * @returns {number} multiplier (1 when poss is missing)
 */
export function paceScale(poss, refPoss = DEFAULTS.refPoss) {
  if (!(poss > 0) || !(refPoss > 0)) return 1;
  return Math.sqrt(poss / refPoss);
}

/**
 * Covariance of (H, A) implied by (σM, σT, ρ) with M = H − A, T = H + A.
 * @returns {{sH:number,sA:number,r:number}}
 */
export function haMoments(sM, sT, rho) {
  const cMT = rho * sM * sT;
  const vH = (sT * sT + sM * sM + 2 * cMT) / 4, vA = (sT * sT + sM * sM - 2 * cMT) / 4, cHA = (sT * sT - sM * sM) / 4;
  return { sH: Math.sqrt(vH), sA: Math.sqrt(vA), r: cHA / Math.sqrt(vH * vA) };
}

// Discretised bivariate normal on the integer lattice; returns Map key `${h},${a}` → p, normalised.
function latticeBVN(mH, mA, sH, sA, r, span = 6) {
  const out = []; let z = 0;
  const h0 = Math.floor(mH - span * sH), h1 = Math.ceil(mH + span * sH);
  const a0 = Math.floor(mA - span * sA), a1 = Math.ceil(mA + span * sA);
  const q = 1 - r * r, norm = 1 / (2 * Math.PI * sH * sA * Math.sqrt(q));
  for (let h = h0; h <= h1; h++) for (let a = a0; a <= a1; a++) {
    let p = 0;
    for (const dx of GL2) for (const dy of GL2) {
      const x = (h + dx - mH) / sH, y = (a + dy - mA) / sA;
      p += Math.exp(-(x * x - 2 * r * x * y + y * y) / (2 * q));
    }
    p *= norm / 4;
    if (p > 1e-12) { out.push({ h, a, p }); z += p; }
  }
  for (const c of out) c.p /= z;
  return out;
}

// Regulation margin PMF P(M = m) for mean mu and sd s on integers (continuity-corrected normal).
function marginPmf(mu, s, m) { return normCdf((m + 0.5 - mu) / s) - normCdf((m - 0.5 - mu) / s); }

/**
 * Tie probability after applying pull κ for an expected margin mu: P0(0) + κ·Σ_{1≤|m|≤pullMax} P0(m).
 * @returns {number}
 */
export function tieProb(mu, sM, kappa, pullMax = DEFAULTS.pullMax) {
  let feed = 0;
  for (let k = 1; k <= pullMax; k++) feed += marginPmf(mu, sM, k) + marginPmf(mu, sM, -k);
  return marginPmf(mu, sM, 0) + kappa * feed;
}

/**
 * Solve the tie-pull κ so that the league-average regulation tie rate equals otTarget, averaging over expected
 * margins μ ~ N(hca, spreadSd²) with 21-point Gauss–Hermite-style trapezoid quadrature. Deterministic bisection.
 * @param {{sdMargin?:number, otTarget?:number, spreadSd?:number, hca?:number, pullMax?:number}} [o]
 * @returns {{kappa:number, baseTie:number, target:number, clamped:boolean}}
 */
export function calibrateTiePull(o = {}) {
  const sM = o.sdMargin ?? DEFAULTS.sdMargin, target = o.otTarget ?? DEFAULTS.otTarget;
  const sS = o.spreadSd ?? DEFAULTS.spreadSd, hca = o.hca ?? 2, pm = o.pullMax ?? DEFAULTS.pullMax;
  const nodes = []; let wz = 0;
  for (let i = -20; i <= 20; i++) { const x = i / 5; const w = Math.exp(-x * x / 2); nodes.push([hca + sS * x, w]); wz += w; }
  const avg = k => nodes.reduce((s, [mu, w]) => s + w * tieProb(mu, sM, k, pm), 0) / wz;
  const base = avg(0);
  if (base >= target) return { kappa: 0, baseTie: base, target, clamped: true };
  let lo = 0, hi = 1;
  if (avg(1) < target) return { kappa: 1, baseTie: base, target, clamped: true };
  for (let it = 0; it < 60; it++) { const mid = (lo + hi) / 2; if (avg(mid) < target) lo = mid; else hi = mid; }
  return { kappa: (lo + hi) / 2, baseTie: base, target, clamped: false };
}

// Apply the tie pull to a list of regulation cells (in place semantics: returns a new array).
function applyTiePull(cells, kappa, pullMax) {
  if (!(kappa > 0)) return cells;
  const add = new Map(), out = [];
  for (const c of cells) {
    const m = c.h - c.a, am = Math.abs(m);
    if (am >= 1 && am <= pullMax) {
      const moved = c.p * kappa;
      out.push({ h: c.h, a: c.a, p: c.p - moved });
      const t = Math.max(c.h, c.a);                 // trailing team scores the tying points: total rises by |m|
      const k = `${t},${t}`; add.set(k, (add.get(k) || 0) + moved);
    } else out.push({ ...c });
  }
  const idx = new Map(out.map((c, i) => [`${c.h},${c.a}`, i]));
  for (const [k, p] of add) { if (idx.has(k)) out[idx.get(k)].p += p; else { const [h, a] = k.split(',').map(Number); out.push({ h, a, p }); } }
  return out;
}

/**
 * Build the calibrated joint PMF of final (home, away) points.
 * @param {object} input
 * @param {number} [input.ptsH]  expected home points (regulation-equivalent, 48 min)
 * @param {number} [input.ptsA]  expected away points
 * @param {number} [input.margin] expected home margin (alternative to ptsH/ptsA, needs total)
 * @param {number} [input.total]  expected total
 * @param {number} [input.poss]   expected possessions (per team); scales SDs by √(poss/refPoss)
 * @param {object} [input.params] overrides of DEFAULTS (sdMargin, sdTotal, rho, rhoFav, refPoss, otTarget, ...)
 * @returns {{ok:true, cells:Cell[], params:object, reg:{pTie:number}, pOT:number, p2OT:number} | {ok:false, reason:string}}
 */
export function buildJoint(input = {}) {
  const P = { ...DEFAULTS, ...(input.params || {}) };
  let mM, mT;
  if (isFinite(input.ptsH) && isFinite(input.ptsA)) { mM = input.ptsH - input.ptsA; mT = input.ptsH + input.ptsA; }
  else if (isFinite(input.margin) && isFinite(input.total)) { mM = input.margin; mT = input.total; }
  else return { ok: false, reason: 'need ptsH+ptsA or margin+total' };
  if (!(mT > 40) || !(mT < 400)) return { ok: false, reason: `implausible expected total ${mT}` };
  if (!(P.sdMargin > 0) || !(P.sdTotal > 0)) return { ok: false, reason: 'non-positive SD parameter' };
  const scale = paceScale(input.poss, P.refPoss);
  const sM = P.sdMargin * scale;
  // sdTotal is measured on FINAL totals (OT included). OT is a separate mixture component adding
  // ≈ p(1−p)·(OT points)² + p·σ²_OT of variance, so back it out of the regulation σT (sdIncludesOT, default true).
  const fOT = P.otMinutes / 48, pO = P.otTarget;
  const otVar = P.sdIncludesOT === false ? 0 : pO * (1 - pO) * (mT * fOT * P.otRate) ** 2 + pO * (P.sdTotal * scale) ** 2 * fOT;
  const sT = Math.sqrt(Math.max((0.6 * P.sdTotal * scale) ** 2, (P.sdTotal * scale) ** 2 - otVar));
  let rho = input.params && isFinite(input.params.rho) ? input.params.rho
    : (P.rhoFav ? Math.sign(mM) * P.rhoFav * Math.min(1, Math.abs(mM) / 3) : P.rho);
  rho = Math.max(-0.9, Math.min(0.9, rho || 0));
  const kap = isFinite(P.kappa) ? { kappa: P.kappa, clamped: false } : calibrateTiePull({ sdMargin: sM, otTarget: P.otTarget, spreadSd: P.spreadSd, pullMax: P.pullMax });
  const { sH, sA, r } = haMoments(sM, sT, rho);
  const mH = (mT + mM) / 2, mA = (mT - mM) / 2;

  // 1–2. Regulation lattice + tie pull.
  let reg = applyTiePull(latticeBVN(mH, mA, sH, sA, r), kap.kappa, P.pullMax);

  // 3. Overtime increment lattice (5 min, Brownian scaling of the regulation SDs, same κ inside OT).
  const f = P.otMinutes / 48;
  const oM = mM * f, oT = mT * f * P.otRate, osM = sM * Math.sqrt(f), osT = sT * Math.sqrt(f);
  const om = haMoments(osM, osT, rho);
  const otCells = applyTiePull(latticeBVN((oT + oM) / 2, (oT - oM) / 2, om.sH, om.sA, om.r, 6), kap.kappa, P.pullMax);
  const otTie = otCells.filter(c => c.h === c.a).reduce((s, c) => s + c.p, 0);
  const otDecided = otCells.filter(c => c.h !== c.a);
  const otWin = otDecided.reduce((s, c) => s + (c.h > c.a ? c.p : 0), 0) / Math.max(1e-12, 1 - otTie);

  const acc = new Map();
  const put = (h, a, p) => { if (p <= 1e-13) return; const k = `${h},${a}`; acc.set(k, (acc.get(k) || 0) + p); };
  let pending = [];
  let pTieReg = 0;
  for (const c of reg) { if (c.h === c.a) { pending.push(c); pTieReg += c.p; } else put(c.h, c.a, c.p); }
  let p2OT = 0;
  for (let per = 1; per <= P.maxOT && pending.length; per++) {
    const next = new Map();
    for (const c of pending) for (const d of otCells) {
      const h = c.h + d.h, a = c.a + d.a, p = c.p * d.p;
      if (h === a) { const k = `${h},${a}`; next.set(k, (next.get(k) || 0) + p); } else put(h, a, p);
    }
    pending = [...next].map(([k, p]) => { const [h, a] = k.split(',').map(Number); return { h, a, p }; });
    if (per === 1) p2OT = pending.reduce((s, c) => s + c.p, 0);
  }
  // Residual after maxOT periods (~1e-5): settle by a 1-point decision weighted by OT win prob.
  for (const c of pending) { put(c.h + 1, c.a, c.p * otWin); put(c.h, c.a + 1, c.p * (1 - otWin)); }

  const cells = [...acc].map(([k, p]) => { const [h, a] = k.split(',').map(Number); return { h, a, p }; });
  const z = cells.reduce((s, c) => s + c.p, 0);
  for (const c of cells) c.p /= z;
  return {
    ok: true, cells,
    params: { ...P, sdMarginEff: sM, sdTotalEff: sT, rhoEff: rho, kappa: kap.kappa, kappaClamped: !!kap.clamped, paceScale: scale, meanMargin: mM, meanTotal: mT },
    reg: { pTie: pTieReg }, pOT: pTieReg, p2OT,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Line pricing. Convention (same as v1 sim.js / snapshot): spread `line` is the HOME line, home covers when
// (home − away) + line > 0, pushes when = 0. Totals: over when total > line.

/**
 * Exact spread result probabilities for the home side at `line` (e.g. −3.5, −3, +7).
 * @param {{cells:Cell[]}} J
 * @param {number} line home spread
 * @returns {{line:number, win:number, push:number, lose:number, pNoPush:number}|null}
 */
export function coverProb(J, line) {
  if (!J?.cells || !isFinite(line)) return null;
  let w = 0, ps = 0;
  for (const c of J.cells) { const x = c.h - c.a + line; if (x > 1e-9) w += c.p; else if (Math.abs(x) <= 1e-9) ps += c.p; }
  const l = Math.max(0, 1 - w - ps);
  return { line, win: w, push: ps, lose: l, pNoPush: w + l > 0 ? w / (w + l) : null };
}

/**
 * Exact over/under probabilities for the game total or a team total.
 * @param {{cells:Cell[]}} J
 * @param {number} line
 * @param {'game'|'home'|'away'} [side]
 * @returns {{line:number, side:string, over:number, push:number, under:number, pNoPush:number}|null}
 */
export function overProb(J, line, side = 'game') {
  if (!J?.cells || !isFinite(line)) return null;
  const v = side === 'home' ? c => c.h : side === 'away' ? c => c.a : c => c.h + c.a;
  let o = 0, ps = 0;
  for (const c of J.cells) { const x = v(c) - line; if (x > 1e-9) o += c.p; else if (Math.abs(x) <= 1e-9) ps += c.p; }
  const u = Math.max(0, 1 - o - ps);
  return { line, side, over: o, push: ps, under: u, pNoPush: o + u > 0 ? o / (o + u) : null };
}

/**
 * Joint spread × total quadrants (home covers & over, …) — the correlated "same-game" probabilities.
 * Pushes on either leg are reported separately.
 * @returns {{coverOver:number,coverUnder:number,loseOver:number,loseUnder:number,anyPush:number}|null}
 */
export function jointCoverOver(J, spreadLine, totalLine) {
  if (!J?.cells || !isFinite(spreadLine) || !isFinite(totalLine)) return null;
  const q = { coverOver: 0, coverUnder: 0, loseOver: 0, loseUnder: 0, anyPush: 0 };
  for (const c of J.cells) {
    const s = c.h - c.a + spreadLine, t = c.h + c.a - totalLine;
    if (Math.abs(s) <= 1e-9 || Math.abs(t) <= 1e-9) q.anyPush += c.p;
    else q[(s > 0 ? 'cover' : 'lose') + (t > 0 ? 'Over' : 'Under')] += c.p;
  }
  return q;
}

/** Marginal PMF of a statistic as a sorted array of [value, p]. */
export function marginal(J, stat = 'margin') {
  const f = { margin: c => c.h - c.a, total: c => c.h + c.a, home: c => c.h, away: c => c.a }[stat];
  if (!J?.cells || !f) return null;
  const m = new Map();
  for (const c of J.cells) { const k = f(c); m.set(k, (m.get(k) || 0) + c.p); }
  return [...m].sort((x, y) => x[0] - y[0]);
}

/**
 * Discrete quantiles (smallest integer x with CDF ≥ p) of margin, total, home and away points, plus mean and SD.
 * @param {{cells:Cell[]}} J
 * @param {number[]} [ps]
 */
export function quantileTable(J, ps = [0.05, 0.1, 0.25, 0.5, 0.75, 0.9, 0.95]) {
  if (!J?.cells) return null;
  const out = {};
  for (const stat of ['margin', 'total', 'home', 'away']) {
    const pmf = marginal(J, stat);
    let mean = 0, m2 = 0; for (const [x, p] of pmf) { mean += x * p; m2 += x * x * p; }
    const q = {}; let cum = 0, i = 0;
    for (const p of ps) { while (i < pmf.length && cum + pmf[i][1] < p - 1e-12) { cum += pmf[i][1]; i++; } q['p' + Math.round(p * 100)] = pmf[Math.min(i, pmf.length - 1)][0]; }
    out[stat] = { mean, sd: Math.sqrt(Math.max(0, m2 - mean * mean)), q };
  }
  return out;
}

/**
 * Key-number table: P(final |margin| = k) and P(home margin = ±k) for k = 1..kMax, plus a "half-point value"
 * (the push probability at each integer home spread −k and +k).
 */
export function keyNumbers(J, kMax = 12) {
  const pmf = marginal(J, 'margin'); if (!pmf) return null;
  const at = new Map(pmf);
  const rows = [];
  for (let k = 1; k <= kMax; k++) rows.push({ k, pAbs: (at.get(k) || 0) + (at.get(-k) || 0), pHomeBy: at.get(k) || 0, pAwayBy: at.get(-k) || 0 });
  return rows;
}

/**
 * Pearson correlation of margin and total under the PMF (includes OT and discreteness).
 */
export function marginTotalCorr(J) {
  let mm = 0, mt = 0, m2 = 0, t2 = 0, x = 0;
  for (const c of J.cells) { const m = c.h - c.a, t = c.h + c.a; mm += m * c.p; mt += t * c.p; m2 += m * m * c.p; t2 += t * t * c.p; x += m * t * c.p; }
  const sm = Math.sqrt(m2 - mm * mm), st = Math.sqrt(t2 - mt * mt);
  return sm > 0 && st > 0 ? (x - mm * mt) / (sm * st) : null;
}

/**
 * One-call summary for analyzeGame / snapshot: proposed `analysis.scoreDist` block.
 * @param {object} input same as buildJoint plus optional market lines
 * @param {number} [input.spreadLine] home spread (e.g. −3.5)
 * @param {number} [input.totalLine]
 * @param {number} [input.homeTotalLine]
 * @param {number} [input.awayTotalLine]
 * @param {number[]} [input.altSpreads] extra home spread lines for an alt-line ladder
 * @param {number[]} [input.altTotals]
 * @returns {object} { ok, version, params, wpHome, pOT, p2OT, cover, over, teamTotals, joint, ladder, quantiles, keyNumbers, corrMT } or { ok:false, reason }
 */
export function scoreDist(input = {}) {
  const J = buildJoint(input);
  if (!J.ok) return { ok: false, reason: J.reason, version: SCORE_DIST_VERSION };
  let wp = 0; for (const c of J.cells) if (c.h > c.a) wp += c.p;
  const Q = quantileTable(J);
  const spreadLine = isFinite(input.spreadLine) ? input.spreadLine : null;
  const totalLine = isFinite(input.totalLine) ? input.totalLine : null;
  const htl = isFinite(input.homeTotalLine) ? input.homeTotalLine : Math.round(Q.home.mean) + 0.5;
  const atl = isFinite(input.awayTotalLine) ? input.awayTotalLine : Math.round(Q.away.mean) + 0.5;
  const sp = spreadLine ?? -Math.round(J.params.meanMargin * 2) / 2, tl = totalLine ?? Math.round(J.params.meanTotal * 2) / 2;
  const altS = input.altSpreads || [-1, -0.5, 0, 0.5, 1].map(d => sp + d);
  const altT = input.altTotals || [-5, -2.5, 0, 2.5, 5].map(d => tl + d);
  const r4 = x => (x == null ? null : Math.round(x * 1e4) / 1e4);
  const rnd = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'number' ? r4(v) : v]));
  return {
    ok: true, version: SCORE_DIST_VERSION,
    params: {
      sdMargin: r4(J.params.sdMarginEff), sdTotal: r4(J.params.sdTotalEff), rho: r4(J.params.rhoEff), kappa: r4(J.params.kappa),
      paceScale: r4(J.params.paceScale), meanMargin: r4(J.params.meanMargin), meanTotal: r4(J.params.meanTotal), otTarget: J.params.otTarget,
    },
    wpHome: r4(wp), pOT: r4(J.pOT), p2OT: r4(J.p2OT),
    cover: spreadLine != null ? rnd(coverProb(J, spreadLine)) : null,
    over: totalLine != null ? rnd(overProb(J, totalLine)) : null,
    teamTotals: { home: rnd(overProb(J, htl, 'home')), away: rnd(overProb(J, atl, 'away')) },
    joint: rnd(jointCoverOver(J, sp, tl) || {}),
    ladder: { spreads: altS.map(l => rnd(coverProb(J, l))), totals: altT.map(l => rnd(overProb(J, l))) },
    quantiles: Object.fromEntries(Object.entries(Q).map(([k, v]) => [k, { mean: r4(v.mean), sd: r4(v.sd), q: v.q }])),
    keyNumbers: keyNumbers(J, 10).map(rnd),
    corrMT: r4(marginTotalCorr(J)),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Validation on reconstructed games (daily.json team schedules + player minute logs).

/**
 * Reconstruct unique completed games from daily.json team schedules; flags OT from summed player minutes
 * (240 regulation, +25 per OT — the NBA.com team-log method used by Vertize). OT is null when minutes are incomplete.
 * @param {object} daily daily.json
 * @returns {{date:string,home:string,away:string,hp:number,ap:number,ot:number|null}[]}
 */
export function reconstructGames(daily) {
  const teams = daily?.teams; if (!teams || typeof teams !== 'object') return [];
  const mins = new Map();
  for (const [ab, t] of Object.entries(teams)) for (const p of t.players || []) for (const l of p.log || []) {
    if (!isFinite(l.min)) continue; const k = `${ab}|${l.date}`; mins.set(k, (mins.get(k) || 0) + l.min);
  }
  const otOf = (ab, date) => {
    const m = mins.get(`${ab}|${date}`); if (!isFinite(m)) return null;
    const k = Math.round((m - 240) / 25);
    return k >= 0 && k <= 6 && Math.abs(m - 240 - 25 * k) <= 3 ? k : null;
  };
  const games = new Map();
  for (const [ab, t] of Object.entries(teams)) for (const s of t.schedule || []) {
    if (!isFinite(s.pts) || !isFinite(s.opp) || !s.oppAbbr) continue;
    const home = s.home ? ab : s.oppAbbr, away = s.home ? s.oppAbbr : ab;
    const key = `${s.date}|${home}|${away}`;
    const ot = otOf(ab, s.date);
    const g = games.get(key);
    if (g) { if (g.ot == null && ot != null) g.ot = ot; continue; }
    games.set(key, { date: s.date, home, away, hp: s.home ? s.pts : s.opp, ap: s.home ? s.opp : s.pts, ot });
  }
  return [...games.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

// Ridge least squares: solve (XᵀX + λI_teams) β = Xᵀy via Gaussian elimination. cols[0] is the intercept.
function ridge(rows, y, p, lambda) {
  const A = Array.from({ length: p }, () => new Float64Array(p)), b = new Float64Array(p);
  rows.forEach((r, i) => { for (const [j, v] of r) { b[j] += v * y[i]; for (const [k, w] of r) A[j][k] += v * w; } });
  for (let j = 1; j < p; j++) A[j][j] += lambda;
  for (let c = 0; c < p; c++) {
    let piv = c; for (let r = c + 1; r < p; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
    [A[c], A[piv]] = [A[piv], A[c]]; [b[c], b[piv]] = [b[piv], b[c]];
    if (Math.abs(A[c][c]) < 1e-12) continue;
    for (let r = 0; r < p; r++) if (r !== c) { const f = A[r][c] / A[c][c]; if (f) { for (let k = c; k < p; k++) A[r][k] -= f * A[c][k]; b[r] -= f * b[c]; } }
  }
  return Array.from(b, (v, j) => (Math.abs(A[j][j]) < 1e-12 ? 0 : v / A[j][j]));
}

const pearson = (x, y) => {
  const n = x.length; if (n < 3) return null;
  const mx = x.reduce((s, v) => s + v, 0) / n, my = y.reduce((s, v) => s + v, 0) / n;
  let sxy = 0, sxx = 0, syy = 0; for (let i = 0; i < n; i++) { sxy += (x[i] - mx) * (y[i] - my); sxx += (x[i] - mx) ** 2; syy += (y[i] - my) ** 2; }
  return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : null;
};
const sdOf = a => { const n = a.length; if (n < 2) return null; const m = a.reduce((s, v) => s + v, 0) / n; return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / (n - 1)); };

/**
 * Validate SDs, correlation, discreteness and OT on this season's reconstructed games. There are no historical
 * closing lines in the fixtures, so the "expected" margin/total is a ridge ratings fit (margin = hca + r_h − r_a;
 * total = μ + t_h + t_a), with leave-one-out-style degrees-of-freedom correction and a strictly walk-forward variant
 * (each game predicted only from earlier games). Both are proxies for the closing line, not the line itself.
 * @param {object} daily daily.json
 * @param {{lambda?:number, minPrior?:number}} [o]
 */
export function validateSeason(daily, o = {}) {
  const games = reconstructGames(daily);
  if (games.length < 30) return { ok: false, reason: `only ${games.length} reconstructed games`, n: games.length };
  const lambda = o.lambda ?? 2, minPrior = o.minPrior ?? 4;
  const teams = [...new Set(games.flatMap(g => [g.home, g.away]))]; const ix = new Map(teams.map((t, i) => [t, i + 1]));
  const p = teams.length + 1;
  const M = games.map(g => g.hp - g.ap), T = games.map(g => g.hp + g.ap);
  const rowsM = games.map(g => [[0, 1], [ix.get(g.home), 1], [ix.get(g.away), -1]]);
  const rowsT = games.map(g => [[0, 1], [ix.get(g.home), 1], [ix.get(g.away), 1]]);
  const bM = ridge(rowsM, M, p, lambda), bT = ridge(rowsT, T, p, lambda);
  const pred = (b, r) => r.reduce((s, [j, v]) => s + b[j] * v, 0);
  const rM = M.map((y, i) => y - pred(bM, rowsM[i])), rT = T.map((y, i) => y - pred(bT, rowsT[i]));
  const dfc = Math.sqrt(games.length / Math.max(1, games.length - p)); // in-sample df correction

  // Walk-forward: refit on games strictly before each date; score games whose teams both have ≥ minPrior priors.
  const wf = { m: [], t: [], fav: [], pm: [] };
  const dates = [...new Set(games.map(g => g.date))];
  for (const d of dates) {
    const past = games.filter(g => g.date < d); if (past.length < 40) continue;
    const cnt = new Map(); for (const g of past) { cnt.set(g.home, (cnt.get(g.home) || 0) + 1); cnt.set(g.away, (cnt.get(g.away) || 0) + 1); }
    const pM = ridge(past.map(g => [[0, 1], [ix.get(g.home), 1], [ix.get(g.away), -1]]), past.map(g => g.hp - g.ap), p, lambda);
    const pT = ridge(past.map(g => [[0, 1], [ix.get(g.home), 1], [ix.get(g.away), 1]]), past.map(g => g.hp + g.ap), p, lambda);
    for (const g of games.filter(x => x.date === d)) {
      if ((cnt.get(g.home) || 0) < minPrior || (cnt.get(g.away) || 0) < minPrior) continue;
      const em = pM[0] + pM[ix.get(g.home)] - pM[ix.get(g.away)], et = pT[0] + pT[ix.get(g.home)] + pT[ix.get(g.away)];
      const rm = g.hp - g.ap - em, rt = g.hp + g.ap - et;
      wf.m.push(rm); wf.t.push(rt); wf.pm.push(em); wf.fav.push(em >= 0 ? rm : -rm);
    }
  }

  const absM = M.map(Math.abs); const key = {};
  for (let k = 1; k <= 10; k++) key[k] = absM.filter(x => x === k).length / games.length;
  const otKnown = games.filter(g => g.ot != null);
  return {
    ok: true, n: games.length, teams: teams.length, dateRange: [games[0].date, games[games.length - 1].date],
    raw: { meanMargin: M.reduce((s, v) => s + v, 0) / M.length, sdMargin: sdOf(M), meanTotal: T.reduce((s, v) => s + v, 0) / T.length, sdTotal: sdOf(T), corrMT: pearson(M, T) },
    fit: { hca: bM[0], sdMarginResid: sdOf(rM) * dfc, sdTotalResid: sdOf(rT) * dfc, corrResid: pearson(rM, rT), corrResidFav: pearson(rM.map((r, i) => (M[i] - r >= 0 ? r : -r)), rT), params: p, lambda },
    walkForward: { n: wf.m.length, sdMarginResid: sdOf(wf.m), sdTotalResid: sdOf(wf.t), corrResid: pearson(wf.m, wf.t), corrResidFav: pearson(wf.fav, wf.t), maeMargin: wf.m.length ? wf.m.reduce((s, v) => s + Math.abs(v), 0) / wf.m.length : null, maeTotal: wf.t.length ? wf.t.reduce((s, v) => s + Math.abs(v), 0) / wf.t.length : null },
    keyNumbers: key,
    ot: { known: otKnown.length, games: otKnown.filter(g => g.ot > 0).length, rate: otKnown.length ? otKnown.filter(g => g.ot > 0).length / otKnown.length : null },
  };
}
