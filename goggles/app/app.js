// Goggle$ phone app. Reads one JSON payload (report.json) from the free GitHub feed and renders it as a
// native-feeling iPhone app: tabs, pick cards, filters and a detail sheet. Research only; it never links to bets.
import * as L from './logic.js';
import { BACKTEST } from './backtest.js';

const DATA_URL = 'https://raw.githubusercontent.com/benjaminkorzep-rgb/STORMYS_LABORATORY_THE_ODDS_API_KEY/goggles-lines/report.json';
const KEY_DATA = 'goggles.payload.v1'; const KEY_UI = 'goggles.ui.v2';
const PAGE = 60;
const $ = (s) => document.querySelector(s);
const { esc } = L;

let P = null; let ui = L.normalizeUi(load(KEY_UI)); let shown = PAGE; let loading = false; let heldOpen = false; let q = '';

function load(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } }
function save(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage full or private mode */ } }

// ---------- pieces ----------
const wordClass = (w) => `w-${String(w || 'Pass').replace(/[^A-Za-z]/g, '')}`;
const sideTxt = (r) => (r.side ? r.side.toUpperCase() : '');
const gameOf = (id) => (P?.games || []).find((g) => g.id === id);

function rowCard(r) {
  const g = gameOf(r.e);
  const when = r.gameState === 'in' ? `<span class="live">LIVE</span> ${esc(L.gameLabel(g))}` : r.gameState === 'post' ? 'Final' : esc(L.fmtTimeET(r.tip));
  const held = r.verdict === 'held'; const c = L.callOf(r);
  const bar = c.pSide != null && c.pMkt != null ? `<div class="bars"><div class="bar g" style="width:${Math.round(c.pSide * 100)}%"></div><div class="bar m" style="width:${Math.round(c.pMkt * 100)}%"></div></div>` : '';
  const cal = r.bt?.pCal != null ? `Calibrated chance ${L.fmtPct(r.bt.pCal)} · return ${L.fmtEv(r.bt.evCal)}` : '';
  const badge = c.src === 'bt' ? `<div class="score rank ${c.pick ? 'w-Strong' : (c.ev ?? 0) > 0 ? 'w-Lean' : 'w-Pass'}"><b>#${esc(c.rank ?? '–')}</b><small>${c.pick ? 'Pick' : (c.ev ?? 0) > 0 ? 'Lean' : 'Pass'}</small></div>`
    : `<div class="score ${wordClass(r.word)}"><b>${held ? '–' : r.score}</b><small>${esc(r.word)}</small></div>`;
  return `<button class="pick ${c.pick ? 'btpick' : ''}" data-id="${esc(r.id)}">
  <div class="top"><div class="who"><b>${esc(r.player)}</b><small>${esc(r.team)} · ${esc(r.matchup)} · ${when}</small></div>${badge}</div>
  <div class="call"><span class="side ${esc(c.side)}">${esc((c.side || '').toUpperCase())}</span> <b>${esc(r.line)}</b> ${esc(r.short)} <span class="price">${esc(L.fmtOdds(c.price))}</span></div>
  <div class="nums"><span>Model <b>${L.fmtPct(c.pSide)}</b></span><span>Market <b>${L.fmtPct(c.pMkt)}</b></span><span class="${(c.ev ?? 0) > 0 ? 'pos' : 'neg'}">Return ${L.fmtEv(c.ev)}</span></div>
  ${bar}<div class="reason">${c.src === 'bt' ? cal : 'Backtest model: not enough games this season'}</div></button>`;
}

function list(rows, emptyText) {
  if (!rows.length) return `<p class="empty">${esc(emptyText)}</p>`;
  const more = rows.length > shown ? `<button class="more" data-more="1">Show ${Math.min(PAGE, rows.length - shown)} more of ${rows.length - shown}</button>` : '';
  return `<div class="list">${rows.slice(0, shown).map(rowCard).join('')}</div>${more}`;
}

function chips(name, items, current) {
  return `<div class="chips" role="tablist">${items.map(([v, label]) => `<button class="chip ${String(current) === String(v) ? 'on' : ''}" data-f="${name}" data-v="${esc(v)}">${esc(label)}</button>`).join('')}</div>`;
}

