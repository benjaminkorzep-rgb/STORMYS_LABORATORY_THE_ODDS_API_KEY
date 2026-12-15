import { rows, before, hist } from './dataset.mjs';
import { G } from './load.mjs';
import { statPmf, probOver, blend, devigPower, DISPERSION, MINUTES_WIDEN, nbPmfArray } from '../../goggles/web/model.js';
const OOS_FROM = '20261124';
const R = rows();
const gameById = Object.fromEntries(G.games.map((g) => [g.id, g]));
const sv = (h, m) => (m === 'pra' ? h.pts + h.reb + h.ast : h[m]);
// team "allowed" per game, strictly before t (for the maximalist challenger)
const teamGames = {}; // team -> [{t, opp allowed by stat}]
for (const g of G.games) { const rs = G.box[g.id]; if (!rs) continue; const t = Date.parse(g.start); const sum = {};
  for (const r of rs) { if (r.dnp) continue; const s = (sum[r.team] ||= { pts: 0, reb: 0, ast: 0, fg3m: 0 }); for (const k of ['pts', 'reb', 'ast', 'fg3m']) s[k] += r[k] || 0; }
  const ts = Object.keys(sum); if (ts.length !== 2) continue; for (const [a, b] of [[ts[0], ts[1]], [ts[1], ts[0]]]) (teamGames[a] ||= []).push({ t, allowed: sum[b], opp: b }); }
