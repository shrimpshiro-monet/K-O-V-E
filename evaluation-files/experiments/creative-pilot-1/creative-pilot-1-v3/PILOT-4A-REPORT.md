# Task 4A Report — CreativeBrief Feasibility Pilot

Date: 2026-12-13
Stage: `creative-pilot-1`
Verdict: **NOT READY.** The harness ran and the export path works, but the
approved director provider could not execute two of three cases and the full
brief arm produced no decision. No B-vs-A causality or creative-quality claim is
possible from this stage.

## 1. Question

Can the Task 3 CreativeBrief path run end-to-end on real footage with identical
trusted evidence, produce meaningfully different plans, render and decode every
valid result, and generate an identity-blind packet? 4A is feasibility and
causality evidence, not a creative-quality study.

## 2. What ran

Nine arm records were produced under `runs/`. Arms ran sequentially per case on
a fresh host and project, with the same prompt, mapped genre id, trusted
analysis, and sampling.

| Case | Arm | Status | Recorded outcome |
| --- | --- | --- | --- |
| sport-01 | A | completed | Valid, materialized 14-shot / 30s plan after 6 transport attempts (500.6s) |
| sport-01 | B | failed | `CREATIVE_DECISION_MISSING`: creative call hit `max_tokens` (8192) with no `submit_creative_decision` call (75.8s) |
| sport-01 | C | not-run | B produced no validated decision |
| pod-01 | A | failed | `TOOL_ERROR`: provider 422 "input rejected by content safety screening" (1.6s) |
| pod-01 | B | failed | `CREATIVE_PLANNING_FAILED`: same provider 422 (1.8s) |
| pod-01 | C | not-run | B produced no validated decision |
| multi-03 | A | failed | `TOOL_ERROR`: same provider 422 (3.5s) |
| multi-03 | B | failed | `CREATIVE_PLANNING_FAILED`: same provider 422 (1.9s) |
| multi-03 | C | not-run | B produced no validated decision |

The director was NVIDIA NIM `nvidia/nemotron-3.5-super-vl-120b-a12b`, temperature
0, seed 1234, 8192 output tokens. No model or provider was mixed within the
stage.

## 3. Why the stage stopped

### 3.1 Provider input rejection (pod-01, multi-03)

The 422 is not an editorial result. A post-run diagnostic sent the same NIM
endpoint a trivial request with the case's own sampled frames:

- 8 frames: HTTP 200 for both `pod-01` and `multi-03`.
- 16 frames: HTTP 422 "input rejected by content safety screening" for both.
- 32 frames: HTTP 422 for both.

`pod-01` has 32 sampled frames and `multi-03` has 34; `sport-01` has 12 and was
accepted. The rejection tracks request size/image count, not the footage
content. The preregistered frame budget (up to 32 per video, one request) is
therefore not executable on this NIM endpoint. This is a provider/harness
incompatibility, not evidence that the creative brief is wrong.

### 3.2 Creative decision truncation (sport-01 B)

`sport-01/B` reached the creative-decision stage and returned `max_tokens` after
8192 output tokens without calling `submit_creative_decision`. The same model
had already produced a valid legacy plan for `sport-01/A`. This is a
model-capability failure for the creative stage at the preregistered cap, not a
content failure of a plan. Without a decision, arm C is `not-applicable`.

### 3.3 No fallback and no retry

The preregistered preflight is `sport-01/A`, and it produced a valid,
materialized plan. The Groq fallback is authorized only when that preflight
fails, so it was not triggered. The design also forbids retrying a failed
content outcome to replace it. No arms were re-run, no records were removed, and
no Groq stage was started.

## 4. Render and decode (the one valid plan)

`sport-01/A` was replayed and rendered through the extracted export module:

- 900 frames, 30.08s, 61,111,755 bytes, 1920×1080 at 30fps.
- ffprobe: H.264 video, AAC audio, 48 kHz, 2 channels; decode check passed.
- The sanitized review copy preserves probe fields and carries no identifying
  tags (only container brand and generic handler/language tags).
- Render SHA-256 and review SHA-256 are recorded in
  `renders/sport-01/A.mp4.report.json`.

This exercises the render → probe → sanitized review half of 4A on real output.
It is one clip from one arm, not a comparison.

## 5. Diffs, ablation, and blind packet

- No B plan exists, so `B vs A`, `C vs B`, and `C vs A` are unavailable in all
  three cases. `diff-report.json` records the absence; no meaningful change,
  traceability ratio, or ablation signal can be computed.
- All three C arms are `not-applicable` because B produced no decision.
- The blind packet was generated as a pipeline smoke test: one anonymous clip
  (`sport-01`, arm A), opaque media filename, no arm labels or source paths.
  The case id remains visible by design. A one-clip packet is **not** a usable
  review packet and must not be sent to reviewers.
- Supplementary vision judges were not run. With one render there is nothing to
  compare, and judge output cannot gate 4A.

