# B2 human triage — burst investment decision

**Status: NOT STARTED.** No participant responses have been collected. The
results table is empty on purpose; do not fill it with estimates.

**Amendment 1 (2026-11-22, before the first rater).** This supersedes the initial
protocol committed at `8dab7e58`. No responses existed when this amendment was
written, so no rule is being changed after seeing data. Changes:

- the pass rule is now a full mean-rank test with a margin, not a top-two count;
- the reference is trimmed to f1–f310 and muted; music sync is not rated;
- four rated aspects plus an optional write-in;
- the cohort is naive, the aspect order is randomized per rater, and prior
  exposure is recorded;
- the ablation adds a shuffled-timing control and pre-registers two comparisons;
- the f142 plate strip and the known confounds are part of the kit.

The original protocol is in git at `8dab7e58`. The amendment is committed before
the first rater.

**Amendment 2 (2026-11-23, measurement safeguard).** Gate bug found during Phase
1 Gate 1b: `phase1_gate.py` originally read render source time as
`timeline_position − clip_start`, which misreported the curry-hero-v2 render as
replaying the same clip at ~0s every slot. The render actually uses diverse
source inPoints (21.1s–70.5s) read from `inPoint` in curry-project-v2.json.
Fix: always read `inPoint` from the project JSON, never derive source time from
timeline position. This silent measurement bug is the class of error that
produces "passed metrics, rejected render" — treat any gate number that
surprises you as suspect until the sensor is re-verified.

**Amendment 3 (2026-11-23, density cap).** Phase 3 orphan suppression originally
required only that each render cut be anchored to a reference cut within
±anchor_tolerance_s. That let N render cuts anchor to a single reference cut —
the manufactured-burst failure mode (Layer 3's 14.167–14.5s cluster: 4 render
cuts on 1 reference cut). Fix: add K-per-anchor density cap. K = number of
reference cuts within ±anchor_tolerance_s of that reference cut's own timestamp
(min 1). At most K render cuts may anchor to any single reference cut; greedy
by closest offset wins the K slots. Excess anchors are dropped, never
reclassified. If the gate passes but the eye still rejects, the gate is wrong.

---

## The question

> Is the burst/flip one of the two defining aspects of the reference?

If it is not, the burst is capped at plate-bake and the ablation is not run.
If it is, the paired blind ablation decides whether the measured burst is
actually closer to the reference than a generic fade-up, and whether the
measured timing is worth having.

The triage is a **gap audit**, not a matched-length similarity test. The current
cut is the old 9 s fade-up concat, not the generated 18 fps timeline. The
reference is 17.2 s. The burst will rank high partly because it is missing
entirely from the current cut. Say that in the debrief; do not present the
triage as a like-for-like quality comparison.

---

## Stimuli

All files are local and private. `make_kit.py` writes them into
`evaluation-files/test-b/b2/out/triage-kit/` (gitignored) under neutral names.

| Role | File | Source | Duration | Audio |
|---|---|---|---|---|
| Triage reference | `reference-trimmed.mp4` | reference f1–f310 | 17.222 s | muted |
| Current cut | `current-cut.mp4` | `curry-cut.mp4` | 9.000 s | silent |
| Ablation reference | `reference-burst.mp4` | reference f116–146 | 1.722 s | silent |
| Measured burst | `clip-measured.mp4` | `burst-measured.mp4` | 1.722 s | silent |
| Fade-up control | `clip-fadeup.mp4` | `burst-control.mp4` | 1.722 s | silent |
| Shuffled-timing control | `clip-shuffled.mp4` | built from the measured frames | 1.722 s | silent |

The reference is trimmed at f310, before the platform black hold / TikTok card
from about f325, and includes the edit ending at f303–305. Both triage videos are
muted: audio and music sync are **not rated** in this run. If audio is to be
tested, that is a separate pre-registered run with the same track on both sides.

### Shuffled-timing control (pre-registered)

