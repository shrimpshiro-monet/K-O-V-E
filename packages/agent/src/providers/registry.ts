/**
 * Central provider / model registry.
 *
 * Four things the old code conflated, kept separate here:
 *
 * - **Provider** — the vendor or gateway you have an account with (Cloudflare,
 *   Groq, NVIDIA NIM, OmniRoute, a self-hosted compatible endpoint).
 * - **Protocol** — the wire format used to talk to it (OpenAI chat
 *   completions, Anthropic Messages, or OmniRoute's SSE-folding variant).
 * - **Model** — the id actually sent in the request body.
 * - **Capabilities** — what that model can do, per model, verified.
 *
 * The distinction matters for routing: a provider offering *some* vision model
 * says nothing about the model the user configured. A capability only counts
 * as usable when the exact model passed a real probe; `verifiedOn` records the
 * date of that probe so a stale claim can be re-tested instead of trusted
 * forever.
 */

/** Vendor/gateway identity. Never conflated with the protocol below. */
export type ProviderId =
  | "cloudflare"
  | "nvidia-nim"
  | "groq"
  | "omniroute"
  | "openai-compatible"
  | "anthropic-compatible";

/** Wire format. `omniroute` is OpenAI-shaped but relays SSE, so its own transport. */
export type ProviderProtocol = "openai" | "anthropic" | "omniroute";

export const CAPABILITY_KEYS = [
  "text",
  "vision",
  "toolCalling",
  "structuredOutput",
  "audio",
] as const;

export type CapabilityKey = (typeof CAPABILITY_KEYS)[number];

export type ModelCapabilities = Readonly<Record<CapabilityKey, boolean>>;

export const TEXT_ONLY: ModelCapabilities = {
  text: true,
  vision: false,
  toolCalling: false,
  structuredOutput: false,
  audio: false,
};

export interface ModelDefinition {
  /** Exact id sent in the request body. */
  readonly id: string;
  readonly label: string;
  /** What this model claims to support. Routing only uses verified entries. */
  readonly capabilities: ModelCapabilities;
  /** Capabilities that passed a real request against this exact model. */
  readonly verified: readonly CapabilityKey[];
  /** ISO date of the last real verification. Absent = never verified. */
  readonly verifiedOn?: string;
  readonly contextTokens?: number;
  readonly maxOutputTokens?: number;
  /** False when the provider lists the model but rejects or hangs on it. */
  readonly available?: boolean;
  readonly notes?: string;
}

export interface ProviderDefinition {
  readonly id: ProviderId;
  readonly label: string;
  readonly protocol: ProviderProtocol;
  /** Production endpoint. User-configurable providers leave this undefined. */
  readonly baseUrl?: string;
  /** How credentials are presented. */
  readonly auth: "bearer" | "account-token" | "none";
  readonly models: readonly ModelDefinition[];
  /** True when the model catalogue lives on the gateway, not here. */
  readonly gatewayModels?: boolean;
  readonly retry: { readonly retries: number; readonly baseDelayMs?: number };
  readonly timeoutMs: number;
  readonly docsUrl?: string;
}

/** Credentials resolved at runtime. Never logged, never serialized. */
export interface ProviderCredentials {
  readonly providerId: ProviderId;
  readonly apiKey: string;
  /** Cloudflare account id / compatible base URL; absent for fixed endpoints. */
  readonly accountId?: string;
  readonly baseUrl?: string;
}

export interface ProviderConfig {
  readonly provider: ProviderDefinition;
  readonly credentials: ProviderCredentials;
  /** Model ids the user configured for this provider, in preference order. */
  readonly models: readonly string[];
}

export type ProviderConnectionState =
  | "not-configured"
  | "configured"
  | "connected"
  | "missing-capabilities"
  | "degraded"
  | "failed";

export interface ProviderStatus {
  readonly providerId: ProviderId;
  readonly state: ProviderConnectionState;
  readonly testedAt?: string;
  readonly latencyMs?: number;
  /** Human explanation: why a model cannot take a task, or what failed. */
  readonly detail?: string;
  readonly models: readonly ModelDefinition[];
}

const caps = (
  overrides: Partial<Record<CapabilityKey, boolean>>,
): ModelCapabilities => ({ ...TEXT_ONLY, ...overrides });

const ALL: readonly CapabilityKey[] = CAPABILITY_KEYS;

