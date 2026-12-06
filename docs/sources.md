# Sources: research log for the NFL/NBA player-prop intelligence app

All sources below were read on **2026-12-05**. The "Connector" column names the MCP connector that returned the fact. "Used by module" names the module the fact is meant to support. Facts that no connector confirmed are marked **UNVERIFIED** and also listed in the final section. This file holds no personal data.

## 1. Sources table

| id | connector | URL | date read | takeaway | used by module |
|---|---|---|---|---|---|
| S01 | Wolfram (WolframAlpha) | https://www.wolframalpha.com/input?i=e%5E-0.8 | 2026-12-05 | e^-0.8 = 0.449329. This is the Poisson P(X=0) for λ=0.8, so P(X≥1) = 0.550671. | poisson / prob |
| S02 | Wolfram (WolframAlpha) | https://www.wolframalpha.com/input?i=1+-+e%5E-8 | 2026-12-05 | 1 − e^-8 = 0.99966454. This is the Poisson P(X≥1) for λ=8 (P0 = 0.000335). | poisson / prob |
| S03 | Wolfram (WolframAlpha) | https://www.wolframalpha.com/input?i=%28110%2F210%29%5E4 | 2026-12-05 | (110/210)^4 = 0.0752824. A 4-leg parlay at −110 per leg has an implied probability of 0.0753. The no-vig true probability is 0.5^4 = 0.0625, so EV per $1 = 0.0625/0.0753 − 1 ≈ −17%. | parlay |
| S04 | Tavily (search/extract) | https://the-odds-api.com/liveapi/guides/v4/ | 2026-12-05 | Response headers: `x-requests-remaining`, `x-requests-used`, `x-requests-last`. Historical event odds for additional markets (player props, alternates) exist from 2023-05-03T05:30:00Z, in 5-minute snapshots, on paid plans only. A historical call costs 10 × markets × regions. | odds_client, quota, backfill |
| S05 | Tavily (search/extract) | https://the-odds-api.com/sports-odds-data/betting-markets.html | 2026-12-05 | Player props are fetched one event at a time via `/v4/sports/{sport}/events/{eventId}/odds`, mostly from US books. Additional markets update about every 1 minute. "Alternate" player markets are X+ milestone lines. | odds_client |
| S06 | Exa (web_search_exa) | https://the-odds-api.com/ | 2026-12-05 | The homepage says featured-market history starts June 2020 and additional-market history starts May 2023, in 5-minute snapshots. | backfill |
| S07 | Exa (web_search_exa) | https://pricetrack.dev/products/the-odds-api | 2026-12-05 | Plans (third-party tracker): Starter free with 500 credits; 20K for $30; 100K for $59; 5M for $119; 15M for $249. Credits reset monthly. | quota |
| S08 | Exa (web_search_exa) | https://dino.markets/compare/the-odds-api-pricing/ | 2026-12-05 | A live-odds call costs 1 credit per region per market. Paid plans allow about 30 requests per second. This agrees with S07; neither is first-party pricing. | quota |
| S09 | Hugging Face (hf_fs) | https://huggingface.co/datasets/minmaxxxer/pinnacle-player-props-results-nba-nhl | 2026-12-05 | CC-BY-4.0 dataset of 5,487 graded Pinnacle props (2,278 NBA, 3,209 NHL), 608 players and 8 stats, from Oct 24–31, 2026 (UTC). It has open and close prices in decimal odds and the open/close no-vig fair-over probability. Results are over, under or push; voids are excluded. Overs hit 44.4% against a mean close fair-over of 44.5%, so the closing line is calibrated in aggregate. Schema is in §2. | calibration / backtest |
| S10 | alphaXiv (discover_papers) | https://www.alphaxiv.org/abs/2303.06021 | 2026-12-05 | Walsh & Joshi, "Machine learning for sports betting: should model selection be based on accuracy or calibration?" (NBA). Choosing models by calibration (classwise-ECE) gave ROI +34.69%; choosing by accuracy gave −35.17%. The best cases were +36.93% vs +5.56%. ECE was 4.46% vs 5.03%. | model selection / calibration |
| S11 | Tavily (search) | https://papers.ssrn.com/sol3/papers.cfm?abstract_id=4705918 | 2026-12-05 | Same paper, published in Machine Learning with Applications vol. 16 (June 2024), article 100539, doi:10.1016/j.mlwa.2024.100539. | model selection / calibration |
| S12 | Tavily (search) | https://researchportal.bath.ac.uk/en/publications/corrigendum-to-machine-learning-for-sports-betting-should-model-s | 2026-12-05 | Corrigendum. Share of games bet on: 82.79% vs 88.41% (arXiv said 87.55% / 89.89%). Share of bets won: 40.23% vs 38.75% (was 38.8% / 38.46%). Accuracy: 64.88% vs 65.14% (was 64.27% / 64.62%). The ROI figures are unchanged. Cite the corrected numbers. | model selection / calibration |
| S13 | Consensus (search) | https://consensus.app/papers/details/w:7b119453-36ad-41f3-beb4-b5ab236a1402/ | 2026-12-05 | Clarke, Kovalchik & Ingram (2017), "Adjusting Bookmaker's Odds to Allow for Overround", Am. J. Sports Science. The power method beats the multiplicative method and is better than or comparable to Shin. For 2-outcome markets, Shin and additive are equivalent. | devig |
| S14 | Consensus (search) | https://consensus.app/papers/details/w:90767665-09ee-4b24-9b77-8da6995ffb82/ | 2026-12-05 | Clarke (2024), "Adjusting true odds to allow for vigorish". It covers the reverse problem: turning true probabilities into a book with vig. Useful for pricing the app's own fair line against a target hold. | devig / parlay |
| S15 | Consensus (search) | https://consensus.app/papers/details/w:6deb94de-327b-4a0c-b206-d086d7493e92/ | 2026-12-05 | Whelan (2025): a generalized Shin model with insider traders. It supports Shin as an alternative devig method when the market has informed money. | devig |
| S16 | Consensus (search) | https://consensus.app/papers/details/w:2ea58bd9-4233-4212-a3ee-283901dbcad0/ | 2026-12-05 | Shin (1993), "Measuring the Incidence of Insider Trading in a Market for State-Contingent Claims", Economic Journal. This is the original Shin model: the bookmaker's spread is a function of the insider share z. | devig |
| S17 | Consensus (search) | https://consensus.app/papers/details/w:dc1a66e9-2f70-40d2-9244-9e87abba46c5/ | 2026-12-05 | Shin (1992), Economic Journal. It derives the favourite-longshot bias from insider trading, giving the theory behind non-proportional devig. | devig |
| S18 | Consensus (search) | https://consensus.app/papers/details/w:4eb1e831-ea7d-43be-8468-8f09536eb39d/ | 2026-12-05 | Coleman (2007), Applied Financial Economics. Shin z is about 2% in bookmaker markets, but almost the same z appears in the Tote market. So z picks up demand-side bias, not only insiders. Treat z as a fitted parameter, not as "insider share". | devig |
| S19 | Consensus (search) | https://consensus.app/papers/details/w:11d410f5-1c1c-4f74-be51-04be13c74c24/ | 2026-12-05 | Whelan (2023), Economica, on the favourite-longshot bias. Longshots are overpriced, which argues against a flat multiplicative devig on long-odds alternate props. | devig / alt-lines |
| S20 | Consensus (search) | https://consensus.app/papers/details/w:4aa0efc4-b5f5-4990-93a6-4ff36e9e8d36/ | 2026-12-05 | Newall et al. (2021), Risks. In 2-outcome markets there is a favourite bias. Over/under props are 2-outcome, so check the bias direction empirically (see S09). | devig / calibration |
| S21 | Consensus (search) | https://consensus.app/papers/details/w:df34ccaf-80dd-4320-aa79-a40c33bd2524/ | 2026-12-05 | Cardozo et al. (2026), on Polymarket. The favourite-longshot bias is absent in the Sports category. | parlay / prediction-market pricing |
| S22 | Exa (web_search_exa) | https://export.arxiv.org/pdf/2607.14430 | 2026-12-05 | Moshrefi (2026), "Prices, Probabilities, and Parlays", on Kalshi cross-game parlays from Apr 29 to May 13, 2026 (N = 12,639). The median overpricing ratio R is 0.991 at 2 legs, 1.005 at 5, 1.066 at 8, 1.223 at 10 and 1.305 at 11. That is about +3% per leg (β1 ≈ 0.029, R² = 0.94). Fees are excluded. | parlay pricing |
| S23 | Exa (web_search_exa) | https://www.accuscore.com/ratings/parlays | 2026-12-05 | AccuScore, NFL games Nov 24 to Dec 1. Same-game parlay markup is 1.068× at 2 legs and 1.515× at 6+ legs. Multi-game markup is 1.000× to 1.059×. Same-game parlays carry far more markup than independent legs. | parlay pricing / SGP |
| S24 | Exa (web_search_exa) | https://rg.org/news/gambling-industry/kalshi-record-volume-longshot-parlays-house-edge | 2026-12-05 | Kalshi house edge is about 2.5% on 2-leg parlays and about 25% on 10+ legs. This agrees in direction with S22. | parlay pricing |
| S25 | alphaXiv (discover_papers) | https://www.alphaxiv.org/abs/2611.10152 | 2026-12-05 | "Modeling the Joint Distribution of Box Score Statistics: A Gaussian Copula Approach", arXiv 2611.10152 (UVA, 2026-11-06). It models correlation between a player's box-score stats with a Gaussian copula over marginal count models. | SGP correlation |
| S26 | Lacuna Research (search_lacuna) | https://lacuna.tiptreesystems.com/work/predicting-good-probabilities-with-supervised-learning/version/art_6b167aab49654667a119dd76b4cedf74 | 2026-12-05 | Niculescu-Mizil & Caruana (ICML 2005), "Predicting good probabilities with supervised learning", doi:10.1145/1102351.1102430. It compares Platt scaling with isotonic regression: isotonic is better with ample data, Platt with little data. | calibration |
| S27 | Parallel Search (web_search) | https://pubsonline.informs.org/doi/10.1287/mnsc.2022.00456 | 2026-12-05 | Simon (2024), Management Science 70(12):8583–8611, on 3,681 MLB games at 4 books. Line changes are negatively autocorrelated, so books overreact. The forecast at start time on weekend day games is worse than 90 minutes earlier. | line-move features / CLV |
| S28 | Parallel Search (web_search) | https://journals.sagepub.com/doi/10.1177/15586235251394815 | 2026-12-05 | Simon (2025), Int. J. Sport Finance 20(4):211–231, on NFL, NBA and NHL moneylines at 3 books, 2019–2023. Negative autocorrelation of price changes appears in every sport. NBA shows a weekend effect. Individual prices are otherwise mostly accurate. | line-move features / CLV |
| S29 | Parallel Search (web_search) | https://spinup-000d1a-wp-offload-media.s3.amazonaws.com/faculty/wp-content/uploads/sites/3/2021/08/AssetPricingandSportsBetting_JF.pdf | 2026-12-05 | Moskowitz, "Asset Pricing and Sports Betting" (JF submission). Regressing close-to-end return on open-to-close return gives a coefficient of about −0.50: roughly half of the open-to-close move reverses by game end, with similar results across NBA, NFL, MLB and NHL. The PDF does not show the author name; the attribution is UNVERIFIED. | line-move features |
| S30 | Tavily (search) | https://www.statmuse.com/nfl/ask/emanuel-wilson-versus-bears | 2026-12-05 | Emanuel Wilson's games against the Bears, with carries in each (see §3). | Wilson replay test |
| S31 | Exa (web_search_exa) | https://www.pro-football-reference.com/boxscores/202601100chi.htm | 2026-12-05 | 2025 Wild Card (Jan 10, 2026), GB 27 at CHI 31: Wilson had 1 carry for 3 yards. | Wilson replay test |
| S32 | Parallel Search (web_search) | https://www.cbssports.com/fantasy/football/news/seahawks-emanuel-wilson-relegated-to-special-teams-monday/ | 2026-12-05 | RotoWire note on CBS: in 2026 Week 8 MNF vs CHI, Wilson played 0 offensive snaps and 7 special-teams snaps, with 0 carries and 0 targets. | Wilson replay test |
| S33 | Parallel Search (web_search) | https://www.seahawks.com/news/jadarian-price-zach-charbonnet-active-as-expected-for-seahawks-week-8-game-vs-bears | 2026-12-05 | Week 8 inactives: Charbonnet (making his 2026 debut, off PUP after an ACL injury) and Jadarian Price (activated off IR) were both active. Velus Jones Jr. (hamstring) was out. | Wilson replay test / inactives |
| S34 | Parallel Search (web_search) | https://sports.mynorthwest.com/nfl/seattle-seahawks/inactives-whos-in-whos-out-seattle-seahawks-chicago-bears | 2026-12-05 | Confirms the Week 8 SEA–CHI inactives list. Wilson had no injury designation. | Wilson replay test / inactives |
| S35 | Parallel Search (web_search) | https://betdecider.com/picks/emanuel-wilson-week-8-seahawks-vs-bears | 2026-12-05 | Pregame prop: Wilson rushing yards 19.5 at −110. Kickoff listed as 8:15 PM ET. | Wilson replay test / odds snapshot |
| S36 | Parallel Search (web_search) | https://www.fanduel.com/research/nfl/player-news/game-updates/emanuel-wilson-and-seahawks-play-bears-in-week-8-11-2-2026 | 2026-12-05 | FanDuel Research listed his rushing-yards line at 18.5. | Wilson replay test / odds snapshot |
| S37 | Parallel Search (web_search) | https://dknetwork.draftkings.com/2026/11/02/bears-vs-seahawks-player-prop-bet-splits | 2026-12-05 | DraftKings prop splits listed Wilson rushing yards at 22.5 and projected 5.3 carries. | Wilson replay test / odds snapshot |
| S38 | Parallel Search (web_search) | https://www.statmuse.com/nfl/ask/emmanuel-wilson-rushing-attempts-game-log | 2026-12-05 | 2026 game log: Week 5 (20 carries), Week 6 (14), Week 7 (24), Week 8 (0). Healthy scratch in Weeks 10 and 12. | Wilson replay test |
| S39 | Parallel Search (web_search) | https://www.footballdb.com/teams/nfl/seattle-seahawks/snap-counts | 2026-12-05 | Seahawks weekly snap counts confirm the Week 8 split: Wilson had 0 offensive snaps. | Wilson replay test |
| S40 | Parallel Search (web_search) | http://cheeseheadtv.com/blog/packers-snap-counts-v-chicago-week-18-2023-134 | 2026-12-05 | 2023 Week 18, CHI at GB on Jan 7, 2024: Wilson did not play. Aaron Jones had 49 snaps and Patrick Taylor 11. | Wilson replay test (candidate A) |
| S41 | Parallel Search (web_search) | https://www.packers.com/news/packers-activate-te-luke-musgrave-rb-emanuel-wilson-off-ir-wk-18-2023 | 2026-12-05 | Wilson was activated off IR on Jan 6, 2024, the day before 2023 Week 18. | Wilson replay test (candidate A) |
| S42 | Exa (web_search_exa) | https://cheeseheadtv.com/blog/packers-snap-counts-vs-chicago-week-14-2025-149 | 2026-12-05 | 2025 Week 14 GB vs CHI (Dec 7, 2025): Wilson played 8 offensive snaps (15%) and had 3 carries for 10 yards. | Wilson replay test |
| S43 | Tavily (search) | https://www.si.com/nfl/packers/onsi/snaps-stud-and-duds-from-packers-shocking-loss-at-bears | 2026-12-05 | 2025 Week 16 GB at CHI (Dec 20, 2025, lost 16–22 in OT): Wilson played 33 snaps and had 14 carries for 82 yards. | Wilson replay test |
| S44 | Parallel Search (web_search) | https://weather-gov.github.io/api/general-faqs | 2026-12-05 | NWS takes 3 steps: GET `api.weather.gov/points/{lat},{lon}` (at most 4 decimal places), read `properties.forecastHourly`, then GET that URL. A missing `User-Agent` header returns 403. | weather |
| S45 | Parallel Search (web_search) | https://www.weather.gov/documentation/services-web-api | 2026-12-05 | The NWS API needs a `User-Agent` such as `(app, contact)`, not a key. `/points` also returns `forecast` (12-hour periods) and `forecastGridData`. Cache the grid mapping but re-check `/points` from time to time. The rate limit is not published; when limited, retry after about 5 s. | weather |
| S46 | Parallel Search (web_search) | https://www.trueedgewire.com/article/nfl-injury-reports-and-betting-lines | 2026-12-05 | For a Sunday game, NFL practice reports come Wed–Fri, with game statuses on Friday (Saturday for a Monday game, Wednesday for a Thursday game). Each report is due by 4:00 p.m. New York time. Inactive lists are due 90 minutes before kickoff. "Probable" was dropped in 2016. | nfl status / inactives |
| S47 | Parallel Search (web_search) | https://factsdesk.com/fantasy/what-do-questionable-doubtful-and-out-mean-in-the-nfl | 2026-12-05 | The NFL definitions are Out = will not play, Doubtful = unlikely, Questionable = uncertain, with no official percentages. About 95% of former Probable players played. A player certain to play gets no status. Treat the inactives list as the only final word (the Wilson Week 8 case had no designation). | nfl status / inactives |
| S48 | Parallel Search (web_search) | https://official.nba.com/nba-injury-report-2026-27-season/ | 2026-12-05 | NBA 2026–27 filing rules: status and reason are due by 5 p.m. local time the day before a game. On the second night of a back-to-back the deadline is 1 p.m. local on game day. A game-day report is due between 11 a.m. and 1 p.m. local (8–10 a.m. for tips at 5 p.m. or earlier). PDFs are posted in 15-minute ET slots. | nba status |
| S49 | Parallel Search (web_search) | https://www.dailyil.com/en/articles/nba-injury-report | 2026-12-05 | NBA statuses are Out, Doubtful, Questionable, Probable and Available. A team that has not filed yet shows "NOT YET SUBMITTED" (per a Splash Sports guide). Commonly quoted rough rates are about 25%, 50% and 75% for Doubtful, Questionable and Probable, but these are not official. The required game-day report was added in Dec 2025. | nba status |
| S50 | vidIQ (youtube_search + video_transcript) | https://www.youtube.com/watch?v=hTbMIwItUhI | 2026-12-05 | "How to Start Building Your Own NBA Betting Model" (Billy Collins, 2026-10-16). Advice from the transcript: start with one market and 8–12 players, and clean name/team joins first. Model the effect of teammates being in or out, such as on/off and backup PG. A huge early edge over Pinnacle or sharp books usually means a model bug. Validate with CLV tracked on every pick, including unbet ones, over 500–2,000 bets; beating the close less than 50–60% of the time is a red flag. | ux copy / validation |