Within the 31-frame burst (f116–146, 0-based offsets 0–30), the four measured
plates sit at offsets **0, 15, 17, 26**. The shuffled control keeps the same four
plate images, the same count and the same one-frame density, but moves them to
offsets **4, 9, 20, 25**. The original plate positions are replaced by the normal
return frame at offset 1 (f117). Everything else, including the black blank at
offset 28 and the final cut at offset 30, is unchanged.

This is the only control that tests the **extracted timing**. The fade-up control
tests whether the burst matters at all. Both are needed.

---

## Triage protocol (6–8 naive participants)

Recruit 6–8 people who:

- do not work on KOVE and have not discussed this analysis;
- have not been told what a "flip" is and have not been primed about the burst;
- have not seen the reference before. Record the answer; the primary cohort is
  `seen_reference_before = no`. Forms with prior exposure are reported
  separately and do not count toward the 6–8.

One participant at a time, no discussion. The facilitator does not say "burst"
or "flip" before the form. The form uses the plain label "rapid flashes /
strobing."

1. Watch `reference-trimmed.mp4` once, full screen, muted.
2. Watch `current-cut.mp4` once (silent).
3. Without rewatching, rank the **reference's** four aspects from **1 (most
   defining)** to **4 (least defining)**. Use each number once.
   - rapid flashes / strobing
   - camera motion
   - page variety
   - type quality
4. Optional: write in anything else that defines the reference more than the
   four listed aspects. The write-in is reported qualitatively and does not
   change the primary ranking.
5. Optional: rate how close the current cut is to the reference overall
   (1 = not close, 7 = very close).
6. Record `knows_kove` and `seen_reference_before`.

The four rank columns are presented in a different random order for each
participant (`make_kit.py` writes one form per rater and records
`presentation_order`). Participants may rewatch only before they start ranking.
Do not show the ablation clips during triage. Do not show `ablation-key.json` to
anyone.

Forms: `triage-forms/P01.csv` … `P08.csv`.

---

## Pre-registered aggregation (before any responses)

- Valid form: `knows_kove = no`, `seen_reference_before = no`, a
  `presentation_order` that is a permutation of the four aspects, and ranks that
  are a permutation of 1–4.
- n = 6–8 valid forms. Fewer than 6 is underpowered; recruit more, do not lower
  the threshold.
- Let `burst_mean` be the mean rank of "rapid flashes / strobing."
- **Triage PASS** when both hold:
  1. `burst_mean <= 2.0` (the burst is, on average, first or second), and
  2. at least **two** of the other three aspects have a mean rank at least
     **0.5 worse** than the burst:
     `mean(other) >= burst_mean + 0.5`.
- The mean and median ranks of all four aspects, the top-two count and the
  write-ins are reported. They do not replace the two conditions above.
- The scorer also reports a one-sided exact p-value for the mean-rank condition
  under a uniform random ranking. It is descriptive: the gate is the two
  conditions, not the p-value.
- **FAIL → cap at plate-bake.** No more burst work and no ablation. This is the
  stop rule, not a discussion point.
- **PASS → run the ablation below.**

**Power, stated plainly:** with 6–8 raters this design only detects a large,
consistent preference. A failure is not proof that the burst is unimportant; it
is a stop signal for this line of work. Do not add raters to chase a pass. A
rerun needs a new pre-registration and fresh raters.

Why this rule: a top-two count lets a null pass about a third of the time at
n=5–8. Requiring the burst to be first or second **and** clearly ahead of two
other aspects makes a false positive much harder, while still allowing a real,
large preference to pass.

---

## Ablation protocol (only after triage PASS)

- 8 valid naive raters. Use fresh raters where possible. Triage participants may
  rate only if fewer than 8 fresh people are available; record which.
- Show `reference-burst.mp4` once. Allow replay. The reference is the 1.72 s
  burst clip, not the full video.
- Each rater makes **two** forced choices, with replay allowed:
  1. **Measured vs fade-up** — does the burst matter at all?
  2. **Measured vs shuffled** — does the extracted timing matter?
