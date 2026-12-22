# Commit 453b4d64 — Code-Change Audit

**Date:** 2026-12-22
**Commit:** `453b4d64` — "docs(results): preserve previous Task 5.3 experiment artifacts before correction"
**Parent:** `5fd31a64` (fix(agent): camera-move policy aligns planner with 70% craft gate) = tip of `feat/monet-creative-phase-one`
**Method:** `git diff 453b4d64^ 453b4d64` per file, compared against the parent tree. Read-only; no history rewritten, no artifacts deleted.

---

## 1. Scope of the commit

The commit changes **282 files**, not 29:

| Group | Files | Insertions/Deletions (packages only) |
|---|---|---|
| `packages/**` (source/package) | 17 | — |
| `packages/**` (test/config) | 12 | — |
| **`packages/**` subtotal** | **29** | **+3,564 / −176** |
| `evaluation-files/**` artifacts | 253 | — |
| **Total** | **282** | — |

The "17 source/package + 12 test/configuration" count from GitHub is exactly the `packages/**` subset. The remaining 253 files are experiment artifacts (plans, renders, frames, reports, preregistrations) — in scope for an artifact-preservation commit.

**Split:** 16 of the 29 package files are **added**, 13 are **modified**.

---

## 2. The claim under audit

The message states:

> "No code changes are included here; the fix lives on feat/monet-creative-phase-one."

Both halves are inaccurate:

1. **Code changes are included** — 29 package files, +3,564/−176, including production-shared modules.
2. **The code does not live on `feat/monet-creative-phase-one`** — that branch's tip *is* the parent `5fd31a64`, and none of these 29 files exist there (`git log --all --source -- packages/agent/src/eval/creative-pilot.ts` matches only `453b4d64` and its descendants). The code exists only on `results/task-5-3-pre-correction-artifacts`.

**Mitigating context:** the parent tree is broken. `453b4d64^:packages/agent-runner/src/ko/showcase.test.ts` (added by `5fd31a64`) imports `@kove-advanced/agent/eval/creative-pilot` and `../export-plan`, and `export-plan.test.ts` imports `./export-plan` — none of which exist at the parent. `453b4d64` incidentally supplies the missing modules, so the branch only compiles/tests from this commit onward. That is a reason to land the code as its own `fix:`/`feat:` commit — not evidence for "no code changes".

None of the modifications are the camera-move fix: `5fd31a64` touched only `camera-moves.ts`, `director-prompt.ts`, `baseline.ts`, `showcase.test.ts`, `export-plan.test.ts` (+ tests).

---

## 3. File-by-file findings

### 3.1 Added files (16) — Task 4A creative-pilot experiment harness