const oppOf = (r) => { const g = gameById[r.gid]; const tm = r.team; const map = { GS: 'GS', NY: 'NY' }; return g.home === tm ? g.away : g.home; };
const leagueAllowed = (t) => { let n = 0; const s = { pts: 0, reb: 0, ast: 0, fg3m: 0 }; for (const k in teamGames) for (const x of teamGames[k]) if (x.t < t) { n++; for (const q in s) s[q] += x.allowed[q]; } for (const q in s) s[q] /= n || 1; return s; };
// ---------- features (all strictly before tip) ----------
const ew = (arr, hl) => { let w = 0, s = 0; const a = Math.pow(0.5, 1 / hl); for (let i = arr.length - 1, k = 0; i >= 0; i--, k++) { const wi = Math.pow(a, k); w += wi; s += wi * arr[i]; } return s / w; };
const leagueCache = new Map();
for (const r of R) {
  const h = before(r.pid, r.t); r.n = h.length; if (h.length < 3) continue;
  const mins = h.map((x) => x.min), st = h.map((x) => sv(x, r.market));
  if (h.some((x) => x.t >= r.t)) throw new Error('leak');
  const sMin = mins.reduce((a, b) => a + b, 0) / mins.length; const rateS = st.reduce((a, b) => a + b, 0) / mins.reduce((a, b) => a + b, 0);
  const sd = Math.sqrt(mins.reduce((a, b) => a + (b - sMin) ** 2, 0) / mins.length);
  const rateE = ew(st.map((v, i) => v / Math.max(mins[i], 1)), 6); const minE = ew(mins, 4);
  const shrink = h.length / (h.length + 5);
  r.f = { sMin, rateS, minSd: Math.max(1.5, sd * MINUTES_WIDEN), rateE: shrink * rateE + (1 - shrink) * rateS, minE, last10: st.slice(-10).reduce((a, b) => a + b, 0) / Math.min(10, st.length),
    stVar: st.reduce((a, b) => a + (b - st.reduce((x, y) => x + y, 0) / st.length) ** 2, 0) / st.length, stMean: st.reduce((x, y) => x + y, 0) / st.length };
  // maximalist context
  const opp = oppOf(r); const og = (teamGames[opp] || []).filter((x) => x.t < r.t); const day = r.day;
  if (!leagueCache.has(day)) leagueCache.set(day, leagueAllowed(r.t)); const L = leagueCache.get(day);
  const keys = r.market === 'pra' ? ['pts', 'reb', 'ast'] : [r.market];
  const oa = og.length ? keys.reduce((s, k) => s + og.reduce((a, x) => a + x.allowed[k], 0) / og.length, 0) : null; const la = keys.reduce((s, k) => s + L[k], 0);
  const w = og.length / (og.length + 10); r.f.oppF = oa ? 1 + w * (oa / la - 1) : 1;
  const g = gameById[r.gid]; r.f.total = Number(g.total) || null; r.f.spread = Math.abs(Number(g.spread)) || 0;
}
const E = R.filter((r) => r.f);
// ---------- subsystem implementations ----------
const S1 = { // mean projection
  incumbent: (r) => ({ mean: r.f.rateS * r.f.sMin, minMean: r.f.sMin }),
  ewma: (r) => ({ mean: r.f.rateE * r.f.minE, minMean: r.f.minE }),
  minimalist: (r) => ({ mean: r.f.last10, minMean: r.f.sMin }),
  maximalist: (r) => { const pace = r.f.total ? 1 + 0.6 * (r.f.total / 229 - 1) : 1; const blow = r.f.spread >= 10 && r.f.minE >= 28 ? 0.96 : 1; const mm = r.f.minE * blow; return { mean: r.f.rateE * mm * r.f.oppF * pace, minMean: mm }; },
};
const S2 = { // distribution -> P(over)
  incumbent: (r, pr, D) => probOver(statPmf({ mean: pr.mean, minMean: pr.minMean, minSd: r.f.minSd, stat: r.market }), r.L),
  fittedDispersion: (r, pr, D) => { const rr = D[r.market]; const nMax = Math.ceil(pr.mean * 3 + 15); return probOver(nbPmfArray(pr.mean, rr, nMax), r.L); },
  playerVariance: (r, pr) => { const v = Math.max(pr.mean * 1.05, 0.5 * r.f.stVar + 0.5 * pr.mean * (1 + pr.mean / (DISPERSION[r.market] || 10))); const rr = pr.mean ** 2 / Math.max(v - pr.mean, 1e-3); return probOver(nbPmfArray(pr.mean, Math.min(rr, 1e6), Math.ceil(pr.mean * 3 + 15)), r.L); },
};
const fair = (p) => { const d = devigPower(p.over, p.under); return d ? d.p1 : 0.5; };
// ---------- evaluation ----------
function pick(r, pOver, priceKey, { w, thr, side }) {
  const px = r[priceKey]; const pm = fair(px); const p = w === null ? pOver : blend(pOver, pm, w);
  const evO = p * px.over - 1, evU = (1 - p) * px.under - 1;
  let s = evO >= evU ? 'over' : 'under'; let ev = Math.max(evO, evU);
  if (side && s !== side) { s = side; ev = side === 'over' ? evO : evU; }
  if (ev < thr) return null;
  const y = r.actual > px.line ? 'over' : r.actual < px.line ? 'under' : 'push';
  const price = s === 'over' ? px.over : px.under;
  return { day: r.day, market: r.market, side: s, ev, price, profit: y === 'push' ? 0 : y === s ? price - 1 : -1, p: s === 'over' ? p : 1 - p, pm: s === 'over' ? pm : 1 - pm, won: y === s, min: r.f.minE, open: r.open, row: r };
}
export function run(cfg, set, priceKey = 'open') {
  const out = []; for (const r of set) { if (!r[priceKey]) continue; r.L = r[priceKey].line; const pr = S1[cfg.s1](r); if (!(pr.mean > 0)) continue;
    const pO = S2[cfg.s2](r, pr, cfg.D); const pk = pick(r, pO, priceKey, cfg); if (pk) out.push(pk); }
  return out;
}
export const roi = (ps) => (ps.length ? ps.reduce((a, b) => a + b.profit, 0) / ps.length : NaN);
export function bootCI(ps, B = 2000) { const days = [...new Set(ps.map((p) => p.day))]; const by = Object.fromEntries(days.map((d) => [d, ps.filter((p) => p.day === d)])); const res = [];
  let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  for (let b = 0; b < B; b++) { let s = 0, n = 0; for (let i = 0; i < days.length; i++) { const d = by[days[(rnd() * days.length) | 0]]; for (const p of d) { s += p.profit; n++; } } res.push(s / n); }
  res.sort((a, b) => a - b); return [res[(B * 0.025) | 0], res[(B * 0.975) | 0]]; }
export const tune = E.filter((r) => r.day < OOS_FROM), oos = E.filter((r) => r.day >= OOS_FROM);
export { E, S1, S2 };
// fitted dispersion per market on tune (method: grid by log loss of P(over) at the open line)
export function fitDispersion(s1) { const D = {}; for (const m of ['pts', 'reb', 'ast', 'fg3m', 'pra']) { let best = null;
  for (const rr of [3, 5, 7, 9, 12, 16, 25, 50]) { let ll = 0, n = 0; for (const r of tune) { if (r.market !== m) continue; r.L = r.open.line; const pr = S1[s1](r); if (!(pr.mean > 0)) continue;
      const p = probOver(nbPmfArray(pr.mean, rr, Math.ceil(pr.mean * 3 + 15)), r.L); const y = r.actual > r.L ? 1 : r.actual < r.L ? 0 : null; if (y === null) continue; ll -= Math.log(Math.min(1 - 1e-6, Math.max(1e-6, y ? p : 1 - p))); n++; }
    if (!best || ll / n < best[1]) best = [rr, ll / n]; } D[m] = best[0]; } return D; }
