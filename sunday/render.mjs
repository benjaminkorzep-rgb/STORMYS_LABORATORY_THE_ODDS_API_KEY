// Renders a slate snapshot (v1 engine + v2 display modules) into plain markdown pregame reports.
// Pure function: no network. Used by sunday/build-slate.mjs.
const r = (x, n = 1) => (x == null || !Number.isFinite(Number(x)) ? null : Math.round(Number(x) * 10 ** n) / 10 ** n);
const pc = x => (x == null ? '—' : `${Math.round(x * 100)}%`);
const sgn = x => (x == null ? '—' : `${x > 0 ? '+' : ''}${x}`);
const et = iso => new Date(iso).toLocaleString('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: '2-digit' }) + ' ET';
export const slug = g => `${g.away.abbr}-at-${g.home.abbr}`.toLowerCase();

export function lineStatus(g) {
  const o = g.odds;
  if (!o || (o.spreadHome == null && o.total == null && o.mlHome == null)) return { posted: false, text: 'No line posted on ESPN yet' };
  const miss = [o.spreadHome == null && 'spread', o.total == null && 'total', o.mlHome == null && 'moneyline'].filter(Boolean);
  return { posted: true, partial: miss.length > 0, missing: miss, text: `${o.provider || 'ESPN'}: ${g.home.abbr} ${sgn(o.spreadHome)}, total ${o.total ?? '—'}, ML ${g.home.abbr} ${sgn(o.mlHome)} / ${g.away.abbr} ${sgn(o.mlAway)}${miss.length ? ` (missing ${miss.join(', ')})` : ''}` };
}

const leanATS = (g, a) => {
  if (a?.cover?.pHome == null || g.odds?.spreadHome == null) return null;
  const home = a.cover.pHome >= 0.5; const p = home ? a.cover.pHome : 1 - a.cover.pHome;
  return { side: home ? g.home.abbr : g.away.abbr, line: home ? g.odds.spreadHome : -g.odds.spreadHome, p };
};
const leanOU = (g, a) => (a?.over?.p == null || g.odds?.total == null ? null : { side: a.over.p >= 0.5 ? 'Over' : 'Under', line: g.odds.total, p: a.over.p >= 0.5 ? a.over.p : 1 - a.over.p });

// Normal approximation of a projection from its 10th/90th percentiles, for a rough P(over line).
const pOver = (pr, line) => { const sd = Math.max(0.5, (pr.p90 - pr.p10) / 2.563); const z = (line - pr.mean) / sd; return 1 - 0.5 * (1 + erf(z / Math.SQRT2)); };
function erf(x) { const t = 1 / (1 + 0.3275911 * Math.abs(x)); const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x); return x >= 0 ? y : -y; }

export function propCalls(g, offers = []) {
  const byId = new Map((g.analysis?.players || []).map(p => [String(p.id), p]));
  return offers.map(o => {
    const p = byId.get(String(o.playerId)); const pr = p?.proj?.[o.market]; if (!pr) return null;
    const po = pOver(pr, o.line); const side = po >= 0.5 ? 'over' : 'under';
    return { player: p.name, team: p.team, market: o.market, line: o.line, openLine: o.openLine ?? null, mean: pr.mean, p10: pr.p10, p90: pr.p90, side, pSide: side === 'over' ? po : 1 - po, prices: o.prices || [o.overPrice, o.underPrice], pPlay: p.pPlay, minMean: p.min?.mean };
  }).filter(Boolean).sort((a, b) => b.pSide - a.pSide);
}

