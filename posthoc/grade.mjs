// POST-HOC CHECK — grades frozen model projections against ESPN final box scores. Not a locked record.
// Writes only under posthoc/<date>/. Never touches the pick-ledger branch.
// Run (needs ESPN egress, e.g. GitHub Actions): node posthoc/grade.mjs posthoc/2026-12-12
// Env: WAIT_MINUTES (default 0) — poll the scoreboard every 5 min until every game is final, up to this long.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { espnScoreboard, espnSummary, espnPropBets } from '../core/adapters/espn.js';
import { parseBoxPlayers, parsePickcenter } from '../engine/backfill.mjs';
import { readPropLines } from './lib/espn-prop-lines.js';

const dir = process.argv[2];
const P = JSON.parse(readFileSync(join(dir, 'projections.json'), 'utf8'));
const WAIT = Number(process.env.WAIT_MINUTES || 0);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const r = (x, n = 1) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10 ** n) / 10 ** n);
const STATS = ['pts', 'reb', 'ast', 'fg3m', 'pra'];

// 1) wait for finals
const deadline = Date.now() + WAIT * 60e3;
let events = [];
for (;;) {
  const sb = await espnScoreboard(fetch, { date: P.slateDate });
  if (!sb.ok) throw new Error(`scoreboard failed: ${sb.status} ${sb.error || ''}`);
  events = sb.data.events || [];
  const open = events.filter(e => e.status?.type?.state !== 'post');
  console.log(new Date().toISOString(), `final ${events.length - open.length}/${events.length}`, open.map(e => `${e.shortName} ${e.status?.type?.shortDetail}`).join('; '));
  if (!open.length || Date.now() > deadline) break;
  await sleep(5 * 60e3);
}
const evById = new Map(events.map(e => [String(e.id), e]));

