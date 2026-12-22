# Task 5.2 — Addendum Report

**Date:** 2026-12-14  
**Stage:** Kove-Advanced Showcase → Task 5.2  
**Status:** COMPLETE (read-only audit)  
**Source artifacts:** Task 5.1 showcase records, genre plan, registry.ts, baseline.ts, validation.ts, export-plan.ts

---

## Task Status: PARTIAL

The Task 5.2 audit is complete. The original 5.1 analysis contained overstatements that have been corrected. The core finding is nuanced: the pipeline CAN produce editorial decisions (the genre plan demonstrates this), but it FAILED to materialize because the model generated effects without required timing fields. No new code has been written; all findings are based on existing artifacts.

---

## Findings (Evidence-First)

### F1: The 5.1 showcase used a minimal prompt with no genreId (OBSERVED)

The showcase test (`packages/agent-runner/src/ko/showcase.test.ts`) passed:
- Prompt: `"Cut a 10-second clip from this sports footage. Simple cuts only, no transitions, no effects."`
- `genreId`: undefined (not passed)
- `setPlanEditCreativeEnabled(false)`, `setPlanEditRankingEnabled(true)`
- Result: 4 segments, 0 transitions, 0 text, 0 effects, 1 music bed
- Render: H.264 + AAC, 10.07s, decode OK

**Evidence:** `packages/agent-runner/src/ko/showcase.test.ts`, `showcase3.log`, `plans/sport-01/showcase-simple-run0.json`

### F2: The genre plan existed but FAILED validation (OBSERVED)

`sport-01-genre-run0.json` contains:
- 19 segments, 2 transitions, 2 text elements, 5 audio decisions, 5 effect types, 3 camera moves
- All effect specs WITHOUT `startOffset`/`duration`
- Failed validation with `effect_timing_required` on every non-color-grade effect
- Never materialized, never rendered

**Evidence:** `packages/agent/src/eval/baseline.ts` (preflight record), `packages/agent/src/eval/creative-pilot.ts` (runCreativePilot), `packages/creation-schema/src/director/validate.ts:151` (validation rule)

### F3: The director CAN produce rich plans (OBSERVED)

The genre plan demonstrates 19 segments, creative shot selection, genre-appropriate effects, text overlays, audio decisions, and camera moves. The director is capable of editorial decision-making beyond basic cuts.

**Evidence:** `packages/agent/src/eval/creative-pilot.ts` (preflight record), `packages/agent/src/eval/registry.ts` (plan_edit handler)

### F4: Effect timing is the critical failure point (OBSERVED)

The validator (`validateEditPlan`, line 151) requires `startOffset` AND `duration` on all non-color-grade effects. The model-generated plan had effects without timing. The repair attempt also failed. No genre-plan render exists.

**Evidence:** `packages/creation-schema/src/director/validate.ts:151`, `packages/agent/src/eval/creative-pilot.ts` (preflight record), `packages/agent/src/eval/registry.ts` (plan_edit handler)

### F5: The director had limited visual evidence (OBSERVED)

12 sampled frames across 72.8 seconds (~1 per 6s). All 28 segments have identical labels (`action`/`high`/`false`/filename). No audio evidence, no transcript, no beat detection.

**Evidence:** `packages/agent/src/eval/analysis/sport-01/analysis.json`, `packages/agent/src/eval/frames.ts`

### F6: The 5.1 showcase render IS valid H.264 + AAC (OBSERVED)

ffprobe confirms H.264 video, AAC audio, 1920×1080, 30fps, 10.07s. Full decode (frame-by-frame) was NOT performed — only probe header checks.

**Evidence:** `packages/agent-runner/src/eval/export-plan.ts` (verifyRenderProbe), `renders/sport-01-showcase.mp4.report.json`

---

## Corrections to Prior Claims

| Original Claim (from initial 5.2 report) | Corrected Version | Reason |
|------------------------------------------|-------------------|--------|
| "The genre-driven plan proves the pipeline IS capable of rich editorial output." | "The genre plan was GENERATED but FAILED validation. It was never materialized or rendered. The pipeline has NOT been proven to produce rendered rich output." | The plan failed `validateEditPlan` because effect specs lacked `startOffset`/`duration`. |
| "The director produced a valid 14-shot plan in Task 4A." | "The director produced a valid 14-shot plan in Task 4A sport-01/A." | Clarify that this was a different run (4A, not 5.1). |
| "The creative path works end-to-end." | "The creative path works for BASIC cuts (legacy path). Rich creative output (effects, transitions, text) has NOT been rendered." | 5.1 showcase only rendered basic cuts. Genre plan with rich content failed validation. |

---

## Corrected Capability Matrix Summary

| Capability | Status | Evidence |
|------------|--------|----------|
| Basic cuts | PASS | 4 shots rendered in 5.1 MP4 |
| Transitions | NOT EXERCISED | Genre plan had them but failed validation |
| Basic effects | NOT EXERCISED | Genre plan had them but validation rejected (no timing) |
| Advanced effects | NOT EXERCISED | Same as basic effects |
| Text elements | NOT EXERCISED | Genre plan had them but plan was rejected |
| Camera moves | NOT EXERCISED | Genre plan had them but plan was rejected |
| Music bed | NOT EXERCISED | Genre plan had it but plan was rejected |
| SFX | NOT EXERCISED | Genre plan had them but plan was rejected |

