// Pre-registered bake-off cases (FROZEN before any challenger was written; see bench/MANIFEST.sha256 and git history).
// 25 cases across 5 subsystems. Each case is a set of rows and a per-row loss (lower is better).
// Contestant shapes:
//   S1 devig(mlHome, mlAway) -> P(home win) | null
//   S2 { wp(spreadHome), marginSd({spreadHome,total}), totalSd({spreadHome,total}) }
//   S3 minutes({ log, starter, teamGamesMissed }) -> projected minutes
//   S4 rates({ log }) -> { pts36, reb36, ast36 }
//   S5 pOver({ key, mean, minMean, minSd, line }) -> P(stat > line) (integer lines: pushes excluded)
import { logloss, absErr, crpsNormal } from './metrics.mjs';

const amer = a => { const n = Number(String(a ?? '').replace('+', '')); return !isFinite(n) || n === 0 ? null : n < 0 ? -n / (-n + 100) : 100 / (n + 100); };
const half = x => Math.round(x - 0.5) + 0.5;   // the x.5 line nearest to x
const ok = (f) => { try { return f(); } catch { return null; } };

// ------------------------------------------------------------------ S1 moneyline de-vig (market eval season)
const mlRows = g => g.filter(r => amer(r.mlHome) != null && amer(r.mlAway) != null);
const lossS1 = (c, r) => { const p = ok(() => c(r.mlHome, r.mlAway)); return p == null || !isFinite(p) ? logloss(0.5, r.homeWin) + 10 : logloss(p, r.homeWin); };
function medianHold(rows) { const h = rows.map(r => amer(r.mlHome) + amer(r.mlAway) - 1).sort((a, b) => a - b); return h[Math.floor(h.length / 2)]; }

// ------------------------------------------------------------------ batteries (adversarial property checks)
const near = (a, b, t = 1e-6) => a != null && isFinite(a) && Math.abs(a - b) <= t;
const open01 = p => p != null && isFinite(p) && p > 0 && p < 1;
export const S1_BATTERY = [
  ['even -110/-110 is 0.5', f => near(f(-110, -110), 0.5)],
  ['symmetry -150/+130', f => near(f(-150, 130) + f(130, -150), 1)],
  ['symmetry -400/+320', f => near(f(-400, 320) + f(320, -400), 1)],
  ['symmetry -2500/+1200', f => near(f(-2500, 1200) + f(1200, -2500), 1)],
  ['extreme -100000/+5000 strictly inside (0,1)', f => open01(f(-100000, 5000))],
  ['extreme -20000/+2000 strictly inside (0,1)', f => open01(f(-20000, 2000))],
  ['null input -> null', f => f(null, -110) === null],
  ['garbage input -> null', f => f('abc', -110) === null],
  ['zero price -> null', f => f(0, -110) === null],
  ['strings "+150"/"-170" equal numbers', f => near(f('+150', '-170'), f(150, -170))],
  ['"EVEN"/"EVEN" is 0.5', f => near(f('EVEN', 'EVEN'), 0.5)],
  ['no overround +105/+105 is 0.5', f => near(f(105, 105), 0.5)],
  ['monotone in home price', f => f(-300, 240) > f(-200, 170) && f(-200, 170) > f(100, -120)],
  ['favourite stays favourite -130/+110', f => f(-130, 110) > 0.5],
];
export const S2_BATTERY = [
  ['pick-em spread 0 is 0.5', c => near(c.wp(0), 0.5)],
  ['symmetry spread ±6.5', c => near(c.wp(-6.5) + c.wp(6.5), 1)],
  ['symmetry spread ±14', c => near(c.wp(-14) + c.wp(14), 1)],
  ['monotone in spread', c => c.wp(-10) > c.wp(-3) && c.wp(-3) > c.wp(3) && c.wp(3) > c.wp(10)],
  ['spread -40 strictly inside (0,1)', c => open01(c.wp(-40))],
  ['spread +40 strictly inside (0,1)', c => open01(c.wp(40))],
  ['null spread -> null', c => c.wp(null) === null],
  ['margin sd finite > 0 (0, 220)', c => { const s = c.marginSd({ spreadHome: 0, total: 220 }); return isFinite(s) && s > 0; }],
  ['margin sd finite > 0 (-20, 260)', c => { const s = c.marginSd({ spreadHome: -20, total: 260 }); return isFinite(s) && s > 0; }],
  ['total sd finite > 0 (missing total)', c => { const s = c.totalSd({ spreadHome: -3, total: null }); return isFinite(s) && s > 0; }],
];
const battery = (list) => (c) => list.map(([, chk]) => (ok(() => chk(c)) === true ? 0 : 1));

// ------------------------------------------------------------------ player rows
const hasLog = r => r.log.length >= 1;
const lowHist = r => r.log.length >= 1 && r.log.length <= 9;
const lossMin = (c, r) => absErr(c({ log: r.log, starter: r.starterLast, teamGamesMissed: r.teamGamesMissed }), r.actual.min);
const lossRate = key => (c, r) => { const x = c({ log: r.log }); return absErr(x[key + '36'] * r.actual.min / 36, r.actual[key]); };
// S5: P(over) at a given line on the frozen reference projection; integer lines drop pushes.
const lossProp = (key, lineOf) => (c, r) => {
  const line = lineOf(r.ref[key]); if (line == null) return null;
  const y = r.actual[key]; if (Number.isInteger(line) && y === line) return null;
  return logloss(c({ key, mean: r.ref[key], minMean: r.ref.minMean, minSd: r.ref.minSd, line }), y > line ? 1 : 0);
};
const propOk = { pts: r => r.log.length >= 5 && r.ref.pts >= 4, reb: r => r.log.length >= 5 && r.ref.reb >= 2, ast: r => r.log.length >= 5 && r.ref.ast >= 1.5 };

