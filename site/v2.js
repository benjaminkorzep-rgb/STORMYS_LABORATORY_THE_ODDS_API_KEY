// Deep-dive section for engine v2 (core/engine/v2/slate.js output: game.analysis.v2, players[].v2, method.v2).
// Plain ES module, no dependencies. Every number here is UNBACKTESTED and display-only: the headline
// win chance, margin, total and player projections above it still come from engine v1.

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const isNum = x => typeof x === 'number' && isFinite(x);
const f = (x, d = 1) => (isNum(x) ? (Math.round(x * 10 ** d) / 10 ** d).toFixed(d) : '–');
const pct = (p, d = 0) => (isNum(p) ? (p * 100).toFixed(d) + '%' : '–');
const sgn = (x, d = 1) => (isNum(x) ? (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(x).toFixed(d) : '–');
const tbl = (head, rows) => `<div class="tablewrap"><table><thead><tr>${head.map(h => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
const note = t => `<p class="note">${t}</p>`;
const off = (x, what) => note(`${esc(what)} unavailable: ${esc(x?.reason || 'no data in this snapshot')}.`);
const ok = x => x && x.ok !== false && x.available !== false;
const block = (title, body) => `<details class="more"><summary>${esc(title)}</summary><div class="dd">${body}</div></details>`;

function headline(v, a, H, A) {
  const rows = [];
  const v1 = a?.margin?.mean;
  rows.push(`<tr><td>Engine v1 (headline)</td><td class="n">${sgn(v1)}</td><td class="n">${pct(a?.wp?.headline)}</td></tr>`);
  const tr = v.teamRatings?.matchup;
  if (tr) rows.push(`<tr><td>Ridge team ratings</td><td class="n">${sgn(tr.margin)}</td><td class="n">${pct(tr.winProbHome)}</td></tr>`);
  if (isNum(tr?.srsMargin)) rows.push(`<tr><td>SRS</td><td class="n">${sgn(tr.srsMargin)}</td><td class="n">–</td></tr>`);
  const e = v.elo?.elo, gl = v.elo?.glicko;
  if (isNum(e?.pHome)) rows.push(`<tr><td>Elo (538 style)</td><td class="n">${sgn(e.spreadHome)}</td><td class="n">${pct(e.pHome)}</td></tr>`);
  if (isNum(gl?.pHome)) rows.push(`<tr><td>Glicko-2</td><td class="n">${sgn(gl.spreadHome)}</td><td class="n">${pct(gl.pHome)}</td></tr>`);
  if (ok(v.scoreDist)) rows.push(`<tr><td>Score lattice (exact)</td><td class="n">${sgn(v.scoreDist.params?.meanMargin)}</td><td class="n">${pct(v.scoreDist.wpHome)}</td></tr>`);
  if (ok(v.market)) rows.push(`<tr><td>Market no-vig (${esc(v.market.devig?.method || '')})</td><td class="n">–</td><td class="n">${pct(v.market.devig?.pHome)}</td></tr>`);
  return tbl(['Model', `${esc(H)} margin`, `${esc(H)} win`], rows) + note(`Positive margin = ${esc(H)} by that many. If these disagree a lot, the matchup is uncertain, not mispriced.`);
}

function scoreDistBlock(sd, H) {
  if (!ok(sd)) return off(sd, 'Score lattice');
  const rows = [];
  if (sd.cover) rows.push(`<tr><td>${esc(H)} ${isNum(sd.cover.line) && sd.cover.line > 0 ? '+' : ''}${esc(sd.cover.line ?? '')} covers</td><td class="n">${pct(sd.cover.pNoPush ?? sd.cover.p, 1)}</td><td class="n">${pct(sd.cover.push, 1)}</td></tr>`);
  if (sd.over) rows.push(`<tr><td>Over ${esc(sd.over.line ?? '')}</td><td class="n">${pct(sd.over.pNoPush ?? sd.over.p, 1)}</td><td class="n">${pct(sd.over.push, 1)}</td></tr>`);
  rows.push(`<tr><td>Overtime</td><td class="n">${pct(sd.pOT, 1)}</td><td class="n">–</td></tr>`);
  const keys = [...(sd.keyNumbers || [])].sort((x, y) => (y.pAbs ?? 0) - (x.pAbs ?? 0)).slice(0, 5).map(k => `${esc(k.k)} pts: ${pct(k.pAbs, 1)}`).join(' · ');
  return tbl(['Market', 'Probability', 'Push'], rows) + (keys ? note(`Most likely winning margins (either team): ${keys}`) : '');
}

function homeCourtBlock(hc) {
  if (!hc || hc.hca == null) return off(hc, 'Home-court model');
  const c = hc.components || {};
  return note(`Home-court edge: <b>${f(hc.hca)} pts</b> (±${f(hc.sd)}), league ${f(c.league)} + team ${sgn(c.team)} + altitude ${sgn(c.altitude)}. Shrunk toward the published league prior.`);
}

function paceBlock(p) {
  if (!p || p.pace == null) return off(p, 'Pace model');
  return note(`Projected possessions: <b>${f(p.pace)}</b> (80% range ${f(p.lo80)}–${f(p.hi80)}), league ${f(p.leaguePace)}.`);
}

function fourFactorsBlock(ff) {
  if (!ok(ff)) return off(ff, 'Four factors');
  const edges = (ff.edges || []).slice(0, 4);
  if (!edges.length) return note('No clear four-factor edge.');
  return `<ul class="list">${edges.map(e => `<li>${esc(e.text || `${e.team} ${e.label}`)}</li>`).join('')}</ul>`;
}

function refsBlock(rf) {
  if (!rf) return off(rf, 'Referee crew');
  const d = rf.delta;
  return note(d ? `Crew vs an average crew: total ${sgn(d.total)} pts, FTA ${sgn(d.fta)}, home margin ${sgn(d.homeMargin)}. ${esc(rf.reason || '')}` : esc(rf.reason || 'No crew data.'));
}

function situationalBlock(s, H, A) {
  if (!s || s.ok === false) return off(s, 'Schedule spots');
  const chips = side => (s[side]?.spots || []).map(x => `<span class="pill" title="${esc(x.verdict || '')}">${esc(x.label)}</span>`).join(' ') || '<span class="muted">none</span>';
  return `<p><b>${esc(A)}</b> ${chips('away')}</p><p><b>${esc(H)}</b> ${chips('home')}</p>` + note('This season every spot reads as noise; shown for context, not used in the numbers.');
}

function blowoutBlock(b) {
  if (!b || b.ok === false) return off(b, 'Blowout odds');
  return note(`Chance the final margin is 15+: <b>${pct(b.pAbs?.['15'])}</b>, 20+: ${pct(b.pAbs?.['20'])}, 25+: ${pct(b.pAbs?.['25'])}. Starters lose minutes in blowouts; see each player's shift below.`);
}

