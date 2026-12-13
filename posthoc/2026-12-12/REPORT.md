# Post-hoc check — NBA 2026-12-12

> **POST-HOC CHECK, NOT A LOCKED RECORD.** The model's numbers for this slate were captured from the 2026-12-13T03:06:31.769Z snapshot, after most games had tipped. They are graded here only to learn how the model behaves. Nothing here is in the pick-ledger.

Graded 2026-12-13T05:38:33.591Z against ESPN final box scores. Finals: 8/8.

## Headline (excludes contaminated games)

| Call | Record |
|---|---|
| Winner (model win prob > 50%) | 3-4 (42.9%) |
| Against the spread (pre-game ESPN line) | 3-3 (50%) |
| Over/under (pre-game ESPN total) | 4-2 (66.7%) |
| Margin error (avg, pts) | 10.7 |
| Total error (avg, pts) | 19.7 |

## Player projections by stat

Band = the model's 10th–90th percentile range; a well-calibrated model lands about 80% inside it.

| Stat | Players | In band | Avg miss | Bias (actual − proj) | Above band | Below band |
|---|---|---|---|---|---|---|
| PTS | 136 | 67.6% | 5.2 | -0.44 | 21 | 23 |
| REB | 136 | 81.6% | 2.2 | 0.28 | 20 | 5 |
| AST | 136 | 86% | 1.69 | 0.35 | 19 | 0 |
| FG3M | 136 | 90.4% | 1.04 | 0.11 | 13 | 0 |
| PRA | 136 | 70.6% | 6.5 | 0.2 | 21 | 19 |

## Versus prop lines

Lines are the ESPN BET player-prop lines ESPN still served after the games (most likely the last pre-game lines; not saved before tip, so not verified). The model's lean is its mean versus the line.

| Stat | Record |
|---|---|
| PTS | 57-42 (57.6%) |
| REB | 49-39 (55.7%) |
| AST | 40-43 (48.2%) |
| FG3M | 51-30 (63%) |
| PRA | 56-28 (66.7%) |
| ALL | 253-182 (58.2%) |

## Games

| Game | Final | Winner | ATS | O/U | Margin err | Total err | Note |
|---|---|---|---|---|---|---|---|
| MIL@MEM | MIL 103 – MEM 136 | MEM hit | — | — | 22.3 | 11.7 | contaminated, excluded; line read after game |
| CHA@WSH | CHA 96 – WSH 90 | WSH miss | — | — | -9.9 | -33.7 | captured after tip; line read after game |
| ORL@PHI | ORL 118 – PHI 100 | PHI miss | PHI -1.5, miss | over 211.5, hit | -19.7 | 5.6 | captured after tip |
| GS@CLE | GS 116 – CLE 106 | CLE miss | GS +3.5, hit | over 235.5, miss | -13.2 | -12.8 | captured after tip |
| NY@MIA | NY 98 – MIA 104 | MIA hit | MIA -1.5, hit | over 220.5, miss | 4.3 | -19.1 | captured after tip |
| MIN@PHX | MIN 131 – PHX 119 | MIN hit | MIN -1.5, hit | over 214.5, hit | -10.5 | 34.6 | captured after tip |
| DEN@UTAH | DEN 137 – UTAH 123 | DEN hit | UTAH +5.5, miss | over 236.5, hit | -9.2 | 24.4 | captured after tip |
| ATL@POR | ATL 121 – POR 114 | POR miss | POR -1.5, miss | over 227.5, hit | -8.3 | 7.8 | captured before tip |

## Misses that matter

**Minutes / availability misses** (projected 20+ min but played under 10, or expected to play and did not):