/**
 * Seeded from real probes run 2026-12-07 (see
 * `packages/agent/src/providers/live/providers.live.test.ts`, which re-runs
 * them). Nothing in here is inferred from a vendor's model catalogue: a model
 * appears with a capability only after that exact model produced a correct
 * answer for it.
 */
export const PROVIDER_REGISTRY: Readonly<Record<ProviderId, ProviderDefinition>> = {
  cloudflare: {
    id: "cloudflare",
    label: "Cloudflare Workers AI",
    protocol: "openai",
    baseUrl: "https://api.cloudflare.com/client/v4/accounts/{accountId}/ai/v1",
    auth: "account-token",
    retry: { retries: 3 },
    timeoutMs: 120_000,
    docsUrl: "https://developers.cloudflare.com/workers-ai/",
    models: [
      {
        id: "@cf/google/gemma-4-26b-a4b-it",
        label: "Gemma 4 26B (Workers AI)",
        capabilities: caps({ vision: true, toolCalling: true, structuredOutput: true }),
        verified: ALL,
        verifiedOn: "2026-12-07",
        notes:
          "Correctly named the three colours in the probe image and returned a schema-valid JSON object. Slow (7-20s) and puts prose in `reasoning_content`.",
      },
      {
        id: "@cf/meta/llama-3.2-11b-vision-instruct",
        label: "Llama 3.2 11B Vision (Workers AI)",
        capabilities: caps({ vision: true }),
        verified: [],
        notes:
          "Frame-worker default. Workers AI rejects calls until the Meta community licence is accepted with the 'agree' prompt, so it has no verified capabilities here.",
      },
    ],
  },
  "nvidia-nim": {
    id: "nvidia-nim",
    label: "NVIDIA NIM",
    protocol: "openai",
    baseUrl: "https://integrate.api.nvidia.com/v1",
    auth: "bearer",
    retry: { retries: 2 },
    timeoutMs: 180_000,
    docsUrl: "https://build.nvidia.com/",
    models: [
      {
        id: "nvidia/nemotron-3.5-super-vl-120b-a12b",
        label: "Nemotron 3.5 Super VL 120B",
        capabilities: caps({ vision: true, toolCalling: true, structuredOutput: true }),
        verified: ALL,
        verifiedOn: "2026-12-07",
        notes: "Fast (~1-2s). Returned a valid tool call and a schema-valid object in the probe.",
      },
      {
        id: "z-ai/glm-5.3-flash",
        label: "GLM 5.3 Flash",
        capabilities: caps({ toolCalling: true, structuredOutput: true }),
        verified: [],
        available: false,
        notes:
          "Listed by /v1/models but every chat completion hung with zero bytes for 90s. Not routable and not counted as verified.",
      },
    ],
  },
  groq: {
    id: "groq",
    label: "Groq",
    protocol: "openai",
    baseUrl: "https://api.groq.com/openai/v1",
    auth: "bearer",
    retry: { retries: 2 },
    timeoutMs: 120_000,
    docsUrl: "https://console.groq.com/docs",
    models: [
      {
        id: "openai/gpt-oss-120b",
        label: "GPT-OSS 120B (Groq)",
        capabilities: caps({ toolCalling: true, structuredOutput: true }),
        verified: ["text", "toolCalling", "structuredOutput"],
        verifiedOn: "2026-12-07",
        notes: "Sub-second. Valid tool call round trip and schema-valid JSON. Text-only input.",
      },
      {
        id: "qwen/qwen3.8-27b",
        label: "Qwen 3.8 27B (Groq)",
        capabilities: caps({ vision: true, toolCalling: true }),
        verified: ["text", "vision", "toolCalling"],
        verifiedOn: "2026-12-07",
        notes:
          "Named the probe image colours correctly. Tool calling only works with tool_choice auto; `required` is rejected with a 400. On the larger render_timeline_frame schema its native tool-call markup was occasionally rejected by Groq as malformed, so vision review routes to NIM.",
      },
    ],
  },
  omniroute: {
    id: "omniroute",
    label: "OmniRoute gateway",
    protocol: "omniroute",
    auth: "bearer",
    retry: { retries: 0 },
    timeoutMs: 30 * 60 * 1000,
    gatewayModels: true,
    docsUrl: "http://localhost:20128/v1",
    models: [
      {
        id: "auto/coding",
        label: "OmniRoute auto/coding",
        capabilities: caps({ toolCalling: true, structuredOutput: true }),
        verified: [],
        available: false,
        notes:
          "Failed the 2026-12-09 probe: the alias now resolves to nvidia/moonshotai/kimi-k3, which returns 410 model_shutdown. Every other pinned family failed for gateway-config reasons (missing Playwright Chromium, auggie/zcode binaries, codex transport, OpenCode key, DEVIN_AGENTIC_HOME). The only answering family (cfp/*) returned 200 with zero tool_calls even under tool_choice:'required', i.e. tools were dropped silently. /models still advertises image input and tool_calling for this alias; catalogue claims are not evidence. Re-probe before re-enabling.",
      },
    ],
  },
  "openai-compatible": {
    id: "openai-compatible",
    label: "OpenAI-compatible endpoint",
    protocol: "openai",
    auth: "bearer",
    retry: { retries: 3 },
    timeoutMs: 30 * 60 * 1000,
    gatewayModels: true,
    models: [],
  },
  "anthropic-compatible": {
    id: "anthropic-compatible",
    label: "Anthropic-compatible endpoint",
    protocol: "anthropic",
    auth: "bearer",
    retry: { retries: 3 },
    timeoutMs: 30 * 60 * 1000,
    gatewayModels: true,
    models: [],
  },
};

