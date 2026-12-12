# Monet Creative Planning Integration

## Intent

Connect the Task 2 creative decision schemas to `plan_edit` so a grounded
editorial interpretation changes the EditPlan Monet compiles, without replacing
the existing plan format or timeline lifecycle.

## Approaches

- **Replace moment ranking with a structured decision pass (chosen):** On
  frame-backed turns, the existing scouting call returns a validated brief,
  one or two directions, and a selected direction. The existing EditPlan call
  receives this decision as upstream input. This avoids an additional model
  call while making the compile dependency explicit.
- **Add a new call after ranking:** Keeps scouting and creative interpretation
  separate, but adds latency/cost and repeats analysis of the same footage.
- **Return decision and EditPlan together:** Avoids another call but cannot
  reliably ensure the decision precedes and guides the plan.

## Goals

- Use the turn's trusted SegmentMap and source frames to produce a grounded
  CreativeBrief and CreativeDirection.
- Permit one direction, or two only when the model identifies materially
  different interpretations; validate selection and every evidence reference.
- Supply the selected direction and its trade-offs to the existing EditPlan
  call, and retain the decision in out-of-band evaluation artifacts.
- Fail the frame-backed path explicitly if creative planning or validation
  fails. Preserve legacy behavior for callers without trusted frame analysis.
- Keep an internal, default-on evaluation switch to compare the legacy planner
  and creative planner with identical trusted inputs; do not expose it as a
  product rollout setting in this phase.

## Non-goals

- Replacing EditPlan, its validation, repair, materialization, rollback, or
  rendering pipeline.
- Adding agents, renderer infrastructure, mandatory narrative roles, creative
  scoring, or unlimited planning loops.
- Claiming improved model creativity from mocked outputs or plan differences
  alone. A quality claim requires paired actual renders from identical inputs.

## Constraints and acceptance

- Reuse the current provider/sub-call mechanism and trusted turn-scoped footage
  cache. Do not treat caller-supplied or stale frame data as trusted.
- Keep the existing EditPlan schema/compiler and timeline lifecycle unchanged.
- Test that selected-direction evidence changes the actual plan input/output,
  invalid evidence or selection cannot commit, and a failed planning stage
  leaves the existing timeline untouched.
- Compare the existing director and the brief-backed director on the same
  footage and prompt, and verify any candidate through the existing render
  path. Report separately what was established by automated tests versus a
  live-model paired render. A scripted plan/materialization fixture is
  integration evidence only, not proof of improved creative quality.
