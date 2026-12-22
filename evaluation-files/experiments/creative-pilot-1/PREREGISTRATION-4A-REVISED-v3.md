# Task 4A.3 — Preregistration Proposal: Revised CreativeBrief Feasibility Pilot (v3)

**Date:** 2026-12-13
**Stage:** `creative-pilot-1` → `4A.3` (amended v3)
**Status:** Draft for review. Not approved. No experimental arms, provider calls, production changes, or reruns authorized by this document alone.
**Supersedes:** `PREREGISTRATION-4A-REVISED-v2.md` (SHA-256 `af0bb03ad24bc8c64ecc589b6107ec09f8c67f243c22d6d1dc17c706e30b5a3c`). That draft is preserved unchanged.
**Relationship to prior work:** This is a separately versioned preregistration artifact. The original `PREREGISTRATION-4A.md` and its run records remain unchanged and are preserved as-is.

---

## 1. Purpose

This preregistration freezes the protocol for a potential second nine-arm experiment (Task 4A.4) that tests whether the Task 3 CreativeBrief integration changes meaningful editorial decisions on real footage. It is not a creative-quality study. It answers: can the revised execution path run end-to-end, produce attributable records, render valid outputs, and support B-vs-A and C-vs-B comparisons?

The diagnostic results from Task 4A.2 are included as **feasibility evidence only**. They establish that NIM supports forced `tool_choice` for the creative-decision schema, that map-reduce batching works within NIM's image ceiling, and that targeted verification can restrain causal overreach. They do **not** establish that CreativeBrief improves editorial decisions. The successful sport-01 diagnostic is not an A/B result.

---

## 2. Corpus and prompts (unchanged from original 4A)

| Case | Category | Prompt | Genre id | Source frames (from Task 4A analysis) |
|---|---|---|---|---|
| sport-01 | sport | sport-01-genre | sports-highlight | 12 frames (video-1) |
| pod-01 | speech | pod-01-genre | podcast-clip | 32 frames (video-1) |
| multi-03 | multi | multi-03-genre | highlight-reel | 34 frames (video-1: 12, video-2: 22) |

Detailed prompts are not used. Reference media is not sampled. `pod-01` runs as a speech fixture; if inspection shows monologue, the dialogue category is recorded as not covered.

---

## 3. Arms (unchanged from original 4A)

| Arm | Creative planning | Brief injection | Decision call |
|---|---|---|---|
| A — legacy | off | none | legacy ranking + plan |
| B — full brief | on | full validated brief + selected direction | forced `tool_choice` creative call |
| C — ablation | on | B's validated decision with `brief.intent.emotionalTrajectory` set to `[]` through the `creativeDecisionOverride` path | no new creative call; reuse B's validated decision |

Fresh host and project per arm. Arms run sequentially. The creative switch is module-global.

---

## 4. C-arm ablation execution contract (frozen)

C is an ablation of a single brief field. The following is frozen to ensure only one variable changes between B and C:

1. **C starts from B's exact validated `CreativeDecision`** — the full object returned by `parseCreativeDecision` and validated against the trusted SegmentMap and indexed frames.
2. **C changes only `brief.intent.emotionalTrajectory`.** The field is set to `[]` (empty JSON array). This is the single specified representation. C does not alternate between `""`, `null`, and omission across runs.
3. **The selected direction, `directions`, `selectedDirectionId`, `brief.premise`, `brief.evidence`, and all other brief fields remain unchanged** from B's validated decision.
4. **C recompiles through the existing director** using the ablated decision (via the `creativeDecisionOverride` eval hook path).
5. **C does not call the creative planner again.** No model call is made for C's creative decision; B's validated decision is reused with the ablated field.
6. **The resulting C plan and its differences from B are recorded** in the arm record and diff report.

### 4.1 What this ablation tests (interpretation, frozen)

Removing `emotionalTrajectory` while preserving the selected direction and other brief fields tests **whether the field has an additional direct influence during compilation**. It does **not** test whether emotional trajectory influenced the original creative decision (that decision was already made by B with the field present).

