# Technical Audit — Task 4A Creative Path Failures (read-only)

Source state evaluated: HEAD `d4b60ed4ad6ebf5e89540e3e130bc7232a1ef361`,
branch `feat/monet-creative-phase-one`, dirty tree (provenance recorded in
`post-summary.json` sourceState). No live provider calls were made for this
audit; every finding is from code inspection plus the already-recorded run
records and the prior 8/16/32-frame diagnostic.

## Failure 1 — NIM image-count ceiling (pod-01, multi-03)

**Recorded outcome:** both cases fail with `TOOL_ERROR`/`CREATIVE_PLANNING_FAILED`:
`nvidia-nim 422: {"error":{"message":"input rejected by content safety screening"}}`.

**Code path.** The creative decision stage builds a single user message
(`packages/agent/src/registry.ts:35011-35009`):

```ts
const creativeUserContent: string | LoopUserBlock[] = [
  { type: "text", text: "…describeDirectorPreviewFrames…\n…frameEvidence…" },
  ...sourceFrames.map((frame) => ({ type: "image", mediaType: "image/jpeg", base64: … })),
];
```

Every sampled source frame rides along as one base64 JPEG image block in the
same request. `indexSourceFrames` (`director/creative-planning.ts:58`) maps
each image to an evidence ref (`source-frame-N`) but does not reduce the image
count — all images are sent.

**Frame counts vs. NIM response (prior diagnostic):**
| Case | Sampled frames | NIM response |
|---|---|---|
| sport-01 | 12 | HTTP 200 (accepted) |
| pod-01 | 32 | HTTP 422 |
| multi-03 | 34 | HTTP 422 |

**Isolated diagnostic (not an arm):** 8 frames → HTTP 200 on both fixtures;
16 frames → HTTP 422 on both fixtures. The ceiling is between 8 and 16 images
per request, independent of footage content.

**Root cause:** single-request image count exceeds NIM's apparent per-request
image limit. The preregistered budget (up to 32 frames per video, one request)
is incompatible with this endpoint. This is an integration constraint, not an
editorial-quality finding.

## Failure 2 — Creative decision truncation (sport-01 B)

**Recorded outcome:** `CREATIVE_DECISION_MISSING`:
`Creative planning returned no structured decision (stopReason: max_tokens).`
The model filled the entire 8,192-token output budget without calling
`submit_creative_decision`.

**Code path.** `registry.ts:35011-35038`:

```ts
decisionResponse = await requestPlan(
  buildCreativePlanningPrompt(prompt, resolvedMap, frameEvidence),
  [{ role: "user", content: creativeUserContent }],
  {
    tools: toOpenAITools(["submit_creative_decision"]),
    maxTokens: DIRECTOR_CREATIVE_MAX_TOKENS,   // 8192 (registry.ts:2685)
    steer: "Call submit_creative_decision now…",
  },
);
```

Three compounding factors visible in the code:

1. **No forced tool choice.** `AIInputDirectorRequest` (`host.ts:63`) has no
   `tool_choice` field — only `system`, `messages`, `tools`, `maxTokens`. The
   creative call therefore uses the implicit `tool_choice: "auto"`, so the
   model is permitted to emit plain text instead of a tool call. Nothing in the
   request forces `submit_creative_decision`.

2. **No creative-specific retry on max_tokens.** `requestPlan`
   (`registry.ts:34872`) only retries on transient errors (408, timeout, 5xx,
   ECONNRESET, fetch failed) using `DIRECTOR_PLAN_RETRY_TOKENS = [7168, 5120]`.
   `max_tokens` is a successful completion, not an error, so no retry occurs
   and the truncated output is treated as `CREATIVE_DECISION_MISSING`.

3. **Large input payload.** `buildCreativePlanningPrompt`
   (`director/creative-planning.ts:32`) embeds the entire segment map as
   `JSON.stringify(segmentMap)` (sport-01: 28 segments) plus a `frameIndex`
   line per frame, and the user message attaches all source frames as images.
   Combined with a verbose multi-paragraph system prompt, this leaves the model
   little "reasoning room" before hitting the output cap.

**Provider note.** `providers/registry.ts:216` records that Groq's qwen rejects
`tool_choice: "required"` with a 400 (though it can call tools with `auto`).
This comment concerns Groq, not NIM, but it shows the codebase already knows
forced tool choice is not universally supported. NIM's tool-calling behavior on
the `submit_creative_decision` schema was not verified as part of 4A.

## What must change before a second nine-arm run

Prerequisite work (read-only investigation complete; design changes follow):

1. **Confirm root cause of Failure 2.** Inspect NIM's actual tool-calling
   reliability on the `submit_creative_decision` schema (isolated diagnostics,
   not arms). Determine whether the model emitted a malformed/truncated tool
   call or plain text, and whether `tool_choice` can be forced on NIM.

2. **Design frame batching.** All trusted evidence must remain accessible and
   correctly indexed across batches — no arbitrary reduction to eight frames.
   The segment map (text) already carries full evidence; the question is how
   many image blocks can accompany it per request without breaching NIM's
   ceiling, and how the creative decision stage aggregates evidence across
   batches while still producing a single decision.

3. **Revise the preregistration.** Document:
   - the changed evidence-delivery method (batching) and how all evidence stays
     indexed/citable;
   - tool-call requirements (forced choice if NIM supports it, retry behavior
     on max_tokens, output cap);
   - failure handling (what counts as preflight vs. arm failure);
   - C-resume identity including B's decision hash (currently missing).

4. **Only then** request approval for a second nine-arm run on NIM (Option 2),
   preserving the approved provider and not changing two variables at once.

## Deliberately not addressed here

- Whether CreativeBrief improves editorial decisions: 4A did not test that.
- Whether Groq would succeed: not run; preflight passed so the Groq fallback
  was not authorized.
- Any production director change: all 4A code is evaluation-only or an
  eval-only hook, inert when unset.
