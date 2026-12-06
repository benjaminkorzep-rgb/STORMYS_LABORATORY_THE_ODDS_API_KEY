"""Spec §8: every one of the 10 biases has a concrete countermeasure in UI/copy.
Written before propintel/ux/* (tests before code)."""
from __future__ import annotations

import json
import re
from dataclasses import replace
from datetime import timedelta

import pytest

from propintel.calibration.registry import CalibrationRegistry
from propintel.core.types import League, LeagueMixError, Status
from propintel.gates.config import GateConfig
from propintel.gates.pipeline import Mode, evaluate
from propintel.market.devig import implied_prob
from propintel.ux import (
    DEFAULT_SORT_KEY,
    FOOTER_HELP_LINE,
    HELPLINE,
    HELP_URL,
    BaseRateTable,
    CopyLintError,
    NotAPickError,
    PickContext,
    TrackRecord,
    TrackRecordBook,
    case_against,
    check_copy,
    default_sort,
    footer_text,
    hot_streak,
    lint_copy,
    parlay_card,
    present,
    render_html,
    render_league_pages,
    render_text,
    stake_message,
)

from .conftest import T0, good_curve, projection, quote


def _eval(q=None, p=None, registry=None, now=None):
    if registry is None:
        registry = CalibrationRegistry()
        registry.add(good_curve(League.NFL))
        registry.add(good_curve(League.NBA))
    q = q or quote()
    p = p or projection(league=q.league, player=q.player, stat=q.stat)
    return evaluate(q, p, GateConfig.default(q.league), registry, mode=Mode.LIVE,
                    now=now or T0 + timedelta(seconds=30))


@pytest.fixture
def row():
    ev = _eval()
    assert ev.status is Status.QUALIFIED, ev.failed_gate
    return ev


@pytest.fixture
def unproven_row():
    ev = _eval(registry=CalibrationRegistry())  # no curve: calibration gate fails
    assert ev.status is Status.UNPROVEN, ev.failed_gate
    return ev


@pytest.fixture
def rejected_row():
    ev = _eval(now=T0 + timedelta(minutes=6))  # stale
    assert ev.status is Status.REJECTED
    return ev


@pytest.fixture
def base_rates(tmp_path):
    path = tmp_path / "base_rates.json"
    path.write_text(json.dumps({
        "source": "propintel backtest 2019-2025 closing lines",
        "as_of": "2026-11-30",
        "rates": [
            {"league": "NFL", "role": "RB2", "stat": "rush_yds", "side": "over", "hits": 157, "n": 412},
            {"league": "NBA", "role": "starter-guard", "stat": "pts", "side": "over", "hits": 520, "n": 1000},
        ],
    }))
    return BaseRateTable.from_json(path)


@pytest.fixture
def track():
    book = TrackRecordBook()
    book.add(TrackRecord(League.NFL, "rush_yds", n=212, hits=115, roi=0.031, clv=0.012))
    return book


@pytest.fixture
def ctx():
    return PickContext(role="RB2", recent_values=(110, 95, 120), prior_mean=60.0,
                       matchup_note="Opponent allowed 5.1 yards per carry over the last month.")


# ---------------------------------------------------------------- 1. overconfidence
def test_probability_shown_as_range_with_grade(row):
    out = render_text(row)
    lo, hi = round(row.prob_low * 100), round(row.prob_high * 100)
    assert f"{lo}–{hi}%" in out
    assert "Calibration grade: A" in out


@pytest.mark.parametrize("bad", [
    "LOCK of the day", "lock of the day", "This is a lock", "locks everywhere", "Locked in, easy",
    "guaranteed winner", "you can't lose", "you can’t lose", "cannot lose", "a sure thing", "free money",
    "max bet this", "hammer the over", "Hammering it", "he is due", "bound to hit tonight",
    "make it back tomorrow", "win it back", "Locked at 2:00 pm: hammer this",
])
def test_lint_rejects_hype(bad):
    assert lint_copy(bad), bad
    with pytest.raises(CopyLintError):
        check_copy(bad)


@pytest.mark.parametrize("ok", [
    "Locked at 2:00 pm", "Locked at 2:00 pm ET", "Top 50\nLocked at 2:00 pm ET\nRanked by calibrated edge",
    "clock management", "blocked shots", "unlocked", "hammerhead", "residue",
])
def test_lint_allows_snapshot_header_and_innocent_words(ok):
    assert lint_copy(ok) == []