This is a legitimate compilation-stage ablation, and the report must describe it accurately: "the field's direct influence during EDL compilation given a fixed selected direction," not "whether emotional trajectory shaped the creative direction."

### 4.2 Implementation check (required before execution)

Before the second run, verify that the `creativeDecisionOverride` path and `applyBriefOverrides` accept `intent.emotionalTrajectory: []` without:

- Silently rejecting the empty array,
- Applying a default value,
- Reconstructing the original value, or
- Mutating B's stored decision.

If any of these occur, the ablation is invalid and must be fixed before Task 4A.4.

---

## 5. Evidence delivery: map-reduce with targeted verification

### 5.1 Batch construction

- Input: complete set of trusted source frames per case (recorded in `analysis/<case>/frames/` and `analysis.json` from Task 4A plan stage).
- Batch size: at most 8 images per provider request (provisional transport limit; verified safe by Task 4A.2 diagnostics: 13 frames OK / 14 rejected for creative prompts, 5 OK / 6 rejected for batch-analysis prompts).
- Batches formed in timestamp order within each video, then across videos in fixed corpus order (video-1 ascending, then video-2 ascending). Order is deterministic and recorded under `batchingAlgorithmVersion`.
- Each batch receives `batchId` and ordered `frameRefs`: `{ frameId, videoId, timestamp, evidenceId, contentHash }`.
- No frame is dropped, duplicated, or re-sampled to fit a batch. More batches are created if needed, never fewer frames.

### 5.2 Batch observation statuses (required for every frame)

| Status | Meaning |
|---|---|
| `observed` | Batch model produced a structured observation for this frame. |
| `partiallyInterpretable` | Frame observed but not fully interpretable (occluded, low resolution, ambiguous action). |
| `unusable` | Frame present but cannot support any editorial claim (blank, corrupted). |
| `failedToInspect` | Batch request failed before this frame could be observed. |

Every frame in every batch must carry one of these statuses. No frame may be omitted.

### 5.3 Batch analysis pass

Each batch is sent as an independent request:
- Text: buildCreativePlanningPrompt-style instructions scoped to that batch's frames, plus the full trusted SegmentMap text (text, not images).
- Images: only that batch's frames (≤8).
- Batch prompt consistency: all batches use the same observation schema, system instructions, model, and generation parameters.
- Output: batch-level observations, one per frame ID where possible, each with observation status; plus batch-level continuity notes.
- Failed batch: recorded with error code; no synthetic observations invented.

### 5.4 Targeted verification pass (bounded budget)

**Verification budget (frozen):**

| Parameter | Value |
|---|---|
| Maximum verification requests per case | 3 |
| Maximum images per verification request | 8 |
| Claims eligible for verification | Cross-batch relationship claims only (frames from different batches) |
| Budget exhausted behavior | Remaining qualifying claims marked `unverified`; aggregation proceeds with them flagged; no extra requests |

**Deterministic claim prioritization** (applied before verification):

Claims are assigned a fixed significance rank by a **deterministic evaluator** using the claim's stated editorial consequence. The classification is recorded in the trace. Prioritization is not a model judgment.

| Rank | Significance | Definition |
|---|---|---|
| 1 | Sequence / shot order | Claim affects which shots appear in the final plan or their order |
| 2 | Climax / payoff | Claim affects the identified payoff shot or its temporal position |
| 3 | Treatment / hold duration | Claim affects effects, transitions, text, or segment duration |
| 4 | Other cross-batch relationships | Any other cross-batch editorial relationship |

**Sort order** (applied to all qualifying cross-batch claims):
1. Ascending by significance rank (rank 1 first)
2. Descending by batch distance `d`
3. Ascending by stable claim ID

**Batch distance** is defined numerically:

```
d = latest_batch_index - earliest_batch_index
```

where batch indices are 0-based positions in the deterministic batch order.

**Stable claim ID:** Each cross-batch claim receives a deterministic ID of the form `claim-{N}` where `N` is a zero-padded integer assigned in the order of entries in the aggregation response's `crossBatchClaims` array (first entry = `claim-01`, second = `claim-02`, etc.). Two implementations producing identical aggregation outputs produce identical claim IDs.