## 2. Hugging Face dataset schema (S09)

Dataset: `hf://datasets/minmaxxxer/pinnacle-player-props-results-nba-nhl`.

Files: `README.md`, `pinnacle_player_props_nba_nhl_2026_10.csv` (1,197,985 bytes) and a matching `.parquet` file (155,232 bytes, stored with LFS).

Columns:
`prop_id, game_id, date_utc, start_time_utc, league, home_team, away_team, player, stat, open_line, open_over, open_under, open_fair_over, opened_at, close_line, close_over, close_under, close_fair_over, close_margin_pct, close_max_stake, closed_at, actual, result`

- Prices are decimal odds.
- `result` is one of `over`, `under` or `push`.
- The dataset has NBA rows with both over and under prices and graded results.
- It is a free one-week sample; the full history is a paid Apify actor.
- It has no NFL rows. NFL backtests need The Odds API historical data (S04).

```python
import pandas as pd
df = pd.read_csv("hf://datasets/minmaxxxer/pinnacle-player-props-results-nba-nhl/pinnacle_player_props_nba_nhl_2026_10.csv")
df = df[df.result != "push"]
```

## 3. Wilson case facts

The player's name is spelled **Emanuel Wilson** (one "m"). He was a Packers RB through 2025 and signed with Seattle on 2026-03-13 (1 year, $1.6M).

