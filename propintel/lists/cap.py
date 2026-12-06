"""Spec §1: at most two lines per (league, player, stat) in every list,
regardless of side, book or alternate market.

Identical lines (same line_key) offered by several books are deduplicated
first, keeping the best price; then the two best distinct lines per prop type
survive, ranked by the list's sort key.
"""
from __future__ import annotations

from collections import Counter
from dataclasses import dataclass
from typing import Any, Callable, Iterable, Mapping

from propintel.core.types import normalize_name
from propintel.core.types import Evaluation

MAX_LINES_PER_PROP_TYPE = 2


class CapViolationError(AssertionError):
    """A list shows more than two lines for one player-stat, or a duplicate line."""


@dataclass(frozen=True)
class Dropped:
    evaluation: Evaluation
    reason: str


def prop_type(ev: Evaluation) -> tuple[str, str, str]:
    return ev.quote.prop_type


def _default_sort_key(ev: Evaluation):
    from propintel.lists.ranking import sort_key

    return sort_key(ev)


def _decimal(american: int) -> float:
    return 1 + (american / 100 if american > 0 else 100 / -american)


def apply_two_line_cap(
    evaluations: Iterable[Evaluation],
    key: Callable[[Evaluation], Any] = prop_type,
    sort_key: Callable[[Evaluation], Any] | None = None,
    reserved: Mapping[Any, int] | None = None,
) -> tuple[list[Evaluation], list[Dropped]]:
    """Return (kept in sort order, dropped with reasons).

    `reserved` counts slots already used per prop type by another section of the
    same view (e.g. per-game ranked rows when capping the unproven section).
    """
    sk = sort_key or _default_sort_key
    rows = sorted(evaluations, key=sk)
    dropped: list[Dropped] = []

    # 1) dedupe identical lines across books: best price wins (tie: list order).
    best: dict[tuple, Evaluation] = {}
    for ev in rows:
        lk = ev.quote.line_key
        cur = best.get(lk)
        if cur is None:
            best[lk] = ev
        elif _decimal(ev.quote.price) > _decimal(cur.quote.price):
            dropped.append(Dropped(cur, f"duplicate line at {ev.quote.book}: {cur.quote.book} price worse"))
            best[lk] = ev
        else:
            dropped.append(Dropped(ev, f"duplicate line at {cur.quote.book}: {ev.quote.book} price worse"))
    deduped = sorted(best.values(), key=sk)

    # 2) two lines per prop type.
    used: Counter = Counter(reserved or {})
    kept: list[Evaluation] = []
    for ev in deduped:
        k = key(ev)
        if used[k] >= MAX_LINES_PER_PROP_TYPE:
            dropped.append(Dropped(ev, f"2-line cap: {MAX_LINES_PER_PROP_TYPE} better lines already listed for {k}"))
            continue
        used[k] += 1
        kept.append(ev)
    return kept, dropped


def _ident(row: Any) -> tuple[tuple, tuple]:
    if isinstance(row, Evaluation):
        return row.quote.prop_type, row.quote.line_key
    if isinstance(row, Mapping):
        pt = (row["league"], normalize_name(row["player"]), row["stat"])
        return pt, (*pt[:1], row.get("event_id"), row["player"], row["stat"], row.get("side"), row.get("line"))
    raise TypeError(f"cannot cap-check {type(row).__name__}")


def assert_cap(rows: Iterable[Any]) -> None:
    """Raise CapViolationError if any prop type has > 2 lines or a line repeats."""
    per_type: Counter = Counter()
    lines: Counter = Counter()
    for r in rows:
        pt, lk = _ident(r)
        per_type[pt] += 1
        lines[lk] += 1
    bad = {k: n for k, n in per_type.items() if n > MAX_LINES_PER_PROP_TYPE}
    if bad:
        raise CapViolationError(f"2-line cap violated: {bad}")
    dup = {k: n for k, n in lines.items() if n > 1}
    if dup:
        raise CapViolationError(f"duplicate lines in list: {dup}")
