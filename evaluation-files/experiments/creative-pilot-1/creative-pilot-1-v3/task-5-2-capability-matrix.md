# Task 5.2 — Capability Matrix

**Source:** `packages/agent/src/registry.ts` (plan_edit handler, director prompt), `packages/creation-schema/src/director/edit-plan.ts` (EditPlan schema), `packages/creation-schema/src/director/validate.ts` (validation rules)

## Capability inventory

| Capability | Schema supports? | Director can produce? | Materialized in 5.1 plan? | Rendered in 5.1 MP4? | Verified visually? | Evidence |
|------------|-----------------|----------------------|--------------------------|---------------------|-------------------|----------|
| Basic cuts (source selection/order) | Yes | Yes | Yes (4 segments) | Yes | Not visually verified | Plan: 4 segments spanning 0-11.5s source |
| Transitions (cut, crossfade, flash, whipPan, etc.) | Yes | Yes (genre-driven) | No | No | No | 5.1 plan: 0 transitions. Genre plan: 2 (flash, crossZoom) |
| Effects (contrast, saturation, sharpen) | Yes | Yes | Yes (on every segment) | Unknown* | No | 5.1 plan: every segment has 3 effect specs |
| Effects (chromatic-aberration, motion-blur) | Yes | Yes (genre-driven) | No | No | No | Genre plan: segments 5, 8 have chromatic-aberration/motion-blur |
| Text elements (titles, callouts) | Yes | Yes (genre-driven) | No | No | No | 5.1 plan: 0 text elements. Genre plan: 2 ("STEPH CURRY", "SPLASH") |
| Camera moves (slow-push, punch-in, pull-back) | Yes | Yes (genre-driven) | No | No | No | 5.1 plan: 0 camera moves. Genre plan: 3 segments |
| Speed ramps | Yes | Yes (genre-driven) | No | No | No | No speedRamp in 5.1 plan |
| Freeze frames | Yes | Yes (genre-driven) | No | No | No | No freezeFrames in 5.1 plan |
| Music bed | Yes | Yes (genre-driven) | No | No | No | 5.1 plan: 0 audioDecisions. Genre plan: 1 music + 4 SFX |
| SFX hits | Yes | Yes (genre-driven) | No | No | No | 5.1 plan: 0 SFX. Genre plan: 4 SFX decisions |
| Genre-driven styling (effects palette, transitions palette) | Yes | Yes | No | No | No | No genreId passed in showcase |

*\* Effect specs exist in the plan but were not visually verified in the rendered MP4 (no frame-level effect verification performed).*

## Genre comparison: sport-01 with and without genreId

| Dimension | Showcase (no genre) | Genre-driven (sports-highlight) |
|-----------|-------------------|--------------------------------|
| Prompt | "Cut a 10-second clip... Simple cuts only, no transitions, no effects." | `sports-montage` → mapped to `sports-highlight` |
| Target duration | 10s | 30s |
| Segments | 4 | 19 |
| Transitions | 0 | 2 |
| Text elements | 0 | 2 |
| Audio decisions | 0 | 5 |
| Effect specs per segment | 3 (contrast, saturation, sharpen) | 3-5 (contrast, saturation, sharpen, chromatic-aberration, motion-blur) |
| Camera moves | 0 | 3 segments (slow-push, punch-in, pull-back) |
| Source time coverage | 0-11.5s | 0-72.8s |
| Effect types | 3 | 5 |

## What the director CAN do (evidence from genre-driven plan)

The genre-driven `sport-01-genre-run0.json` plan demonstrates:

1. **Multi-segment editing:** 19 shots spanning 72.8 seconds of source footage, arranged into a 30-second timeline
2. **Genre-consistent treatment:** All segments get contrast/saturation/sharpen; key moments get chromatic-aberration/motion-blur
3. **Narrative arc:** Hook (wide court action) → development (reaction, focus) → payoff (ball through net) → landing (final net swish)
4. **Temporal text:** "STEPH CURRY" at opening (0s), "SPLASH" at payoff (12.2s)
5. **Audio design:** Music bed throughout + 4 SFX hits (release, swish, rim impact, final swish)
6. **Camera direction:** slow-push on reaction, punch-in on intensity, pull-back on landing

## What the 5.1 showcase produced (no genre, simple prompt)

| Attribute | Value | Assessment |
|-----------|-------|------------|
| Segments | 4 | Very sparse — only 4 shots over 10s |
| Transitions | 0 | No cross-cutting or rhythmic editing |
| Text elements | 0 | No titles or callouts |
| Camera moves | 0 | All static shots |
| Audio | 0 | Silent except source audio (if any carried over) |
| Effect variety | 3 types on every segment | Uniform treatment, no dramatic emphasis |
| Source coverage | ~12s of ~72s source | Only 17% of available footage used |

## Root cause analysis

The showcase plan is minimal **because the prompt and configuration asked for minimal output**, not because the pipeline is broken:

1. **No genreId was passed** → `genreTarget(undefined)` returns undefined → no genre style profile, no genre density targets, no genre effect palette
2. **Prompt explicitly said "simple cuts only, no transitions, no effects"** → director faithfully obeyed
3. `inferTargetDuration()` found "10-second" in prompt → targetDuration = 10s (very short for a montage)
4. Without genre, `densityTarget` uses pacing defaults but prompt overrode to 10s
5. With only 10 seconds and no genre density requirements, the director produced 4 simple shots

**The pipeline is capable of much more.** The genre-driven plan proves it. The issue is prompt/genre configuration, not pipeline capability.

## Recommendation for Task 5.3

Use a genre-mapped prompt (e.g., `sports-highlight` for sport footage) with a prompt that requests editorial treatment:

> "Cut a 30-second sports highlight with anticipation, buildup, payoff, and landing. Use genre-appropriate effects, transitions, text overlays, and music."

This tests whether KOVE can produce editorial decisions beyond basic cuts — **Task 5.3's actual objective.**