**Premise check.** No connector found a Packers-vs-Bears game in which Wilson played and logged 0 carries. His Packers-vs-Bears games:

| Date | Game | Carries | Other |
|---|---|---|---|
| 2024-11-17 | Packers vs Bears | 2 | |
| 2025-01-05 | Packers vs Bears | 14 | 73 yards, 1 TD |
| 2025-12-07 | Wk14, GB 28–21 | 3 | 10 yards, 8 snaps |
| 2025-12-20 | Wk16 at CHI, L 16–22 OT | 14 | 82 yards, 33 snaps |
| 2026-01-10 | Wild Card, L 27–31 | 1 | 3 yards |

Sources: S30, S31, S42 and S43.

**Candidate A (low confidence that this is the intended game).**
- Game: 2023 Week 18, Sun 2024-01-07, CHI 9 at GB 17, Lambeau Field, 4:25 PM ET.
- This is the only Packers/Bears game with 0 Wilson carries, but he did **not play**. He was activated off IR on Jan 6 (S40, S41).
- His Week 18 injury designation is UNVERIFIED. The Packers had 8 questionable and 2 out.
- His 3 games before this one (2023 Weeks 9–11) are UNVERIFIED. He was hurt in Week 11 and missed Weeks 12–17.

**Candidate B (recommended; high confidence in the facts).**
- Game: 2026 Week 8 MNF, Mon 2026-11-02, CHI 34 at SEA 17, Lumen Field.
- Wilson was active, with no injury designation. He played 0 offensive snaps and 7 special-teams snaps, with 0 carries and 0 targets (S32, S38, S39).
- Cause: Charbonnet and Price both returned, and Holani was the passing-down back (S33, S34).
- This makes a clean point-in-time replay. On recent usage the model would have expected about 15–20 carries, but a depth-chart change known only near kickoff led to zero.

