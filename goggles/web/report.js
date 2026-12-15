// Goggle$ report: turns the line feed, the engine snapshot and the season game logs into one self-contained HTML
// page. Pure functions; the GitHub feed pre-renders the page and the page re-renders itself when it refreshes.
import * as M from './model.js';
import { buildBoard } from './board.js';
import { analyzeRow, indexLogs, productionRanking } from './analysis.js';
import { dfsIndex, marketsFor } from './feed.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const pct = (p) => (p == null ? '–' : Math.round(p * 100) + '%');
const sgn = (x, d = 1) => (x == null ? '–' : (x > 0 ? '+' : '') + x.toFixed(d));
const SHORT = { pts: 'PTS', reb: 'REB', ast: 'AST', fg3m: '3PM', pra: 'PRA', pr: 'P+R', pa: 'P+A', ra: 'R+A', stl: 'STL', blk: 'BLK', tov: 'TOV', stlblk: 'STL+BLK' };
const etTime = (iso) => (iso ? new Date(iso).toLocaleString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' }) + ' ET' : '–');
const etStamp = (iso) => (iso ? new Date(iso).toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' ET' : '–');
const slateLabel = (d) => { const m = String(d || '').replace(/-/g, '').match(/^(\d{4})(\d{2})(\d{2})$/); return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 12)).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) : d || '–'; };
const ageMin = (iso, now) => (iso ? Math.round((now - Date.parse(iso)) / 60000) : null);

export function buildReport({ lines, snapshot, daily, history, record, hist = null, nowMs = Date.now() }) {
  const games = lines?.games || [];
  const gameState = Object.fromEntries(games.map((g) => [g.id, { ...g }]));
  const propStats = Object.entries(lines?.perGame || {}).map(([gameId, s]) => ({ gameId, ...s }));
  const board = buildBoard({ offers: lines?.offers || [], snapshot, gameState, live: lines?.live || {}, names: Object.fromEntries(Object.entries(lines?.names || {}).map(([k, v]) => [k, v.name])),
    teams: Object.fromEntries(Object.entries(lines?.names || {}).map(([k, v]) => [k, v.team])), history: history || {}, propStats, hist, nowMs });
  const logs = indexLogs(daily); const dfs = dfsIndex(lines?.dfs); const mk = [...(lines?.kalshi || []), ...(lines?.polymarket || [])];
  const snapGames = new Map((snapshot?.games || []).map((g) => [String(g.id), g]));
  const snapPlayers = new Map((snapshot?.games || []).flatMap((g) => (g.analysis?.players || []).map((p) => [String(p.id), p])));
  for (const r of board.rows) if (r.verdict === 'ranked' || r.verdict === 'held') r.card = analyzeRow(r, { snapGame: snapGames.get(r.eventId), snapPlayer: snapPlayers.get(r.playerId), logPlayer: logs.get(r.playerId), dfs, kalshi: marketsFor(mk, r.player), history, linesAt: lines?.at });
  const ranked = board.rows.filter((r) => r.verdict === 'ranked');
  const byStat = {}; for (const r of ranked) (byStat[r.stat] = byStat[r.stat] || []).push(r);
  const production = Object.fromEntries(['pts', 'reb', 'ast', 'fg3m', 'pra', 'stl', 'blk'].map((s) => [s, productionRanking(snapshot, s).slice(0, 15)]));
  const ages = { lines: ageMin(lines?.at, nowMs), snapshot: ageMin(snapshot?.generatedAt, nowMs), logs: ageMin(daily?.generatedAt, nowMs) };
  return { at: new Date(nowMs).toISOString(), slateDate: lines?.slateDate || snapshot?.slateDate, games, board, ranked, byStat, production, ages, sources: lines?.sources || {}, record, lines, snapOdds: Object.fromEntries([...snapGames].map(([id, g]) => [id, { details: g.odds?.details || null, total: g.odds?.total ?? null, provider: g.odds?.provider || null, pBlowout: g.analysis?.pBlowout15 ?? null }])), snapshotAt: snapshot?.generatedAt, logsAt: daily?.generatedAt, dfsCount: (lines?.dfs || []).length, marketsCount: mk.length };
}

