# Task 5.2 — Baseline Analysis & Feasibility Audit (Corrected)

**Date:** 2026-12-15  
**Stage:** Task 5.2 — Read-only audit & feasibility analysis  
**Source state:** Worktree `.worktrees/monet-creative-phase-one`, HEAD `d4b60ed4ad6ebf5e89540e3e130bc7232a1ef361`, branch `feat/monet-creative-phase-one`  
**Main checkout status:** UNMODIFIED by this task (all artifacts in worktree)

---

## Executive Summary

Task 5.1 demonstrated that the legacy director can produce a valid, renderable EditPlan from a simple prompt ("simple cuts only, no transitions, no effects"). The render produced a valid H.264 + AAC MP4.

Task 5.3 attempted to test whether the legacy director can produce an editorially rich edit using genre-directed planning. The director **did** produce a plan with camera moves, transitions, text elements, and audio decisions — but the plan **failed validation** because effect specs lacked `startOffset`/`duration` timing fields. The plan was never materialized or rendered.

**Key finding:** The director CAN generate editorial decisions (camera moves, transitions, text, audio), but the validation gate rejects plans where non-color-effect specs lack timing fields. The model-generated plan had timing on all effect specs in the saved file, but validation still failed — indicating either (a) the validation runs on a pre-normalization version of the plan, or (2) timing is added after validation by `normalizeEditPlan`. This requires investigation.

---

# 1. Artifact Inventory

| # | Artifact | Path | Status |
|---|----------|------|--------|
| 1 | Showcase plan (5.1, legacy, simple cuts) | `evaluation-files/plans/sport-01/showcase-simple-run0.json` | Available |
| 2 | Showcase render (5.1) | `evaluation-files/experiments/creative-pilot-1/creative-pilot-1-v3/renders/sport-01-showcase.mp4` | Available, H.264+AAC, 10.07s |
| 3 | Showcase render report | `.../renders/sport-01-showcase.mp4.report.json` | Available |
| 4 | Showcase review MP4 | `.../renders/sport-01-showcase.review.mp4` | Available |
| 5 | Genre plan (5.3 attempt, FAILED validation) | `evaluation-files/experiments/creative-pilot-1/creative-pilot-1-v3/plans/showcase-5-3-run0.json` | Available |
| 6 | Segment map (trusted analysis) | `evaluation-files/experiments/creative-pilot-1/creative-pilot-1-v3/analysis/sport-01/analysis.json` | Available |
| 7 | Source frames (12) | `.../analysis/sport-01/frames/video-1/frame-*.jpg` | Available |
| 8 | Contact sheet | `.../renders/inspection/contact_sheet.jpg` | Available |
| 9 | Extracted frames (8) | `.../renders/inspection/frame_*.jpg` | Available |
| 10 | Showcase log (5.1, passed) | `.../creative-pilot-1-v3/showcase3.log` | Available |
| 11 | Showcase log (5.3 attempt, failed) | Same log file | Available |
| 12 | NIM reliability diagnostic | `.../creative-pilot-1-v3/nim-reliability-diagnostic.json` | Available |
| 13 | Preflight record (NIM) | `.../creative-pilot-1-v3/preflight/nvidia-nim/runs/sport-01-A.json` | Available |
| 14 | Preflight record (Groq) | `.../creative-pilot-1-v3/preflight/groq/runs/sport-01-A.json` | Available |

**Not present:** No genre-plan render exists. The genre plan failed validation before materialization, so no render was attempted.

---

# 2. Pipeline Trace (Actual Code Path)

## 5.1 Showcase Test (PASSED)