```json
{
  "case_id": "wilson_zero_carry_replay",
  "player": "Emanuel Wilson",
  "position": "RB",
  "recommended_candidate": "B",
  "premise_note": "No Packers-vs-Bears game in which Wilson played with 0 carries was found. The 0-carry vs-CHI game while active is SEA vs CHI, 2026-11-02.",
  "candidates": {
    "A": {
      "confidence_is_intended_game": "low",
      "season": 2023, "week": 18,
      "date_local": "2024-01-07", "kickoff_et": "16:25",
      "home": "GB", "away": "CHI", "final": {"GB": 17, "CHI": 9}, "venue": "Lambeau Field",
      "player_team": "GB",
      "status": "active_roster_did_not_play",
      "activated_off_ir": "2024-01-06",
      "injury_designation": "UNVERIFIED",
      "result": {"carries": 0, "rush_yds": 0, "off_snaps": 0},
      "rb_room": {"Aaron Jones": {"snaps": 49, "snap_pct": 0.82, "carries": 22, "rush_yds": 111}, "Patrick Taylor": {"snaps": 11}, "AJ Dillon": "inactive (injury)"},
      "prior_3_games": "UNVERIFIED (2023 Wk9-11; injured Wk11 vs LAC, missed Wk12-17)",
      "prop_line": "UNVERIFIED (none found)",
      "sources": ["S40", "S41"]
    },
    "B": {
      "confidence_facts": "high",
      "season": 2026, "week": 8,
      "date_local": "2026-11-02", "kickoff_et": "20:15",
      "kickoff_conflict": "WagerLens lists 20:20; BetDecider, RotoGrinders, StatsBench and RotoWire list 20:15",
      "home": "SEA", "away": "CHI", "final": {"SEA": 17, "CHI": 34}, "venue": "Lumen Field",
      "player_team": "SEA",
      "status": "active",
      "injury_designation": null,
      "result": {"carries": 0, "targets": 0, "rush_yds": 0, "off_snaps": 0, "st_snaps": 7},
      "cause": "Zach Charbonnet (2026 debut off PUP, ACL) and Jadarian Price (activated off IR Nov 2, chest) active; George Holani passing-down back",
      "other_inactive": {"Velus Jones Jr.": "out (hamstring)"},
      "prior_3_games": [
        {"week": 5, "date": "2026-10-11", "opp": "SF", "home": true, "result": "L 29-32", "carries": 20, "rush_yds": 61, "rush_td": 1, "off_snaps": 37, "snap_pct": 0.59},
        {"week": 6, "date": "2026-10-15", "opp": "DEN", "home": false, "result": "L 14-17 OT", "carries": 14, "rush_yds": 52, "off_snaps": 27, "snap_pct": 0.32},
        {"week": 7, "date": "2026-10-25", "opp": "KC", "home": true, "result": "W 20-3", "carries": 24, "rush_yds": 100, "rush_td": 1, "off_snaps": 33, "snap_pct": 0.48}
      ],
      "season_to_date_thru_wk7": {"carries": 111, "rush_yds": 403},
      "pregame_props": [
        {"market": "player_rush_yds", "line": 19.5, "price_over": -110, "price_under": -110, "source": "S35 (BetDecider); WagerLens says most books 19.5"},
        {"market": "player_rush_yds", "line": 18.5, "source": "S36 (FanDuel Research); SportsBettingDime 18.5, O -112 / U -114"},
        {"market": "player_rush_yds", "line": 22.5, "source": "S37 (DraftKings splits)"},
        {"market": "player_anytime_td", "price": 350, "book": "DK", "source": "RotoWire"}
      ],
      "dk_touch_projection": {"carries": 5.3},
      "after": "Healthy scratch in Weeks 10 and 12",
      "sources": ["S32", "S33", "S34", "S35", "S36", "S37", "S38", "S39"]
    }
  }
}
```

