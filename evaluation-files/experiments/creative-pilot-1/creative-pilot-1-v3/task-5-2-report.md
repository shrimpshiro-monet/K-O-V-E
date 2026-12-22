# Task 5.2 — Baseline Analysis Report

**Status:** COMPLETE (read-only audit, ready for review)

**Date:** 2026-12-14  
**Stage:** Kove-Advanced Showcase → Task 5.2  
**Artifacts:** `task-5-2-baseline-analysis.md`, `task-5-2-pipeline-map.md`, `task-5-2-capability-matrix.md`

---

## Executive summary

The 5.1 showcase proved the **infrastructure works**: legacy director → EditPlan → render → H.264/AAC MP4 → decode verification all pass. However, the output was a minimal 4-shot, 10-second cut with no transitions, text, camera moves, or audio decisions.

**This is not a pipeline failure.** It's a prompt/genre configuration issue. The legacy director IS capable of producing editorially rich edits — the genre-driven plan (`sport-01-genre-run0.json`) contains 19 segments, 2 transitions, 2 text elements, 5 audio decisions, 5 effect types, and 3 camera move types. The 5.1 showcase produced a minimal plan because:

1. No genreId was passed → no genre style profile or density targets
2. The prompt explicitly said "simple cuts only, no transitions, no effects"
3. The 10-second target duration constrained shot count

**Task 5.3 should test whether KOVE can produce editorial decisions beyond basic cuts** — using a genre-mapped prompt that requests editorial treatment.

---

## Pipeline trace (verified against code)

```
prompt → buildBaselineProject → HeadlessHost → executeTool("plan_edit")
  → registry.ts plan_edit handler:
    • footagePlanGate check
    • segmentMap resolution (trusted analysis > metadata fallback)
    • genreId resolution (PRE_BAKED_GENRES)
    • buildDirectorPrompt()
    • [if creative + trusted frames] map-reduce → submit_creative_decision
    • [if ranking] submit_moment_shortlist
    • Turn 1: submit_edit_plan (with truncation retry)
    • normalizeDirectorPlanInput()
    • preparePlan(): canonicalize transitions → enforce budget → suppress orphans → insert reference cuts → apply density contract
    • validateEditPlan()
    • bounded repair (one retry)
    • reviewEditPlan() → optional revision turn
    • materializeEditPlan() → ActionExecutor commits to timeline
    • reviewRenderedDraft() → optional rendered repair
  → replayPlan() → MirrorCompositor.exportVideo() → ffprobe verification
```

## Decision points where editorial intent can be lost

| Stage | What can be lost | Observed in 5.1? |
|-------|-----------------|-----------------|
| Prompt → director prompt | Genre context, stylistic intent | Yes — no genreId, minimal prompt |
| LLM → EditPlan | Complex treatments, multi-shot rationale | Yes — model produced 4 simple shots |
| normalizeDirectorPlanInput | Unknown effect types, malformed segments | Not observed (no invalid output) |
| preparePlan → canonicalize transitions | Non-standard transition types | Not observed (no transitions requested) |
| preparePlan → enforceBudget | Excess transitions | Not observed (no transitions requested) |
| preparePlan → suppressOrphans | Unanchored transitions | Not observed |
| validateEditPlan | Invalid evidence refs, out-of-range times | Not observed (plan validated) |
| materializeEditPlan | Segments overflowing timeline | Not observed (4 segments fit) |

## Capability matrix summary

| Capability | Schema | Director | 5.1 Plan | 5.1 Render | Verified |
|------------|--------|----------|----------|------------|----------|
| Basic cuts | Yes | Yes | Yes (4) | Yes | No (decode only) |
| Transitions | Yes | Yes | No | No | No |
| Basic effects (contrast/saturation/sharpen) | Yes | Yes | Yes (all segments) | Unknown* | No |
| Advanced effects (chromatic-aberration, motion-blur) | Yes | Yes | No | No | No |
| Text elements | Yes | Yes | No | No | No |
| Camera moves | Yes | Yes | No | No | No |
| Speed ramps | Yes | Yes | No | No | No |
| Music bed | Yes | Yes | No | No | No |
| SFX | Yes | Yes | No | No | No |

*\* Effect specs exist in plan but not visually verified in rendered MP4.*

---

## Implementation plan for Task 5.3

**Do not change production code.** The issue is prompt/genre configuration, not code.

### Recommended 5.3 approach:

1. **Use a genre-mapped prompt:** Map `sport-01` → `sports-highlight` genre (already mapped in corpus)
2. **Request editorial treatment:** Prompt should ask for anticipation, buildup, payoff, landing — not "simple cuts only"
3. **Allow 30s duration:** Genre target is 30s, not 10s
4. **Verify visually:** Extract frames from rendered MP4 and inspect

### What to verify in 5.3:

- Does genre-driven planning produce transitions, text, camera moves, audio?
- Are effect specs valid (with startOffset/duration)?
- Does the rendered MP4 show visible differences between shots?
- Is the editorial arc (anticipation → payoff → landing) legible?

### Stop conditions (do not proceed to 5.3 if):

- Genre-driven plan still produces only basic cuts → director limitation, need code change
- Effect specs consistently lack timing → validation/schema issue
- Render pipeline drops effects/text/audio → materialization/export bug

---

## Repository safety

- Main checkout: untouched (all work in `.worktrees/monet-creative-phase-one`)
- Commits: none
- Pushes: none
- Original 4A artifacts: preserved
- Unrelated files: not overwritten

---

**Ready for review.** Approve Task 5.3 to proceed with genre-driven showcase generation.
