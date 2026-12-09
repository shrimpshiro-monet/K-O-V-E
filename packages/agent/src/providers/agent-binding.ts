import type { LLMClient } from "../llm";
import type { AgentModelBinding, AgentModelRequest } from "../host";
import { toAnthropicTools, toOpenAITools } from "../registry";
import {
  getProvider,
  type ProviderConfig,
  type ProviderId,
} from "./registry";
import { fallbackChain, routeAgent, type RoutingEnvironment } from "./router";

/**
 * Turns the models this session can actually call into per-specialist
 * bindings. `routeAgent` only accepts models whose capabilities were verified
 * against the exact model id, so a text-only endpoint can never be handed
 * rendered-frame review work; when nothing qualifies the resolver throws with
 * the routing reasons instead of silently inheriting the director's model.
 */
export interface AgentEndpoint {
  readonly providerId: ProviderId;
  readonly model: string;
  readonly client: LLMClient;
}

export interface AgentRoutingOptions {
  readonly endpoints: readonly AgentEndpoint[];
  /** Capabilities proven by a probe this session, keyed `providerId/modelId`. */
  readonly verified?: RoutingEnvironment["verified"];
  /** Optional per-agent pinning from user settings. */
  readonly requirements?: RoutingEnvironment["requirements"];
}

export type AgentModelResolver = (request: AgentModelRequest) => AgentModelBinding;

/**
 * Fails over only on thrown transport/model errors. Every leg in `endpoints`
 * already passed the same capability requirement, and the caller filters to
 * one tool protocol, so a fallback cannot do less than the primary.
 */
function withCapabilityFallbacks(endpoints: readonly AgentEndpoint[]): {
  client: LLMClient;
  used: () => AgentEndpoint;
} {
  let used = endpoints[0]!;
  if (endpoints.length === 1) return { client: used.client, used: () => used };
  return {
    client: {
      async complete(input) {
        let lastError: unknown;
        for (const endpoint of endpoints) {
          used = endpoint;
          try {
            return await endpoint.client.complete(input);
          } catch (error) {
            if (error instanceof Error && error.name === "AbortError") throw error;
            lastError = error;
          }
        }
        throw lastError instanceof Error ? lastError : new Error(String(lastError));
      },
    },
    used: () => used,
  };
}

export function makeAgentModelResolver(
  options: AgentRoutingOptions,
): AgentModelResolver | undefined {
  const byKey = new Map<string, AgentEndpoint>();
  for (const endpoint of options.endpoints) {
    const key = `${endpoint.providerId}/${endpoint.model}`;
    if (!byKey.has(key)) byKey.set(key, endpoint);
  }
  if (byKey.size === 0) return undefined;

  const grouped = new Map<ProviderId, Set<string>>();
  for (const endpoint of byKey.values()) {
    const models = grouped.get(endpoint.providerId) ?? new Set<string>();
    models.add(endpoint.model);
    grouped.set(endpoint.providerId, models);
  }
  const configured: ProviderConfig[] = [...grouped].map(
    ([providerId, models]) => ({
      provider: getProvider(providerId),
      credentials: { providerId, apiKey: "" },
      models: [...models],
    }),
  );

  return (request) => {
    const decision = routeAgent(request.name, {
      configured,
      ...(options.verified ? { verified: options.verified } : {}),
      ...(options.requirements ? { requirements: options.requirements } : {}),
    });
    if (!decision.route) {
      const needs = (request.requires ?? []).join(" + ") || "text";
      throw new Error(
        `No configured model can run the "${request.name}" specialist (${needs}). ${
          decision.error ?? ""
        }`.trim(),
      );
    }
    const { providerId, modelId } = decision.route;
    const primary = byKey.get(`${providerId}/${modelId}`);
    if (!primary) {
      throw new Error(`Routed ${providerId}/${modelId} has no client.`);
    }
    const protocol = getProvider(providerId).protocol;
    // Alternates passed the same capability check. Keep only those that speak
    // the tool format already handed to the subagent.
    const alternates = fallbackChain(decision)
      .slice(1)
      .flatMap((candidate) => {
        if (getProvider(candidate.providerId).protocol !== protocol) return [];
        const endpoint = byKey.get(`${candidate.providerId}/${candidate.modelId}`);
        return endpoint ? [endpoint] : [];
      });
    const failover = withCapabilityFallbacks([primary, ...alternates]);
    return {
      client: failover.client,
      formatTools: (names: readonly string[]) =>
        protocol === "anthropic" ? toAnthropicTools(names) : toOpenAITools(names),
      get provider() {
        return failover.used().providerId;
      },
      get model() {
        return failover.used().model;
      },
    };
  };
}
