#!/usr/bin/env node
// Bake-off runner (FROZEN). node bench/run.mjs [--split eval|fit] [--only S3] [--json out.json]
//   --split fit   scores the fitting seasons (development only; challengers may look at these)
//   --split eval  scores the held-out seasons (the tournament; default)
// Decision rule (pre-registered in bench/README.md): per case, WIN/LOSS/TIE from a paired bootstrap 95% interval of
// (challenger − incumbent) row losses; batteries compare failure counts. A challenger may replace the incumbent only
// with >= 1 WIN and 0 LOSS on its subsystem's cases.
import { writeFileSync } from 'node:fs';
import { games, playerGames, PLAYER_FIT, PLAYER_EVAL, MARKET_FIT, MARKET_EVAL } from './data.mjs';
import { CASES } from './cases.mjs';
import { mean, pairedBootstrap, verdict } from './metrics.mjs';
import { refProjection } from './ref.mjs';
import CONTESTANTS from './contestants.mjs';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const split = arg('--split', 'eval'), only = arg('--only', null), jsonOut = arg('--json', null);
const mk = split === 'fit' ? MARKET_FIT : MARKET_EVAL, pl = split === 'fit' ? PLAYER_FIT : PLAYER_EVAL;
const needs = s => !only || only.split(',').includes(s);

const data = { none: [] };
if (['S1', 'S2'].some(needs)) data.market = games(mk);
if (['S3', 'S4', 'S5'].some(needs)) { data.player = []; playerGames(pl, r => { r.ref = refProjection({ log: r.log, starter: r.starterLast }); data.player.push(r); }); }

const out = { split, seasons: { market: mk, player: pl }, generatedAt: new Date().toISOString(), cases: [], decisions: {} };
for (const c of CASES) {
  if (!needs(c.s)) continue;
  const cont = CONTESTANTS[c.s] || {}; const names = Object.keys(cont);
  if (!names.includes('incumbent')) throw new Error(`${c.s} has no incumbent`);
  const rec = { id: c.id, s: c.s, title: c.title, results: {} };
  if (c.kind === 'battery') {
    const base = c.battery(cont.incumbent);
    for (const n of names) { const f = c.battery(cont[n]); const fails = f.reduce((s, x) => s + x, 0), b = base.reduce((s, x) => s + x, 0);
      rec.results[n] = { n: f.length, loss: fails, failures: fails, verdict: n === 'incumbent' ? '—' : fails < b ? 'WIN' : fails > b ? 'LOSS' : 'TIE' }; }
  } else {
    const rows = c.rows(data[c.split]);
    const lossOf = n => rows.map(r => c.loss(cont[n], r));
    const inc = lossOf('incumbent');
    for (const n of names) {
      const l = n === 'incumbent' ? inc : lossOf(n);
      const keep = l.map((x, i) => x != null && inc[i] != null && isFinite(x) && isFinite(inc[i]));
      const lk = l.filter((_, i) => keep[i]), ik = inc.filter((_, i) => keep[i]);
      const ci = n === 'incumbent' ? null : pairedBootstrap(lk.map((x, i) => x - ik[i]));
      rec.results[n] = { n: lk.length, loss: mean(lk), delta: ci?.mean ?? null, lo: ci?.lo ?? null, hi: ci?.hi ?? null, verdict: n === 'incumbent' ? '—' : verdict(ci) };
    }
  }
  out.cases.push(rec);
  const fmt = x => (x == null ? '' : Math.abs(x) >= 100 ? x.toFixed(1) : x.toFixed(4));
  console.log(`${c.id} ${c.s} ${c.title}`);
  for (const [n, r] of Object.entries(rec.results)) console.log(`   ${n.padEnd(22)} n=${String(r.n).padEnd(6)} loss=${fmt(r.loss).padEnd(9)} ${r.delta != null ? `Δ=${fmt(r.delta)} [${fmt(r.lo)}, ${fmt(r.hi)}]` : ''} ${r.verdict}`);
}
for (const s of ['S1', 'S2', 'S3', 'S4', 'S5']) {
  if (!needs(s)) continue; const cs = out.cases.filter(c => c.s === s); const names = Object.keys(CONTESTANTS[s] || {}).filter(n => n !== 'incumbent');
  const tally = Object.fromEntries(names.map(n => { const v = cs.map(c => c.results[n].verdict); return [n, { wins: v.filter(x => x === 'WIN').length, losses: v.filter(x => x === 'LOSS').length, ties: v.filter(x => x === 'TIE').length, qualifies: v.includes('WIN') && !v.includes('LOSS') }]; }));
  const q = names.filter(n => tally[n].qualifies).sort((a, b) => cs[0].results[a].loss - cs[0].results[b].loss);
  out.decisions[s] = { tally, winner: q[0] || 'incumbent' };
  console.log(`${s}: winner = ${out.decisions[s].winner}  ${JSON.stringify(tally)}`);
}
if (jsonOut) writeFileSync(jsonOut, JSON.stringify(out, null, 1));
