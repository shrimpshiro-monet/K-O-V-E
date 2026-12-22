# Task 5.2 — Director Input Evidence

**Source:** `packages/agent/src/registry.ts` (plan_edit handler), `packages/agent/src/eval/baseline.ts` (runBaselineCase), `packages/agent/src/eval/frames.ts` (sampleFootageAnalysis)

## What the Director Actually Received

### Showcase Run (5.1, 3rd attempt — PASSED)

| Input | Value | Source |
|-------|-------|--------|
| Prompt | `"Cut a 10-second clip from this sports footage. Simple cuts only, no transitions, no effects."` | `showcase.test.ts` line 60-62 |
| genreId | **NOT passed** (undefined) | `runBaselineCase` called without `genreId` |
| Segment map | Trusted analysis from `analysis/sport-01/analysis.json` | `recordExtractionOutcome` → `turnContext` |
| Creative brief override | None | `creativeDecisionOverride` not set |
| Creative brief overrides | None | `creativeBriefOverrides` not set |
| Creative decision override | None | Not set |
| Creative planning | OFF (`setPlanEditCreativeEnabled(false)`) | `showcase.test.ts` line 70 |
| Ranking | ON (`setPlanEditRankingEnabled(true)`) | `showcase.test.ts` line 71 |
| Director mode | Legacy ranking pass only | `_planEditCreativeEnabled=false` → skips creative decision stage, goes to `_planEditRankingEnabled` path |
| Provider | NVIDIA NIM (`nvidia/nemotron-3.5-super-vl-120b-a12b`) | `selectPilotModel("nim")` |
| Temperature | 0 | `PINNED_SAMPLING` |
| Seed | 1234 | `PINNED_SAMPLING` |
| Max output tokens | 8192 | `DIRECTOR_PLAN_MAX_TOKENS` |

### Genre-Driven Plan Run (4A preflight, arm B — FAILED)

| Input | Value | Source |
|-------|-------|--------|
| Prompt | `"sports-montage"` (corpus genre prompt text) | `projects.json` sport-01 genre prompt |
| genreId | `"sports-highlight"` | Mapped from corpus label |
| Segment map | Same trusted analysis (`analysis/sport-01/analysis.json`) | Same as showcase |
| Creative planning | ON | `_planEditCreativeEnabled=true` (default) |
| Creative decision override | None | Not set |
| Provider | NVIDIA NIM (`nvidia/nemotron-3.5-super-vl-120b-a12b`) | `selectPilotModel("nim")` |
| Temperature | 0 | `PINNED_SAMPLING` |
| Seed | 1234 | `PINNED_SAMPLING` |
| Max output tokens | 8192 | `DIRECTOR_CREATIVE_MAX_TOKENS` |

## Segment Map Provided to Director

The `analysis/sport-01/analysis.json` contains a SegmentMap with 28 contiguous segments covering 72.8 seconds of source footage:

| Segment | Start | End | Scene Type | Motion | Dialogue | Visual Content |
|---------|-------|-----|------------|--------|----------|----------------|
| scene-1 | 0.0 | 6.7 | action | high | false | "High Quality Steph Curry Clips..." |
| scene-2 | 6.7 | 8.7 | action | high | false | "High Quality Steph Curry Clips..." |
| scene-3 | 8.7 | 10.3 | action | high | false | "High Quality Steph Curry Clips..." |
| ... | ... | ... | ... | ... | ... | ... |
| scene-28 | 70.1 | 72.8 | action | high | false | "High Quality Steph Curry Clips..." |

All 28 segments have:
- `sceneType: "action"`
- `motionLevel: "high"`
- `hasDialogue: false`
- `visualContent`: the media filename
- `confidence: 0.5`

**Critical observation:** All 28 segments have identical semantic labels (`action`/`high`/`false`/filename). The segment map does NOT differentiate between basketball action, reaction shots, crowd shots, or scoreboard views. Every segment is labeled identically.

## Frame Evidence Provided to Director

12 sampled frames were provided:

| Frame | Timestamp | SHA256 (first 12) | Resolution |
|-------|-----------|-------------------|------------|
| frame-01 | 3.03s | f25ae531... | 480x270 |
| frame-02 | 9.10s | ddd59833... | 480x270 |
| frame-03 | 15.17s | a08498f7... | 480x270 |
| frame-04 | 21.24s | f2b274a5... | 480x270 |
| frame-05 | 27.31s | bcfc7085... | 480x270 |
| frame-06 | 33.38s | e495ab03... | 480x270 |
| frame-07 | 39.45s | 1c72ea52... | 480x270 |
| frame-08 | 45.52s | 66c8aad6... | 480x270 |
| frame-09 | 51.59s | ab11d4d8... | 480x270 |
| frame-10 | 57.66s | 4e78636e... | 480x270 |
| frame-11 | 63.72s | a392ed2c... | 480x270 |
| frame-12 | 69.79s | afc05bf9... | 480x270 |

**Critical observations:**

1. **No actual image bytes were provided to the director in the plan_edit call.** The `DirectorFrameImage` objects contain `dataUrl` (base64-encoded JPEG), but we cannot verify from code alone whether these were actually serialized into the LLM request or just metadata. The `creativeUserContent` in `registry.ts` line 35002-35014 maps frames to `LoopUserBlock` image objects with `dataUrlToBase64(frame.dataUrl)`.

2. **Only 12 frames** across 72.8 seconds of footage — approximately 1 frame per 6 seconds. Many shots are not directly observed.

3. **No audio evidence** was provided to the director. No transcript, no beat timestamps, no audio analysis.

4. **No motion analysis** beyond the generic `motionLevel: "high"` on every segment.

## Director Input Summary Table

| Input | Showcase (simple) | Genre Plan (failed preflight) |
|-------|-------------------|-------------------------------|
| Prompt | "Cut a 10-second clip from this sports footage. Simple cuts only, no transitions, no effects." | "sports-montage" (corpus genre text) |
| genreId | undefined | "sports-highlight" |
| Segment map | Trusted analysis (28 segments, all identical labels) | Same trusted analysis |
| Frames | 12 sampled frames (480x270) | Same 12 frames |
| Creative planning | OFF | ON |
| Ranking | ON | ON (moment ranking pass) |
| Brief overrides | None | None |
| Decision override | None | None |
| Provider | NVIDIA NIM nemotron-3.5-super-vl-120b-a12b | Same |
| Temperature | 0 | Same |
| Seed | 1234 | Same |
| Max tokens | 8192 | Same |
| Audio evidence | None | None |
| Transcript | None | None |

## Input Evidence Gaps

1. **No production evidence that image bytes reached the model.** The code path (`directorFrameImages.map(...dataUrlToBase64(frame.dataUrl))`) suggests images are included, but no raw provider request/response was retained to verify.

2. **All segments have identical semantic labels.** The director cannot distinguish between a Curry close-up, a wide court shot, a crowd reaction, or a ball-in-flight moment from the segment map alone.

3. **Only 12 frames for 72.8 seconds** means ~6 seconds between frames. Many potential shots (a 1.5-second reaction, a 0.5-second ball release) fall between sampled frames.

4. **No audio evidence.** The director cannot know if there's crowd noise, commentary, music, or silence at any timestamp.