**Verification claim grouping:** One verification request may evaluate multiple related claims if they share frames within the 8-image limit. Each verification request counts as one against the 3-request budget, regardless of how many claims it evaluates.

**Verification outcomes:**

| Outcome | Meaning |
|---|---|
| `visuallyConfirmed` | Independent verification request visually confirmed the claim. |
| `visuallyRefuted` | Independent verification request visually refuted the claim. |
| `unverified` | Claim not verified (budget exhausted, or verification could not confirm/refute). |

**Independent verification requirement:** A verification request must independently inspect the original frames and assess the actual relationship being claimed. Confirming that two individual frames contain the described subjects does **not** establish that one causes, reacts to, or follows the other. The sport-01 diagnostic demonstrated this: a shocked reaction and a made basket were each individually confirmed, but the causal relationship between them was marked `unverified` because the two isolated frames could not establish temporal sequence or causation.

**Self-confirmation vs independent verification:**
- Self-confirmation: aggregation model cites a frame from its own batch and restates its earlier interpretation. Recorded but does **not** change claim status.
- Independent verification: a separate verification request re-inspects the original frame(s) with the claim text. Only independent verification changes status from `unverified` to `visuallyConfirmed` or `visuallyRefuted`.

**Unverified claims remain explicitly uncertain.** They must not silently become established facts, and they must not support an asserted observation in the final creative decision.

### 5.5 Aggregation pass

Single text-only request receiving:
- Complete SegmentMap (text).
- All batch-level observations keyed by `batchId` and `frameId`, each with observation status.
- Record of any failed/missing batches.

Output: proposed `submit_creative_decision` call (`brief`, `directions`, `selectedDirectionId`). Every footage-specific claim must cite `evidenceId` values that resolve to original frame IDs with non-`failedToInspect` observation status. Cross-batch claims must have passed targeted verification (or be marked `unverified`).

Cross-batch claims (`crossBatchClaims`) are recorded in the experimental trace alongside the decision, not as arguments to `submit_creative_decision`. The creative decision tool receives only its validated schema fields (`brief`, `directions`, `selectedDirectionId`). The production-facing schema is not extended for the experiment.

---

## 6. Missing-batch policy (primary experiment)

**Complete batch coverage is required.** If any batch fails, B fails and no valid experimental decision is produced from that case/arm.

- Partial aggregation may be retained as diagnostic information.
- Diagnostic partial results cannot produce a valid experimental decision and cannot feed into B-vs-A comparisons.

---

## 7. Evidence-reference validation (two levels)

| Level | Question | Check |
|---|---|---|
| **Referential validity** | Does the referenced frame exist in the trusted set? | Frame ID resolves to a recorded frame in `analysis.json`. |
| **Evidential support** | Was the claim actually observed or independently verified? | Observation status is not `failedToInspect`; cross-batch claims passed targeted verification or are marked `unverified`. |

A valid frame reference is **not** proof that the frame supports the claim. Only observed or independently verified evidence can support an asserted observation. These two levels remain separate.

---

## 8. Experimental controls (frozen)

### 8.1 Model and provider configuration

| Stage | Provider | Model | tool_choice | Max output tokens |
|---|---|---|---|---|
| Batch analysis | NVIDIA NIM | `nvidia/nemotron-3.5-super-vl-120b-a12b` | not applicable (no tool call) | 4096 |
| Targeted verification | NVIDIA NIM | `nvidia/nemotron-3.5-super-vl-120b-a12b` | not applicable (no tool call) | 2048 |
| Creative aggregation | NVIDIA NIM | `nvidia/nemotron-3.5-super-vl-120b-a12b` | `required` | 8192 |
| Director planning (A arm — legacy) | NVIDIA NIM | `nvidia/nemotron-3.5-super-vl-120b-a12b` | not applicable | 8192 |
| Director recompile (B arm — full brief) | NVIDIA NIM | `nvidia/nemotron-3.5-super-vl-120b-a12b` | `required` | 8192 |
| Director recompile (C arm — ablation) | NVIDIA NIM | `nvidia/nemotron-3.5-super-vl-120b-a12b` | `required` | 8192 |