## 6. Feasibility criteria

| Criterion | Result |
| --- | --- |
| 1. Every arm completes or fails with an attributable record | **Pass** — 9/9 records; reasons recorded |
| 2. Every valid plan renders to decodable H.264 + AAC | **Pass** for the only valid plan (`sport-01/A`) |
| 3. B vs A shows a meaningful, evidence-traceable change | **Fail** — B produced no plan |
| 4. C vs B shows the preregistered ablation, or is `not-applicable` | **Not exercisable** — B produced no decision |
| 5. B technical-failure rate is not higher than A | **Fail** — B 3/3, A 2/3 |
| 6. Blind packet has no arm/path identity leaks | **Pass for the smoke packet**; not a valid review packet |

Recorded feasibility reasons: no B-vs-A meaningful change, no B evidence
traceability, ablation not applicable, B technical failures exceed A.

## 7. What can and cannot be concluded

- **Can:** the eval harness produces attributable arm records, seeds the same
  trusted analysis, flips the creative path, replays a valid plan, renders a
  decodable MP4, sanitizes the review copy, and writes a no-arm-key packet.
- **Can:** the approved NIM endpoint rejects the preregistered multi-frame
  request shape and truncates the creative decision at 8192 tokens.
- **Cannot:** whether the CreativeBrief changes a meaningful editorial decision
  (no B plan), whether the ablation works (no decision), or whether either is
  better (no comparison, no reviewers).
- **Not established:** creative quality. This stage makes no quality claim.

## 8. Deviations and notes

- The preregistration names the ablated field `brief.intent.emotionalTrajectory`;
  the eval hook key is `intent.emotionalTrajectory`, resolved from the brief root.
  Arm C never ran, so this naming difference has no effect on results.
- Post-run HTTP diagnostics (8/16/32 frames) are outside the arm set and produced
  no records. They diagnose the 422; they are not an experimental arm.
- The design document was clarified after the preregistration (hook list,
  judge protocol, source-state record, C-resume identity). Those clarifications
  did not change the executed plan stage.
- Known harness gaps for any future stage: C's resume identity does not yet
  include B's decision hash, and the judge pair for a Groq director is specified
  but not implemented. Neither affected this run.

## 9. Decision needed before another stage

A second stage must be preregistered before any call; these options are not
interchangeable and none was executed.

1. **Groq restart (requires explicit approval).** Archive this NIM stage, verify
   `qwen/qwen3.8-27b` accepts the 32-frame request shape and emits the decision
   tool call, then run all nine arms on Groq. The user's rule currently allows a
   Groq restart only on preflight failure; preflight passed, so this needs an
   explicit exception.
2. **NIM with a provider-compatible request shape.** New preregistration with
   batched frames (for example ≤8 images per call, production-style carousel
   batching) and a forced/steered creative tool call. This changes the trusted
   visual evidence from the current preregistration and must be fixed before
   running.
3. **Stop at the provider finding.** Treat NIM's frame ceiling as the 4A result
   and revisit provider selection or frame batching in production. 4B remains
   blocked by its six-category corpus and independent reviewer panel regardless.

## 10. Artifacts and verification

- Preregistration: `PREREGISTRATION-4A.md`
  (sha256 `a428259cef761b1cd4b1081cddc4948f4a6e2b22f4599840158acf0ec0f214d0`).
- Records: `runs/*.json` (9 arms), `manifest.json`, `analysis/`.
- Plans: `plans/sport-01/sport-01-genre-run0.json`.
- Render: `renders/sport-01/A.mp4`, `A.review.mp4`, `A.mp4.report.json`.
- Diffs: `diff-report.json`, `diff-report.md`.
- Packet: `blind-review/packet.html`, `blind-review/media/`, `blind-key.json`
  (key outside the packet directory).
- Post summary: `post-summary.json` with source state. The manifest was written
  before the run with `commit: null` because the code is uncommitted; the
  post-summary source state identifies the evaluated tree.
- Source state: HEAD `d4b60ed4ad6ebf5e89540e3e130bc7232a1ef361`, branch
  `feat/monet-creative-phase-one`, dirty tree, tree hash
  `8b1479d55692a2b8d0969baad22eb7e4175a4bfea8b451399da851df8f2798d4`.
  Plan-stage file hashes: `creative-pilot.ts`
  `dbf12b28…`, `frames.ts` `2088e3d1…`, `baseline.ts` `83142573…`,
  `turn-context.ts` `103c8af8…`, `registry.ts` `8acbf63b…`,
  `creative-planning.ts` `a8a5fdb7…`.
- Verification: workspace typecheck passes; workspace lint passes with 0 errors
  (109 pre-existing warnings); agent tests 1186 passed, 4 failed (one documented
  pre-existing `INVALID_EDIT_PLAN` assertion and three asset tests that need
  corpus media absent from this worktree); agent-runner tests 53 passed, 22
  skipped.

No commit or push was made.
