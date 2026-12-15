// The backtest model (design F1 in docs/backtest-2026-12-15): the only design whose held-out ROI was positive
// (+6.5% on 102 picks, Nov 24 - Dec 14, range -13% to +27%, not proven). Pure: the feed passes each player's
// games this season, strictly before tip.
//   mean = EWMA per-minute rate (half-life 6 games, shrunk to the season rate by n/(n+5)) x EWMA minutes (half-life 4)
//   P(over) = negative binomial with the dispersion fitted on tune games, blended 0.35 with the de-vigged market
//   pick = expected value of the better side >= 15% at the posted price
import { nbPmfArray, probOver, blend } from './model.js';

export const HYBRID = Object.freeze({ w: 0.35, thr: 0.15, minGames: 3, D: Object.freeze({ pts: 3, reb: 3, ast: 5, fg3m: 3, pra: 3 }) });
export const HYBRID_STATS = Object.keys(HYBRID.D);
const statVal = (g, m) => (m === 'pra' ? (g.pts ?? 0) + (g.reb ?? 0) + (g.ast ?? 0) : g[m] ?? 0);
const ewma = (a, hl) => { const k = Math.pow(0.5, 1 / hl); let w = 0, s = 0; for (let i = a.length - 1, j = 0; i >= 0; i--, j++) { const wi = Math.pow(k, j); w += wi; s += wi * a[i]; } return s / w; };

// games: [{ min, pts, reb, ast, fg3m }] in date order, games played only.
export function hybridMean(games, stat) {
  const g = (games || []).filter((x) => x && x.min > 0);
  if (!HYBRID.D[stat] || g.length < HYBRID.minGames) return null;
  const mins = g.map((x) => x.min), vals = g.map((x) => statVal(x, stat));
  const rateS = vals.reduce((a, b) => a + b, 0) / mins.reduce((a, b) => a + b, 0);
  const rateE = ewma(vals.map((v, i) => v / Math.max(mins[i], 1)), 6);
  const shrink = g.length / (g.length + 5);
  const minE = ewma(mins, 4);
  return { mean: (shrink * rateE + (1 - shrink) * rateS) * minE, minE, n: g.length };
}

export function hybridCall({ games, stat, line, overDec, underDec, pOverFair }) {
  const m = hybridMean(games, stat);
  if (!m || !(m.mean > 0) || !(overDec > 1) || !(underDec > 1) || !(pOverFair > 0 && pOverFair < 1)) return null;
  const pModel = probOver(nbPmfArray(m.mean, HYBRID.D[stat], Math.ceil(m.mean * 3 + 15)), line);
  const p = blend(pModel, pOverFair, HYBRID.w);
  const evO = p * overDec - 1, evU = (1 - p) * underDec - 1;
  const side = evO >= evU ? 'over' : 'under';
  const ev = Math.max(evO, evU);
  return { side, ev, pSide: side === 'over' ? p : 1 - p, pMkt: side === 'over' ? pOverFair : 1 - pOverFair, pModel, mean: m.mean, min: m.minE, n: m.n, pick: ev >= HYBRID.thr };
}
