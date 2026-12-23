# Editorial craft benchmark

This benchmark is designed to answer a question the current structural checks cannot:
**does the rendered video feel deliberately edited, and does the edit serve the footage and request?**

It reuses three existing corpus cases in `cases.json`. No new footage is fabricated and no single "golden" timeline is imposed. The same source can support multiple good edits.

## What the automated checks can establish

`packages/agent/src/eval/editorial-structure.ts` checks whether the compiled EditPlan preserves selected creative intent:

- Selected story moments are present in the compiled edit.
- The order of those moments has not been reversed.
- Explicit temporal treatments in the selected direction are actually materialized near their cited source moment.
- An explicit `none` treatment is valid. Sparse editing is not a failure.

These are integrity checks, not an aesthetic score. A plan can pass all of them and still produce a boring, confusing, ugly, or emotionally flat video.

## Human review protocol

Review the exported MP4, not just the JSON plan. Watch once at normal speed without pausing. Then watch again while inspecting the timeline and source moments.

Score each dimension from 1 to 5:

| Dimension | 1 — weak | 3 — competent | 5 — compelling |
|---|---|---|---|
| Moment selection | Mostly filler or repeated information | Useful moments, uneven hierarchy | Distinct moments; every shot earns its place |
| Opening | Slow, generic, or confusing | Understandable but not gripping | Immediate reason to keep watching |
| Sequence and payoff | Random order; no satisfying progression | Coherent sequence with a soft landing | Clear progression, surprise, escalation, or emotional resolution |
| Cut judgement | Enters late/early, clips action/words, or leaves dead time | Mostly clean, some awkward boundaries | Cuts feel inevitable; action and speech remain readable |
| Rhythm | Same duration throughout or arbitrary beat-chasing | Some pace variation | Pace breathes, accelerates, or holds for a clear reason |
| Visual treatment | Distracting, generic, or absent where needed | Consistent but not especially expressive | Framing, motion, effects, and typography each serve a moment |
| Sound | Poor levels, clipped dialogue, or arbitrary music | Understandable mix | Sound reinforces timing and emotion; silence is used deliberately |
| Ending | Abrupt or simply runs out | Clear stop | Memorable button, release, or intentional unresolved ending |

Record one concrete timestamp for every score below 3 and every score of 5. A score without a timestamp and reason is not useful feedback.

## Non-negotiable review rules

1. **Judge against the request, not a universal editing style.** A deadpan clip can be excellent with hard cuts and no effects. A hype edit may need aggressive pacing and accents.
2. **Do not reward decoration by count.** More transitions, effects, text, camera moves, or cuts do not automatically improve a video.
3. **Do not force a template.** Hook/setup/payoff is a useful vocabulary, not a mandatory sequence.
4. **Protect readability.** A full action, reaction, joke, line, or visual reveal must have enough time to register.
5. **Check the source.** Confirm the edit did not invent an event, misrepresent chronology, cut off the actual payoff, or use a frame that contradicts the stated rationale.
6. **Separate plan quality from render quality.** A sensible plan can render badly; a visually attractive render can still tell the wrong story.

## Comparison procedure

For each case:

1. Run the current director and export the MP4.
2. Preserve the prompt, model/provider, commit SHA, CreativeBrief, selected CreativeDirection, final EditPlan, render settings, and MP4 hash beside the output.
3. Create a baseline edit using the same source, target duration, and request. Do not give the baseline extra information unavailable to the director.
4. Give both videos neutral labels and review them in random order.
5. Score independently using the rubric above, then record preference and the reason for that preference.
6. Inspect disagreements between the creative direction, compiled plan, and rendered result. Fix the stage where the intent was lost; do not automatically add more prompt text.

## What counts as progress

A real improvement means reviewers prefer the new render for identifiable editorial reasons, while it still satisfies the request and preserves source truth. Structural integrity is necessary but insufficient. One strong showcase is useful evidence, not proof of general capability; repeat across the restrained, hype, and cross-source cases before claiming a general improvement.

## Current limitation

The benchmark cases reference media already declared in `evaluation-files/projects.json`. The media assets are not copied into this benchmark folder. Human review requires the corpus assets to be present locally and an actual export to exist. No provider call or render is performed by the structural unit tests.