function rowHtml(r) {
  const id = `p${r.eventId}-${r.playerId}-${r.stat}-${String(r.line).replace('.', '_')}`;
  return `<tr data-f="${esc((r.player + ' ' + r.team + ' ' + r.matchup + ' ' + SHORT[r.stat]).toLowerCase())}"><td>${r.rank}</td><td><a href="#${id}">${esc(r.player)}</a><br><small>${esc(r.team)} · ${esc(r.matchup)}</small></td><td><b class="${r.side}">${(r.side || '').toUpperCase()}</b> ${r.line} ${SHORT[r.stat]}<br><small>${esc(r.price || '')}</small></td><td>${pct(r.pSide)}<br><small>mkt ${pct(r.pMarketSide)}</small></td><td class="${r.edge > 0 ? 'pos' : 'neg'}">${sgn((r.edge ?? 0) * 100)}</td><td><b class="w-${r.word}">${r.score}</b><br><small>${r.word}</small></td></tr>`;
}
const table = (rows) => `<table class="rk"><thead><tr><th>#</th><th>Player</th><th>Pick</th><th>G$ / Mkt</th><th>Edge pts</th><th>Score</th></tr></thead><tbody>${rows.map(rowHtml).join('')}</tbody></table>`;

function cardHtml(r) {
  const c = r.card || {}; const id = `p${r.eventId}-${r.playerId}-${r.stat}-${String(r.line).replace('.', '_')}`;
  const li = (a) => (a?.length ? `<ul>${a.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '<p class="mute">None found.</p>');
  return `<details class="card" id="${id}" data-f="${esc((r.player + ' ' + r.team + ' ' + r.matchup + ' ' + SHORT[r.stat]).toLowerCase())}"><summary><b>${esc(r.player)}</b> ${(r.side || '').toUpperCase()} ${r.line} ${SHORT[r.stat]} <span class="w-${r.word}">${r.word} ${r.score}</span><br><small>${esc(r.team)} · ${esc(r.matchup)} · ${r.gameState === 'in' ? 'LIVE' : etTime(r.tip)} · ${esc(r.status || '')}</small></summary>
  <div class="verdict">${esc(r.why?.[0] || '')}</div>
  <div class="kv"><div><small>Goggle$ chance (${r.side})</small><b>${pct(r.pSide)}</b></div><div><small>No-vig market chance</small><b>${pct(r.pMarketSide)}</b></div><div><small>Edge / EV at ${esc(r.price || '')}</small><b>${sgn((r.edge ?? 0) * 100)} pts / ${sgn((r.ev ?? 0) * 100, 0)}%</b></div>
  <div><small>Projected (10% / median / 90%)</small><b>${r.model?.p10 ?? '–'} / ${r.model?.median ?? '–'} / ${r.model?.p90 ?? '–'}</b></div><div><small>Model mean · market-implied mean</small><b>${r.model?.mean ?? '–'} · ${r.marketMean != null ? r.marketMean.toFixed(1) : '–'}</b></div><div><small>Over / under price · opened</small><b>${esc(r.overAm)} / ${esc(r.underAm)} · ${r.openLine ?? '–'}</b></div></div>
  <h4>Supports the ${r.side}</h4>${li(c.support)}<h4>Argues against it</h4>${li(c.against)}<h4>Would change the call</h4>${li(c.invalidate)}
  <h4>Evidence</h4><table class="ev">${(c.facts || []).map((f) => `<tr><td>${esc(f.k)}</td><td>${esc(f.v)}</td></tr>`).join('')}</table>
  <h4>Data quality</h4>${li([...(c.quality || []), ...(r.flags || []).map((f) => `Flag: ${f.t}`)])}
  <p class="mute">Sides labelled by ${esc(r.labelBy)} · book margin ${r.margin != null ? (r.margin * 100).toFixed(1) + '%' : '–'} · ESPN line time ${esc(r.updated || '–')} UTC</p></details>`;
}

export function renderReport(R) {
  const f = R.board.funnel; const top = R.ranked.slice(0, 12);
  const strong = R.ranked.filter((r) => r.score >= 50).length;
  const src = Object.entries(R.sources).map(([k, v]) => `<tr><td>${esc(k)}</td><td class="${v.status === 200 ? 'pos' : 'neg'}">${esc(v.status)}</td><td>${v.bytes ? Math.round(v.bytes / 1024) + ' KB' : ''}</td></tr>`).join('');
  const espnOk = R.games.filter((g) => g.state !== 'post').every((g) => R.lines?.perGame?.[g.id]?.ok);
  const rec = R.record;
  return `<header><h1>Goggle$</h1><p>NBA player props vs the live market · ${esc(slateLabel(R.slateDate))} slate · built ${etStamp(R.at)}</p>
  <p class="mute">Lines read ${etStamp(R.lines?.at)} (${R.ages.lines ?? '–'} min before build) · projections ${etStamp(R.snapshotAt)} · season logs ${etStamp(R.logsAt)}. Research only: Goggle$ never places or links to bets.</p>
  <input id="q" type="search" placeholder="Filter by player, team, game or stat (PTS, REB…)"><button id="refresh" hidden>Refresh live</button><span id="live" class="mute"></span></header>
  <section><h2>Summary</h2><ul>
  <li>${f.itemsRead.toLocaleString()} ESPN BET prop prices read across ${R.games.length} games; ${f.twoWayOffers} two-way props priced. ${f.ranked} ranked, ${f.held} held back for risk, ${f.unmodelled} without a projection, ${f.out} ruled out, ${f.finalGames} from finished games${f.check ? ' (counts add up)' : ' (COUNT MISMATCH)'}.</li>
  <li>${strong} props score Solid (50) or better. The score is the edge over the no-vig market, cut by risk flags; it is not a win probability.</li>
  <li>${espnOk ? 'Every open game has ESPN BET lines.' : '<b>Some open games have no ESPN BET lines</b> (see Sources).'} Cross-market context: ${R.dfsCount} PrizePicks/Underdog lines and ${R.marketsCount} Kalshi/Polymarket NBA markets read; they show on a card only when the player's name matches.</li>
  <li><b>Unproven:</b> the engine's own picks have not beaten the market yet${rec?.model?.logLoss ? ` (log loss ${rec.model.logLoss} vs market ${rec.marketOnSamePicks?.logLoss} on ${rec.graded} graded picks)` : ''}, so every Goggle$ chance is 35% model, 65% market. Treat edges as leads to check, not proof.</li></ul>
  <h3>Top value right now</h3>${top.length ? table(top) : '<p>No props ranked yet.</p>'}</section>
  <section><h2>All rankings (${R.ranked.length})</h2><details><summary>Every ranked prop, best first</summary>${table(R.ranked)}</details>
  <h3>By market</h3>${Object.entries(R.byStat).map(([s, rows]) => `<details><summary>${M.STAT_LABEL[s] || s} · ${rows.length}</summary>${table(rows)}</details>`).join('')}
  <h3>Projected production (not value)</h3><p class="mute">Who the engine expects to produce most, regardless of the line. High production is not a bet; the price decides that.</p>
  ${Object.entries(R.production).map(([s, rows]) => `<details><summary>${M.STAT_LABEL[s]}</summary><table>${rows.map((p, i) => `<tr><td>${i + 1}</td><td>${esc(p.name)} <small>${esc(p.team)}</small></td><td>${p.mean}</td><td><small>${p.min ?? '–'} min</small></td></tr>`).join('')}</table></details>`).join('')}</section>
  <section><h2>Analysis cards</h2><p class="mute">One per ranked or held prop, grouped by game. Tap to open.</p>
  ${R.games.map((g) => { const rows = R.board.rows.filter((r) => r.eventId === g.id && r.card); return `<details class="game"><summary>${esc(g.matchup)} · ${g.state === 'post' ? 'Final' : g.state === 'in' ? 'LIVE ' + esc(g.detail) : etTime(g.date)} · ${esc(g.odds?.details || '')} · ${rows.length} props</summary>${rows.map(cardHtml).join('') || '<p class="mute">No priced props.</p>'}</details>`; }).join('')}</section>
  <section><h2>How the number is made</h2>${METHOD}</section>
  <section><h2>Validation and known weaknesses</h2>${validation(R)}</section>
  <section><h2>Sources (this read)</h2><table>${src}</table><p class="mute">All free and public. No accounts, keys or paid data.</p></section>`;
}

export const METHOD = `<ol>
<li><b>Target.</b> For each prop: the chance the player finishes over the line, the fair line, and the gap to the price. A player's projected production and a prop's value are ranked separately.</li>
<li><b>Minutes first.</b> The Hoop Goggles engine projects minutes from an exponentially weighted average (half-life 5 games), the last 5, role, the team-total fit, game script and blowout odds, foul risk and play chance. Its 10–90% minutes band is widened 1.35× because it ran too narrow on graded slates.</li>
<li><b>Rate per minute.</b> Per-36 rates are shrunk toward position and league priors by sample size (player weight 0.75 falling to 0.55 by game 40), then adjusted for pace and for what the opponent allows to the position (defense-vs-position, about ±3%). Home/away, day of week, month and opponent splits are shown on each card but are not used: they failed an out-of-sample test in the engine's own research.</li>
<li><b>Separate count models per market.</b> Each stat is a negative-binomial count mixed over the minutes distribution, with its own spread: points 7, rebounds 11, assists 9, threes 12, PRA 10 (fitted on the Dec 12 slate). Steals, blocks and turnovers use per-36 rate × minutes with prior spreads that are not fitted yet, and are flagged. Combos add the component means.</li>
<li><b>Market.</b> ESPN BET's two prices are de-vigged with the power method. ESPN does not label over/under, so sides come from the book's own milestone ladder, or from item order (flagged). The market-implied mean is solved from the fair over chance.</li>
<li><b>Bias check.</b> Before pricing, the model's mean is compared with the market's implied mean on every pregame prop. Every projection for a stat is rescaled by that stat's median ratio (6+ pregame props; otherwise the median across all stats), so the model cannot win by being low (or high) on everyone; only player-by-player disagreement is left. Tonight's ratios are listed under Validation.</li>
<li><b>Blend.</b> Goggle$ chance = 35% model, 65% market on the log-odds scale. The weight is set by hand to stay near the market until the pick ledger shows the model beats it.</li>
<li><b>Score.</b> Edge = Goggle$ chance − no-vig chance on the chosen side. Score = 100 × (1 − e^(−edge × quality / 4.5 pts)). Quality starts at 1 and is cut by flags: doubtful ×0.15, questionable ×0.55, play chance under 90% ×0.7, volatile minutes ×0.85, minutes models disagree ×0.85, foul risk ×0.9, under 5 games ×0.65, blowout on a starter's over ×0.85, rate-only projection ×0.6, side by order ×0.95, live in-game ×0.7, model and market more than 30 pts apart ×0.5, vig over 9% ×0.9, market moving against ×0.7, moving with ×1.1. These multipliers are set by hand, not learned. Under 0.3 quality the prop is held, not ranked.</li>
<li><b>Live.</b> During a game the remaining minutes come from the clock, fouls and score margin, and the stat so far is added. Lines ESPN stopped updating at tip are shown but not ranked.</li></ol>`;

export function validation(R) {
  const rec = R.record;
  return `<ul>
<li><b>Pick ledger (out of sample, locked before tip):</b> ${rec ? `${rec.locked} locked, ${rec.graded} graded, ${rec.decided} decided, hit rate ${pct(rec.hitRate)}, flat ROI ${sgn((rec.flatRoi || 0) * 100)}%. Model log loss ${rec.model?.logLoss ?? '–'} vs market ${rec.marketOnSamePicks?.logLoss ?? '–'} on the same picks (lower is better). Status: ${esc(rec.promotion?.status || '–')}.` : 'unavailable in this build.'} The model has not beaten the market; that is why it gets only 35% weight.</li>
<li><b>Projection spread (Dec 12 slate, 156 player-games per stat, in-sample):</b> share of results inside the 10–90% band — points 81%, rebounds 84%, assists 90%, threes 94%, PRA 81% (80% is right). Before the refit, points landed inside it only 68% of the time. This was fitted and checked on the same slate, so it is not yet an out-of-sample result.</li>
<li><b>Bias found tonight (model mean ÷ market mean, median over pregame props):</b> ${Object.entries(R.board.bias || {}).map(([s, b]) => `${SHORT[s]} ${b.medianRatio} (n=${b.n})`).join(', ') || '–'}. Below 1 means the engine projected lower than the market. These were corrected before pricing; a stat this far off is a warning about the engine, not an edge.</li>
<li><b>Side labelling:</b> ESPN's item order agreed with the milestone ladder on ${R.board.rows.length ? Object.values(R.lines?.perGame || {}).reduce((a, g) => a + (g.orderAgreesWithLadder || 0), 0) : 0} of ${Object.values(R.lines?.perGame || {}).reduce((a, g) => a + (g.orderAgreesWithLadder || 0) + (g.orderDisagrees || 0), 0)} checkable props tonight.</li>
<li><b>Engine game model:</b> labelled unbacktested by the engine itself (log loss 0.662 on 316 games, in-season fit).</li>
<li><b>Not validated at all:</b> the confidence-score multipliers, the steals/blocks/turnovers spreads, and the cross-market (PrizePicks, Underdog, Kalshi) signals. They are shown as context, not proof.</li>
<li><b>Do not trust it when:</b> a lineup changes after the read; a player returns from injury (minutes caps are guessed); a game turns into a blowout; ESPN froze a line; the player has under 10 games.</li>
<li><b>Not built yet:</b> previous-season and career weighting (the season log starts this season), on/off and lineup combinations beyond the engine's teammate-absence (WOWY) module, travel and schedule density beyond back-to-backs, and individual defender matchups. These are missing, not hidden.</li></ul>`;
}
