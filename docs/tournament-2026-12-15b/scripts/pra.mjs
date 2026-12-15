import * as H from './lib.mjs'; import { probs, INC, evalMkt, M } from './pipe.mjs';
const P = probs(INC, H.tune.concat(H.oos)); for (const m of M) { const s = evalMkt(P, (x) => x.r.market === m); const fl = evalMkt(P.map((x) => ({ ...x, pm: 1 - x.pm })), (x) => x.r.market === m); console.log(m, s.n, 'mkt LL', s.ll.toFixed(4), 'flipped', fl.ll.toFixed(4), 'auc', s.auc.toFixed(3)); }
