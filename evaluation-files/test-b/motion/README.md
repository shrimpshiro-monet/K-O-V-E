# B2 motion — native-rate capture

The B2 pass before this one sampled the reference once per second and authored
motion by eye. This directory changes what the analyzer looks at: every decoded
frame, a measured curve, and a renderer that plays that curve.

Scope of this step: **one card entrance**, extracted and played back, with a
side-by-side strip. Camera pushes, page wipes, speed ramps, audio and the full
cut are not captured yet.

---

## What the reference actually does

Measured from `reference_videos_to_select/magazine edit, motion graphics.MP4`
(1024×576, 18fps, 437 frames, 24.28s, AAC audio).

`scan` decodes all 437 frames and diffs each against the previous one. The
near-identical frames are **not** authored stop-motion: they sit on a fixed
18-frame resampler lattice.

| Property | Measured |
|---|---|
| Frame rate | 18fps CFR (`r_frame_rate = avg_frame_rate = 18/1`) |
| Duration | 24.2778s, 437 frames |
| Near-duplicate threshold | 0.06 mean-abs diff |
| Lattice window | f157–f301 |
| Lattice slots / hits | 33 / 26 |
| Missing lattice slots | 168, 175, 182, 215, 218, 222, 258 |
| Repeat gaps | `4,7,4,3` per 18 frames (14 unique per 18; anomalies 15/18/11 from missing slots) |
| Phase spikes | `2,6,13,17` with counts 6/6/9/7 |
| Static opening / tail | f2–f9 / f319–f364 |
| Zero-diff transitions | 26 |
| Shot-boundary candidates | 25 |
| Classified events | 20 (15 cuts, 3 strobes, 1 flash, 1 blank) |
| Event rate in the burst | 10 picture changes in 0.87s |

Mean-abs diff alone cannot tell a hard cut from a one-frame flash. `scan` now
classifies every candidate with two tests:

- **Return ratio** — compare the incoming change `f-1 → f` with the return
  change `f-1 → next`, where `next` skips resampler duplicates. A cut persists
  (ratio ≈ 1); a flash returns (ratio < 0.5).
- **Blank frame** — a frame with luma std < 15 is a solid interstitial.

Runs of consecutive flash candidates become one strobe event, with the colour
of each frame reported from its measured mean luma (≥160 white, ≤50 black, else
dark). This reclassifies the old "25 cuts": f223/f224 are a white blank card,
f144/f145 belong to the 142–145 strobe, and f300 collapses at 30fps.

The earlier `holdFraction = 0.328` is an average over the static tail, the
opening hold and the lattice. It is not a cadence statistic and is not used.

The reference does **not** contain an independent eased card landing. Its cards
sit on a physical spread; the motion is camera pans/pushes, hard cuts, band/line
wipes and type reveals. The clean card-level entrance is the horizontal band
reveal at **f274–f282** (15.17–15.61s).

### The measured entrance

The band opens symmetrically about y≈287 (frame center is 288), from a 9px slit
to 352px — 61.1% of frame height — and decelerates into the hold:

| Sample | Frame | Time | Height | Fraction | DNA value |
|---|---|---|---|---|---|
| 0 | 274 | 15.1667s | 9px | 0.0156 | 0.0000 |
| 1 | 275 | 15.2222s | 42px | 0.0729 | 0.0962 |
| — | 276 | 15.2778s | 42px | 0.0729 | dropped (near-duplicate of 275, diff 0.0011) |
| 2 | 277 | 15.3333s | 128px | 0.2222 | 0.3469 |
| 3 | 278 | 15.3889s | 269px | 0.4670 | 0.7580 |
| 4 | 279 | 15.4444s | 299px | 0.5191 | 0.8455 |
| 5 | 280 | 15.5000s | 318px | 0.5521 | 0.9009 |
| 6 | 281 | 15.5556s | 334px | 0.5799 | 0.9476 |
| 7 | 282 | 15.6111s | 352px | 0.6111 | 1.0000 |

The DNA value column is normalized to the measured range (0 at f274, 1 at
f282); playback maps it onto a band that starts at `from = 0.0255` (the 9px slit
relative to the 352px final band), not at zero. Frame 276 is one of the
resampler-lattice slots; treating its repeated height as a hold is what produced
the withdrawn stage-2 verdict.

Frames 283–286 complete the wipe from 352px to the full 576px frame. That is the
wipe **finishing**, not the card landing, so it is excluded from the entrance
DNA. Fitting the full 274–286 window is worse: the best shape-valid family is
linear (RMSE 0.0871), and the lower-RMSE free bezier (0.0539) overshoots and is
rejected by the shape guard.

### The fit

The fitter drops near-duplicate frames, searches named easing families, a
**free** `outBack`, a **free** spring and a free cubic bezier, and reports both
BIC and leave-one-out (LOO) error. LOO is the honest generalization number: with
only 8 observations, the 4-parameter bezier fits the training points almost
exactly but does not predict a held-out point much better than the spring.

