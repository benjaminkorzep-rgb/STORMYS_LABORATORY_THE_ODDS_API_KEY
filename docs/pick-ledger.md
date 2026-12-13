# Pick ledger

The app locks its own NBA player-prop picks before tip-off and never edits them afterwards.

- **When:** each snapshot run (every 20 min) looks at games tipping in the next 6 hours (GitHub runs scheduled jobs hours apart, so a shorter window misses games). A pick is locked once and never again for the same game, player and stat, even if the line moves. Nothing is locked inside 2 minutes of tip or from a snapshot older than 45 minutes.
- **What:** points, rebounds, assists, threes made and PRA. The model's chance (from the engine's projection band) is compared with the no-vig market chance (power method on both prices). A pick needs a 3-point edge and a player with at least an 85% chance to play.
- **Lines:** ESPN's free prop feed (`espnPropBets`), plus any `props` already in the snapshot. No paid feed, no keys.
- **Frozen:** every pick carries a sha256 hash of its fields. `verifyLedger` fails if any field changes, a pick was locked at or after tip, or a game/player/stat has two picks. The job refuses to write if the stored ledger fails, or if a run would drop or change a stored pick or grade.
- **Storage:** branch `pick-ledger` (`ledger.json`, `ledger.csv`, `ledger-summary.json`), pushed without force so history keeps every version. Copies are published with the site data.
- **Grading:** after the game is final (ESPN box score), a grade (win / loss / push / void) is appended in a separate list. Closing price on the same line is kept until tip for CLV.
- **Sheet:** `ledger.csv` uses the "Pick ledger" tab's columns in order. NFL-only columns (P >=1 carry, 3-game snaps) and Reliability error stay blank.
- **Promotion:** `ledger-summary.json` compares log loss with the market on the same picks and CLV with the close, against the Oct 24–31 market baseline (2,278 OVER props, log loss 0.68672, CLV -7.83%). It reads "collecting: n/300 graded" until 300 picks are decided.

Run locally: `node scripts/lock-picks.mjs --snapshot site/data/latest.json --ledger ledger/ledger.json --out site/data`. Tests: `node --test tests/ledger.test.mjs`.

ESPN's prop feed (checked 2026-12-13) sends each two-way prop as two items with the same player, stat and line and no over/under label, in no fixed order. The logger keeps the line and both prices and guesses no side: each side is judged against the dearer of the two prices (higher market chance, shorter price), so a pick from such a pair can only understate its edge. These picks carry `sidesLabelled: false`, and `ledger-summary.json` counts them as `unlabelledMarket`; while that count is above zero the market log-loss comparison flatters the market, which keeps the promotion test conservative. "Milestones" ladders and two-stat combos are skipped. If a run reads no offers from a non-empty response, it saves a short sample in `ledger-summary.json` (`lastRun.sample`).
