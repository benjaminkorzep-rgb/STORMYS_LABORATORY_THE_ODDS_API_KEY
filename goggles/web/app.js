// Goggle$ phone app. Pulls tonight's slate, every ESPN BET player prop, Hoop Goggles projections and live box
// scores through the Goggle$ Worker, prices each prop on the phone, and ranks all of them.
import * as M from './model.js';
import { parsePropBets } from './lines.js';
import { buildBoard, liveLinesFromSummary } from './board.js';

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const pct = (p) => (p == null ? '–' : Math.round(p * 100) + '%');
const sgn = (x, d = 1) => (x == null ? '–' : (x > 0 ? '+' : '') + x.toFixed(d));
const STAT_SHORT = { pts: 'PTS', reb: 'REB', ast: 'AST', fg3m: '3PM', pra: 'PRA', pr: 'P+R', pa: 'P+A', ra: 'R+A' };
const S = { tab: 'board', stat: 'all', game: 'all', minWord: 'all', side: 'all', q: '', showAll: false, data: null, loading: false, err: null, diag: null };

function slateDateET(d = new Date()) {
  const et = new Date(d.toLocaleString('en-US', { timeZone: 'America/New_York' }));
  if (et.getHours() < 6) et.setDate(et.getDate() - 1); // the board rolls to the next slate at 6 AM ET
  return `${et.getFullYear()}${String(et.getMonth() + 1).padStart(2, '0')}${String(et.getDate()).padStart(2, '0')}`;
}
const tipET = (iso) => new Date(iso).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' }) + ' ET';
async function getJSON(u, ms = 15000) { const r = await fetch(u, { signal: AbortSignal.timeout(ms) }); if (!r.ok) throw new Error(`${u} → ${r.status}`); return r.json(); }
async function pool(tasks, n = 6) { const out = []; let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < tasks.length) { const k = i++; try { out[k] = await tasks[k](); } catch (e) { out[k] = { error: String(e.message || e) }; } } })); return out; }

function parseScoreboard(sb) {
  return (sb.events || []).map((e) => { const c = e.competitions?.[0] || {}; const t = (h) => c.competitors?.find((x) => x.homeAway === h) || {};
    const h = t('home'), a = t('away'); const clock = String(e.status?.displayClock || '12:00').split(':').map(Number);
    return { id: String(e.id), date: e.date, state: e.status?.type?.state || 'pre', detail: e.status?.type?.shortDetail || '', period: e.status?.period || 0,
      clockSec: (clock[0] || 0) * 60 + (clock[1] || 0), home: { abbr: h.team?.abbreviation, id: h.team?.id, score: Number(h.score) || 0 }, away: { abbr: a.team?.abbreviation, id: a.team?.id, score: Number(a.score) || 0 },
      matchup: `${a.team?.abbreviation} @ ${h.team?.abbreviation}`, margin: (Number(h.score) || 0) - (Number(a.score) || 0) }; });
}

function loadHist() { try { return JSON.parse(localStorage.getItem('g$hist') || '{}'); } catch { return {}; } }
function saveHist(h, offers) {
  const now = Date.now();
  for (const o of offers) { const k = `${o.eventId}|${o.playerId}|${o.stat}`; const a = h[k] || (h[k] = []); const last = a[a.length - 1];
    if (!last || last.line !== o.line || Math.abs(last.p - o.pOverFair) >= 0.005 || now - last.t > 30 * 60000) a.push({ t: now, line: o.line, p: +o.pOverFair.toFixed(4) }); if (a.length > 60) a.splice(0, a.length - 60); }
  for (const k of Object.keys(h)) if (now - (h[k].at(-1)?.t || 0) > 2 * 86400000) delete h[k];
  try { localStorage.setItem('g$hist', JSON.stringify(h)); } catch { localStorage.removeItem('g$hist'); }
}

