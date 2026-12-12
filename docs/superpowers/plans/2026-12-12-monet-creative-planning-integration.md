# Monet Creative Planning Integration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make trusted, frame-backed `plan_edit` turns compile an evidence-grounded selected creative direction into the existing EditPlan.

**Architecture:** Replace the optional moment-ranking call with a structured creative-decision call on trusted frame-backed turns, then pass its validated result to the existing EditPlan call. Keep the existing ranking/legacy behavior for callers without trusted analysis; do not alter EditPlan validation, repair, materialization, rollback, or rendering.

**Tech Stack:** TypeScript, Vitest, existing `@kove-advanced/creation-schema` Zod schemas, current provider tool-call adapters and timeline renderer.

**Spec:** [2026-12-12-monet-creative-planning-integration-design.md](../specs/2026-12-12-monet-creative-planning-integration-design.md)

## Global Constraints

- Preserve the existing `EditPlan` schema and deterministic compiler.
- Use only turn-scoped trusted `SegmentMap` and source-frame analysis for the new path.
- Allow one direction, or at most two when materially different interpretations are supported; never require narrative roles.
- An invalid or failed creative stage on the trusted path must fail explicitly before timeline mutation.
- Keep any baseline selector internal and default-on for creative planning; it exists only to compare identical trusted inputs, not as the Task 7 rollout flag.
- Do not add agents, renderer infrastructure, effect quotas, mandatory recipes, or unbounded planning loops.
- Preserve existing Task 1 and Task 2 uncommitted changes; do not commit or revert unrelated work.

## Review Focus

- **Missing or stale turn analysis:** Must not be treated as trusted creative evidence; test the existing analysis gate and legacy path.
- **Unmapped or reference-only frames:** Must not be cited as editable source evidence; test evidence-index construction and validation.
- **Invalid direction cardinality/selection:** Reject zero or more than two directions, duplicate IDs, and a selected ID that is absent.
- **Failed creative call or invalid evidence:** Return an explicit failure before changing timeline state; verify previous revision remains intact.
- **Compiler ignores the selected direction:** Assert the exact validated decision is injected into the plan call and the resulting plan's source order changes in a same-prompt comparison fixture.

---

### Task 1: Creative Decision Contract and Validation

**Files:**
- Create: `packages/agent/src/director/creative-planning.ts`
- Create: `packages/agent/src/director/creative-planning.test.ts`
- Modify: `packages/creation-schema/src/director/creative-direction.ts` only if an integration-level validation gap is found.

**Interfaces:**
- Consumes: `CreativeBrief`, `CreativeDirection`, `EvidenceRef`, `FrameEvidence`, `SegmentMap`, `validateCreativeBrief`, and `validateCreativeDirection` from `@kove-advanced/creation-schema`.
- Produces:
  ```ts
  export interface CreativeDecision {
    readonly brief: CreativeBrief;
    readonly directions: readonly CreativeDirection[];
    readonly selectedDirectionId: string;
  }
  export function validateCreativeDecision(
    input: unknown,
    segmentMap: SegmentMap,
    frames: readonly FrameEvidence[],
  ): readonly DirectorValidationIssue[];
  ```
  Return an empty issue list only when the brief and every direction are valid, there are one or two directions with unique IDs, and `selectedDirectionId` names one of them.

- [ ] **Step 1: Write tests for decision cardinality and selection**

  Test valid one-direction and two-direction decisions; reject empty and three-direction lists, duplicate IDs, and unknown selected IDs.

- [ ] **Step 2: Run the focused test and confirm it fails because the module/API is missing**

  Run: `pnpm --filter @kove-advanced/agent exec vitest run src/director/creative-planning.test.ts`
  Expected: FAIL due to missing module or exported validator.

- [ ] **Step 3: Write evidence-validation tests**

  Test invalid brief evidence and direction evidence using the existing creation-schema validators, including an unindexed frame and a reference-only frame absent from the source evidence index.

- [ ] **Step 4: Implement `CreativeDecision` and `validateCreativeDecision`**

  Compose existing validators; add only cardinality, duplicate-ID, and selected-ID checks. Do not duplicate source/time/modality checks.

- [ ] **Step 5: Run the focused test**

  Run: `pnpm --filter @kove-advanced/agent exec vitest run src/director/creative-planning.test.ts`
  Expected: PASS.

### Task 2: Trusted Creative Planning and EditPlan Integration

**Files:**
- Modify: `packages/agent/src/registry.ts`
- Modify: `packages/agent/src/turn-context.ts`
- Modify: `packages/agent/src/director/plan-edit-integrity.test.ts`
- Modify: `packages/agent/src/registry.director-preview.test.ts`
- Modify: `packages/agent/src/director/director-prompt.test.ts` if prompt construction is exposed there.
- Modify: `packages/agent/src/director/index.ts`

**Interfaces:**
- Consumes: Task 1 `CreativeDecision` and `validateCreativeDecision`; `trusted.segmentMap` and `trusted.images` from `TurnToolContext`.
- Produces: an internal structured-output tool named `submit_creative_decision`; an out-of-band optional `creativeDecision?: CreativeDecision` field on `PlanEditArtifacts`.
- Produces: `indexSourceFrames(segmentMap, images)` in `creative-planning.ts`, returning source images paired with frame evidence IDs only when their video and timestamp map to a real SegmentMap segment.

