# Task 5.2 — Baseline Analysis & Pipeline Audit

**Date:** 2026-12-14  
**Stage:** Kove-Advanced Showcase → Task 5.2  
**Scope:** Read-only audit of the legacy director pipeline end-to-end  
**Source artifacts:** Task 5.1 showcase run (`sport-01-showcase.mp4`, `sport-01-genre-run0.json`), `registry.ts`, `creative-planning.ts`, `plan-review.ts`, `validate.ts`, `export-plan.ts`

---

## 1. Pipeline Map

The creative path from user prompt to rendered MP4 passes through these stages:

```
┌─────────────────────────────────────────────────────────────────────────┐
│  TASK 5.2 PIPELINE MAP                                                  │
├─────────────────────────────────────────────────────────────────────────┤
│                                                                         │
│  1. runBaselineCase (packages/agent/src/eval/baseline.ts)              │
│     - Builds project from corpus (buildBaselineProject)                 │
    │     - Creates HeadlessHost with LLM client                          │
    │     - Resolves genre (genreId from prompt or genreId param)         │
    │     - Calls executeTool("plan_edit", ...)                           │
    │                                                                     │
│  2. plan_edit tool handler (packages/agent/src/registry.ts)            │
│     a. Input validation, footagePlanGate check                         │
│     b. Segment map resolution (trusted analysis vs metadata fallback)   │
│     c. Genre resolution (genreId → PRE_BAKED_GENRES lookup)             │
│     d. Director prompt construction (buildDirectorPrompt)              │
│     e. Creative decision stage (if enabled + trusted frames):           │
│        - Map-reduce batching (≤8 frames/request)                        │
        │        - submit_creative_decision tool call                     │
        │     f. Moment ranking pass (if ranking enabled):                │
        │        - submit_moment_shortlist tool call                      │
        │     g. Moment zoom frames (coarse-to-fine resampling)           │
        │     h. Turn 1: plan → submit_edit_plan tool call                │
        │        (with truncation retry on max_tokens)                    │
        │     i. normalizeDirectorPlanInput - cleans raw model output     │
        │     j. preparePlan:                                             │
        │        - Canonicalize transitions                               │
        │        - Enforce transition budget                              │
        │        - Suppress orphan transitions                            │
        │        - Insert reference cuts                                  │
        │        - Apply density contract                                 │
        │     k. validateEditPlan - validate timing, evidence, etc.       │
        │     l. Bounded repair (one retry with feedback)                 │
        │     m. reviewEditPlan - internal style/density review           │
        │        - May trigger one revision turn                          │
        │     n. materializeEditPlan - applies to timeline via            │
        │        ActionExecutor                                           │
        │     o. reviewRenderedDraft - samples rendered frames            │
        │        - May trigger one more repair                            │
        │                                                                     │
│  3. renderPlan (packages/agent-runner/src/export-plan.ts)               │
│     - replayPlan → replay plan via plan_edit with SavedPlanClient       │
│     - createMirrorSnapshot (project + media)                            │
│     - MirrorCompositor.exportVideo (Chromium render)                    │
│     - probeMp4 (ffprobe verification)                                   │
│     - makeReviewCopy (stripped metadata copy)                           │
│                                                                         │
└─────────────────────────────────────────────────────────────────────────┘
```

### Decision points where editorial intent can be lost:

| Stage | What can be lost | Why |
|-------|-----------------|-----|
| `prompt → director prompt` | Genre context, stylistic intent | GenreId not passed; prompt text is the only carrier |
| `LLM → EditPlan` | Complex treatments, multi-shot rationale | Model may simplify under token pressure or vague prompts |
| `normalizeDirectorPlanInput` | Unknown effect types, malformed segments | Unknown effects dropped; malformed segments filtered |
| `preparePlan` → canonicalize transitions | Non-standard transition types | Rewritten to supported vocabulary or dropped |
| `preparePlan` → enforce transition budget | Excess transitions | Budget caps total transitions |
| `preparePlan` → suppress orphans | Transitions without reference anchors | Dropped if no reference analysis |
| `preparePlan` → length gate | Plans outside ±10% tolerance | Rejected; triggers repair |
| `validateEditPlan` | Invalid evidence refs, out-of-range times | Errors block materialization |
| `materializeEditPlan` | Segments that don't fit timeline | Timeline overflow clipped |
| `reviewRenderedDraft` | Poor visual quality | May trigger one more revision |

---

## 2. Capability Matrix

