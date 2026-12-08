# Brief for every propintel agent (read first)

Repo: /home/user/STORMYS_LABORATORY_THE_ODDS_API_KEY. App: `propintel/` (Python 3.13, numpy, scipy, pytest). Spec map: `PLAN.md`. State and known gaps: `docs/verdict.md`. Sources: `docs/sources.md`. Run tests: `python3 -m pytest -q` (658 pass today; keep it green).

Rules (all agents):
1. Touch ONLY the files your prompt assigns. Never edit others' files. Do NOT git commit or push (the lead does).
2. Tests before code. Never skip, xfail or weaken an existing test to make something pass. If an existing test looks wrong, say so in your report instead of changing it.
3. The Odds API key: never print, log, or hard-code it. (In this sandbox live Odds API calls return 401; don't try to work around that.)
4. Facts: every external fact you record names the connector that produced it (e.g. Firecrawl, Exa, Tavily, Parallel_Search, Nimble, Consensus, alphaXiv, Lacuna_Research, Hugging_Face, Wolfram, vidIQ), the URL, and the date read. Never invent numbers. Anything you cannot confirm is marked UNVERIFIED. Data rows you could not get stay absent (never filled with guesses).
5. No personal data about anyone beyond public sports statistics.
6. Two leagues never share a model, ranking or calibration curve.
7. Load connector tools with ToolSearch (e.g. `select:mcp__Firecrawl__firecrawl_scrape`). Prefer structured providers (Firecrawl `alexandria_library_search` for sports data providers) over raw page scraping.
8. Final report ≤ 150 words: files written, what is verified vs UNVERIFIED, test status, anything the lead must decide.
