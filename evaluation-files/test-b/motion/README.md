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
| Repeat gaps | `4,3,4,7` per 18 frames (14 unique per 18) |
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

The DNA channel is **visible height**. The current render maps it to uniform
`scale.x` and `scale.y` on a centered card. That is a height proxy, not the
reference's full-width slit: the band's center (y≈287) matches the frame center
(288), so the centerline is right, but the silhouette is a growing card.

The renderer already has the primitive needed for the real shape: `Mask` on
`Project.masks`, `Mask.keyframes`, and `MaskEngine.applyMask` are applied per
clip by `VideoEngine` (`drawClipFrameToContext`). A rectangular mask spanning
the frame with its height driven by the measured curve is the next step; it is
not wired into this test yet.

Playback (`packages/agent-runner/src/motion-dna.ts`):

- `fittedCardKeyframes` plays the fitted curve **continuously**. A bezier fit
  becomes two keyframes with the fit's control points (`easing: "bezier"`,
  `bezierHandles`), not one keyframe per source frame. Other families are baked
  at the render frame rate. It does not reproduce the 18fps resampler lattice.
- `steppedCardKeyframes` plays the raw observed samples, one keyframe each;
  sample times are the measured times (including the gap left by frame 276). It
  is kept for verification, not as the default path.
- The first source sample is a 2.6% slit, not a closed frame, so the DNA starts
  at `from = 0.0255` (the measured 9px relative to the 352px final band) and
  ends at `to = 1.0`. The renderer does not invent a fully closed frame.

The test project is 1024×576@30, 1.4s (42 frames), card 384px wide, full card
height 512px. A second export with no card is the clean plate used to measure
the card back out.

---

## Verification

Gated test:

```sh
KOVE_TEST_B2_MOTION=1 pnpm --filter @kove-advanced/agent-runner test:run \
  src/test-b2-motion.tmp.test.ts
```

Then measure the render against the clean plate and compare:

```sh
python=evaluation-files/test-b/motion/analyze_reference.py
venv=packages/python-engine/.venv/bin/python

$venv $python diffband \
  --dir evaluation-files/test-b/motion/out/render/frames \
  --plate evaluation-files/test-b/motion/out/render/plate/0001.png \
  --end 42 --fps 30

$venv $python compare
```

`compare` aligns each 18fps sample to the first 30fps render frame that has
adopted it (`ceil(i * 30 / 18) + 1`), normalizes both curves by their final
height, and scores the render **against the reference** and **against the DNA
playback curve**. The second number separates playback error from the fit's own
model error.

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

The old end-to-end comparison also failed at the duplicate plateau: the
reference is flat at 275/276 (0.1193, 0.1193) while the render went
0.0762 → 0.1563. That is why M6 is not a pass. A new render is required after
the mask is wired; it must be judged on both height **and** silhouette.

Artifacts (gitignored, in `out/`):

- `scan.json` — 437-frame diff series, near-duplicate list, lattice report,
  classified cut/flash events and cut rhythm.
- `band.json` — per-frame band top/bottom/height for f274–282, with timebase.
- `camera-identity.json` — frames 1–9 homography vs identity.
- `band-strip.png` — the measured band with its detected top/bottom drawn on
  each source frame.
- `band-fit.png` — measured samples vs the fitted bezier.
- `motion-strip.png` / `motion-curves.png` / `roundtrip.json` — old render
  artifacts, pending the masked re-run.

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

1. **Masked band reveal** — add a keyframed rectangular mask on the card/page
   layer to the B2 motion project, render it, and gate on silhouette + height
   against the reference strip.
2. Camera-move DNA, but only after the camera estimator passes an identity
   test on a known-static range.
3. Page wipes, speed ramps, audio, then the full cut.

## Copyright

The reference photos and text belong to the reference creator; this is a private
capability test. The Curry photos/videos used by the render test are third-party
material: **private capability test only** until rights are confirmed. The test
render is silent; an owned music bed is required before public release.
