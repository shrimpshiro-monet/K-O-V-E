# Editorial Craft Benchmark

Advisory editorial-structure diagnostics for the `CreativeDirection → EditPlan`
handoff. It checks that a compiled EditPlan actually reflects the selected
CreativeDirection, without introducing effect/transition/camera-move/text
quotas and without gating or rewriting any plan.

## Files

- `packages/agent/src/eval/editorial-structure.ts` — `inspectEditorialPlan()`
- `packages/agent/src/eval/editorial-structure.test.ts` — vitest suite
- `evaluation-files/editorial-benchmark/cases.json` — fixture cases
- `evaluation-files/editorial-benchmark/README.md` — this file

## What it checks

| Code | What it flags | Severity |
|------|---------------|----------|
| `unrealized_treatment` | A `temporalIntent` treatment (speed / camera / effect / transition / text / audio) has no corresponding structure anywhere in the plan | advisory |
| `broad_range_evidence` | Evidence cites an entire segment; a broad source range is not proof a specific moment inside it was included | advisory |
| `unplaced_transition` | A transition's `afterSegmentIndex` is non-integer, out of range, or points at the final segment | advisory |
| `unreferenced_audio` | An audio decision references an unknown video or an out-of-range source window | advisory |
| `speed_position_mismatch` | A segment plays at non-1x `speed`; placement/overlap use source duration, not the speed-adjusted runtime | advisory |

All diagnostics are `severity: "advisory"`. They are reported alongside a plan
but never reject it and never alter it.

## Run

```bash
# Single test run
pnpm --filter @kove-advanced/agent exec vitest run src/eval/editorial-structure.test.ts

# Typecheck the agent package
pnpm --filter @kove-advanced/agent typecheck
```

## Integration

`inspectEditorialPlan()` is called after EditPlan compilation in the
`plan_edit` flow, where both the selected `CreativeDirection` and the compiled
`EditPlan` are available. Its output is surfaced as advisory
`editorialDiagnostics` on the result — compilation behavior and plan validation
are unchanged.

No provider/model calls and no renders are part of this benchmark.