async function load() {
  if (S.loading) return; S.loading = true; $('#refresh').classList.add('spin'); S.err = null;
  try {
    const date = slateDateET();
    const [sb, snap, record] = await Promise.all([getJSON(`/api/scoreboard?dates=${date}`), getJSON('/api/snapshot', 20000).catch((e) => ({ games: [], error: String(e) })), getJSON('/api/record').catch(() => null)]);
    const games = parseScoreboard(sb);
    const open = games.filter((g) => g.state !== 'post');
    const propStats = [], offers = [], ladderOnly = [];
    // Every page of every open game's props.
    const firsts = await pool(open.map((g) => () => getJSON(`/api/props/${g.id}?page=1`)));
    const extra = [];
    firsts.forEach((j, i) => { for (let p = 2; p <= Math.min(9, j?.pageCount || 1); p++) extra.push([i, p]); });
    const more = await pool(extra.map(([i, p]) => () => getJSON(`/api/props/${open[i].id}?page=${p}`)));
    open.forEach((g, i) => {
      const items = [...(firsts[i]?.items || []), ...extra.map((e, k) => (e[0] === i ? more[k]?.items || [] : [])).flat()];
      const r = parsePropBets(items, { eventId: g.id });
      propStats.push({ gameId: g.id, matchup: g.matchup, pages: firsts[i]?.pageCount || (firsts[i]?.error ? 0 : 1), error: firsts[i]?.error || null, ...r.stats });
      offers.push(...r.offers); ladderOnly.push(...r.ladderOnly.map((x) => ({ ...x, eventId: g.id })));
    });
    // Live box scores for games in progress.
    const live = {}; const liveGames = games.filter((g) => g.state === 'in');
    const sums = await pool(liveGames.map((g) => () => getJSON(`/api/summary/${g.id}`)));
    sums.forEach((s) => Object.assign(live, liveLinesFromSummary(s)));
    // Names for players outside the projection list.
    const names = {}, teams = {}; const known = new Set((snap.games || []).flatMap((g) => (g.analysis?.players || []).map((p) => String(p.id))));
    if (offers.some((o) => !known.has(o.playerId))) {
      const tids = [...new Set(games.flatMap((g) => [g.home, g.away]).map((t) => t.id).filter(Boolean))];
      const rosters = await pool(tids.map((t) => () => getJSON(`/api/roster/${t}`)));
      rosters.forEach((r) => { const ab = r?.team?.abbreviation; for (const a of r?.athletes || []) { names[String(a.id)] = a.displayName || a.fullName; teams[String(a.id)] = ab; } });
    }
    const gameState = Object.fromEntries(games.map((g) => [g.id, g]));
    const hist = loadHist(); saveHist(hist, offers);
    const board = buildBoard({ offers, snapshot: snap, gameState, live, names, teams, history: hist, propStats, nowMs: Date.now() });
    S.data = { date, games, snap, record, board, propStats, ladderOnly, at: new Date(), liveGames: liveGames.length, snapAge: snap.generatedAt ? (Date.now() - Date.parse(snap.generatedAt)) / 60000 : null };
    try { localStorage.setItem('g$last', JSON.stringify({ at: Date.now() })); } catch {}
  } catch (e) { S.err = String(e.message || e); }
  S.loading = false; $('#refresh').classList.remove('spin'); render(); schedule();
}
let timer = null;
function schedule() { clearTimeout(timer); const g = S.data?.games || []; const soon = g.some((x) => x.state === 'in' || (x.state === 'pre' && Date.parse(x.date) - Date.now() < 2 * 3600000)); timer = setTimeout(load, soon ? 60000 : 300000); }

