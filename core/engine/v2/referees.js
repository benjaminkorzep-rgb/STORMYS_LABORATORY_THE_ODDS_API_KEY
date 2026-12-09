// v2 referees module: per-crew expected deltas for game total, free-throw attempts (FTA) and home margin.
//
// Method (docs/research/referees.md has sources, derivation and the integration note):
//   1. Embedded table: one row per referee = games-weighted mean of that referee's per-game deviations from league
//      average (total points, total FTA, home-minus-visitor points), pooled over 2025-26 (full regular season) and
//      2026-27 to date. Source: Basketball-Reference referee registers, read 2026-12-08:
//        https://www.basketball-reference.com/referees/2026_register.html
//        https://www.basketball-reference.com/referees/2027_register.html
//      Columns used: "Per Game Relative" PTS and FTA, "Relative to Average" (home minus visitor) PTS.
//   2. Empirical-Bayes shrinkage per referee: shrunk = raw * n / (n + k), k = sigma^2 / tau^2, where sigma is the
//      game-level SD of the stat and tau^2 the between-referee variance, estimated by method of moments from the table
//      itself (estimateTau2). When tau^2 <= 0 (no between-referee spread beyond noise) every delta is 0.
//   3. Crew delta = sum of the three shrunk referee effects (additive referee model; with near-random partner
//      assignment a referee's mean deviation estimates his own effect, Price & Wolfers 2010 use the same
//      "essentially arbitrary assignment" argument).
//
// Pure functions, no I/O, no `node:` imports, deterministic. Missing data -> { delta: null, reason }.
// UNBACKTESTED: no delta here has been tested against closing totals/spreads. Not an "edge".

export const TABLE_AS_OF = '2026-12-08';
export const TABLE_SOURCES = [
  'https://www.basketball-reference.com/referees/2026_register.html',
  'https://www.basketball-reference.com/referees/2027_register.html',
];

// Game-level SDs used as the noise term. Computed from tests/fixtures/live/daily.json (44 complete 2026-27 games,
// 2026-10-20..2026-12-06) by gameNoiseFromDaily(): total pts SD 20.66, total FTA SD 15.11, home margin SD 21.56.
// Small-sample estimate; re-estimate nightly (see refresh spec). Sensitivity is documented in referees.md.
export const DEFAULT_SIGMA = { total: 20.66, fta: 15.11, homeMargin: 21.56 };

