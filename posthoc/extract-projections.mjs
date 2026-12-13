// POST-HOC CHECK ONLY. Freezes the model's projections from one published snapshot into a compact file so they
// can be graded against final box scores. These were NOT locked before tip; they never go to the pick-ledger.
// Run: node posthoc/extract-projections.mjs <snapshot.json> <daily.json> <out.json>
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname } from 'node:path';

const [snapPath, dailyPath, outPath] = process.argv.slice(2);
const raw = readFileSync(snapPath);
const snap = JSON.parse(raw);
const daily = dailyPath ? JSON.parse(readFileSync(dailyPath, 'utf8')) : null;
const r = (x, n = 2) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10 ** n) / 10 ** n);

// A team's input logs already contain a game dated on the slate day => that game's own result leaked into its inputs.
const leaked = abbr => {
  const t = daily?.teams?.[abbr]; if (!t) return false;
  return (t.players || []).some(p => (p.log || []).some(l => l.date === snap.slateDate)) || (t.schedule || []).some(s => s.date === snap.slateDate);
};

const games = snap.games.map(g => {
  const a = g.analysis || {};
  const flags = [];
  if (g.state !== 'pre') flags.push(`engine ran while game state was "${g.state}" (${g.detail}); inputs are pre-game style, not locked`);
  if (leaked(g.home.abbr) || leaked(g.away.abbr)) flags.push('CONTAMINATED: input game logs already include this game; excluded from the headline record');
  return {
    id: g.id, tip: g.date, away: g.away.abbr, home: g.home.abbr, stateAtSnapshot: g.state, detailAtSnapshot: g.detail,
    excluded: flags.some(f => f.startsWith('CONTAMINATED')), flags,
    market: g.odds ? { provider: g.odds.provider, spreadHome: g.odds.spreadHome, total: g.odds.total, mlHome: g.odds.mlHome, mlAway: g.odds.mlAway, noVigHome: r(g.odds.noVigHome, 4), open: g.odds.open || null } : null,
    model: {
      engineVersion: a.engineVersion, wpHome: r(a.wp?.headline, 4), wpHomeModelOnly: r(a.wp?.model, 4),
      marginHome: r(a.margin?.mean, 2), total: r(a.total?.mean, 1), pts: a.pts ? { home: r(a.pts.home, 1), away: r(a.pts.away, 1) } : null,
      cover: a.cover ? { line: a.cover.line, pHome: a.cover.pHome } : null, over: a.over ? { line: a.over.line, p: a.over.p } : null,
      confidence: a.confidence ? { score: a.confidence.score, grade: a.confidence.grade } : null,
    },
    players: (a.players || []).filter(p => (p.pPlay ?? 0) > 0).map(p => ({
      id: p.id, name: p.name, team: p.team, starter: !!p.starter, status: p.status, pPlay: p.pPlay,
      min: p.min ? { mean: p.min.mean, p10: p.min.p10, p90: p.min.p90 } : null,
      proj: Object.fromEntries(Object.entries(p.proj || {}).map(([k, v]) => [k, { mean: v.mean, p10: v.p10, p90: v.p90 }])),
    })),
  };
});

const out = {
  label: 'POST-HOC CHECK — projections captured after tip-off for most games; NOT a locked record; NOT part of the pick-ledger',
  slateDate: snap.slateDate, snapshotGeneratedAt: snap.generatedAt, snapshotSource: 'snapshot-data branch, ' + snapPath.split('/').pop(),
  snapshotSha256: createHash('sha256').update(raw).digest('hex'), dailyFileGeneratedAt: daily?.generatedAt || null,
  extractedAt: new Date().toISOString(), games,
};
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, JSON.stringify(out, null, 1));
console.log(`${games.length} games, ${games.reduce((s, g) => s + g.players.length, 0)} player projections → ${outPath}`);
for (const g of games) console.log(`${g.away}@${g.home} state=${g.stateAtSnapshot} excluded=${g.excluded}`);
