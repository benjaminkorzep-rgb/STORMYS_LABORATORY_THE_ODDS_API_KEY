"""Reliability diagrams as hand-written standalone SVG (no matplotlib).

NFL and NBA are plotted to separate files and a league's file never names the other league.
"""
from __future__ import annotations

import math
from pathlib import Path
from typing import Iterable, Sequence
from xml.sax.saxutils import escape

from propintel.calibration.metrics import ece_from_buckets
from propintel.calibration.registry import BucketStat, CalibrationCurve, CalibrationRegistry
from propintel.core.types import League

PALETTE = ("#2563eb", "#d97706", "#059669", "#db2777", "#7c3aed", "#0891b2", "#65a30d", "#dc2626")
W, H, ML, MR, MT, MB = 520, 540, 64, 24, 64, 72


def _xy(px: float, py: float) -> tuple[float, float]:
    pw, ph = W - ML - MR, H - MT - MB
    return ML + px * pw, MT + (1 - py) * ph


def _ci(b: BucketStat) -> tuple[float, float]:
    """95% Wilson interval for the bucket hit rate."""
    n, p, z = b.n, b.hit_rate, 1.96
    if n <= 0:
        return 0.0, 1.0
    d = 1 + z * z / n
    c = (p + z * z / (2 * n)) / d
    h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return max(0.0, c - h), min(1.0, c + h)


def _frame(title: str, subtitle: str) -> list[str]:
    s = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}" '
         'font-family="Helvetica, Arial, sans-serif">',
         f'<rect x="0" y="0" width="{W}" height="{H}" fill="#ffffff"/>',
         f'<text x="{W / 2}" y="26" text-anchor="middle" font-size="16" font-weight="bold">{escape(title)}</text>',
         f'<text x="{W / 2}" y="46" text-anchor="middle" font-size="12" fill="#555">{escape(subtitle)}</text>']
    x0, y0 = _xy(0, 0)
    x1, y1 = _xy(1, 1)
    s.append(f'<rect x="{x0}" y="{y1}" width="{x1 - x0}" height="{y0 - y1}" fill="none" stroke="#999"/>')
    for i in range(11):
        t = i / 10
        gx, _ = _xy(t, 0)
        _, gy = _xy(0, t)
        s.append(f'<line class="grid" x1="{gx}" y1="{y1}" x2="{gx}" y2="{y0}" stroke="#eee"/>')
        s.append(f'<line class="grid" x1="{x0}" y1="{gy}" x2="{x1}" y2="{gy}" stroke="#eee"/>')
        s.append(f'<text x="{gx}" y="{y0 + 16}" text-anchor="middle" font-size="10">{t:.1f}</text>')
        s.append(f'<text x="{x0 - 6}" y="{gy + 3}" text-anchor="end" font-size="10">{t:.1f}</text>')
    s.append(f'<line class="diagonal" x1="{x0}" y1="{y0}" x2="{x1}" y2="{y1}" stroke="#888" '
             'stroke-dasharray="5,4"/>')
    s.append(f'<text x="{W / 2}" y="{H - 30}" text-anchor="middle" font-size="12">predicted probability</text>')
    s.append(f'<text x="16" y="{H / 2}" text-anchor="middle" font-size="12" '
             f'transform="rotate(-90 16 {H / 2})">observed hit rate</text>')
    return s


def _series(buckets: Sequence[BucketStat], color: str, max_n: int) -> list[str]:
    s = []
    pts = []
    for b in buckets:
        cx, cy = _xy(b.mean_pred, b.hit_rate)
        lo, hi = _ci(b)
        _, ylo = _xy(0, lo)
        _, yhi = _xy(0, hi)
        r = 2.5 + 9.5 * math.sqrt(b.n / max_n) if max_n else 3
        s.append(f'<line class="errbar" x1="{cx:.2f}" y1="{ylo:.2f}" x2="{cx:.2f}" y2="{yhi:.2f}" '
                 f'stroke="{color}" stroke-width="1.5"/>')
        s.append(f'<circle cx="{cx:.2f}" cy="{cy:.2f}" r="{r:.2f}" fill="{color}" fill-opacity="0.55" '
                 f'stroke="{color}"><title>{b.lo:.1f}-{b.hi:.1f}: n={b.n}, pred {b.mean_pred:.3f}, '
                 f'hit {b.hit_rate:.3f}</title></circle>')
        pts.append(f"{cx:.2f},{cy:.2f}")
    if len(pts) > 1:
        s.insert(0, f'<polyline points="{" ".join(pts)}" fill="none" stroke="{color}" stroke-width="1"/>')
    return s


def _plot(series: list[tuple[str, Sequence[BucketStat]]], title: str) -> str:
    allb = [b for _, bs in series for b in bs]
    n = sum(b.n for b in allb)
    if n == 0:
        s = _frame(title, "unproven: no out-of-sample history")
        s.append(f'<text x="{W / 2}" y="{H / 2}" text-anchor="middle" font-size="14" fill="#b91c1c">'
                 'Unproven: no out-of-sample history</text>')
        return "\n".join(s + ["</svg>"])
    ece = ece_from_buckets(allb)
    s = _frame(f"{title} (ECE {ece * 100:.1f} pp)", f"out-of-sample, n={n}; bars = 95% Wilson interval")
    max_n = max(b.n for b in allb)
    for i, (label, bs) in enumerate(series):
        color = PALETTE[i % len(PALETTE)]
        s += _series(bs, color, max_n)
        if label:
            e = ece_from_buckets(bs)
            ly = MT + 14 + 16 * i
            s.append(f'<circle cx="{ML + 12}" cy="{ly - 4}" r="4" fill="{color}"/>')
            s.append(f'<text x="{ML + 22}" y="{ly}" font-size="11">{escape(label)}: n={sum(b.n for b in bs)}, '
                     f'ECE {e * 100:.1f} pp</text>')
    return "\n".join(s + ["</svg>"])


def reliability_svg(curve_or_buckets: CalibrationCurve | Iterable[BucketStat], title: str) -> str:
    """Standalone SVG reliability diagram: diagonal, points sized by n, error bars, ECE in the title."""
    if isinstance(curve_or_buckets, CalibrationCurve):
        bs = list(curve_or_buckets.buckets)
    else:
        bs = list(curve_or_buckets)
    return _plot([("", bs)], title)


def write_league_plots(registry: CalibrationRegistry, out_dir) -> dict[League, Path]:
    """Write calibration_nfl.svg and calibration_nba.svg: one file per league, never combined.
    Stat-specific curves are plotted; the league-wide "*" curve only when no stat curve exists."""
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    paths: dict[League, Path] = {}
    for league in (League.NFL, League.NBA):
        curves = sorted(registry.curves_for(league), key=lambda c: c.stat)
        stat_curves = [c for c in curves if c.stat != "*"] or curves
        series = [(c.stat if c.stat != "*" else "all stats", c.buckets) for c in stat_curves]
        svg = _plot(series, f"{league.value} calibration")
        p = out / f"calibration_{league.value.lower()}.svg"
        p.write_text(svg, encoding="utf-8")
        paths[league] = p
    return paths
