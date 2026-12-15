import { calibratedChance, hybridCall } from '../../../goggles/web/hybrid.js';
import { devigPower } from '../../../goggles/web/model.js';
import * as H from './lib.mjs';
// the app's calibrated chance (rounded weights) must reproduce the tournament's OOS log loss
let l = 0, n = 0, picks = 0, s = 0; for (const r of H.oos) { const px = r.open; const pf = devigPower(px.over, px.under).p1; const c = hybridCall({ games: r.h, stat: r.market, line: px.line, overDec: px.over, underDec: px.under, pOverFair: pf }); if (!c) continue;
  const y = H.yOf(r, px); if (c.pick) { picks++; s += y === null ? 0 : (y === 1) === (c.side === 'over') ? (c.side === 'over' ? px.over : px.under) - 1 : -1; } if (y === null) continue; const pO = c.side === 'over' ? c.pCal : 1 - c.pCal; l -= Math.log(y ? pO : 1 - pO); n++; }
console.log('app calibrated OOS LL', (l / n).toFixed(5), 'n', n, 'picks', picks, (s / picks * 100).toFixed(1) + '%');