// ---------- rendering ----------
const colorFor = (w) => ({ Elite: '#ffd34d', Strong: '#19e38b', Solid: '#53d6a0', Lean: '#5fb3ff', Thin: '#8a97a8', Pass: '#55606f' }[w] || '#55606f');
function card(r) {
  const c = colorFor(r.word), isRanked = r.verdict === 'ranked';
  const gameTxt = r.gameState === 'in' ? '<span class="live">LIVE</span>' : r.tip ? tipET(r.tip) : '';
  const bet = isRanked || r.verdict === 'held' ? `<span class="side ${r.side}">${r.side.toUpperCase()}</span> ${r.line} ${STAT_SHORT[r.stat]}<span class="px">${esc(r.price || '')}</span>` : `${r.line} ${STAT_SHORT[r.stat]}`;
  const nums = r.model ? `<span>G$ <b>${pct(r.pSide)}</b></span><span>Mkt <b>${pct(r.pMarketSide)}</b></span><span>Edge <b class="${r.edge > 0 ? 'pos' : 'neg'}">${sgn(r.edge * 100)}</b></span><span>EV <b class="${r.ev > 0 ? 'pos' : 'neg'}">${sgn(r.ev * 100, 0)}%</b></span><span>Proj <b>${r.model.mean}</b></span>` : `<span>${esc(r.why?.[0] || '')}</span>`;
  return `<div class="card ${r.verdict}" data-k="${esc(r.eventId + '|' + r.playerId + '|' + r.stat + '|' + r.line)}">
    <div><div class="who">#${r.rank} ${esc(r.player)}<small>${esc(r.team)}</small></div><div class="meta">${esc(r.matchup)} · ${gameTxt}</div></div>
    <div class="score" style="--c:${c}"><div class="ring" style="--v:${r.score}"><i>${r.score}</i></div><div class="word">${esc(r.word)}</div></div>
    <div class="bet">${bet}</div>
    <div class="nums">${nums}</div>
    <div class="flags">${(r.flags || []).map((f) => `<span class="f ${f.k}">${esc(f.t)}</span>`).join('')}</div></div>`;
}
function filtered() {
  const rows = S.data?.board.rows || []; const minIdx = M.WORDS.findIndex(([, w]) => w === S.minWord);
  return rows.filter((r) => (S.stat === 'all' || r.stat === S.stat || (S.stat === 'combo' && ['pr', 'pa', 'ra'].includes(r.stat)))
    && (S.game === 'all' || r.eventId === S.game) && (S.side === 'all' || r.side === S.side)
    && (S.minWord === 'all' || (r.verdict === 'ranked' && M.WORDS.findIndex(([, w]) => w === r.word) <= minIdx))
    && (!S.q || (r.player + ' ' + r.team).toLowerCase().includes(S.q.toLowerCase())));
}
function renderBoard() {
  const d = S.data, f = d.board.funnel;
  const chip = (v, l, key = 'stat') => `<button class="chip ${S[key] === v ? 'on' : ''}" data-set="${key}" data-v="${v}">${l}</button>`;
  const rows = filtered(); const shown = S.showAll ? rows : rows.slice(0, 80);
  const rec = d.record?.promotion;
  return `<div class="banner">Research only. Goggle$ never places or links to bets. Prices lean on the market because the in-house model has not yet beaten it${rec ? ` (pick ledger: ${esc(rec.status)})` : ''}.</div>
  <div class="funnel"><span>Lines read <b>${f.itemsRead.toLocaleString()}</b></span><span>Two-way props <b>${f.twoWayOffers}</b></span><span>Ranked <b>${f.ranked}</b></span><span>Held <b>${f.held}</b></span><span>No model <b>${f.unmodelled}</b></span><span>Out <b>${f.out}</b></span><span>Final <b>${f.finalGames}</b></span>
  ${Object.entries(f.byWord).filter(([, n]) => n).map(([w, n]) => `<span style="color:${colorFor(w)}">${w} <b>${n}</b></span>`).join('')}<span>${f.check ? '✓ adds up' : '✗ count mismatch'}</span></div>
  <div class="chips">${chip('all', 'All')}${['pts', 'reb', 'ast', 'fg3m', 'pra'].map((s) => chip(s, STAT_SHORT[s])).join('')}${chip('combo', 'P+R / P+A / R+A')}</div>
  <div class="row2"><select data-sel="game"><option value="all">All games</option>${d.games.map((g) => `<option value="${g.id}" ${S.game === g.id ? 'selected' : ''}>${esc(g.matchup)} · ${g.state === 'in' ? 'LIVE' : g.state === 'post' ? 'Final' : tipET(g.date)}</option>`).join('')}</select>
  <select data-sel="minWord"><option value="all">Every prop</option>${M.WORDS.slice(0, 5).map(([, w]) => `<option ${S.minWord === w ? 'selected' : ''} value="${w}">${w} and up</option>`).join('')}</select>
  <select data-sel="side"><option value="all">Both sides</option><option value="over" ${S.side === 'over' ? 'selected' : ''}>Overs</option><option value="under" ${S.side === 'under' ? 'selected' : ''}>Unders</option></select></div>
  <div class="row2"><input type="search" placeholder="Search player or team" value="${esc(S.q)}" data-q></div>
  ${shown.map(card).join('') || '<div class="empty">No props match these filters.</div>'}
  ${rows.length > shown.length ? `<button class="more" data-more>Showing ${shown.length} of ${rows.length} — show all</button>` : rows.length ? `<p class="note">All ${rows.length} shown.</p>` : ''}`;
}
function renderGames() {
  const d = S.data;
  return d.games.map((g) => { const rows = d.board.rows.filter((r) => r.eventId === g.id); const top = rows.filter((r) => r.verdict === 'ranked').slice(0, 4); const ps = d.propStats.find((p) => p.gameId === g.id);
    const sg = d.snap.games?.find((x) => String(x.id) === g.id); const inj = (sg?.injuries || []).filter((i) => /out|doubt|quest/i.test(i.status));
    return `<div class="game"><div class="hd"><span>${esc(g.matchup)}</span><span>${g.state === 'pre' ? tipET(g.date) : `${g.away.score}–${g.home.score} · ${esc(g.detail)}`}</span></div>
    <p class="note">${ps ? `${ps.pairs} two-way props · ${ps.items} items read over ${ps.pages} page(s) · sides: ${ps.labelledByLadder} by ladder, ${ps.labelledByOrder} by order` : g.state === 'post' ? 'Final' : 'No prop feed'}${sg?.odds ? ` · ${esc(sg.odds.details || '')}, total ${sg.odds.total ?? '–'}` : ''}${sg?.analysis?.pBlowout15 != null ? ` · blowout risk ${pct(sg.analysis.pBlowout15)}` : ''}</p>
    ${top.map((r) => `<div class="mini" data-k="${esc(r.eventId + '|' + r.playerId + '|' + r.stat + '|' + r.line)}"><span>${esc(r.player)} ${r.side} ${r.line} ${STAT_SHORT[r.stat]}</span><span>${r.score} ${r.word}</span></div>`).join('') || '<p class="note">Nothing ranked yet.</p>'}
    ${inj.length ? `<p class="note">Injuries: ${inj.map((i) => `${esc(i.name)} (${esc(i.team)}, ${esc(i.status)})`).join(', ')}</p>` : ''}</div>`; }).join('');
}
function renderMovers() {
  const rows = (S.data.board.rows || []).filter((r) => r.move && (r.move.line || Math.abs(r.move.pOver || 0) >= 0.02 || r.move.sinceFirstSeen?.line || Math.abs(r.move.sinceFirstSeen?.pOver || 0) >= 0.02));
  rows.sort((a, b) => Math.abs(b.move.line) * 0.25 + Math.abs(b.move.pOver || 0) - (Math.abs(a.move.line) * 0.25 + Math.abs(a.move.pOver || 0)));
  return `<p class="note">Since ESPN BET opened each prop (open → now), plus changes this phone has seen between refreshes. Line moves up = market leaning over.</p>
  <table><tr><th>Player</th><th>Prop</th><th>Open → now</th><th>Over chance</th></tr>${rows.map((r) => `<tr data-k="${esc(r.eventId + '|' + r.playerId + '|' + r.stat + '|' + r.line)}"><td>${esc(r.player)}<br><span class="meta">${esc(r.matchup)}</span></td><td>${STAT_SHORT[r.stat]}</td><td>${r.openLine ?? '–'} → <b>${r.line}</b></td><td>${r.move.pOver != null ? sgn(r.move.pOver * 100) + ' pts' : '–'}${r.move.sinceFirstSeen ? `<br><span class="meta">since first seen ${sgn(r.move.sinceFirstSeen.line)} / ${sgn(r.move.sinceFirstSeen.pOver * 100)}</span>` : ''}</td></tr>`).join('')}</table>
  ${rows.length ? '' : '<div class="empty">No line has moved yet.</div>'}`;
}
function renderRecord() {
  const r = S.data.record; const d = S.data;
  const ps = d.propStats.reduce((a, p) => ({ ladder: a.ladder + p.labelledByLadder, agree: a.agree + p.orderAgreesWithLadder, dis: a.dis + p.orderDisagrees, order: a.order + p.labelledByOrder }), { ladder: 0, agree: 0, dis: 0, order: 0 });
  return `<h2>Track record, told straight</h2>
  ${r ? `<table><tr><th></th><th>Model</th><th>Market</th></tr><tr><td>Log loss on the same graded picks (lower is better)</td><td>${r.model?.logLoss ?? '–'}</td><td>${r.marketOnSamePicks?.logLoss ?? '–'}</td></tr>
  <tr><td>Picks locked / graded</td><td colspan="2">${r.locked} / ${r.graded} (${r.decided} decided, hit rate ${pct(r.hitRate)}, flat ROI ${sgn((r.flatRoi || 0) * 100)}%)</td></tr>
  <tr><td>Promotion test</td><td colspan="2">${esc(r.promotion?.status)} — needs 300 graded and to beat the market on log loss and closing-line value</td></tr></table>
  <p class="note">This is the Hoop Goggles pick ledger (locked before tip, hashed, graded after the final). Market baseline: ${r.baseline?.n} Pinnacle props, log loss ${r.baseline?.logLoss}.</p>` : '<p class="note">Ledger unavailable right now.</p>'}
  <h3>What went wrong before, and what Goggle$ does about it</h3><ul class="why">
  <li>The model on its own lost to the market (log loss ${r?.model?.logLoss ?? '0.79'} vs ${r?.marketOnSamePicks?.logLoss ?? '0.71'}; BLACKBOX's Ghost 0.846 vs 0.687). Goggle$ blends ${Math.round(M.MODEL_WEIGHT * 100)}% model with ${Math.round((1 - M.MODEL_WEIGHT) * 100)}% de-vigged market, so its numbers stay near the market unless the model has a strong case.</li>
  <li>Projection ranges were too narrow (points landed in the 10–90% band 68% of the time, not 80%). Goggle$ uses wider count distributions fitted to the Dec 12 results (now about 81%) and widens minutes by ${M.MINUTES_WIDEN}×.</li>
  <li>ESPN does not say which price is the over. Goggle$ labels sides with the book's own milestone ladder: ${ps.ladder} props tonight, and item order agreed with the ladder on ${ps.agree} of ${ps.agree + ps.dis}. ${ps.order} more rely on order and are flagged.</li>
  <li>Minutes misses (players projected for real minutes who sat) drove the worst errors. Injury tags, play chance, split minutes models and small samples all cut the confidence score; doubtful and out players are held, never ranked.</li>
  <li>Earlier pages read props once a day. Goggle$ reads every prop on every page live from the phone, refreshes every minute near tip, and tracks each line from its open.</li></ul>
  <h3>How the score works</h3><p class="note">Edge = Goggle$ chance minus the no-vig market chance on that side. Score = 100 × (1 − e^(−edge × quality / 4.5 pts)). Quality starts at 1 and drops for each risk flag (injury tag ×0.55, under 5 games ×0.65, volatile minutes ×0.85, side by order ×0.85, line moving against ×0.7) and rises ×1.1 when the market is moving our way. Words: Elite 80+, Strong 65+, Solid 50+, Lean 35+, Thin 20+, Pass below.</p>
  <h3>Sources</h3><div id="diag"><button class="more" data-diag>Check every source now</button></div>
  <p class="note">All free: ESPN scoreboard, injuries, box scores and ESPN BET prop lines (with open prices and milestone ladders), Hoop Goggles projections (nba-matchup Worker, GitHub copy as backup), pick ledger from GitHub. No keys, no logins, $0.</p>
  <p class="note">Updated ${d.at.toLocaleTimeString()} · projections ${d.snapAge != null ? Math.round(d.snapAge) + ' min old' : 'age unknown'}.</p>`;
}
function render() {
  const st = $('#status'); const d = S.data;
  if (!d) { st.innerHTML = S.err ? `<span class="bad">Could not load: ${esc(S.err)}</span>` : 'Loading tonight\'s slate…'; return; }
  const live = d.games.filter((g) => g.state === 'in').length, pre = d.games.filter((g) => g.state === 'pre').length;
  st.innerHTML = `<b>${d.games.length} games</b> · ${live ? `<span class="bad">${live} live</span> · ` : ''}${pre} to tip · updated ${d.at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}${d.snapAge > 90 ? ' · <span class="bad">projections ' + Math.round(d.snapAge) + ' min old</span>' : ''}${S.err ? ` · <span class="bad">last refresh failed</span>` : ''}`;
  const v = $('#view');
  v.innerHTML = S.tab === 'board' ? renderBoard() : S.tab === 'games' ? renderGames() : S.tab === 'movers' ? renderMovers() : renderRecord();
  if (S.tab === 'record' && S.diag) $('#diag').innerHTML = diagTable(S.diag);
}
function diagTable(dg) { return `<table class="src">${dg.sources.map((s) => `<tr><td>${esc(s.name)}</td><td class="${s.status === 200 ? 'okc' : 'badc'}">${esc(s.status)}</td><td>${s.bytes ? (s.bytes / 1024).toFixed(0) + ' KB' : ''}</td><td>${s.ms} ms</td></tr>`).join('')}</table><p class="note">Checked ${new Date(dg.at).toLocaleTimeString()} from Cloudflare.</p>`; }