export const CASES = [
  { id: 'C01', s: 'S1', split: 'market', title: 'Closing moneyline: all games', rows: g => mlRows(g), loss: lossS1 },
  { id: 'C02', s: 'S1', split: 'market', title: 'Heavy favourites (a raw side > 75%)', rows: g => mlRows(g).filter(r => Math.max(amer(r.mlHome), amer(r.mlAway)) > 0.75), loss: lossS1 },
  { id: 'C03', s: 'S1', split: 'market', title: 'Near pick-em (raw sides within 10 pts)', rows: g => mlRows(g).filter(r => Math.abs(amer(r.mlHome) - amer(r.mlAway)) < 0.10), loss: lossS1 },
  { id: 'C04', s: 'S1', split: 'market', title: 'High-hold games (hold at or above eval median)', rows: g => { const m = mlRows(g), h = medianHold(m); return m.filter(r => amer(r.mlHome) + amer(r.mlAway) - 1 >= h); }, loss: lossS1 },
  { id: 'C05', s: 'S1', split: 'none', kind: 'battery', title: 'Adversarial price inputs (14 checks)', battery: battery(S1_BATTERY) },

  { id: 'C06', s: 'S2', split: 'market', title: 'Win prob from closing spread: all games', rows: g => g.filter(r => r.spreadHome != null), loss: (c, r) => logloss(c.wp(r.spreadHome), r.homeWin) },
  { id: 'C07', s: 'S2', split: 'market', title: 'Margin distribution CRPS around closing spread', rows: g => g.filter(r => r.spreadHome != null), loss: (c, r) => crpsNormal(-r.spreadHome, c.marginSd({ spreadHome: r.spreadHome, total: r.closeTotal }), r.margin) },
  { id: 'C08', s: 'S2', split: 'market', title: 'Total distribution CRPS around closing total', rows: g => g.filter(r => r.closeTotal != null), loss: (c, r) => crpsNormal(r.closeTotal, c.totalSd({ spreadHome: r.spreadHome, total: r.closeTotal }), r.total) },
  { id: 'C09', s: 'S2', split: 'market', title: 'Win prob, big spreads (|spread| >= 10)', rows: g => g.filter(r => r.spreadHome != null && Math.abs(r.spreadHome) >= 10), loss: (c, r) => logloss(c.wp(r.spreadHome), r.homeWin) },
  { id: 'C10', s: 'S2', split: 'none', kind: 'battery', title: 'Adversarial spread inputs (10 checks)', battery: battery(S2_BATTERY) },

  { id: 'C11', s: 'S3', split: 'player', title: 'Minutes MAE: all player-games', rows: p => p.filter(hasLog), loss: lossMin },
  { id: 'C12', s: 'S3', split: 'player', title: 'Minutes MAE: started previous game', rows: p => p.filter(r => hasLog(r) && r.starterLast), loss: lossMin },
  { id: 'C13', s: 'S3', split: 'player', title: 'Minutes MAE: came off the bench previous game', rows: p => p.filter(r => hasLog(r) && !r.starterLast), loss: lossMin },
  { id: 'C14', s: 'S3', split: 'player', title: 'Minutes MAE: back from >= 5 missed team games', rows: p => p.filter(r => hasLog(r) && r.teamGamesMissed >= 5), loss: lossMin },
  { id: 'C15', s: 'S3', split: 'player', title: 'Minutes MAE: thin history (1–9 games)', rows: p => p.filter(lowHist), loss: lossMin },
  { id: 'C16', s: 'S3', split: 'player', title: 'Minutes MAE: playoffs', rows: p => p.filter(r => hasLog(r) && r.playoff), loss: lossMin },

  { id: 'C17', s: 'S4', split: 'player', title: 'Points MAE given actual minutes', rows: p => p.filter(hasLog), loss: lossRate('pts') },
  { id: 'C18', s: 'S4', split: 'player', title: 'Rebounds MAE given actual minutes', rows: p => p.filter(hasLog), loss: lossRate('reb') },
  { id: 'C19', s: 'S4', split: 'player', title: 'Assists MAE given actual minutes', rows: p => p.filter(hasLog), loss: lossRate('ast') },
  { id: 'C20', s: 'S4', split: 'player', title: 'Points MAE, thin history (1–9 games)', rows: p => p.filter(lowHist), loss: lossRate('pts') },

  { id: 'C21', s: 'S5', split: 'player', title: 'Points over/under at x.5 line nearest projection', rows: p => p.filter(propOk.pts), loss: lossProp('pts', half) },
  { id: 'C22', s: 'S5', split: 'player', title: 'Rebounds over/under at x.5 line nearest projection', rows: p => p.filter(propOk.reb), loss: lossProp('reb', half) },
  { id: 'C23', s: 'S5', split: 'player', title: 'Assists over/under at x.5 line nearest projection', rows: p => p.filter(propOk.ast), loss: lossProp('ast', half) },
  { id: 'C24', s: 'S5', split: 'player', title: 'Points tails: x.5 lines at 75% and 125% of projection', rows: p => p.filter(r => propOk.pts(r) && r.ref.pts >= 8).flatMap(r => [{ ...r, tail: 0.75 }, { ...r, tail: 1.25 }]), loss: (c, r) => lossProp('pts', m => half(m * r.tail))(c, r) },
  { id: 'C25', s: 'S5', split: 'player', title: 'Integer lines (rebounds), pushes excluded', rows: p => p.filter(propOk.reb), loss: lossProp('reb', m => Math.round(m)) },
];
