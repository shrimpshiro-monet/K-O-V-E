# Task 5.2 — Task 5.3 Proposal

**Status:** PROPOSED (not executed — awaiting review)

**Objective:** Test whether KOVE's legacy director can produce an editorially rich edit (beyond basic cuts) using the existing pipeline, with genre-directed planning and validated plan output.

## Prerequisites (Must Be Resolved Before 5.3)

| Blocker | Status | Required Action |
|---------|--------|-----------------|
| Effect specs lack `startOffset`/`duration` | CONFIRMED | Fix via prompt engineering (require timing in brief) before 5.3 |
| Generic segment map labels | CONFIRMED | Document as known limitation; director cannot distinguish shot types |
| Sparse frame sampling | CONFIRMED | Document as known limitation; director cannot see most moments |

## Proposed Experiment

### Input

| Parameter | Value | Rationale |
|-----------|-------|-----------|
| Case | sport-01 | Existing footage, existing analysis |
| Prompt | `"Cut a 30-second sports highlight from this Steph Curry footage. Build an editorial arc: hook with anticipation, build through gameplay, payoff with the shot going in, and land on the celebration. Use genre-appropriate effects, transitions, text overlays, camera moves, and music. Every effect must include start and end timing."` | Explicitly requests editorial treatment beyond basic cuts; requires timing on effects |
| GenreId | `sports-highlight` | Mapped from corpus label `sports-montage`; provides style palette and density targets |
| Creative planning | OFF (legacy path) | Per 5.1 constraint — no CreativeBrief |
| Ranking | ON | Legacy ranking pass enabled |
| Target duration | 30s | Genre target, not the 10s from 5.1 |

### What the Experiment Measures

1. **Can the director produce a plan with transitions, text, camera moves, effects, and audio?** (Beyond basic cuts)
2. **Do effect specs include `startOffset`/`duration`?** (Does the model follow timing instructions?)
3. **Does the plan pass validation?** (No `effect_timing_required` rejections)
4. **Does the plan materialize to the timeline?** (All segments placed)
5. **Does the render produce a valid MP4?** (H.264 + AAC decodes)
6. **Are effects/treatments visible in the rendered video?** (Frame inspection of rendered MP4)

### What Constitutes Success

| Criterion | Pass Threshold |
|-----------|---------------|
| Plan validates (no `effect_timing_required` errors) | ≥ 1 valid plan |
| At least 1 transition in plan | ≥ 1 |
| At least 1 text element | ≥ 1 |
| At least 1 camera move | ≥ 1 |
| At least 1 audio decision (music or SFX) | ≥ 1 |
| Rendered MP4 decodes | H.264 + AAC, positive duration |
| Rendered frames show visible differences between shots | Frame inspection confirms shot changes |
| Rendered frames show visible effects/titles | Frame inspection confirms treatment |

### What Constitutes Failure

| Condition | Meaning |
|-----------|---------|
| Plan fails validation (`effect_timing_required`) | Effect timing instruction not followed |
| Plan has 0 transitions, 0 text, 0 camera moves | Director did not add editorial treatment beyond cuts |
| Render fails or decode fails | Pipeline issue, not editorial |
| Rendered frames show no visible difference between shots | Treatment not visible in output |

### What Constitutes a Blocker (Stop and Reassess)

| Condition | Action |
|-----------|--------|
| Plan fails validation repeatedly (repair also fails) | Effect timing is a persistent model limitation; need code change or different approach |
| Render drops effects/text/camera moves | Materialization or compositor limitation |
| Rendered frames show no shots at all | Serious pipeline regression |

---

## Experiment Script (Planned, Not Executed)