| Fit | Value |
|---|---|
| Family (by BIC) | cubic bezier |
| Control points | `x1=0.8862, y1=0.6276, x2=0.0, y2=0.6769` |
| Samples | 8 unique (frame 276 dropped) |
| RMSE | **0.00653** |
| BIC | −72.2 |
| LOO RMSE / max | 0.0977 / 0.2742 |
| Free spring | ζ=0.7259, ω=3.6905; RMSE 0.0600; LOO 0.0972 |
| BIC runner-up | spring −40.9 |
| Shape | monotonic; x(s) monotonic; lands on 1.0 without overshoot |
| Profile | `smooth` |

The spring has the marginally better LOO (0.0972 vs 0.0977) but its fitted end
is 1.0154, so it overshoots the measured full band. The bezier is selected by
BIC and is the only candidate that both fits and lands exactly on 1.0. The
`fit` block records `selectedBy: "bic"` and `looBestFamily: "spring"` rather
than hiding the disagreement.

`selftest` feeds synthetic ground-truth curves through the same fitter before
real data is trusted; all five families round-trip, and a curve with injected
holds keeps its raw samples. It also asserts the timebase: frame 1 → 0.0000s,
frame 274 → 15.1667s.

---

## Renderer mapping

The DNA channel is **visible height**. The reference does not scale a card: it
opens a full-width horizontal slit around a fixed centre (measured centre
fraction 0.4974, y≈286.5; frame center 288) and reveals a full-size print
through it. So the curve drives a **keyframed rectangular mask** on the
print/page layer, not uniform `scale`.

The renderer already has the primitive: `Mask` on `Project.masks`,
`Mask.keyframes`, and `MaskEngine.applyMask` are applied per clip by
`VideoEngine` (`drawClipFrameToContext`). `revealMask()` in
`packages/agent-runner/src/motion-dna.ts` bakes the fitted bezier at the render
rate: 15 linear keyframes at 30fps (14 render frames plus the measured end
between frames), or 9 at 18fps, where the measured end lands exactly on the last
render frame. It returns the `Mask` plus `bandPx` (start/end height in canvas
pixels). Mask paths are normalised 0..1 across the canvas; the renderer scales
them to the frame.

Playback (`packages/agent-runner/src/motion-dna.ts`):

- `fittedCardKeyframes` plays the fitted curve **continuously**. A bezier fit
  becomes two keyframes with the fit's control points, not one keyframe per
  source frame. Other families are baked at the render frame rate. It does not
  reproduce the 18fps resampler lattice.
- `steppedCardKeyframes` plays the raw observed samples, one keyframe each;
  sample times are the measured times (including the gap left by frame 276). It
  is kept for verification, not as the default path.
- The first source sample is a 2.6% slit, not a closed frame, so the DNA starts
  at `from = 0.0255` (the measured 9px relative to the 352px final band) and
  ends at `to = 1.0`. The renderer does not invent a fully closed frame.

The test project is 1024×576@30, 1.4s (42 frames). The print is full-frame and
the mask is attached to it. A second export with no card is the clean plate used
to measure the card back out of the render.

The masked render (gated test below) measures **silhouette and height**:

| Gate | Measured | Verdict |
|---|---|---|
| Height (vs DNA fit) | RMSE ~1px, max 2.2px at each render frame (gate ≤3 / ≤6) | pass (vs fit only) |
| Height (vs reference) | RMSE 14.51px all 9 frames / 7.07px excl. f276; maxAbs 38.7px at f276 | **fail** — structural; fit rises through f276's flat duplicate plateau |
| M4b: height at 18 fps | 9 frames at the reference instants (no 30fps offset), f276 excluded: RMSE **2.92px** / maxAbs **5.00px** at f281 (limits 10.6 / 21) | **pass** — corrected gate; M4 failure stays |
| Silhouette | 32 opened bands, widthFraction 1.000, fillFraction ~1.000, edges 0/WIDTH | pass (outline only) |
| Band | 9px → 352px over 0.4444s | matches measured |

A centred growing card would score widthFraction ~0.38, so M7 (silhouette) is
the discriminator that height alone could not provide. But silhouette tests the
band's outline only — it cannot detect a wrong image inside the band. The render
reveals `page-curry.png`, a plain cream stand-in, not the newspaper print seen
in the reference ("WORLD NEWS TODAY / LAMINE YAMAL 19"). See
`out/ref-vs-render-strip.png` for the side-by-side at all 9 timestamps.

---

## Verification

Gated test:

```sh
KOVE_TEST_B2_MOTION=1 pnpm --filter @kove-advanced/agent-runner test:run \
  src/test-b2-motion.tmp.test.ts
```

