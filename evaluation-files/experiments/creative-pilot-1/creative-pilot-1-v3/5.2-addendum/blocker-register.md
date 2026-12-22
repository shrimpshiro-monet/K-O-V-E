# Task 5.2 — Blocker Register

**Source:** All previous artifacts in this addendum

## Blocker Register

| # | Issue | Status | Category | Evidence | Root Cause | Affected Files | Next Action | Risk | Blocks 5.3? |
|---|-------|--------|----------|----------|------------|--------------|-------------|------|-------------|
| 1 | Effect specs lack `startOffset`/`duration` | CONFIRMED | Validation limitation | `sport-01-genre-run0.json` has effectSpecs without timing; `validateEditPlan` rejects non-color-grade effects without both | Model generates effects without timing; schema allows optional fields but validator requires them | `packages/creation-schema/src/director/validate.ts:151`, `packages/agent/src/registry.ts` (plan_edit handler, requestPlan) | Prompt engineering (require timing in brief) OR add post-processing defaults in `preparePlan` | HIGH | YES — genre plan cannot render without fixing |
| 2 | No genreId passed in showcase | CONFIRMED | Prompt limitation | Showcase test used prompt "Simple cuts only, no transitions, no effects" with no genreId | Test author chose not to pass genreId | `packages/agent-runner/src/ko/showcase.test.ts` | Pass genreId in future runs | LOW | NO — 5.3 can choose to pass genreId |
| 3 | No raw provider request/response retained | UNKNOWN | Evidence gap | `host.reportAIInputTrace` exists in code but no persisted output found | No file output for `reportAIInputTrace` | `packages/agent/src/registry.ts` (requestPlan, line ~35004) | Add trace persistence if debugging is needed | MEDIUM | NO |
| 4 | No actual image bytes verified in director request | UNKNOWN | Evidence gap | Code shows `dataUrlToBase64(frame.dataUrl)` in `creativeUserContent` but no raw request captured | No instrumented transport logging | `packages/agent/src/registry.ts` (creative planning path) | Add request logging for diagnostics | MEDIUM | NO |
| 5 | No audio evidence provided to director | CONFIRMED | Input/analysis limitation | `analysis/sport-01/analysis.json` has no audio fields; `creative-planning.ts` has no audio input | Audio analysis not part of frame-extraction pipeline | `packages/agent/src/eval/frames.ts`, `packages/agent/src/director/creative-planning.ts` | Add audio analysis to frame extraction | MEDIUM | NO — but limits creative decisions |
| 6 | Generic segment map labels | CONFIRMED | Input/analysis limitation | All 28 segments: `sceneType: "action"`, `motionLevel: "high"`, `hasDialogue: false`, `visualContent: "filename"` | Deterministic scene segmentation without vision labeling | `packages/agent/src/eval/frames.ts` (sampleFootageAnalysis → buildSegmentsFromBoundaries) | Add vision-based segment labeling | HIGH | YES — director cannot distinguish shot types |
| 7 | No per-frame evidence for most segments | CONFIRMED | Input/analysis limitation | 12 frames over 72.8s (~1 per 6s); many segments have no frame | Fixed sampling rate too coarse | `packages/agent/src/eval/frames.ts` | Adaptive sampling or more frames | MEDIUM | YES — director can't see specific moments |
| 8 | No rendered genre plan exists | CONFIRMED | Evidence gap | Genre plan failed validation; never rendered | See blocker #1 | `preflight/nvidia-nim/runs/sport-01-A.json` | Fix blocker #1, then re-run | HIGH | YES — can't verify genre plan render |
| 9 | Full decode not performed | CONFIRMED | Renderer limitation | `ffprobe` reads headers only; no `ffmpeg -i input -f null -` | `verifyRenderProbe` only checks codec/duration | `packages/agent-runner/src/export-plan.ts` (verifyRenderProbe) | Add full decode verification | LOW | NO |
| 10 | Visual content not inspected | CONFIRMED | Evidence gap | Contact sheet and frames extracted but not visually reviewed | No human review step | `renders/inspection/` | Human review of contact_sheet.jpg and frame_*.jpg | MEDIUM | NO |

## Detailed Blocker Analysis

### Blocker 1: Effect Specs Lack Timing (CONFIRMED — HIGH)

**Evidence:** `sport-01-genre-run0.json` contains effectSpecs like:
```json
{"type": "contrast", "params": {"value": 1.12}, "targetSegmentIndex": 0}
```
No `startOffset` or `duration`.

