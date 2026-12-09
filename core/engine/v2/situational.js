// Situational spots (module `situational`) — DISPLAY ONLY.
//
// Tags each team in a game with every schedule/result "spot" that applies
// (revenge, letdown, lookahead, after blowout win/loss, after loss, long
// homestand, first home game after a road trip, early tip), and attaches to
// each tag:
//   - what the published literature says (or "no reliable evidence"),
//   - this season's n and result vs a simple strength expectation, computed
//     walk-forward from daily.json (detection only ever sees earlier games),
//   - an automatic "why it may be noise" note.
//
// NOTHING here enters the projection. Every output carries inModel:false.
// The expectation used for "result vs expectation" is NOT a closing spread
// (daily.json has no historical lines); it is a leave-one-out net-rating
// expectation and is labelled as such. Nothing here is an "edge".
//
// Plain ES module, zero dependencies, no platform APIs beyond Intl (Node 22,
// Cloudflare Workers, browsers). Pure functions; never throws on data gaps.

export const VERSION = '2.0.0-situational';

/**
 * Thresholds. All are definitional choices (UNVERIFIED priors), not fitted
 * coefficients. The test that would settle them: a multi-season walk-forward
 * of each spot's residual vs the closing no-vig spread (see docs/research/situational.md).
 */
export const DEFAULTS = Object.freeze({
  hca: 2.0,                 // pts; same prior the v1 engine ships (snapshot.method.hca)
  blowoutPts: 20,           // |margin| >= 20 = blowout (UNVERIFIED prior)
  revengeBlowoutPts: 15,    // revenge flagged "blowout revenge" when last meeting lost by >= 15
  letdownGapNet: 4,         // previous (beaten) opponent stronger than current opponent by >= 4 net pts
  lookaheadGapNet: 4,       // next opponent stronger than current opponent by >= 4 net pts
  strongNet: 3,             // "strong" opponent = net rating >= +3 pts/game
  homestandMin: 4,          // this game is >= 4th straight home game
  roadTripMin: 3,           // first home game after >= 3 straight road games
  earlyTipHourLocal: 17,    // tip before 17:00 venue-local time = early tip
  marginSdPrior: 12.5,      // UNVERIFIED prior: per-game SD of margin around an expectation, used when n < 5
  minNForSd: 5,
  slateTz: 'America/New_York',
});

const S = (title, url, note) => Object.freeze({ title, url, note });

