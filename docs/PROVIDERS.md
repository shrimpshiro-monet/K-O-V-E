# Providers and model routing

Monet can talk to more than one model vendor, and different specialists need
different abilities. This document covers how a provider is identified, how a
model earns a capability, and how each specialist is routed.

## Four separate concepts

| Concept | Example | Lives in |
| --- | --- | --- |
| Provider | Cloudflare Workers AI, Groq, NVIDIA NIM, OmniRoute | `providers/registry.ts` |
| Protocol | OpenAI chat completions, Anthropic Messages, OmniRoute SSE | `ProviderDefinition.protocol` |
| Model | `nvidia/nemotron-3.5-super-vl-120b-a12b` | requested by exact id |
| Capability | text, vision, tool calling, structured output, audio | per model, after a real probe |

A provider supporting vision says nothing about the model the user selected.
Unknown models are treated as text-only until the exact model passes a real
probe; the registry is never filled in from a vendor catalogue.

## Verified matrix

Seeded from real requests (see `packages/agent/src/providers/live/providers.live.test.ts`).
Re-run the live suite before trusting this table after a provider or model
change.

| Provider | Model | Status | Verified |
| --- | --- | --- | --- |
| Cloudflare Workers AI | `@cf/google/gemma-4-26b-a4b-it` | PASS | text, vision, toolCalling, structuredOutput |
| NVIDIA NIM | `nvidia/nemotron-3.5-super-vl-120b-a12b` | PASS | text, vision, toolCalling, structuredOutput |
| Groq | `openai/gpt-oss-120b` | PASS | text, toolCalling, structuredOutput |
| Groq | `qwen/qwen3.8-27b` | PASS | text, vision, toolCalling |
| NVIDIA NIM | `z-ai/glm-5.3-flash` | unavailable | — (every request hung) |
| Cloudflare Workers AI | `@cf/meta/llama-3.2-11b-vision-instruct` | unverified | — (Meta licence not accepted) |
| OmniRoute | `auto/coding` | unavailable | — (alias now 410 `model_shutdown`) |

OmniRoute's `/models` metadata advertises image input and `tool_calling` for
`auto/coding`, but a real vision request was rejected by the upstream model
(text-only) and the 2026-12-09 probe found the alias resolving to a shut-down
model. Gateway aliases can change their upstream model; the live suite is the
probe, not the route name. On that date the rest of the catalogue was
unreachable for gateway-config reasons, and the only responsive family
(`cfp/*`) accepted `tool_choice: "required"` and returned `200` with zero tool
calls — tools dropped silently. A 200 with no tool call is a provider failure,
not an answer.

Groq's Qwen rejects `tool_choice: "required"` with a 400, but the Chat
Completions path the specialists use does not set it, and the full perception
loop (tool call, rendered frame, image answer) passes live. Vision work
therefore prefers Groq's Qwen; NVIDIA NIM remains the fallback.

## How a specialist gets a model

`routeAgent(name, environment)` in `providers/router.ts`:

1. Reads the agent's required capabilities (below).
2. Keeps only configured models whose *exact* id has verified every required
   capability. Session-verified entries can add user models.
3. Orders by the agent's provider preference, then configuration order.
4. If nothing qualifies, returns an error naming every rejected candidate and
   why. Callers surface that error; they never fall back to a weaker model.

Fallback chains keep the same required capabilities at every leg, so a
fallback can fail but cannot silently do less. The web resolver wraps each
specialist in that chain: a thrown provider error moves to the next verified
model of the same tool protocol, and an exhausted chain surfaces the last
error rather than a weaker answer. A user pin can reorder models but cannot
remove a capability the role requires.

| Specialist | Needs |
| --- | --- |
| scout, footage, story, rhythm, reviewer, cutter, stylist, words, director | text, toolCalling |
| perception (visual critic) | vision, toolCalling |

Hosts that do not own a registry omit `EditingHost.resolveAgentClient`; their
subagents inherit the director's client. The web app always installs a
resolver, built from the configured chat model, Cloudflare fallback accounts,
NVIDIA NIM, OmniRoute, extra compatible endpoints, and optional Groq models.

The web app identifies a vendor by hostname (`providerIdForBaseUrl`) because
Groq and NIM are configured through the generic OpenAI-compatible setting. An
unknown compatible endpoint stays `openai-compatible` and is text-only for
routing purposes; it still works for ordinary director turns.

## Configuration

The web app reads `CLOUDFLARE_*`, and in dev/desktop builds also `OMNIROUTE_*`,
`NVIDIA_NIM_*`, `GROQ_*`, and `AGENT_FALLBACK_*` from the repo's `.dev.vars`,
injecting them as `VITE_*`. Hosted production builds never receive gateway
keys.

Live suites read the same file plus the environment:

| Variable | Used for |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_AI_MODEL` | Workers AI |
| `NVIDIA_NIM_API_KEY`, `NVIDIA_NIM_BASE_URL`, `NVIDIA_NIM_MODEL` | NVIDIA NIM |
| `GROQ_API_KEY`, `GROQ_BASE_URL`, `GROQ_MODELS` | Groq live provider suite |
| `GROQ_MODEL`, `VITE_GROQ_MODEL` | Groq endpoints offered to web specialist routing |
| `GROQ_TEXT_MODEL` | Groq model for the live e2e text specialists |
| `OMNIROUTE_KEY`, `OMNIROUTE_MODEL`, `OMNIROUTE_BASE_URL` | OmniRoute gateway |
| `KOVE_LIVE_STRICT=1` | fail the run when any target is missing, blocked, or failing |
| `KOVE_LIVE_REPORT` | path for the JSON matrix (default repo-root `live-provider-report.json`) |
| `KOVE_LIVE_DIRECTOR_EVAL=1` | opt in to the paid director eval |
| `FFMPEG_PATH`, `CHROMIUM_EXECUTABLE_PATH` | live e2e render dependencies |

Missing credentials are reported `NOT CONFIGURED` / `BLOCKED`, never `PASS`.
Strict mode exits non-zero when any first-class target is missing, blocked, or
failing, so it doubles as the release gate.

## Commands

| Command | What it does |
| --- | --- |
| `pnpm test` | normal suite; no network, no credentials, no cost |
| `pnpm test:live:providers` | real HTTP to every configured provider; writes the matrix |
| `pnpm test:e2e:live` | real OmniRoute/Groq specialists — parallel read-only fan-out, a real text edit, and Groq reviewing a Chromium-rendered frame |
| `pnpm test:live:all` | both live suites |
| `KOVE_LIVE_STRICT=1 pnpm test:live:all` | same, but any blocked/failed provider exits non-zero |

A provider only moves into the verified column after the live suite proves it
against the exact model: authentication, text, tool round trip, structured
output, and — when declared — real image bytes with a correct answer.

## Adding a model

1. Add the model to its provider in `PROVIDER_REGISTRY`, declaring what the
   vendor claims, with `verified: []`.
2. Run the real probe (`pnpm test:live:providers` or the settings panel).
3. Only after it passes, record the verified capabilities and `verifiedOn`.
4. Add or update a routing test if the model changes a specialist's preferred
   path.

Never mark a capability verified from documentation alone. `available: false`
keeps a listed model out of routing entirely.
