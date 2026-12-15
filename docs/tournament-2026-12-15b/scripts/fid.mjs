import * as H from './lib.mjs'; import { probs, picks, INC, evalProb, evalMkt } from './pipe.mjs';
const t0 = Date.now(); const P = probs(INC, H.oos); const ps = picks(INC, P); console.log('rows', H.tune.length, H.oos.length, 'fidelity OOS picks', ps.length, (ps.reduce((a, p) => a + p.profit, 0) / ps.length * 100).toFixed(1) + '%', Date.now() - t0, 'ms');
console.log('inc OOS prob', evalProb(P), 'market', evalMkt(P));