function histogram(r) {
  const pl = r; const pr = S.data.snap.games?.flatMap((g) => g.analysis?.players || []).find((p) => String(p.id) === r.playerId);
  const proj = pr && M.projectionFor(pr, r.stat); if (!proj) return '';
  const pm = M.statPmf({ ...proj, stat: r.stat }); const hi = Math.max(M.quantile(pm, 0.995), Math.ceil(r.line) + 3); const max = Math.max(...pm.slice(0, hi + 1));
  const w = 100 / (hi + 1);
  const bars = Array.from({ length: hi + 1 }, (_, n) => `<rect x="${n * w}" y="${100 - (pm[n] / max) * 92}" width="${w * 0.86}" height="${(pm[n] / max) * 92}" fill="${n > r.line ? '#19e38b' : '#3a4657'}"/>`).join('');
  return `<svg class="dist" viewBox="0 0 100 104" preserveAspectRatio="none">${bars}<line x1="${(r.line + 0.5) * w}" x2="${(r.line + 0.5) * w}" y1="0" y2="104" stroke="#ffd34d" stroke-width=".5"/></svg><p class="note">Goggle$ pregame distribution (green = over ${r.line}). Gold line = the prop line.</p>`;
}
function openSheet(k) {
  const r = S.data.board.rows.find((x) => `${x.eventId}|${x.playerId}|${x.stat}|${x.line}` === k); if (!r) return;
  const hist = loadHist()[`${r.eventId}|${r.playerId}|${r.stat}`] || [];
  $('#sheet-body').innerHTML = `<h2>${esc(r.player)} · ${M.STAT_LABEL[r.stat]} ${r.line}</h2><p class="meta">${esc(r.team)} · ${esc(r.matchup)} · ${r.gameState === 'in' ? 'LIVE' : r.tip ? tipET(r.tip) : ''} · status ${esc(r.status || '–')}</p>
  ${r.model ? `<div class="kv"><div><small>Verdict</small><b style="color:${colorFor(r.word)}">${r.word} ${r.score}</b></div><div><small>Side</small><b>${(r.side || '').toUpperCase()} ${r.line} ${esc(r.price || '')}</b></div>
  <div><small>Goggle$ chance</small><b>${pct(r.pSide)}</b></div><div><small>No-vig market</small><b>${pct(r.pMarketSide)}</b></div>
  <div><small>Model mean (10–90%)</small><b>${r.model.mean} (${r.model.p10}–${r.model.p90})</b></div><div><small>Market implies</small><b>${r.marketMean?.toFixed(1) ?? '–'}</b></div>
  <div><small>Over price / under price</small><b>${esc(r.overAm)} / ${esc(r.underAm)}</b></div><div><small>Opened</small><b>${r.openLine ?? '–'} (${esc(r.overOpenAm || '–')} / ${esc(r.underOpenAm || '–')})</b></div></div>` : ''}
  <h3>Why</h3><ul class="why">${(r.why || []).map((w) => `<li>${esc(w)}</li>`).join('')}</ul>
  ${r.flags?.length ? `<h3>Flags</h3><div class="flags">${r.flags.map((f) => `<span class="f ${f.k}">${esc(f.t)}</span>`).join('')}</div>` : ''}
  ${histogram(r)}
  ${r.ladder?.length ? `<h3>ESPN BET milestone ladder</h3><table><tr><th>Line</th><th>Price</th><th>Book chance</th></tr>${r.ladder.map((l) => `<tr><td>${l.over + 0.5}+</td><td>${esc(l.am)}</td><td>${pct(1 / l.dec)}</td></tr>`).join('')}</table>` : ''}
  ${hist.length > 1 ? `<h3>Seen by this phone</h3><table><tr><th>Time</th><th>Line</th><th>Over chance</th></tr>${hist.slice(-12).map((h) => `<tr><td>${new Date(h.t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</td><td>${h.line}</td><td>${pct(h.p)}</td></tr>`).join('')}</table>` : ''}
  <p class="note">Sides labelled by ${esc(r.labelBy)}. Book margin ${r.margin != null ? (r.margin * 100).toFixed(1) + '%' : '–'}. Research only.</p>`;
  $('#sheet').hidden = false;
}

