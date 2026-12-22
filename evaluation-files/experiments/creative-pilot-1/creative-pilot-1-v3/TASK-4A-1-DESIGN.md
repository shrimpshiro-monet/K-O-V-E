# Task 4A.1 — Evidence-Preserving Batching and Creative-Tool Contract Design

**Date:** 2026-12-13
**Stage:** `creative-pilot-1` → `4A.1`
**Scope:** Read-only design and audit. No production code changes, no preregistration edits, no provider calls, no experiment runs, no retries.
**Status:** Revised draft for review. Task 4A.2 (isolated diagnostics) is not authorized until this design is reviewed and approved.

---

## 1. Problem statement

Task 4A failed on two independent execution problems:

1. **Input-size constraint:** NIM rejected creative-decision requests containing 16–34 sampled frames per request; 8 frames were accepted. The preregistered one-request-per-case budget (up to 32 frames per video) is not executable on this endpoint.
2. **Decision-generation constraint:** `sport-01/B` exhausted its 8,192-token output budget without calling `submit_creative_decision`. No B plan, no ablation, no causality.

This design proposes how to deliver trusted visual evidence to the creative decision stage within per-request image limits while preserving every frame’s original identity, timestamp, video ID, and evidence reference — and how to require a valid tool call rather than accepting an unstructured text response.

---

## 2. Evidence model and provenance

The design explicitly separates three layers. Conflating them is a failure mode.

| Layer | Definition | Trusted? | Source of truth |
|---|---|---|---|
| **Original visual evidence** | The actual sampled JPEG frames: per-frame image bytes, timestamp, video ID, frame index, sampling method. | Yes | `analysis/<case>/frames/*.jpg` plus `analysis.json` (recorded during Task 4A plan stage) |
| **Batch-level observations** | What a model reports about frames in a single batch: captions, continuity notes, candidate cuts, timestamps. | **No** — unverified model output | Creative-decision request response, if any |
| **Aggregated editorial evidence** | Relationships and interpretations across batches (shot order, alternations, holds, payoff position). | **No** — editorial interpretation derived from batch observations, not directly observed | Aggregation stage output; must carry per-claim provenance back to frame IDs |

**Rule:** An observation reported by the model in batch 2 is not evidence that batch 1’s frames support it. The aggregation stage must record which frame IDs support each claim; unsupported claims are labeled unverified, not promoted to fact.

**Creative discovery guardrail:** The architecture must preserve the possibility of discovering relationships between distant shots. A batching design that turns footage into disconnected captions solves the transport problem while undermining the creative problem. The targeted verification pass in section 4.4 is the mechanism that keeps cross-batch relationships visually grounded.

---

## 3. Aggregation architectures compared

Three architectures were evaluated. Map-reduke is the recommended starting point, augmented with a targeted verification pass.

### 3.1 Sequential aggregation

**Shape:** Batch 1 is analyzed. Its observations are summarized and prepended to batch 2’s prompt. Batch 2 is analyzed. The process repeats across all batches. The final batch receives the full running summary plus its own frames.

- **Evidence access:** Every original frame is visually inspected exactly once, in sequence. The model sees each frame directly (no secondhand summaries of pixels it never saw).
- **Cross-batch relationships:** Only through the running summary, which is model-generated text — unverified and potentially lossy. The model cannot re-inspect batch 1’s frames while looking at batch N’s frames.
- **Context bound:** The running summary grows with every batch. A fixed token budget forces summarization of earlier summaries, increasing information loss for later batches.
- **Failure containment:** A failure in batch k stops the chain. Later batches can still run, but without batch k’s observations (recorded as missing, not fabricated).
- **Provenance:** Clean per-frame provenance for the batch being inspected; cross-batch claims cite the summary, not the original frames directly.

**Best for:** Cases where every frame must be seen directly and batch count is small.

**Risk for 4A:** Up to 34 frames / 8 per batch = 5 batches for multi-03. The running-summary context problem is non-trivial at this scale.

### 3.2 Map-reduce aggregation

**Shape:** Each batch is analyzed independently against the same system prompt, producing batch-level observations keyed to frame IDs. A final aggregation pass receives all batch-level observations (no images) plus the trusted SegmentMap text and proposes the creative decision.

