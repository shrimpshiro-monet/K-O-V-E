# Task 5.2 — Corrected Capability Matrix

**Source:** Direct inspection of `sport-01-genre-run0.json` (genre plan, FAILED preflight), `showcase-simple-run0.json` (showcase plan, PASSED), `packages/creation-schema/src/director/edit-plan.ts` (schema), `packages/creation-schema/src/director/validate.ts` (validation rules), `packages/agent/src/registry.ts` (plan_edit handler, director-prompt.ts buildDirectorPrompt)

## Capability Matrix — Corrected

| Capability | Schema Supports? | Director Can Produce? | Materialized in 5.1 Showcase? | Rendered in 5.1 MP4? | Verified Visually? | Status |
|------------|-----------------|----------------------|------------------------------|---------------------|-------------------|--------|
| Basic cuts (source selection/order) | Yes | Yes | Yes (4 segments) | Yes | NOT TESTED | PASS |
| Transitions (cut, crossfade, flash, whipPan, etc.) | Yes | Yes | No | No | No | NOT EXERCISED |
| Basic effects (contrast, saturation, sharpen) | Yes | Yes | Yes (spec only) | No | No | NOT EXERCISED |
| Advanced effects (chromatic-aberration, motion-blur) | Yes | Yes | No | No | No | NOT EXERCISED |
| Text elements (titles, callouts) | Yes | Yes | No | No | No | NOT EXERCISED |
| Camera moves (slow-push, punch-in, pull-back) | Yes | Yes | No | No | No | NOT EXERCISED |
| Speed ramps | Yes | Yes | No | No | No | NOT EXERCISED |
| Freeze frames | Yes | Yes | No | No | No | NOT EXERCISED |
| Music bed | Yes | Yes | No | No | No | NOT EXERCISED |
| SFX hits | Yes | Yes | No | No | No | NOT EXERCISED |
| Genre-driven styling (effects palette, transitions palette) | Yes | Yes | No | No | No | NOT EXERCISED |

### Critical Distinction: Plan vs. Render vs. Verified

The genre plan (`sport-01-genre-run0.json`) contains effectSpecs, transitions, textElements, and audioDecisions. However:

1. **The plan FAILED validation** — all effect specs lack `startOffset`/`duration`, which `validateEditPlan` requires for non-color-grade effects.
2. **The plan was NEVER materialized** — `materializeEditPlan` was never called because validation failed.
3. **The plan was NEVER rendered** — no genre-plan MP4 exists.
4. **Therefore no effect, transition, text, or audio was ever verified in a rendered video.**

### Status Definitions Used

| Status | Meaning |
|--------|---------|
| PASS | Verified in rendered MP4 |
| FAIL | Explicitly rejected/failed |
| PARTIAL | Partially present (e.g., in plan but not rendered) |
| NOT IMPLEMENTED | Not in schema or code |
| NOT TESTED | Implemented but not tested |
| NOT EXERCISED | Capability exists but was not used in this run |

### Per-Capability Detail

#### Basic Cuts (source selection/order)
- Schema: Supports `sourceVideoId`, `sourceStartTime`, `sourceEndTime`, `targetPosition`
- Director: Can produce (5.1 showcase: 4 segments; genre plan: 19 segments)
- 5.1 Plan: 4 segments with source ranges 0–2, 5–8, 12–15, 20–22s
- Rendered: YES — 4 shots rendered in `sport-01-showcase.mp4`
- Verified visually: NOT TESTED (frames extracted but not visually inspected)

#### Transitions
- Schema: Supports `afterSegmentIndex`, `type`, `duration`, `type` (cut, crossfade, flash, whipPan, etc.)
- Director: Can produce (genre plan: 2 transitions — flash at segment 0, crossZoom at segment 8)
- 5.1 Plan: 0 transitions (prompt said "no transitions")
- Rendered: NO — no transitions in 5.1 MP4
- Status: NOT EXERCISED (not because director can't, but because prompt said "no transitions")

#### Effects (contrast, saturation, sharpen)
- Schema: `PlannedEffectSpec` with `type`, `params`, `intensity?`, `startOffset?`, `duration?`, `easing?`, `rationale`
- Director: CAN produce (genre plan has effectSpecs on every segment)
- Validation: REQUIRES `startOffset` AND `duration` for non-color-grade effects (contrast, saturation, sharpen are NOT color grades)
- 5.1 Plan: `effectSpecs: []` on every segment (prompt said "no effects")
- Genre Plan: Has effectSpecs but ALL lack `startOffset`/`duration` → REJECTED by validation
- Rendered: NO — no effects rendered in either 5.1 or genre plan
- Status: NOT EXERCISED (plan had them but validation rejected)

#### Effects (chromatic-aberration, motion-blur)
- Schema: Same as above
- Director: Can produce (genre plan: segment 5 has chromatic-aberration, segment 8 has motion-blur)
- Validation: Same — requires `startOffset`/`duration`, which are missing
- Rendered: NO
- Status: NOT EXERCISED

#### Text Elements
- Schema: Supports `content`, `startTime`, `duration`, `position`, `style`, `animation`, `rationale`
- Director: Can produce (genre plan has 2 text elements)
- Validation: Requires `startTime` and `duration` (present in genre plan)
- 5.1 Plan: 0 text elements (prompt said "no effects")
- Genre Plan: Has 2 text elements but plan was rejected on effect timing errors before materialization
- Rendered: NO
- Status: NOT EXERCISED

#### Camera Moves
- Schema: Supports `move` type, `intensity`, etc.
- Director: Can produce (genre plan: slow-push, punch-in, pull-back)
- 5.1 Plan: 0 camera moves
- Rendered: NO
- Status: NOT EXERCISED

#### Music Bed
- Schema: Supports `type: "music"`, `sourceVideoId`, `sourceStartTime`, `sourceEndTime`, `startTime`, `duration`, `volume`
- Director: Can produce (genre plan: music bed 0–29.5s, volume 0.7)
- 5.1 Plan: 0 audio decisions
- Rendered: NO
- Status: NOT EXERCISED

#### SFX Hits
- Schema: Supports `type: "sfx"`, `sourceVideoId`, `sourceStartTime`, `sourceEndTime`, `startTime`, `duration`, `volume`
- Director: Can produce (genre plan: 4 SFX decisions)
- 5.1 Plan: 0 audio decisions
- Rendered: NO
- Status: NOT EXERCISED

## Corrected Capability Summary

| Capability | Status | Reason |
|------------|--------|--------|
| Basic cuts | PASS | Rendered and decoded in 5.1 MP4 |
| Transitions | NOT EXERCISED | Prompt said "no transitions" |
| Basic effects (contrast/saturation/sharpen) | NOT EXERCISED | Genre plan had them but validation rejected (no timing) |
| Advanced effects | NOT EXERCISED | Same reason |
| Text elements | NOT EXERCISED | Genre plan had them but validation rejected (effect timing blocked plan) |
| Camera moves | NOT EXERCISED | Prompt said "no effects" |
| Speed ramps | NOT EXERCISED | Not in either plan |
| Freeze frames | NOT EXERCISED | Not in either plan |
| Music bed | NOT EXERCISED | Genre plan had it but plan was rejected |
| SFX hits | NOT EXERCISED | Genre plan had them but plan was rejected |

## Bottom Line

The only capability that was **actually rendered and verified** is basic cuts (4 shots from source footage). Everything else — transitions, effects, text, camera moves, audio — exists only in plan JSON that was either never materialized (genre plan, rejected at validation) or never requested (5.1 showcase, prompt said "no effects").
