# Task 5.2 — Artifact Inventory

**Stage:** Task 5.2 — Baseline Analysis & Pipeline Audit  
**Source:** `evaluation-files/experiments/creative-pilot-1/creative-pilot-1-v3/`  
**Worktree:** `/Users/hamza/Desktop/k.o.v.e/.worktrees/monet-creative-phase-one`

## Artifact Inventory

| # | Artifact | Actual Path | Run/Phase | Hash | Provenance | Available? |
|---|----------|-------------|-----------|------|------------|------------|
| 1 | Showcase plan (simple, legacy) | `evaluation-files/plans/sport-01/showcase-simple-run0.json` | Task 5.1 showcase run 3 | Not computed | `runBaselineCase` → `plan_edit` → `executeTool` | YES |
| 2 | Showcase MP4 | `evaluation-files/experiments/creative-pilot-1/creative-pilot-1-v3/renders/sport-01-showcase.mp4` | Task 5.1 showcase render | Not computed | `renderPlan` → `MirrorCompositor.exportVideo` | YES |
| 3 | Showcase render report | `.../creative-pilot-1-v3/renders/sport-01-showcase.mp4.report.json` | Task 5.1 showcase render | Not computed | `probeMp4` + `verifyRenderProbe` | YES |
| 4 | Showcase review MP4 | `.../creative-pilot-1-v3/renders/sport-01-showcase.review.mp4` | Task 5.1 showcase render | Not computed | `makeReviewCopy` | YES |
| 5 | Genre plan | `evaluation-files/plans/sport-01/sport-01-genre-run0.json` | Task 4A preflight (arm B, failed) | Not computed | `plan_edit` → `plan_edit` tool → `CREATIVE_DECISION_INVALID` | YES |
| 6 | Segment map (trusted analysis) | `.../creative-pilot-1-v3/analysis/sport-01/analysis.json` | Task 4A analysis | `e5650d7e9fc3...` | `sampleFootageAnalysis` | YES |
| 7 | Source frames (12) | `.../creative-pilot-1-v3/analysis/sport-01/frames/video-1/frame-*.jpg` | Task 4A sampling | Per-frame SHA256 in analysis.json | `sampleFootageAnalysis` | YES |
| 8 | Contact sheet | `.../creative-pilot-1-v3/renders/inspection/contact_sheet.jpg` | Task 5.1 inspection | Not computed | `ffmpeg fps=2,tile=5x5` | YES |
| 9 | Extracted frames (8) | `.../creative-pilot-1-v3/renders/inspection/frame_{0,2,4,6,8,9,9_5,9_8}s.jpg` | Task 5.1 inspection | Not computed | `ffmpeg -ss <t> -frames:v 1` | YES |
| 10 | Showcase log (1st attempt, FAILED) | `.../creative-pilot-1-v3/showcase.log` | Task 5.1 attempt 1 | Not computed | `vitest run` stdout | YES |
| 11 | Showcase log (2nd attempt, FAILED) | `.../creative-pilot-1-v3/showcase2.log` | Task 5.1 attempt 2 | Not computed | `vitest run` stdout | YES |
| 12 | Showcase log (3rd attempt, PASSED) | `.../creative-pilot-1-v3/showcase3.log` | Task 5.1 attempt 3 | Not computed | `vitest run` stdout | YES |
| 13 | NIM reliability diagnostic | `.../creative-pilot-1-v3/nim-reliability-diagnostic.json` | Task 4A.5 diagnostic | Not computed | `vitest run` live test | YES |
| 14 | Preflight record (NIM) | `.../creative-pilot-1-v3/preflight/nvidia-nim/runs/sport-01-A.json` | Task 4A.4 preflight | Not computed | `runCreativePilot` preflight | YES |
| 15 | Preflight record (Groq) | `.../creative-pilot-1-v3/preflight/groq/runs/sport-01-A.json` | Task 4A.4 fallback | Not computed | `runCreativePilot` fallback | YES |

### Files NOT found / not exercised

| Artifact | Expected Path | Status | Notes |
|----------|--------------|--------|-------|
| Genre-plan render | `.../creative-pilot-1-v3/renders/sport-01-genre-*.mp4` | NOT EXERCISED | Genre plan (`sport-01-genre-run0.json`) was never rendered — preflight failed before render |
| Genre render report | `.../creative-pilot-1-v3/renders/sport-01-genre-*.mp4.report.json` | NOT EXERCISED | Same as above |
| Raw provider tool calls | No raw LLM request/response log | NOT RETAINED | `host.reportAIInputTrace` exists in code but no persisted output found |
| Normalized plan (post-normalize) | No separate artifact | NOT RETAINED | `normalizeDirectorPlanInput` operates in-memory only |
| Repaired plan | No separate artifact | NOT RETAINED | `preparePlan` repair loop operates in-memory only |
| Materialized timeline state | No snapshot | NOT RETAINED | `materializeEditPlan` mutates in-memory project only |

---

## Notable Absences

1. **No genre-plan render exists.** The genre plan (`sport-01-genre-run0.json`) failed preflight validation (`INVALID_EDIT_PLAN` — effects without `startOffset`/`duration`) and was never rendered to MP4.

2. **No raw LLM output is retained.** The `requestPlan` function in `registry.ts` calls `host.reportAIInputTrace` with director requests, but no persisted trace file was found. We cannot inspect the raw LLM output that produced the genre plan's effectSpecs without `startOffset`/`duration`.

3. **No separate materialized timeline snapshot.** The plan is materialized in-memory via `materializeEditPlan` → `ActionExecutor`, but no intermediate project state is persisted.

4. **The showcase plan (`showcase-simple-run0.json`) is stored at `evaluation-files/plans/sport-01/showcase-simple-run0.json`**, NOT inside the `creative-pilot-1-v3/` directory. It was written by `runBaselineCase`'s `planCopyDir` logic to the corpus root's plans directory.
