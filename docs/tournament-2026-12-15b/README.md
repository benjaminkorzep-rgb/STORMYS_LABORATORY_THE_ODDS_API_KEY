# Tournament 2: rivals for the five parts of the live Goggle$ model (Dec 15)

Data: the same 23,194 archived ESPN BET lines as docs/backtest-2026-12-15 (scripts there build the rows; these scripts import them from /tmp/bt).
Benchmark: `benchmark2.frozen.json`, 17 cases, frozen before any rival was built (sha256 485628b9…). Rivals were built and fitted on tune games (before Nov 24) only; held-out games (Nov 24–Dec 14) were scored once per finalist. Those held-out games were already used once in the first tournament, so the main score is log loss over all 7,541 held-out lines rather than ROI on ~100 picks.
Promotion rule: better on tune and on held-out log loss by more than 0.0005; picks judged by ROI.

Live model reproduced first: 102 held-out picks, +6.5% (exact match).

| Part | Live design | Rivals | Tune LL (live → best rival) | Held-out LL | Result |
|---|---|---|---|---|---|
| Chance blend (S4) | fixed 0.35 logit blend | per-market weight, per-market logistic fit, 8-feature fit, market + gap only, market only | 0.68847 → 0.68559 | 0.68724 → 0.68663 (market 0.68729) | **Shipped** as the calibrated chance |
| Player mean (S1) | EWMA rate (hl 6) × EWMA minutes (hl 4) | median of last 10, pooled ratio, tuned memory (best hl 1/2), role-aware minutes | 0.68559 → 0.68516 (with the new blend) | 0.68663 → 0.68639 | Kept: better on both, under the 0.0005 margin |
| Spread (S2) | negative binomial, fitted per market | wider NB grid, normal, real past misses (empirical) | 0.68559 → 0.68536 | 0.68663 → 0.68662 | Kept: tie |
| Market chance (S3) | power de-vig | proportional, additive, Shin, longshot-corrected fit | 0.68694 → 0.68691 (market alone) | tie | Kept: tie. Proportional's +19.5% held-out ROI came from two longshot overs (12.4 and 7.5) |
| Pick rule (S5) | EV ≥ 15% on the 0.35 blend | other cut-offs, unders only, tune-positive markets, any rule on the calibrated chance (out-of-fold) | live rule best on tune (+11.2%, 520) | live 102 picks +6.5% vs best calibrated rule 34 picks +1.6% | Kept |

Second wave (role minutes, empirical spread under the new blend, longshot-corrected market chance, extra pick rules) did not clear the bar. One of five parts improved; the target of three was not met, and the bar was not lowered.

Stress on the shipped calibrated chance (held-out log loss, lower is better): pre-tip close prices 0.6894 vs live 0.6914 (market 0.6902); thin history (≤6 games) 0.6893 vs 0.6948 (market 0.6921); weeks Nov 24–30 0.6842 vs 0.6841 (worse by 0.0001), Dec 1–7 0.6861 vs 0.6868, Dec 8–14 0.6896 vs 0.6909; spread ±1 and proportional de-vig all still better than live.

Fitted weights (a + b·logit market + c·logit model): points c = 0.008 (the model adds almost nothing on points), rebounds 0.126, assists 0.237, threes 0.187, PRA 0.074.

Defeated, do not resurrect without new data:
- Any pick rule on the calibrated chance: out-of-fold tune ROI negative at every cut-off below 3%, best +4.1% (unders, EV ≥ 5%) held out +1.6% on 34.
- Short-memory mean (hl 1): best tune log loss under the 0.35 blend but worse held out (0.68840 vs 0.68724).
- Wider normal spread: only "won" by flattening the model, which the blend fit does properly.

Open issue: PRA market prices barely predict results (AUC 0.509, log loss 0.6931 = a coin flip; points 0.533, assists 0.588). Either PRA lines really are that efficient or part of the PRA side labels or totals are wrong. Check before trusting PRA rows.