export function gameReport(g, snap, offers = []) {
  const a = g.analysis || {}, v2 = a.v2 || {}; const L = []; const ls = lineStatus(g);
  L.push(`# ${g.away.abbr} at ${g.home.abbr} — ${et(g.date)}`, '');
  L.push(`Prepared ${snap.generatedAt} from ESPN data (free). Engine ${a.engineVersion || '—'} with v2 research modules attached for display. **Unlocked prep, not a pick**: the live pick logger locks picks inside 6 hours of tip from the snapshot job's fresh lines.`, '');
  L.push(`**Line:** ${ls.text}${g.odds?.open ? ` · opened ${g.home.abbr} ${sgn(g.odds.open.spreadHome)}, total ${g.odds.open.total ?? '—'}` : ''}`, '');
  if (g.venue?.name || g.tv) L.push(`**Venue / TV:** ${[g.venue?.name, g.tv].filter(Boolean).join(' · ')}`, '');
  if (!a.wp) { L.push('_Engine did not produce an analysis for this game._', g.engineError ? `Error: ${g.engineError}` : '', ''); return L.join('\n'); }
  L.push('## Model vs market', '', '| | Model | Market |', '|---|---|---|',
    `| ${g.home.abbr} win chance | ${pc(a.wp.headline)} (engine alone ${pc(a.wp.model)}) | ${pc(a.wp.market)} |`,
    `| ${g.home.abbr} margin | ${sgn(r(a.margin?.mean))} (80%: ${a.margin?.q?.p10} to ${a.margin?.q?.p90}) | ${g.odds?.spreadHome != null ? sgn(-g.odds.spreadHome) : '—'} |`,
    `| Total | ${r(a.total?.mean)} (80%: ${a.total?.q?.p10}–${a.total?.q?.p90}) | ${g.odds?.total ?? '—'} |`,
    `| Score | ${g.home.abbr} ${r(a.pts?.home)} – ${g.away.abbr} ${r(a.pts?.away)} | |`, '');
  const ats = leanATS(g, a), ou = leanOU(g, a);
  L.push(`**Spread lean:** ${ats ? `${ats.side} ${sgn(ats.line)} at ${pc(ats.p)}` : 'none (no spread posted)'} · **Total lean:** ${ou ? `${ou.side} ${ou.line} at ${pc(ou.p)}` : 'none (no total posted)'} · **Forecast confidence:** ${a.confidence?.grade || '—'} (${a.confidence?.score ?? '—'}; describes sharpness, not betting edge)`, '');
  if (a.wp.disagree) L.push(`> Model and market disagree by more than the usual range on the win chance.`, '');
  // injuries
  const inj = (g.injuries || []).filter(i => !/^active$/i.test(i.status || ''));
  L.push('## Availability', '');
  if (!inj.length) L.push('No one listed on the ESPN injury report.', '');
  else { for (const i of inj) L.push(`- ${i.team || ''} ${i.name}: ${i.status}${i.detail ? ` — ${i.detail}` : ''}`); L.push(''); }
  if ((a.scenarios || []).length > 1) { L.push('Scenarios for uncertain players:', ''); for (const s of a.scenarios.slice(0, 4)) L.push(`- ${s.key} (${pc(s.prob)}): ${g.home.abbr} win ${pc(s.wpHome)}, margin ${sgn(s.margin)}, total ${s.total}`); L.push(''); }
  // players
  L.push('## Player projections', '', 'Mean with 10th–90th percentile range. Minutes include blowout and foul risk.', '');
  for (const side of ['away', 'home']) {
    const ab = g[side].abbr; const ps = (a.players || []).filter(p => p.team === ab && (p.pPlay ?? 0) > 0.2).sort((x, y) => (y.min?.mean || 0) - (x.min?.mean || 0)).slice(0, 9);
    L.push(`**${ab}**`, '', '| Player | Plays | Min | PTS | REB | AST | 3PM | PRA |', '|---|---|---|---|---|---|---|---|');
    const c = s => (s ? `${s.mean} (${s.p10}–${s.p90})` : '—');
    for (const p of ps) L.push(`| ${p.name}${p.starter ? ' *' : ''} | ${pc(p.pPlay)} | ${p.min?.mean ?? '—'} | ${c(p.proj?.pts)} | ${c(p.proj?.reb)} | ${c(p.proj?.ast)} | ${c(p.proj?.fg3m)} | ${c(p.proj?.pra)} |`);
    L.push('');
  }
  // props
  const calls = propCalls(g, offers);
  L.push('## Prop lines vs the model', '');
  if (!offers.length) L.push('ESPN had no player prop lines for this game when this was built. They usually post during the morning.', '');
  else {
    L.push(`${offers.length} ESPN BET lines read. ESPN does not label which of each pair of prices is over or under, so prices are shown as a pair. Model chance uses a normal curve fitted to each projection range. Top 12 by model chance:`, '', '| Player | Market | Line (open) | Model | Lean | Model chance | Prices (unlabelled) |', '|---|---|---|---|---|---|---|');
    for (const x of calls.slice(0, 12)) L.push(`| ${x.player} (${x.team}) | ${x.market.toUpperCase()} | ${x.line}${x.openLine != null && x.openLine !== x.line ? ` (${x.openLine})` : ''} | ${x.mean} (${x.p10}–${x.p90}) | ${x.side} | ${pc(x.pSide)} | ${(x.prices || []).filter(v => v != null).join(' / ') || '—'} |`);
    L.push('');
  }
  // v2 notes
  L.push('## Research modules (v2, unbacktested, display only)', '');
  const tr = v2.teamRatings?.matchup, elo = v2.elo?.elo, ff = v2.fourFactors?.edges?.[0];
  if (tr) L.push(`- Team ratings: ${g.home.abbr} ${sgn(r(tr.margin))} margin, ${pc(tr.winProbHome)} win, total ${r(tr.total)}.`);
  if (elo) L.push(`- Elo: ${g.home.abbr} ${pc(elo.pHome)} win, ${elo.spreadHome >= 0 ? g.home.abbr : g.away.abbr} by ${Math.abs(r(elo.spreadHome))}.`);
  if (v2.scoreDist?.ok) L.push(`- Score distribution: ${g.home.abbr} ${pc(v2.scoreDist.wpHome)} win, overtime ${pc(v2.scoreDist.pOT)}.`);
  if (v2.pace?.pace) L.push(`- Pace: ${r(v2.pace.pace)} possessions (80%: ${r(v2.pace.lo80)}–${r(v2.pace.hi80)}).`);
  if (ff) L.push(`- Biggest four-factor edge: ${ff.team} ${ff.label} (${ff.team} ${ff.teamValue}, ${ff.opponent} allows ${ff.oppAllowed}).`);
  if (v2.blowout?.ok) L.push(`- Blowout risk (15+): ${pc(v2.blowout.pAbs?.['15'])}.`);
  for (const s of ['home', 'away']) for (const sp of (v2.situational?.[s]?.spots || []).slice(0, 2)) L.push(`- Spot, ${v2.situational[s].abbr}: ${sp.label}.`);
  if (v2.referees?.crew?.length) L.push(`- Referees: ${v2.referees.crew.map(x => x.name || x).join(', ')}.`);
  L.push('');
  const paras = g.narrative?.paras || [];
  if (paras.length) { L.push('## Notes from the engine', ''); for (const p of paras.slice(0, 5)) L.push(typeof p === 'string' ? p : (p.text || JSON.stringify(p)), ''); }
  return L.join('\n');
}

