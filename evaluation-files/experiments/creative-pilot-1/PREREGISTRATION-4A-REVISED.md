# Task 4A.3 — Preregistration Proposal: Revised CreativeBrief Feasibility Pilot

**Date:** 2026-12-13
**Stage:** `creative-pilot-1` → `4A.3`
**Status:** Draft for review. Not approved. No experimental arms, provider calls, production changes, or reruns authorized by this document alone.
**Relationship to prior work:** This is a separately versioned preregistration artifact. The original `PREREGISTRATION-4A.md` and its run records remain unchanged and are preserved as-is. This proposal supersedes only the evidence-delivery method, failure policy, and C-resume integrity for a potential second stage.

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
| C — ablation | on | B's decision with `intent.emotionalTrajectory` emptied in prompt copy | no new creative call; reuse B's validated decision |

Fresh host and project per arm. Arms run sequentially. The creative switch is module-global.

---

## 4. Evidence delivery: map-reduce with targeted verification

### 4.1 Batch construction

- Input: complete set of trusted source frames per case (recorded in `analysis/<case>/frames/` and `analysis.json` from Task 4A plan stage).
- Batch size: at most 8 images per provider request (provisional transport limit; verified safe by Task 4A.2 diagnostics: 13 frames OK / 14 rejected for creative prompts, 5 OK / 6 rejected for batch-analysis prompts).
- Batches formed in timestamp order within each video, then across videos in fixed corpus order (video-1 ascending, then video-2 ascending). Order is deterministic and recorded under `batchingAlgorithmVersion`.
- Each batch receives `batchId` and ordered `frameRefs`: `{ frameId, videoId, timestamp, evidenceId, contentHash }`.
- No frame is dropped, duplicated, or re-sampled to fit a batch. More batches are created if needed, never fewer frames.

### 4.2 Batch observation statuses (required for every frame)

| Status | Meaning |
|---|---|
| `observed` | Batch model produced a structured observation for this frame. |
| `partiallyInterpretable` | Frame observed but not fully interpretable (occluded, low resolution, ambiguous action). |
| `unusable` | Frame present but cannot support any editorial claim (blank, corrupted). |
| `failedToInspect` | Batch request failed before this frame could be observed. |

Every frame in every batch must carry one of these statuses. No frame may be omitted.

### 4.3 Batch analysis pass

Each batch is sent as an independent request:
- Text: buildCreativePlanningPrompt-style instructions scoped to that batch's frames, plus the full trusted SegmentMap text (text, not images).
- Images: only that batch's frames (≤8).
- Batch prompt consistency: all batches use the same observation schema, system instructions, model, and generation parameters.
- Output: batch-level observations, one per frame ID where possible, each with observation status; plus batch-level continuity notes.
- Failed batch: recorded with error code; no synthetic observations invented.

### 4.4 Targeted verification pass (bounded budget)

**Verification budget (frozen):**

| Parameter | Value |
|---|---|
| Maximum verification requests per case | 3 |
| Maximum images per verification request | 8 |
| Claims eligible for verification | Cross-batch relationship claims only (frames from different batches) |
| Budget exhausted behavior | Remaining qualifying claims marked `unverified`; aggregation proceeds with them flagged; no extra requests |

**Deterministic claim prioritization** (applied before verification):

1. Rank cross-batch claims by editorial significance: claims that change shot order, hold duration, or treatment selection rank higher than claims that only describe a single shot.
2. Within equal significance, prioritize claims whose evidence IDs span the greatest batch distance (earliest batch + latest batch first).
3. Ties broken by lowest evidence ID numerically.

**Verification outcomes:**

| Outcome | Meaning |
|---|---|
| `visuallyConfirmed` | Independent verification request visually confirmed the claim. |
| `visuallyRefuted` | Independent verification request visually refuted the claim. |
| `unverified` | Claim not verified (budget exhausted, or verification could not confirm/refute). |

**Self-confirmation vs independent verification:**
- Self-confirmation: aggregation model cites a frame from its own batch and restates its earlier interpretation. Recorded but does **not** change claim status.
- Independent verification: a separate verification request re-inspects the original frame(s) with the claim text. Only independent verification changes status from `unverified` to `visuallyConfirmed` or `visuallyRefuted`.

**Unverified claims remain explicitly uncertain.** They must not silently become established facts, and they must not support an asserted observation in the final creative decision.

### 4.5 Aggregation pass

Single text-only request receiving:
- Complete SegmentMap (text).
- All batch-level observations keyed by `batchId` and `frameId`, each with observation status.
- Record of any failed/missing batches.

Output: proposed `submit_creative_decision` call (`brief`, `directions`, `selectedDirectionId`). Every footage-specific claim must cite `evidenceId` values that resolve to original frame IDs with non-`failedToInspect` observation status. Cross-batch claims must have passed targeted verification (or be marked `unverified`).

---

## 5. Missing-batch policy (primary experiment)

**Complete batch coverage is required.** If any batch fails, B fails and no valid experimental decision is produced from that case/arm.

