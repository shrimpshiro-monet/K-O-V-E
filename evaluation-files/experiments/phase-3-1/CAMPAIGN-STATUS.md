# Phase 3.1 full campaign — status

**Status: BLOCKED (provider quota), not a creative result.**

Frozen settings: Workers AI `@cf/google/gemma-4-26b-a4b-it`, temperature 0 /
seed 1234, renderer/export settings unchanged, arm A `37bbc677…`, arm B
`aa735b0e3389075476912a87a01a23dfb2ee9fdb`. No prompts, rubric, detector or
renderer settings were changed after the smoke test.

## What ran

Arm A started with 25 combinations (5 cases × 5 prompts) × 3 runs = 75
case-runs. It stopped after **7 attempted case-runs** because Workers AI
reported `you have used up your daily free allocation of 10,000 neurons`
(HTTP 429). `runBaseline` stopped scheduling further calls, as designed.

- `arm-a/baseline.json` — status `aborted`, 7 total, 1 quota-excluded, 0 infra.
- `arm-a/baseline.rows.jsonl` — all 7 rows preserved verbatim, including the
  quota failure and the two structural failures (`camera_move_density_ok`,
  `no_timeline_gaps`).
- `arm-a/runs/` — per-run records for the rows that produced plans.
- Arm B was **not started**: the quota is shared, and starting it would add
  failures without evidence. OmniRoute was not used, so no provider mixing.

## Integrity

- The resume guard recorded the exact commit, model, prompt set, corpus hash,
  sampling config and run count in `arm-a/campaign.json`.
- Resume with the identical command after the quota resets will skip the six
  measured rows and re-run the quota row; the journal keeps the original
  failure as provenance.
- No campaign export or blind packet was generated. The smoke packet under
  `smoke/` remains the only blind-review artifact and is separate from this
  campaign.

## Do not interpret

The small arm-A sample is not evidence about A vs B. Structural failures and
the quota row must stay in the record; do not delete, re-label or replace them
with successful retries. No creative tuning until the campaign is complete and
the blind reviews are submitted.