- Bub Carrington (WSH, CHA@WSH): projected 11.1 min, played 0
- Deandre Ayton (WSH, CHA@WSH): projected 10.9 min, played 0
- John Ukomadu (WSH, CHA@WSH): projected 12.1 min, played 0
- Royce O'Neale (CHA, CHA@WSH): projected 15.9 min, played 0
- Tidjane Salaun (CHA, CHA@WSH): projected 9.1 min, played 0
- Jabari Walker (PHI, ORL@PHI): projected 20.3 min, played 7
- Jase Richardson (ORL, ORL@PHI): projected 22.4 min, played 2
- Jaylon Tyson (CLE, GS@CLE): projected 22.6 min, played 0
- Thomas Bryant (CLE, GS@CLE): projected 14.2 min, played 0
- Mario Hezonja (CLE, GS@CLE): projected 14.8 min, played 0
- Craig Porter Jr. (CLE, GS@CLE): projected 8.3 min, played 0
- Will Richard (GS, GS@CLE): projected 17.4 min, played 0
- LJ Cryer (GS, GS@CLE): projected 12.5 min, played 0
- Simone Fontecchio (MIA, NY@MIA): projected 12.4 min, played 0
- Tim Hardaway Jr. (MIA, NY@MIA): projected 13.7 min, played 0
- Pacome Dadiet (NY, NY@MIA): projected 11.1 min, played 0
- Chris Youngblood (POR, ATL@POR): projected 16 min, played 0
- Jalen Johnson (ATL, ATL@POR): projected 30.9 min, played 9
- RayJ Dennis (ATL, ATL@POR): projected 11.2 min, played 0

**Largest points / PRA misses outside the band** (rotation players):

- Jalen Johnson (ATL, ATL@POR) PRA: projected 31.4 (21.5–41.3), actual 6; minutes 30.9 proj vs 9
- Brice Sensabaugh (UTAH, DEN@UTAH) PRA: projected 21.1 (10.1–32), actual 44; minutes 24.6 proj vs 30
- Brice Sensabaugh (UTAH, DEN@UTAH) PTS: projected 14.5 (6.3–22.7), actual 35; minutes 24.6 proj vs 30
- Donovan Mitchell (CLE, GS@CLE) PRA: projected 25.7 (16.6–34.7), actual 46; minutes 26 proj vs 37
- Kingston Flemings (ATL, ATL@POR) PRA: projected 17.2 (9.4–25), actual 37; minutes 25.4 proj vs 39
- Donovan Mitchell (CLE, GS@CLE) PTS: projected 18.3 (11–25.6), actual 38; minutes 26 proj vs 37
- Evan Mobley (CLE, GS@CLE) PRA: projected 19.9 (11.8–28.1), actual 39; minutes 24.7 proj vs 36
- Trey Lyles (MIN, MIN@PHX) PRA: projected 26.5 (13.7–39.3), actual 8; minutes 33.7 proj vs 29
- Jaden McDaniels (MIN, MIN@PHX) PRA: projected 37 (25.5–48.6), actual 19; minutes 40.2 proj vs 30
- Brandon Miller (CHA, CHA@WSH) PRA: projected 18.4 (10.8–26), actual 35; minutes 24.1 proj vs 36
- Jalen Johnson (ATL, ATL@POR) PTS: projected 19.6 (12.1–27.1), actual 3; minutes 30.9 proj vs 9
- Yaxel Lendeborg (GS, GS@CLE) PRA: projected 26.8 (17.5–36.1), actual 43; minutes 28.9 proj vs 36

**Biggest total miss:** MIN@PHX, model 215.4 vs actual 250.

## Caveats

- MIL@MEM: engine ran while game state was "post" (Final); inputs are pre-game style, not locked; CONTAMINATED: input game logs already include this game; excluded from the headline record
- CHA@WSH: engine ran while game state was "post" (Final); inputs are pre-game style, not locked
- ORL@PHI: engine ran while game state was "in" (2:15 - 4th); inputs are pre-game style, not locked
- GS@CLE: engine ran while game state was "in" (9:18 - 4th); inputs are pre-game style, not locked
- NY@MIA: engine ran while game state was "in" (7:43 - 3rd); inputs are pre-game style, not locked
- MIN@PHX: engine ran while game state was "in" (0.0 - 2nd); inputs are pre-game style, not locked
- DEN@UTAH: engine ran while game state was "in" (1:02 - 1st); inputs are pre-game style, not locked
- Saturday prop lines were never saved before tip, so player grading is against the model's own ranges, plus any lines ESPN still served after the games.
- Most of the model's spread and total leans were within a few points of 50%, so they are close to coin flips.
- Small sample: one night. Use it to spot patterns, not to judge the model.