**tool_choice verification requirement (pre-execution):**

Task 4A.2 diagnostics verified forced `tool_choice: "required"` for the creative-decision schema only. Before execution, verify that `tool_choice: "required"` is also accepted for the B and C director-planning requests (which use `submit_edit_plan`, a different schema). If unsupported, document the actual supported configuration in the manifest and do not silently substitute a different tool configuration.


| Parameter | Value | Applies to |
|---|---|---|
| Temperature | 0 | All model calls |
| Seed | 1234 | All model calls (where supported) |
| Max output tokens (batch analysis) | 4096 | Batch analysis pass |
| Max output tokens (targeted verification) | 2048 | Targeted verification pass |
| Max output tokens (creative aggregation) | 8192 | Creative aggregation pass |
| Max output tokens (director planning) | 8192 | Director planning / recompile |
| Max transport retries | 1 (identical payload only) | All model calls |
| Request timeout | 180 seconds | All model calls |

### 8.3 Prompt and schema identity (frozen before execution)

Before execution, the following are recorded per stage:

| Stage | Prompt hash (SHA-256) | Schema hash (SHA-256) | Schema version |
|---|---|---|---|
| Batch analysis | TBD — filled at execution | TBD — filled at execution | TBD — filled at execution |
| Targeted verification | TBD — filled at execution | TBD — filled at execution | TBD — filled at execution |
| Creative aggregation | TBD — filled at execution | TBD — filled at execution | TBD — filled at execution |
| Director planning (A arm — legacy) | TBD — filled at execution | TBD — filled at execution | TBD — filled at execution |
| Director recompile (B arm — full brief) | TBD — filled at execution | TBD — filled at execution | TBD — filled at execution |
| Director recompile (C arm — ablation) | TBD — filled at execution | TBD — filled at execution | TBD — filled at execution |

The manifest must contain the actual hashes and versions before the first experimental call; placeholder "TBD" values are not acceptable in the final manifest.

Schemas:
- Creative decision tool schema: `creativeDecisionToolSchema` (`registry.ts:598`)
- Batch observation schema: as specified in section 5.2 (observationStatus required)
- Aggregation output schema: `{"brief":{...},"directions":[...],"selectedDirectionId":"..."}` (crossBatchClaims are experimental trace metadata, not tool arguments)

### 8.4 Source-analysis and frame-set hashes

Each arm record includes:
- `analysisHash`: SHA-256 of the SegmentMap and associated trusted analysis
- `evidenceSetIdentity`: SHA-256 of ordered frame content hashes, timestamps, and video IDs
- `frameHashes`: per-frame SHA-256 of sampled JPEG bytes (from Task 4A analysis)

### 8.5 Generation parameters actually sent

The manifest records the exact generation parameters sent for every model call, including any provider-specific parameters (e.g., top_p, stop sequences, presence penalty, frequency penalty).

### 8.6 Manifest recording

The manifest records all values in sections 8.1–8.5 for every arm. Arm-level records additionally record:
- Actual model/provider used
- Actual temperature and seed
- Actual token limits
- Actual prompt/template version
- Actual retry count and timeout configuration

---

## 9. Retry semantics (frozen)

### 9.1 Known transport failures: one identical-payload retry

Applies to failures where the request is known not to have been processed by the provider:
- Connection refused
- DNS resolution failure
- TCP connect timeout before request sent
- ECONNRESET before headers sent

Policy: retry the **identical request payload** once (same model, prompt, images, parameters, token budget). Record every attempt. Maximum one retry. If the retry also fails, the request is a terminal transport failure.

### 9.2 Confirmed transient failure with no provider execution: one identical-payload retry

Applies to HTTP 5xx or 408 where the response confirms the provider did not process the request (e.g., proxy/load-balancer error, not an application error from the model endpoint).