document.addEventListener('click', async (e) => {
  const t = e.target.closest('button,[data-k],.close,.sheet'); if (!t) return;
  if (t.matches('#refresh')) return load();
  if (t.dataset.tab) { S.tab = t.dataset.tab; document.querySelectorAll('nav button').forEach((b) => b.classList.toggle('on', b === t)); window.scrollTo(0, 0); return render(); }
  if (t.dataset.set) { S[t.dataset.set] = t.dataset.v; S.showAll = false; return render(); }
  if (t.hasAttribute('data-more')) { S.showAll = true; return render(); }
  if (t.hasAttribute('data-diag')) { $('#diag').innerHTML = '<p class="note">Checking…</p>'; const ev = S.data.games.find((g) => g.state !== 'post')?.id || ''; try { S.diag = await getJSON(`/api/diag?event=${ev}`, 30000); $('#diag').innerHTML = diagTable(S.diag); } catch (er) { $('#diag').innerHTML = `<p class="note">Check failed: ${esc(er.message)}</p>`; } return; }
  if (t.matches('.close') || t.id === 'sheet') { $('#sheet').hidden = true; return; }
  if (t.dataset.k) return openSheet(t.dataset.k);
});
document.addEventListener('change', (e) => { const s = e.target.dataset.sel; if (s) { S[s] = e.target.value; S.showAll = false; render(); } });
document.addEventListener('input', (e) => { if (e.target.hasAttribute('data-q')) { S.q = e.target.value; clearTimeout(S.qt); S.qt = setTimeout(() => { const pos = e.target.selectionStart; render(); const i = $('[data-q]'); i.focus(); i.setSelectionRange(pos, pos); }, 250); } });
document.addEventListener('visibilitychange', () => { if (!document.hidden && S.data && Date.now() - S.data.at > 45000) load(); });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
load();
