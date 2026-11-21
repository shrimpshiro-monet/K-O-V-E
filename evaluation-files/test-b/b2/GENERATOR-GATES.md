# B2 Generator Gates — pre-registered

**Scope:** one timeline, not another per-scene project. Input is the frozen
`dna/burst-events-final.json` (schema `/4`) plus one page asset and one hero
asset. Output is a single 1024×576, **18 fps** project covering source frames
1–305. These G1–G4 are the generator gates; they are not the stage-1 geometry,
colour, structure and whole-frame gates in `PASS-CRITERIA.md`.

**Rule:** thresholds below are committed before the first generator render. A
gate may be fixed, never loosened after seeing that render. The generator source
is not edited between the two G2 asset runs.

---

## Timebase and schedule

| Property | Value |
|---|---|
| source fps | 18 (CFR, 437 frames) |
| output fps | 18 |
| edit window | source frames 1–305 inclusive |
| duration | 305 / 18 = 16.9444 s |
| schedule field | `events[].targetFrame` |
| default mapping | `targetFrame === sourceFrames[0]` |
| hold compression | none |

The reference's platform tail (black hold / TikTok card from about f325) is not
part of the edit. The burst starts at f116; `burstOffsetFrames` in the DNA keep
its internal instants relative to that start. Because the target is the source
edit window itself, no holds are compressed. If a shorter master is ever asked
for, only holds may be compressed, and the compression table is **authored**;
burst offsets stay fixed.

### Event instants used by G1

- plates: **116, 131, 133, 142** (116 dark, 131/133/142 inverted)
- returns: 117, 132, 134, 143
- blanks: **144** (black, held 144–145), **223** (light, held 223–224), **302** (black)
- cuts: **10, 146, 167, 180, 196, 225, 241, 257, 259, 299**
- exit: **303** white flash, **304–305** dark

The generator may add holds and choose what picture each shot opens on. It may
not move a measured instant.

---

## G1 — instants, ±0

Every plate, blank and cut above must land on that exact source-relative frame
in the rendered file. Measurement is on the 18 fps export, 1-based:

- plate: frame N luma drops below 60 and N−1 / N+1 are above 100;
- black blank: frame N luma below 20; light blank: above 200;
- cut: frame N `YDIF ≥ 20`, and N+1 `YDIF < 15` (a hold, not a fade);
- exit: 303 luma above 220, 304–305 below 45.

No unplanned `YDIF ≥ 20` frame is allowed. A single-frame plate that smears
across a neighbour fails, as does an event one frame early or late. The planned
set is the union of the table above: cuts, plates, their returns, every overlay
frame (144–145, 223–224, 302, 303, 304–305). A return such as 117 is a planned
event, not an unplanned difference.

---

## G2 — zero hand edits

Two asset sets, same generator source:

| Set | page | hero | palette |
|---|---|---|---|
| A | `general/photos/page-C.png` (warm grey / oxblood) | `general/photos/card-3.jpg` | warm grey |
| B | `curry/photos/page-curry.png` (cream / navy) | `curry/photos/card-1.jpg` | cream / navy |

The sets must have different page mean colour and different palette values.

- Generator source diff: **zero**. The run records a SHA-256 of
  `packages/agent-runner/src/burst-generator.ts` before and after both runs and
  refuses to run if that file differs from git HEAD.
- Plate luma, measured on the rendered file at 116/131/133/142 with the same
  ffmpeg gray decode as the flip gate:
  - mean **15–37**
  - std **38–59**
  - n = 4 plates, one reference. The range is descriptive of that reference,
    not a fitted tolerance.

The plate level stack is computed from the burst shot's own rendered composite,
not from a reference frame and not from a per-asset constant. The burst shot is
the page-inset spread (full-bleed page plus a 287×382 hero card); a flat page
alone has no structure left after inversion. The plate duplicates that shot's
two layers with `invert(1)` + brightness + contrast, so the level pair applies
to the same composite the viewer sees. The solver targets authored points inside
the box: **30/52** for the three inverted plates and **18/42** for f116, whose
DNA polarity stays `dark`. The reference frame at 116 is a channel inversion
with a darker stack; the label records its luma bucket, not a darkening
operation. Both targets, and the solver's modeled result, are recorded on every
plate plan. This is an authored treatment, applied by the generator, not a hand
edit.

---

## G3 — editability (E5-lite)

Change one DNA field: `bf06.targetFrame` 167 → 170 (+3). Nothing else changes.

- Both renders use 18 fps.
- Compare **pre-encode luma** with `MirrorCompositor.sample` at 256×144 for all
  305 frames: exact array equality. A real picture change at the cut is
  MAE ≈ 43; equality is exact, so no tolerance is involved.
- Only frames 167–169 may differ. Every other frame must be identical.
- At least one of 167–169 must differ.

### G3.1 — measurement correction (before the rerun, criterion unchanged)

The original G3 used `ffmpeg -f framehash` on the exported H.264 and required
hash equality. That premise is false for this export path: the encoder is not
bit-deterministic. Evidence from the first generator run:

- the same project exported twice differed at **f298** (1/305 frames);
- base vs retimed differed at **2, 167, 168, 169, 239, 241, 242**;
- outside 167–169 those differences are encoder noise: MAE 0.115–0.155, max 12
  gray levels; inside they are the real edit: MAE 43.9.

The renderer itself is deterministic: two builds of the same project (different
snapshot hashes, identical pixels) sample **bit-identically on every probed
frame**, and the retimed build differs only at 167–169. G3 therefore measures
upstream of the lossy encoder. The pass criterion is unchanged — only
167–169 may differ — and the decoded-hash result stays in the report as a
diagnostic, including the frames it flagged outside the change.

This is a boundary move, not a ripple: the outgoing shot holds three extra
frames, the incoming shot starts three frames later, and frame 170 onward is the
same picture.

---

## G4 — provenance

Every clip and every keyframe carries:

- `origin`: `measured` | `inferred` | `authored`
- `sourceEventId`: one of the 15 DNA event ids, or `opening`
- `targetOrigin`: `authored`

Coverage: all 15 DNA event ids appear at least once across the timeline. Plate
overlays must name `bf01` / `bf02` / `bf03`; the exit names `bf16`; the two
blank+cut transitions name `bf04` / `bf09`.

Clip provenance lives in `clip.metadata`. Keyframe provenance is carried on the
keyframe object. The renderer ignores both fields; the gate reads them.

---

## M4b — same 18 fps pass

M4b is the corrected stage-2 end-to-end band gate, run in the same pass because
it shares the generator's 18 fps timebase. It does not replace M4; the M4
failure stays in the log.

- Render the band reveal at 18 fps, 9 frames (source frames 274–282).
- Evaluate at the reference instants. f276 is a lattice duplicate and is
  excluded, not scored against a continuous curve.
- Allow ±0.5 reference frame (at 18 fps, exact frame).
- Pass: RMSE **≤ 10.6 px** and maxAbs **≤ 21 px** against the non-duplicate
  reference samples (`0.03 × 352` and `0.06 × 352`).

Reports: `evaluation-files/test-b/motion/gate-reports/generator.json` and
`gate-reports/m4b.json`, each with git HEAD, gate-file SHA-256, and dirty refusal.
