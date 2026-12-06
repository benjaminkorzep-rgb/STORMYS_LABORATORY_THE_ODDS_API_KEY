"""Usage redistribution when a player sits (spec §4).

The sitting player's usage goes `positional_weight` (default 60%) to teammates in the
same position group, proportional to their usage, and the rest (40%) to all teammates
proportional to their usage. If no teammate shares the position group, everything goes
through the all-teammates channel. `fit_split` learns the weight from on/off data.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Iterable, Mapping, Sequence

import numpy as np

DEFAULT_POSITIONAL_WEIGHT = 0.6

_GROUP = {"PG": "G", "SG": "G", "G": "G", "SF": "F", "PF": "F", "F": "F", "C": "C",
          "G-F": "G", "F-G": "F", "F-C": "F", "C-F": "C"}


def position_group(pos: str) -> str:
    return _GROUP.get(pos.upper(), pos.upper())


@dataclass(frozen=True)
class UsageEntry:
    player: str
    position: str
    usage: float


@dataclass(frozen=True)
class OnOffObservation:
    sitting: UsageEntry
    teammates: tuple[UsageEntry, ...]  # usage with the sitting player on
    observed: Mapping[str, float]  # teammates' usage with him off


def _channels(sitting: UsageEntry, teammates: Sequence[UsageEntry]) -> tuple[np.ndarray, np.ndarray]:
    """Per-teammate share of S through the all-mates channel (a) and same-position channel (b)."""
    u = np.array([t.usage for t in teammates], float)
    a = u / u.sum() if u.sum() > 0 else np.full(len(u), 1 / max(len(u), 1))
    same = np.array([position_group(t.position) == position_group(sitting.position) for t in teammates])
    su = (u * same).sum()
    b = (u * same) / su if su > 0 else a.copy()
    return a, b


def redistribute_usage(sitting_player: UsageEntry, teammates: Iterable[UsageEntry],
                       positional_weight: float = DEFAULT_POSITIONAL_WEIGHT) -> dict[str, float]:
    mates = list(teammates)
    if not 0 <= positional_weight <= 1:
        raise ValueError("positional_weight must be in [0, 1]")
    a, b = _channels(sitting_player, mates)
    S = sitting_player.usage
    gain = S * ((1 - positional_weight) * a + positional_weight * b)
    return {t.player: t.usage + g for t, g in zip(mates, gain)}


def fit_split(on_off_rows: Iterable[OnOffObservation]) -> float:
    """Least-squares positional weight: gain_i = S*a_i + w*S*(b_i - a_i)."""
    xs, ys = [], []
    for o in on_off_rows:
        mates = list(o.teammates)
        a, b = _channels(o.sitting, mates)
        S = o.sitting.usage
        for t, ai, bi in zip(mates, a, b):
            if t.player not in o.observed:
                continue
            xs.append(S * (bi - ai))
            ys.append(o.observed[t.player] - t.usage - S * ai)
    x, y = np.array(xs), np.array(ys)
    if len(x) == 0 or (x @ x) == 0:
        return DEFAULT_POSITIONAL_WEIGHT
    return float(np.clip((x @ y) / (x @ x), 0.0, 1.0))