def test_locked_word_only_allowed_as_header():
    assert lint_copy("Locked pick: Player A over")
    assert lint_copy("Player A over (locked at 2:00 pm)")


# ---------------------------------------------------------------- 2. base-rate neglect
def test_base_rate_shown_for_role(row, base_rates, ctx):
    out = render_text(row, ctx=ctx, base_rates=base_rates)
    assert "RB2 rushing yards overs: 38% hit, n=412" in out
    assert "propintel backtest 2019-2025 closing lines" in out and "2026-11-30" in out


def test_missing_base_rate_is_never_blank(row, base_rates):
    out = render_text(row, ctx=PickContext(role="RB3"), base_rates=base_rates)
    assert "base rate unknown — treat as unproven" in out
    out2 = render_text(row)  # no table, no role
    assert "base rate unknown — treat as unproven" in out2


def test_base_rate_file_needs_source_and_as_of(tmp_path):
    p = tmp_path / "b.json"
    p.write_text(json.dumps({"rates": []}))
    with pytest.raises(ValueError):
        BaseRateTable.from_json(p)


def test_base_rate_lookup_key(base_rates):
    r = base_rates.lookup(League.NFL, "RB2", "rush_yds", "over")
    assert r is not None and r.n == 412 and abs(r.hit_rate - 157 / 412) < 1e-9
    assert base_rates.lookup(League.NFL, "RB2", "rush_yds", "under") is None
    assert base_rates.lookup(League.NBA, "RB2", "rush_yds", "over") is None


# ---------------------------------------------------------------- 3. recency / hot hand
def test_hot_streak_flagged_with_shrink_amount():
    h = hot_streak((110, 95, 120), prior_mean=60.0)
    assert h.flagged
    assert h.shrunk < h.recent_mean and h.shrunk > h.prior_mean
    assert h.shrink_amount == pytest.approx(h.recent_mean - h.shrunk)
    assert "hot streak — shrunk toward prior, review" in h.message
    assert f"{h.shrink_amount:.1f}" in h.message


def test_ordinary_form_not_flagged():
    assert not hot_streak((58, 63, 61), prior_mean=60.0).flagged


def test_hot_streak_uses_model_shrunk_value_when_given():
    h = hot_streak((110, 95, 120), prior_mean=60.0, shrunk_mean=66.0)
    assert h.shrunk == 66.0 and h.shrink_amount == pytest.approx(108.33333 - 66.0, abs=1e-3)


def test_hot_streak_shown_on_pick(row, ctx):
    assert "hot streak — shrunk toward prior, review" in render_text(row, ctx=ctx)


# ---------------------------------------------------------------- 4. narrative fallacy
def test_failed_gate_shown_first_and_narrative_labelled(unproven_row, ctx):
    p = present(unproven_row, ctx=ctx)
    assert p.sections[0].key == "gate_failure"
    assert "calibration" in p.sections[0].lines[0]
    out = render_text(unproven_row, ctx=ctx)
    assert out.index("calibration gate") < out.index("Opponent allowed")
    assert "context only — cannot override the failed calibration gate" in out


def test_rejected_row_can_never_be_a_pick(rejected_row, ctx):
    with pytest.raises(NotAPickError):
        present(rejected_row, ctx=ctx)
    with pytest.raises(NotAPickError):
        render_text(rejected_row)
    with pytest.raises(NotAPickError):
        render_html([rejected_row], "Top 50", League.NFL)


def test_narrative_on_clean_row_still_context_only(row, ctx):
    out = render_text(row, ctx=ctx)
    assert "context only" in out and "Opponent allowed" in out


def test_hype_in_narrative_is_withheld(row):
    out = render_text(row, ctx=PickContext(matchup_note="Lock of the day, hammer it"))
    assert "hammer" not in out.lower()
    assert "withheld" in out
    assert lint_copy(out) == []


# ---------------------------------------------------------------- 5. confirmation bias
def test_case_against_built_from_data(row):
    items = case_against(row)
    joined = "\n".join(items)
    assert "Closest call" in joined  # smallest-margin gate
    assert "P(0)" in joined
    assert len(items) >= 2


