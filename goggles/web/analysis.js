// Per-prop analysis cards: the evidence behind each board row, split into what supports the pick, what argues
// against it, what could invalidate it, and how good the data is. Pure, used by the report builder and the phone.
import * as M from './model.js';
import { normName } from './feed.js';
import { parseEspnTime } from './board.js';

const SUM = { pra: ['pts', 'reb', 'ast'], pr: ['pts', 'reb'], pa: ['pts', 'ast'], ra: ['reb', 'ast'], stlblk: ['stl', 'blk'] };
export const statOf = (g, stat) => (SUM[stat] || [stat]).reduce((s, k) => s + (Number(g[k]) || 0), 0);
const avg = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
const sd = (a) => { if (a.length < 2) return null; const m = avg(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); };
const r1 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10) / 10);

export function indexLogs(daily) {
  const by = new Map();
  for (const t of Object.values(daily?.teams || {})) for (const p of t.players || []) by.set(String(p.id), { ...p, teamAbbr: t.abbr });
  return by;
}

// Season, last 5/10/20, per-36, how often the player cleared this line, and minutes trend. Games with 0 minutes
// (did not play) are left out of averages: props are void when a player sits.
export function logProfile(player, stat, line) {
  const log = (player?.log || []).filter((g) => (Number(g.min) || 0) > 0).slice().sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const v = log.map((g) => statOf(g, stat)), mins = log.map((g) => Number(g.min) || 0);
  const win = (n) => { const s = v.slice(0, n); return s.length ? { n: s.length, avg: r1(avg(s)), overs: line == null ? null : s.filter((x) => x > line).length } : null; };
  const totMin = mins.reduce((s, x) => s + x, 0);
  return {
    n: log.length, season: win(log.length), l5: win(5), l10: win(10), l20: win(20), sd: r1(sd(v)),
    per36: totMin > 0 ? r1((v.reduce((s, x) => s + x, 0) / totMin) * 36) : null,
    min: { season: r1(avg(mins)), l5: r1(avg(mins.slice(0, 5))) },
    home: r1(avg(log.filter((g) => g.home).map((g) => statOf(g, stat)))), away: r1(avg(log.filter((g) => !g.home).map((g) => statOf(g, stat)))),
    lastDate: log[0]?.date || null, last5: v.slice(0, 5),
  };
}

const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);