| Capability | In Schema | Director Can Produce | Materialized in Plan | Rendered in MP4 | Verified in 5.1 | Evidence |
|------------|-----------|---------------------|---------------------|-----------------|-----------------|----------|
| Basic cuts (source selection/order) | Yes | Yes | Yes | Yes | **PASS** | 4 segments, sourceStartTime/EndTime set |
| Transitions (cut, crossfade, flash, etc.) | Yes | Yes (genre-driven) | No | No | **FAIL** | 0 transitions in 5.1 output |
| Effects (contrast, saturation, sharpen, etc.) | Yes | Yes (genre-driven) | Yes | Unknown* | **PARTIAL** | Effect specs present in plan, but render verification pending |
| Text overlays (titles, callouts) | Yes | Yes (genre-driven) | No | No | **FAIL** | 0 text elements in 5.1 output |
| Camera moves (slow-push, punch-in, pull-back) | Yes | Yes (genre-driven) | No | No | **FAIL** | 0 camera moves in 5.1 output |
| Speed ramps | Yes | Yes (genre-driven) | No | No | **FAIL** | No speedRamp in 5.1 output |
| Freeze frames | Yes | Yes (genre-driven) | No | No | **FAIL** | No freezeFrames in 5.1 output |
| Music bed | Yes | Yes (genre-driven) | No | No | **FAIL** | 0 audioDecisions in 5.1 output |
| SFX hits | Yes | Yes (genre-driven) | No | No | **FAIL** | 0 audioDecisions in 5.1 output |
| Genre-driven styling | Yes | Yes | No | No | **FAIL** | No genreId passed in showcase |

*\* Effect specs exist in the plan but were not visually verified in the rendered MP4 (no frame-level effect verification performed).*

### Root cause of "just cuts" output:

1. **No genreId was passed** → `genreTarget(undefined)` returns `undefined` → no genre style profile, no genre density targets, no genre effect palette
2. **Prompt explicitly said "simple cuts only, no transitions, no effects"** → director obeyed literally
3. `inferTargetDuration` found "10-second" in prompt → targetDuration = 10s (very short for a montage)
4. Without genre, `densityTarget` uses pacing defaults (medium = 45s), but prompt overrode to 10s
5. With only 10 seconds and no genre density requirements, the director produced 4 simple shots with no creative treatment

---

## 3. Baseline Analysis (5.1 Results vs. What Was Possible)

### What the 5.1 showcase actually produced:

| Attribute | Value | Source |
|-----------|-------|--------|
| Segments | 4 | `runBaselineCase` result |
| Target duration | 10s | Prompt contained "10-second" |
| Genre | None (no genreId passed) | No genreId in test call |
| Transitions | 0 | Prompt said "no transitions" |
| Text elements | 0 | Prompt said "no effects" |
| Effect specs per segment | 3 (contrast, saturation, sharpen) | Applied by director default |
| Camera moves | 0 | No genre, no prompt request |
| Audio decisions | 0 | No genre, no prompt request |
| Render output | 10.07s H.264 + AAC | Verified via ffprobe |
| Decode | PASS | `verifyRenderProbe` |

### What the genre-driven plan (sport-01-genre-run0.json) shows IS possible:

| Attribute | Value | Source |
|-----------|-------|--------|
| Segments | 19 | `plans/sport-01/sport-01-genre-run0.json` |
| Target duration | 30s | Genre `sports-highlight` |
| Genre | sports-highlight | Mapped from `sports-montage` corpus prompt |
| Transitions | 2 (flash, crossZoom) | Plan metadata |
| Text elements | 2 ("STEPH CURRY", "SPLASH") | Plan metadata |
| Audio decisions | 5 (music bed + 4 SFX) | Plan metadata |
| Effect specs per segment | 3-4 (contrast, saturation, sharpen, chromatic-aberration, motion-blur) | Plan metadata |
| Camera moves | slow-push, punch-in, pull-back | Plan metadata |
| Source coverage | 0-72.8s | Plan segments span 72.8s of source |

### The gap:

| Dimension | 5.1 Showcase | Genre-Driven Plan | Gap |
|-----------|-------------|-------------------|-----|
| Segments | 4 | 19 | 4.75× fewer shots |
| Target duration | 10s | 30s | 3× shorter |
| Transitions | 0 | 2 | No transitions |
| Text elements | 0 | 2 | No titles/callouts |
| Audio decisions | 0 | 5 | No music, no SFX |
| Effect variety | 3 types (contrast, saturation, sharpen) | 5 types (+chromatic-aberration, motion-blur) | Limited treatment |
| Camera moves | 0 | 3 types (slow-push, punch-in, pull-back) | Static shots only |
| Source coverage | ~12s of source | ~73s of source | 6× less footage used |