- **Evidence access:** Every original frame is visually inspected exactly once in its batch. No frame is seen twice.
- **Cross-batch relationships:** Explicitly supported in the aggregation pass, which sees every batch’s observations side by side plus the full SegmentMap. Claims can cite frame IDs from any batch.
- **Context bound:** Batches are independent, so per-request context is bounded by batch size + SegmentMap text. The aggregation pass is text-only and bounded by the number of batch observations (not image count).
- **Failure containment:** A failed batch produces a recorded missing observation; other batches proceed. The aggregation pass proceeds with available observations and records missing ones as gaps — not fabrications.
- **Provenance:** Batch observations carry source frame IDs. Aggregation claims cite those frame IDs. The aggregation itself is text-only and reproducible given the batch outputs.

**Best for 4A:** Preserves direct visual inspection of every frame while enabling cross-batch editorial reasoning in a bounded text pass.

**Fundamental limitation:** The aggregation model has not actually seen all the original frames. It has seen descriptions of those frames. It could misunderstand the relationship between frames it never viewed together (e.g., batch 1 contains a reaction, batch 4 contains the shot that caused it).

### 3.3 Hierarchical aggregation

**Shape:** Batches are grouped into tiers. Tier 1 aggregates adjacent batches into intermediate summaries. Tier 2 aggregates tier-1 outputs, and so on, until a final root aggregation produces the creative decision.

- **Evidence access:** Frames in early tiers are inspected directly; frames in later tiers are seen only through summaries. Not every frame is visually inspected by the final decision-maker.
- **Cross-batch relationships:** Supported at each tier, but each tier compresses the previous tier’s output. Information loss compounds with depth.
- **Context bound:** Good for very large evidence sets; overkill for 4A’s 12–34 frames.
- **Failure containment:** A failed tier poisons all downstream tiers unless each tier records independent missing-data flags.
- **Provenance:** Deepest chains make per-claim provenance hardest to audit; a root claim may trace through multiple layers of summarization.

**Best for:** Large-scale evidence sets (dozens to hundreds of frames), not 4A’s bounded corpus.

**Risk for 4A:** Unnecessary compression depth; provenance auditability suffers; the design adds complexity without a corresponding scale problem.

### 3.4 Recommended starting point (not an implementation decision)

**Map-reduce plus targeted verification** is the recommended starting point for Task 4A.2 diagnostics:

1. Map-reduce inspects every original frame directly once (bounded per-request images).
2. The aggregation pass proposes cross-batch relationships and editorial interpretations.
3. A **targeted verification pass** re-inspects only the original frames that aggregation claims depend on, within the per-request image limit, to confirm or refute those relationships.
4. Unverified claims remain explicitly uncertain.

This is not hierarchical aggregation. It keeps map-reduce’s independent batches and clean failure containment, then adds a bounded visual check on the aggregation’s most consequential cross-batch claims.

Sequential aggregation remains viable if diagnostics show batch independence causes context fragmentation; hierarchical aggregation is not recommended for 4A’s scale.

---

## 4. Proposed batching design (map-reduce skeleton with verification)

### 4.1 Batch construction

- Input: the complete set of trusted source frames for a case (recorded in `analysis/<case>/frames/` and `analysis.json`).
- Batch size: at most 8 images per provider request (provisional transport limit from the 8/16/32 diagnostic, **not** a production contract).
- Batches are formed in timestamp order within each video, then across videos in a fixed corpus order (e.g., video-1 frames ascending, then video-2 frames ascending). Order is deterministic and recorded under `batchingAlgorithmVersion`.
- Each batch receives a `batchId` (e.g., `batch-01`, `batch-02`) and an ordered list of `frameRefs`: `{ frameId, videoId, timestamp, evidenceId, image, contentHash }`.
- No frame is dropped, duplicated, or re-sampled to fit a batch. If a case has more frames than fit in the provider’s limit, more batches are created — not fewer frames.

### 4.2 Batch observation statuses

Every frame in every batch must receive an explicit observation status:

| Status | Meaning |
|---|---|
| `observed` | The batch model produced a structured observation for this frame. |
| `partiallyInterpretable` | The model observed the frame but could not fully interpret it (e.g., occluded, low resolution, ambiguous action). |
| `unusable` | The frame is present but cannot support any editorial claim (e.g., blank, corrupted). |
| `failedToInspect` | The batch request failed before this frame could be observed. |

