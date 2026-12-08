# Provenance

- Dataset: `minmaxxxer/pinnacle-player-props-results-nba-nhl` on Hugging Face, file `pinnacle_player_props_nba_nhl_2026_10.csv`.
- License: CC-BY-4.0 (dataset card). Attribution: minmaxxxer, "Pinnacle Player Props with Results: NBA and NHL (24–31 October 2026)". Not affiliated with Pinnacle, the NBA or the NHL.
- Retrieved 2026-12-08 through the Hugging Face MCP connector (`hf_fs cat`, 16 overlapping ≤80 KB reads stitched by byte offset; overlaps verified identical).
- Size 1,197,985 bytes; SHA-256 804fccb83dbb2d22bdaa8889a3e542728b2b56aa644b55db3f26c7b24a1bfc88; 5,487 rows (2,278 NBA, 3,209 NHL) — matches the card.
- Columns (from the card): prop_id, game_id, date_utc, start_time_utc, league, home_team, away_team, player, stat, open_line, open_over, open_under (decimal), open_fair_over, opened_at, close_line, close_over, close_under, close_fair_over, close_margin_pct, close_max_stake, closed_at, actual, result (over/under/push). Voided props (player did not play) are excluded by the publisher.
- propintel uses only the NBA rows (NHL is out of scope).