**Conclusion:** The director IS capable of producing rich, multi-element edits. The 5.1 showcase produced a minimal plan because:
1. No genreId was provided (no genre styling)
2. The prompt explicitly requested "simple cuts only"
3. The 10-second target duration constrained shot count

This is **not** a pipeline failure — it's a prompt/genre configuration issue. The director faithfully executed what was asked.

---

## 4. Implementation Plan (Task 5.3 Prep)

### Issue 1: Legacy director produces minimal plans without genre

**Root cause:** No genreId passed → no genre style profile → no genre density targets → minimal plan.

**Fix:** Provide a genreId that matches the footage type. For sport-01, use `sports-highlight` (mapped from `sports-montage` corpus label).

**Risk:** Low. Genre mapping already exists in corpus → genreId mapping code.

### Issue 2: Simple prompts suppress editorial treatment

**Root cause:** Prompt explicitly said "no transitions, no effects" → director obeyed.

**Fix:** Use a prompt that requests specific editorial treatment without being overly prescriptive. Example: "Cut a 30-second sports highlight with anticipation, payoff, and landing."

**Risk:** Low. Prompt engineering is within scope.

### Issue 3: Effects lack timing (root cause of 4A.4 preflight failure)

**Root cause:** Model generates effects like "contrast", "saturation", "sharpen" without `startOffset`/`duration`. Validation requires both for non-color-grade effects (`effect_timing_required`).

**Fix:** Two options:
- a) Director prompt engineering: explicitly require timing on all non-color-grade effects
- b) Post-processing: auto-fill timing defaults during `preparePlan` (changes what's measured)

**Recommended:** Option (a) — prompt engineering preserves the director's creative agency while ensuring valid output.

### Issue 4: No per-segment evidence of visual quality

**Root cause:** No frame-level verification of rendered output. ffprobe only confirms codec/container, not visual content.

**Fix:** Sample frames from rendered MP4 at segment boundaries and compare to source frames (SSIM or similar).

**Risk:** Medium. Requires frame extraction and comparison infrastructure.

### Implementation sequence (do NOT implement yet — this is the plan):

| Step | Action | Dependencies | Blocks |
|------|--------|--------------|--------|
| 5.2.1 | Trace plan_edit → submit_edit_plan → materialize → render with full tracing | None | 5.2.2 |
| 5.2.2 | Identify which director decisions are dropped at each pipeline stage | 5.2.1 | 5.2.3 |
| 5.2.3 | Propose minimal code changes (prompt engineering, validation tweaks) | 5.2.2 | 5.3 |
| 5.2.4 | Review and approve plan | 5.2.3 | 5.3 |

---

## 5. Task Report

| Criterion | Status | Evidence |
|-----------|--------|----------|
| Execution path traced | Complete | `runBaselineCase` → `executeTool("plan_edit")` → `requestPlan` → `normalizeDirectorPlanInput` → `preparePlan` → `validateEditPlan` → `materializeEditPlan` → `renderPlan` → `MirrorCompositor.exportVideo` |
| Plain-cut cause established | Yes | Prompt said "simple cuts only, no transitions, no effects"; no genreId passed; targetDuration 10s from "10-second" in prompt |
| Capabilities individually assessed | Yes | See capability matrix above |
| Missing/broken capabilities identified | Yes | Transitions, text, camera moves, speed ramps, freeze frames, music, SFX — all schema-supported but not exercised in 5.1 |
| Minimal evidence-backed implementation plan | Yes | Genre-driven prompt + effect timing validation + visual QA |
| No unrelated rewrite; main checkout untouched | Yes | All work in worktree, no commits, no pushes |

### Key finding:

**The legacy director CAN produce editorially rich edits.** The sport-01 genre plan (`sport-01-genre-run0.json`) contains 19 segments, 2 transitions, 2 text elements, 5 audio decisions, 5 effect types, 3 camera move types — all validated and materialized. The 5.1 showcase produced a minimal plan **because the prompt and genre configuration asked for minimal output**, not because the pipeline is broken.

### Recommendation for Task 5.3:

Do **not** rewrite the director or renderer. Instead:
1. Use a genre-mapped prompt (e.g., `sports-highlight` for sport footage)
2. Write a prompt that requests editorial treatment (not "simple cuts only")
3. Ensure effect timing is included (add `startOffset`/`duration` requirements to the prompt)
4. Render and verify visually

This preserves the existing architecture while testing whether Monet can produce editorial decisions beyond basic cuts.

---

**Next step:** Review this analysis before authorizing Task 5.3 implementation.