function filterBar(rows, { showGame = true } = {}) {
  const markets = L.marketsPresent(rows);
  const games = (P.games || []).filter((g) => rows.some((r) => r.e === g.id));
  return `<div class="filters">
  ${chips('market', [['all', 'All markets'], ...markets.map((m) => [m, L.SHORT[m]])], ui.market)}
  ${showGame && games.length > 1 ? chips('game', [['all', 'All games'], ...games.map((g) => [g.id, g.matchup])], ui.game) : ''}
  <div class="selects">
    <label>Side<select data-s="side">${[['any', 'Any'], ['over', 'Over'], ['under', 'Under']].map(([v, t]) => `<option value="${v}" ${ui.side === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
    <label>Show<select data-s="show">${[['all', 'Everything'], ['picks', 'Picks only']].map(([v, t]) => `<option value="${v}" ${ui.show === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
    <label>Sort<select data-s="sort">${[['bt', 'Rank'], ['tip', 'Tip time']].map(([v, t]) => `<option value="${v}" ${ui.sort === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
  </div></div>`;
}

// ---------- tabs ----------
function picksView() {
  const S = L.rankSummary(P); const T = BACKTEST.designs[0];
  const f = { market: ui.market, game: ui.game, side: ui.side, show: ui.show, q };
  const rows = L.sortRows(L.filterRows(P.rows, f), ui.sort);
  return `<div class="hero"><p><b>${S.withBt}</b> props ranked tonight · <b>${S.picks}</b> picks (expected return 15%+)</p>
  <p class="mute">Ranked by the backtest model: <b class="${T.test[1] > 0 ? 'pos' : 'neg'}">${T.test[1] > 0 ? '+' : ''}${T.test[1]}% ROI</b> on ${T.test[0]} held-out picks (Nov 24–Dec 14), range ${T.ci[0]}% to +${T.ci[1]}%. Not proven: random picks reach +9% often enough. <button class="linkbtn" data-tab="roi">See full ROI</button></p></div>
  ${filterBar(P.rows)}
  <h2>Full rankings <small>${rows.length}</small></h2>
  ${list(rows, P.rows.length ? 'No props match these filters.' : L.emptyMessage(P))}`;
}

function roiView() {
  const B = BACKTEST; const sg = (x) => `<b class="${x > 0 ? 'pos' : x < 0 ? 'neg' : ''}">${x > 0 ? '+' : ''}${x}%</b>`;
  const tbl = (rows) => `<table class="roi"><thead><tr><th></th><th>Picks</th><th>ROI</th></tr></thead><tbody>${rows.map(([k, n, r]) => `<tr><td>${esc(k)}</td><td>${esc(n)}</td><td>${sg(r)}</td></tr>`).join('')}</tbody></table>`;
  const rec = P?.record;
  return `<h2>ROI on past games</h2>
  <p>Every model was tested on <b>${B.data.lines.toLocaleString('en-US')}</b> real ${esc(B.data.book)} lines from all ${B.data.games} games, ${esc(B.data.from)}–${esc(B.data.to)}, graded against the box scores. Tuned on games to ${esc(B.data.tuneTo)}, then scored once on ${esc(B.data.testFrom)}–${esc(B.data.testTo)} (${B.data.testLines.toLocaleString('en-US')} lines), 1 unit per pick at the posted price.</p>
  <div class="list">${B.designs.map((d) => `<div class="pick roi-card ${d.live ? 'btpick' : ''}"><div class="top"><div class="who"><b>${esc(d.name)}</b><small>${esc(d.how)}</small></div><div class="score ${d.test[1] > 0 ? 'w-Strong' : 'w-Pass'}"><b>${d.test[1] > 0 ? '+' : ''}${d.test[1]}%</b><small>test ROI</small></div></div>
   <div class="nums"><span>Test picks <b>${d.test[0]}</b></span><span>Range <b>${d.ci[0]}% to ${d.ci[1] > 0 ? '+' : ''}${d.ci[1]}%</b></span><span>Tuning ${sg(d.tune[1])} <small>(${d.tune[0]})</small></span></div></div>`).join('')}</div>
  <h3>For comparison</h3>${tbl(B.baselines.map((b) => [b.name, b.n.toLocaleString('en-US'), b.roi]))}
  <p class="warn">No model reached +18%. The best, the backtest model, made ${sg(B.designs[0].test[1])} on ${B.designs[0].test[0]} test picks, but random picks on the same lines reach about +9% often enough, so the gain is not proven. The book's cut costs about 6% on every line.</p>
  <h3>Backtest model, test picks by market</h3>${tbl(B.f1.byMarket)}
  <h3>By side</h3>${tbl(B.f1.bySide)}
  <h3>By week</h3>${tbl(B.f1.byWeek)}
  <h3>Stress tests</h3><table class="roi"><tbody>${B.f1.stress.map(([k, r]) => `<tr><td>${esc(k)}</td><td>${sg(r)}</td></tr>`).join('')}</tbody></table>
  <h3>Second test: rivals for each part of the model</h3><p class="mute">Accuracy of the chances on all ${'7,541'} held-out lines (log loss, lower is better; market alone ${B.t2.marketLL}).</p>
  <table class="roi"><thead><tr><th>Part</th><th>Before → after</th><th>Result</th></tr></thead><tbody>${B.t2.parts.map((p) => `<tr><td>${esc(p.part)}<br><small>${esc(p.win)}</small></td><td>${p.ll ? `${p.ll[0]} → ${p.ll[1]}` : `${p.roi[0][0]} picks ${p.roi[0][1]}% vs ${p.roi[1][0]} picks ${p.roi[1][1]}%`}</td><td>${esc(p.shipped)}</td></tr>`).join('')}</tbody></table>
  <p class="warn">${esc(B.t2.verdict)}</p>
  ${rec?.graded ? `<h3>Live record of the old model</h3><p class="mute">${esc(rec.graded)} picks graded since Dec 13. Its chances scored ${esc(rec.modelLogLoss)} against the market's ${esc(rec.marketLogLoss)} (lower is better).</p>` : ''}
  <p class="mute">Backtest run ${esc(B.ranAt)}. Code and full results: docs/backtest-2026-12-15 on branch claude/goggles-backtest. Research only.</p>`;
}

function gamesView() {
  const games = [...(P.games || [])].sort((a, b) => ({ in: 0, pre: 1, post: 2 }[a.state] - { in: 0, pre: 1, post: 2 }[b.state]) || L.parseTime(a.date) - L.parseTime(b.date));
  return `<h2>Games <small>${games.length}</small></h2><div class="list">${games.map((g) => {
    const rows = P.rows.filter((r) => r.e === g.id); const rk = rows.filter((r) => r.verdict === 'ranked');
    const best = L.sortRows(rk, 'score')[0];
    return `<button class="game" data-game="${esc(g.id)}"><div class="top"><b>${esc(g.matchup)}</b><span class="${g.state === 'in' ? 'live' : 'mute'}">${esc(L.gameLabel(g))}</span></div>
    <small>${esc(g.spread || 'No spread')}${g.total != null ? ` · total ${esc(g.total)}` : ''}${g.pBlowout != null ? ` · blowout risk ${L.fmtPct(g.pBlowout)}` : ''}</small>
    <div class="nums"><span>${rows.length} props</span><span>${rk.length} ranked</span>${best ? `<span>Best: ${esc(best.player)} ${sideTxt(best)} ${esc(best.line)} ${esc(best.short)}</span>` : ''}</div>
    ${g.lines || g.state === 'post' ? '' : '<small class="neg">No ESPN BET lines read for this game yet</small>'}</button>`;
  }).join('')}</div>`;
}

function marketsView() {
  const { ranked } = L.splitRows(P.rows);
  const by = L.groupBy(L.sortRows(ranked, 'score'), (r) => r.stat);
  const ms = L.MARKET_ORDER.filter((m) => by.has(m));
  if (!ms.length) return '<h2>Markets</h2><p class="empty">No ranked props right now.</p>';
  return `<h2>Markets</h2>${ms.map((m) => { const rows = by.get(m); const lab = rows[0].statLabel;
    return `<details class="mkt"><summary>${esc(lab)} <small>${rows.length} ranked · best ${rows[0].score}</small></summary><div class="list">${rows.slice(0, 40).map(rowCard).join('')}</div></details>`; }).join('')}`;
}

function playersView() {
  const ps = L.searchPlayers(P.rows, q);
  const prod = Object.entries(P.production || {}).filter(([, a]) => a.length);
  return `<input id="q" type="search" placeholder="Search player, team or game" value="${esc(q)}" autocomplete="off" autocorrect="off" spellcheck="false">
  <h2>Players <small>${ps.length}</small></h2>
  <div class="list">${ps.slice(0, shown).map((p) => `<details class="player"><summary><div class="top"><div class="who"><b>${esc(p.player)}</b><small>${esc(p.team)} · ${esc(p.matchup)}</small></div><small>${p.rows.length} props · ${p.ranked} ranked</small></div></summary><div class="list">${p.rows.map(rowCard).join('')}</div></details>`).join('')}</div>
  ${ps.length > shown ? `<button class="more" data-more="1">Show more players</button>` : ''}
  <h2>Projected production</h2><p class="mute">Who the engine expects to produce most tonight, regardless of any line. This is not betting value; the price decides that.</p>
  ${prod.map(([s, a]) => `<details class="mkt"><summary>${esc(L.SHORT[s] || s)}</summary><ol class="prod">${a.map((x) => `<li><span>${esc(x.name)} <small>${esc(x.team)}</small></span><b>${esc(x.mean)}</b><small>${x.min != null ? esc(x.min) + ' min' : ''}</small></li>`).join('')}</ol></details>`).join('')}`;
}

function infoView() {
  const a = P.ages || {};
  const src = Object.entries(P.sources || {});
  return `<h2>Freshness</h2><div class="kv">
  <div><small>Lines read</small><b>${esc(L.ageLabel(L.ageMinutes(P.linesAt)))}</b></div>
  <div><small>Projections</small><b>${esc(L.ageLabel(L.ageMinutes(P.snapshotAt)))}</b></div>
  <div><small>Season logs</small><b>${esc(L.ageLabel(L.ageMinutes(P.logsAt)))}</b></div>
  <div><small>Page built</small><b>${esc(L.ageLabel(L.ageMinutes(P.at)))}</b></div></div>
  <p class="mute">At build time: lines ${esc(a.lines ?? '–')} min old, projections ${esc(a.snapshot ?? '–')} min, logs ${esc(a.logs ?? '–')} min. The feed reads every 2 minutes on game days, starting 10 AM, 3:30 PM and 9 PM ET.</p>
  <h2>How the number is made</h2><div class="prose">${P.methodHtml || ''}</div>
  <h2>Validation and known weaknesses</h2><div class="prose">${P.validationHtml || ''}</div>
  <h2>Sources this read</h2><div class="src">${src.map(([k, v]) => `<p><span>${esc(k)}</span><b class="${v.status === 200 ? 'pos' : 'neg'}">${esc(v.status)}</b></p>`).join('')}</div>
  <p class="mute">${esc(P.dfsCount ?? 0)} PrizePicks/Underdog lines and ${esc(P.marketsCount ?? 0)} Kalshi/Polymarket NBA markets read. All free and public; no accounts, keys or paid data.</p>
  <p class="disclaimer">Research only. Goggle$ never places or links to bets.</p>`;
}

// ---------- detail sheet ----------
function sheetHtml(r) {
  const c = r.card || {}; const hc = L.callOf(r); const m = r.model || {}; const geo = L.rangeGeometry(m, r.line); const mv = L.lineMove(r);
  const ul = (a, none) => (a?.length ? `<ul>${a.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : `<p class="mute">${none}</p>`);
  const flags = (r.flags || []).map((f) => `<span class="flag k-${esc(f.k)}">${esc(f.t)}</span>`).join('');
  return `<div class="grab"></div><button class="close" data-close="1" aria-label="Close">✕</button>
  <div class="sh-head"><b>${esc(r.player)}</b><small>${esc(r.team)} · ${esc(r.matchup)} · ${esc(r.gameState === 'in' ? 'LIVE ' + L.gameLabel(gameOf(r.e)) : r.gameState === 'post' ? 'Final' : L.fmtTimeET(r.tip))}</small>
  <div class="call big"><span class="side ${esc(hc.side)}">${esc((hc.side || '').toUpperCase())}</span> <b>${esc(r.line)}</b> ${esc(r.statLabel)} <span class="price">${esc(L.fmtOdds(hc.price))}</span></div>
  ${r.bt ? `<div class="score-row"><span class="score rank ${r.bt.pick ? 'w-Strong' : (r.bt.ev ?? 0) > 0 ? 'w-Lean' : 'w-Pass'}"><b>#${esc(r.bt.rank ?? '–')}</b><small>${r.bt.pick ? 'Pick' : (r.bt.ev ?? 0) > 0 ? 'Lean' : 'Pass'}</small></span></div></div>
  <p class="verdict">Backtest model ${L.fmtPct(r.bt.pSide)} vs market ${L.fmtPct(r.bt.pMkt)} on the ${esc(r.bt.side)} ${esc(r.line)}. Calibrated chance ${L.fmtPct(r.bt.pCal)}.</p>`
  : `<div class="score-row"><span class="score ${wordClass(r.word)}"><b>${r.verdict === 'held' ? '–' : r.score}</b><small>${esc(r.word)}</small></span>${r.verdict === 'held' ? `<span class="reason">Held: ${esc(L.heldReason(r))}</span>` : ''}</div></div>
  <p class="verdict">${esc(r.why?.[0] || '')}</p>`}
  ${r.bt ? `<h3>Backtest model</h3><div class="kv"><div><small>Call</small><b>${esc(r.bt.side.toUpperCase())} ${esc(r.line)} at ${esc(L.fmtOdds(r.bt.price))}</b></div><div><small>Rank tonight</small><b>#${esc(r.bt.rank ?? '–')}${r.bt.pick ? ' · Pick' : ''}</b></div>
   <div><small>Model chance · market</small><b>${L.fmtPct(r.bt.pSide)} · ${L.fmtPct(r.bt.pMkt)}</b></div><div><small>Expected return</small><b class="${r.bt.ev > 0 ? 'pos' : 'neg'}">${L.fmtEv(r.bt.ev)}</b></div>
   <div><small>Calibrated chance</small><b>${L.fmtPct(r.bt.pCal)}</b></div><div><small>Calibrated return</small><b class="${(r.bt.evCal ?? 0) > 0 ? 'pos' : 'neg'}">${L.fmtEv(r.bt.evCal)}</b></div>
   <div><small>Recent mean</small><b>${esc(r.bt.mean)}</b></div><div><small>Recent minutes · games used</small><b>${esc(r.bt.min)} · ${esc(r.bt.n)}</b></div></div>
   <p class="mute small">Picks need an expected return of 15%+. On past games this model made +6.5% on 102 test picks (not proven). The calibrated chance is the most accurate chance tested on past games; it rates the model's edge much smaller.</p><h3>Old Goggle$ model (lost the backtest)</h3><p class="mute">Its call: ${esc((r.side || '').toUpperCase())} ${esc(r.line)}, score ${r.verdict === 'held' ? 'held: ' + esc(L.heldReason(r)) : esc(r.score) + ' ' + esc(r.word)}. ${esc(r.why?.[0] || '')}</p>` : ''}
  <div class="kv">
   <div><small>Goggle$ chance</small><b>${L.fmtPct(r.pSide)}</b></div><div><small>Market chance (no vig)</small><b>${L.fmtPct(r.pMkt)}</b></div>
   <div><small>Edge</small><b class="${(r.edge ?? 0) > 0 ? 'pos' : 'neg'}">${L.fmtEdge(r.edge)}</b></div><div><small>Expected return at ${esc(L.fmtOdds(r.price))}</small><b class="${(r.ev ?? 0) > 0 ? 'pos' : 'neg'}">${L.fmtEv(r.ev)}</b></div>
   <div><small>Projection (10% · median · 90%)</small><b>${esc(m.p10 ?? '–')} · ${esc(m.median ?? '–')} · ${esc(m.p90 ?? '–')}</b></div><div><small>Model mean · market implies</small><b>${esc(m.mean ?? '–')} · ${esc(r.marketMean ?? '–')}</b></div>
   <div><small>Projected minutes</small><b>${esc(m.minMean ?? '–')}</b></div><div><small>Over / under price</small><b>${esc(L.fmtOdds(r.overAm))} / ${esc(L.fmtOdds(r.underAm))}</b></div></div>
  ${geo ? `<div class="range"><div class="track"><div class="band" style="left:${geo.p10}%;width:${Math.max(1, geo.p90 - geo.p10)}%"></div><div class="med" style="left:${geo.median}%"></div><div class="ln" style="left:${geo.line}%"><span>line ${esc(r.line)}</span></div></div>
   <small>Shaded: the middle 80% of outcomes the model expects (${esc(m.p10)}–${esc(m.p90)}). White tick: median ${esc(m.median ?? m.mean)}. Gold: the line.${m.rateOnly ? ' Rate-only projection: less reliable.' : ''}</small></div>` : ''}
  <h3>Line movement</h3><p>${mv.moved ? `Line ${esc(mv.from)} → ${esc(mv.to)} (over chance ${L.fmtPct(mv.overFrom)} at ${esc(mv.from)}, ${L.fmtPct(mv.overTo)} at ${esc(mv.to)}).` : `Line unchanged at ${esc(r.line)}; over chance ${L.fmtPct(mv.overFrom)} → ${L.fmtPct(mv.overTo)}.`}${mv.toward ? ` ${mv.toward === 'toward' ? 'The market has moved toward this pick.' : mv.toward === 'away' ? 'The market has moved against this pick.' : 'No real movement.'}` : ''}</p>
  ${r.ladder?.length ? `<h3>Alternate lines (over)</h3><div class="ladder">${r.ladder.map(([o, a]) => `<span class="${o === r.line ? 'on' : ''}">${esc(o)}+ <b>${esc(L.fmtOdds(a))}</b></span>`).join('')}</div>` : ''}
  <h3>Supports the ${esc(r.side || 'pick')}</h3>${ul(c.support, 'Nothing specific found.')}
  <h3>Argues against it</h3>${ul(c.against, 'Nothing specific found.')}
  <h3>Would change the call</h3>${ul(c.invalidate, 'Nothing specific found.')}
  <h3>Evidence</h3><div class="ev">${(c.facts || []).map((f) => `<p><span>${esc(f.k)}</span><b>${esc(f.v)}</b></p>`).join('')}</div>
  <h3>Data quality</h3>${flags ? `<div class="flags">${flags}</div>` : ''}${ul(c.quality, 'No data problems found.')}
  ${(r.why || []).length > 1 ? `<h3>Notes</h3>${ul(r.why.slice(1), '')}` : ''}
  <p class="mute small">Sides labelled by ${esc(r.labelBy || '–')} · book margin ${r.margin != null ? (r.margin * 100).toFixed(1) + '%' : '–'}. Research only.</p>`;
}

function openSheet(id, push = true) {
  const r = P?.rows.find((x) => x.id === id); if (!r) return;
  const sh = $('#sheet'); sh.innerHTML = sheetHtml(r); sh.scrollTop = 0;
  document.body.classList.add('sheet-open'); sh.dataset.id = id;
  if (push) history.pushState({ sheet: id }, '');
}
function closeSheet(pop = true) {
  if (!document.body.classList.contains('sheet-open')) return;
  document.body.classList.remove('sheet-open'); $('#sheet').dataset.id = '';
  if (pop && history.state?.sheet) history.back();
}

// ---------- render ----------
function header() {
  const age = L.ageMinutes(P?.linesAt || P?.at); const lvl = L.staleLevel(age);
  $('#slate').textContent = P ? L.fmtSlateDate(P.slateDate) : '';
  const st = $('#stamp'); st.className = `stamp ${lvl}`;
  st.textContent = loading ? 'Updating…' : P ? `Lines ${L.ageLabel(age)}${lvl === 'red' ? ' · may be stale' : ''}` : 'Loading…';
}

function render() {
  header();
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === ui.tab));
  const main = $('#view');
  if (!P) { main.innerHTML = '<p class="empty">Loading tonight\'s lines…</p>'; return; }
  const v = { picks: picksView, games: gamesView, markets: marketsView, players: playersView, roi: roiView, info: infoView }[ui.tab] || picksView;
  main.innerHTML = v();
}

function setUi(patch, { resetPage = true } = {}) {
  ui = { ...ui, ...patch }; if (resetPage) shown = PAGE; save(KEY_UI, ui); render();
}

// ---------- data ----------
function accept(p, persist) {
  if (!p || !Array.isArray(p.rows)) return false;
  P = p; ui = L.reconcileUi(ui, P); if (persist) save(KEY_DATA, p); return true;
}
async function refresh() {
  if (loading) return; loading = true; header();
  try {
    const r = await fetch(`${DATA_URL}?t=${Date.now()}`, { cache: 'no-store' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const p = await r.json();
    if (!P || p.at !== P.at) { const open = $('#sheet').dataset.id; accept(p, true); render(); if (open) openSheet(open, false); }
    $('#err').hidden = true;
  } catch (e) {
    const el = $('#err'); el.hidden = false; el.textContent = `Couldn't refresh (${e.message}). Showing the last saved read.`;
  } finally { loading = false; header(); }
}

// ---------- events ----------
document.addEventListener('click', (ev) => {
  const t = ev.target.closest('button,summary'); if (!t) return;
  if (t.dataset.tab) { setUi({ tab: t.dataset.tab }); window.scrollTo(0, 0); return; }
  if (t.dataset.f) { setUi({ [t.dataset.f]: t.dataset.v }); return; }
  if (t.dataset.more) { shown += PAGE; render(); return; }
  if (t.dataset.game) { setUi({ tab: 'picks', game: t.dataset.game, market: 'all' }); window.scrollTo(0, 0); return; }
  if (t.dataset.id) { openSheet(t.dataset.id); return; }
  if (t.dataset.close) { closeSheet(); return; }
  if (t.id === 'refresh') { refresh(); return; }
  if (t.tagName === 'SUMMARY' && t.parentElement.classList.contains('heldbox')) { ev.preventDefault(); heldOpen = !heldOpen; render(); }
});
document.addEventListener('change', (ev) => { const s = ev.target.dataset?.s; if (s) setUi({ [s]: s === 'minScore' ? Number(ev.target.value) : ev.target.value }); });
document.addEventListener('input', (ev) => {
  if (ev.target.id !== 'q') return; q = ev.target.value; shown = PAGE;
  const pos = ev.target.selectionStart; render(); const el = $('#q'); el.focus(); try { el.setSelectionRange(pos, pos); } catch { /* ignore */ }
});
$('#scrim').addEventListener('click', () => closeSheet());
window.addEventListener('popstate', () => closeSheet(false));
// Swipe the sheet down from its top to close it.
let y0 = null;
$('#sheet').addEventListener('touchstart', (e) => { y0 = $('#sheet').scrollTop <= 0 ? e.touches[0].clientY : null; }, { passive: true });
$('#sheet').addEventListener('touchend', (e) => { if (y0 != null && e.changedTouches[0].clientY - y0 > 90) closeSheet(); y0 = null; }, { passive: true });
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
setInterval(() => { if (!document.hidden) refresh(); }, 120000);
setInterval(header, 30000);

// ---------- start ----------
accept(load(KEY_DATA), false) || accept(window.__GOGGLES, false);
if (window.__GOGGLES && P && window.__GOGGLES.at > P.at) accept(window.__GOGGLES, false);
render();
refresh();
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('./sw.js').catch(() => {});