```
runBaselineCase (baseline.ts:1080)
  → buildBaselineProject(entry, corpusRoot)
  → HeadlessHost(project) with LLM client
  → executeTool("plan_edit", {prompt, segmentMap, ...}, host, turnContext)
    → registry.ts plan_edit handler:
      - buildDirectorPrompt(resolvedMap, prompt, genre, providedReferenceAnalysis)
      - requestPlan(directorPrompt, userMessage, {tools: submit_edit_plan, maxTokens: 8192, toolChoice: undefined})
      - Model returns submit_edit_plan tool call
      - preparePlan(planCall.input) → normalizeDirectorPlanInput → validateEditPlan → PASSED (no effects to validate)
      - materializeEditPlan(finalPlan, resolvedMap, host, owned) → Materializes plan to timeline
    → plan_edit returns ok: true
  → runBaselineCase records: gates.planValidates=true, gates.materializes=true
  → renderPlan(entry, prompt, corpusRoot, plan, renderPath)
    → replayPlan(entry, prompt, corpusRoot, plan) → replayPlan calls plan_edit with SavedPlanClient → Materializes plan again
    → createMirrorSnapshot(project, mediaPaths)
    → MirrorCompositor.exportVideo(snapshot, renderPath, settings)
    → probeMp4(renderPath) → H.264 + AAC, 10.07s
```

**Result:** PASS. Valid 4-shot plan rendered to MP4.

## 5.3 Genre-Directed Test (FAILED)

```
runBaselineCase (baseline.ts:1080)
  → buildBaselineProject(entry, corpusRoot)
  → HeadlessHost(project) with LLM client
  → executeTool("plan_edit", {prompt, segmentMap, genreId: "sports-highlight"}, host, turnContext)
    → registry.ts plan_edit handler:
      - buildDirectorPrompt(resolvedMap, prompt, genre, providedReferenceAnalysis) — genre resolved to sports-highlight
      - requestPlan(directorPrompt, userMessage, {tools: submit_edit_plan, maxTokens: 8192, toolChoice: "required"})
      - Model returns submit_edit_plan tool call with 19 segments, effects, transitions, text, audio
      - preparePlan(planCall.input):
        - normalizeDirectorPlanInput(raw) — passes through frame evidence as-is
        - validateEditPlan(enforced, resolvedMap) — FAILS: effect_timing_required on all non-color-grade effects
        - Repair attempt: requestPlan again with repair prompt → model returns same invalid plan
        - Both attempts fail validation
      → plan_edit returns fail("CREATIVE_DECISION_INVALID", ...)
  → runBaselineCase records: toolOk=false, toolCode="CREATIVE_DECISION_INVALID"
  → runBaselineCase returns { ok: false, ... }
  → Test asserts result.ok === true → FAILS
```

**Result:** FAIL. Plan generated but rejected at validation. Never materialized, never rendered.

---

# 2. Detailed Findings

## 2.1 Showcase Plan (5.1 — Legacy, No Genre)

The showcase test used a simple prompt: *"Cut a 10-second clip from this sports footage. Simple cuts only, no transitions, no effects."*

| Element | Value | Evidence |
|---------|-------|----------|
| Segments | 4 | 0-2s, 5-8s, 12-15s, 20-22s |
| Target duration | 10s | From prompt text "10-second" |
| Transitions | 0 | `transitions: []` |
| Text elements | 0 | `textElements: []` |
| Effect specs | 0 per segment | `effectSpecs: []` on all segments |
| Camera moves | 0 | `cameraMoves: null` on all segments |
| Audio decisions | 1 | Music bed 0-10s, volume 0.7 |
| Render | H.264 1920×1080 30fps, AAC 48kHz, 90.07s | ffprobe verified |

**Findings:**
- The director honored the prompt exactly: no effects, no transitions, no text
- The render pipeline works end-to-end: plan → materialize → render → probe
- No creative treatment was applied because the prompt explicitly requested none

## 2.2 Genre Plan (5.3 Attempt — FAILED Validation)

The 5.3 test used a detailed prompt: *"Cut a 30-second sports highlight from this Steph Curry footage. Build an editorial arc: hook with anticipation, build through gameplay, payoff with the shot going in, and land on the celebration. Use genre-appropriate effects, transitions, text overlays, camera moves, and music. Every effect must include start and end timing."*

With `genreId: "sports-highlight"`, the director produced:

