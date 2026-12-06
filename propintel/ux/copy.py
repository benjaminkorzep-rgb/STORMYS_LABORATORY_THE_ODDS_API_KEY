"""Copy linter (spec §8.1, §8.8, §8.9) and the responsible-gambling footer (§8.10).

Hype ("lock", "hammer"), loss-chasing ("make it back") and gambler's-fallacy
("due", "bound to hit") language is rejected everywhere. The one exception is
the snapshot header: the product publishes a list "Locked at 2:00 pm", and that
exact phrase is allowed only as a whole line on its own, never describing a pick.
"""
from __future__ import annotations

import re

# Whole-line headers only. Anything else containing "lock" fails.
ALLOWED_LOCK_HEADERS = ("Locked at 2:00 pm ET", "Locked at 2:00 pm")

_BANNED: tuple[tuple[str, str], ...] = (
    ("lock", r"\block(?:s|ed|ing)?\b"),
    ("guaranteed", r"\bguarantee(?:s|d)?\b"),
    ("can't lose", r"\bcan['’]?t\s+lose\b"),
    ("cannot lose", r"\bcannot\s+lose\b"),
    ("sure thing", r"\bsure\s+thing\b"),
    ("free money", r"\bfree\s+money\b"),
    ("max bet", r"\bmax(?:imum)?\s+bet\b"),
    ("hammer", r"\bhammer(?:s|ed|ing)?\b"),
    ("due", r"\b(?:over)?due\b"),
    ("bound to hit", r"\bbound\s+to\s+hit\b"),
    ("make it back", r"\bmake\s+it\s+(?:all\s+)?back\b"),
    ("win it back", r"\bwin\s+it\s+(?:all\s+)?back\b"),
    ("get even", r"\bget\s+even\b"),
    ("chase", r"\bchas(?:e|es|ing)\b"),
)
_BANNED_RE = tuple((label, re.compile(rx, re.IGNORECASE)) for label, rx in _BANNED)


class CopyLintError(ValueError):
    """Generated or supplied copy contains banned hype, chasing or fallacy language."""


def lint_copy(text: str) -> list[str]:
    """Return one violation string per banned phrase found; [] means clean."""
    found: list[str] = []
    for line in text.splitlines() or [text]:
        if line.strip() in ALLOWED_LOCK_HEADERS:
            continue
        for label, rx in _BANNED_RE:
            for m in rx.finditer(line):
                found.append(f"{label!r}: {m.group(0)!r} in {line.strip()[:80]!r}")
    return found


def check_copy(text: str) -> str:
    bad = lint_copy(text)
    if bad:
        raise CopyLintError("; ".join(bad))
    return text


# ---------- responsible gambling footer ----------
HELPLINE = "1-800-GAMBLER"
HELP_URL = "https://www.ncpgambling.org"
DEFAULT_LIMITS_URL = "/limits"
FOOTER_LIMITS_LINE = ("Before you start, set a deposit limit and a time limit, and stop when you reach either. "
                      "Set limits")
FOOTER_HELP_LINE = f"Gambling problem? Call {HELPLINE} or visit {HELP_URL}."
FOOTER_KELLY_LINE = ("Stake sizes are shown as a quarter-Kelly evaluation lens at most. They are not "
                     "a recommendation to bet.")


def footer_text(limits_url: str = DEFAULT_LIMITS_URL) -> str:
    return "\n".join((f"{FOOTER_LIMITS_LINE}: {limits_url}", FOOTER_HELP_LINE, FOOTER_KELLY_LINE))
