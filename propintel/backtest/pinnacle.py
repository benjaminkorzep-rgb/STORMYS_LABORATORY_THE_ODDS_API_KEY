"""Market baseline on real data: Pinnacle NBA player props with results (CC-BY-4.0 sample,
data/history/pinnacle_hf). This measures the MARKET's calibration, not propintel's model:
no point-in-time player inputs exist for these games yet. It answers three questions the
model must clear later: is the sharp no-vig close calibrated, does our de-vig reproduce it,
and how do longshot overs and line moves behave."""
from __future__ import annotations

import csv
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

from propintel.core.clock import parse_iso
from propintel.market.devig import devig_power, devig_shin

DATA = Path(__file__).resolve().parents[2] / "data" / "history" / "pinnacle_hf" / "pinnacle_player_props_nba_nhl_2026_10.csv"
STAT_MAP = {"Points": "pts", "Rebounds": "reb", "Assists": "ast", "Threes Made": "fg3m", "Pts & Rebs & Asts": "pra"}


@dataclass(frozen=True)
class PinRow:
    league: str
    game_id: str
    player: str
    stat: str
    start_time: datetime
    opened_at: datetime
    closed_at: datetime
    open_line: float | None  # None when the publisher recorded no opening price
    open_over: float | None
    open_under: float | None
    open_fair_over: float | None
    close_line: float
    close_over: float
    close_under: float
    close_fair_over: float
    actual: float
    result: str  # over | under | push


def _f(v: str) -> float | None:
    return float(v) if v.strip() else None


def load_rows(path: Path = DATA, league: str = "NBA") -> list[PinRow]:
    out = []
    with path.open(newline="") as f:
        for r in csv.DictReader(f):
            if r["league"] != league or r["stat"] not in STAT_MAP:
                continue
            out.append(PinRow(r["league"], r["game_id"], r["player"], STAT_MAP[r["stat"]],
                              parse_iso(r["start_time_utc"]), parse_iso(r["opened_at"]), parse_iso(r["closed_at"]),
                              _f(r["open_line"]), _f(r["open_over"]), _f(r["open_under"]),
                              _f(r["open_fair_over"]), float(r["close_line"]), float(r["close_over"]),
                              float(r["close_under"]), float(r["close_fair_over"]), float(r["actual"]), r["result"]))
    return out


def _summ(rows: list[PinRow]) -> dict:
    d = [r for r in rows if r.result != "push"]
    n = len(d)
    if not n:
        return {"n": 0}
    p = [r.close_fair_over for r in d]
    y = [1.0 if r.result == "over" else 0.0 for r in d]
    return {"n": n, "mean_fair_over": sum(p) / n, "over_rate": sum(y) / n,
            "brier": sum((a - b) ** 2 for a, b in zip(p, y)) / n}


def _buckets(rows: list[PinRow], edges=(0, .3, .35, .4, .45, .5, .55, .6, .65, 1.0001)) -> list[dict]:
    d = [r for r in rows if r.result != "push"]
    out = []
    for lo, hi in zip(edges, edges[1:]):
        g = [r for r in d if lo <= r.close_fair_over < hi]
        if not g:
            continue
        mp = sum(r.close_fair_over for r in g) / len(g)
        hr = sum(r.result == "over" for r in g) / len(g)
        out.append({"lo": lo, "hi": min(hi, 1.0), "n": len(g), "mean_pred": mp, "hit_rate": hr, "error": abs(mp - hr)})
    return out


def market_baseline(rows: list[PinRow]) -> dict:
    pw, sh = [], []
    for r in rows:
        q = [1 / r.close_over, 1 / r.close_under]
        if sum(q) > 1:
            pw.append(abs(devig_power(q)[0] - r.close_fair_over))
            sh.append(abs(devig_shin(q)[0] - r.close_fair_over))
    buckets = _buckets(rows)
    n_all = sum(b["n"] for b in buckets)
    has_open = [r for r in rows if r.open_line is not None]
    moved = [r for r in has_open if r.open_line != r.close_line]
    same = [r for r in has_open if r.result != "push" and r.open_line == r.close_line]
    rose = [r for r in same if r.close_fair_over > r.open_fair_over + 0.01]
    fell = [r for r in same if r.close_fair_over < r.open_fair_over - 0.01]
    ls = [r for r in rows if r.result != "push" and r.close_fair_over < 0.35]
    rate = lambda g: (sum(r.result == "over" for r in g) / len(g)) if g else float("nan")
    return {
        "source": "minmaxxxer/pinnacle-player-props-results-nba-nhl (CC-BY-4.0), NBA rows, 2026-10-24..31",
        "all": _summ(rows),
        "ece": sum(b["n"] * b["error"] for b in buckets) / n_all if n_all else float("nan"),
        "buckets": buckets,
        "by_stat": {s: _summ([r for r in rows if r.stat == s]) for s in sorted({r.stat for r in rows})},
        "devig_vs_publisher": {"n": len(pw), "power_mae": sum(pw) / len(pw), "shin_mae": sum(sh) / len(sh)},
        "moves": {"n": len(rows), "n_with_open": len(has_open), "share_line_moved": len(moved) / len(has_open),
                  "n_fair_rose": len(rose), "over_rate_when_fair_rose": rate(rose),
                  "n_fair_fell": len(fell), "over_rate_when_fair_fell": rate(fell)},
        "longshot_overs": {"fair_lt": 0.35, "n": len(ls), "mean_fair": (sum(r.close_fair_over for r in ls) / len(ls)) if ls else float("nan"),
                           "over_rate": rate(ls)},
    }
