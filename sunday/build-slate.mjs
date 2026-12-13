// Sunday prep: full engine snapshot (v1 + v2 display modules) for one slate date, ESPN prop lines, and markdown reports.
// Needs ESPN egress (run in GitHub Actions). Run: SLATE_DATE=2026-12-13 node sunday/build-slate.mjs sunday/2026-12-13
// Writes only under the given folder. Does not touch site/data, the snapshot-data branch, or the pick-ledger.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { buildSnapshot } from '../core/snapshot.js';
import { espnPropBets } from '../core/adapters/espn.js';
import { parseEspnPropBets } from '../posthoc/lib/ledger-sources.js';
import { gameReport, slateIndex, slug, propCalls } from './render.mjs';

const DATE = process.env.SLATE_DATE; const dir = process.argv[2];
if (!DATE || !dir) throw new Error('SLATE_DATE and output folder required');
const daily = JSON.parse(readFileSync(join(dir, 'daily.json'), 'utf8'));
const notes = [];
if (daily.date !== DATE) notes.push(`daily.json is dated ${daily.date}, slate is ${DATE}`);
// Noon ET on the slate day → slateDateET resolves to DATE; the snapshot then fetches that day's scoreboard and every summary.
const now = new Date(`${DATE}T17:00:00Z`);
const snap = await buildSnapshot({ writer: 'actions-sunday-prep', now, prev: null, daily, maxSummaries: 20 });
snap.generatedAt = new Date().toISOString(); // real build time (the engine clock was pinned to the slate day)
if (snap.slateDate !== DATE) throw new Error(`scoreboard resolved to ${snap.slateDate}, expected ${DATE}`);
const errs = snap.games.filter(g => g.engineError).map(g => `${g.away.abbr} at ${g.home.abbr}: ${g.engineError}`); notes.push(...errs.map(e => `engine error — ${e}`));
if (snap.method?.v2?.ok === false) notes.push(`v2 modules: ${snap.method.v2.reason}`);
notes.push(`ESPN calls: ${snap.source.calls.filter(c => c.ok).length}/${snap.source.calls.length} ok`);

const offersById = {}, propStats = {}, rawSample = {};
for (const g of snap.games) {
  const pb = await espnPropBets(fetch, { eventId: g.id }); await new Promise(r => setTimeout(r, 300));
  const { offers, stats } = pb.ok ? parseEspnPropBets(pb.data, { gameId: g.id }) : { offers: [], stats: { httpStatus: pb.status } };
  offersById[g.id] = offers; propStats[g.id] = { status: pb.status, ...stats };
  // Raw shape sample (the shared parser read 0 two-sided offers on the first build): type-name counts and a few items per type.
  const items = Array.isArray(pb.data?.items) ? pb.data.items : [];
  const byType = {}; for (const it of items) { const k = it.type?.name || it.type?.displayName || it.name || '?'; (byType[k] ||= []).push(it); }
  rawSample[g.id] = { count: items.length, topKeys: items[0] ? Object.keys(items[0]) : [], types: Object.fromEntries(Object.entries(byType).map(([k, v]) => [k, v.length])),
    samples: Object.values(byType).slice(0, 12).flatMap(v => v.slice(0, 2)) };
}
mkdirSync(join(dir, 'games'), { recursive: true });
writeFileSync(join(dir, 'slate.json'), JSON.stringify(snap));
writeFileSync(join(dir, 'prop-lines.json'), JSON.stringify({ fetchedAt: new Date().toISOString(), note: 'ESPN propBets read for prep only; the pick logger re-reads before it locks', stats: propStats, offers: offersById,
  calls: Object.fromEntries(snap.games.map(g => [g.id, propCalls(g, offersById[g.id])])) }, null, 1));
writeFileSync(join(dir, 'prop-raw-sample.json'), JSON.stringify(rawSample, null, 1));
for (const g of snap.games) writeFileSync(join(dir, 'games', `${slug(g)}.md`), gameReport(g, snap, offersById[g.id]));
writeFileSync(join(dir, 'README.md'), slateIndex(snap, offersById, { notes }));
console.log(readFileSync(join(dir, 'README.md'), 'utf8'));
