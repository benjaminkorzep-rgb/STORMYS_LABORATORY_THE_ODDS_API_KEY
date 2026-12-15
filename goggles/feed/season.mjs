// Each player's games this season, for the backtest model. Starts from the archive the backtest collector published
// (goggles-backtest-data/espn-games.json, built on branch claude/goggles-backtest) and reads any finished games since
// then from ESPN. Runs on the runner.
import { boxRows, playerHistory } from '../web/boxscore.js';
const SITE = 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba';
const ARCHIVE = 'https://raw.githubusercontent.com/benjaminkorzep-rgb/STORMYS_LABORATORY_THE_ODDS_API_KEY/goggles-backtest-data/espn-games.json';
const day = (d) => d.toISOString().slice(0, 10).replace(/-/g, '');
export async function seasonHistory(getJ, nowMs = Date.now()) {
  const base = (await getJ('season-archive', ARCHIVE, 60000)) || { games: [], box: {} };
  const games = (base.games || []).filter((g) => g.state === 'post'); const box = { ...(base.box || {}) };
  const have = new Set(Object.keys(box));
  const last = base.to ? new Date(`${base.to.slice(0, 4)}-${base.to.slice(4, 6)}-${base.to.slice(6)}T12:00:00Z`) : new Date('2026-10-19T12:00:00Z');
  const days = []; for (let d = new Date(last.getTime() + 864e5); d.getTime() <= nowMs; d = new Date(d.getTime() + 864e5)) days.push(day(d));
  let added = 0;
  for (const dd of days.slice(-21)) { const sb = await getJ(`season-sb-${dd}`, `${SITE}/scoreboard?dates=${dd}`);
    for (const e of sb?.events || []) { if (e.status?.type?.state !== 'post' || have.has(String(e.id))) continue;
      const s = await getJ(`season-box-${e.id}`, `${SITE}/summary?event=${e.id}`); if (!s) continue;
      games.push({ id: String(e.id), start: e.date, state: 'post' }); box[String(e.id)] = boxRows(s); have.add(String(e.id)); added++; } }
  return { hist: playerHistory(games, box), games: games.length, added, archiveTo: base.to || null };
}