// 2) grade
const games = [], playerRows = [], lineRows = [];
for (const g of P.games) {
  const ev = evById.get(g.id);
  const comp = ev?.competitions?.[0];
  const final = ev?.status?.type?.state === 'post';
  if (!final) { games.push({ id: g.id, matchup: `${g.away}@${g.home}`, final: false, excluded: g.excluded, flags: g.flags }); continue; }
  const sc = side => Number(comp.competitors.find(c => c.homeAway === side)?.score);
  const hs = sc('home'), as = sc('away'), margin = hs - as, total = hs + as;
  const m = g.model;
  // summary first: box score, and the closing line when the snapshot had none saved for this game
  const sum = await espnSummary(fetch, { eventId: g.id }); await sleep(300);
  let mk = g.market || {}, lineSource = 'pre-game ESPN line saved in the snapshot';
  if (mk.spreadHome == null && mk.total == null) { const pc = sum.ok ? parsePickcenter(sum.data) : null; if (pc) { mk = { spreadHome: pc.spreadHome, total: pc.total }; lineSource = 'closing line read from ESPN after the game (none saved in the snapshot)'; } }
  const pickHome = m.wpHome != null ? m.wpHome > 0.5 : null;
  const ats = (mk.spreadHome != null && (m.cover?.pHome != null || m.marginHome != null)) ? (() => {
    const res = margin + mk.spreadHome; const pickH = m.cover?.pHome != null ? m.cover.pHome > 0.5 : m.marginHome + mk.spreadHome > 0;
    const pickLine = pickH ? mk.spreadHome : -mk.spreadHome;
    return { line: mk.spreadHome, pick: pickH ? g.home : g.away, pickLine, pPick: m.cover?.pHome != null ? r(pickH ? m.cover.pHome : 1 - m.cover.pHome, 3) : null, basis: m.cover?.pHome != null ? 'engine cover probability' : 'model mean margin vs line', result: res === 0 ? 'push' : ((res > 0) === pickH ? 'hit' : 'miss') };
  })() : null;
  const ou = (mk.total != null && (m.over?.p != null || m.total != null)) ? (() => {
    const pickO = m.over?.p != null ? m.over.p > 0.5 : m.total > mk.total; const d = total - mk.total;
    return { line: mk.total, pick: pickO ? 'over' : 'under', pPick: m.over?.p != null ? r(pickO ? m.over.p : 1 - m.over.p, 3) : null, result: d === 0 ? 'push' : ((d > 0) === pickO ? 'hit' : 'miss') };
  })() : null;
  const gr = { id: g.id, matchup: `${g.away}@${g.home}`, final: true, excluded: g.excluded, flags: g.flags, score: `${g.away} ${as} – ${g.home} ${hs}`, lineSource,
    winner: { pick: pickHome == null ? null : pickHome ? g.home : g.away, wpPick: r(pickHome ? m.wpHome : 1 - m.wpHome, 3), result: pickHome == null ? null : (margin > 0) === pickHome ? 'hit' : 'miss' },
    ats, ou, marginErr: r(margin - m.marginHome, 1), totalErr: r(total - m.total, 1), modelMargin: m.marginHome, modelTotal: m.total, actualMargin: margin, actualTotal: total };
  games.push(gr);

  // players
  const box = new Map(parseBoxPlayers(sum.ok ? sum.data?.boxscore : null).map(p => [String(p.id), p]));
  for (const p of g.players) {
    const b = box.get(String(p.id));
    const row = { game: gr.matchup, excluded: g.excluded, id: p.id, name: p.name, team: p.team, pPlay: p.pPlay, minProj: p.min?.mean ?? null, found: !!b };
    if (!b) { playerRows.push({ ...row, played: null }); continue; }
    row.played = !b.dnp && (b.min ?? 0) > 0; row.minActual = b.min ?? 0;
    const act = { pts: b.pts, reb: b.reb, ast: b.ast, fg3m: b.fg3m, pra: (b.pts ?? 0) + (b.reb ?? 0) + (b.ast ?? 0) };
    row.stats = {};
    if (row.played) for (const s of STATS) {
      const pr = p.proj?.[s]; if (!pr || act[s] == null) continue;
      row.stats[s] = { actual: act[s], mean: pr.mean, p10: pr.p10, p90: pr.p90, err: r(act[s] - pr.mean, 1), inBand: act[s] >= pr.p10 && act[s] <= pr.p90 };
    }
    playerRows.push(row);
  }

  // prop lines, fetched now (after the game). Labelled as such; may be stale, closing, or gone.
  const pb = await espnPropBets(fetch, { eventId: g.id }); await sleep(300);
  const { offers, stats } = pb.ok ? readPropLines(pb.data, { gameId: g.id }) : { offers: [], stats: { error: pb.status } };
  gr.propLines = { fetched: pb.ok, status: pb.status, ...stats };
  for (const o of offers) {
    const pr = playerRows.find(x => x.game === gr.matchup && String(x.id) === String(o.playerId));
    const st = pr?.stats?.[o.market]; if (!st) continue;
    const call = st.mean > o.line ? 'over' : st.mean < o.line ? 'under' : null; if (!call) continue;
    const res = st.actual === o.line ? 'push' : ((st.actual > o.line) === (call === 'over') ? 'hit' : 'miss');
    lineRows.push({ game: gr.matchup, excluded: g.excluded, player: pr.name, market: o.market, line: o.line, mean: st.mean, call, actual: st.actual, result: res, edge: r(Math.abs(st.mean - o.line), 1) });
  }
}

// 3) aggregate
const head = rows => rows.filter(x => !x.excluded);
const rate = (arr, key = 'result') => { const h = arr.filter(x => x?.[key] === 'hit').length, m = arr.filter(x => x?.[key] === 'miss').length, p = arr.filter(x => x?.[key] === 'push').length; return { hit: h, miss: m, push: p, n: h + m, rate: h + m ? r(100 * h / (h + m), 1) : null }; };
const fin = games.filter(g => g.final);
const gameSummary = scope => ({ winner: rate(scope.map(g => g.winner)), ats: rate(scope.map(g => g.ats).filter(Boolean)), ou: rate(scope.map(g => g.ou).filter(Boolean)),
  marginMAE: r(scope.reduce((s, g) => s + Math.abs(g.marginErr), 0) / (scope.length || 1), 1), totalMAE: r(scope.reduce((s, g) => s + Math.abs(g.totalErr), 0) / (scope.length || 1), 1), games: scope.length });
