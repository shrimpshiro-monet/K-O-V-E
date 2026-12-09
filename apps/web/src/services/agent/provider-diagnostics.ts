import {
  probeProvider,
  providerIdForBaseUrl,
  type ProviderId,
  type ProviderProbeConfig,
  type ProviderProbeReport,
} from "@kove-advanced/agent";
import type { LlmProvider } from "../../stores/settings-store";

/**
 * Browser-side provider diagnostics.
 *
 * `probeProvider` sends real requests; this module only adapts the web
 * transport (same-origin dev proxies for Cloudflare/NIM/OmniRoute, because a
 * browser cannot reach them cross-origin) and maps the configured chat
 * provider onto the shared probe. It never invents a result: an unsupported
 * protocol or missing key is returned as a reason, and the UI shows it.
 */
export interface ChatProbeInput {
  readonly provider: LlmProvider;
  /** Account id for Cloudflare, base URL otherwise. */
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey: string;
}

export function toProbeConfig(
  input: ChatProbeInput,
): ProviderProbeConfig | { readonly reason: string } {
  if (!input.apiKey) return { reason: "No API key configured. Add one in API Keys." };
  if (!input.model.trim()) return { reason: "No model selected." };

  if (input.provider === "anthropic-compatible") {
    // The capability probe speaks OpenAI chat completions; pretending an
    // Anthropic endpoint passed it would verify nothing.
    return {
      reason:
        "Anthropic Messages endpoints cannot use the OpenAI-shaped capability probe.",
    };
  }

  const providerId: ProviderId =
    input.provider === "cloudflare"
      ? "cloudflare"
      : providerIdForBaseUrl(input.baseUrl) ?? "openai-compatible";
  return {
    providerId,
    model: input.model.trim(),
    apiKey: input.apiKey,
    baseUrl: input.baseUrl.trim(),
    timeoutMs: 120_000,
  };
}

/** Dev-only same-origin lanes; production/desktop calls the provider directly. */
export function createWebProbeFetch(options: { readonly dev?: boolean } = {}): typeof fetch {
  const dev = options.dev ?? import.meta.env.DEV;
  const env = import.meta.env as unknown as Record<string, string | undefined>;
  const omniOrigin = safeOrigin(env.VITE_OMNIROUTE_BASE_URL);
  return (async (...args: Parameters<typeof fetch>): Promise<Response> => {
    const [input, init] = args;
    const url = new URL(String(input));
    if (dev && url.hostname === "api.cloudflare.com") {
      return fetch(`/api/cf-ai${url.pathname}`, init);
    }
    if (dev && url.hostname === "integrate.api.nvidia.com") {
      return fetch(`/api/nim${url.pathname}`, init);
    }
    if (dev && omniOrigin && url.origin === omniOrigin) {
      const basePath = new URL(omniOrigin).pathname.replace(/\/+$/, "");
      return fetch(`/api/omni${basePath}${url.pathname}`, init);
    }
    return fetch(input, init);
  }) as typeof fetch;
}

function safeOrigin(value: string | undefined): string | null {
  if (!value) return null;
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

/** Run the real probe for the configured chat model. */
export async function probeConfiguredChatProvider(
  input: ChatProbeInput,
): Promise<ProviderProbeReport | { readonly reason: string }> {
  const config = toProbeConfig(input);
  if ("reason" in config) return config;
  return probeProvider({ ...config, fetchFn: createWebProbeFetch() });
}
