// Parses ESPN's free prop feed (sports.core.api propBets, ESPN BET) into labelled two-way offers.
// ESPN sends each two-way prop as TWO items with the same player, stat and line and no over/under label.
// Goggle$ labels them with the book's own one-sided "Milestones" ladder (an "N+" price is an over), and falls
// back to item order (first = over, which the ladder confirms on the slates checked) only when no ladder exists.
import { toDecimal, devigPower, logit, ladderProb } from './model.js';

const MAIN = { 'total points': 'pts', 'total rebounds': 'reb', 'total assists': 'ast', 'total 3-point field goals': 'fg3m',
  'total points, rebounds, and assists': 'pra', 'total points and rebounds': 'pr', 'total points and assists': 'pa', 'total assists and rebounds': 'ra',
  'total steals': 'stl', 'total blocks': 'blk', 'total turnovers': 'tov', 'total steals and blocks': 'stlblk' };
const LADDER = { 'points milestones': 'pts', 'rebounds milestones': 'reb', 'assists milestones': 'ast', '3-point field goals milestones': 'fg3m',
  'points + assists + rebounds milestones': 'pra', 'points + rebounds milestones': 'pr', 'points + assists milestones': 'pa', 'rebounds + assists milestones': 'ra',
  'steals milestones': 'stl', 'blocks milestones': 'blk', 'steals + blocks milestones': 'stlblk' };
export const athleteId = (a) => { const m = String(a?.$ref || a?.href || '').match(/athletes\/(\d+)/); return a?.id ? String(a.id) : m ? m[1] : null; };
const num = (x) => (x == null || x === '' ? null : Number.isFinite(Number(x)) ? Number(x) : null);

export function parsePropBets(items, { eventId } = {}) {
  const stats = { items: items.length, main: 0, ladderRungs: 0, other: 0, noAthlete: 0, pairs: 0, labelledByLadder: 0, labelledByOrder: 0, orderAgreesWithLadder: 0, orderDisagrees: 0, notAPair: 0 };
  const mainGroups = new Map(), ladders = new Map();
  items.forEach((it, idx) => {
    const tname = String(it.type?.name || '').toLowerCase().trim();
    const stat = MAIN[tname], lstat = LADDER[tname];
    if (!stat && !lstat) { stats.other++; return; }
    const pid = athleteId(it.athlete); if (!pid) { stats.noAthlete++; return; }
    const line = num(it.current?.target?.value ?? it.odds?.total?.value);
    const openLine = num(it.open?.target?.value ?? it.odds?.total?.open);
    const dec = toDecimal(it.odds?.decimal?.value) ?? toDecimal(it.odds?.american?.value);
    const openDec = toDecimal(it.odds?.decimal?.open) ?? toDecimal(it.odds?.american?.open);
    if (line == null || !dec) { stats.other++; return; }
    const rec = { idx, line, openLine, dec, openDec, american: it.odds?.american?.value, openAmerican: it.odds?.american?.open, updated: it.lastUpdated || null };
    if (stat) { stats.main++; const k = `${pid}|${stat}|${line}`; (mainGroups.get(k) || mainGroups.set(k, { pid, stat, line, items: [] }).get(k)).items.push(rec); }
    else { stats.ladderRungs++; const k = `${pid}|${lstat}`; const over = Number.isInteger(line) ? line - 0.5 : line; (ladders.get(k) || ladders.set(k, []).get(k)).push({ over, dec, openDec, american: rec.american }); }
  });
  const offers = [];
  for (const g of mainGroups.values()) {
    if (g.items.length !== 2) { stats.notAPair++; continue; }
    stats.pairs++;
    const [a, b] = g.items.sort((x, y) => x.idx - y.idx);
    const fair = devigPower(a.dec, b.dec);
    const rungs = ladders.get(`${g.pid}|${g.stat}`) || [];
    let over = a, under = b, labelBy = 'order';
    const lp = rungs.length ? ladderProb(rungs, g.line, fair?.k || 1.05) : null;
    if (lp && fair) {
      const dA = Math.abs(logit(fair.p1) - logit(lp.p)), dB = Math.abs(logit(fair.p2) - logit(lp.p));
      // Only trust the ladder when it separates the two sides clearly.
      if (Math.abs(dA - dB) > 0.15) { labelBy = lp.exact ? 'ladder' : 'ladder-interp'; if (dB < dA) { over = b; under = a; } }
      if (labelBy !== 'order') { stats.labelledByLadder++; if (over === a) stats.orderAgreesWithLadder++; else stats.orderDisagrees++; }
      else stats.labelledByOrder++;
    } else stats.labelledByOrder++;
    const f = devigPower(over.dec, under.dec);
    const fo = over.openDec && under.openDec ? devigPower(over.openDec, under.openDec) : null;
    offers.push({ eventId: String(eventId || ''), playerId: g.pid, stat: g.stat, line: g.line, openLine: a.openLine ?? b.openLine ?? null,
      overDec: over.dec, underDec: under.dec, overAm: over.american, underAm: under.american, overOpenAm: over.openAmerican, underOpenAm: under.openAmerican,
      pOverFair: f?.p1 ?? null, pOverOpenFair: fo?.p1 ?? null, margin: f?.margin ?? null, labelBy, updated: over.updated || under.updated,
      ladder: rungs.sort((x, y) => x.over - y.over).map((r) => ({ over: r.over, dec: r.dec, am: r.american })) });
  }
  const ladderOnly = [];
  for (const [k, rungs] of ladders) { const [pid, stat] = k.split('|'); if (!offers.some((o) => o.playerId === pid && o.stat === stat)) ladderOnly.push({ playerId: pid, stat, rungs }); }
  return { offers, ladderOnly, stats };
}