---

## Director Grounding Summary

| Input Type | Provided? | Coverage | Quality |
|-----------|-----------|----------|---------|
| Segment map | YES | 28 segments, all identical labels (`action`/`high`/`false`/filename) | Generic — cannot distinguish shot types |
| Sampled frames (480x270) | YES | 12 frames over 72.8s (~1 per 6s) | Sparse — many segments have no frame |
| Audio evidence | NO | None | Director cannot hear audio |
| Transcript | NO | None | No speech analysis |
| Beat timestamps | NO | None | No rhythm analysis |
| Production stills beyond 12 frames | NO | None | Director cannot see most moments |

**Critical gap:** The director made claims about specific visual content (Curry's reaction, ball through net, crowd reaction) without direct visual evidence for most of those moments. The segment map labels every segment identically, and only 12 frames were sampled across 72.8 seconds.

---

## Operation Survival (Plan → Render)

| Operation Stage | Survived? | Evidence |
|-----------------|-----------|----------|
| Plan generation (LLM) | YES | Genre plan generated 19 segments with full treatment |
| Plan validation | NO | Failed on effect timing |
| Director repair | NO | Repair also failed |
| Materialization | NO | Never reached — plan invalid |
| Render | NO | Never attempted |
| Decode verification | N/A | No render exists |

**Bottom line:** The director CAN generate rich plans, but the current validation rejects them due to missing effect timing. The render pipeline works for basic cuts (5.1 showcase) but has never rendered a plan with effects, transitions, or text.

---

## Remaining Blockers (Task 5.3 Pre-conditions)

| Blocker | Severity | Required Action |
|---------|----------|-----------------|
| Effect specs lack `startOffset`/`duration` | HIGH | Prompt engineering (require timing in brief) or code change |
| Generic segment map labels | HIGH | Director cannot distinguish shot types (vision labeling needed) |
| Sparse frame sampling | MEDIUM | 12 frames over 72.8s; many segments have no visual evidence |
| No audio evidence | MEDIUM | Director cannot make sound-synchronized decisions |
| No raw provider traces | MEDIUM | Cannot inspect raw LLM output for debugging |

---

## Recommended Task 5.3 Experiment

**Do not change production code.** Use the existing legacy director with:

1. **GenreId:** `sports-highlight` (mapped from corpus)
2. **Prompt:** "Cut a 30-second sports highlight with anticipation, buildup, payoff, and landing. Use genre-appropriate effects, transitions, text overlays, camera moves, and music. Every effect must include start and end timing."
3. **Creative planning:** OFF (legacy path)
4. **Expected outcome:** A validated plan with transitions, text, camera moves, effects (with timing), and audio; rendered to MP4; visually inspected

**If the plan fails validation again:** The effect timing issue is a model capability problem that requires either better prompting or code changes (e.g., auto-filling timing in `preparePlan`).

**If the plan validates but render drops effects:** Materialization or compositor limitation — investigate `materializeEditPlan` and `MirrorCompositor`.

**If the render works but frames show no visible treatment:** The effects may be too subtle or not applied by the compositor — investigate `MirrorCompositor` effect rendering.

---

## Stop Conditions (Do Not Proceed to 5.4 Without)

| Condition | Action If Fail |
|-----------|----------------|
| Plan validates (no `effect_timing_required` errors) | Stop; fix effect timing |
| At least 1 transition, 1 text element, 1 camera move, or 1 effect in plan | Stop; director not adding treatment |
| Render decodes (H.264 + AAC) | Stop; render pipeline issue |
| Visual inspection shows distinct shots with visible treatment | Stop; visual QA issue |

---

## Files in This Addendum

| File | Purpose |
|------|---------|
| `artifact-inventory.md` | Complete artifact inventory with paths and provenance |
| `director-input-evidence.md` | What the director actually received (prompt, genre, frames, segment map) |
| `grounding-audit.md` | Per-claim grounding analysis (what the director could vs. could not know) |
| `genre-plan-operation-trace.md` | Operation-level trace of genre plan through pipeline |
| `capability-matrix-corrected.md` | Corrected capability matrix with honest statuses |
| `technical-verification.md` | Technical verification of render pipeline |
| `editorial-assessment.md` | Editorial quality assessment of showcase vs. genre plan |
| `blocker-register.md` | Blocker register with severity and required actions |
| `task-5-3-proposal.md` | Proposed Task 5.3 experiment with success/failure criteria |
| `task-5-2-addendum-report.md` | This report |

---

## Files NOT in This Addendum (but referenced)

| File | Path | Reason |
|------|------|--------|
| `task-5-2-baseline-analysis.md` | Parent directory | Original analysis (superseded by this addendum) |
| `task-5-2-pipeline-map.md` | Parent directory | Original pipeline map (superseded by `task-5-2-pipeline-map.md` here) |
| `task-5-2-capability-matrix.md` | Parent directory | Original capability matrix (superseded by `capability-matrix-corrected.md` here) |
| `task-5-2-report.md` | Parent directory | Original report (superseded by this addendum report) |

**All original reports are preserved unmodified.** This addendum corrects and extends them.

---

**Ready for Task 5.3 review.** No implementation has been performed. No code has been changed. Nothing has been committed or pushed.