// Sources (all fetched/verified via web search 2026-12-08; see docs/research/situational.md).
const SRC = Object.freeze({
  camerer: S('Camerer (1989) Does the Basketball Market Believe in the "Hot Hand"? AER 79(5):1257-1261',
    'https://thesportjournal.org/article/the-effect-of-momentum-on-the-nba-point-spread-market' /* secondary summary; primary not fetched */, 'Spreads move with streaks; outcomes do not; error too small to profit after vig (1983-86).'),
  brownSauer: S('Brown & Sauer (1993) Does the Basketball Market Believe in the Hot Hand? Comment. AER 83(5):1377-1386',
    'https://thesportjournal.org/article/the-effect-of-momentum-on-the-nba-point-spread-market' /* secondary summary; primary not fetched */, 'Both spreads and outcomes respond to streaks; market belief not shown to be irrational.'),
  paulWeinbach2005: S('Paul & Weinbach (2005) Bettor Misperceptions in the NBA: the overbetting of large favorites and the "hot hand". J Sports Econ 6(4)',
    'https://journals.sagepub.com/doi/10.1177/1527002504266861', 'Fading winning streaks rejected a fair bet in 1995-96..2001-02.'),
  jgbe2011: S('Revisiting the "hot hand" hypothesis in the NBA betting market using actual sportsbook betting percentages. J Gambling Business & Economics 5(2), 2011',
    'https://www.ubplj.org/index.php/jgbe/article/view/569', 'Public over-bets streaks, but wagering against the hot hand does not beat efficiency; closing price unbiased.'),
  arkes2011: S('Arkes (2011) Do gamblers correctly price momentum in NBA betting markets? J Prediction Markets 5(1)',
    'https://www.ubplj.org/index.php/jpm/article/view/485', 'Real momentum exists; gamblers overstate it; little evidence the mispricing is exploitable.'),
  ijfs2014: S('"Hot Hand" in the NBA Point Spread Betting Market: A 34-Year Analysis. Int J Financial Studies 2(4):359, 2014',
    'https://www.mdpi.com/2227-7072/2/4/359', 'Streaks move both spreads and margins (37,162 games); long streaks move spreads more than outcomes.'),
  entineSmall: S('Entine & Small (2008) The Role of Rest in the NBA Home-Court Advantage. JQAS 4(2)',
    'https://repository.upenn.edu/server/api/core/bitstreams/1843753f-32ab-44f1-9c7f-f2fa4c553b19/content',
    'B2B costs ~1.8 pts; opponent on 2nd game of road trip +1.0 pt for home (p=.07); 3rd/4th+ game of trip ~0.'),
  ashman2010: S('Ashman, Bowman & Lambrinos (2010) The Role of Fatigue in NBA Wagering Markets: the surprising "home disadvantage situation". J Sports Econ 11(6)',
    'https://journals.sagepub.com/doi/10.1177/1527002509357545', 'Home team on 2nd night of a B2B vs a rested visitor did poorly ATS over 19 seasons.'),
  steenland1997: S('Steenland & Deddens (1997) Effect of Travel and Rest on Performance of Professional Basketball Players. SLEEP 20(5):366',
    'https://academic.oup.com/sleep/article-abstract/20/5/366/2732135', 'Rest helps; few consistent distance/direction effects; circadian hint only in n=101 coast-to-coast subset (p=.07).'),
  sleep2021: S('Impacts of travel distance and direction on back-to-back games in the NBA (2013-2020). SLEEP 44 Suppl 2, A118 (abstract 295), 2021',
    'https://academic.oup.com/sleep/article/44/Supplement_2/A118/6260128', 'Away-then-home B2B wins 54.4%; each extra 500 km of travel home ~-4% win likelihood.'),
  pradhan2022: S('Pradhan, Chachad & Alton (2022) Additional on-court advantages gained during eastward travel in the NBA playoffs. J Sports Analytics',
    'https://content.iospress.com/articles/journal-of-sports-analytics/jsa200577', 'Playoffs 2013-19: evening games had higher 3P% than afternoon games; cites Roy & Forest (2018) circadian results.'),
  krieger2015: S('Krieger (2015) Anchoring, affect, and efficiency of sports gaming markets around playoff positioning. Financial Services Review 24:313-329',
    'https://openjournals.libs.uga.edu/fsr/article/download/3242/2876', 'Letdown after LOCKING a playoff seed: opening lines inefficient, mostly priced by the close.'),
  qssRevenge: S('Quantum Sports Solutions (2018) NFL Betting Angles Fact or Fiction #10: Revenge (practitioner analysis, NFL not NBA)',
    'https://www.quantumsportssolutions.com/blogs/handicappers-library/nfl-betting-angles-fact-or-fiction-10-revenge',
    'Strength-adjusted revenge effect -1.28 pts, p~0.42; closing line puts zero weight on revenge. Not peer reviewed.'),
});

/**
 * Spot catalogue. `literature.verdict` is one of:
 *  'no reliable evidence' | 'real effect, priced' | 'real effect, mostly priced' | 'mispricing reported, not robust'
 */