def test_case_against_flags_each_risk(row):
    edge_gate = next(g for g in row.gates if g.gate == "edge")
    cal_gate = next(g for g in row.gates if g.gate == "calibration")
    risky = replace(
        row,
        prob_low=row.fair_prob - 0.02,
        projection_summary={**row.projection_summary, "p_active": 0.88, "p_zero": 0.12},
        gates=tuple(
            replace(g, metrics={**g.metrics, "disagreement_flag": True, "sharp_soft_gap": 0.05}) if g is edge_gate
            else replace(g, metrics={**g.metrics, "bucket_n": 120}) if g is cal_gate else g
            for g in row.gates
        ),
    )
    joined = "\n".join(case_against(risky)).lower()
    assert "sharp" in joined and "disagree" in joined
    assert "n=120" in joined
    assert "p(active) 0.88" in joined
    assert "below the no-vig fair" in joined
    assert "p(0) 12.0%" in joined


def test_case_against_flags_longshot(row):
    longshot = replace(row, fair_prob=0.30, model_prob=0.36, quote=replace(row.quote, price=+230))
    assert "longshot" in "\n".join(case_against(longshot)).lower()


def test_case_against_rendered(row):
    assert "Case against" in render_text(row)


# ---------------------------------------------------------------- 6. anchoring
def test_compares_to_no_vig_sharp_fair_not_posted_price(row):
    out = render_text(row)
    fair = round(row.fair_prob * 100, 1)
    assert f"no-vig fair {fair:.1f}%" in out
    assert "anchor book: pinnacle" in out
    posted = implied_prob(row.quote.price) * 100
    assert f"{posted:.1f}% with vig — not the comparison" in out


# ---------------------------------------------------------------- 7. automation bias / algorithm aversion
def test_why_its_in_lists_every_passed_gate(row, track):
    p = present(row, track=track)
    why = next(s for s in p.sections if s.key == "why_in")
    for g in row.gates:
        assert any(line.startswith(f"✓ {g.gate}") for line in why.lines), g.gate
    out = render_text(row, track=track)
    assert "Why it's in" in out
    assert "n=212" in out and "ROI +3.1%" in out and "CLV +1.2 pp" in out


def test_small_track_record_says_so(row):
    book = TrackRecordBook()
    book.add(TrackRecord(League.NFL, "rush_yds", n=40, hits=24, roi=0.12, clv=0.02))
    out = render_text(row, track=book)
    assert "small sample (n=40)" in out


def test_no_track_record_says_so(row):
    assert "no track record yet" in render_text(row)


# ---------------------------------------------------------------- 8. loss aversion / chasing
def test_stake_increase_after_loss_refused():
    a = stake_message(after_loss=True, requested_units=2.0, previous_units=1.0)
    assert a.refused and a.allowed_units == 1.0
    assert lint_copy(a.message) == []
    assert "back" not in a.message.lower()


def test_same_stake_after_loss_allowed():
    a = stake_message(after_loss=True, requested_units=1.0, previous_units=1.0)
    assert not a.refused and a.allowed_units == 1.0


def test_stake_capped_at_quarter_kelly():
    a = stake_message(after_loss=False, requested_units=50.0, previous_units=1.0,
                      bankroll=100.0, p=0.55, price=-110)
    from propintel.market.devig import kelly_fraction
    assert a.allowed_units == pytest.approx(100.0 * kelly_fraction(0.55, -110, 0.25))
    assert "quarter-Kelly" in a.message


# ---------------------------------------------------------------- 9. parlays / gambler's fallacy
def test_parlay_card_true_joint_vs_offered(row):
    legs = [row] * 4
    card = parlay_card(legs)
    assert card.true_joint == pytest.approx(row.model_prob ** 4)
    assert card.offered_implied == pytest.approx(implied_prob(row.quote.price) ** 4)
    text = "\n".join(card.lines)
    assert "true joint" in text and "offered implied" in text
    assert lint_copy(text) == []


def test_parlay_warns_when_ev_negative(row):
    weak = replace(row, model_prob=0.50)
    card = parlay_card([weak, weak, weak])
    assert card.ev < 0 and card.warning
    assert "3 legs" in card.warning


def test_parlay_rejects_mixed_leagues_and_rejected_legs(row, rejected_row):
    with pytest.raises(LeagueMixError):
        parlay_card([row, _nba_row()])
    with pytest.raises(NotAPickError):
        parlay_card([row, rejected_row])


# ---------------------------------------------------------------- 10. choice architecture / RG
def test_default_sort_is_calibrated_edge_not_payout(row):
    small_edge_big_payout = replace(row, edge=0.031, quote=replace(row.quote, price=+400))
    big_edge = replace(row, edge=0.09)
    assert DEFAULT_SORT_KEY == "calibrated_edge"
    assert default_sort([small_edge_big_payout, big_edge]) == [big_edge, small_edge_big_payout]