const byStat = rows => Object.fromEntries(STATS.map(s => {
  const xs = rows.filter(x => x.played && x.stats?.[s]).map(x => x.stats[s]);
  return [s, { n: xs.length, bandHitPct: xs.length ? r(100 * xs.filter(x => x.inBand).length / xs.length, 1) : null, bandTarget: 80,
    mae: xs.length ? r(xs.reduce((a, x) => a + Math.abs(x.err), 0) / xs.length, 2) : null, bias: xs.length ? r(xs.reduce((a, x) => a + x.err, 0) / xs.length, 2) : null,
    overBand: xs.filter(x => x.actual > x.p90).length, underBand: xs.filter(x => x.actual < x.p10).length }];
}));
const linesBy = rows => Object.fromEntries(STATS.map(s => [s, rate(rows.filter(x => x.market === s))]).concat([['all', rate(rows)]]));
const minutesMisses = head(playerRows).filter(x => x.found && x.minProj != null && ((x.minProj >= 20 && (x.minActual ?? 0) < 10) || (x.pPlay >= 0.85 && x.played === false)));
const bigMisses = head(playerRows).filter(x => x.played && x.minProj >= 18).flatMap(x => ['pts', 'pra'].map(s => x.stats?.[s] && !x.stats[s].inBand ? { name: x.name, team: x.team, game: x.game, stat: s, ...x.stats[s], minProj: x.minProj, minActual: x.minActual } : null)).filter(Boolean)
  .sort((a, b) => Math.abs(b.err) - Math.abs(a.err)).slice(0, 12);

const out = {
  label: 'POST-HOC CHECK OF THE MODEL — projections were captured after tip for most games; this is NOT a locked record and is NOT in the pick-ledger',
  slateDate: P.slateDate, gradedAt: new Date().toISOString(), projectionsFrom: { snapshotGeneratedAt: P.snapshotGeneratedAt, sha256: P.snapshotSha256 },
  finals: `${fin.length}/${P.games.length}`,
  headline: { scope: 'games not marked CONTAMINATED', games: gameSummary(head(fin)), playersByStat: byStat(head(playerRows)), propLinesByStat: linesBy(head(lineRows)) },
  allGames: { games: gameSummary(fin), playersByStat: byStat(playerRows), propLinesByStat: linesBy(lineRows) },
  minutesMisses, bigMisses, games, players: playerRows, propLineCalls: lineRows,
};
writeFileSync(join(dir, 'grades.json'), JSON.stringify(out, null, 1));

// 4) markdown report
const L = [];
const pct = x => (x.rate == null ? '—' : `${x.hit}-${x.miss}${x.push ? `-${x.push}` : ''} (${x.rate}%)`);
L.push(`# Post-hoc check — NBA ${P.slateDate}`, '', `> **POST-HOC CHECK, NOT A LOCKED RECORD.** The model's numbers for this slate were captured from the ${P.snapshotGeneratedAt} snapshot, after most games had tipped. They are graded here only to learn how the model behaves. Nothing here is in the pick-ledger.`, '');
L.push(`Graded ${out.gradedAt} against ESPN final box scores. Finals: ${out.finals}.`, '');
const H = out.headline;
L.push('## Headline (excludes contaminated games)', '', '| Call | Record |', '|---|---|',
  `| Winner (model win prob > 50%) | ${pct(H.games.winner)} |`, `| Against the spread (pre-game ESPN line) | ${pct(H.games.ats)} |`, `| Over/under (pre-game ESPN total) | ${pct(H.games.ou)} |`,
  `| Margin error (avg, pts) | ${H.games.marginMAE} |`, `| Total error (avg, pts) | ${H.games.totalMAE} |`, '');
