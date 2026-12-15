// ESPN site summary -> one row per player (minutes, points, rebounds, assists, threes made). Pure.
export function boxRows(summary) {
  const rows = [];
  for (const tm of summary?.boxscore?.players || []) {
    const st = tm.statistics?.[0]; if (!st) continue;
    const keys = (st.keys || st.labels || []).map((x) => String(x).toLowerCase());
    const ix = (...k) => { for (const x of k) { const i = keys.indexOf(x); if (i >= 0) return i; } return -1; };
    const iMin = ix('minutes', 'min'), iPts = ix('points', 'pts'), iReb = ix('rebounds', 'reb'), iAst = ix('assists', 'ast');
    const i3 = keys.findIndex((x) => /threepointfieldgoalsmade|3pt/.test(x));
    for (const a of st.athletes || []) {
      const v = a.stats || []; const n = (i) => (i >= 0 && v[i] != null && v[i] !== '' ? Number(String(v[i]).split('-')[0]) : null);
      rows.push({ pid: String(a.athlete?.id), name: a.athlete?.displayName, team: tm.team?.abbreviation, starter: !!a.starter, dnp: !!a.didNotPlay || !v.length, min: n(iMin), pts: n(iPts), reb: n(iReb), ast: n(iAst), fg3m: n(i3) });
    }
  }
  return rows;
}
// { gameId: rows } + games [{id, start}] -> { pid: [{t, min, pts, reb, ast, fg3m}] } in date order, played games only.
export function playerHistory(games, box) {
  const h = {};
  for (const g of games || []) { const rs = box?.[g.id]; if (!rs) continue; const t = Date.parse(g.start);
    for (const r of rs) if (!r.dnp && r.min > 0) (h[r.pid] ||= []).push({ t, min: r.min, pts: r.pts, reb: r.reb, ast: r.ast, fg3m: r.fg3m }); }
  for (const k in h) h[k].sort((a, b) => a.t - b.t);
  return h;
}
