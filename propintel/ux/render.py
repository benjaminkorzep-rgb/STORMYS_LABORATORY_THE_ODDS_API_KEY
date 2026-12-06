"""Renderers: plain text for the CLI and a static, accessible HTML page per league.

Everything rendered goes through the copy linter (data such as player and team
names is exempt). Pages carry no external assets: no scripts, stylesheets,
images or fonts.
"""
from __future__ import annotations

import html
from typing import Iterable, Mapping

from propintel.core.types import Evaluation, League, LeagueMixError
from propintel.gates.config import GateConfig
from propintel.ux.base_rates import BaseRateTable, TrackRecordBook
from propintel.ux.copy import (
    ALLOWED_LOCK_HEADERS,
    DEFAULT_LIMITS_URL,
    FOOTER_KELLY_LINE,
    FOOTER_LIMITS_TEXT,
    HELP_URL,
    HELPLINE,
    CopyLintError,
    check_copy,
    footer_text,
)
from propintel.ux.presenter import SORT_NOTE, PickContext, Presentation, default_sort, present

HELPLINE_TEL = "tel:+18004262537"  # 1-800-GAMBLER


def _lint(text: str, data_terms: Iterable[str] = ()) -> None:
    for t in sorted(set(data_terms), key=len, reverse=True):
        text = text.replace(t, " ")
    check_copy(text)


def render_text(row: Evaluation, ctx: PickContext | None = None, base_rates: BaseRateTable | None = None,
                track: TrackRecordBook | None = None, cfg: GateConfig | None = None,
                limits_url: str = DEFAULT_LIMITS_URL) -> str:
    p = present(row, ctx, base_rates, track, cfg)
    out = p.text() + "\n" + "-" * 40 + "\n" + footer_text(limits_url)
    _lint(out, p.data_terms)
    return out


_CSS = """
:root{color-scheme:light dark}
body{font:16px/1.5 system-ui,sans-serif;margin:0;padding:0 1rem;max-width:60rem;margin-inline:auto}
.skip{position:absolute;left:-999px}.skip:focus{left:1rem;top:1rem;background:#fff;color:#000;padding:.5rem}
header p{margin:.25rem 0}
ol.picks{list-style:none;padding:0}
article{border:1px solid #888;border-radius:6px;padding:.75rem 1rem;margin:1rem 0}
article h2{font-size:1.1rem;margin:0 0 .5rem}
section h3{font-size:.95rem;margin:.6rem 0 .2rem}
section ul{margin:0;padding-left:1.2rem}
.flag,.gate_failure{font-weight:700;border-left:4px solid #b00020;padding-left:.5rem}
.case_against{border-left:4px solid #8a5a00;padding-left:.5rem}
.context{font-style:italic}
footer{border-top:2px solid #888;margin-top:2rem;padding:1rem 0}
a{color:inherit;text-decoration:underline}
"""


def _article(p: Presentation, idx: int) -> str:
    e = html.escape
    hid = f"pick-{idx}"
    parts = [f'<li><article aria-labelledby="{hid}">', f'<h2 id="{hid}">{idx}. {e(p.headline)}</h2>']
    if p.flag:
        parts.append(f'<p class="flag" role="note">{e(p.flag)}</p>')
    for s in p.sections:
        items = "".join(f"<li>{e(line)}</li>" for line in s.lines)
        parts.append(f'<section class="{e(s.key)}"><h3>{e(s.title)}</h3><ul>{items}</ul></section>')
    parts.append("</article></li>")
    return "".join(parts)


def _footer(limits_url: str) -> str:
    e = html.escape
    return (
        '<footer role="contentinfo">'
        f'<p>{e(FOOTER_LIMITS_TEXT)} <a href="{e(limits_url)}">Set limits</a></p>'
        f'<p>Gambling problem? Call <a href="{HELPLINE_TEL}">{HELPLINE}</a> or visit '
        f'<a href="{HELP_URL}">{HELP_URL}</a>.</p>'
        f"<p>{e(FOOTER_KELLY_LINE)}</p>"
        "</footer>"
    )


def render_html(rows: Iterable[Evaluation], title: str, league: League, *,
                base_rates: BaseRateTable | None = None, track: TrackRecordBook | None = None,
                contexts: Mapping[tuple, PickContext] | None = None, lock_label: str | None = None,
                cfg: GateConfig | None = None, limits_url: str = DEFAULT_LIMITS_URL) -> str:
    """One static page for one league (a Top 50 or a per-game list)."""
    league = League(league)
    rows = list(rows)
    for r in rows:
        if r.league is not league:
            raise LeagueMixError(f"{r.league.value} row on a {league.value} page")
    if lock_label is not None and lock_label not in ALLOWED_LOCK_HEADERS:
        raise CopyLintError(f"lock label must be one of {ALLOWED_LOCK_HEADERS}")
    contexts = contexts or {}
    pres = [present(r, contexts.get(r.quote.key), base_rates, track, cfg) for r in default_sort(rows)]

    page_title = f"{title} — {league.value}"
    header_lines = [page_title] + ([lock_label] if lock_label else []) + [SORT_NOTE]
    _lint("\n".join(header_lines))
    _lint(footer_text(limits_url))
    for p in pres:
        _lint(p.text(), p.data_terms)

    e = html.escape
    body = "".join(_article(p, i) for i, p in enumerate(pres, 1)) or "<li><p>No picks passed every gate.</p></li>"
    head_ps = (f"<p><strong>{e(lock_label)}</strong></p>" if lock_label else "") + f"<p>{e(SORT_NOTE)}</p>"
    return (
        "<!DOCTYPE html>\n"
        '<html lang="en"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1">'
        f"<title>{e(page_title)}</title><style>{_CSS}</style></head><body>"
        '<a class="skip" href="#main">Skip to picks</a>'
        f"<header><h1>{e(page_title)}</h1>{head_ps}</header>"
        f'<main id="main"><ol class="picks" aria-label="{e(page_title)}">{body}</ol></main>'
        f"{_footer(limits_url)}</body></html>\n"
    )


def render_league_pages(rows: Iterable[Evaluation], title: str, **kw) -> dict[League, str]:
    """Split rows by league and render one page each; leagues never share a page."""
    by: dict[League, list[Evaluation]] = {}
    for r in rows:
        by.setdefault(r.league, []).append(r)
    return {lg: render_html(rs, title, lg, **kw) for lg, rs in by.items()}