## 4. Unverified / failed lookups

**Connector failures**
- **Consensus rate limit.** Consensus returned "Rate limit exceeded" on the Walsh & Joshi search. The same facts came from alphaXiv (S10) and Tavily (S11, S12) instead. Later Consensus searches (S13–S21) worked.

**Wilson case**
- **Premise mismatch.** No Packers-vs-Bears game in which Wilson played with 0 carries exists in any source found. Candidate A is 0 carries only because he did not play; Candidate B is against the Bears but with Seattle.
- **Candidate A details.** UNVERIFIED: Wilson's Week 18 2023 injury designation, his 2023 Weeks 9–11 game log, and any 2023 Week 18 prop line for him.
- **Candidate B kickoff time.** Conflict: 8:15 PM ET in four sources against 8:20 PM ET in one (WagerLens).
- **Candidate B secondary sources.** The SportsBettingDime prices (18.5, O −112 / U −114), the WagerLens "most books 19.5" note, the RotoWire anytime-TD +350 and the RotoGrinders and StatsBench kickoff listings were seen in search excerpts. They have no separate table row.

**Topics without a dedicated source**
- **Overreaction paper (S29).** The PDF's author attribution (Moskowitz) is UNVERIFIED; the PDF does not show a name.
- **Zadrozny & Elkan (2002), multiclass probability calibration.** Lacuna search did not return it. UNVERIFIED.
- **NBA status labels (S49).** The "NOT YET SUBMITTED" label comes from a secondary guide; the percentage mappings are unofficial folklore. Neither the NFL nor the NBA publishes percentages.
- **vidIQ (S50).** This is a practitioner video, not research. Its claims about CLV thresholds are opinion.
- **NBA minutes / hurdle models.** Not researched; no source.
- **Negative binomial / zero-inflated models for football counts.** Not researched; no source.
- **Efron–Morris shrinkage.** Not researched; no source.