Policy: retry the **identical request payload** once. Record every attempt. Maximum one retry.

### 9.3 Ambiguous timeout or lost response after possible processing: terminal failure

Applies when:
- The client received no response but the provider may have processed the request (ambiguous timeout)
- The response was lost in transit
- Any case where it cannot be confirmed that the provider did not execute

Policy: **terminal failure**. No retry. Preserve the attempt record (attempt number, error code, timestamp, payload hash). Do not silently treat a subsequent request as the same execution. A generic timeout error should not automatically be considered safe to retry — the classification and evidence supporting it must be recorded.

### 9.4 HTTP 429 / quota: no retry

Quota or rate-limit responses are **not** retried.

### 9.5 Semantic failure: no retry

- Missing tool call, malformed arguments, truncation, invalid evidence: final failures. No automatic regeneration.
- Regenerating to "get a better tool call" changes the experimental outcome without recording it. Forbidden.

### 9.6 Classification record

Every retry decision records:
- Failure classification (known transport / confirmed transient / ambiguous / 429 / semantic)
- Evidence supporting the classification
- Attempt number, error code, timestamp, payload hash

---

## 10. C arm identity and resume integrity

C's resume identity binds it to exactly one B decision and the exact evidence context from which it was produced.

### 10.1 Required C identity fields

| Field | Purpose |
|---|---|
| `bRunId` | Identifies the exact B execution (timestamp + attempt sequence). |
| `bDecisionHash` | SHA-256 of B's validated `CreativeDecision` object, using canonical serialization. |
| `bBriefVersion` | SHA-256 of B's brief as validated (catches brief-level changes even if direction IDs match). |
| `evidenceSetIdentity` | SHA-256 of ordered frame **content hashes**, timestamps, and video IDs used in B's batch construction. Content hashes detect frame replacement while retaining metadata. |
| `batchingAlgorithmVersion` | Version of frame ordering/grouping algorithm (catches batching changes that preserve content but alter grouping). |
| `analysisHash` | SHA-256 of the SegmentMap and associated trusted analysis. |
| `decisionSchemaVersion` | Version of the decision schema / interpretation. |

### 10.2 Canonical serialization

`bDecisionHash`, `bBriefVersion`, and `evidenceSetIdentity` use canonical JSON serialization (sorted keys, deterministic whitespace, fixed number formatting). Harmless differences in JSON key ordering do not create different hashes for semantically identical decisions.

### 10.3 Resume rule

C may resume only if its stored identity matches all required fields. A mismatch refuses to resume and records `not-run` with reason `identityMismatch`.

**If B failed or produced no decision:** C is `not-applicable` with reason `bNoValidDecision`. C is never fabricated against a different or reconstructed B decision.

---

## 11. Execution configuration and comparability limitations

A, B, and C run **sequentially**. This is acceptable for a small feasibility pilot, but the following limitations must be documented:

- **Provider drift:** The provider's behavior may change between sequential arm executions (e.g., due to load, caching, or model updates). Sequential execution does not eliminate this variable.
- **No randomization:** Arms are not randomized. Order effects (A first, then B, then C) are possible and must be reported.
- **Not a statistical evaluation:** n=1 per case per arm. No confidence intervals, p-values, or generalizable causal claims are computed.

The purpose of this pilot is to establish **whether the pipeline works and produces attributable editorial changes**, not to prove a general causal improvement in editing quality. A successful result means the infrastructure can execute and capture differences; it does not mean the integration is ready for production.

---

## 12. Feasibility criteria and verdict

### 12.1 Measurable evidence traceability

Evidence traceability is defined as:

```
traceability = (number of footage-specific claims linked to valid, observed or independently verified evidence) / (total number of footage-specific claims)
```

- A claim is "linked to valid evidence" only if its cited `evidenceId` resolves to a frame with observation status `observed` or `partiallyInterpretable`, or to a cross-batch claim marked `visuallyConfirmed`.
- Unsupported cross-batch relationships (marked `unverified`) **cannot** be counted as supported claims.
- If there are zero footage-specific claims, traceability is `N/A` (not a division-by-zero result).
- A traceability of `> 0` is necessary but not sufficient; the proportion must be reported per case and per arm.