def test_default_sort_puts_unproven_after_qualified(row, unproven_row):
    big_unproven = replace(unproven_row, edge=0.5)
    assert default_sort([big_unproven, row])[0] is row


def test_footer_has_limits_and_help():
    f = footer_text()
    assert "deposit limit" in f and "time limit" in f and "Set limits" in f
    assert HELPLINE == "1-800-GAMBLER" and HELPLINE in f
    assert HELP_URL == "https://www.ncpgambling.org" and HELP_URL in f
    assert FOOTER_HELP_LINE in f


def test_kelly_lens_is_quarter_at_most(row):
    out = render_text(row)
    assert "quarter-Kelly" in out and "evaluation lens" in out


# ---------------------------------------------------------------- HTML page
def _strip(html_text: str) -> str:
    import html as h
    return h.unescape(re.sub(r"<[^>]+>", "\n", html_text))


def test_html_page_has_every_countermeasure(row, unproven_row, base_rates, track, ctx):
    contexts = {row.quote.key: ctx}
    page = render_html([row], "NFL Top 50", League.NFL, base_rates=base_rates, track=track,
                       contexts=contexts, lock_label="Locked at 2:00 pm ET")
    text = _strip(page)
    lo, hi = round(row.prob_low * 100), round(row.prob_high * 100)
    must = [
        f"{lo}–{hi}%", "Calibration grade",                       # 1
        "RB2 rushing yards overs: 38% hit, n=412",                  # 2
        "hot streak — shrunk toward prior, review",                 # 3
        "context only",                                             # 4
        "Case against",                                             # 5
        "no-vig fair", "anchor book",                               # 6
        "Why it's in", "Track record",                              # 7
        "Set limits", "deposit limit",                              # 8 / 10
        "1-800-GAMBLER", "https://www.ncpgambling.org",             # 10
        "Sorted by calibrated edge",                                # 10
        "quarter-Kelly",                                            # 10
        "Locked at 2:00 pm ET",
    ]
    for m in must:
        assert m in text, m
    assert lint_copy(text) == []


def test_html_is_static_accessible_no_external_assets(row):
    page = render_html([row], "NFL Top 50", League.NFL)
    assert page.startswith("<!DOCTYPE html>")
    assert '<html lang="en">' in page and "<main" in page and "<title>" in page
    assert "<script" not in page.lower() and "<link" not in page.lower()
    assert "src=" not in page.lower() and "@import" not in page.lower() and "url(" not in page.lower()
    assert 'href="https://www.ncpgambling.org"' in page


def test_html_escapes_data(row):
    evil = replace(row, quote=replace(row.quote, player="<b>X</b>"))
    page = render_html([evil], "NFL Top 50", League.NFL)
    assert "<b>X</b>" not in page and "&lt;b&gt;X&lt;/b&gt;" in page


def _nba_row():
    ev = _eval(q=quote(league=League.NBA, market="player_points", line=24.5, player="Player B"),
               p=projection(league=League.NBA, player="Player B", stat="pts", samples=[30.0] * 1000))
    assert ev.status is Status.QUALIFIED, ev.failed_gate
    return ev


def test_html_pages_separate_per_league(row):
    nba = _nba_row()
    with pytest.raises(LeagueMixError):
        render_html([row, nba], "Top 50", League.NFL)
    pages = render_league_pages([row, nba], "Top 50")
    assert set(pages) == {League.NFL, League.NBA}
    assert "Player A" in pages[League.NFL] and "Player B" not in pages[League.NFL]
    assert "Player B" in pages[League.NBA] and "Player A" not in pages[League.NBA]


def test_bad_lock_label_rejected(row):
    with pytest.raises(CopyLintError):
        render_html([row], "Top 50", League.NFL, lock_label="Locked: lock of the day")


def test_all_generated_copy_passes_lint(row, unproven_row, base_rates, track, ctx):
    for r in (row, unproven_row):
        assert lint_copy(render_text(r, ctx=ctx, base_rates=base_rates, track=track)) == []
        assert lint_copy(render_text(r)) == []
    assert lint_copy(footer_text()) == []
    for after_loss in (True, False):
        assert lint_copy(stake_message(after_loss, 3.0, 1.0).message) == []