- Partial aggregation may be retained as diagnostic information.
- Diagnostic partial results cannot produce a valid experimental decision and cannot feed into B-vs-A comparisons.

---

## 6. Evidence-reference validation (two levels)

| Level | Question | Check |
|---|---|---|
| **Referential validity** | Does the referenced frame exist in the trusted set? | Frame ID resolves to a recorded frame in `analysis.json`. |
| **Evidential support** | Was the claim actually observed or independently verified? | Observation status is not `failedToInspect`; cross-batch claims passed targeted verification or are marked `unverified`. |

A valid frame reference is **not** proof that the frame supports the claim. Only observed or independently verified evidence can support an asserted observation. These two levels remain separate.

---

## 7. Creative tool-calling contract (frozen)

### 7.1 Required tool call

The creative aggregation stage must require a valid `submit_creative_decision` call with `tool_choice: "required"`.

- Tool schema: `creativeDecisionToolSchema` (`registry.ts:598`): `brief`, `directions` (1–2 items), `selectedDirectionId`.
- Forced `tool_choice: "required"` is used because Task 4A.2 diagnostics verified NIM accepts it for this schema (HTTP 200, tool call produced).
- Validation: `parseCreativeDecision` against the trusted SegmentMap and indexed frames. Invalid decisions fail with `CREATIVE_DECISION_INVALID`; no fallback plan is generated.

### 7.2 Failure modes (all explicit, all final)

| Mode | Detection | Classification | Action |
|---|---|---|---|
| Missing tool call | No `submit_creative_decision` tool use | Semantic failure | `CREATIVE_DECISION_MISSING`; turn fails; no legacy plan fallback |
| Malformed arguments | Tool call present but fails `parseCreativeDecision` | Semantic failure | `CREATIVE_DECISION_INVALID`; issues recorded; turn fails |
| Truncation | `stopReason === "max_tokens"` with no valid tool call | Semantic failure | `CREATIVE_DECISION_MISSING`; turn fails; no silent retry |
| Invalid evidence | Cited evidence ID fails referential validity or evidential support | Semantic failure | `CREATIVE_DECISION_INVALID`; turn fails |
| Transport failure | HTTP error, timeout, ECONNRESET, fetch failed | Transport failure | Recorded with error code; batch/turn marked failed; no semantic regeneration |

Semantic failures are **not** retried. They are experimental outcomes.

### 7.3 Output budget

`DIRECTOR_CREATIVE_MAX_TOKENS` remains 8,192. Input context is bounded by batch images + SegmentMap text + batch observations. If diagnostics show truncation persists, the preregistration records the observed cap and failure policy — the cap is not silently raised.

---

## 8. Retry semantics (frozen)

### 8.1 Transport retry (strict, identical payload only)

- Applies only to network-level failures: 408, timeout, ECONNRESET, fetch failed.
- Retry the **identical request payload**: same model, prompt, images, parameters, and token budget.
- Record every attempt: attempt number, error code, timestamp, payload hash.
- Never replace a successful response with a later response.
- Quota/429 errors are **not** retried.
- Maximum one transport retry per request.

### 8.2 Ambiguous timeout (terminal failure for primary run)

- An ambiguous timeout occurs when the provider may have processed the request but the client received no response.
- Policy: treat as a **terminal failure** for the primary run. Do not retry and potentially receive a second, conflicting creative decision.
- Preserve the attempt record (attempt number, error code, timestamp, payload hash).
- Do not silently treat a subsequent request as the same execution.

### 8.3 Semantic regeneration (forbidden)

- Missing tool call, malformed arguments, truncation, invalid evidence: final failures. No automatic regeneration.
- Regenerating to "get a better tool call" changes the experimental outcome without recording it. Forbidden.

---

## 9. C arm identity and resume integrity

C's resume identity binds it to exactly one B decision and the exact evidence context from which it was produced.

### 9.1 Required C identity fields

| Field | Purpose |
|---|---|
| `bRunId` | Identifies the exact B execution (timestamp + attempt sequence). |
| `bDecisionHash` | SHA-256 of B's validated `CreativeDecision` object, using canonical serialization. |
| `bBriefVersion` | SHA-256 of B's brief as validated (catches brief-level changes even if direction IDs match). |
| `evidenceSetIdentity` | SHA-256 of ordered frame **content hashes**, timestamps, and video IDs used in B's batch construction. Content hashes detect frame replacement while retaining metadata. |
| `batchingAlgorithmVersion` | Version of frame ordering/grouping algorithm (catches batching changes that preserve content but alter grouping). |
| `analysisHash` | SHA-256 of the SegmentMap and associated trusted analysis. |
| `decisionSchemaVersion` | Version of the decision schema / interpretation. |

### 9.2 Canonical serialization

`bDecisionHash`, `bBriefVersion`, and `evidenceSetIdentity` use canonical JSON serialization (sorted keys, deterministic whitespace, fixed number formatting). Harmless differences in JSON key ordering do not create different hashes for semantically identical decisions.

### 9.3 Resume rule

