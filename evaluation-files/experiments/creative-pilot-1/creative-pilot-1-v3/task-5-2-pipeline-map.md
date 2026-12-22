# Task 5.2 — Pipeline Map

**Source:** `packages/agent/src/registry.ts` (plan_edit handler), `packages/agent/src/eval/baseline.ts` (runBaselineCase), `packages/agent-runner/src/wow-eval.ts` (replayPlan), `packages/agent-runner/src/export-plan.ts` (renderPlan)

## End-to-end flow

```
┌─────────────────────────────────────────────────────────────────────────────────┐
│  INPUT: prompt + corpus entry (media, genre label, category)                   │
└─────────────────────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────────────────────────┐
│  1. runBaselineCase (baseline.ts:1080)                                         │
│     • buildBaselineProject() — loads corpus media into Project                 │
│     • Resolves genreId → PRE_BAKED_GENRES lookup                               │
│     • Creates HeadlessHost with LLM client                                     │
│     • Calls executeTool("plan_edit", {prompt, segmentMap, genreId})            │
└─────────────────────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────────────────────────┐
│  2. plan_edit handler (registry.ts:34673)                                      │
│     a. Footage plan gate — requires footagePlanGate + segmentMap              │
│     b. Segment map resolution: trusted analysis > metadata fallback           │
│     c. Genre resolution: PRE_BAKED_GENRES.find(id)                            │
│     d. buildDirectorPrompt() — constructs system prompt                       │
│     e. If creative planning + trusted frames:                                 │
│        └─ Map-reduce batching (≤8 frames/req)                                 │
│        └─ submit_creative_decision tool call                                  │
│     g. Moment ranking pass (if ranking enabled):                              │
│        └─ submit_moment_shortlist tool call                                   │
│     h. Moment zoom frames (dense re-sampling of ranked ranges)                │
│     i. Turn 1: plan → submit_edit_plan tool call                              │
│        (with truncation retry on max_tokens, up to 2 retries)                 │
│     j. normalizeDirectorPlanInput() — cleans raw model output                 │
│     k. preparePlan():                                                         │
│        ├── canonicalizePlanTransitions()                                      │
│        ├── enforceBudget() — transition budget                                │
│        ├── suppressOrphans() — drops unanchored transitions                   │
│        ├── insertReferenceCuts() — adds cuts at reference points              │
│        ├── lengthGate() — ±10% target duration                                │
│        └── validateEditPlan() — evidence, timing, etc.                        │
│     l. Bounded repair (one retry with feedback)                               │
│     m. reviewEditPlan() — style/density review                                │
│        - May trigger one revision turn                                        │
│     n. materializeEditPlan() — ActionExecutor applies to timeline             │
│     o. reviewRenderedDraft() — samples rendered frames                        │
│        - May trigger one more revision                                        │
└─────────────────────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────────────────────────┐
│  3. replayPlan (wow-eval.ts:364) — for render path                             │
│     • Replays plan via plan_edit with SavedPlanClient                          │
│     • Returns materialized Project + mediaPaths                                │
└─────────────────────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────────────────────────┐
│  4. renderPlan (export-plan.ts:134)                                            │
│     • createMirrorSnapshot(project, mediaPaths)                                │
│     • MirrorCompositor.exportVideo() — Chromium render                         │
│     • probeMp4() — ffprobe verification                                        │
│     • makeReviewCopy() — sanitized copy                                        │
└─────────────────────────────────────────────────────────────────────────────────┘
```

## Decision points where editorial intent can be lost

| Stage | Mechanism | What can be lost | Mitigation |
|-------|-----------|-------------------|------------|
| Prompt → director prompt | `buildDirectorPrompt()` | Genre context, stylistic intent | Pass genreId; write detailed prompt |
| LLM → EditPlan | Model generation | Complex treatments, multi-shot rationale | Forced tool_choice; detailed prompt |
| `normalizeDirectorPlanInput` | Raw model output cleanup | Unknown effects dropped; malformed segments filtered | Schema-aligned prompting |
| `preparePlan` → canonicalize transitions | `canonicalizePlanTransitions()` | Non-standard transition types rewritten | Use schema-supported types |
| `preparePlan` → `enforceBudget()` | Transition budget cap | Excess transitions dropped | Stay within budget |
| `preparePlan` → `suppressOrphans()` | Unanchored transitions | Transitions without reference cuts dropped | Provide reference analysis |
| `preparePlan` → `lengthGate()` | ±10% duration tolerance | Plans outside tolerance rejected | Match target duration |
| `validateEditPlan` | Evidence/timing validation | Invalid evidence refs, out-of-range times | Cite valid evidence IDs |
| `materializeEditPlan` | Timeline application | Segments that overflow timeline | Keep segments within duration |
| `reviewRenderedDraft` | Frame sampling review | Poor visual quality frames | Iterative refinement |

## What was observed in 5.1

| Stage | 5.1 output | Genre-driven plan (for comparison) |
|-------|-----------|-----------------------------------|
| Segments | 4 | 19 |
| Target duration | 10s | 30s |
| Transitions | 0 | 2 (flash, crossZoom) |
| Text elements | 0 | 2 |
| Audio decisions | 0 | 5 (music + SFX) |
| Effect types per segment | 3 (contrast, saturation, sharpen) | 5 (+chromatic-aberration, motion-blur) |
| Camera moves | 0 | 3 types (slow-push, punch-in, pull-back) |
| Source coverage | ~12s | ~73s |

**Root cause:** The showcase prompt ("simple cuts only, no transitions, no effects") with no genreId produced a minimal plan. The director faithfully executed what was asked. The genre-driven plan demonstrates the pipeline IS capable of rich editorial output.