function shootingBlock(s, H, A) {
  if (!ok(s)) return off(s, '3-point luck');
  const row = (side, ab) => {
    const x = s[side]; if (!x) return '';
    return `<tr><td>${esc(ab)}</td><td class="n">${sgn(x.offense?.ptsPerGameVsShooters)}</td><td class="n">${sgn(x.defense?.ptsPerGameVsShooters)}</td></tr>`;
  };
  return tbl(['Team', 'Own 3s vs expected (pts/g)', 'Opp 3s vs expected (pts/g)'], [row('away', A), row('home', H)]) + note('Positive own = hot shooting likely to cool. Positive opp = opponents got lucky from 3.');
}

function usageBlock(u, H, A) {
  if (!ok(u)) return off(u, 'Usage scenarios');
  const side = (x, ab) => {
    if (!ok(x)) return `<p><b>${esc(ab)}</b> ${esc(x?.reason || 'no scenarios')}</p>`;
    const sc = (x.scenarios || []).filter(s => s.key !== 'base' || (s.absent || []).length);
    if (!sc.length) return `<p><b>${esc(ab)}</b> no one out or uncertain.</p>`;
    return `<p><b>${esc(ab)}</b></p><ul class="list">${sc.map(s => `<li>${esc(s.label)}: team rating ${sgn(s.teamOrtgDelta)}. ${s.players.slice(0, 3).map(p => `${esc(p.name)} usage ${pct(p.usgBase, 1)} → ${pct(p.usg, 1)}`).join('; ')}</li>`).join('')}</ul>`;
  };
  return side(u.away, A) + side(u.home, H);
}

