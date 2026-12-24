# Curry sport-01 TikTok showcase — run preparation

Isolated run directory: `evaluation-files/editorial-showcase/curry-sport-01-tiktok/`

This is a **new, isolated run directory**. It does not reuse or overwrite the previous Task 5.x Curry showcase at
`evaluation-files/wow-reviews/curry-hero-montage/`, and it does not touch the Task 4A experiment artifacts under
`evaluation-files/experiments/creative-pilot-1/`.

## Source (actual Curry footage, preserved — not copied or modified)

- Media: `evaluation-files/High Quality Steph Curry Clips for Edits! (2024-25).mp4`
  - 1280×720, 30 fps, h264 + aac 44.1 kHz stereo, ≈72.7 s, 19,866,887 bytes
- Bound in: `project.json` (media id `curry-source`, analysisRole `source`)
- Project settings: vertical 1080×1920 @ 30 fps (TikTok)

## Prompt

`prompt.txt` — the sport-01 detailed prompt from `evaluation-files/projects.json` (top-3 Curry countdown,
45 s, burned-in number cards, hard cuts, crowd audio only).

The director makes every editorial decision (shot selection, order, timing, treatment, camera moves, count).
Nothing here hardcodes a sequence, edit, effect recipe, or camera-move count.

## Pipeline (creative-pipeline changes from f43a259c = feat/monet-creative-phase-one)

Run from the repo root:

```bash
# 1. Build the headless agent CLI (once)
pnpm --filter @kove-advanced/agent-runner build

# 2. Run one headless editing turn against the Curry project.
#    The model drives extract_segments (frame-backed footage analysis) then
#    plan_edit. plan_edit produces a CreativeDirection (selected from one or
#    two directions) and compiles it into an EditPlan. CreativeBrief
#    generation is disabled for this showcase; CreativeDirection remains
#    active and the director makes every editorial decision.
#    No render happens in this step.
KOVE_ADVANCED_DESKTOP=1 \
  node packages/agent-runner/dist/cli.cjs \
    --project evaluation-files/editorial-showcase/curry-sport-01-tiktok/project.json \
    --prompt "$(cat evaluation-files/editorial-showcase/curry-sport-01-tiktok/prompt.txt)" \
    --provider auto \
    --out evaluation-files/editorial-showcase/curry-sport-01-tiktok/project.edited.json \
    --media curry-source=/Users/hamza/Desktop/k.o.v.e/evaluation-files/High%20Quality%20Steph%20Clips%20for%20Edits!%20(2024-25).mp4
```

> The `--media` binding is required so the agent can sample real frames and build the SegmentMap.
> The path references the main checkout's gitignored footage (read-only; nothing is modified there).

## What the run produces (saved together in this directory)

| File | Contents |
|------|----------|
| `project.edited.json` | Project after the accepted EditPlan is applied (timeline + `directorPlanState`) |
| `creative-direction.json` | `CreativeDirection` (the selected direction) |
| `edit-plan.json` | Compiled `EditPlan` |
| `editorial-diagnostics.json` | `inspectEditorialPlan()` advisory warnings (never gates or rewrites the plan) |
| `run-meta.json` | Prompt, source, settings, timestamps, provider/model used |

Then the export/render step (separate, renders a vertical 1080×1920 MP4):

```bash
# 3. Render the compiled EditPlan to vertical TikTok MP4 (needs Chromium + ffprobe)
#    Implemented with the existing export-plan renderPlan (MirrorCompositor +
#    harnessExportSettings mirrored from apps/web export-job-runner), with
#    settingsOverride { width: 1080, height: 1920 }.
```

Render outputs:

| File | Contents |
|------|----------|
| `curry-sport-01-tiktok.mp4` | Vertical 1080×1920 h264/aac MP4 |
| `curry-sport-01-tiktok.review.mp4` | Metadata-stripped review copy (`-map_metadata -1`) |
| `curry-sport-01-tiktok.mp4.report.json` | Render report: probe, settings, sha256, export result, decode check |

## Restrictions honored

- No provider/model calls or renders executed here (preparation only).
- Source media and Task 5.1/5.3 artifacts preserved; nothing in `wow-reviews/curry-hero-montage/` or
  `experiments/creative-pilot-1/` is modified or reused.
- No credentials accessed or copied.
- Main checkout's uncommitted work untouched (this worktree is a separate branch at f43a259c).
- Committed as 32f055f4 on feat/editorial-craft-benchmark and pushed to origin; main checkout's uncommitted work untouched.