export function slateIndex(snap, offersById = {}, extra = {}) {
  const L = [];
  L.push(`# NBA slate — ${snap.slateDate}`, '', `Built ${snap.generatedAt} from free ESPN data on branch \`claude/posthoc-grade-and-sunday\` (engine v1 numbers, v2 research modules attached for display). **This is prep, not locked picks.** The snapshot job on the main branch rebuilds every 20 minutes with fresh lines and injuries, and the pick logger locks inside 6 hours of tip.`, '');
  L.push('| Tip (ET) | Game | Line | Model margin (home) | Model total | Spread lean | Total lean | Props read | Report |', '|---|---|---|---|---|---|---|---|---|');
  const noLine = [];
  for (const g of [...snap.games].sort((a, b) => a.date.localeCompare(b.date))) {
    const a = g.analysis || {}; const ls = lineStatus(g); if (!ls.posted || ls.partial) noLine.push(`${g.away.abbr} at ${g.home.abbr}: ${ls.posted ? `missing ${ls.missing.join(', ')}` : 'no line yet'}`);
    const ats = leanATS(g, a), ou = leanOU(g, a);
    L.push(`| ${et(g.date)} | ${g.away.abbr} at ${g.home.abbr} | ${ls.posted ? `${g.home.abbr} ${sgn(g.odds.spreadHome)}, ${g.odds.total ?? '—'}` : 'not posted'} | ${sgn(r(a.margin?.mean))} | ${r(a.total?.mean) ?? '—'} | ${ats ? `${ats.side} ${sgn(ats.line)} (${pc(ats.p)})` : '—'} | ${ou ? `${ou.side} (${pc(ou.p)})` : '—'} | ${(offersById[g.id] || []).length} | [report](games/${slug(g)}.md) |`);
  }
  L.push('');
  L.push('## Still needs Sunday-morning data', '');
  if (noLine.length) for (const x of noLine) L.push(`- ${x}`); else L.push('- Every game had a spread and total posted when this was built.');
  const noProps = snap.games.filter(g => !(offersById[g.id] || []).length).map(g => `${g.away.abbr} at ${g.home.abbr}`);
  if (noProps.length) L.push(`- No player prop lines yet: ${noProps.join(', ')}.`);
  const q = snap.games.flatMap(g => (g.injuries || []).filter(i => /question|doubt|game-time|day-to-day/i.test(i.status || '')).map(i => `${i.name} (${i.team || g.home.abbr}, ${i.status})`));
  if (q.length) L.push(`- Uncertain players to re-check before lock: ${q.join('; ')}.`);
  L.push('- What refreshes them: the snapshot job on the main branch (every 20 min) re-reads ESPN lines, injuries and summaries; the live pick logger reads prop lines and locks picks only inside 6 hours of each tip.', '');
  if (extra.notes?.length) { L.push('## Build notes', '', ...extra.notes.map(x => `- ${x}`), ''); }
  return L.join('\n');
}