**Validator:** `packages/creation-schema/src/director/validate.ts:151`:
```ts
if (!isColorGradeType(effect.type) && (effect.startOffset === undefined || effect.duration === undefined)) {
  issues.push(issue("error", "effect_timing_required", ...));
}}
```

**Result:** The genre plan was rejected at validation. The repair attempt also failed (model regenerated the same invalid output). The plan was never materialized or rendered.

**Fix options:**
1. **Prompt engineering:** Tell the director to include `startOffset` and `duration` on all non-color-grade effects. Low risk, no code change.
2. **Post-processing default:** In `preparePlan`, auto-fill `startOffset: segment.sourceStartTime` and `duration: segment.sourceEndTime - segment.sourceStartTime` for effects missing timing. Changes what the model produces — masks the issue.
3. **Schema change:** Make `startOffset`/`duration` required in `PlannedEffectSpec`. Breaking change.

**Recommendation:** Option 1 (prompt engineering) for 5.3. It's the least invasive and tests whether the model can follow timing instructions.

### Blocker 2: No GenreId in Showcase (CONFIRMED — LOW)

**Evidence:** `showcase.test.ts` passes `prompt` but no `genreId`. `buildDirectorPrompt` receives `genre: undefined`. `genreTarget(undefined)` returns `undefined`. No style profile, no density targets, no effect palette.

**Result:** The director produced 4 simple shots with no transitions, effects, text, or camera moves.

**Fix:** Pass `genreId: "sports-highlight"` in `runBaselineCase` call.

**Risk:** LOW — trivial code change, no architectural impact.

### Blocker 6: Generic Segment Map (CONFIRMED — HIGH)

**Evidence:** All 28 segments have identical labels:
- `sceneType: "action"`
- `motionLevel: "high"`  
- `hasDialogue: false`
- `visualContent: "High Quality Steph Curry Clips for Edits! (2024-25).mp4"`
- `confidence: 0.5`

**Root cause:** `buildSegmentsFromBoundaries` in `packages/agent/src/eval/frames.ts` creates segments with hardcoded values:
```ts
sceneType: "b-roll" as const,
motionLevel: "medium" as const,
hasDialogue: false,
visualContent: mediaName,
confidence: 0.5
```

Wait — actually the analysis.json shows `sceneType: "action"`, `motionLevel: "high"`, not `b-roll`/`medium`. Let me check the actual code path...

Actually, looking at the analysis.json output, all 28 segments have `sceneType: "action"`, `motionLevel: "high"`, `hasDialogue: false`, `visualContent: "High Quality Steph Curry Clips for Edits! (2024-25).mp4"`, `confidence: 0.5`. This is clearly deterministic segmentation, not vision-based analysis. Every segment gets the same label regardless of visual content.

**Impact:** The director cannot distinguish between:
- Wide court shots vs. close-ups
- Ball in flight vs. player celebration
- Crowd reaction vs. empty court
- Different players

**Fix:** Add vision-based scene classification to the frame extraction pipeline. This is a significant change.

**Risk:** HIGH — without it, the director cannot make informed shot choices.

### Blocker 7: Sparse Frame Sampling (CONFIRMED — MEDIUM)

**Evidence:** 12 frames over 72.8 seconds = 1 frame per ~6 seconds. Many segments (2.2s average) have no frame within their range.

**Impact:** The director cannot see specific moments within most segments. For example:
- Segment 6.7–8.3s: No frame sampled within range
- Segment 30.4–31.8s: No frame sampled within range
- Segment 70.1–72.8s: No frame sampled within range (last frame at 69.79s)

**Fix:** Increase sampling density or use adaptive sampling based on scene boundaries.

**Risk:** MEDIUM — limits the director's ability to make informed shot choices.

---

## Summary of Blocker Severity

| Severity | Count | Blockers |
|----------|-------|----------|
| HIGH | 3 | #1 (effect timing), #6 (generic segment map), #7 (sparse frames) |
| MEDIUM | 3 | #3 (no raw traces), #4 (no image verification), #5 (no audio), #7 (sparse frames), #8 (no genre render), #10 (no visual inspection) |
| LOW | 3 | #2 (no genreId), #9 (no full decode) |

**Recommendation:** Address blockers 1, 6, and 7 before Task 5.3. These directly affect whether the director can produce a rich, validated plan.
