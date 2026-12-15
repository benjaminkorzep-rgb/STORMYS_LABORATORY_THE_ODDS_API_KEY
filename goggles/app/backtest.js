// Results of the backtest on archived pre-game lines (docs/backtest-2026-12-15 on branch claude/goggles-backtest).
// Fixed numbers, written once from final.json; re-run the backtest to change them.
export const BACKTEST = Object.freeze({
  ranAt: '2026-12-15',
  data: { lines: 23194, games: 381, from: 'Oct 20', to: 'Dec 14', book: 'ESPN BET', tuneTo: 'Nov 23', testFrom: 'Nov 24', testTo: 'Dec 14', testLines: 7543 },
  designs: [
    { id: 'F1', name: 'Backtest model (used for rankings)', how: 'Recent per-minute rate x recent minutes, wide spread, 35% model / 65% market, picks at expected return 15%+', tune: [520, 11.2], test: [102, 6.5], ci: [-13.4, 26.7], live: true },
    { id: 'F2', name: 'Full context', how: 'F1 plus opponent, pace and blowout adjustments', tune: [517, 9.5], test: [98, 4.4], ci: [-20.8, 29.5] },
    { id: 'F4', name: 'Player-specific spread', how: 'F2 with each player\'s own game-to-game spread', tune: [738, 7.3], test: [132, 1.2], ci: [-18.8, 21.6] },
    { id: 'F3', name: 'Last-10 average', how: 'Plain average of the last 10 games', tune: [494, 5.7], test: [123, -3.4], ci: [-28.1, 17.1] },
    { id: 'F0', name: 'Old Goggle$ model', how: 'Season rate x season minutes, narrow spread, picks at 3%+', tune: [3544, -1.2], test: [1353, -4.3], ci: [-9.9, 1.6] },
  ],
  baselines: [
    { name: 'Bet every line', n: 15086, roi: -6.4 },
    { name: 'Bet every under', n: 7543, roi: -5.2 },
    { name: 'Random picks, 95th percentile', n: 102, roi: 9.3 },
  ],
  f1: {
    byMarket: [['PTS', 47, 16.1], ['AST', 13, 32.2], ['PRA', 17, -0.9], ['REB', 16, -16.8], ['3PM', 9, -25.0]],
    bySide: [['Under', 101, 5.1], ['Over', 1, 146.0]],
    byWeek: [['Nov 24–30', 37, -1.4], ['Dec 1–7', 27, 4.3], ['Dec 8–14', 38, 15.8]],
    stress: [['Every price 2% worse', 4.4], ['Without its 5 best days', -16.2]],
  },
  // Tournament 2 (Dec 15): rivals for the five parts of the live model, benchmark frozen first, judged by log loss
  // (lower = more accurate chances) over all 7,541 held-out lines, and by pick ROI. Market alone: 0.68729.
  t2: {
    marketLL: 0.68729,
    parts: [
      { part: 'Chance blend', inc: 'Fixed 35% model / 65% market', win: 'Calibrated per-market fit', ll: [0.68724, 0.68663], shipped: 'Shipped as the calibrated chance' },
      { part: 'Player mean', inc: 'Recent per-minute rate x minutes', win: 'Kept (rivals: shorter memory, median, role minutes)', ll: [0.68663, 0.68639], shipped: 'Rival better but under the preset margin' },
      { part: 'Spread', inc: 'Negative binomial', win: 'Kept (rivals: normal, real past misses)', ll: [0.68663, 0.68662], shipped: 'Tie' },
      { part: 'Market chance', inc: 'Power de-vig', win: 'Kept (rivals: proportional, additive, Shin, fitted)', ll: [0.68724, 0.68719], shipped: 'Tie' },
      { part: 'Pick rule', inc: 'Expected return 15%+', win: 'Kept (rivals: other cut-offs, unders only, calibrated picks)', roi: [[102, 6.5], [34, 1.6]], shipped: 'Current rule won' },
    ],
    verdict: 'One of five parts measurably improved. A second round of rivals did not change that, so the target of three was not met.',
  },
});
