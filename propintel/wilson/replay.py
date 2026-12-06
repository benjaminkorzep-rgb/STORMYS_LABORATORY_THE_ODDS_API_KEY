"""Wilson point-in-time replay (spec §9).

Rebuilds the Emanuel Wilson rush-yards OVER (SEA vs CHI, MNF 2026-11-02, finished with
0 carries) using only facts public by Sat 2026-10-31 18:00 ET, then runs the live
pipeline: NFL engine -> gates (snapshot mode at the cutoff) -> Top 50.

Facts come from data/fixtures/wilson/wilson_pit.json; each carries the time it became
public. Anything published after the cutoff is excluded and can only be reached through
`strict()`, which raises LookaheadError.
"""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path

from propintel.calibration.registry import BucketStat, CalibrationCurve, CalibrationRegistry
from propintel.core.clock import parse_iso
from propintel.core.types import Evaluation, FeedStamp, League, PropQuote
from propintel.feeds.injuries import NFL_P_ACTIVE
from propintel.feeds.store import LookaheadError
from propintel.gates.config import GateConfig
from propintel.gates.pipeline import Mode, evaluate
from propintel.nfl.engine import simulate_game
from propintel.nfl.inputs import NflGameContext, NflPlayerInputs
from propintel.nfl.opportunity import RosterEvent
from propintel.nfl.opportunity import detect_role_change as _detect_role_change

FIXTURE = Path(__file__).resolve().parents[2] / "data" / "fixtures" / "wilson" / "wilson_pit.json"
CUTOFF = parse_iso("2026-10-31T18:00:00-04:00")
PLAYER = "Emanuel Wilson"


@dataclass(frozen=True)
class Fact:
    key: str
    source: str
    public: str
    payload: dict
    stamp: FeedStamp


@dataclass
class Case:
    raw: dict
    facts: list[Fact]
    excluded: list[Fact]
    outcome: dict

    def get(self, key: str) -> Fact | None:
        return next((f for f in self.facts if f.key == key), None)

    def strict(self, key: str) -> Fact:
        if any(f.key == key for f in self.excluded):
            raise LookaheadError(f"{key} was published after the {CUTOFF.isoformat()} cutoff")
        f = self.get(key)
        if f is None:
            raise KeyError(key)
        return f


def load_case(include_likely: bool = True, path: Path = FIXTURE) -> Case:
    raw = json.loads(path.read_text())
    keep, out = [], []
    for row in raw["facts"]:
        published = parse_iso(row["published"])
        st = FeedStamp(source=f"wilson-pit:{row['source']}", fetched_at=published, as_of=published)
        f = Fact(row["key"], row["source"], row["public"], row["payload"], st)
        after = published > CUTOFF or row["public"] == "NO"
        if after or (row["public"] == "LIKELY" and not include_likely):
            out.append(f)
        else:
            keep.append(f)
    return Case(raw, keep, out, raw["outcome"])


def _p_active_from_reports(case: Case, name: str) -> float:
    """Latest public designation for `name`, mapped through the NFL table in feeds.injuries."""
    sat = case.get("sat_status_report")
    if sat is not None and name in sat.payload:
        status = sat.payload[name]
        return NFL_P_ACTIVE["none" if status is None else status.lower()]
    # Practising but no game status filed yet: treat as questionable.
    for key in ("fri_practice_report", "thu_practice_report"):
        f = case.get(key)
        if f is not None and name in f.payload:
            return NFL_P_ACTIVE["questionable"]
    return NFL_P_ACTIVE["none"]


@dataclass
class ReplayResult:
    evaluation: Evaluation
    flags: list[str] = field(default_factory=list)
    case: Case | None = None


def _proven_nfl_registry() -> CalibrationRegistry:
    """Control only: pretend NFL calibration were proven (bucket error 1 pp, n=500)."""
    b = tuple(BucketStat(i / 10, (i + 1) / 10, 500, (i + 0.5) / 10, (i + 0.5) / 10 - 0.01) for i in range(10))
    r = CalibrationRegistry()
    r.add(CalibrationCurve(League.NFL, "*", "control-proven", b, (0.0, 1.0), (0.0, 1.0)))
    return r


