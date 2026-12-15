# Goggle$ backtest on archived pre-game lines (2026-12-15)

Data (all free, all real, on branch `goggles-backtest-data`; scripts read it from /tmp/bt):
- ESPN BET player props for all 381 NBA games from 2026-10-20 to 2026-12-14, as ESPN still serves them: opening line and price
  for every prop, and the last line and price when it was last updated before tip. Updates after tip are live lines and are not used.
- Box scores for the same games (ESPN summary) to grade every prop and to build each player's history strictly before tip.
- Pinnacle NBA props with results, 2026-10-24 to 31 (Hugging Face, minmaxxxer, CC BY 4.0), used to check side labels and as a sharp reference.

Graded lines: 23,194 (pts 5,417, reb 5,048, fg3m 4,389, pra 4,291, ast 4,049); 6,105 also have a pre-tip closing price.
Sides: ESPN serves each prop as two unlabelled items; the first item is the over (agrees with Pinnacle's favoured side on 431 of 451
clear checks; the opening prices are calibrated with this labelling, log loss 0.687 vs 0.712 flipped).

Protocol: benchmark.frozen.json (16 cases) was written before any rival model. Tune = games before Nov 24 (12,747 eligible lines),
out-of-sample = Nov 24 to Dec 14 (7,543 lines, opening price; 1,928 with a pre-tip close). Flat 1 unit at the archived price.

Out-of-sample results (opening price):
| Design | Tune ROI | OOS picks | OOS ROI | 95% CI (by day) |
|---|---|---|---|---|
| F0 incumbent (season rate x minutes, NB, blend 0.35, EV>=3%) | -1.2% (3,544) | 1,353 | -4.3% | -9.9% to +1.6% |
| F1 hybrid (EWMA mean, fitted spread, blend 0.35, EV>=15%) | +11.2% (520) | 102 | +6.5% | -13.4% to +26.7% |
| F2 maximalist (EWMA x opponent x pace x blowout) | +9.5% (517) | 98 | +4.4% | -20.8% to +29.5% |
| F3 minimalist (last-10 average) | +5.7% (494) | 123 | -3.4% | -28.1% to +17.1% |
| F4 player-variance distribution | +7.3% (738) | 132 | +1.2% | -18.8% to +21.6% |
| Bet every line | | 15,086 | -6.4% | |
| Bet every under | -3.8% | 7,543 | -5.2% | -7.6% to -3.0% |
| ESPN vs Pinnacle fair price, EV>=3% (Oct 24-31 only) | | 63 | +6.8% | -53% to +41% |

No design reaches +18%. No design beats the 95th percentile of random picks on the same lines (about +9%), so none is proven.
Full case-by-case output: final.json.
