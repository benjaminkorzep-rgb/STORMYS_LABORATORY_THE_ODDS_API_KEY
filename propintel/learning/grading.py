"""Grade every pick after the game: result, closing line, CLV, profit (spec §7).

Applies to all four lists: locked, live, per_game, lab. The ledger is
append-only JSONL; a pick can be graded once.
"""
from __future__ import annotations

import json
import math
from dataclasses import asdict, dataclass
from datetime import datetime
from pathlib import Path

from propintel.core.types import League
from propintel.market.devig import american_to_decimal, fair_two_way, implied_prob

LISTS = ("locked", "live", "per_game", "lab")


@dataclass(frozen=True)
class Pick:
    pick_id: str
    list_name: str
    league: League
    event_id: str
    player: str
    stat: str
    side: str
    line: float
    price: int
    book: str
    model_prob: float
    fair_prob: float
    model_version: str
    made_at: datetime

    def __post_init__(self) -> None:
        if self.list_name not in LISTS:
            raise ValueError(f"unknown list {self.list_name}")


@dataclass(frozen=True)
class GradedPick:
    pick_id: str
    list_name: str
    league: str
    stat: str
    player: str
    side: str
    line: float
    price: int
    model_prob: float
    fair_prob: float
    model_version: str
    actual: float
    result: str  # win | loss | push | void
    closing_price: int
    closing_fair_prob: float
    clv: float  # closing no-vig prob of our side minus implied prob of the price we took
    profit: float  # per 1 unit staked


def grade_pick(p: Pick, *, actual: float, played: bool, closing: tuple[int, int]) -> GradedPick:
    if not played:
        result = "void"
    elif actual == p.line:
        result = "push"
    elif (actual > p.line) == (p.side == "over"):
        result = "win"
    else:
        result = "loss"
    profit = {"win": american_to_decimal(p.price) - 1, "loss": -1.0}.get(result, 0.0)
    close_fair = fair_two_way(closing[0], closing[1], "power")
    return GradedPick(p.pick_id, p.list_name, p.league.value, p.stat, p.player, p.side, p.line, p.price,
                      p.model_prob, p.fair_prob, p.model_version, float(actual), result, closing[0],
                      close_fair, close_fair - implied_prob(p.price), profit)


def _bucket(p: float) -> str:
    i = min(int(p * 10), 9)
    return f"{i / 10:.1f}-{(i + 1) / 10:.1f}"


def summarize(rows: list[GradedPick]) -> dict:
    decided = [r for r in rows if r.result in ("win", "loss")]
    n = len(decided)
    if n == 0:
        return {"n": 0, "log_loss": None, "brier": None, "ece": None, "hit_rate": None, "roi": None, "clv": None}
    y = [1.0 if r.result == "win" else 0.0 for r in decided]
    p = [min(max(r.model_prob, 1e-6), 1 - 1e-6) for r in decided]
    ll = -sum(yi * math.log(pi) + (1 - yi) * math.log(1 - pi) for yi, pi in zip(y, p)) / n
    brier = sum((pi - yi) ** 2 for yi, pi in zip(y, p)) / n
    groups: dict[str, list[tuple[float, float]]] = {}
    for yi, pi in zip(y, p):
        groups.setdefault(_bucket(pi), []).append((pi, yi))
    ece = sum(len(g) * abs(sum(a for a, _ in g) / len(g) - sum(b for _, b in g) / len(g)) for g in groups.values()) / n
    return {"n": n, "log_loss": ll, "brier": brier, "ece": ece, "hit_rate": sum(y) / n,
            "roi": sum(r.profit for r in decided) / n, "clv": sum(r.clv for r in decided) / n}


class GradeLedger:
    def __init__(self, path: str | Path) -> None:
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)

    def read(self) -> list[GradedPick]:
        if not self.path.exists():
            return []
        return [GradedPick(**json.loads(line)) for line in self.path.read_text().splitlines() if line.strip()]

    def append(self, g: GradedPick) -> None:
        if any(r.pick_id == g.pick_id and r.list_name == g.list_name for r in self.read()):
            raise ValueError(f"pick {g.pick_id} ({g.list_name}) already graded")
        with self.path.open("a") as f:
            f.write(json.dumps(asdict(g), sort_keys=True) + "\n")

    def metrics(self) -> dict:
        """league -> stat -> {"all": summary, "buckets": {range: summary}}. Leagues never pooled."""
        out: dict = {}
        for r in self.read():
            out.setdefault(r.league, {}).setdefault(r.stat, []).append(r)
        res: dict = {}
        for lg, by_stat in out.items():
            res[lg] = {}
            for st, rows in by_stat.items():
                buckets: dict[str, list[GradedPick]] = {}
                for r in rows:
                    buckets.setdefault(_bucket(r.model_prob), []).append(r)
                res[lg][st] = {"all": summarize(rows), "buckets": {k: summarize(v) for k, v in sorted(buckets.items())}}
        return res