function wowyBlock(w, H, A) {
  if (!ok(w)) return off(w, 'With/without');
  const side = (rows, ab) => (rows || []).map(p => {
    if (!p.ok) return `<li><b>${esc(p.name)}</b> (${esc(p.status)}): ${esc(p.reason)}</li>`;
    if (!p.teammates.length) return `<li><b>${esc(p.name)}</b> (${esc(p.status)}): ${esc(p.gamesMissed || 'no games without this player to compare')}</li>`;
    return `<li><b>${esc(p.name)}</b> (${esc(p.status)}) out → ${p.teammates.map(t => `${esc(t.name)} ${sgn(t.delta?.pts)} pts${isNum(t.nWithout) ? ` (n=${t.nWithout})` : ''}`).join(', ')}</li>`;
  }).join('');
  const body = side(w.away, A) + side(w.home, H);
  return body ? `<ul class="list">${body}</ul>` + note('Unbacktested, shrunk toward league averages. n = the teammate\'s games without this player.') : note('No injured players to compare.');
}

function playerTable(players, H, A) {
  const rows = (players || []).filter(p => p.v2 && (p.min?.mean ?? 0) >= 10)
    .sort((x, y) => (y.min?.mean ?? 0) - (x.min?.mean ?? 0)).slice(0, 20)
    .map(p => {
      const v = p.v2;
      return `<tr><td>${esc(p.name)} <span class="muted">${esc(p.team)}</span></td><td class="n">${f(p.min?.mean)}</td><td class="n">${f(v.minutes?.mean)}</td><td class="n">${f(v.rates?.per36?.PTS)}</td><td class="n">${f(v.shooting?.exp3pm)}</td><td class="n">${pct(v.fouls?.pFoulOut, 1)}</td><td class="n">${sgn(v.blowout?.shift)}</td></tr>`;
    });
  if (!rows.length) return note('No v2 player rows in this snapshot.');
  return tbl(['Player', 'Min v1', 'Min v2', 'Pts/36 v2', '3PM v2', 'Foul-out', 'Blowout min'], rows) + note('v2 minutes use EWMA history, return ramps and a 240-minute team fit; v1 minutes still drive the projections above.');
}

/**
 * HTML for the "Engine v2" deep-dive section of one game.
 * @param {object} g snapshot game
 * @param {object} [method] snapshot.method (for method.v2)
 * @returns {string}
 */
export function renderV2(g, method = null) {
  const v = g?.analysis?.v2; const H = g?.home?.abbr || 'Home', A = g?.away?.abbr || 'Away';
  if (!v) return note('This snapshot was built before engine v2 was wired in. The next build (every 20 minutes) adds it.');
  if (!v.ok) return note(`Engine v2 did not run for this game: ${esc(v.reason || 'unknown reason')}.`);
  const parts = [note(`<b>${esc(v.label)}</b>. ${v.modulesOk?.length ?? 0} of 15 game modules returned data.`), headline(v, g.analysis, H, A)];
  parts.push(block('Score lattice: cover, over, push, overtime', scoreDistBlock(v.scoreDist, H)));
  parts.push(block('Home court, pace, referees', homeCourtBlock(v.homeCourt) + paceBlock(v.pace) + refsBlock(v.referees)));
  parts.push(block('Four factors', fourFactorsBlock(v.fourFactors)));
  parts.push(block('3-point luck (regression to expected)', shootingBlock(v.shooting, H, A)));
  parts.push(block('Blowout odds', blowoutBlock(v.blowout)));
  parts.push(block('If a questionable player sits: usage', usageBlock(v.usage, H, A)));
  parts.push(block('If a player sits: with/without history', wowyBlock(v.wowy, H, A)));
  parts.push(block('Schedule spots', situationalBlock(v.situational, H, A)));
  parts.push(block('Players: v2 minutes, rates, 3s, fouls', playerTable(g.analysis.players, H, A)));
  const cal = method?.v2?.calibration;
  if (cal) parts.push(note(`Baseline calibration this season (n=${esc(cal.n)}): log loss ${f(cal.logLoss, 3)}, Brier ${f(cal.brier, 3)}, ECE ${f(cal.ece, 3)}.`));
  return parts.join('');
}