**Pricing**
- **The Odds API plan prices (S07, S08).** These come from third-party trackers, not the official pricing page. Confirm them before hard-coding.

## 5. Wilson point-in-time (Sat 6pm ET cutoff)

**Cutoff:** Sat 2026-10-31 18:00 ET, for the MNF game on Mon 2026-11-02 at 8:15 PM ET. Every row below was read on 2026-12-05 through Parallel Search (web_search).

**How to read "Public by cutoff?"**
- **YES** means a source shows a timestamp before the cutoff.
- **LIKELY** means the item is dated Oct 31 but the exact time or time zone is not confirmed.
- **NO** means the item was published after the cutoff and must be excluded from the replay.

Seahawks.com shows times with no zone label. They are assumed to be Pacific; the time zone is UNVERIFIED.

### Sources

| id | URL | published (as shown) | Public by cutoff? | fact | used by module |
|---|---|---|---|---|---|
| S51 | https://www.seahawks.com/news/week-8-injury-report-bears-at-seahawks | Thu Oct 29, Fri Oct 30 and Sat Oct 31 sections. Page reads "Published Oct 31 05:28 PM / Updated Oct 31 02:11 PM". | Thu and Fri: YES. Sat: LIKELY. If the times are PT, 2:11 PM = 5:11 PM ET, before the cutoff; if 5:28 PM PT, after it. | Official practice reports and statuses, set out in the tables below. Wilson and Holani appear on no report all week, meaning no designation. | inactives / status |
| S52 | https://www.foxsports.com/nfl/jadarian-price-player | RotoWire notes dated Oct 29, 30 and 31 | YES | Price was designated to return from IR on Thu Oct 29, opening his 21-day window. He was limited Thursday and full Friday. RotoWire on Oct 30: "difficult to see any of these running backs being reliable fantasy options". | status / role |
| S53 | https://www.foxsports.com/nfl/emanuel-wilson-player | RotoWire notes dated Oct 26 and Oct 31–Nov 3 | Oct 26: YES. Later notes: NO. | Oct 26: Charbonnet was activated from the reserve/PUP list on Thu Oct 22 but ruled out for Week 7, so Wilson stayed RB1. A pregame note says Charbonnet and Price "could" return in Week 8 and bring "a significant influx of competition for carries". | role |
| S54 | https://www.nbcsports.com/fantasy/football/player-news/2026-10-31/zach-charbonnet-to-make-season-debut-in-week-8 | Rotoworld feed, Oct 29–31 | Thu and Fri items: YES. Sat item: LIKELY. | Thu: Charbonnet full, Price limited. Fri: Charbonnet downgraded to limited, Price full; "all three of Charbonnet, Price and Emanuel Wilson [are] shaky FLEX plays." Sat: both were removed from the injury report and are expected to play, and Charbonnet "likely returns to a limited role". | role |
| S55 | https://www.nbcsports.com/fantasy/football/player-news/2026-10-31/jadarian-price-to-return-for-mnf-in-week-8 | Oct 31 | LIKELY | Price was removed from the injury report Saturday and is expected to play. His IR activation is still pending. The note says he "would seem to be in line to serve as the top option". | role |
| S56 | https://www.espn.com/nfl/story/_/id/50340383/seahawks-rbs-charbonnet-price-healthy-play-monday-night | Oct 31, time not shown | LIKELY | Neither Charbonnet nor Price has a designation. Macdonald confirmed Charbonnet's debut but would not commit to activating Price. | status |
| S57 | https://www.nfl.com/news/seahawks-rb-zach-charbonnet-knee-off-injury-report-set-for-season-debut-vs-bears | Oct 31, time not shown | LIKELY | Charbonnet and Price each logged "two full practices and one limited session" that week. The backfield had "been led by Emanuel Wilson and George Holani"; Wilson had 403 yards and 3 rushing TDs. Kickoff is 8:15 PM ET. | status / role |
| S58 | https://www.seahawks.com/news/zach-charbonnet-is-back-other-seahawks-injury-updates-ahead-of-monday-night-s-game-vs-chicago | Oct 31, 03:20 PM | NO if PT (6:20 PM ET); YES if ET. UNVERIFIED. | Macdonald: "We have a plan for Zach." Price would be activated on Monday if the team makes the move. | status |
| S59 | https://www.nytimes.com/athletic/7742247/2026/10/31/zach-charbonnet-jadarian-price-seahawks | Oct 31, 6:06 PM EDT | **NO (after cutoff by 6 minutes)** | Both backs had no designations after Saturday's practice, and both practiced in full. | status |
| S60 | https://www.seahawks.com/news/fantasy-football-week-8-guide-top-starts-and-waiver-wire-rankings | Oct 27, 02:16 PM | YES | Team site, Oct 27: Wilson "will remain worthy of fantasy starting consideration when he is asked to carry the ball often". The site expects Charbonnet's return. No hint of a zero role. | role |
| S61 | https://legionreport.com/seahawks-snap-counts | page dated 2026-10-11, updated weekly | Weeks 1–4: YES | Wilson's offensive snaps were 3 (6%) in Week 1, 29 (41%) in Week 2, 24 (36%) in Week 3 and 36 (60%) in Week 4. Holani's were 23, 18, 24 and 22. | priors / opportunity |
| S62 | https://www.seahawks.com/team/players-roster/emanuel-wilson/logs | game log | YES (games before Week 8) | Wilson's carries by week: 2, 21, 9, 21, 20, 14 and 24 in Weeks 1–7, totalling 111. | priors / opportunity |
| S63 | https://covertheslate.com/nfl-usage-tracker/seattle-seahawks/ | Week 7 usage | YES | In Week 7 Wilson had 24 of the team's 41 carries (58.5% carry share) and 33 snaps (48%). Holani had 5 carries and 25 snaps; Velus Jones had 5 carries and 9 snaps. | priors / opportunity |

