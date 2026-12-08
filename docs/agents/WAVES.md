# Agent waves (platform limits: 20 concurrent sub-agents; 5-hour usage windows)

| Wave | Agents | Purpose | Status |
|---|---|---|---|
| 0 | 10 | original build: feeds, NFL, NBA, calibration, lists, Lab, red-team, UX, research, weather | done |
| 1a | 6 | HF Pinnacle chunk copy | superseded: lead pulled the file directly (byte-exact, sha256 in PROVENANCE) |
| 1b | 20 | expert reviews → docs/reviews/*.md | interrupted by usage limit; resumed after reset |
| 1c | 5 | reviews: security, time/DST, test quality, performance, spec compliance | queued |
| 2 | 10 | research → docs/research/*.md (priors, play rates, dispersion, CLV, RG evidence, base rates) | queued |
| 3 | 62 | history gathering: NFL weekly usage (32 teams), NBA logs + priors (30 teams) | queued |
| 4 | ~8 | builders: runner/scheduler, static site, box-score grader, backfill planner, real-data walk-forward NFL/NBA, base-rate builder, red-team round 2 | queued |
| 5 | n | fixers: apply ranked review findings module by module | queued |