/** The four providers the product promises first-class support for. */
export const FIRST_CLASS_PROVIDERS: readonly ProviderId[] = [
  "cloudflare",
  "nvidia-nim",
  "groq",
  "omniroute",
];

export const isFirstClassProvider = (id: string): id is ProviderId =>
  FIRST_CLASS_PROVIDERS.includes(id as ProviderId);

const KNOWN_HOSTS: ReadonlyArray<readonly [string, ProviderId]> = [
  ["api.cloudflare.com", "cloudflare"],
  ["integrate.api.nvidia.com", "nvidia-nim"],
  ["api.groq.com", "groq"],
];

/**
 * Identity of a BYOK endpoint from its hostname. Users configure Groq and NIM
 * through the generic "OpenAI-compatible" setting, so the URL is the only
 * reliable way to know which registry entry applies.
 */
export function providerIdForBaseUrl(baseUrl: string): ProviderId | undefined {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return KNOWN_HOSTS.find(([known]) => known === host)?.[1];
  } catch {
    return undefined;
  }
}

export function getProvider(id: ProviderId): ProviderDefinition {
  return PROVIDER_REGISTRY[id];
}

/** Exact model lookup. Unknown models are NOT assumed capable. */
export function findModel(
  providerId: ProviderId,
  modelId: string,
): ModelDefinition | undefined {
  return PROVIDER_REGISTRY[providerId].models.find((model) => model.id === modelId);
}

/**
 * Declared capabilities for a model, or text-only when the registry has never
 * seen it. Unknown models must earn every capability through a probe.
 */
export function declaredCapabilities(
  providerId: ProviderId,
  modelId: string,
): ModelCapabilities {
  return findModel(providerId, modelId)?.capabilities ?? TEXT_ONLY;
}

/** Capabilities proven by a real request. Unknown models prove only text here. */
export function verifiedCapabilities(
  providerId: ProviderId,
  modelId: string,
): readonly CapabilityKey[] {
  const model = findModel(providerId, modelId);
  if (!model) return ["text"];
  return model.available === false ? [] : model.verified;
}

/** True when this exact model can be trusted with `capability`. */
export function supportsCapability(
  providerId: ProviderId,
  modelId: string,
  capability: CapabilityKey,
): boolean {
  const model = findModel(providerId, modelId);
  if (!model) return capability === "text";
  if (model.available === false) return false;
  return model.capabilities[capability] && model.verified.includes(capability);
}

/** Human reason a model cannot take a task, or undefined when it can. */
export function missingCapabilityReason(
  providerId: ProviderId,
  modelId: string,
  capability: CapabilityKey,
): string | undefined {
  const model = findModel(providerId, modelId);
  const label = model?.label ?? `${providerId}/${modelId}`;
  if (model?.available === false) {
    return `${label} is listed but does not answer requests; pick another model.`;
  }
  if (!model) {
    return `${label} has no capability record; run a connection test before assigning ${capability} work.`;
  }
  if (!model.capabilities[capability]) {
    return `${label} is not ${capability}-capable (provider support is model-specific).`;
  }
  if (!model.verified.includes(capability)) {
    return `${label} has not passed a live ${capability} test yet.`;
  }
  return undefined;
}
