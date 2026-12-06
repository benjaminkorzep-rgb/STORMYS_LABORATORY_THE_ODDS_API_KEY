"""Hand-written SVG reliability plots; NFL and NBA plots are separate files (spec §11).
Written before calibration/plots.py."""
from __future__ import annotations

import xml.etree.ElementTree as ET

from propintel.calibration.metrics import reliability_buckets
from propintel.calibration.plots import reliability_svg, write_league_plots
from propintel.calibration.registry import CalibrationRegistry
from propintel.core.types import League

from .conftest import good_curve

NS = "{http://www.w3.org/2000/svg}"


def _parse(svg: str) -> ET.Element:
    root = ET.fromstring(svg)
    assert root.tag == f"{NS}svg"
    return root


def test_reliability_svg_is_valid_standalone_svg():
    curve = good_curve(League.NFL, "rush_yds", n=300, err=0.02)
    svg = reliability_svg(curve, "NFL rush_yds")
    root = _parse(svg)
    text = " ".join(t.text or "" for t in root.iter(f"{NS}text"))
    assert "NFL rush_yds" in text and "ECE" in text
    assert "2.0" in text  # ECE 2.0 pp in the title
    circles = list(root.iter(f"{NS}circle"))
    assert len(circles) == len(curve.buckets)
    assert any(l.get("class") == "diagonal" for l in root.iter(f"{NS}line"))
    assert sum(1 for l in root.iter(f"{NS}line") if l.get("class") == "errbar") == len(curve.buckets)


def test_point_size_grows_with_n():
    bs = reliability_buckets([0.15] * 10 + [0.85] * 1000, [0] * 10 + [1] * 1000)
    root = _parse(reliability_svg(bs, "sizes"))
    r = [float(c.get("r")) for c in root.iter(f"{NS}circle")]
    assert r[0] < r[1]


def test_title_is_escaped():
    svg = reliability_svg(good_curve(League.NBA), "<NBA & friends>")
    _parse(svg)
    assert "&lt;NBA &amp; friends&gt;" in svg


def test_empty_buckets_render_unproven():
    root = _parse(reliability_svg([], "NBA pts"))
    text = " ".join(t.text or "" for t in root.iter(f"{NS}text"))
    assert "unproven" in text.lower()


def test_league_plots_written_separately(tmp_path):
    reg = CalibrationRegistry()
    reg.add(good_curve(League.NFL, "rush_yds", err=0.01))
    reg.add(good_curve(League.NFL, "rec_yds", err=0.02))
    reg.add(good_curve(League.NBA, "pts", err=0.005))
    paths = write_league_plots(reg, tmp_path)
    nfl, nba = tmp_path / "calibration_nfl.svg", tmp_path / "calibration_nba.svg"
    assert paths == {League.NFL: nfl, League.NBA: nba}
    a, b = nfl.read_text(), nba.read_text()
    assert a != b
    _parse(a), _parse(b)
    assert "NFL" in a and "NBA" not in a
    assert "NBA" in b and "NFL" not in b
    assert "rush_yds" in a and "rec_yds" in a and "pts" not in a
    assert "pts" in b and "rush_yds" not in b


def test_league_plots_written_even_without_history(tmp_path):
    reg = CalibrationRegistry()
    reg.add(good_curve(League.NFL, "rush_yds"))
    write_league_plots(reg, tmp_path)
    b = (tmp_path / "calibration_nba.svg").read_text()
    assert "NBA" in b and "NFL" not in b and "unproven" in b.lower()
