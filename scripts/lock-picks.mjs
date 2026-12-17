#!/usr/bin/env node
// Pick ledger job (runs after build-snapshot in the snapshot workflow; free ESPN endpoints only, no keys).
//   1. read the newest snapshot and the stored ledger
//   2. for games tipping within the lock window, pull ESPN prop lines and lock new picks (frozen, hashed)
//   3. refresh the closing price of already-locked picks until their game tips
//   4. grade picks whose games are final from ESPN box scores (grades are appended, picks never touched)
//   5. verify the ledger, check it only grew, write ledger.json + ledger.csv + ledger-summary.json
// Usage: node scripts/lock-picks.mjs [--snapshot site/data/latest.json] [--ledger ledger/ledger.json] [--out site/data]
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { espnPropBets, espnSummary } from '../core/adapters/espn.js';
import { emptyLedger, lockPicks, recordCloses, gradePicks, verifyLedger, assertAppendOnly, summarize, toCsv, offersFromSnapshot, DEFAULTS } from '../core/ledger.js';
import { parseEspnPropBets, parseEspnBoxscore } from '../core/ledger-sources.js';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const SNAP = arg('snapshot', 'site/data/latest.json');
const LEDGER = arg('ledger', 'ledger/ledger.json');
const OUT = arg('out', 'site/data');
const readJSON = async (p) => { try { return JSON.parse(await readFile(p, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };

const now = new Date(arg('now', new Date().toISOString())); // --now: dry runs against a past or future slate
const snap = await readJSON(SNAP);
const stored = await readJSON(LEDGER);
const before = stored ? JSON.parse(JSON.stringify(stored)) : null;
const ledger = stored || emptyLedger(now);
const pre = verifyLedger(ledger);
if (!pre.ok) { console.error('Stored ledger failed verification; refusing to touch it:\n' + pre.problems.join('\n')); process.exit(2); }

const report = { at: now.toISOString(), propFetches: [], locked: 0, skipped: {}, closes: 0, graded: 0 };
const games = snap?.games || [];
const mins = (g) => (Date.parse(g.date) - now) / 60000;

// Prop lines: games still pre-tip and inside the lock window, plus games with open picks (for closing prices).
const openPickGames = new Set(ledger.picks.filter((p) => now < new Date(p.startUtc)).map((p) => p.gameId));
const want = games.filter((g) => g.state === 'pre' && mins(g) > 0 && (mins(g) <= DEFAULTS.lockWindowMin || openPickGames.has(String(g.id))));
let offers = offersFromSnapshot(snap);
for (const g of want) {
  const r = await espnPropBets(fetch, { eventId: g.id });
  const parsed = r.ok ? parseEspnPropBets(r.data, { gameId: g.id, fetchedUtc: new Date().toISOString() }) : { offers: [], stats: null };
  report.propFetches.push({ gameId: g.id, ok: r.ok, status: r.status, ...(parsed.stats || {}) });
  // Unknown response shape: keep a small sample so the parser can be fixed from real data.
  if (r.ok && parsed.stats && parsed.stats.items > 0 && parsed.offers.length === 0) report.sample = JSON.stringify(r.data?.items?.slice(0, 2) ?? r.data).slice(0, 4000);
  offers = offers.concat(parsed.offers);
}
const res = lockPicks(ledger, snap, offers, { now });
report.locked = res.added.length; report.skipped = res.skipped;
// Per-game count of real ESPN prop lines read: a game with 0 lines locks nothing (no placeholder picks).
report.linesByGame = Object.fromEntries(want.map((g) => [`${g.away?.abbr} at ${g.home?.abbr}`, offers.filter((x) => String(x.gameId) === String(g.id)).length]));
report.lockedByGame = res.added.reduce((m, p) => { const g = games.find((x) => String(x.id) === p.gameId); const k = g ? `${g.away?.abbr} at ${g.home?.abbr}` : p.gameId; m[k] = (m[k] || 0) + 1; return m; }, {});
// Leans held back by the minutes check, biggest edge first: these are reported, never locked.
report.heldBack = [...res.heldBack].sort((a, b) => b.edge - a.edge);
report.closes = recordCloses(ledger, offers, { now });

// Grading: games with ungraded picks that tipped over 2.5 hours ago.
const graded = new Set(ledger.grades.map((g) => g.id));
const toGrade = [...new Set(ledger.picks.filter((p) => !graded.has(p.id) && now - new Date(p.startUtc) > 2.5 * 3600e3).map((p) => p.gameId))].slice(0, 15);
const results = new Map();
for (const id of toGrade) {
  const r = await espnSummary(fetch, { eventId: id });
  if (r.ok) results.set(id, parseEspnBoxscore(r.data));
}
report.graded = gradePicks(ledger, results, { now }).length;

const post = verifyLedger(ledger);
if (!post.ok) { console.error('Ledger failed verification after this run; not writing:\n' + post.problems.join('\n')); process.exit(3); }
if (before) assertAppendOnly(before, ledger);

const summary = summarize(ledger);
await mkdir(dirname(LEDGER), { recursive: true });
await writeFile(LEDGER, JSON.stringify(ledger, null, 1));
await mkdir(OUT, { recursive: true });
await writeFile(`${OUT}/ledger.json`, JSON.stringify(ledger));
await writeFile(`${OUT}/ledger.csv`, toCsv(ledger));
await writeFile(`${OUT}/ledger-summary.json`, JSON.stringify({ ...summary, lastRun: report }, null, 1));
console.log(`picks locked this run: ${report.locked} ${JSON.stringify(report.lockedByGame)}`);
console.log(`prop lines read by game: ${JSON.stringify(report.linesByGame)}`);
console.log(`leans held back for unverified minutes: ${report.heldBack.length}`);
for (const h of report.heldBack) console.log(`  HELD ${h.player} (${h.team}) ${h.market} ${h.side} ${h.line} edge ${h.edge} - ${h.reason}: ${h.detail}`);
console.log(JSON.stringify({ ...report, heldBack: report.heldBack.length, sample: report.sample ? '(saved in ledger-summary.json)' : undefined, totals: { locked: summary.locked, decided: summary.decided, promotion: summary.promotion.status } }, null, 1));