### Seahawks practice reports and statuses

For a Monday game, practice reports run Thu–Sat and the final status report is filed on Saturday.

| Player | Thu 10/29 | Fri 10/30 | Sat 10/31 status |
|---|---|---|---|
| Zach Charbonnet (knee) | Full | Limited | No designation (S51, S54, S57) |
| Jadarian Price (chest, on IR) | Limited | Full | No designation, still on IR (S51, S52) |
| Velus Jones Jr. (hamstring) | DNP | DNP | **Out** |
| Emanuel Wilson | not listed | not listed | none |
| George Holani | not listed | not listed | none |

Charbonnet's Saturday practice participation is UNVERIFIED. S57's "two full + one limited" implies he was full on Saturday, and S59 says both backs practiced in full, but S59 was published after the cutoff.

Other Saturday statuses (S51):
- **Out:** Cross, Shaheed, Velus Jones Jr.
- **Doubtful:** Nwosu.
- **Questionable:** Bradford, Lock, O'Connell, Pili.
- **Bears Out:** Monangai.

### Charbonnet's PUP timeline

| Date | Event | Source |
|---|---|---|
| About late Sep 2026 (exact date UNVERIFIED) | Designated to return from reserve/PUP, opening his practice window | Rotoworld item marked "1mo" in S55's feed |
| Thu Oct 22 | Activated from PUP | S53 |
| Week 7 (Oct 25) | Ruled out; Wilson starts | S53 |

