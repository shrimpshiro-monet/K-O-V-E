# Phase 3.1 campaign — alternate Workers AI account

The original campaign (`arm-a/`) was blocked by Workers AI account 1's daily
quota after 7 of 75 case-runs. Those rows are preserved untouched.

This directory is a **separate campaign** using the second Workers AI account
from local `.dev.vars`, selected via `KOVE_EVAL_CLOUDFLARE_ACCOUNT_ID` /
`KOVE_EVAL_CLOUDFLARE_API_TOKEN` environment overrides. Nothing is resumed
from account 1, so no results or failures are mixed across accounts.

Frozen across both campaigns: arm commits, prompts, rubric, sampling
(`temperature 0`, `seed 1234`), model (`@cf/google/gemma-4-26b-a4b-it`) and
renderer/export settings. Other configured options were rejected:

- OmniRoute — earlier attempt failed with bare `fetch failed`; no usable gateway.
- NVIDIA NIM — no eval client factory exists in `packages/agent`.

Provider name in reports is `workers`; account identity is recorded here only,
not in the JSON. No credentials are written to any artifact.