export const SPOTS = Object.freeze({
  revenge: {
    label: 'Revenge spot',
    definition: 'Team lost its most recent meeting with this opponent earlier this season.',
    literature: {
      verdict: 'no reliable evidence',
      effect: 'No NBA study found. Best available (NFL, practitioner): -1.28 pts strength-adjusted, not significant, and the closing line already gives it zero weight.',
      sources: [SRC.qssRevenge],
    },
  },
  letdown: {
    label: 'Letdown spot',
    definition: 'Previous game was a win over a strong opponent (net >= +3) who is >= 4 net pts better than tonight\'s opponent.',
    literature: {
      verdict: 'no reliable evidence',
      effect: 'No NBA study of "after a big win" letdown. The only market study (Krieger 2015) uses a different letdown (after locking a playoff seed): opening lines mispriced, closing lines mostly not.',
      sources: [SRC.krieger2015],
    },
  },
  lookahead: {
    label: 'Lookahead spot',
    definition: 'Next game is vs a strong opponent (net >= +3) who is >= 4 net pts better than tonight\'s opponent.',
    literature: {
      verdict: 'no reliable evidence',
      effect: 'No peer-reviewed NBA (or NFL) test found.',
      sources: [],
    },
  },
  after_blowout_win: {
    label: 'After a blowout win',
    definition: 'Previous game won by >= 20.',
    literature: {
      verdict: 'mispricing reported, not robust',
      effect: 'No blowout-specific NBA study. Closest: streak/momentum work — spreads over-react to recent results (Camerer 1989; Paul & Weinbach 2005 found fading winners profitable 1995-2002) but later samples find closing lines unbiased (JGBE 2011; Arkes 2011).',
      sources: [SRC.camerer, SRC.paulWeinbach2005, SRC.jgbe2011, SRC.arkes2011],
    },
  },
  after_blowout_loss: {
    label: 'After a blowout loss',
    definition: 'Previous game lost by >= 20.',
    literature: {
      verdict: 'mispricing reported, not robust',
      effect: 'No blowout-specific NBA study. Streak literature: losers slightly undervalued in early samples (Camerer 1989), not exploitable after vig; closing line unbiased in later samples (JGBE 2011).',
      sources: [SRC.camerer, SRC.brownSauer, SRC.jgbe2011, SRC.ijfs2014],
    },
  },
  after_loss: {
    label: 'After a loss',
    definition: 'Previous game was a loss (streak length reported).',
    literature: {
      verdict: 'real effect, mostly priced',
      effect: 'Momentum is real but small (Arkes 2011; IJFS 2014, 34 seasons). Spreads already move with streaks; bettors overstate it but the gap is not reliably exploitable (Arkes 2011; JGBE 2011).',
      sources: [SRC.arkes2011, SRC.ijfs2014, SRC.jgbe2011, SRC.brownSauer],
    },
  },
  long_homestand: {
    label: 'Long homestand',
    definition: 'This is at least the 4th straight home game.',
    literature: {
      verdict: 'no reliable evidence',
      effect: 'No homestand-length study found. Mirror evidence: opponent road-trip length beyond game 2 adds ~0 pts (Entine & Small 2008: 3rd game +0.13, 4th+ -0.08, both n.s.).',
      sources: [SRC.entineSmall],
    },
  },
  first_home_after_road_trip: {
    label: 'First home game after a road trip',
    definition: 'Home game immediately after >= 3 straight road games.',
    literature: {
      verdict: 'real effect, mostly priced',
      effect: 'Travel/rest effects are real (B2B ~-1.8 pts, Entine & Small 2008; away-then-home B2B wins 54.4%, -4%/500 km, SLEEP 2021). Markets price rest except a reported subset: home team on 2nd night of a B2B vs a rested visitor underperforms ATS (Ashman et al. 2010). "First game home" itself is untested.',
      sources: [SRC.entineSmall, SRC.sleep2021, SRC.ashman2010, SRC.steenland1997],
    },
  },
  early_tip: {
    label: 'Early tip',
    definition: 'Tip before 17:00 venue-local time.',
    literature: {
      verdict: 'no reliable evidence',
      effect: 'Circadian/time-of-day effects are documented in performance (Steenland & Deddens 1997 hint, n=101; Pradhan et al. 2022: afternoon playoff games lower 3P%), but no study tests whether NBA lines misprice afternoon tips.',
      sources: [SRC.steenland1997, SRC.pradhan2022],
    },
  },
});

export const SPOT_KEYS = Object.freeze(Object.keys(SPOTS));

// ------------------------------------------------------------------ helpers

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const r1 = (x) => (isNum(x) ? Math.round(x * 10) / 10 : null);
const r2 = (x) => (isNum(x) ? Math.round(x * 100) / 100 : null);

/**
 * Calendar date (YYYY-MM-DD) of an ISO instant in a time zone.
 * Plain YYYY-MM-DD input is returned unchanged.
 * @param {string} iso
 * @param {string} [tz]
 * @returns {string|null}
 */
export function localDate(iso, tz = DEFAULTS.slateTz) {
  if (typeof iso !== 'string') return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  try {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d);
    const get = (t) => parts.find((p) => p.type === t)?.value;
    return `${get('year')}-${get('month')}-${get('day')}`;
  } catch { return d.toISOString().slice(0, 10); }
}

/**
 * Venue-local hour (0-23, fractional minutes) of an ISO instant.
 * @param {string} iso
 * @param {string} tz IANA zone
 * @returns {number|null}
 */
export function localHour(iso, tz) {
  if (typeof iso !== 'string' || !tz) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d);
    const h = Number(parts.find((p) => p.type === 'hour')?.value);
    const m = Number(parts.find((p) => p.type === 'minute')?.value);
    return isNum(h) && isNum(m) ? h + m / 60 : null;
  } catch { return null; }
}

