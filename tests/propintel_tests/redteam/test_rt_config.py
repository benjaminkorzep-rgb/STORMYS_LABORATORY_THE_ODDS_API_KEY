"""Red team: gates are tunable, never removable (spec §2)."""
from __future__ import annotations

import pytest

from propintel.core.types import League
from propintel.gates.config import _BOUNDS, GateConfig, GateConfigError

BAD = [float("nan"), float("inf"), -float("inf"), True, False, "0.03", None, [0.03]]


@pytest.mark.parametrize("name", sorted(_BOUNDS))
@pytest.mark.parametrize("bad", BAD, ids=repr)
def test_garbage_threshold_refused(name, bad):
    with pytest.raises(GateConfigError):
        GateConfig(league=League.NFL, **{name: bad})


@pytest.mark.parametrize("name", sorted(_BOUNDS))
def test_bounds_edges_inclusive_and_just_outside_refused(name):
    lo, hi = _BOUNDS[name]
    GateConfig(league=League.NFL, **{name: lo})
    GateConfig(league=League.NFL, **{name: hi})
    for v in (lo - 1e-9 * max(1, abs(lo)), hi + 1e-9 * max(1, abs(hi))):
        with pytest.raises(GateConfigError):
            GateConfig(league=League.NFL, **{name: v})


def test_ttl_can_never_exceed_five_minutes():
    with pytest.raises(GateConfigError):
        GateConfig.default(League.NBA).tuned(live_max_age_s=301)


def test_tuned_revalidates_and_cannot_change_league():
    c = GateConfig.default(League.NFL)
    with pytest.raises(GateConfigError):
        c.tuned(min_edge=0.0)
    with pytest.raises(GateConfigError):
        c.tuned(league=League.NBA)
    assert c.tuned(min_edge=0.04).version.endswith("+tuned")


def test_config_is_frozen():
    c = GateConfig.default(League.NFL)
    with pytest.raises(Exception):
        c.min_edge = 0  # type: ignore[misc]


def test_numpy_nan_refused():
    np = pytest.importorskip("numpy")
    with pytest.raises(GateConfigError):
        GateConfig(league=League.NFL, min_edge=np.float64("nan"))