// [name, games, totalPtsRel, totalFtaRel, homeMarginRel]  (pooled 2025-26 + 2026-27 regular season, games-weighted)
export const REF_TABLE = [
  ['Aaron Smith', 30, -0.62, -2.36, 2.02],
  ['Agon Abazi', 5, 8.56, -5.14, 3.54],
  ['Andy Nagy', 76, 4.59, 1.89, -1.93],
  ['Ashley Moyer-Gleich', 56, -2.27, -2.57, 1.85],
  ['Ben Taylor', 32, 1.26, -1.78, 3.65],
  ['Bill Kennedy', 50, 4.01, -1.97, -1.56],
  ['Biniam Maru', 45, 1.61, 1.46, -2.17],
  ['Brandon Adair', 50, 0.05, 0.02, -1.68],
  ['Brandon Schwab', 69, 0.61, -1.61, -0.41],
  ['Brent Barnaky', 79, -0.16, 1.38, 0.38],
  ['Brent Haskill', 16, -0.75, 4.05, 0.25],
  ['Brett Nansel', 27, -1.04, -0.2, -0.71],
  ['Brian Forte', 71, -5.05, -1.72, -0.86],
  ['C.J. Washington', 55, 1.82, 0.58, -2.23],
  ['C.P. Painter', 12, -4.52, 2.2, -4.47],
  ['Catherine Chang', 2, 16.2, -0.4, -8.8],
  ['Che Flores', 60, -0.5, -1.27, -1.84],
  ['Courtney Kirkland', 68, -0.17, 1.71, -0.9],
  ['Curtis Blair', 71, -5.79, -1.1, 1.19],
  ['Danielle Scott', 45, 4.8, -0.7, -1.1],
  ['Dannica Baroody', 49, -1.7, 0.01, 1.14],
  ['David Guthrie', 12, 0.8, 1, -1.4],
  ['Dedric Taylor', 71, -2.15, -0.21, 3.1],
  ['Derrick Collins', 51, -3.07, -1.16, 1.91],
  ['Ed Malloy', 55, 0.92, -0.38, 1.98],
  ['Eric Dalen', 80, -0.63, -0.09, 1.01],
  ['Eric Lewis', 27, 6.79, 1.96, 3.29],
  ['Evan Scott', 55, -0.89, -3.63, -2.62],
  ['Gediminas Petraitis', 80, -2.84, -0.49, -2.84],
  ['Gina Catanzariti', 7, -5.4, 0.8, 2.39],
  ['Intae Hwang', 24, -0.91, -0.35, 2.03],
  ['Italo Araujo', 2, 15.7, 0.1, -4.3],
  ['J.B. DeRosa', 83, -0.26, 1.43, 0.54],
  ['J.D. Ralls', 54, -2.31, 2.16, 1.81],
  ['J.T. Orr', 50, -1.78, 1.2, 0.48],
  ['Jacyn Goble', 83, 3.26, 1.35, 0.26],
  ['James Capers Jr.', 79, 0.48, -2.84, 2.67],
  ['James Williams', 79, 1.7, -2.32, 1.49],
  ['Jason Goldenberg', 76, 2.25, 0.35, -1.73],
  ['Jenna Reneau', 49, -0.11, 0.61, -5.06],
  ['Jenna Schroeder', 58, -0.07, 0.32, -0.41],
  ['John Butler', 79, -0.87, 0.07, -2.4],
  ['John Conley', 47, 0.89, -0.88, 4.6],
  ['John Goble', 76, -0.5, -1.46, 0.46],
  ['Jonathan Sterling', 60, 3.47, -0.43, 2.59],
  ['Josh Tiven', 77, -1.03, -0.33, -3.1],
  ['JP Primm', 2, 0.7, 6.6, -7.3],
  ['Julian Scott', 2, -13.8, -6.4, 6.2],
  ['Justin Van Duyne', 83, -1.56, -1.11, -3.26],
  ['Karl Lane', 71, 0.23, -0.7, 2.39],
  ['Kastine Evans', 2, 2.2, -0.9, 1.2],
  ['Kevin Cutler', 78, -3.75, 0.65, -0.15],
  ['Kevin Scott', 77, -3.91, -2.15, 2.11],
  ['Klajdi Mulla', 6, 12.1, 11.75, 2.85],
  ['Leon Wood', 44, 1.59, 1.21, -2.35],
  ['Marat Kogut', 73, 0.76, -0.3, -1.9],
  ['Marc Davis', 76, 2.72, -0.88, -2.18],
  ['Marcy Williams', 2, 9.8, 2, -17.7],
  ['Mark Lindsay', 80, -3.47, 1.31, 0.49],
  ['Maru Biniam', 1, -7.3, -5.9, 6.7],
  ['Matt Kallio', 51, 1.19, -3.38, 4.5],
  ['Matt Myers', 58, 2.59, -1.38, 0.05],
  ['Michael Smith', 45, -0.65, 0.89, 3.84],
  ['Mitchell Ervin', 82, 0.71, 1.46, 3.75],
  ['Mousa Dagher', 71, 3.3, 1.24, -2.44],
  ['Natalie Sago', 77, 0.02, -0.2, 1.05],
  ['Nate Cearley', 17, 3.86, 3.14, -3.64],
  ['Nate Green', 71, 2.1, 1.26, -2.93],
  ['Nick Buchert', 81, -1.82, 0.82, 0.38],
  ['Pat Fraher', 66, 3.25, 4.48, -0.9],
  ['Pat O\'Connell', 51, -3.08, -0.86, 2.39],
  ['Phenizee Ransom', 65, 5.43, 1.74, -0.96],
  ['Ray Acosta', 85, 0.21, -1.49, 0.83],
  ['Robert Hussey', 61, -4.04, -0.73, 1.34],
  ['Rodney Mott', 51, -3.97, -0.25, -0.45],
  ['Scott Foster', 79, 2.42, 2.5, 0.29],
  ['Scott Twardoski', 65, -2.05, 0, 1.12],
  ['Sean Corbin', 77, 0.43, -0.6, 2.11],
  ['Sean Wright', 75, -0.04, -0.01, -2.02],
  ['Sha\'Rae Mitchell', 49, -0.44, 1.43, -0.33],
  ['Simone Jelks', 51, -1.22, 0.64, -4.12],
  ['Suyash Mehta', 58, -1.99, -1.36, 0.61],
  ['Tony Brothers', 73, 1.39, 1.2, 1.85],
  ['Tre Maddox', 61, 3.28, 0.78, 0.49],
  ['Tyler Ford', 77, 0.78, -0.06, 1.35],
  ['Tyler Ricks', 48, -1.65, -0.67, -2.37],
  ['Zach Zarba', 77, -0.13, -0.42, -0.72],
];

