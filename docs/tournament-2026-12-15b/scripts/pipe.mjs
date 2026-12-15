import * as H from './lib.mjs';
import { blend } from '/tmp/bt/model.js';
export const M = ['pts', 'reb', 'ast', 'fg3m', 'pra'];
// cfg: { mean: fn(r), pModel: fn(r, mu, L), pm: fn(o,u), comb: fn(pModel, pm, r, mu, L), sel: fn(cand) -> bool, rank }
export function probs(cfg, set, priceKey = 'open') { const out = [];
  for (const r of set) { const px = r[priceKey]; if (!px || !(px.over > 1) || !(px.under > 1)) continue; const mu = cfg.mean(r); if (!(mu > 0)) continue;
    const pM = cfg.pModel(r, mu, px.line); const pm = cfg.pm(px.over, px.under); if (pm == null) continue; const p = cfg.comb(pM, pm, r, mu, px.line);
    out.push({ r, px, mu, pM, pm, p, y: H.yOf(r, px) }); } return out; }
export function picks(cfg, P) { const out = []; for (const x of P) { const { px, p, pm } = x; const evO = p * px.over - 1, evU = (1 - p) * px.under - 1; const side = evO >= evU ? 'over' : 'under'; const ev = Math.max(evO, evU);
    const c = { ev, side, edge: side === 'over' ? p - pm : pm - p, market: x.r.market, n: x.r.st.length, x };
    if (!cfg.sel(c)) continue; const price = side === 'over' ? px.over : px.under; const y = x.y;
    out.push({ day: x.r.day, market: x.r.market, side, ev, price, profit: y === null ? 0 : (y === 1) === (side === 'over') ? price - 1 : -1 }); } return out; }
export const INC = { mean: H.S1.inc, pModel: (r, mu, L) => H.nbOver(mu, H.D_SHIPPED[r.market], L), pm: H.S3.power, comb: (a, b) => blend(a, b, 0.35), sel: (c) => c.ev >= 0.15 };
export const evalProb = (P, f = () => true) => H.probMetrics(P.filter((x) => x.y !== null && f(x)).map((x) => ({ p: x.p, y: x.y })));
export const evalMkt = (P, f = () => true) => H.probMetrics(P.filter((x) => x.y !== null && f(x)).map((x) => ({ p: x.pm, y: x.y })));