No frame may be omitted from the observation record. “One observation per frame” does not imply completeness; the status field makes missing or partial information visible.

### 4.3 Batch analysis pass

Each batch is sent to the provider as an independent creative-evidence request:

- Text: `buildCreativePlanningPrompt`-style instructions scoped to that batch’s frames, plus the trusted SegmentMap text (all segments, not just those overlapping the batch — the map is text, not images).
- Images: only that batch’s frames (≤8).
- Batch prompt consistency: all batches use the same observation schema, system instructions, model, and relevant generation parameters. Otherwise batch differences become another experimental variable.
- Output: batch-level observations, one per frame ID where possible, plus batch-level continuity notes. Each observation cites its frame ID(s) and carries an observation status.
- If a batch request fails (422, transport error, timeout), the batch is recorded as `failed` with the error code; no synthetic observations are invented for its frames.

### 4.4 Targeted verification pass (bounded)

After aggregation proposes relationships and editorial interpretations:

1. **Claim identification:** The aggregation pass identifies which claims require visual confirmation (e.g., “shot A causes reaction B,” “the payoff occurs at timestamp X”). Only claims that propose a relationship between frames the model has not seen together in a single batch qualify.
2. **Frame selection:** For each qualifying claim, select the minimum set of original frames needed to confirm or refute it, respecting the per-request image limit.
3. **Verification request:** Send those frames (with the claim text) to the provider for confirmation.
4. **Outcome:** Each claim is marked `visuallyConfirmed`, `visuallyRefuted`, or `unverified`. Unverified claims remain explicitly uncertain and must not be treated as facts in the final decision.

**Verification budget (fixed before diagnostics):**

| Parameter | Value | Rationale |
|---|---|---|
| Maximum verification requests per case | 3 | Prevents the aggregation model from generating an unlimited inspection queue. |
| Maximum images per verification request | 8 | Same provisional transport limit as batch construction; never exceeds the batch ceiling. |
| Claims eligible for verification | Cross-batch relationship claims only (frames from different batches) | Same-batch claims are already directly observed; verification targets the aggregation’s blind spot. |
| Budget exhausted behavior | Remaining qualifying claims are marked `unverified`; aggregation proceeds with them flagged | No silent approval of uninspected claims; no extra requests beyond budget. |

**Self-confirmation vs independent verification:**

- **Self-confirmation:** The aggregation model cites a frame it already saw in its own batch and restates its earlier interpretation. Useful for traceability, but not independent evidence.
- **Independent verification:** A verification request re-inspects the original frame(s) with the claim text. The verification model’s response is treated as fresh evidence, not as the aggregation model confirming itself.

Both outcomes are recorded, but only independent verification changes a claim’s status from `unverified` to `visuallyConfirmed` or `visuallyRefuted`.

This keeps map-reduce’s structure while ensuring the aggregation’s most consequential cross-batch relationships are visually grounded.

### 4.5 Aggregation pass

A single text-only aggregation request receives:

- The complete SegmentMap (text).
- All batch-level observations, keyed by `batchId` and `frameId`, each with its observation status.
- A record of any failed/missing batches.

Output: a proposed `submit_creative_decision` call with `brief`, `directions`, and `selectedDirectionId`. Every footage-specific claim in the decision must cite `evidenceId` values that resolve to original frame IDs recorded in batch observations or the SegmentMap.

**Provenance rule:** If an aggregation claim cites `source-frame-7`, the trace must show that `source-frame-7` appeared in a specific batch’s observations with a non-`failedToInspect` status. If it did not, the claim is flagged unsupported.

### 4.6 Missing-batch policy (primary experiment)

For the primary 4A comparison, **complete batch coverage is required**. If any batch fails, B fails and no valid experimental decision is produced from that case/arm.

- Partial aggregation may be retained as diagnostic information.
- Diagnostic partial results cannot produce a valid experimental decision and cannot feed into B-vs-A comparisons.

### 4.7 Evidence-reference validation — two levels

| Level | Question | Check |
|---|---|---|
| **Referential validity** | Does the referenced frame exist in the trusted set? | Existing validation: frame ID resolves to a recorded frame in `analysis.json`. |
| **Evidential support** | Was the claim actually observed or independently verified? | New check: observation status is not `failedToInspect`; if the claim requires cross-batch confirmation, it has passed the targeted verification pass. |