C may resume only if its stored identity matches all required fields. A mismatch refuses to resume and records `not-run` with reason `identityMismatch`.

**If B failed or produced no decision:** C is `not-applicable` with reason `bNoValidDecision`. C is never fabricated against a different or reconstructed B decision.

---

## 10. Feasibility criteria (adapted from original 4A)

| Criterion | Threshold |
|---|---|
| 1. Every arm completes or fails with an attributable record | 9/9 records; reasons recorded |
| 2. Every valid plan renders to decodable H.264 + AAC | All valid plans render and decode |
| 3. B vs A shows a meaningful, evidence-traceable change | At least one meaningful change with traceable evidence |
| 4. C vs B shows the preregistered ablation change, or `not-applicable`/`redundant` | Field-level mechanism check |
| 5. B technical-failure rate not higher than A | B failures ≤ A failures |
| 6. Blind packet has no arm/path identity leaks | Packet contains no arm names or source paths |
| 7. Complete batch coverage for all B arms | All 3 B cases have zero failed batches |
| 8. Forced tool choice succeeds on all B aggregation calls | All B calls produce valid `submit_creative_decision` |

---

## 11. Deliverables

Under `evaluation-files/experiments/creative-pilot-1/`:

- `PREREGISTRATION-4A-REVISED.md` — this document (frozen before any second-stage call)
- `PREREGISTRATION-4A-REVISED.sha256` — hash of this document
- `runs/*.json` — per-arm records (second stage only)
- `manifest.json` — cases, prompts, arms, models, sampling, analysis hashes, source state
- `analysis/` — per-case SegmentMaps and sampled frame hashes (from Task 4A, preserved)
- `plans/` — first and final plans
- `renders/` — MP4s plus `.report.json` probe/export records
- `diff-report.json` and `diff-report.md` — meaningful vs superficial changes, traceability, ablation outcomes
- `judge/` — supplementary vision judge results (ratings and rankings, supplementary only)
- `blind-review/` — reviewer-facing randomized packet and ratings template; mapping key stored outside packet
- `PILOT-4A-REPORT.md` — ready/not-ready verdict (from Task 4A, preserved)
- `TECHNICAL-AUDIT-FINDINGS.md` — read-only audit (from Task 4A, preserved)

---

## 12. Diagnostic results included as feasibility evidence only

Task 4A.2 isolated diagnostics (not experimental arms):

| Diagnostic | Result | Relevance to this preregistration |
|---|---|---|
| NIM `tool_choice: "required"` | HTTP 200, tool call produced | Justifies forced tool choice in section 7.1 |
| Image ceiling (creative prompt) | 13 OK / 14 rejected | Justifies ≤8 batch limit in section 4.1 |
| Image ceiling (batch-analysis prompt) | 5 OK / 6 rejected | Confirms 8-image limit has headroom for batch prompts |
| Map-reduce batch analysis | 3 batches, all HTTP 200 | Validates batch construction and observation statuses |
| Map-reduce aggregation | Full `CreativeDecision` JSON produced | Validates aggregation pass produces creative decisions |
| Targeted verification | Claim marked `unverified` (correctly conservative) | Validates verification budget and self-confirmation vs independent verification distinction |

**These diagnostics establish infrastructure feasibility only.** They do not establish that CreativeBrief improves editorial decisions, and they are not A/B results.

---

## 13. Preservation of original 4A

The original `PREREGISTRATION-4A.md` and all Task 4A run records, manifests, analysis files, renders, and reports are preserved unchanged. This revised preregistration is a separately versioned artifact:

- Artifact: `PREREGISTRATION-4A-REVISED.md`
- Hash: computed at freeze time (see `PREREGISTRATION-4A-REVISED.sha256`)
- Approval status: pending review (not approved by this document alone)

No original 4A file is modified, deleted, or overwritten by this proposal.

---

## 14. What this preregistration deliberately does not cover

- Production director changes (all 4A code is evaluation-only or an eval-only hook).
- Changes to `DIRECTOR_CREATIVE_MAX_TOKENS` value.
- Provider selection or Groq restart (requires separate approval).
- Preregistration changes after freeze (deviations recorded in `deviations.md`).
- Creative quality claims (4A does not establish whether CreativeBrief improves editing).

---

## 15. Review requested

Please review:

1. Is the verification budget (3 requests/case, 8 images/request, cross-batch only) appropriately constrained?
2. Is deterministic claim prioritization clearly specified?
3. Is the ambiguous-timeout-as-terminal-failure policy acceptable?
4. Is forced `tool_choice: "required"` appropriately classified as verified (per Task 4A.2 diagnostics)?
5. Is the two-level evidence-reference validation sufficient?
6. Is the expanded C resume identity with canonical serialization sufficient to prevent cross-decision ablation?
7. Are the feasibility criteria appropriate for a feasibility (not quality) study?
8. Is the separation from original 4A artifacts clear?

If approved, Task 4A.4 authorizes a second nine-arm run under this preregistration. Until then, no experimental arms, provider calls for experiment data, production changes, or reruns are authorized.
