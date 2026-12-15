// Bake-off contestants (NOT frozen: challengers are added here after the benchmark freeze).
import { noVig, spreadToWp } from '../core/engine/market.js';
import { MARGIN_SD, TOTAL_SD } from '../core/engine/sim.js';
import { baselineMinutes, returnCap } from '../core/engine/minutes.js';
import { playerRates, band } from '../core/engine/players.js';
import { pOverFromBand } from '../core/ledger.js';

// Incumbents: the live code, called the way core/engine/index.js and core/ledger.js call it.
const incumbent = {
  S1: (h, a) => noVig(h, a).p,
  S2: { wp: s => spreadToWp(s), marginSd: () => MARGIN_SD, totalSd: () => TOTAL_SD },
  S3: p => { const m = baselineMinutes(p).mean; const cap = returnCap({ gamesMissed: p.teamGamesMissed, log: p.log }); return cap != null ? Math.min(m, cap) : m; },
  S4: p => playerRates(p),
  S5: ({ key, mean, minMean, minSd, line }) => pOverFromBand(band(mean, key, minSd, minMean), line),
};
export default {
  S1: { incumbent: incumbent.S1 },
  S2: { incumbent: incumbent.S2 },
  S3: { incumbent: incumbent.S3 },
  S4: { incumbent: incumbent.S4 },
  S5: { incumbent: incumbent.S5 },
};
