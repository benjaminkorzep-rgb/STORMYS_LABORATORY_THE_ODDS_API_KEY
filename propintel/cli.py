"""Command line: python3 -m propintel.cli <command>

  plots   OUT_DIR       write calibration_nfl.svg and calibration_nba.svg from the registry
                        at var/registry.json (missing -> both leagues shown as Unproven)
  wilson                run the Wilson point-in-time replay and print the verdict
  replay  START END     replay every NFL week / NBA date in [START, END] that has
                        point-in-time history in var/feeds.sqlite; dates without history
                        are listed as unproven, never skipped silently
  quota                 credits needed for a 5-minute live loop (full vs reduced markets)

The Odds API key is read only from ODDS_API_KEY / STORMYS_LABORATORY_THE_ODDS_API_KEY.
"""
from __future__ import annotations

import argparse
import json
import sys
from datetime import date, datetime, timedelta
from pathlib import Path

from propintel.backtest.replay import replay_dates
from propintel.calibration.plots import write_league_plots
from propintel.calibration.registry import CalibrationRegistry
from propintel.core.clock import ET
from propintel.feeds.quota import cycle_budget, recommend_plan

VAR = Path("var")


def load_registry(path: Path = VAR / "registry.json") -> CalibrationRegistry:
    if path.exists():
        return CalibrationRegistry.from_dict(json.loads(path.read_text()))
    return CalibrationRegistry()


def cmd_plots(out: str) -> int:
    paths = write_league_plots(load_registry(), out)
    for lg, p in paths.items():
        print(f"{lg.value}: {p}")
    return 0


def cmd_wilson() -> int:
    from propintel.wilson.replay import run_replay

    ok = True
    for likely in (True, False):
        r = run_replay(include_likely=likely)
        ev = r.evaluation
        passed = ev.status.value == "rejected" and ev.failed_gate and ev.failed_gate.gate == "opportunity"
        ok &= bool(passed)
        print(f"[{'PASS' if passed else 'FAIL'}] include LIKELY facts={likely}: {ev.status.value}")
        for f in r.flags:
            print("   ", f)
    ctrl = run_replay(detect_role_change=False, assume_proven_calibration=True).evaluation
    print(f"control (old pipeline, no role-change detection): {ctrl.status.value}, "
          f"edge {ctrl.edge * 100:.1f} pp — the failure the gate prevents")
    return 0 if ok else 1


def _history_view(store_path: Path):
    from propintel.feeds.store import FeedStore

    if not store_path.exists():
        return None
    return FeedStore(store_path)


def cmd_replay(start: str, end: str) -> int:
    d0, d1 = date.fromisoformat(start), date.fromisoformat(end)
    days = [d0 + timedelta(days=i) for i in range((d1 - d0).days + 1)]
    store = _history_view(VAR / "feeds.sqlite")

    def snapshot_fn(d):
        if store is None:
            return None
        return store.as_of_view(datetime(d.year, d.month, d.day, 18, tzinfo=ET))

    rep = replay_dates(days, snapshot_fn, lambda view: [])
    print(f"dates run: {len(rep.dates_run)}; unproven (no point-in-time history): {len(rep.unproven_dates)}")
    for lg, m in rep.metrics.items():
        print(lg, m)
    return 0


def cmd_quota() -> int:
    full = cycle_budget(n_events=13, markets=12, regions=2, cycles_per_day=12 * 12)
    lean = cycle_budget(n_events=13, markets=4, regions=1, cycles_per_day=12 * 12)
    for name, b in (("full NFL Sunday, 12 markets x 2 regions", full), ("reduced: 4 markets x 1 region", lean)):
        per_day = int(b.per_month(1))
        rec = recommend_plan(per_day, days_per_month=4)  # NFL: ~4 Sundays a month
        print(f"{name}: {per_day:,} credits/Sunday -> plan {rec.plan} (${rec.price_usd}/mo)")
    return 0


def cmd_market(out: str | None = None) -> int:
    from propintel.backtest.pinnacle import load_rows, market_baseline

    b = market_baseline(load_rows())
    a = b["all"]
    print(f"Pinnacle NBA close (n={a['n']}): mean fair over {a['mean_fair_over']:.3f}, over rate {a['over_rate']:.3f}, "
          f"ECE {b['ece'] * 100:.2f} pp; Shin vs publisher MAE {b['devig_vs_publisher']['shin_mae'] * 100:.2f} pp")
    if out:
        Path(out).write_text(json.dumps(b, indent=1, default=str))
        print(f"wrote {out}")
    return 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="propintel")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("plots").add_argument("out")
    sub.add_parser("wilson")
    r = sub.add_parser("replay")
    r.add_argument("start")
    r.add_argument("end")
    sub.add_parser("quota")
    sub.add_parser("market").add_argument("--out", default=None)
    a = ap.parse_args(argv)
    if a.cmd == "plots":
        return cmd_plots(a.out)
    if a.cmd == "wilson":
        return cmd_wilson()
    if a.cmd == "replay":
        return cmd_replay(a.start, a.end)
    if a.cmd == "market":
        return cmd_market(a.out)
    return cmd_quota()


if __name__ == "__main__":
    sys.exit(main())