export function analyzeRow(r, ctx) {
  const { snapGame, snapPlayer, logPlayer, dfs, kalshi, history, linesAt } = ctx;
  const support = [], against = [], invalidate = [], quality = [], facts = [];
  const side = r.side, line = r.line, over = side === 'over';
  const lean = (cond, yes, no) => (cond === null ? null : cond === over ? support.push(yes) : against.push(no));
  const lp = logPlayer ? logProfile(logPlayer, r.stat, line) : null;
  if (lp?.n) {
    facts.push({ k: 'This season', v: `${lp.season.avg} in ${lp.n} games (cleared ${line} in ${lp.season.overs} of ${lp.n})` });
    for (const w of ['l5', 'l10', 'l20']) if (lp[w] && lp[w].n < lp.n) facts.push({ k: `Last ${lp[w].n}`, v: `${lp[w].avg} (over ${line} in ${lp[w].overs})` });
    if (lp.per36 != null) facts.push({ k: 'Per 36 minutes', v: String(lp.per36) });
    facts.push({ k: 'Minutes', v: `season ${lp.min.season}, last 5 ${lp.min.l5}` });
    if (lp.home != null && lp.away != null) facts.push({ k: 'Home / away', v: `${lp.home} / ${lp.away}` });
    if (lp.sd != null) facts.push({ k: 'Game-to-game spread (SD)', v: String(lp.sd) });
    // Season hit rate is evidence only with enough games; it is shown, and counted, never used by itself.
    if (lp.n >= 10) { const rate = lp.season.overs / lp.n; if (rate >= 0.6 || rate <= 0.4) lean(rate >= 0.5, `Cleared ${line} in ${lp.season.overs} of ${lp.n} games this season.`, `Cleared ${line} in only ${lp.season.overs} of ${lp.n} games this season (the pick is the ${side}).`); }
    if (lp.l10 && lp.season.avg != null && lp.l10.n >= 8) { const d = lp.l10.avg - lp.season.avg; if (Math.abs(d) >= Math.max(1, 0.12 * lp.season.avg)) lean(d > 0, `Last 10 (${lp.l10.avg}) running above the season (${lp.season.avg}).`, `Last 10 (${lp.l10.avg}) running ${d > 0 ? 'above' : 'below'} the season (${lp.season.avg}).`); }
    if (lp.min.l5 != null && lp.min.season != null && Math.abs(lp.min.l5 - lp.min.season) >= 3) { const up = lp.min.l5 > lp.min.season; lean(up, `Minutes up lately: ${lp.min.l5} over the last 5 vs ${lp.min.season} on the season.`, `Minutes ${up ? 'up' : 'down'} lately: ${lp.min.l5} last 5 vs ${lp.min.season} season.`); }
    if (lp.n < 10) quality.push(`Only ${lp.n} games played this season; averages are noisy.`);
    if (lp.lastDate && r.tip) { const rest = daysBetween(lp.lastDate, r.tip.slice(0, 10)) - 1; facts.push({ k: 'Rest', v: rest <= 0 ? 'second night of a back-to-back' : `${rest} day(s)` });
      if (rest <= 0) { against.push(...(over ? ['Second night of a back-to-back.'] : [])); invalidate.push('Back-to-back: watch for a rest day or a minutes limit announced late.'); } }
  } else quality.push('No game log for this player in the daily file.');
  if (snapPlayer) {
    const m = snapPlayer.min || {}; const v2 = snapPlayer.v2 || {};
    facts.push({ k: 'Projected minutes', v: `${m.mean} (10–90%: ${m.p10}–${m.p90})${v2.minutes?.why ? ' · ' + v2.minutes.why : ''}` });
    const oa = v2.dvp?.oppAdj; const key = { pts: 'pts', reb: 'reb', ast: 'ast', fg3m: 'fg3a' }[r.stat];
    if (oa && key && oa[key] != null) { const x = oa[key]; facts.push({ k: 'Opponent vs position', v: `${x >= 1 ? '+' : ''}${((x - 1) * 100).toFixed(1)}% (${v2.dvp.n} games)` }); if (Math.abs(x - 1) >= 0.03) lean(x > 1, `Opponent allows ${((x - 1) * 100).toFixed(0)}% more than average to this position.`, `Opponent allows ${((1 - x) * 100).toFixed(0)}% ${x > 1 ? 'more' : 'less'} than average to this position.`); }
    if (v2.rates?.paceFactor) facts.push({ k: 'Pace factor', v: String(v2.rates.paceFactor) });
    const per36 = v2.rates?.per36, se36 = v2.rates?.se36; const K = { pts: 'PTS', reb: 'REB', ast: 'AST', fg3m: '3PM', stl: 'STL', blk: 'BLK', tov: 'TOV' }[r.stat];
    if (per36 && K && per36[K] != null) facts.push({ k: 'Engine per-36 rate (shrunk)', v: `${per36[K]} ± ${se36?.[K] ?? '–'}` });
    for (const sp of snapPlayer.splits || []) if (sp.n >= 5 && sp.raw != null) facts.push({ k: `Split: ${sp.label}`, v: `${sp.raw > 0 ? '+' : ''}${sp.raw} raw, ${sp.shrunk > 0 ? '+' : ''}${sp.shrunk} shrunk (n=${sp.n}) — not used: ${sp.why.replace(/^display only: n=\d+; /, '')}` });
    if ((snapPlayer.pPlay ?? 1) < 0.97) invalidate.push(`Play chance ${Math.round(snapPlayer.pPlay * 100)}%: if he sits the prop is void; if he plays limited the over suffers.`);
  } else quality.push('No engine projection for this player.');
  if (snapGame) {
    const o = snapGame.odds || {}; const a = snapGame.analysis || {};
    facts.push({ k: 'Game', v: `${o.details || '–'}, total ${o.total ?? '–'} (${o.provider || 'book'})${a.pBlowout15 != null ? `, blowout (15+) ${Math.round(a.pBlowout15 * 100)}%` : ''}` });
    if (a.pBlowout15 > 0.3) invalidate.push('High blowout risk: starters can lose fourth-quarter minutes.');
    const out = (snapGame.injuries || []).filter((i) => /out|doubt/i.test(i.status) && i.team === r.team).map((i) => `${i.name} (${i.status})`);
    if (out.length) facts.push({ k: 'Teammates out/doubtful', v: out.join(', ') });
  }
  const d = dfs?.[`${normName(r.player)}|${r.stat}`];
  if (d?.length) { facts.push({ k: 'Other markets (no price)', v: d.map((x) => `${x.src} ${x.line}`).join(' · ') });
    for (const x of d) if (Math.abs(x.line - line) >= 1) lean(x.line > line, `${x.src} has the line higher (${x.line}).`, `${x.src} has the line ${x.line > line ? 'higher' : 'lower'} (${x.line}).`); }
  for (const k of kalshi || []) facts.push({ k: k.src, v: k.src === 'Kalshi' ? `${k.title}: yes bid ${k.yesBid ?? '–'}¢, ask ${k.yesAsk ?? '–'}¢` : `${k.title}: yes ${k.yes != null ? Math.round(k.yes * 100) + '¢' : '–'}` });
  const h = history?.[`${r.eventId}|${r.playerId}|${r.stat}`];
  if (h?.length > 1) { const f = h[0]; facts.push({ k: 'Since the feed first saw it', v: `line ${f.line} → ${line}, over chance ${Math.round(f.p * 100)}% → ${Math.round((r.pOverFair ?? 0) * 100)}%` }); }
  if (r.move?.dir) (r.move.dir > 0) === over ? support.push('ESPN BET has moved toward this side since open.') : against.push('ESPN BET has moved away from this side since open.');
  if (r.edge != null && r.edge < 0.01) against.push('Edge under 1 point: Goggle$ and the market nearly agree.');
  if (r.labelBy === 'order') quality.push('Over/under labelled by item order (no ladder to confirm).');
  if (r.updated && linesAt) { const age = (Date.parse(linesAt) - parseEspnTime(r.updated)) / 60000; if (age > 180) quality.push(`ESPN last changed this line ${Math.round(age / 60)} h ago.`); }
  invalidate.push('A late scratch, starting-lineup change or minutes restriction announced after this read.');
  // Fair line: the model's median, and the market's implied median.
  return { facts, support, against, invalidate, quality, fairModel: r.model ? r.model.median : null };
}

// Production ranking (who is projected to do the most) is kept apart from value ranking (where the price is wrong).
export function productionRanking(snapshot, stat) {
  const rows = [];
  for (const g of snapshot?.games || []) for (const p of g.analysis?.players || []) { const pr = M.projectionFor(p, stat); if (pr) rows.push({ name: p.name, team: p.team, mean: r1(pr.mean), min: p.min?.mean ?? null }); }
  return rows.sort((a, b) => b.mean - a.mean);
}
