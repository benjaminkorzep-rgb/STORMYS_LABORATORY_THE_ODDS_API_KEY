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
});