### 12.2 B-vs-A outcome categories (per case, with precedence)

Technical failure takes precedence over all other categories. An invalid or unsupported decision cannot be classified as a valid meaningful change.

| Category | Definition | Precedence |
|---|---|---|
| Technical failure | B failed to produce a valid plan or render (tool error, creative decision missing, render failure, decode failure) | 1 (highest) |
| Invalid or unsupported decision | B's decision failed validation, lacked evidential support, or was missing | 2 |
| No meaningful change | B produced a valid plan identical to A after normalization | 3 |
| Valid but superficial change | B produced a valid plan differing only in IDs, labels, rationale text, or effect parameter noise with no rendered-path change | 4 |
| Valid and meaningful change | B produced a valid plan that differs from A in source selection, order, timing, or treatment (survives plan normalization), with evidence traceability > 0 | 5 (lowest) |

### 12.3 C-vs-B outcome categories (per case)

| Category | Definition |
|---|---|
| Mechanism demonstrated | C plan differs from B in a way attributable to the emptied `intent.emotionalTrajectory` field |
| Negative mechanism finding | C plan is unchanged or differs only superficially; the field appears not to contribute to B's decision |
| Not applicable | B produced no valid decision; C was not run |
| Technical failure | C's ablated decision failed to produce a valid plan or render |

A redundant ablation result is **recorded as a negative mechanism finding**, not a pass. It is useful evidence that the field may not be contributing to the decision. It should not be presented as evidence that the emotional-trajectory field works.

### 12.4 Overall feasibility verdict

| Verdict | Definition |
|---|---|
| `READY_FOR_FULL_EVALUATION` | All 8 feasibility criteria met (section 12.5) across all 3 cases |
| `NOT_READY` | One or more criteria failed, and the failure is diagnosable and addressable |
| `INCONCLUSIVE` | Results are ambiguous, incomplete, or compromised by execution limitations that cannot be resolved without protocol changes |

The second pilot **must not establish creative-quality readiness.** `READY_FOR_FULL_EVALUATION` means the pipeline is ready to proceed to Task 4B (human reviewer study), not that CreativeBrief is proven to improve editing.

### 12.5 Feasibility criteria

| # | Criterion | Threshold |
|---|---|---|
| 1 | Every arm completes or fails with an attributable record | 9/9 records; reasons recorded |
| 2 | Every valid plan renders to decodable H.264 + AAC | All valid plans render and decode |
| 3 | B vs A shows a meaningful, evidence-traceable change | At least one case classified "valid and meaningful change" |
| 4 | C vs B ablation result | Recorded as mechanism demonstrated, negative mechanism finding, or not applicable |
| 5 | B technical-failure rate not higher than A | B failures ≤ A failures |
| 6 | Blind packet has no arm/path identity leaks | Packet contains no arm names or source paths |
| 7 | Complete batch coverage for all B arms | All 3 B cases have zero failed batches |
| 8 | Forced tool choice succeeds on all B aggregation calls | All B calls produce valid `submit_creative_decision` |

---

## 13. Deliverables

Under `evaluation-files/experiments/creative-pilot-1/`:

