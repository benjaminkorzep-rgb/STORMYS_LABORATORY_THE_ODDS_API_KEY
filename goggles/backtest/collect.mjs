#!/usr/bin/env node
// Collects free historical data for the Goggle$ backtest on a GitHub runner (ESPN is blocked elsewhere):
//   - every NBA game of the 2026-27 season so far (ESPN scoreboard), its box score (ESPN summary),
//   - every ESPN BET player prop ESPN still serves for that game (core API propBets: open and last line and price).
// Writes out/espn-games.json and out/espn-props.json. Nothing is estimated: a game with no props is listed as such.
import { writeFile, mkdir } from 'node:fs/promises';
const SITE = 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba';
const CORE = 'https://sports.core.api.espn.com/v2/sports/basketball/leagues/nba';
const [, , FROM = '20261020', TO = '20261214'] = process.argv;
const log = { calls: 0, fail: 0, errors: [] };
async function getJ(url, tries = 3) {
  for (let i = 0; i < tries; i++) {
    log.calls++;
    try { const r = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' }, signal: AbortSignal.timeout(25000) });
      if (r.ok) return await r.json(); if (r.status === 404) return null; log.errors.push(`${r.status} ${url}`); } catch (e) { log.errors.push(`${e.name} ${url}`); }
    await new Promise((s) => setTimeout(s, 800 * (i + 1)));
  }
  log.fail++; return null;
}
async function pool(fns, n = 6) { const out = []; let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < fns.length) { const k = i++; out[k] = await fns[k](); } })); return out; }
const days = []; for (let d = new Date(`${FROM.slice(0, 4)}-${FROM.slice(4, 6)}-${FROM.slice(6)}T12:00:00Z`); d <= new Date(`${TO.slice(0, 4)}-${TO.slice(4, 6)}-${TO.slice(6)}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) days.push(d.toISOString().slice(0, 10).replace(/-/g, ''));
const games = [];
await pool(days.map((day) => async () => { const sb = await getJ(`${SITE}/scoreboard?dates=${day}`);
  for (const e of sb?.events || []) { const c = e.competitions?.[0] || {}; const t = (h) => c.competitors?.find((x) => x.homeAway === h) || {};
    games.push({ id: String(e.id), day, start: e.date, state: e.status?.type?.state, seasonType: e.season?.type, home: t('home').team?.abbreviation, away: t('away').team?.abbreviation, homeId: t('home').team?.id, awayId: t('away').team?.id, homeScore: Number(t('home').score), awayScore: Number(t('away').score), spread: c.odds?.[0]?.spread ?? null, total: c.odds?.[0]?.overUnder ?? null }); } }), 4);
games.sort((a, b) => a.start.localeCompare(b.start));
const finals = games.filter((g) => g.state === 'post');
console.log(`${days.length} days, ${games.length} games, ${finals.length} final`);
// Box scores: per player MIN PTS REB AST 3PM, starter flag, DNP.
const box = {};
await pool(finals.map((g) => async () => { const s = await getJ(`${SITE}/summary?event=${g.id}`); if (!s) return; const rows = [];
  for (const tm of s.boxscore?.players || []) { const st = tm.statistics?.[0]; if (!st) continue; const keys = st.keys || st.labels || []; const ix = (k) => keys.findIndex((x) => String(x).toLowerCase() === k);
    const iMin = ix('minutes') >= 0 ? ix('minutes') : ix('min'), iPts = ix('points') >= 0 ? ix('points') : ix('pts'), iReb = ix('rebounds') >= 0 ? ix('rebounds') : ix('reb'), iAst = ix('assists') >= 0 ? ix('assists') : ix('ast');
    const i3 = keys.findIndex((x) => /threepointfieldgoalsmade|3pt/i.test(String(x)));
    for (const a of st.athletes || []) { const v = a.stats || []; const n = (i) => (i >= 0 && v[i] != null ? Number(String(v[i]).split('-')[0]) : null);
      rows.push({ pid: String(a.athlete?.id), name: a.athlete?.displayName, team: tm.team?.abbreviation, starter: !!a.starter, dnp: !!a.didNotPlay || !v.length, min: n(iMin), pts: n(iPts), reb: n(iReb), ast: n(iAst), fg3m: n(i3) }); } }
  box[g.id] = rows; }), 6);
console.log(`box scores: ${Object.keys(box).length}`);
// Props: whatever ESPN BET (casino 100) still serves for each past game.
const props = {}; const propStats = {};
await pool(finals.map((g) => async () => { const first = await getJ(`${CORE}/events/${g.id}/competitions/${g.id}/odds/100/propBets?limit=1000&page=1`); let items = first?.items || [];
  for (let p = 2; p <= Math.min(12, first?.pageCount || 1); p++) items = items.concat((await getJ(`${CORE}/events/${g.id}/competitions/${g.id}/odds/100/propBets?limit=1000&page=${p}`))?.items || []);
  propStats[g.id] = { ok: !!first, items: items.length, pages: first?.pageCount ?? null };
  props[g.id] = items.map((it) => [String(it.athlete?.$ref || '').match(/athletes\/(\d+)/)?.[1] || null, it.type?.name || null, it.open?.target?.value ?? it.odds?.total?.open ?? null, it.current?.target?.value ?? it.odds?.total?.value ?? null,
    it.odds?.decimal?.open ?? null, it.odds?.decimal?.value ?? null, it.odds?.american?.open ?? null, it.odds?.american?.value ?? null, it.lastUpdated || null]); }), 6);
const withProps = Object.values(propStats).filter((x) => x.items > 0).length;
console.log(`props: ${withProps}/${finals.length} final games still have ESPN props; ${Object.values(propStats).reduce((s, x) => s + x.items, 0)} items`);
await mkdir('out', { recursive: true });
await writeFile('out/espn-games.json', JSON.stringify({ at: new Date().toISOString(), from: FROM, to: TO, games, box }));
await writeFile('out/espn-props.json', JSON.stringify({ at: new Date().toISOString(), cols: ['pid', 'type', 'openLine', 'line', 'openDec', 'dec', 'openAm', 'am', 'lastUpdated'], stats: propStats, props }));
await writeFile('out/collect-log.json', JSON.stringify({ ...log, errors: log.errors.slice(0, 50), withProps, finals: finals.length }, null, 1));