- The order of the two questions and the A/B side of the measured clip are
  randomized independently per rater by `make_kit.py`. The key is
  `ablation-key.json`, facilitator-only.
- No ties, no "both."
- **PASS: measured wins at least 7 of 8 in BOTH comparisons.**
  - `burst_vs_fadeup` ≥ 7/8: the burst clears a generic fade-up.
  - `timing_vs_shuffled` ≥ 7/8: the measured instants beat the same plates at
    wrong instants. **Only this comparison tests the extractor.**
- Decision tree:
  - Both pass → burst and measured timing validated.
  - `burst_vs_fadeup` passes but `timing_vs_shuffled` fails → the burst is a real
    visual device, but the extracted timing is not demonstrated. Keep a generic
    plate-bake burst; stop DNA timing work.
  - `burst_vs_fadeup` fails → the burst does not clear the fade-up control. Cap
    at plate-bake and stop.
- One-sided binomial threshold per comparison:
  `P(X ≥ 7 | p = 0.5, n = 8) = 9/256 = 0.0352`. Both comparisons are required;
  report both p-values, do not present a single comparison as the extractor
  result.
- Any rerun needs a new pre-registration and fresh raters.

### Known confounds

- **Static burst shot.** The generator's burst shot is static for 136 frames.
  The reference page is moving (same-asset frame differences of 10–14), and
  raters will notice it. The ablation tests the burst timing, not overall motion.
  Do not fix this after seeing the result.
- **f142 plate.** The f142 flip is visibly weaker: strip SSIM 0.664, luma std
  58.8 → 37.0. The standard-deviation-matching affine was not adopted (MAE
  25.04 px, still under the 33.13 px bar). The kit includes
  `f142-flip-strip.png`; use it in the debrief, not as a pre-ranking prime.
- **Length.** The reference is 17.2 s and the current cut is 9.0 s. This is a gap
  audit, not a matched-length comparison.

---

## Files

| File | Purpose |
|---|---|
| `triage/make_kit.py` | trims/mutes the reference, builds the shuffled control, writes per-rater forms and the ablation key |
| `triage/score_triage.py` | validates forms, applies the mean-rank rule and the two ablation comparisons, writes JSON |
| `triage/responses-template.csv` | blank triage form, four-aspect format |
| `triage/ablation-template.csv` | blank ablation form, two comparisons |
| `out/triage-kit/triage-forms/` | one randomized form per triage participant (gitignored) |
| `out/triage-kit/ablation-forms/` | one randomized form per ablation rater (gitignored) |
| `out/triage-kit/ablation-raters/R01/` … | per-rater A/B clips (gitignored) |
| `out/triage-kit/ablation-key.json` | facilitator-only role/side mapping (gitignored) |
| `out/triage-kit/f142-flip-strip.png` | f142 plate evidence for debrief (gitignored) |

Build the local kit:

```sh
python3 evaluation-files/test-b/b2/triage/make_kit.py --seed 0 --clean
```

Score triage responses:

```sh
python3 evaluation-files/test-b/b2/triage/score_triage.py triage \
  --responses-dir evaluation-files/test-b/b2/out/triage-kit/triage-forms \
  --out evaluation-files/test-b/b2/out/triage-kit/triage-report.json
```

Score ablation responses (only after triage PASS):

```sh
python3 evaluation-files/test-b/b2/triage/score_triage.py ablation \
  --responses-dir evaluation-files/test-b/b2/out/triage-kit/ablation-forms \
  --key evaluation-files/test-b/b2/out/triage-kit/ablation-key.json \
  --out evaluation-files/test-b/b2/out/triage-kit/ablation-report.json
```

---

## Results

| Stage | Result | Evidence |
|---|---|---|
| Triage (6–8) | **not collected** | — |
| Burst mean rank / margin | **not measured** | — |
| Ablation (8) | **not run** (gated on triage) | — |

When real forms exist, record the exact n, the per-aspect mean/median ranks, the
top-two count, the two ablation win counts, both p-values and the write-ins. Do
not report a predicted result.
