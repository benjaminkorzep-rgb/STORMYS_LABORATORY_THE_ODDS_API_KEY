// Bake-off benchmark data layer (FROZEN — see bench/README.md and bench/MANIFEST.sha256).
// Reads only the local ESPN cache. Seasons are named explicitly; the score season (2025-26) and the live season
// (2026-27) are refused, matching engine/backtest.mjs: they stay unread until the repo's own freeze/score protocol runs.
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', 'data-cache', 'espn');
// Two splits, because closing odds exist in the cache only for 2019-20 … 2022-23 (2023-24 and 2024-25 carry none):
//   player subsystems (S3–S5): fit on 2019-20 … 2023-24, evaluate on 2024-25
//   market subsystems (S1–S2): fit on 2019-20 … 2021-22, evaluate on 2022-23
export const PLAYER_FIT = ['2019-20', '2020-21', '2021-22', '2022-23', '2023-24'];
export const PLAYER_EVAL = ['2024-25'];
export const MARKET_FIT = ['2019-20', '2020-21', '2021-22'];
export const MARKET_EVAL = ['2022-23'];
const WINDOWS = {
  '2019-20': ['2019-10-22', '2020-10-11'], '2020-21': ['2020-12-22', '2021-07-22'], '2021-22': ['2021-10-19', '2022-06-19'],
  '2022-23': ['2022-10-18', '2023-06-18'], '2023-24': ['2023-10-24', '2024-06-23'], '2024-25': ['2024-10-22', '2025-06-25'],
};
const FORBIDDEN = new Set(['2025-26', '2026-27']);
const TEAMS = new Set(['ATL', 'BOS', 'BKN', 'CHA', 'CHI', 'CLE', 'DAL', 'DEN', 'DET', 'GSW', 'HOU', 'IND', 'LAC', 'LAL', 'MEM', 'MIA', 'MIL', 'MIN', 'NOP', 'NYK', 'OKC', 'ORL', 'PHI', 'PHX', 'POR', 'SAC', 'SAS', 'TOR', 'UTA', 'WAS']);
const ALIAS = { GS: 'GSW', NY: 'NYK', NO: 'NOP', SA: 'SAS', UTAH: 'UTA', WSH: 'WAS', BRK: 'BKN', PHO: 'PHX', CHO: 'CHA' };
const abbr = a => (a == null ? null : ALIAS[String(a).toUpperCase()] || String(a).toUpperCase());

function* dates(season) {
  if (FORBIDDEN.has(season)) throw new Error(`bench refuses to read ${season}: locked by the repo's score/live protocol`);
  const w = WINDOWS[season]; if (!w) throw new Error(`unknown season ${season}`);
  for (let t = Date.parse(w[0] + 'T12:00:00Z'); t <= Date.parse(w[1] + 'T12:00:00Z'); t += 864e5) yield new Date(t).toISOString().slice(0, 10);
}
function readDate(d) {
  const p = join(ROOT, d.slice(0, 4), d.slice(5, 7), d.slice(8, 10) + '.json');
  if (!existsSync(p)) return [];
  const f = JSON.parse(readFileSync(p, 'utf8'));
  return (f.events || []).filter(e => e.completed && e.home?.score != null && e.away?.score != null && TEAMS.has(abbr(e.home.abbr)) && TEAMS.has(abbr(e.away.abbr)) && e.seasonType !== 5);
}

// Game-level rows: closing odds + result. Only games with the needed odds fields carry them (null otherwise).
export function games(seasons) {
  const out = [];
  for (const s of seasons) for (const d of dates(s)) for (const e of readDate(d)) {
    const c = e.odds?.close || {};
    out.push({ season: s, date: d, id: e.id, playoff: e.seasonType === 3, neutral: !!e.neutral, home: abbr(e.home.abbr), away: abbr(e.away.abbr),
      ptsH: e.home.score, ptsA: e.away.score, margin: e.home.score - e.away.score, total: e.home.score + e.away.score, homeWin: e.home.score > e.away.score ? 1 : 0,
      mlHome: c.mlHome ?? null, mlAway: c.mlAway ?? null, spreadHome: c.spreadHome ?? null, closeTotal: c.total ?? null });
  }
  return out;
}

// Player-game rows, walked chronologically. log = that player's earlier games THIS season (played, newest first),
// in the same row shape core/normalize.js parseGamelog produces. Every log row is asserted to be dated strictly
// before the target game (no leakage). starterLast = started his previous appearance (the pre-game role signal).
// teamGamesMissed = team games since his previous appearance (absence length).
export function playerGames(seasons, cb) {
  let n = 0;
  for (const s of seasons) {
    const logs = new Map(); const teamDates = new Map(); const lastSeen = new Map();
    for (const d of dates(s)) {
      const evs = readDate(d);
      const pending = [];
      for (const e of evs) {
        const sides = { [abbr(e.home.abbr)]: { home: true, pts: e.home.score, opp: e.away.score, oppAbbr: abbr(e.away.abbr) }, [abbr(e.away.abbr)]: { home: false, pts: e.away.score, opp: e.home.score, oppAbbr: abbr(e.home.abbr) } };
        for (const t of Object.keys(sides)) { if (!teamDates.has(t)) teamDates.set(t, []); }
        for (const p of e.players || []) {
          const t = abbr(p.teamAbbr); const side = sides[t]; if (!side) continue;
          const key = String(p.id);
          const log = logs.get(key) || [];
          const prev = lastSeen.get(key);
          const td = teamDates.get(t);
          const missed = prev && prev.team === t ? td.filter(x => x > prev.date).length : null;
          const row = { date: d, min: p.min || 0, pts: p.pts || 0, reb: p.reb || 0, ast: p.ast || 0, stl: p.stl || 0, blk: p.blk || 0, tov: p.tov || 0, pf: p.pf || 0,
            oreb: p.oreb || 0, dreb: p.dreb || 0, fgm: p.fgm || 0, fga: p.fga || 0, fg3m: p.fg3m || 0, fg3a: p.fg3a || 0, ftm: p.ftm || 0, fta: p.fta || 0,
            oppAbbr: side.oppAbbr, home: side.home, result: side.pts > side.opp ? 'W' : 'L', teamPts: side.pts, oppPts: side.opp, team: t, starter: !!p.starter };
          const played = !p.dnp && (p.min || 0) > 0;
          if (played) {
            const prior = [...log].reverse();
            for (const r of prior) if (!(r.date < d)) throw new Error(`leakage: ${r.date} used for ${d}`);
            n++;
            cb({ season: s, date: d, gameId: e.id, playoff: e.seasonType === 3, playerId: key, name: p.name, team: t,
              starterLast: prior.length ? !!prior[0].starter : !!p.starter, teamGamesMissed: missed, log: prior, actual: row });
            pending.push([key, row, t]);
          }
        }
      }
      for (const [key, row, t] of pending) { if (!logs.has(key)) logs.set(key, []); logs.get(key).push(row); lastSeen.set(key, { date: row.date, team: t }); }
      for (const e of evs) for (const t of [abbr(e.home.abbr), abbr(e.away.abbr)]) teamDates.get(t).push(d);
    }
  }
  return n;
}
