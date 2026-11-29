# Phase 3.1 campaign — third Workers AI credential set

Account 1 stopped after 7/75 case-runs on daily quota; account 2 stopped after
3/75 on quota. OmniRoute is unreachable (`localhost:20128` connection refused)
and NVIDIA NIM has no eval client factory. This campaign uses the remaining
local Workers AI credential set (`_3` keys from `.dev.vars`) via
`KOVE_EVAL_CLOUDFLARE_ACCOUNT_ID` / `KOVE_EVAL_CLOUDFLARE_API_TOKEN` overrides.

A single-probe run in `probe-3/` completed with no quota or infra failure and
no structural gate failures. This directory is a fresh campaign; no rows from
accounts 1 or 2 are resumed or merged.

Frozen: arm commits, prompts, rubric, sampling (`temperature 0`, `seed 1234`),
model (`@cf/google/gemma-4-26b-a4b-it`) and renderer/export settings. Account
choice is recorded here only; no credentials appear in any artifact.
