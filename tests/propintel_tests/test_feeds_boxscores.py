"""Box-score loaders (spec §6)."""
from __future__ import annotations

from datetime import date, datetime, timezone
from pathlib import Path

from propintel.feeds.boxscores import load_nba_csv, load_nfl_csv

UTC = timezone.utc
FIX = Path(__file__).resolve().parents[2] / "data" / "fixtures" / "boxscores"
AT = datetime(2026, 12, 6, 9, 0, tzinfo=UTC)


def test_nfl_loader():
    rows = load_nfl_csv(FIX / "nfl_player_stats.csv", fetched_at=AT)
    assert len(rows) == 5
    k = rows[0]
    assert (k.player, k.team, k.season, k.week, k.carries, k.rushing_yards) == ("Darius Kane", "BUF", 2026, 12, 18, 84)
    assert (k.targets, k.receptions, k.receiving_yards, k.offense_snaps) == (3, 2, 11, 52)
    assert abs(k.offense_pct - 0.78) < 1e-9
    assert k.stamp.source == "nflverse:player_stats" and k.stamp.fetched_at == AT
    assert abs(rows[3].offense_pct - 0.91) < 1e-9  # 91.0 percent normalised
    w = rows[4]
    assert w.carries == 0 and w.offense_snaps == 0 and w.offense_pct is None


def test_nba_loader():
    rows = load_nba_csv(FIX / "nba_player_games.csv", fetched_at=AT)
    assert len(rows) == 5
    b = rows[0]
    assert (b.player, b.team, b.game_date, b.pts, b.reb, b.ast, b.fg3m) == ("Evan Brooks", "BOS", date(2026, 12, 2), 31, 6, 4, 3)
    assert abs(b.minutes - 36.5) < 1e-9 and not b.dnp
    assert rows[1].game_date == date(2026, 12, 4) and rows[1].minutes == 34.5
    assert not rows[2].dnp
    assert rows[3].dnp and rows[3].minutes == 0
    assert rows[4].dnp  # zero minutes = did not play
    assert all(r.stamp.source == "nba_api:playergamelog" for r in rows)