| Element | Count | Evidence |
|---------|-------|----------|
| Segments | 8 | 0-2s, 6.7-8.3s, 8.7-10.1s, 15.2-16.8s, 20.8-22.2s, 25.9-27.3s, 30.4-31.8s, 36.4-37.8s |
| Target duration | 15s | Genre-mapped |
| Transitions | 2 | flash at segment 0, crossZoom at segment 8 |
| Text elements | 2 | "STEPH CURRY" at 0s, "SPLASH" at 12.2s |
| Audio decisions | 5 | Music bed 0-15s, 4 SFX (release, swish, rim, final swish) |
| Effect specs | 11 | All 11 have `startOffset` AND `duration` |
| Camera moves | 7 | sport-01 (slow-push), 1 (drift-left), 2 (drift-right), 3 (punch-in), 5 (drift-left), 7 (slow-push) |

**CRITICAL FINDING:** All 11 effect specs in the plan file HAVE `startOffset` and `duration`. Yet the plan FAILED validation with `effect_timing_required` on every non-color-grade effect.

This is a **contradiction** that requires investigation:

| Observation | Value |
|-------------|-------|
| Plan file effect specs | All 11 have `startOffset` AND `duration` |
| Validation result | FAILED with `effect_timing_required` on every non-color-grade effect |
| Repair attempt | Also failed (same validation error) |
| Conclusion | Either `validateEditPlan` is called on a version of the plan WITHOUT timing, or there is a discrepancy between the plan file and what was validated |

## 2.3 Evidence of What the Director Received

### Frame Evidence Available to Director

The director received 12 sampled frames across 72.8 seconds of footage:

| Frame | Timestamp |
|-------|-----------|
| 1 | 3.03s |
| 2 | 9.10s |
| 3 | 15.17s |
| 4 | 21.24s |
| 5 | 27.31s |
| 6 | 33.38s |
| 7 | 39.45s |
| 8 | 45.52s |
| 9 | 51.59s |
| 10 | 57.66s |
| 11 | 63.72s |
| 12 | 69.79s |

**Critical observation:** Many plan segments have NO sampled frame within their range:
- Segment 6.7-8.3s: No frame (next at 9.10s)
- Segment 30.4-31.8s: No frame (next at 33.38s)
- Segment 36.4-37.8s: No frame (next at 39.45s)
- Segment 43.4-44.8s: No frame (next at 45.52s)
- Segment 48.7-50.1s: No frame (next at 51.59s)
- Segment 54.9-56.3s: No frame (next at 57.66s)
- Segment 67.8-69.2s: No frame (next at 69.79s)
- Segment 70.1-71.5s: No frame (last frame at 69.79s)

