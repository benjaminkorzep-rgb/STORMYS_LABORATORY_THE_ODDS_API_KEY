"""Gate thresholds. The backtest may tune numbers; it may never remove a gate.

Every threshold has a floor (or ceiling) that keeps its gate meaningful.
`tuned()` is the only way to change a threshold and it re-validates.
"""
from __future__ import annotations

from dataclasses import asdict, dataclass, replace

from propintel.core.types import League


class GateConfigError(ValueError):
    pass


# (min allowed, max allowed). A value outside makes the gate toothless.
_BOUNDS: dict[str, tuple[float, float]] = {
    "live_max_age_s": (30, 300),  # TTL is 5 minutes, never longer
    "snapshot_confirm_window_s": (30, 300),
    "p_active_min": (0.5, 0.999),
    "min_carries": (1, 30),
    "min_p_one_carry": (0.5, 0.9999),
    "min_snap_share_l3": (0.05, 0.95),
    "min_routes": (1, 45),
    "min_target_share": (0.01, 0.5),
    "min_minutes": (10, 40),
    "min_p_plays": (0.5, 0.999),
    "max_reliability_error": (0.001, 0.03),  # spec: < 3 pp
    "min_calibration_n": (30, 100000),
    "min_edge": (0.005, 0.5),
    "min_ev": (0.005, 1.0),
}


@dataclass(frozen=True)
class GateConfig:
    league: League
    live_max_age_s: float = 300
    snapshot_confirm_window_s: float = 300
    p_active_min: float = 0.85
    min_carries: float = 8
    min_p_one_carry: float = 0.97
    min_snap_share_l3: float = 0.35
    min_routes: float = 15
    min_target_share: float = 0.10
    min_minutes: float = 22
    min_p_plays: float = 0.90
    max_reliability_error: float = 0.03
    min_calibration_n: int = 100
    min_edge: float = 0.03
    min_ev: float = 0.02
    version: str = "gates-1"

    def __post_init__(self) -> None:
        for name, (lo, hi) in _BOUNDS.items():
            v = getattr(self, name)
            if v is None or isinstance(v, bool) or not isinstance(v, (int, float)):
                raise GateConfigError(f"{name} must be a number; a gate cannot be switched off")
            if not lo <= v <= hi:
                raise GateConfigError(f"{name}={v} outside [{lo}, {hi}]: that would disable the gate")

    @classmethod
    def default(cls, league: League) -> "GateConfig":
        return cls(league=league, p_active_min=0.85 if league is League.NFL else 0.80)

    def tuned(self, **changes) -> "GateConfig":
        if "league" in changes:
            raise GateConfigError("league is fixed per config")
        v = self.version.split("+")[0]
        return replace(self, **changes, version=f"{v}+tuned")

    def to_dict(self) -> dict:
        d = asdict(self)
        d["league"] = self.league.value
        return d
