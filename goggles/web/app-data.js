// The phone app's payload: one compact JSON (report.json) built from the same report the HTML uses, so the
// iPhone app downloads ~1 file instead of five and does no modelling itself.
import * as M from './model.js';
import { METHOD, validation } from './report.js';

const SHORT = { pts: 'PTS', reb: 'REB', ast: 'AST', fg3m: '3PM', pra: 'PRA', pr: 'P+R', pa: 'P+A', ra: 'R+A', stl: 'STL', blk: 'BLK', tov: 'TOV', stlblk: 'STL+BLK' };
const r3 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 1000) / 1000);
const r1 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10) / 10);
// Kalshi/Polymarket matches with no live price add nothing on a phone screen.
// Engine notes carry internal ticket codes; say the same thing in plain words on the phone.
export const plain = (v) => String(v ?? '').replace(/personal splits failed out of sample \(FV-[\w-]+\) and must pass §\d+ first/g, 'personal splits did not hold up when tested on past games')
  .replace(/\s*\(FV-[\w-]+\)/g, '').replace(/\s*and must pass §\d+ first/g, '');
const usefulFact = (f) => !(/^(Kalshi|Polymarket)$/.test(f.k) && /bid –¢, ask –¢/.test(f.v));

// Why a prop was held back, in one phrase: a hard problem first, then a frozen line, then the strongest warning.
export function heldReason(r) {
  const f = r.flags || [];
  return (f.find((x) => x.k === 'bad') || f.find((x) => /Pregame line, game live/.test(x.t)) || f.find((x) => x.k === 'warn') || f[0] || { t: 'Too many risk flags' }).t;
}

export function rowPayload(r) {
  const c = r.card || {};
  return {
    id: `${r.eventId}-${r.playerId}-${r.stat}-${r.line}`, e: r.eventId, pid: r.playerId, player: r.player, team: r.team, matchup: r.matchup,
    stat: r.stat, statLabel: M.STAT_LABEL[r.stat] || r.stat, short: SHORT[r.stat] || r.stat, line: r.line, openLine: r.openLine ?? null,
    side: r.side || null, overAm: r.overAm ?? null, underAm: r.underAm ?? null, price: r.price ?? null,
    pSide: r3(r.pSide), pMkt: r3(r.pMarketSide), pOver: r3(r.pOverFair), pOverOpen: r3(r.pOverOpenFair), edge: r3(r.edge), ev: r3(r.ev),
    score: r.score ?? 0, word: r.word, verdict: r.verdict, rank: r.rank ?? null, gameState: r.gameState, tip: r.tip, status: r.status || null,
    model: r.model ? { mean: r1(r.model.mean), p10: r.model.p10 ?? null, median: r.model.median ?? null, p90: r.model.p90 ?? null, minMean: r1(r.model.minutes), rateOnly: !!r.model.rateOnly } : null,
    marketMean: r1(r.marketMean), margin: r3(r.margin), labelBy: r.labelBy || null, heldReason: r.verdict === 'held' ? heldReason(r) : null,
    flags: (r.flags || []).map((f) => ({ t: f.t, k: f.k })), why: r.why || [],
    ladder: (r.ladder || []).map((l) => [l.over, l.am]),
    bt: r.bt ? { side: r.bt.side, pSide: r3(r.bt.pSide), pMkt: r3(r.bt.pMkt), ev: r3(r.bt.ev), mean: r1(r.bt.mean), min: r1(r.bt.min), n: r.bt.n, pick: !!r.bt.pick, pCal: r.bt.pCal == null ? null : r3(r.bt.pCal), evCal: r.bt.evCal == null ? null : r3(r.bt.evCal),
      price: r.bt.side === 'over' ? r.overAm ?? null : r.underAm ?? null, rank: r.btRank ?? null } : null,
    card: { facts: (c.facts || []).filter(usefulFact).map((f) => ({ k: f.k, v: plain(f.v) })), support: c.support || [], against: c.against || [], invalidate: c.invalidate || [], quality: c.quality || [] },
  };
}

export function appPayload(R) {
  // Full rankings: every pregame or live prop with a line, not only the ones the engine ranked; the backtest
  // model's order (expected value of its better side) is the main ranking.
  const keep = R.board.rows.filter((r) => r.verdict === 'ranked' || r.verdict === 'held' || (r.verdict === 'unmodelled' && r.bt));
  [...keep].filter((r) => r.bt).sort((a, b) => b.bt.ev - a.bt.ev).forEach((r, i) => { r.btRank = i + 1; });
  const rows = keep.map(rowPayload);
  const props = {}; for (const r of rows) props[r.e] = (props[r.e] || 0) + 1;
  const rec = R.record;
  return {
    v: 1, modelWeight: M.MODEL_WEIGHT, at: R.at, slateDate: R.slateDate, linesAt: R.lines?.at || null, snapshotAt: R.snapshotAt || null, logsAt: R.logsAt || null, ages: R.ages,
    funnel: R.board.funnel,
    record: rec ? { graded: rec.graded ?? null, modelLogLoss: rec.model?.logLoss ?? null, marketLogLoss: rec.marketOnSamePicks?.logLoss ?? null } : null,
    games: R.games.map((g) => ({ id: g.id, matchup: g.matchup, state: g.state, detail: g.detail, date: g.date, period: g.period ?? null, clockSec: g.clockSec ?? null, margin: g.margin ?? null,
      spread: g.odds?.details || R.snapOdds?.[g.id]?.details || null, total: g.odds?.total ?? R.snapOdds?.[g.id]?.total ?? null, pBlowout: R.snapOdds?.[g.id]?.pBlowout ?? null, props: props[g.id] || 0, lines: !!R.lines?.perGame?.[g.id]?.ok })),
    rows,
    production: Object.fromEntries(Object.entries(R.production).map(([s, a]) => [s, a.map((p) => ({ name: p.name, team: p.team, mean: p.mean, min: p.min ?? null }))])),
    dfsCount: R.dfsCount, marketsCount: R.marketsCount,
    sources: Object.fromEntries(Object.entries(R.sources || {}).map(([k, v]) => [k, { status: v.status, kb: v.bytes ? Math.round(v.bytes / 1024) : null }])),
    methodHtml: METHOD, validationHtml: validation(R),
  };
}