```typescript
// Pseudocode — not yet executed
const corpus = loadCorpus(corpusPath);
const entry = corpus.find(c => c.id === "sport-01");
const prompt = {
  id: "showcase-5-3",
  type: "genre" as const,
  text: "Cut a 30-second sports highlight from this Steph Curry footage. Build an editorial arc: hook with anticipation, build through gameplay, payoff with the shot going in, and land on the celebration. Use genre-appropriate effects, transitions, text overlays, camera moves, and music. Every effect must include start and end timing."
};
const genreId = "sports-highlight";

setPlanEditCreativeEnabled(false);
setPlanEditRankingEnabled(true);

const result = await runBaselineCase({
  entry,
  prompt,
  client,
  root: corpusRoot,
  genreId,  // NEW: genre mapping
  onArtifacts: (emitted) => { capturedPlan = emitted; },
});

expect(result.ok).toBe(true);
expect(capturedPlan.finalPlan.transitions.length).toBeGreaterThan(0);
expect(capturedPlan.finalPlan.textElements.length).toBeGreaterThan(0);
expect(capturedPlan.finalPlan.segments.some(s => s.cameraMoves?.length > 0)).toBe(true);
// Verify all effects have timing
for (const seg of capturedPlan.finalPlan.segments) {
  for (const fx of seg.effectSpecs) {
    expect(fx.startOffset).toBeDefined();
    expect(fx.duration).toBeDefined();
  }
}

// Render and verify
const rendered = await renderPlan({ entry, prompt, corpusRoot, plan: capturedPlan.finalPlan, genreId, ... });
expect(rendered.decode.ok).toBe(true);
// Extract frames from rendered MP4 for visual inspection
```

### Expected Output Artifacts

| Artifact | Path |
|----------|------|
| Showcase plan (genre-driven) | `evaluation-files/plans/sport-01/showcase-5-3-run0.json` |
| Rendered MP4 | `.../renders/sport-01-showcase-5-3.mp4` |
| Render report | `.../renders/sport-01-showcase-5-3.mp4.report.json` |
| Extracted frames | `.../renders/inspection-5-3/frame_*.jpg` |
| Task 5.3 report | `.../task-5-3-report.md` |

---

## Decision Gates (Before Proceeding to 5.4)

| Gate | Condition | If Fail |
|------|-----------|---------|
| Plan validates | `result.ok === true` | Stop; investigate effect timing |
| Transitions present | `transitions.length > 0` | Stop; director not adding transitions |
| Text present | `textElements.length > 0` | Stop; director not adding text |
| Camera moves present | `segments.some(s => s.cameraMoves?.length > 0)` | Stop; director not adding camera moves |
| Render decodes | `decode.ok === true` | Stop; render pipeline issue |
| Visual inspection passes | Frames show distinct shots with treatment | Stop; visual QA issue |

---

## Constraints Honored

| Constraint | How Addressed |
|------------|---------------|
| Existing legacy director only | Yes — no new director code |
| CreativeBrief disabled | Yes — `setPlanEditCreativeEnabled(false)` |
| Existing render path | Yes — `renderPlan` + `MirrorCompositor` |
| No hardcoded sequences | Yes — director generates plan from prompt |
| No effect quotas | Yes — no arbitrary effect count requirements |
| No silent provider changes | Yes — NIM, temperature 0, seed 1234, maxTokens 8192 |
| Raw output preserved | Yes — plan JSON, render report, extracted frames all saved |
| Manual intervention disclosed | Yes — any manual adjustments will be documented |
| Media rights checked | YES — sport-01 footage is in evaluation-files corpus |

---

## Files to Create (If Task 5.3 Is Authorized)

| File | Path |
|------|------|
| Showcase plan | `evaluation-files/plans/sport-01/showcase-5-3-run0.json` |
| Rendered MP4 | `.../creative-pilot-1-v3/renders/sport-01-showcase-5-3.mp4` |
| Render report | `.../creative-pilot-1-v3/renders/sport-01-showcase-5-3.mp4.report.json` |
| Extracted frames | `.../creative-pilot-1-v3/renders/inspection-5-3/frame_*.jpg` |
| Task 5.3 report | `.../creative-pilot-1-v3/task-5-3-report.md` |

---

## Stop Conditions (Do Not Proceed to 5.4 Without)

1. Plan validates and materializes
2. Render decodes successfully (H.264 + AAC)
3. At least one transition, text element, camera move, or effect is present in the plan
4. Visual inspection confirms at least one visible difference between shots

If any stop condition fails, document the specific failure and propose a targeted fix before 5.4.