### Point-in-time read

Two facts were public before the cutoff:
- Both of Wilson's competitors were cleared with no designation. Charbonnet was confirmed to play, from the Saturday report and S54.
- Price was likely to be activated on Monday.

No source before the cutoff predicted that Wilson would get zero offensive snaps. The strongest pre-cutoff warnings were "shaky FLEX" (S54), "significant influx of competition" (S53) and "difficult to see any… reliable" (S52). Price's activation was reported only on Monday, after the cutoff.

### Fixture

```json
{
  "case_id": "wilson_zero_carry_replay_pit",
  "cutoff_et": "2026-10-31T18:00:00-04:00",
  "game": {"season": 2026, "week": 8, "kickoff_et": "2026-11-02T20:15:00-05:00", "home": "SEA", "away": "CHI"},
  "known_by_cutoff": {
    "wilson": {"designation": null, "on_injury_report": false,
      "carries_wk1_7": [2, 21, 9, 21, 20, 14, 24],
      "off_snaps_wk1_7": [3, 29, 24, 36, 37, 27, 33],
      "off_snap_pct_wk1_7": [0.06, 0.41, 0.36, 0.60, 0.59, 0.32, 0.48],
      "wk7_carry_share": 0.585,
      "sources": ["S61", "S62", "S63", "S38"]},
    "charbonnet": {"pup_designated_to_return": "UNVERIFIED (~late Sep 2026)", "activated_from_pup": "2026-10-22",
      "practice": {"thu": "full", "fri": "limited", "sat": "UNVERIFIED (implied full)"},
      "sat_status": null, "coach_confirmed_will_play": true,
      "public_ts": "2026-10-31 (time LIKELY before cutoff; seahawks.com tz UNVERIFIED)",
      "sources": ["S51", "S53", "S54", "S56", "S57"]},
    "price": {"ir_designated_to_return": "2026-10-29",
      "practice": {"thu": "limited", "fri": "full", "sat": "UNVERIFIED"},
      "sat_status": null, "still_on_ir_at_cutoff": true, "activation_expected": "Monday, not confirmed",
      "sources": ["S51", "S52", "S55", "S56"]},
    "holani": {"designation": null, "role": "passing-down / committee", "sources": ["S51", "S57"]},
    "velus_jones_jr": {"sat_status": "Out", "injury": "hamstring", "sources": ["S51"]},
    "sat_report_filed": "2026-10-31 afternoon; seahawks.com update 02:11 PM (tz UNVERIFIED)",
    "role_reduction_hints": ["S53 influx of competition", "S54 shaky FLEX", "S52 not reliable"],
    "explicit_zero_role_prediction": false
  },
  "after_cutoff_exclude": ["S58 (if PT)", "S59 6:06pm EDT", "Price activated Mon 2026-11-02", "inactives 6:45pm ET Mon (S33/S34)"],
  "outcome": {"carries": 0, "off_snaps": 0, "st_snaps": 7}
}
```
