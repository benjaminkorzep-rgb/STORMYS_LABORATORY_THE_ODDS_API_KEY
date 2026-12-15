# Architecture bake-off benchmark (pre-registered, frozen)

Frozen on 2026-12-15 **before any challenger code existed**. The frozen files are listed with their sha256 in
`bench/MANIFEST.sha256`; `tests/bench-freeze.test.mjs` fails if any of them changes. `bench/contestants.mjs` is the
only bake-off file that may change after the freeze (challengers are registered there).

## Data and splits
Local ESPN cache only (`data-cache/espn`). No network, no paid data.
- Player subsystems (S3–S5): fit on 2019-20 … 2023-24, evaluate on **2024-25**.
- Market subsystems (S1–S2): closing odds exist only for 2019-20 … 2022-23, so fit on 2019-20 … 2021-22, evaluate on **2022-23**.
- 2025-26 (the repo's locked score season) and 2026-27 (live) are refused by `bench/data.mjs`.
- Player rows: every game a player appeared in; his log = his earlier games that season, newest first, asserted
  strictly earlier (no leakage). Same row shape as `core/normalize.js parseGamelog`.

## The five subsystems (most load-bearing for what the app shows and what the pick ledger locks)
| | Subsystem | Live code | Why load-bearing |
|---|---|---|---|
| S1 | Moneyline de-vig | `core/engine/market.js noVig` | 90% of the headline win probability (λ = 0.10) |
| S2 | Spread → win odds and score spread | `market.spreadToWp`, `sim.MARGIN_SD/TOTAL_SD` | win prob without a moneyline; every cover/over/blowout figure |
| S3 | Baseline minutes | `core/engine/minutes.js baselineMinutes` (+ 26-min return cap) | every player projection and every locked pick |
| S4 | Per-minute rates | `core/engine/players.js playerRates` | the mean of every prop projection |
| S5 | Prop over-probability | `players.band` → `ledger.pOverFromBand` | the pModel compared with the no-vig line before a pick locks |

S5 is judged on a frozen copy of the incumbent projection (`bench/ref.mjs`) so S3/S4 changes cannot move its inputs.

## Cases (25) — see `bench/cases.mjs`
S1: C01 all games · C02 heavy favourites · C03 near pick-em · C04 high hold · C05 14 adversarial price checks.
S2: C06 win prob from spread · C07 margin CRPS · C08 total CRPS · C09 |spread| ≥ 10 · C10 10 adversarial checks.
S3: C11 all · C12 starters · C13 bench · C14 back from ≥ 5 missed games · C15 1–9 game history · C16 playoffs (MAE).
S4: C17 pts · C18 reb · C19 ast · C20 thin-history pts (MAE given actual minutes).
S5: C21 pts · C22 reb · C23 ast at the x.5 line nearest the projection · C24 pts tails at 75%/125% · C25 integer reb lines, pushes dropped (log loss).

## Decision rule
Per case: paired bootstrap (2,000 resamples, seed 20261215) of challenger − incumbent row loss. **WIN** if the 95%
interval is entirely below 0, **LOSS** if entirely above, else TIE. Batteries: fewer failed checks = WIN.
A challenger replaces the incumbent only with **≥ 1 WIN and 0 LOSS** on its subsystem's eval cases; among
qualifiers the lower first-case loss wins. Hybrids are built only where two parents each win something.
Chief-arbitrator veto: fewer than 3 of 5 subsystems improved → second wave.
Challengers are developed against `--split fit` only; `--split eval` is the tournament.
