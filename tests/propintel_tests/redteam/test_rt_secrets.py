"""Red team: no hard-coded API key anywhere (spec §6: key from env only)."""
from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
SCAN = ["propintel", "tests", "data/fixtures", "scripts"]
HEX = re.compile(r"(?<![0-9a-fA-F])[0-9a-fA-F]{32}(?![0-9a-fA-F])")
KEYWORD = re.compile(r"api[_-]?key|apikey|x-api-key", re.I)


def _files():
    for d in SCAN:
        base = ROOT / d
        if base.exists():
            for p in base.rglob("*"):
                if p.is_file() and p.suffix in {".py", ".json", ".toml", ".cfg", ".ini", ".env", ".txt", ".md",
                                                ".yaml", ".yml", ".sh"} and "__pycache__" not in p.parts:
                    yield p


def test_no_32_hex_near_api_key():
    hits = []
    for p in _files():
        text = p.read_text(encoding="utf-8", errors="ignore")
        for m in HEX.finditer(text):
            ls, le = text.rfind("\n", 0, m.start()) + 1, text.find("\n", m.end())
            window = text[ls: le if le != -1 else len(text)]  # same line: key = "..." / ?apiKey=...
            if KEYWORD.search(window):
                hits.append(f"{p.relative_to(ROOT)}:{text.count(chr(10), 0, m.start()) + 1}")
    assert not hits, f"possible hard-coded API key: {hits}"


def test_no_apikey_query_param_with_literal_value():
    pat = re.compile(r"apiKey=(?!\{|\$|<|%|\*|REDACTED|xxx)[A-Za-z0-9]{16,}", re.I)
    hits = [str(p.relative_to(ROOT)) for p in _files() if pat.search(p.read_text(encoding="utf-8", errors="ignore"))]
    assert not hits, hits
