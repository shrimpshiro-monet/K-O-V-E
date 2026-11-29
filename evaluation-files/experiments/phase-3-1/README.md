# Phase 3.1 — paired A/B evidence harness

Harness only. No model runs, no creative judgements, no claims of improvement.
It extends `packages/agent/src/eval/baseline.ts` (pinned sampling, `.rows.jsonl`
journal, resume, plan dumps) with a fixture selector, first-pass plan capture,
per-run evidence records, an export step and an anonymized review package.

## What is pinned

- Five corpus cases: `sport-01`, `game-01`, `pod-01`, `stream-01`, `multi-03`.
- Their three existing prompts each, plus two extra prompts on every case:
  - `Give this edit a cinematic look.` — broad creative intent. **Expected:**
    no color grade is required and none is flagged as missing.
  - `Apply a cinematic color grade with cool shadows and warm highlights.` —
    explicit grade intent. **Expected:** a plan with no grade is flagged as a
    style deficiency; a plan with a grade passes.

  These are deliberately distinct: a failure on the first prompt is not a
  regression, and a pass on it does not prove grade-intent detection.
- Three runs per combination. Provider, model and sampling (`temperature: 0`,
  `seed: 1234`) come from the existing `KOVE_EVAL_*` config at run time.
  Reports store provider/model names only — never keys.

## Worktrees and patch separation

Both arms start at the same base commit. Two patches are stored here with
SHA-256 hashes in `manifest.json`:

- `arm-shared.patch` — out-of-band `firstPassPlan` capture, harness hooks and
  fixtures. Applied to **both** arms. Plans are emitted through
  `TurnToolContext.onPlanArtifacts`, never through `result.data`, so they do not
  re-enter the outer agent's LLM context.
- `arm-b-creative.patch` — style-only revision gate, quota-free director
  prompt and their tests. Applied to **B only**. This is the sole behavioural
  difference between the arms. Unrelated uncommitted `registry.ts` changes
  stay in the shared patch, not the creative one.

```bash
bash evaluation-files/experiments/phase-3-1/prepare-worktrees.sh
```

The script creates two detached worktrees, applies the patches, commits each
arm locally and writes the exact `gitCommit` for both arms into `manifest.json`.
Both arms must use the same corpus root; point `KOVE_EVAL_PHASE31_OUT` at one
shared output directory. Each arm keeps its own `baseline.json`,
`baseline.rows.jsonl`, `runs/`, `plans/` and `renders/`. The runner also mirrors
the shared baseline plan dumps into the arm's `plans/` folder before another
arm can overwrite them.

`runArm` checks `campaign.json` on resume and refuses to continue if the
commit, model, prompt set, corpus hash, sampling config or run count changed.

### Worktree validation (already run)

Both generated worktrees were installed from the frozen lockfile using the
local pnpm store, then typechecked and tested:

```bash
pnpm install --frozen-lockfile --prefer-offline
pnpm typecheck
pnpm --filter @kove-advanced/agent exec vitest run \
  src/eval/phase-3-1-ab.test.ts src/director/plan-edit-integrity.test.ts \
  src/director/director-prompt.test.ts
pnpm --filter @kove-advanced/agent-runner exec vitest run src/phase-3-1-export.test.ts
```

Results: A 63 tests pass, B 64 pass (one extra creative regression), export
parity pass in both, typecheck clean in both. Media lives outside git and is
not checked out into a worktree; link it before running:
`rm -rf evaluation-files && ln -s <main>/evaluation-files evaluation-files`,
or point `KOVE_EVAL_CORPUS_ROOT` / `KOVE_EVAL_PHASE31_OUT` at the main tree.

## Run one arm per worktree

```bash
export KOVE_EVAL_PHASE31_OUT=/absolute/path/to/k.o.v.e/evaluation-files/experiments/phase-3-1
cd ../kove-phase31-a
KOVE_EVAL_PHASE31=1 KOVE_EVAL_PHASE31_ARM=A KOVE_EVAL_RUNS=3 \
  pnpm --filter @kove-advanced/agent test:run src/eval/phase-3-1-ab.test.ts
cd ../kove-phase31-b
KOVE_EVAL_PHASE31=1 KOVE_EVAL_PHASE31_ARM=B KOVE_EVAL_RUNS=3 \
  pnpm --filter @kove-advanced/agent test:run src/eval/phase-3-1-ab.test.ts
```

`runBaseline` already skips completed `case|run` keys on resume, so interrupted
campaigns continue with the same command. Asset validation runs first and
hard-fails on a missing source, music or reference file.

## Export the videos

Materialization is not a reviewable MP4. Export each saved final plan with the
same browser `ExportEngine` the app uses (needs Playwright Chromium;
`CHROMIUM_EXECUTABLE_PATH` optional):

```bash
KOVE_EVAL_PHASE31_EXPORT=1 \
KOVE_EVAL_PHASE31_RECORD=evaluation-files/experiments/phase-3-1/arm-b/runs/<case>--<prompt>--run0.json \
KOVE_EVAL_PHASE31_RENDER=evaluation-files/experiments/phase-3-1/arm-b/renders/<case>--<prompt>--run0.mp4 \
  pnpm --filter @kove-advanced/agent-runner test:run src/phase-3-1-export.test.ts
```

Repeat per run record. The stage uses the app's agent export settings —
project width/height/fps, mp4/h264, 12000 kbps VBR, quality 85, keyframe 2,
AAC 48 kHz/16-bit/192 kbps/2ch — through the same browser `ExportEngine`
(`MirrorCompositor`), so A and B differ only in the plan. `asset-hashes.json`
records SHA-256 for all five cases' media, music and references; the harness
verifies them before any run. Each export report stores the settings, the
MP4's SHA-256 and ffprobe duration/resolution/frame rate/audio streams.

A metadata-free `*.review.mp4` is stream-copied from each export with
`-map_metadata -1` and bitexact flags. The stage rejects the copy if
creation-time/title/comment/artist-style tags survive or if ffprobe shows any
difference in duration, dimensions, frame rate, codecs or audio streams.
The run record keeps both the original hash (`export_result.sha256`) and the
review-copy hash (`review_sha256`); blind review uses only the sanitized copy.

Exports stay local: `evaluation-files/.gitignore` excludes `*.mp4`.

## Finalize

```bash
KOVE_EVAL_PHASE31_FINALIZE=1 \
  pnpm --filter @kove-advanced/agent test:run src/eval/phase-3-1-ab.test.ts
```

Writes `comparison-report.json` and `blind-review/`:

- `review-sheet.html` — videos copied to opaque `V-XXXXXXXX.mp4` filenames,
  seven 1–5 dimensions, a preferred-video choice (including both/neither/
  undecided) and a why field; downloads JSON ratings. A/B order is reshuffled
  per pair, and no arm name appears in the page or the video path.
- `ratings-template.csv` — column layout for manual rating.
- `unblind-key.json` — cryptographically random IDs and their arm mapping;
  **keep this out of the reviewer packet**. IDs are generated once per campaign
  and reused on regeneration.

Aim for three independent reviewers per comparison. The JSON comparison report
is diagnostics only: style scores and structural counts are not human
preference. Decide from the exported videos.