- [ ] **Step 1: Add trusted frame-index and failing integration tests**

  In `creative-planning.test.ts`, prove that `indexSourceFrames` excludes reference-only images and source images outside their SegmentMap time range. In `plan-edit-integrity.test.ts`, construct `TurnToolContext` with frame-backed analysis and scripted responses: a creative decision followed by an EditPlan. Assert the creative response is validated before the compiler call and the compiler receives the selected direction and trade-offs.

- [ ] **Step 2: Run those focused tests and confirm the new flow is absent**

  Run: `pnpm --filter @kove-advanced/agent exec vitest run src/director/plan-edit-integrity.test.ts -t 'creative decision'`
  Expected: FAIL because the planner tool/call and injected decision do not exist.

- [ ] **Step 3: Add the internal `submit_creative_decision` tool schema**

  Define `brief`, one-to-two `directions`, and `selectedDirectionId`; keep it internal and structured-output-only. Validate the returned input with Task 1 before making the EditPlan request.

- [ ] **Step 4: Replace ranking only on the trusted path**

  For trusted frame-backed analysis, request a creative decision using the trusted SegmentMap and the `indexSourceFrames` image/evidence pairs. Omit reference images from the citeable evidence index. Preserve reference/style context in the existing plan call. Keep the current ranking path for callers without trusted analysis.

- [ ] **Step 5: Inject the validated decision into the existing director prompt**

  Append the full brief and selected direction, including its evidence and trade-offs, to the existing `directorPrompt` before the EditPlan request. Reuse this augmented prompt for existing bounded repair/revision calls.

- [ ] **Step 6: Fail explicitly before execution on planner errors**

  Return a clear tool failure for missing decision output, schema/evidence errors, invalid selection, or a failed planning call. Do not invoke `submit_edit_plan` or mutate the timeline in these cases.

- [ ] **Step 7: Extend out-of-band plan artifacts**

  Add `creativeDecision?: CreativeDecision` to `PlanEditArtifacts` and emit the accepted decision alongside the existing first/final plan fields. Do not add it to serialized tool-result context.

- [ ] **Step 8: Run focused integration and regression tests**

  Run: `pnpm --filter @kove-advanced/agent exec vitest run src/director/plan-edit-integrity.test.ts src/registry.director-preview.test.ts src/director/director-prompt.test.ts`
  Expected: Creative integration, frame-preview, prompt, and integrity cases pass. The known baseline failure `INVALID_EDIT_PLAN: readable directly, invisible to the model` is unrelated to this change; separately run the focused suite excluding only that case and report the full-run failure.

### Task 3: Paired Decision Fixture and Verification

**Files:**
- Modify: `packages/agent/src/director/plan-edit-integrity.test.ts`
- Modify: `packages/agent/src/registry.ts`
- Modify: legacy planner-focused tests to explicitly retain baseline behavior.
- Modify: `docs/AGENT-CAPABILITIES.md` through the generator for the new internal tool.
- Modify: `packages/agent/src/eval/baseline.test.ts` or add a focused test under `packages/agent/src/eval/` if the existing harness supports paired plans cleanly.

**Interfaces:**
- Consumes: trusted creative planning path from Task 2 and the existing baseline `plan_edit` harness.
- Produces: a fixed-prompt paired fixture where the baseline order and selected-direction order differ, and the creative order is supported by validated evidence.

- [x] **Step 1: Add a same-footage, same-prompt comparison**

  Use the same `SegmentMap`, source frames, and prompt for baseline and creative runs. Script the creative-stage response to select an evidence-backed reaction-before-action direction; make the compiler response order source ranges accordingly. Assert the baseline and creative plan source order differs and every selected moment resolves to the same trusted video/segment evidence.

- [x] **Step 2: Verify timeline materialization and failure atomicity**

  Assert the selected sequence materializes through the normal plan path. For a rejected creative decision, assert the previous committed timeline snapshot is unchanged and no plan call occurs.

- [x] **Step 3: Run package tests and typechecks**

  Run: `pnpm --filter @kove-advanced/agent test:run`
  Result: 1,160 passed; 4 existing failures remain (the documented `INVALID_EDIT_PLAN` payload assertion and three A/B corpus tests whose local-only media assets are absent). No creative integration failures.

  Run: `pnpm --filter @kove-advanced/agent typecheck`
  Result: PASS.

  Full monorepo check: `pnpm test` (the root `test` script runs `pnpm -r test:run`) exited 1 only because of the same four agent failures above. Other workspace test suites reported no failures. `pnpm test:run` is not a root script in this checkout.

- [ ] **Step 4: Verify rendered evidence**

  Run the existing rendering/export verification on the paired fixture when its source footage is available. Inspect and decode the candidate output; do not treat a changed plan, prompt, screenshot, or heuristic score as proof of a rendered creative improvement.

  Blocked: the paired fixture uses scripted source-frame data and has no corresponding source video; the local A/B corpus also lacks the required media overlay. Existing Task 1 export evidence verifies the renderer generally, not this paired decision.

- [x] **Step 5: Report the evidence boundary**

  Separate automated integration evidence from live-model creative-quality evidence. If provider access or fixed evaluation footage is unavailable, state that the paired live-model result remains unverified; do not claim Task 3 proved a real model-generated improvement.

  Result: same-input scripted integration and timeline materialization are verified. No live-model quality improvement or paired rendered output is claimed.