- `PREREGISTRATION-4A-REVISED-v3.md` — this document (frozen before any second-stage call)
- `PREREGISTRATION-4A-REVISED-v3.sha256` — hash of this document
- `PREREGISTRATION-4A-REVISED-v2.md` — previous draft, preserved unchanged
- `PREREGISTRATION-4A-REVISED-v2.sha256` — hash of previous draft
- `PREREGISTRATION-4A-REVISED.md` — first revised draft, preserved unchanged
- `PREREGISTRATION-4A-REVISED.md.sha256` — hash of first revised draft
- `PREREGISTRATION-4A.md` — original preregistration, preserved unchanged
- `runs/*.json` — per-arm records (second stage only)
- `manifest.json` — cases, prompts, arms, models, sampling, analysis hashes, source state, execution configuration, prompt/schema hashes
- `analysis/` — per-case SegmentMaps and sampled frame hashes (from Task 4A, preserved)
- `plans/` — first and final plans
- `renders/` — MP4s plus `.report.json` probe/export records
- `diff-report.json` and `diff-report.md` — meaningful vs superficial changes, traceability, ablation outcomes
- `judge/` — supplementary vision judge results (ratings and rankings, supplementary only)
- `blind-review/` — reviewer-facing randomized packet and ratings template; mapping key stored outside packet
- `PILOT-4A-REPORT.md` — ready/not-ready verdict (from Task 4A, preserved)
- `TECHNICAL-AUDIT-FINDINGS.md` — read-only audit (from Task 4A, preserved)
- `TASK-4A-1-DESIGN.md` — design document (from Task 4A.1, preserved)

---

## 14. Diagnostic results included as feasibility evidence only

Task 4A.2 isolated diagnostics (not experimental arms):

| Diagnostic | Result | Relevance to this preregistration |
|---|---|---|
| NIM `tool_choice: "required"` | HTTP 200, tool call produced | Justifies forced tool choice in section 8.1 |
| Image ceiling (creative prompt) | 13 OK / 14 rejected | Justifies ≤8 batch limit in section 5.1 |
| Image ceiling (batch-analysis prompt) | 5 OK / 6 rejected | Confirms 8-image limit has headroom for batch prompts |
| Map-reduce batch analysis | 3 batches, all HTTP 200 | Validates batch construction and observation statuses |
| Map-reduce aggregation | Full `CreativeDecision` JSON produced | Validates aggregation pass produces creative decisions |
| Targeted verification | Claim marked `unverified` (correctly conservative) | Validates verification budget and self-confirmation vs independent verification distinction |

**These diagnostics establish infrastructure feasibility only.** They do not establish that CreativeBrief improves editorial decisions, and they are not A/B results.

---

## 15. Preservation of original 4A

The original `PREREGISTRATION-4A.md` and all Task 4A run records, manifests, analysis files, renders, and reports are preserved unchanged. The previous revised drafts (`PREREGISTRATION-4A-REVISED.md` and `PREREGISTRATION-4A-REVISED-v2.md`) are also preserved unchanged with their hashes. This v3 document is a separately versioned artifact:

- Artifact: `PREREGISTRATION-4A-REVISED-v3.md`
- Hash: computed at freeze time (see `PREREGISTRATION-4A-REVISED-v3.sha256`)
- Approval status: pending review (not approved by this document alone)

No original 4A file or previous draft is modified, deleted, or overwritten by this proposal.

---

## 16. What this preregistration deliberately does not cover

- Production director changes (all 4A code is evaluation-only or an eval-only hook).
- Changes to `DIRECTOR_CREATIVE_MAX_TOKENS` value.
- Provider selection or Groq restart (requires separate approval).
- Preregistration changes after freeze (deviations recorded in `deviations.md`).
- Creative quality claims (4A does not establish whether CreativeBrief improves editing).

---

## 17. Review requested

Please review:

1. Is the C-arm ablation execution contract (section 4) precise enough, including the interpretation clarification and implementation check?
2. Are the experimental controls (section 8) sufficiently explicit, including the provider table for B/C director recompile and frozen prompt/schema identities?
3. Is the verification prioritization (section 5.4) operationally precise — ascending rank order, deterministic evaluator, stable claim ID from array order, claim grouping per verification request?
4. Does the retry semantics (section 9) cleanly separate safely retryable transport failures from ambiguous timeouts?
5. Is the evidence traceability definition (section 12.1) measurable and the outcome precedence (section 12.2) clear?
6. Is the three-way verdict appropriate, with the explicit caveat that it does not establish creative-quality readiness?
7. Is the separation from original 4A artifacts clear?

If approved, Task 4A.4 authorizes a second nine-arm run under this preregistration. Until then, no experimental arms, provider calls for experiment data, production changes, or reruns are authorized.