// Known spelling differences between NBA.com/ESPN and Basketball-Reference (normalised name -> table name).
export const NAME_ALIASES = { 'chelisa painter': 'cp painter' };

const STATS = ['total', 'fta', 'homeMargin'];
const COL = { total: 2, fta: 3, homeMargin: 4 };

/** Normalise a referee name for matching ESPN / NBA.com / Basketball-Reference spellings
 *  ("James Capers Jr." == "James Capers", "J.T. Orr" == "JT Orr"). */
export function normName(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/\(#?\d+\)/g, ' ').replace(/[.'’]/g, '').replace(/[^a-z ]+/g, ' ')
    .replace(/\b(jr|sr|ii|iii|iv)\b/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Build a lookup Map(normName -> row object) from an array-of-arrays table (REF_TABLE format). */
export function indexTable(table = REF_TABLE) {
  const m = new Map();
  for (const r of Array.isArray(table) ? table : []) {
    if (!Array.isArray(r) || !r[0] || !(Number(r[1]) > 0)) continue;
    m.set(normName(r[0]), { name: r[0], g: Number(r[1]), total: Number(r[2]) || 0, fta: Number(r[3]) || 0, homeMargin: Number(r[4]) || 0 });
  }
  return m;
}

/**
 * Method-of-moments between-referee variance: tau^2 = Var(raw means) - mean(sigma^2 / n), over referees with
 * n >= minGames. Returns { total, fta, homeMargin } (may be <= 0, meaning no detectable referee spread).
 */
export function estimateTau2(table = REF_TABLE, { sigma = DEFAULT_SIGMA, minGames = 20 } = {}) {
  const rows = [...indexTable(table).values()].filter(r => r.g >= minGames);
  const out = {};
  for (const s of STATS) {
    if (rows.length < 3 || !(sigma[s] > 0)) { out[s] = null; continue; }
    const G = rows.reduce((a, r) => a + r.g, 0);
    const mean = rows.reduce((a, r) => a + r.g * r[s], 0) / G;
    const v = rows.reduce((a, r) => a + (r[s] - mean) ** 2, 0) / (rows.length - 1);
    const noise = rows.reduce((a, r) => a + sigma[s] ** 2 / r.g, 0) / rows.length;
    out[s] = +(v - noise).toFixed(4);
  }
  return out;
}

/** Shrink one raw per-game deviation (n games) toward 0. Returns { value, weight, postVar }. */
export function shrink(raw, n, tau2, sigma) {
  if (!(tau2 > 0) || !(n > 0) || !(sigma > 0) || !Number.isFinite(raw)) return { value: 0, weight: 0, postVar: Math.max(0, tau2 || 0) };
  const k = sigma ** 2 / tau2, w = n / (n + k);
  return { value: raw * w, weight: w, postVar: tau2 * (1 - w) };
}

/**
 * Per-crew expected deltas vs a league-average crew.
 * @param {string[]} officials names as in game.officials (crew chief first if known)
 * @param {object} [opts] { table, sigma, tau2 (override per stat), minGames }
 * @returns {{delta:{total:number,fta:number,homeMargin:number}|null, sd:object|null, crew:object[], unmatched:string[],
 *           tau2:object, shrinkage:string, asOf:string, sources:string[], label:string, reason:string|null}}
 */
export function crewRefereeEffects(officials, opts = {}) {
  const { table = REF_TABLE, sigma = DEFAULT_SIGMA, minGames = 20 } = opts;
  const base = { asOf: opts.asOf || TABLE_AS_OF, sources: opts.sources || TABLE_SOURCES, label: 'UNBACKTESTED', shrinkage: 'empirical-Bayes n/(n+sigma^2/tau^2), tau^2 by method of moments' };
  const names = (Array.isArray(officials) ? officials : []).map(o => (typeof o === 'string' ? o : o && (o.name || o.displayName || o.fullName))).filter(Boolean);
  const est = estimateTau2(table, { sigma, minGames });
  const tau2 = { ...est, ...(opts.tau2 || {}) };
  if (!names.length) return { ...base, delta: null, sd: null, crew: [], unmatched: [], tau2, reason: 'officials not announced (posted ~9:00 ET on official.nba.com/referee-assignments/)' };
  const idx = indexTable(table);
  const crew = [], unmatched = [];
  for (const n of names) {
    const k = normName(n);
    const r = idx.get(k) || idx.get(NAME_ALIASES[k]);
    if (!r) { unmatched.push(n); continue; }
    const row = { name: n, tableName: r.name, games: r.g, raw: {}, shrunk: {}, weight: {} };
    for (const s of STATS) { const z = shrink(r[s], r.g, tau2[s], sigma[s]); row.raw[s] = r[s]; row.shrunk[s] = +z.value.toFixed(3); row.weight[s] = +z.weight.toFixed(3); row._pv = { ...(row._pv || {}), [s]: z.postVar }; }
    crew.push(row);
  }
  // Unmatched referees (rookies, call-ups) contribute the prior mean 0 with prior variance tau^2.
  const delta = {}, sd = {};
  for (const s of STATS) {
    delta[s] = +crew.reduce((a, c) => a + c.shrunk[s], 0).toFixed(2);
    const pv = crew.reduce((a, c) => a + c._pv[s], 0) + unmatched.length * Math.max(0, tau2[s] || 0);
    sd[s] = +Math.sqrt(pv).toFixed(2);
  }
  for (const c of crew) delete c._pv;
  const allZero = STATS.every(s => !(tau2[s] > 0));
  return { ...base, delta, sd, crew, unmatched, tau2,
    reason: !crew.length ? 'no official matched the referee table; deltas are the prior (0)'
      : allZero ? 'between-referee variance not distinguishable from game noise (tau^2 <= 0); all deltas shrunk to 0' : null };
}

/** Game-level SDs (total, FTA, home margin) from a daily.json-shaped object; reconstructs games from player logs. */
export function gameNoiseFromDaily(daily) {
  const teams = daily && daily.teams;
  if (!teams) return { value: null, reason: 'no daily.teams' };
  const games = new Map();
  for (const abbr of Object.keys(teams)) for (const p of teams[abbr].players || []) for (const r of p.log || []) {
    if (!r || !r.date || !r.oppAbbr) continue;
    const key = r.home ? `${r.date}|${abbr}|${r.oppAbbr}` : `${r.date}|${r.oppAbbr}|${abbr}`;
    const g = games.get(key) || { ftaH: 0, ftaV: 0, h: null, v: null };
    if (r.home) { g.ftaH += Number(r.fta) || 0; g.h = r.teamPts; g.v = r.oppPts; } else { g.ftaV += Number(r.fta) || 0; g.h = r.oppPts; g.v = r.teamPts; }
    games.set(key, g);
  }
  const rows = [...games.values()].filter(g => Number.isFinite(g.h) && Number.isFinite(g.v) && g.ftaH > 0 && g.ftaV > 0);
  if (rows.length < 10) return { value: null, reason: `only ${rows.length} complete games` };
  const sd = a => { const m = a.reduce((x, y) => x + y, 0) / a.length; return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); };
  return { value: { total: +sd(rows.map(g => g.h + g.v)).toFixed(2), fta: +sd(rows.map(g => g.ftaH + g.ftaV)).toFixed(2), homeMargin: +sd(rows.map(g => g.h - g.v)).toFixed(2) }, games: rows.length, reason: null };
}

/**
 * Parse a Basketball-Reference referee register page (markdown/pipe table or HTML rows already split into cells)
 * into REF_TABLE rows. Adapter spec helper for the nightly refresh; expects the column order documented in
 * referees.md: [Referee, Lg, G, FGA, FTA, PF, PTS, rel FGA, rel FTA, rel PF, rel PTS, ... , relAvg PTS (index 30)].
 * @param {string[][]} cellRows
 */
export function rowsFromRegisterCells(cellRows) {
  const out = [];
  for (const c of Array.isArray(cellRows) ? cellRows : []) {
    if (!Array.isArray(c) || c.length < 31) continue;
    const n = (s) => { const v = parseFloat(String(s).replace('+', '')); return Number.isFinite(v) ? v : 0; };
    const g = parseInt(c[2], 10);
    if (!c[0] || !(g > 0)) continue;
    out.push([String(c[0]).trim(), g, n(c[10]), n(c[8]), n(c[30])]);
  }
  return out;
}

/** Pool several seasons of rows by games-weighted mean per referee. */
export function poolSeasons(...seasons) {
  const m = new Map();
  for (const rows of seasons) for (const r of rows || []) {
    const k = normName(r[0]); const o = m.get(k) || [r[0], 0, 0, 0, 0];
    o[1] += r[1]; for (let i = 2; i < 5; i++) o[i] += r[1] * r[i]; m.set(k, o);
  }
  return [...m.values()].map(o => [o[0], o[1], +(o[2] / o[1]).toFixed(2), +(o[3] / o[1]).toFixed(2), +(o[4] / o[1]).toFixed(2)]);
}