/** Completed games only, sorted ascending by date, with margin. */
function cleanSchedule(schedule) {
  if (!Array.isArray(schedule)) return [];
  return schedule
    .filter((g) => g && typeof g.date === 'string' && isNum(g.pts) && isNum(g.opp) && g.oppAbbr)
    .map((g) => ({ date: g.date.slice(0, 10), oppAbbr: g.oppAbbr, home: !!g.home, pts: g.pts, opp: g.opp, margin: g.pts - g.opp }))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

// --------------------------------------------------------------- strengths

/**
 * Net-rating table (mean margin per game) for every team with a schedule in daily.json.
 * Stores sums so a single game can be left out.
 * @param {object} daily daily.json
 * @param {Record<string, number>} [override] abbr -> net pts/game (e.g. from the engine); wins over schedule-derived values
 * @returns {Record<string, {net:number, n:number, sum:number, source:string}>}
 */
export function strengthTable(daily, override = null) {
  const out = {};
  const teams = daily && typeof daily.teams === 'object' && daily.teams ? daily.teams : {};
  for (const [abbr, t] of Object.entries(teams)) {
    const s = cleanSchedule(t && t.schedule);
    if (!s.length) continue;
    const sum = s.reduce((a, g) => a + g.margin, 0);
    out[abbr] = { net: sum / s.length, n: s.length, sum, source: 'daily.schedule' };
  }
  if (override && typeof override === 'object') {
    for (const [abbr, v] of Object.entries(override)) if (isNum(v)) out[abbr] = { net: v, n: null, sum: null, source: 'override' };
  }
  return out;
}

/** Net for `abbr`, leaving out one game margin (from that team's perspective) when possible. */
function netOf(table, abbr, leaveOutMargin = null) {
  const t = table[abbr];
  if (!t) return null;
  if (leaveOutMargin != null && isNum(t.sum) && t.n > 1) return (t.sum - leaveOutMargin) / (t.n - 1);
  return t.net;
}

// --------------------------------------------------------------- detection

/**
 * Detect every spot that applies to one team for one game.
 *
 * @param {object} p
 * @param {string} p.team     team abbr
 * @param {string} p.opp      opponent abbr
 * @param {boolean} p.home    team is home
 * @param {string} p.date     game date (YYYY-MM-DD, slate-local) — only games strictly before it are history
 * @param {Array}  p.schedule team schedule (daily.json format; any order)
 * @param {{date:string, oppAbbr:string, home:boolean}|null} [p.nextGame] team's next game after this one, if known
 * @param {string|null} [p.tipISO] tip time ISO
 * @param {string|null} [p.venueTz] venue IANA tz
 * @param {Record<string,{net:number}>} [p.strength] strength table
 * @param {{opp?:number|null, prevOpp?:number|null, nextOpp?:number|null}} [p.leaveOut] margins to leave out of strengths (walk-forward stats)
 * @param {object} [p.opts] overrides of DEFAULTS
 * @returns {{spots: Array<{key:string, detail:object}>, undetermined: Array<{key:string, reason:string}>}}
 */
export function detectSpots(p) {
  const o = { ...DEFAULTS, ...(p && p.opts) };
  const spots = [];
  const undetermined = [];
  if (!p || !p.team || !p.opp || typeof p.date !== 'string') {
    return { spots, undetermined: SPOT_KEYS.map((key) => ({ key, reason: 'missing team/opponent/date' })) };
  }
  const strength = p.strength || {};
  const lo = p.leaveOut || {};
  const hist = cleanSchedule(p.schedule).filter((g) => g.date < p.date);
  const prev = hist[hist.length - 1] || null;
  const oppNet = netOf(strength, p.opp, lo.opp ?? null);

  // revenge
  const meetings = hist.filter((g) => g.oppAbbr === p.opp);
  const lastMeet = meetings[meetings.length - 1];
  if (lastMeet && lastMeet.margin < 0) {
    spots.push({ key: 'revenge', detail: { lastMeeting: lastMeet.date, lostBy: -lastMeet.margin, blowout: -lastMeet.margin >= o.revengeBlowoutPts, meetingsThisSeason: meetings.length } });
  }

  if (!prev) {
    for (const k of ['letdown', 'after_blowout_win', 'after_blowout_loss', 'after_loss']) undetermined.push({ key: k, reason: 'no completed game before this one' });
  } else {
    // after loss / blowouts
    if (prev.margin < 0) {
      let streak = 0;
      for (let i = hist.length - 1; i >= 0 && hist[i].margin < 0; i--) streak++;
      spots.push({ key: 'after_loss', detail: { prevDate: prev.date, prevOpp: prev.oppAbbr, margin: prev.margin, lossStreak: streak } });
    }
    if (prev.margin >= o.blowoutPts) spots.push({ key: 'after_blowout_win', detail: { prevDate: prev.date, prevOpp: prev.oppAbbr, margin: prev.margin } });
    if (prev.margin <= -o.blowoutPts) spots.push({ key: 'after_blowout_loss', detail: { prevDate: prev.date, prevOpp: prev.oppAbbr, margin: prev.margin } });

    // letdown
    if (prev.margin > 0) {
      const prevNet = netOf(strength, prev.oppAbbr, lo.prevOpp ?? null);
      if (prevNet == null || oppNet == null) {
        undetermined.push({ key: 'letdown', reason: `strength unknown for ${prevNet == null ? prev.oppAbbr : p.opp} (not in daily.json)` });
      } else if (prevNet >= o.strongNet && prevNet - oppNet >= o.letdownGapNet) {
        spots.push({ key: 'letdown', detail: { beat: prev.oppAbbr, beatNet: r1(prevNet), oppNet: r1(oppNet), gap: r1(prevNet - oppNet), margin: prev.margin } });
      }
    }
  }

  // lookahead
  const nx = p.nextGame;
  if (!nx || !nx.oppAbbr) {
    undetermined.push({ key: 'lookahead', reason: 'next game unknown (daily.json schedules hold completed games only)' });
  } else {
    const nextNet = netOf(strength, nx.oppAbbr, lo.nextOpp ?? null);
    if (nextNet == null || oppNet == null) {
      undetermined.push({ key: 'lookahead', reason: `strength unknown for ${nextNet == null ? nx.oppAbbr : p.opp}` });
    } else if (nextNet >= o.strongNet && nextNet - oppNet >= o.lookaheadGapNet) {
      spots.push({ key: 'lookahead', detail: { next: nx.oppAbbr, nextDate: nx.date || null, nextNet: r1(nextNet), oppNet: r1(oppNet), gap: r1(nextNet - oppNet) } });
    }
  }

  // homestand / road trip (runs of consecutive prior games by venue)
  let run = 0;
  const runHome = prev ? prev.home : null;
  for (let i = hist.length - 1; i >= 0 && hist[i].home === runHome; i--) run++;
  if (p.home && runHome === true && run + 1 >= o.homestandMin) {
    spots.push({ key: 'long_homestand', detail: { homestandGame: run + 1 } });
  }
  if (p.home && runHome === false && run >= o.roadTripMin) {
    spots.push({ key: 'first_home_after_road_trip', detail: { roadTripLength: run, lastRoadDate: prev.date } });
  }

  // early tip
  const hr = localHour(p.tipISO, p.venueTz);
  if (hr == null) undetermined.push({ key: 'early_tip', reason: 'tip time or venue time zone unknown' });
  else if (hr < o.earlyTipHourLocal) {
    const hh = Math.floor(hr), mm = Math.round((hr - hh) * 60);
    spots.push({ key: 'early_tip', detail: { localTip: `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`, tz: p.venueTz } });
  }

  return { spots, undetermined };
}

// ------------------------------------------------------------- season stats

/**
 * Walk-forward season stats per spot over every team schedule in daily.json.
 * For each completed game g of team T: spots are detected from T's games BEFORE g
 * (plus T's actual next game for lookahead), and the residual is
 *   actual margin - expected margin,
 *   expected = net_LOO(T) - net_LOO(opp, or 0 if unknown) + hca * (home ? 1 : -1)
 * where LOO strengths exclude game g. This is a strength expectation, NOT the closing spread.
 * Games between two daily.json teams are counted once per side.
 *
 * @param {object} daily
 * @param {object} [opts] DEFAULTS overrides; opts.strengthOverride passes through to strengthTable
 * @returns {{byKey: Record<string, object>, games:number, teams:number, expectation:string}}
 */
export function seasonSpotStats(daily, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const teams = daily && daily.teams && typeof daily.teams === 'object' ? daily.teams : {};
  const strength = strengthTable(daily, null); // season stats always use schedule-derived LOO strengths
  const acc = Object.fromEntries(SPOT_KEYS.map((k) => [k, { res: [], wins: 0, n: 0, oppKnown: 0 }]));
  let games = 0;
  let nTeams = 0;
  for (const [abbr, t] of Object.entries(teams)) {
    const s = cleanSchedule(t && t.schedule);
    if (!s.length) continue;
    nTeams++;
    for (let i = 0; i < s.length; i++) {
      const g = s[i];
      games++;
      const prev = s[i - 1] || null;
      const next = s[i + 1] || null;
      const { spots } = detectSpots({
        team: abbr, opp: g.oppAbbr, home: g.home, date: g.date, schedule: s,
        nextGame: next ? { date: next.date, oppAbbr: next.oppAbbr, home: next.home } : null,
        tipISO: null, venueTz: null, strength,
        // leave game g out of the opponent's strength; prev/next opponents' strengths exclude their meeting with T only if it is game g (it is not), so no leave-out.
        leaveOut: { opp: -g.margin },
        opts: o,
      });
      if (!spots.length) continue;
      const tNet = netOf(strength, abbr, g.margin);
      const oNet = netOf(strength, g.oppAbbr, -g.margin);
      const exp = (tNet ?? 0) - (oNet ?? 0) + o.hca * (g.home ? 1 : -1);
      const res = g.margin - exp;
      for (const sp of spots) {
        const a = acc[sp.key];
        a.res.push(res); a.n++; if (g.margin > 0) a.wins++; if (oNet != null) a.oppKnown++;
      }
      void prev;
    }
  }
  const byKey = {};
  for (const k of SPOT_KEYS) {
    const a = acc[k];
    if (k === 'early_tip') {
      byKey[k] = { n: null, reason: 'daily.json schedules carry no tip times; season sample not computable' };
      continue;
    }
    if (!a.n) { byKey[k] = { n: 0, w: 0, l: 0, meanResidual: null, se: null, beatExpectationPct: null, oppStrengthKnownPct: null }; continue; }
    const mean = a.res.reduce((x, y) => x + y, 0) / a.n;
    let sd = o.marginSdPrior, sdSource = 'prior';
    if (a.n >= o.minNForSd) {
      sd = Math.sqrt(a.res.reduce((x, y) => x + (y - mean) ** 2, 0) / (a.n - 1));
      sdSource = 'sample';
    }
    byKey[k] = {
      n: a.n, w: a.wins, l: a.n - a.wins,
      meanResidual: r1(mean), se: r1(sd / Math.sqrt(a.n)), sdSource,
      z: r2(mean / (sd / Math.sqrt(a.n))),
      beatExpectationPct: Math.round((100 * a.res.filter((x) => x > 0).length) / a.n),
      oppStrengthKnownPct: Math.round((100 * a.oppKnown) / a.n),
    };
  }
  return { byKey, games, teams: nTeams, expectation: `LOO net-rating difference + HCA ${o.hca} (not the closing spread)` };
}

// --------------------------------------------------------------- noise note

/**
 * Automatic "why it may be noise" note for one spot.
 * @param {string} key
 * @param {object|null} season seasonSpotStats().byKey[key]
 * @param {object} [opts]
 * @returns {string}
 */
export function noiseNote(key, season, opts = {}) {
  const spot = SPOTS[key];
  if (!spot) return 'Unknown spot.';
  const bits = [];
  const v = spot.literature.verdict;
  if (v === 'no reliable evidence') bits.push('No published test shows this spot beats the closing line.');
  else if (v === 'real effect, mostly priced') bits.push('The underlying effect is real but the market already prices most of it.');
  else if (v === 'mispricing reported, not robust') bits.push('Old samples showed a small mispricing; later samples find the closing line unbiased.');
  if (!season || season.n == null) bits.push(season && season.reason ? `No season sample: ${season.reason}.` : 'No season sample.');
  else if (season.n === 0) bits.push('Zero occurrences this season in daily.json.');
  else {
    const absZ = Math.abs(season.z ?? 0);
    bits.push(`This season n=${season.n}: ${season.meanResidual >= 0 ? '+' : ''}${season.meanResidual} pts vs expectation, ±${season.se} SE (|z|=${r1(absZ)})${absZ < 2 ? ', inside two standard errors of zero' : ''}.`);
    if (season.n < 30) bits.push(`n=${season.n} is far below the ~30-game minimum the trend engine requires before testing anything.`);
    if (season.sdSource === 'prior') bits.push(`SE uses a ${opts.marginSdPrior ?? DEFAULTS.marginSdPrior}-pt SD prior because n<${DEFAULTS.minNForSd}.`);
    if (isNum(season.oppStrengthKnownPct) && season.oppStrengthKnownPct < 100) bits.push(`Opponent strength unknown (set to league average) in ${100 - season.oppStrengthKnownPct}% of these games.`);
  }
  bits.push(`${SPOT_KEYS.length} spots are screened at once, so ~${r1(SPOT_KEYS.length * 0.05)} would look "significant" at p<.05 by chance alone.`);
  bits.push('Expectation is a net-rating model, not the closing spread, so a positive residual is not a cover rate.');
  return bits.join(' ');
}

// ----------------------------------------------------------------- tagging

/**
 * Tag one snapshot game. Display only: never feeds analyzeGame.
 *
 * @param {object} game snapshot Game ({ id, date, home:{abbr}, away:{abbr}, venue:{tz} })
 * @param {object} daily daily.json
 * @param {object} [opts]
 * @param {Record<string,{date:string,oppAbbr:string,home:boolean}>} [opts.nextGames] abbr -> next game after this one
 * @param {Record<string,number>} [opts.strengthOverride] abbr -> net pts/game
 * @param {object} [opts.season] precomputed seasonSpotStats(daily) (reuse across a slate)
 * @returns {{gameId:any, inModel:false, displayOnly:true, version:string, home:object|null, away:object|null, reason?:string}}
 */
export function tagGame(game, daily, opts = {}) {
  const base = { gameId: game && game.id != null ? game.id : null, inModel: false, displayOnly: true, version: VERSION };
  const h = game && game.home && game.home.abbr;
  const a = game && game.away && game.away.abbr;
  if (!h || !a) return { ...base, home: null, away: null, reason: 'game missing home/away abbr' };
  const teams = daily && daily.teams;
  if (!teams || typeof teams !== 'object') return { ...base, home: null, away: null, reason: 'daily.json missing teams' };
  const date = localDate(game.date, opts.slateTz || DEFAULTS.slateTz);
  if (!date) return { ...base, home: null, away: null, reason: 'game date missing or invalid' };
  const strength = strengthTable(daily, opts.strengthOverride || null);
  const season = opts.season || seasonSpotStats(daily, opts);
  const neutral = !!game.neutral;

  const side = (abbr, opp, isHome) => {
    const t = teams[abbr];
    if (!t || !Array.isArray(t.schedule)) return { abbr, spots: [], undetermined: [], reason: `no schedule for ${abbr} in daily.json` };
    const det = detectSpots({
      team: abbr, opp, home: isHome && !neutral, date, schedule: t.schedule,
      nextGame: opts.nextGames && opts.nextGames[abbr] ? opts.nextGames[abbr] : null,
      tipISO: game.date || null, venueTz: (game.venue && game.venue.tz) || null,
      strength, opts,
    });
    return {
      abbr,
      spots: det.spots.map(({ key, detail }) => {
        const sp = SPOTS[key];
        const ss = season.byKey[key] || null;
        return {
          key, label: sp.label, definition: sp.definition, detail,
          literature: { verdict: sp.literature.verdict, effect: sp.literature.effect, sources: sp.literature.sources.map((s) => ({ title: s.title, url: s.url })) },
          season: ss,
          noise: noiseNote(key, ss, opts),
          inModel: false,
        };
      }),
      undetermined: det.undetermined,
    };
  };
  return { ...base, date, home: side(h, a, true), away: side(a, h, false), seasonBasis: { games: season.games, teams: season.teams, expectation: season.expectation } };
}

/**
 * Tag every game of a snapshot. Season stats are computed once.
 * @param {object} snapshot { games: [Game] }
 * @param {object} daily daily.json
 * @param {object} [opts] as tagGame
 * @returns {{byGame: Record<string, object>, season: object, reason?: string}}
 */
export function tagSlate(snapshot, daily, opts = {}) {
  const games = snapshot && Array.isArray(snapshot.games) ? snapshot.games : [];
  const season = seasonSpotStats(daily, opts);
  const byGame = {};
  for (const g of games) byGame[g.id] = tagGame(g, daily, { ...opts, season });
  return games.length ? { byGame, season } : { byGame, season, reason: 'no games in snapshot' };
}
