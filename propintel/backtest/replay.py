"""Generic point-in-time replay runner (spec §9).

For each date: `snapshot_fn(date)` builds a PointInTimeView (only data known at the cutoff),
`evaluate_fn(view)` returns picks, picks are graded against outcomes, and metrics are aggregated
per league (never pooled). Dates without history are listed as unproven, not skipped silently.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime
from typing import Any, Callable, Iterable, Sequence

from propintel.backtest.walkforward import LookaheadError
from propintel.calibration.metrics import MetricSummary, metrics_by
from propintel.core.types import League, require_aware


class NoHistory(Exception):
    """Raised by a snapshot_fn when no point-in-time data exists for a date."""


@dataclass(frozen=True)
class PointInTimeView:
    cutoff: datetime
    records: tuple = ()
    times: tuple = ()  # time each record became known (parallel to records), if supplied

    def __post_init__(self) -> None:
        require_aware(self.cutoff, "cutoff")
        object.__setattr__(self, "records", tuple(self.records))
        object.__setattr__(self, "times", tuple(self.times))
        for t in self.times:
            if t > self.cutoff:
                raise LookaheadError(f"view holds a record known at {t.isoformat()} after cutoff")

    @classmethod
    def from_records(cls, cutoff: datetime, records: Iterable[Any],
                     time_of: Callable[[Any], datetime]) -> "PointInTimeView":
        require_aware(cutoff, "cutoff")
        kept = [(r, require_aware(time_of(r), "record time")) for r in records]
        kept = [(r, t) for r, t in kept if t <= cutoff]
        return cls(cutoff, tuple(r for r, _ in kept), tuple(t for _, t in kept))

    @property
    def latest_time(self) -> datetime | None:
        return max(self.times) if self.times else None

    @property
    def empty(self) -> bool:
        return not self.records


@dataclass
class ReplayPick:
    league: League
    stat: str
    key: str  # identifies the pick for outcome lookup
    p: float
    price: int | None
    input_time: datetime  # latest input timestamp the pick used
    outcome: int | None = None
    closing_fair_prob: float | None = None
    date: date | None = None


@dataclass(frozen=True)
class DateResult:
    date: date
    cutoff: datetime
    n_picks: int
    n_graded: int


@dataclass
class ReplayReport:
    dates_run: list[date] = field(default_factory=list)
    unproven_dates: list[date] = field(default_factory=list)  # honest list: no history at cutoff
    per_date: list[DateResult] = field(default_factory=list)
    picks: list[ReplayPick] = field(default_factory=list)
    metrics: dict[str, MetricSummary] = field(default_factory=dict)  # per league only
    by_stat: dict[tuple, MetricSummary] = field(default_factory=dict)

    @property
    def n_picks(self) -> int:
        return len(self.picks)

    @property
    def n_graded(self) -> int:
        return sum(1 for p in self.picks if p.outcome is not None)

    @property
    def n_ungraded(self) -> int:
        return self.n_picks - self.n_graded


def replay_dates(dates: Iterable[date], snapshot_fn: Callable[[date], PointInTimeView | None],
                 evaluate_fn: Callable[[PointInTimeView], Sequence[ReplayPick]],
                 outcome_fn: Callable[[ReplayPick], int | None] | None = None) -> ReplayReport:
    rep = ReplayReport()
    for d in sorted(set(dates)):
        try:
            view = snapshot_fn(d)
        except NoHistory:
            view = None
        if view is None or view.empty:
            rep.unproven_dates.append(d)
            continue
        picks = list(evaluate_fn(view))
        graded = 0
        for pk in picks:
            require_aware(pk.input_time, "input_time")
            if pk.input_time > view.cutoff:
                raise LookaheadError(f"{d}: pick {pk.key} used input from {pk.input_time.isoformat()} "
                                     f"after cutoff {view.cutoff.isoformat()}")
            pk.date = d
            if pk.outcome is None and outcome_fn is not None:
                pk.outcome = outcome_fn(pk)
            graded += pk.outcome is not None
        rep.dates_run.append(d)
        rep.per_date.append(DateResult(d, view.cutoff, len(picks), graded))
        rep.picks += picks
    done = [p for p in rep.picks if p.outcome is not None]
    if done:
        rep.metrics = {k[0]: v for k, v in metrics_by(done, "league").items()}
        rep.by_stat = metrics_by(done, "league", "stat")
    return rep
