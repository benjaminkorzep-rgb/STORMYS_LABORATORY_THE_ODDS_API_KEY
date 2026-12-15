import { pairs, name, gameOf } from './pairs.mjs';
import { csv, norm } from './load.mjs';
const SM = { Points: 'pts', Rebounds: 'reb', Assists: 'ast', 'Pts & Rebs & Asts': 'pra', 'Threes Made': 'fg3m' };
export const pin = csv('/tmp/bt/pinnacle-props-2026-10.csv').filter((r) => r.league === 'NBA');
export const pinIdx = new Map(pin.map((r) => [`${r.date_utc}|${norm(r.player)}|${SM[r.stat]}`, r]));
export const pinKey = (p) => `${new Date(Date.parse(gameOf[p.gid].start)).toISOString().slice(0, 10)}|${norm(name[p.pid])}|${p.market}`;
// Ground truth on the Pinnacle overlap: which ESPN item is the over, from the opening fair probability (only when clear).
export function truth(p) { const r = pinIdx.get(pinKey(p)); if (!r || Number(r.open_line) !== p.a[2]) return null;
  const fa = 1 / Number(p.a[4]), fb = 1 / Number(p.b[4]); const pa = fa / (fa + fb); const fo = Number(r.open_fair_over);
  if (Math.abs(pa - 0.5) < 0.02 || Math.abs(fo - 0.5) < 0.02) return null; return Math.abs(pa - fo) < Math.abs(1 - pa - fo) ? 'a' : 'b'; }
