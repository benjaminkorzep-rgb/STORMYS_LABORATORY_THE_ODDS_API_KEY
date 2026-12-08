# History data schemas (CSV, UTF-8, header row, one file per team)

All rows carry `source_url` and `fetched_at` (ISO-8601 UTC, when you read it). Season labels: NFL 2026 = the 2026 regular season (Sept 2026 – Jan 2027); NBA 2026-27 = season starting Oct 2026.

## data/history/nfl/weekly/{TEAM}.csv  (TEAM = standard 2–3 letter abbreviation, e.g. SEA, KC, LAR)
season,week,game_date,team,opponent,home,player,position,offense_snaps,offense_snap_pct,carries,rush_yds,targets,receptions,rec_yds,injury_designation,source_url,fetched_at
- Weeks 1–13 of 2026 (or every completed week). Players: QB/RB/WR/TE who played ≥1 offensive snap. offense_snap_pct as a fraction 0–1. injury_designation = that week's final game status (Out/Doubtful/Questionable/blank) if known, else blank.
- Rows for a player who was on the roster but inactive that week: include with offense_snaps=0 and injury_designation set if known.

## data/history/nfl/games/{TEAM}.csv
season,week,game_date,kickoff_et,home,away,home_score,away_score,spread_close_home,total_close,roof,source_url,fetched_at
- spread_close_home negative = home favoured. Leave betting columns blank if no source.

## data/history/nba/logs/{TEAM}.csv
season,game_date,tip_et,team,opponent,home,player,position,starter,min,pts,reb,ast,fg3m,dnp_reason,source_url,fetched_at
- Every 2026-27 regular-season game to date. min as decimal minutes. DNP rows: min=0 and dnp_reason (e.g. "Coach's Decision", "Injury/Illness - Knee"). Include all rostered players listed in the box score.

## data/history/nba/priors/{TEAM}.csv
player,season,team,g,mpg,pts_pg,reb_pg,ast_pg,fg3m_pg,usage_pct,position,source_url,fetched_at
- 2025-26 regular-season per-game averages for each player on the CURRENT 2026-27 roster (season=2025-26, team = team(s) played for, "TOT" if traded). Rookies: one row with g=0.

## data/history/manifest/{league}_{TEAM}.json
{"team": .., "league": .., "rows": n, "weeks_or_dates_covered": [...], "missing": [...], "connectors_used": [...], "notes": ".."}
