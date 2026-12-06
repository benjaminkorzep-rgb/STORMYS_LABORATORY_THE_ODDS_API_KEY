"""Ship rule (spec §7): a model change ships only if it beats the current model
on out-of-sample log loss AND CLV over at least 300 graded props."""
from __future__ import annotations

from dataclasses import dataclass

MIN_GRADED = 300


@dataclass(frozen=True)
class ModelScore:
    n: int  # out-of-sample graded props
    log_loss: float
    mean_clv: float


@dataclass(frozen=True)
class ShipDecision:
    ship: bool
    reason: str


def should_ship(current: ModelScore, candidate: ModelScore) -> ShipDecision:
    if candidate.n < MIN_GRADED:
        return ShipDecision(False, f"only {candidate.n} graded OOS props (< {MIN_GRADED})")
    if not candidate.log_loss < current.log_loss:
        return ShipDecision(False, f"log loss {candidate.log_loss:.4f} does not beat {current.log_loss:.4f}")
    if not candidate.mean_clv > current.mean_clv:
        return ShipDecision(False, f"CLV {candidate.mean_clv:+.4f} does not beat {current.mean_clv:+.4f}")
    return ShipDecision(True, "beats current on OOS log loss and CLV")