These two levels must remain separate. A reference can be referentially valid while lacking evidential support.

### 4.8 Experiment trace records

For every creative decision attempt, record:

- `caseId`, `arm`, `attemptNumber`
- `batchCount`, `batchSizeLimit`, `frameCountTotal`
- For each batch: `batchId`, `frameIds`, `contentHashes`, `requestOutcome` (completed/failed), `errorCode`, `requestTimestamp`, `responseTokenCount` (if available)
- For each frame: `frameId`, `observationStatus`
- For each verification request: `claimText`, `frameIdsInspected`, `verificationOutcome` (`visuallyConfirmed` / `visuallyRefuted` / `unverified`)
- `aggregationOutcome`: `decisionProposed` / `missingToolCall` / `malformedArguments` / `truncated` / `transportFailure` / `incompleteBatchCoverage`
- If `decisionProposed`: the full `CreativeDecision` JSON, `selectedDirectionId`, and `decisionHash` (SHA-256 of the canonically serialized decision object)
- The evidence-set identity hash (SHA-256 of ordered frame content hashes, timestamps, and video IDs used)

---

## 5. Creative tool-calling contract

### 5.1 Required tool call

The creative stage must require a valid `submit_creative_decision` call. An unstructured text response is not a valid creative decision and must not be converted into a legacy plan.

- Tool schema: `creativeDecisionToolSchema` (`registry.ts:598`): `brief`, `directions` (1–2 items), `selectedDirectionId`.
- Validation: `parseCreativeDecision` (`director/creative-planning.ts:98`) against the trusted SegmentMap and indexed frames. Invalid decisions fail the turn with `CREATIVE_DECISION_INVALID`; no fallback plan is generated.

### 5.2 Forced tool_choice — unverified

**Fact:** `AIInputDirectorRequest` (`host.ts:63`) has fields `system`, `messages`, `tools`, `maxTokens` — no `tool_choice`.

**Fact:** `providers/registry.ts:216` records that Groq’s qwen rejects `tool_choice: "required"` with HTTP 400 (works with `auto`). This comment concerns Groq, not NIM.

**Assumption (unverified):** NIM supports `tool_choice` for the `submit_creative_decision` schema. No provider call has verified this in Task 4A.

**Design position:** The design must treat forced `tool_choice` as a capability to be verified in Task 4A.2 diagnostics, not assumed. If NIM does not support forced tool choice, the contract must rely on steering text + post-response validation + explicit failure on missing/malformed calls.

### 5.3 Failure modes (all explicit)

| Mode | Detection | Action |
|---|---|---|
| Missing tool call | Response has no `submit_creative_decision` tool use | `CREATIVE_DECISION_MISSING`; turn fails; no legacy plan fallback |
| Malformed arguments | Tool call present but arguments fail `parseCreativeDecision` | `CREATIVE_DECISION_INVALID`; issues recorded; turn fails |
| Truncation | `stopReason === "max_tokens"` with no valid tool call | `CREATIVE_DECISION_MISSING`; turn fails; no silent retry |
| Transport failure | HTTP error, timeout, 422, ECONNRESET | Recorded with error code; batch/turn marked failed; no semantic regeneration |

---

## 6. Retry semantics

### 6.1 Transport retry (strict)

- Applies only to network-level failures where the request may not have reached or been processed by the provider: 408, timeout, ECONNRESET, fetch failed.
- Retry the **identical request payload**: same model, prompt, images, parameters, and token budget.
- Record every attempt with attempt number, error code, timestamp, and payload hash.
- Never replace a successful response with a later response.
- Quota/429 errors are **not** retried (existing code comment: “Quota never retries — it would just burn the clock”).

### 6.2 Semantic failure (final)

- Missing tool call, invalid arguments, truncation, invalid evidence references: **final failures under the current policy.** No automatic regeneration.
- Regenerating the creative decision to “get a better tool call” would change the experimental outcome without recording it. Forbidden.

### 6.3 Ambiguous timeout

- The provider may have processed the request even though the client received no response.
- Record the outcome as `ambiguous`.
- A subsequent request after an ambiguous timeout is recorded as a **separate attempt under the same logical operation**, not as a replacement for the first.
- Preserve both outcomes if both are available. Select a result only under a deterministic rule:

  1. If the first attempt returns a valid response, it wins; the second is recorded but not used.
  2. If the first attempt failed and the second succeeded, the second wins.
  3. If both failed, both are recorded as failures; no result is fabricated.
  4. **Never allow whichever response arrives last to silently overwrite the other.**