| File | What it changes | Intentional for this commit? | Belongs in artifact-preservation commit? | Risk |
|---|---|---|---|---|
| `agent-runner/src/blind-packet.ts` | Builds randomized blind-review packets; arm labels written to a key file outside the packet. | No — feature code | **No** | Low (standalone) |
| `agent-runner/src/blind-packet.test.ts` | Tests arm labels never leak into reviewer files. | No | **No** | None |
| `agent-runner/src/creative-judges.ts` | Supplementary vision judges (7 scored dimensions) via Groq/Workers-AI/OpenAI-compat; never pass/fail the eval. | No | **No** | Low; LLM-cost, opt-in |
| `agent-runner/src/creative-pilot-post.test.ts` | Env-gated test for `runPilotPost`. | No | **No** | None (`skipIf`) |
| `agent-runner/src/creative-pilot-post.ts` | Task 4A post stage: render arms, plan diff, blind packet, optional judges. | No | **No** | Low (gated by `KOVE_EVAL_CREATIVE_POST=1`) |
| `agent-runner/src/export-plan.ts` | Extracts `harnessExportSettings`, `probeMp4`, `makeReviewCopy`, `renderPlan` out of `phase-3-1-export.test.ts`. | Partially — repairs parent's broken import, but it is a refactor | **No** | Low |
| `agent/src/eval/ablation-signals.ts` | Preregistered ablation-signal detector (prose-blind). | No | **No** | None (eval-only) |
| `agent/src/eval/ablation-signals.test.ts` | Unit tests for the detector. | No | **No** | None |
| `agent/src/eval/creative-pilot.ts` | Task 4A paired feasibility runner; `pilotEnabled()` gate; NIM/Groq model selection. Repairs parent's `showcase.test.ts` import. | Partially — repairs parent, but is a full experiment runner | **No** | Low |
| `agent/src/eval/diagnostic-recorder.ts` | In-memory attempt recorder + error classifier. | No | **No** | **Medium** — wired into `registry.ts` (below) |
| `agent/src/eval/frames.ts` | Eval-only deterministic frame sampling / scene-cut segmentation. | No | **No** | Low (pilot-only) |
| `agent/src/eval/frames.test.ts` | Frame grid/cap/monotonicity tests. | No | **No** | None |
| `agent/src/eval/plan-diff.ts` | EditPlan differ (source/order/timing/treatment). | No | **No** | None |
| `agent/src/eval/plan-diff.test.ts` | Plan-diff tests. | No | **No** | None |
| `agent/src/eval/live/creative-pilot.live.test.ts` | Live pilot runner, `skipIf(!pilotEnabled())`. | No | **No** | Low (env-gated) |
| `agent/src/eval/live/nim-reliability-diagnostic.live.test.ts` | 10-call NIM tool-choice reliability probe; writes under `evaluation-files/experiments/...`. | No | **No** | Low; hard-coded fallback path `"/Users/hamza/Desktop/k.o.v.e/evaluation-files"` |

### 3.2 Modified files (13)

| File | What it changes | Intentional for this commit? | Belongs in artifact-preservation commit? | Risk |
|---|---|---|---|---|
| `agent-runner/src/phase-3-1-export.test.ts` | Refactors to `renderPlan` from `export-plan.ts`; deletes inline probe/review code; adds stricter `decode.ok` assertion. | No — refactor | **No** | **Medium** — changes test outcome (env-gated, default suite unaffected) |
| `agent-runner/src/wow-eval.ts` | `replayPlan()` gains optional `genreId`; default behavior byte-for-byte unchanged. | No — new parameter | **No** | Low (backwards-compatible) |
| `agent/package.json` | Adds script `test:live:creative-pilot`. | No | **No** | Low (additive) |
| `agent/src/director/creative-planning.ts` | New `applyBriefOverrides()`: dotted-path brief mutation, re-validated via `CreativeBriefSchema`, marked evaluation-only. | No — new function | **No** | Low (additive, validated) |
| `agent/src/director/creative-planning.test.ts` | 3 tests for `applyBriefOverrides`. | No | **No** | None (additive) |
| `agent/src/director/plan-edit-integrity.test.ts` | Rewires existing tests to the new map-reduce call shape (END sentinel, shifted call indices) + 4 new override tests. | No | **No** | **Medium** — existing expectations rewritten; tests now encode map-reduce behavior |
| `agent/src/host.ts` | Adds optional `toolChoice?: "auto" \| "required"` to `AIInputDirectorRequest`. Type-only. | No | **No** | Low |
| `agent/src/index.ts` | Re-exports `setPlanEditCreativeEnabled`, `setPlanEditRankingEnabled`. | No | **No** | Low (widens public API) |
| `agent/src/llm.ts` | `toolChoice` on `LLMTurnInput`; `buildOpenAIBody` emits `tool_choice` when set. | No | **No** | **Medium/High** — changes real HTTP request bodies for NIM/Groq/Workers-AI once wired |
| `agent/src/registry.ts` | Three production behavior changes in `plan_edit`: (1) map-reduce frame batching — final creative-decision call sends **no images**, only model-written text observations; (2) `toolChoice: "required"` on creative/plan-compile calls; (3) `recordDiagnosticAttempt(...)` on every provider attempt (uncapped in-memory array). Plus eval hooks (`creativeDecisionOverride`, `creativeBriefOverrides`, `onCreativeDecision`). | No — substantive feature/refactor | **No** | **High** — see §4 |
| `agent/src/turn-context.ts` | Three optional eval-only context fields + third parameter to `createTurnContext` (backward-compatible). | No | **No** | Low (additive) |
| `agent/vitest.live.config.ts` | `include` gains `src/eval/live/**/*.live.test.ts` → `test:live:providers` now also collects the creative-pilot and NIM-diagnostic live tests (both `skipIf(!KOVE_EVAL_CREATIVE_PILOT)`). | No | **No** | **Medium** — silent widening of an existing script's scope |
| `creation-schema/src/director/validate.test.ts` | 4 new tests for pre-existing `effect_timing_required` / `effect_timing_exceeds_segment` validation. No validator code touched. | Arguably Task-5.3-adjacent, still tests | **No** | Low (additive) |

