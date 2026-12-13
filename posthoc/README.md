# posthoc/ — post-hoc checks of the model

**Nothing in this folder is a locked record or part of the pick-ledger.** These files grade projections the model made
but did not lock before tip. They exist to learn how the model behaves on real nights.

- `2026-12-12/projections.json` — the model's numbers for the Saturday Dec 12 slate, frozen from the snapshot
  published at 2026-12-13T03:06Z (sha256 inside). Most games had already tipped when it was built. MIL@MEM is marked
  contaminated (its own result was already in the input game logs) and is left out of the headline record.
- `2026-12-12/grades.json`, `REPORT.md` — written by `grade.mjs` in GitHub Actions once ESPN shows every game final.
- `extract-projections.mjs` — freezes projections from a snapshot. `grade.mjs` — grades them against ESPN box scores.
- `lib/ledger-sources.js` — unchanged copy of the pick logger's ESPN parsers, used read-only.
