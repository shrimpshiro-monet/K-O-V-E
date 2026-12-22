# Task 4A Preregistration — CreativeBrief Feasibility Pilot

Frozen: 2026-12-12, before the first live call. This file is not edited after
the run starts; deviations go in the final report.

## Question

Can the creative path run end-to-end on real footage with identical trusted
evidence, produce meaningfully different plans, render and decode every valid
result, and generate an identity-blind packet? 4A does not establish creative
quality.

## Corpus and prompts

| Case | Category | Prompt | Genre id |
| --- | --- | --- | --- |
| sport-01 | sport | sport-01-genre (`sports-montage`) | sports-highlight |
| pod-01 | speech | pod-01-genre (`podcast-clips`) | podcast-clip |
| multi-03 | multi | multi-03-genre (`hype-montage`) | highlight-reel |

`pod-01` is recorded as a speech fixture. If inspection shows it is a
monologue, the dialogue category is not covered and is reported as missing.
Reference media is not sampled. Detailed prompts are not used.

## Arms

- **A — legacy:** creative planning off, legacy ranking on.
- **B — full brief:** creative planning on with the full validated brief.
- **C — ablation:** B's validated decision reused through the eval-only
  override, with `brief.intent.emotionalTrajectory` emptied only in the prompt
  copy. The stored decision is not mutated.

Arms run sequentially on a fresh host and project. Prompt, genre, trusted
analysis, sampling, and constraints are identical. If B has no non-empty
trajectory, C is `not-applicable` and is not run.

## Director

NVIDIA NIM `nvidia/nemotron-3.5-super-vl-120b-a12b`, temperature 0, seed 1234,
max 8192 output tokens, transport retries capped at 2. If the sport-01/A
preflight produces no usable plan, the stage is archived and restarted once on
Groq `qwen/qwen3.8-27b` with the same sampling. No model is mixed within a
stage.

## Trusted analysis

Each source is probed with ffprobe and sampled with ffmpeg: one JPEG every 10s,
floor 12, cap 32, width 480. Scene boundaries use
`select='gt(scene,0.35)'`; segments are contiguous, sub-second fragments are
dropped, the count is capped at 120 per video, and detection-free sources fall
back to 10s windows. Descriptions are media name + time range. Semantic fields
come from the recorded category (speech `talking`/dialogue, sport
`action`/high motion, mixed `b-roll`/medium). The same map and frames are used
in all arms; hashes are recorded.

## Preregistered ablation signals

Read only from the selected direction's sequence order and evidence ranges:

- **Sport:** payoff shot index and accumulated hold before it. Changed if the
  payoff moves earlier or the hold shortens by at least 0.5s.
- **Speech:** explanatory point index, reaction/setup shot count, and seconds
  before the point. Changed if any decreases.
- **Mixed:** first plan index/time from the direction's non-opening source, and
  source-video alternations. Changed if the second source enters earlier or
  alternations decrease.

If the direction has no qualifying item, the signal is `not-measurable`. If a
measurable signal does not move, report the field as redundant with the
direction; do not re-run C.

## Feasibility criteria (ready / not ready)

Ready only if all hold:

1. Every arm completes or fails with an attributable record.
2. Every valid plan renders to an MP4 that ffprobe decodes as H.264 video +
   AAC audio; non-valid arms are technical failures.
3. B vs A shows at least one meaningful, evidence-traceable plan change.
4. C vs B shows the preregistered change, or the field is `not-applicable` or
   redundant with the direction. 4A is not ready if the ablation cannot run.
5. B's technical-failure rate is not higher than A's.
6. The blind packet contains no arm names, paths, or identity leaks.

## Analysis

Report per case and aggregate: arm status, plan validity/materialization,
render decode, generic meaningful/superficial diffs (B vs A, C vs B, C vs A),
evidence traceability, and the preregistered ablation signal. Ties are allowed.
Automated judges are supplementary and cannot pass or fail 4A.

## Limitations fixed in advance

- Deterministic scene segmentation is not production vision analysis.
- n=1 per case per arm; no statistical quality claim.
- No transcripts; speech evidence is visual/time based.
- Frames-only judges cannot see motion or hear audio.
- 4A cannot substitute for the six-category, independent-reviewer 4B study.