---

## 4. Riskiest changes (ranked)

1. **`registry.ts`** — `_planEditCreativeEnabled` defaults to `true`, so the map-reduce rewrite hits the **production** `plan_edit` path: the final creative-decision request no longer contains any images, and every planning request pushes to an uncapped in-memory diagnostics array. Not gated by any eval flag, and not the camera-move fix.
2. **`llm.ts` + `registry.ts` `tool_choice: "required"`** — changes real request bodies to NIM/Groq/Workers-AI; a compat server that rejects `tool_choice` would fail creative planning outright (the retry loop does not cover quota/semantic rejections).
3. **`vitest.live.config.ts`** — silently widens `test:live:providers` to include eval live tests.
4. **`phase-3-1-export.test.ts` / `plan-edit-integrity.test.ts`** — existing test expectations rewritten to match new behavior; the integrity tests now assert the 3-call map-reduce shape and would fail if the batching were reverted.
5. **`wow-eval.ts`, `package.json`, `index.ts`, `host.ts`, `turn-context.ts`** — additive/compatible, low risk, but still code in a docs commit.

**Artifact duplication (in-scope for this commit):** `evaluation-files/experiments/creative-pilot-1/` and the nested `.../creative-pilot-1/creative-pilot-1-v3/` share **87 identical relative paths**; the three `analysis.json` files in both trees are byte-identical (SHA-256 verified). The commit stores ~87 artifacts twice.

---

## 5. Verdict

| Question | Answer |
|---|---|
| What does each file change? | §3.1 / §3.2 |
| Is it intentional for this commit? | 2 of 29 partially (they repair the parent's broken imports); 27 of 29 are unrelated to artifact preservation |
| Does it belong in the historical-artifact preservation commit? | **No** — none of the 29 do; the 253 `evaluation-files/` artifacts do |
| Does it contain unrelated or risky changes? | **Yes** — `registry.ts`, `llm.ts` change the production AI-director request path; `vitest.live.config.ts` changes what the live harness runs; two test files had existing expectations rewritten |
| Is "No code changes are included here" accurate? | **No** — 29 code files, +3,564/−176 |

## 6. Recommended follow-up (no history rewriting)

1. Land a correcting note (`docs: correct 453b4d64 scope note`) or PR-description amendment stating that `453b4d64` also carried the Task 4A creative-pilot harness and the `registry`/`llm`/`turn-context` wiring. Do not amend or force-push the commit.
2. Review the `registry.ts` map-reduce + `tool_choice` + diagnostic-recorder changes and land (or revert) them on `feat/monet-creative-phase-one` as their own `feat:`/`fix:` commit with tests — they are production behavior changes currently living only on a "results" branch.
3. De-duplicate the 87 shared artifact paths between `creative-pilot-1/` and `creative-pilot-1/creative-pilot-1-v3/` in a follow-up artifact commit (keep one canonical copy, record the mapping). Do not delete evidence unilaterally.

**Not done in this audit:** byte-for-byte diff of all 253 artifact files (only the 3 `analysis.json` duplicates and the path overlap were verified), and no test/typecheck run at `453b4d64` or its parent (read-only audit).