The test exports the masked print and a print-free plate, decodes both at 30fps,
then `diffband` measures the band per render frame against the plate. It gates
on interpolated-height RMSE ≤3px / max ≤6px **and** on silhouette
(widthFraction ≥0.98, fillFraction ≥0.9, edges at 0/WIDTH) for every opened
band.

```sh
venv=packages/python-engine/.venv/bin/python
python=evaluation-files/test-b/motion/analyze_reference.py

$venv $python diffband \
  --dir evaluation-files/test-b/motion/out/render/frames \
  --plate evaluation-files/test-b/motion/out/render/plate/0001.png \
  --end 42 --fps 30
```

The masked render compares against the **DNA fit at each render frame** (no
interpolation between render frames, which would alias the steep part of the
curve at 30fps), so the height number separates playback error from the fit's
own model error.

M4b repeats the reveal at 18fps, so render frame N is reference frame 274+(N−1),
and scores the non-duplicate reference samples in absolute pixels:

```sh
KOVE_TEST_B2_M4B=1 pnpm --filter @kove-advanced/agent-runner test:run \
  src/test-b2-m4b.tmp.test.ts
```

The run writes `gate-reports/m4b.json` with git HEAD, gate-file SHA-256, and the
per-frame reference/render/error rows.

### Curry cut

`scan --dna` ports the classified events onto the Curry project's 30fps grid
and writes `dna/curry-cuts.json`:

```sh
$venv $python scan --dna evaluation-files/test-b/motion/dna/curry-cuts.json
KOVE_TEST_B2_CURRY=1 pnpm --filter @kove-advanced/agent-runner test:run \
  src/test-b2-curry.tmp.test.ts
```

The test builds one 9s project from the DNA — three acts on shared tracks, hard
cuts on the measured frames, solid flash clips on a track above the type — and
measures its own render with ffmpeg `signalstats`. Current pass:

| Gate | Measured |
|---|---|
| Acts | curry f1–94, thirty f95–189, four f190–270 |
| Realised cuts | 14 of 15; f300 dropped (collapses under 30fps) |
| Hard edits | YDIF 52–101 at every cut, <12 on the following frame |
| Burst 3.10–3.98s | 10 picture changes (11.36/s) |
| Flashes | 11 frames, measured white/black/dark |
| Unplanned edits | none (no YDIF spike outside an event frame) |

The old verification table is **withdrawn** and retained only as history:

| Measure (old run) | RMSE | Max | Mean | Status |
|---|---|---|---|---|
| Render vs DNA playback (20 `hold` keyframes) | 0.0034 | 0.0052 | 0.0030 | withdrawn: reproduced the old 9-sample DNA |
| Render vs reference (end-to-end) | 0.0214 | 0.0431 | 0.0153 | withdrawn: thresholds set after the fit error was known |
| Fit model vs measured samples | 0.0215 | 0.0472 | — | superseded: 8 unique samples, RMSE 0.00653 |

The old verification table is **withdrawn** and retained only as history:

| Measure (old run) | RMSE | Max | Mean | Status |
|---|---|---|---|---|
| Render vs DNA playback (20 `hold` keyframes) | 0.0034 | 0.0052 | 0.0030 | withdrawn: reproduced the old 9-sample DNA |
| Render vs reference (end-to-end) | 0.0214 | 0.0431 | 0.0153 | withdrawn: thresholds set after the fit error was known |
| Fit model vs measured samples | 0.0215 | 0.0472 | — | superseded: 8 unique samples, RMSE 0.00653 |

The old end-to-end comparison also failed at the duplicate plateau: the
reference is flat at 275/276 (0.1193, 0.1193) while the growing-card render went
0.0762 → 0.1563. That is why M6 was not a pass. The masked re-run (above)
judges both height **and** silhouette and passes both.

Artifacts (gitignored, in `out/`):

- `scan.json` — 437-frame diff series, near-duplicate list, lattice report,
  classified cut/flash events and cut rhythm.
- `band.json` — per-frame band top/bottom/height for f274–282, with timebase.
- `camera-identity.json` — frames 1–9 homography vs identity.
- `band-strip.png` — the measured band with its detected top/bottom drawn on
  each source frame.
- `band-fit.png` — measured samples vs the fitted bezier.
- `render-band.json` — per-frame measured band of the masked render (30fps,
  with xLeft/xRight/widthFraction/fillFraction).
- `m4b/` — 18fps M4b print + plate, decoded frames, and `m4b-band.json`.
- `gate-reports/generator.json` (committed) — G1–G4 on the 18fps generator.
- `gate-reports/m4b.json` (committed) — M4b at the reference instants.
- `motion-test.mp4` / `motion-plate.mp4` — the masked render and its clean
  plate; `out/render/frames` and `out/render/plate` hold the decoded frames.