def run_replay(include_likely: bool = True, *,
               detect_role_change: bool = True, assume_proven_calibration: bool = False,
               registry: CalibrationRegistry | None = None, n_sims: int = 20000, seed: int = 0) -> ReplayResult:
    case = load_case(include_likely)
    g, q = case.raw["game"], case.raw["quote"]
    log = case.strict("wilson_game_log_wk1_7").payload
    snaps = case.strict("wilson_snaps_wk1_7").payload
    recv = case.raw["receiving_assumption"]

    pts = [case.strict(k).stamp for k in ("wilson_game_log_wk1_7", "wilson_snaps_wk1_7")]
    wilson = NflPlayerInputs(
        player=PLAYER, team="SEA", position="RB", depth_rank=1,
        p_active=_p_active_from_reports(case, PLAYER),
        snap_share_l3=round(sum(snaps["off_snap_pct"][-3:]) / 3, 3),
        carry_share=snaps["wk7_carry_share"], route_participation=recv["route_participation"],
        target_share=recv["target_share"], rz_share=0.4,
        ypc_obs=log["rush_yds_total"] / log["carries_total"], ypc_n=log["carries_total"],
        ypt_obs=recv["ypt"], ypt_n=recv["ypt_n"], catch_rate=recv["catch_rate"], stamps=tuple(pts),
    )

    events: list[RosterEvent] = []
    event_stamps: list[FeedStamp] = []
    cb = case.get("charbonnet_activated_from_pup")
    if cb is not None:
        events.append(RosterEvent("Zach Charbonnet", "RB", cb.payload["prior_depth_rank"],
                                  len(cb.payload["missed_weeks"]), _p_active_from_reports(case, "Zach Charbonnet")))
        event_stamps.append(cb.stamp)
    pr = case.get("price_designated_to_return")
    if pr is not None:
        p_price = 0.0 if pr.payload["on_ir"] and case.get("price_activated_monday") is None else 0.9
        events.append(RosterEvent("Jadarian Price", "RB", pr.payload["prior_depth_rank"], 3,
                                  max(p_price, 0.5 if pr.payload["on_ir"] else 0.0)))
        event_stamps.append(pr.stamp)
    for k in ("thu_practice_report", "fri_practice_report", "sat_status_report"):
        if case.get(k):
            event_stamps.append(case.get(k).stamp)

    if detect_role_change:
        pending, note = _detect_role_change(wilson, events)
        wilson = NflPlayerInputs(**{**wilson.__dict__, "role_change_pending": pending, "role_note": note,
                                    "stamps": wilson.stamps + tuple(event_stamps)})

    kickoff = parse_iso(g["kickoff"])
    ctx = NflGameContext(event_id=g["event_id"], home=g["home"], away=g["away"], spread_home=g["spread_home"],
                         total=g["total"], wind_mph=g["wind_mph"], dome=g["dome"])
    proj = simulate_game(ctx, [wilson], n_sims=n_sims, seed=seed)[(PLAYER, "rush_yds")]

    fetched = parse_iso(q["fetched"])
    quote = PropQuote(league=League.NFL, event_id=g["event_id"], home_team=g["home"], away_team=g["away"],
                      commence_time=kickoff, player=PLAYER, market=q["market"], side=q["side"], line=q["line"],
                      price=q["price"], book=q["book"],
                      stamp=FeedStamp(f"wilson-pit:{q['source']}", fetched, fetched),
                      opposite_price=q["opposite_price"])
    reg = _proven_nfl_registry() if assume_proven_calibration else (registry or CalibrationRegistry())
    ev = evaluate(quote, proj, GateConfig.default(League.NFL), reg, mode=Mode.SNAPSHOT, now=CUTOFF,
                  lock_time=CUTOFF)

    s = ev.projection_summary
    flags = [f"Projected carries {s.get('projected_carries', float('nan')):.1f} (given active); "
             f"P(0 carries) {s.get('p_zero_carries', float('nan')):.1%}"]
    if s.get("role_change_pending"):
        flags.append(f"Role change pending: {s['role_change_pending']}")
    if ev.failed_gate is not None:
        flags.append(f"Excluded at {ev.failed_gate.gate} gate: {ev.failed_gate.reason}")
    return ReplayResult(ev, flags, case)
