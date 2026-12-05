"""Self-training cadence (spec §7): nightly rate refits, weekly isotonic
calibration refits per league and prop type. Every refit receives a cutoff
equal to `now`, and time may never run backwards (no refit on future data).
Gate thresholds are re-tuned only by propintel.backtest walk-forward code."""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Callable

from propintel.core.clock import ET
from propintel.core.types import League


class LookaheadRefitError(RuntimeError):
    pass


@dataclass
class LearningLoop:
    refit_rates: Callable[[League, datetime], None]
    refit_calibration: Callable[[League, str, datetime], None]
    stats: dict[League, list[str]]
    last_tick: datetime | None = None
    last_rates_day: object = None
    last_calibration: datetime | None = None
    log: list[str] = field(default_factory=list)

    def tick(self, now: datetime) -> list[str]:
        if self.last_tick is not None and now < self.last_tick:
            raise LookaheadRefitError(f"clock went backwards: {now} < {self.last_tick}")
        self.last_tick = now
        ran: list[str] = []
        day = now.astimezone(ET).date()
        if day != self.last_rates_day:
            for lg in (League.NFL, League.NBA):
                self.refit_rates(lg, now)
                ran.append(f"rates:{lg.value}")
            self.last_rates_day = day
        if self.last_calibration is None or now - self.last_calibration >= timedelta(days=7):
            for lg, stats in self.stats.items():
                for st in stats:
                    self.refit_calibration(lg, st, now)
                    ran.append(f"calibration:{lg.value}:{st}")
            self.last_calibration = now
        self.log.extend(f"{now.isoformat()} {r}" for r in ran)
        return ran
