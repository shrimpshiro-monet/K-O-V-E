# B2 human triage — burst investment decision

**Status: NOT STARTED.** No participant responses have been collected. The
results table is empty on purpose; do not fill it with estimates.

This kit answers one question before any more burst work:

> Is the burst/flip one of the two defining aspects of the reference?

If it is not, the burst is capped at plate-bake and the ablation is not run.
If it is, the paired blind ablation decides whether the measured burst is
actually closer to the reference than a generic control.

---

## Stimuli

All files are local and private. `make_kit.py` copies them into
`evaluation-files/test-b/b2/out/triage-kit/` (gitignored) under neutral names.

| Role | Source | Duration | Audio |
|---|---|---|---|
| Reference | `reference_videos_to_select/magazine edit, motion graphics.MP4` | 24.28s | AAC (keep) |
| Current cut | `evaluation-files/test-b/curry/out/cut/curry-cut.mp4` | 9.00s | silent |
| Ablation reference | reference frames 116–146, extracted by `make_kit.py` | 1.72s | silent |
| Ablation measured | `evaluation-files/test-b/curry/out/burst/burst-measured.mp4` | 1.72s | silent |
| Ablation control | `evaluation-files/test-b/curry/out/burst/burst-control.mp4` | 1.72s | silent |

The current cut is silent, so the triage ranks the **reference's** aspects, not
how well the current cut performs each one. Ranking the reference avoids scoring
"music sync" as missing from a silent stand-in.

The generator's `generator-A.mp4` / `generator-B.mp4` are **not** used here.
They are for the later asset-swap review, not this decision.

---

## Triage protocol (5–8 participants)

One participant at a time, no discussion, no priming about which aspect the team
expects to win. The facilitator does not say "burst" or "flip" before the form.

1. Watch `reference-full.mp4` once, full screen, with audio.
2. Watch `current-cut.mp4` once (silent).
3. Without rewatching, rank the five aspects of the **reference** from **1
   (most defining)** to **5 (least defining)**. Use each number once.
   - burst / flips
   - camera motion
   - page variety
   - type quality
   - music sync
4. Optional: rate how close the current cut is to the reference overall
   (1 = not close, 7 = very close).
5. Free text: what reads as "not the reference" first?

Participants may rewatch only if they have not started ranking. Do not show the
ablation clips during triage.

Form: `responses-template.csv` (copy per cohort, one row per participant).

---

## Pre-registered aggregation (before any responses)

- n = 5–8 valid forms. Invalid = a rank list that is not a permutation of 1–5;
  re-ask only that item.
- A participant counts burst as top-two when `rank_burst` is 1 or 2.
- **Triage PASS** when at least half of participants rank burst top-two:
  `top2_count / n >= 0.5` (3/5, 3/6, 4/7, 4/8).
- The mean and median ranks of all five aspects are reported. They do not
  override the top-two count.
- **FAIL → cap at plate-bake.** No more burst work and no ablation. This is the
  stop rule, not a discussion point.
- **PASS → run the ablation below.**

Why half and not "the aggregate winner": with 5–8 people, a mean-rank winner can
be produced by one extreme form. Counting each person's top-two is the
conservative reading of "burst is top two".

---

## Ablation protocol (only after triage PASS)

- 8 raters, fresh where possible. Triage participants may rate only if fewer
  than 8 fresh people are available; record which.
- Show `ablation-reference-burst.mp4` first, once.
- Show A and B in randomized order (the key is `ablation-key.json`, kept by the
  facilitator and not shown to raters).
- Forced choice: "Which is closer to the reference?" No ties, no "both".
- The two clips are the same 31-frame window, 18fps, 1024×576, silent. Control
  is 0.25s opacity fade-ups; measured is the plate-baked flip/strobe edit.
- **PASS: measured chosen ≥ 7/8.** One-sided binomial
  `P(X ≥ 7 | p = 0.5, n = 8) = 9/256 = 0.0352`.
- Any rerun needs a new pre-registration and fresh raters. Do not add raters
  until the count passes.

Form: `ablation-template.csv`.

---

## Files

| File | Purpose |
|---|---|
| `triage/make_kit.py` | copies the reference/cut, extracts the reference burst, randomizes A/B, writes the key + manifest |
| `triage/score_triage.py` | validates forms, applies the top-two rule and the ≥7/8 ablation rule, writes JSON |
| `triage/responses-template.csv` | triage form (8 rows) |
| `triage/ablation-template.csv` | ablation form (8 rows) |

Build the local kit:

```sh
python3 evaluation-files/test-b/b2/triage/make_kit.py --seed 0
```

Score triage responses:

```sh
python3 evaluation-files/test-b/b2/triage/score_triage.py triage \
  --responses evaluation-files/test-b/b2/out/triage-kit/responses.csv \
  --out evaluation-files/test-b/b2/out/triage-kit/triage-report.json
```

Score ablation responses (only after triage PASS):

```sh
python3 evaluation-files/test-b/b2/triage/score_triage.py ablation \
  --responses evaluation-files/test-b/b2/out/triage-kit/ablation.csv \
  --key evaluation-files/test-b/b2/out/triage-kit/ablation-key.json \
  --out evaluation-files/test-b/b2/out/triage-kit/ablation-report.json
```

---

## Results

| Stage | Result | Evidence |
|---|---|---|
| Triage (5–8) | **not collected** | — |
| Burst top-two | **not measured** | — |
| Ablation (8) | **not run** (gated on triage) | — |

When real forms exist, record the exact n, the per-aspect mean/median ranks, the
top-two count, the ablation wins and p-value. Do not report a predicted result.
