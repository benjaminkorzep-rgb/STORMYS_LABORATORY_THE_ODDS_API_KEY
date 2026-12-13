// Copied unchanged from core/ledger-sources.js on claude/nba-pregame-matchup-report-fvu96u (commit 1783842) for read-only parsing in post-hoc/Sunday scripts.
// Free inputs for the pick ledger: ESPN prop lines (core API propBets) and ESPN final box scores (site summary).
// Both parsers are tolerant of shape drift and report what they could not read instead of guessing.

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const numOf = (x) => (x == null || x === '' ? null : Number.isFinite(Number(x)) ? Number(x) : null);

export function marketOf(name) {
  const s = String(name || '').toLowerCase().replace(/[^a-z0-9+ ]/g, ' ');
  const pts = /point|pts/.test(s), reb = /rebound|reb/.test(s), ast = /assist|ast/.test(s);
  if (pts && reb && ast) return 'pra';
  if (/3 ?pt|three|3 point|3s made|threes/.test(s)) return 'fg3m';
  if ((pts && reb) || (pts && ast) || (reb && ast)) return null; // two-stat combos are not modelled
  if (/first|double|triple|quarter|half|1st|2nd/.test(s)) return null;
  if (pts) return 'pts';
  if (reb) return 'reb';
  if (ast) return 'ast';
  return null;
}
const athleteIdOf = (a) => {
  if (!a) return null;
  if (a.id != null) return String(a.id);
  const m = String(a.$ref || a.href || '').match(/athletes\/(\d+)/);
  return m ? m[1] : null;
};
const priceOf = (x) => {
  if (x == null) return null;
  if (typeof x === 'number' || typeof x === 'string') return x;
  return x.american?.value ?? x.american ?? x.alternateDisplayValue ?? x.decimal?.value ?? x.decimal ?? x.value ?? x.displayValue ?? null;
};
const lineOf = (it) => numOf(it.current?.target?.value ?? it.current?.target ?? it.target?.value ?? it.target ?? it.line ?? it.total?.value ?? it.current?.total?.value ?? it.overUnder);

// json: response of espnPropBets ({ items: [...] }). Returns { offers, stats }.
export function parseEspnPropBets(json, { gameId, fetchedUtc = new Date().toISOString(), book = 'ESPN BET' } = {}) {
  const items = Array.isArray(json?.items) ? json.items : Array.isArray(json) ? json : [];
  const stats = { items: items.length, offers: 0, unknownMarket: 0, noAthlete: 0, noLine: 0, oneSided: 0 };
  const groups = new Map();
  for (const it of items) {
    const market = marketOf(it.type?.name || it.type?.displayName || it.name || it.market);
    if (!market) { stats.unknownMarket++; continue; }
    const playerId = athleteIdOf(it.athlete);
    if (!playerId) { stats.noAthlete++; continue; }
    const line = lineOf(it);
    if (!isNum(line)) { stats.noLine++; continue; }
    const k = `${playerId}|${market}|${line}`;
    const g = groups.get(k) || { gameId: String(gameId), playerId, player: it.athlete?.displayName || null, market, line, overPrice: null, underPrice: null, book: it.provider?.name || book, source: 'espn.propBets', fetchedUtc };
    // Shape A: one item carries both sides.
    const o = priceOf(it.current?.over ?? it.over ?? it.overOdds), u = priceOf(it.current?.under ?? it.under ?? it.underOdds);
    if (o != null) g.overPrice = o;
    if (u != null) g.underPrice = u;
    // Shape B: one item per side, side named in the item.
    if (o == null && u == null) {
      const side = String(it.side || it.name || it.type?.name || '').toLowerCase();
      const p = priceOf(it.odds ?? it.current?.odds ?? it.price);
      if (/\bover\b/.test(side)) g.overPrice = p; else if (/\bunder\b/.test(side)) g.underPrice = p;
    }
    groups.set(k, g);
  }
  const offers = [];
  for (const g of groups.values()) { if (g.overPrice == null || g.underPrice == null) { stats.oneSided++; continue; } offers.push(g); }
  stats.offers = offers.length;
  return { offers, stats };
}

// json: response of espnSummary for one event. Returns { final, players: { id: { played, pts, reb, ast, fg3m } } }.
export function parseEspnBoxscore(json) {
  const comp = json?.header?.competitions?.[0];
  const st = comp?.status?.type || json?.status?.type || {};
  const final = !!(st.completed || st.state === 'post' && /final/i.test(st.description || st.detail || st.name || 'final'));
  const players = {};
  for (const team of json?.boxscore?.players || []) {
    for (const block of team.statistics || []) {
      const labels = (block.labels || block.names || block.keys || []).map((x) => String(x).toUpperCase());
      const ix = (...ks) => labels.findIndex((l) => ks.includes(l));
      const iPts = ix('PTS', 'POINTS'), iReb = ix('REB', 'REBOUNDS', 'TOTALREBOUNDS'), iAst = ix('AST', 'ASSISTS'), i3 = ix('3PT', '3PM', 'THREEPOINTFIELDGOALSMADE-THREEPOINTFIELDGOALSATTEMPTED'), iMin = ix('MIN', 'MINUTES');
      for (const a of block.athletes || []) {
        const id = athleteIdOf(a.athlete); if (!id) continue;
        const s = a.stats || [];
        const dnp = a.didNotPlay === true || !s.length || (iMin >= 0 && (s[iMin] === '0' || s[iMin] === '--' || s[iMin] === '' || s[iMin] == null) && numOf(s[iPts]) == null);
        if (dnp) { players[id] = { played: false }; continue; }
        const made3 = i3 >= 0 ? numOf(String(s[i3]).split('-')[0]) : null;
        players[id] = { played: true, pts: numOf(s[iPts]), reb: numOf(s[iReb]), ast: numOf(s[iAst]), fg3m: made3 };
      }
    }
  }
  return { final, players };
}