- A retry after an ambiguous timeout is a transport retry only if the payload is identical; otherwise it is a new experimental attempt and must be recorded as such.

### 6.4 Semantic regeneration policy

If a preregistered retry-on-truncation policy is desired, it must be documented in Task 4A.3 and every retry recorded as a separate attempt with its own outcome. It is not part of the current design.

---

## 7. C arm identity and resume integrity

C’s resume identity must bind it to exactly one B decision and the exact evidence context from which it was produced. The current design records only model, provider, sampling, prompt, and analysis hashes — insufficient.

### 7.1 Required C identity fields

| Field | Purpose |
|---|---|
| `bRunId` | Identifies the exact B execution (timestamp + attempt sequence). |
| `bDecisionHash` | SHA-256 of B’s validated `CreativeDecision` object, using canonical serialization. |
| `bBriefVersion` | Hash of B’s brief as validated (catches brief-level changes even if direction IDs match). |
| `evidenceSetIdentity` | SHA-256 of ordered frame **content hashes**, timestamps, and video IDs used in B’s batch construction. Content hashes detect frame replacement while retaining metadata. |
| `batchingAlgorithmVersion` | Version of the frame ordering and grouping algorithm (catches changes to batching that preserve content but alter grouping). |
| `analysisHash` | SHA-256 of the SegmentMap and associated trusted analysis (identifies the analysis context). |
| `decisionSchemaVersion` | Version of the decision schema / interpretation (catches changes to the interpretation of the decision structure). |

### 7.2 Canonical serialization

`bDecisionHash` uses canonical JSON serialization (sorted keys, deterministic whitespace, fixed number formatting) so that harmless differences in JSON key ordering do not create different hashes for semantically identical decisions.

### 7.3 Resume rule

C may resume only if its stored identity matches all required fields above. A mismatch refuses to resume and records `not-run` with reason `identityMismatch`.

**If B failed or produced no decision:** C is `not-applicable` with reason `bNoValidDecision`. C is never fabricated against a different or reconstructed B decision.

---

## 8. Open assumptions for Task 4A.2 diagnostics

The following are **unverified assumptions** that diagnostics must test before any second nine-arm run:

1. NIM accepts `tool_choice` for the `submit_creative_decision` schema (unverified; Groq is known to reject `required`).
2. NIM’s per-request image ceiling is stable at 8 for batch-plus-SegmentMap prompts (diagnostic showed 8 OK / 16–34 422 on simple prompts; creative prompts include more text).
3. Map-reduce batch observations are sufficiently complete for aggregation to produce a valid decision (batch observations may omit details the aggregation needs).
4. A text-only aggregation pass plus targeted verification can cite frame IDs credibly without re-inspecting every raw pixel.
5. The targeted verification pass stays within the per-request image limit for the claims it needs to confirm.

---

## 9. What this design deliberately does not cover

- Production director changes (all 4A code is evaluation-only or an eval-only hook).
- Changes to `DIRECTOR_CREATIVE_MAX_TOKENS` value (bounded input is the proposed lever, not a larger cap).
- Provider selection or a Groq restart (Task 4A.1 is provider-agnostic on the contract; diagnostics in 4A.2 will select based on verified capability).
- Edits to `PREREGISTRATION-4A.md` or any run record.

---

## 10. Review requested

Please review:

1. Is map-reduce plus targeted verification the right starting architecture for 4A diagnostics?
2. Are the expanded C identity fields (`bRunId`, `bDecisionHash`, `bBriefVersion`, `evidenceSetIdentity`, `batchingAlgorithmVersion`, `analysisHash`, `decisionSchemaVersion`) with canonical serialization sufficient to prevent cross-decision ablation?
3. Are transport-vs-semantic retry boundaries and the ambiguous-timeout rule clear and acceptable?
4. Are the missing-batch policy, two-level evidence-reference validation, batch prompt consistency, and content-hash requirements sufficient?
5. Any missing failure mode or provenance requirement?

If approved, Task 4A.2 will run isolated diagnostics to verify NIM tool-choice support, batch ceiling stability on creative prompts, and map-reduce aggregation completeness — with no experimental arms.