- `motion-strip.png` / `motion-curves.png` / `roundtrip.json` — old render
  artifacts, superseded by the masked render.

---

## Commands

```sh
venv=packages/python-engine/.venv/bin/python
tool=evaluation-files/test-b/motion/analyze_reference.py

# decode every frame, find near-dups, lattice and classified cut events
$venv $tool scan --force

# prove the camera is static before trusting any camera curve
$venv $tool camera-identity --start 1 --end 9

# measure the band on the 8-frame entrance
$venv $tool band --start 274 --end 282

# fitter self-test, then fit -> dna/band-reveal.json
# (fit drops scan.json near-duplicates inside the band automatically)
$venv $tool selftest
$venv $tool fit

# render (gated), then measure and compare
KOVE_TEST_B2_MOTION=1 pnpm --filter @kove-advanced/agent-runner test:run \
  src/test-b2-motion.tmp.test.ts
$venv $tool diffband --dir evaluation-files/test-b/motion/out/render/frames \
  --plate evaluation-files/test-b/motion/out/render/plate/0001.png --end 42 --fps 30
$venv $tool compare
```

---

## What was rejected

- **The 275/276 "hold":** frame 276 is a near-duplicate on the 18-frame
  resampler lattice (diff 0.0011), not an authored step. Treating it as cadence
  is what overstated the old stage-2 result.
- **The magazine profile's camera curve:** frames 1–9 are pixel-identical and a
  homography is identity, but the profile reports translations up to
  (−15.0,−19.0)px. Not used until the profile generator is fixed and re-run.
- **High-diff burst 115–145 (6.39–8.06s):** a flash/zoom montage, not a clean
  entrance. Not usable as a card landing.
- **Frames 283–286:** the wipe completing to full frame. Including them makes
  the fit worse and mixes two shapes.
- **Homography on 235–257 (`TEXAN`):** inliers fell to ~40% and scale bounced;
  motion blur and the non-planar magazine break the planar model. Not used.
- **Pull-back at 11.72–12.33s:** stable homography, but linear (scale
  1.0→0.909), not an entrance. Left for the camera-move DNA, not this curve.

## Next

**2026-11-22 status:** flip gate **PASS** through the export path. Route B (hard
flip plate: clip `invert(1)` + brightness + contrast at opacity 1) renders
12.34 / 8.41 / 22.87 px against bars 18.49 / 13.03 / 33.13. Route C
(invert-blend + levels) is equivalent at 12.28 / 8.40 / 22.85. Route A proved
clip-level `difference` is ignored by `renderFrame` (it matches source-over,
not the difference prediction). **No engine change.** f142 remains the weakest
site (strip SSIM 0.664, luma std 58.8→37.0); a std-matching affine would score
25.04px, still under the 33.13px bar, but was not adopted. Event unit is 15
events / 18 kinds / 24 source frames; burst f116–146 is 4 events / 5 kinds / 10
source frames. The extractor is **not validated** (13/15 family, 11/15 strict;
hand-labelled). The DNA-driven 18fps generator passes G1–G4
(`gate-reports/generator.json`) and M4b passes at RMSE 2.92px / max 5.00px
(`gate-reports/m4b.json`). M4 still fails; stage 2 remains NOT PASSED. Invert is
now rendered at full strength in `packages/agent/src/eval/effect-goldens.test.ts`
(35.98% of pixels changed).

1. **Human triage, then ablation.** Put the reference, the current Curry cut and
   the generated 18fps timeline in front of 5–8 people; rank burst/flip, camera
   motion, page variety, type quality and music sync. Only if the burst ranks
   top two, run the 8-rater ablation ("which is closer to the reference", ≥7/8,
   p≈0.035). Otherwise cap at plate-bake and stop. B5 uses the same raters.
   Kit: `evaluation-files/test-b/b2/TRIAGE.md` and `triage/`; no responses
   collected yet.
2. ✅ **Masked band reveal + generator — gates pass, content open.** Keyframed
   rectangular mask on the print layer, 30fps structure test and 18fps M4b. M4b
   scores RMSE 2.92px / maxAbs 5.00px against the reference samples (f276
   excluded), silhouette stays full-width. M4's failure (14.51px all 9 / 38.7px
   at f276) is kept permanently and is not edited by M4b. The render still
   reveals `page-curry.png`, a cream stand-in, not the newspaper print; the
   generator's burst shot is static for 136 frames. Both are content limits for
   triage, not gate failures.
3. Camera-move DNA, but only after the camera estimator passes an identity
   test on a known-static range (frames 1–9 already pass: max|t|=0.000px).
4. Page wipes, speed ramps, audio, then the full cut.

## Copyright

The reference photos and text belong to the reference creator; this is a private
capability test. The Curry photos/videos used by the render test are third-party
material: **private capability test only** until rights are confirmed. The test
render is silent; an owned music bed is required before public release.