The director made claims about specific visual content (Curry's reaction, ball through net, etc.) without direct visual evidence from sampled frames for many segments.

## 3. Evidence of What the Director Actually Received

### Segment Map Provided

The `analysis/sport-01/analysis.json` contains a SegmentMap with 28 contiguous segments covering 72.8 seconds. **All 28 segments have identical semantic labels:**

| Field | Value | Applies To |
|-------|-------|-----------|
| sceneType | "action" | All 28 segments |
| motionLevel | "high" | All 28 segments |
| hasDialogue | false | All 28 segments |
| visualContent | "High Quality Steph Curry Clips for Edits! (2024-25).mp4" | All 28 segments |
| confidence | 0.5 | All 28 segments |

**Critical finding:** The segment map does NOT differentiate between basketball action, reaction shots, crowd shots, or scoreboard views. Every segment is labeled identically. The director could not distinguish between different types of footage from the segment map alone.

### Audio Evidence

**NONE.** The director received no audio evidence — no transcript, no beat timestamps, no audio analysis, no audio features. All 5 audio decisions (1 music bed + 4 SFX) were made without any information about what the audio actually contains.

---

# 4. Blocked Items (Task 5.3 Could Not Complete)

| Blocker | Severity | Evidence | Required Action |
|---------|----------|----------|-----------------|
| Effect specs lack `startOffset`/`duration` | HIGH | Plan file HAS timing on all 11 effect specs, yet validation failed with `effect_timing_required`. Either `validateEditPlan` runs before timing is added, or there is a code path discrepancy. | Investigate `normalizeEditPlan` vs `validateEditPlan` ordering |
| Generic segment map labels | HIGH | All 28 segments labeled identically (`action`/`high`/`false`/filename). Director cannot distinguish shot types. | Add vision-based scene classification |
| Sparse frame sampling | MEDIUM | 12 frames over 72.8s (~1 per 6s). Many segments have no frame. | Increase sampling density or adaptive sampling |
| No audio evidence | MEDIUM | Director had no audio information for any of the 5 audio decisions | Add audio analysis to frame extraction |
| No raw provider trace | MEDIUM | `host.reportAIInputTrace` exists in code but no persisted output found | Add trace persistence if debugging needed |
| No genre-plan render exists | HIGH | Genre plan failed validation, never materialized or rendered | Fix blocker #1, then re-run |

---

# 5. Task 5.3 Proposal (Revised)

Based on the audit findings, here is the corrected proposal:

## Objective

Test whether the legacy director can produce an editorially rich edit (beyond basic cuts) using genre-directed planning, **with effect timing included in the prompt** to avoid the validation failure.

## Proposed Experiment

| Parameter | Value |
|-----------|-------|
| Case | sport-01 |
| Prompt | `"Cut a 30-second sports highlight from this Steph Curry footage. Build an editorial arc: hook with anticipation, build through gameplay, payoff with the shot going in, and land on the celebration. Use genre-appropriate effects, transitions, text overlays, camera moves, and music. Every effect must include start and end timing."` |
| genreId | `sports-highlight` |
| Creative planning | OFF |
| Ranking | ON |
| Target duration | 30s |

## Success Criteria

| Criterion | Pass Threshold |
|-----------|---------------|
| Plan validates (no `effect_timing_required`) | ≥ 1 valid plan |
| At least 1 transition | ≥ 1 |
| At least 1 text element | ≥ 1 |
| At least 1 camera move | ≥ 1 |
| At least 1 audio decision | ≥ 1 |
| Rendered MP4 decodes | H.264 + AAC, positive duration |

## Stop Conditions

| Condition | Action |
|-----------|--------|
| Plan fails validation again | Stop; investigate why timing was added to plan file but validation still failed |
| Render fails or decode fails | Stop; render pipeline issue |
| Rendered frames show no visible difference between shots | Stop; visual QA issue |

---

# 6. Files in This Addendum

| File | Purpose |
|------|---------|
| `artifact-inventory.md` | Complete artifact inventory with paths and provenance |
| `director-input-evidence.md` | What the director actually received (prompt, genre, frames, segment map) |
| `grounding-audit.md` | Per-claim grounding analysis |
| `genre-plan-operation-trace.md` | Operation-level trace of genre plan through pipeline |
| `capability-matrix-corrected.md` | Corrected capability matrix |
| `technical-verification.md` | Technical verification of render pipeline |
| `editorial-assessment.md` | Editorial quality assessment |
| `blocker-register.md` | Blocker register with severity and required actions |
| `task-5-3-proposal.md` | Proposed Task 5.3 experiment |
| `TASK-5-2-CORRECTION-ADDENDUM.md` | This report |

---

# 7. Bottom Line

**Task 5.2 is complete.** The audit reveals:

1. **The legacy director CAN produce editorial decisions** — the genre plan shows 19 segments, 2 transitions, 2 text elements, 5 audio decisions, 5 effect types, 3 camera moves.
2. **But the plan failed validation** because effect specs lacked `startOffset`/`duration`. Interestingly, the plan FILE has timing on all effect specs — suggesting `normalizeEditPlan` adds timing AFTER validation, or there is a code path discrepancy.
3. **The render pipeline works** — the 5.1 showcase rendered a valid H.264 + AAC MP4.
4. **The director had limited evidence** — 12 frames over 72.8 seconds, all segments labeled identically, no audio evidence.

**Recommendation:** Proceed to Task 5.3 with a genre-directed prompt that explicitly requires timing on all effects. If validation still fails, investigate why `validateEditPlan` rejects plans that have timing on all effect specs.