L.push('## Player projections by stat', '', 'Band = the model\'s 10th–90th percentile range; a well-calibrated model lands about 80% inside it.', '', '| Stat | Players | In band | Avg miss | Bias (actual − proj) | Above band | Below band |', '|---|---|---|---|---|---|---|');
for (const s of STATS) { const x = H.playersByStat[s]; L.push(`| ${s.toUpperCase()} | ${x.n} | ${x.bandHitPct ?? '—'}% | ${x.mae ?? '—'} | ${x.bias ?? '—'} | ${x.overBand} | ${x.underBand} |`); }
L.push('');
const pl = H.propLinesByStat;
L.push('## Versus prop lines', '', 'Lines are the ESPN BET player-prop lines ESPN still served after the games (most likely the last pre-game lines; not saved before tip, so not verified). The model\'s lean is its mean versus the line.', '');
if (!pl.all.n) L.push('ESPN served no readable player prop lines for these games after they finished.', '');
else { L.push('| Stat | Record |', '|---|---|'); for (const s of [...STATS, 'all']) if (pl[s].n) L.push(`| ${s.toUpperCase()} | ${pct(pl[s])} |`); L.push(''); }
L.push('## Games', '', '| Game | Final | Winner | ATS | O/U | Margin err | Total err | Note |', '|---|---|---|---|---|---|---|---|');
for (const g of games) {
  if (!g.final) { L.push(`| ${g.matchup} | not final at grading | | | | | | ${g.excluded ? 'contaminated' : ''} |`); continue; }
  L.push(`| ${g.matchup} | ${g.score} | ${g.winner.pick} ${g.winner.result} | ${g.ats ? `${g.ats.pick} ${g.ats.pickLine > 0 ? '+' : ''}${g.ats.pickLine}, ${g.ats.result}` : '—'} | ${g.ou ? `${g.ou.pick} ${g.ou.line}, ${g.ou.result}` : '—'} | ${g.marginErr} | ${g.totalErr} | ${g.excluded ? 'contaminated, excluded' : g.flags.length ? 'captured after tip' : 'captured before tip'}${g.lineSource.startsWith('closing') ? '; line read after game' : ''} |`);
}
L.push('', '## Misses that matter', '');
if (minutesMisses.length) { L.push('**Minutes / availability misses** (projected 20+ min but played under 10, or expected to play and did not):', ''); for (const x of minutesMisses) L.push(`- ${x.name} (${x.team}, ${x.game}): projected ${x.minProj} min, played ${x.minActual ?? 0}`); L.push(''); }
if (bigMisses.length) { L.push('**Largest points / PRA misses outside the band** (rotation players):', ''); for (const x of bigMisses) L.push(`- ${x.name} (${x.team}, ${x.game}) ${x.stat.toUpperCase()}: projected ${x.mean} (${x.p10}–${x.p90}), actual ${x.actual}; minutes ${x.minProj} proj vs ${x.minActual}`); L.push(''); }
const gm = [...head(fin)].sort((a, b) => Math.abs(b.totalErr) - Math.abs(a.totalErr))[0];
if (gm) L.push(`**Biggest total miss:** ${gm.matchup}, model ${gm.modelTotal} vs actual ${gm.actualTotal}.`, '');
L.push('## Caveats', '', ...P.games.filter(g => g.flags.length).map(g => `- ${g.away}@${g.home}: ${g.flags.join('; ')}`), '- Saturday prop lines were never saved before tip, so player grading is against the model\'s own ranges, plus any lines ESPN still served after the games.', '- Most of the model\'s spread and total leans were within a few points of 50%, so they are close to coin flips.', '- Small sample: one night. Use it to spot patterns, not to judge the model.', '');
writeFileSync(join(dir, 'REPORT.md'), L.join('\n'));
console.log(L.join('\n'));
