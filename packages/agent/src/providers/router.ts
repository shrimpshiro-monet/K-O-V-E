import {
  declaredCapabilities,
  missingCapabilityReason,
  supportsCapability,
  type CapabilityKey,
  type ModelCapabilities,
  type ProviderConfig,
  type ProviderId,
} from "./registry";

/**
 * Capability-aware model routing.
 *
 * Takes what a task actually needs and returns only models proven able to do
 * it. Two rules make this more than a preference list:
 *
 * 1. **Capabilities are required, not assumed.** A candidate must support
 *    every capability the task requires, verified against the exact model.
 *    A text-only model is never a legal fallback for a vision task — it is
 *    filtered out before the ladder is built, so it cannot silently answer.
 * 2. **Failure is explicit.** When nothing qualifies, the decision carries
 *    the reason each candidate was rejected, so the caller can show the user
 *    what to configure instead of degrading to a weaker model.
 *
 * Cost is deliberately absent: no provider in this repo reports per-request
 * cost reliably enough to route on, and inventing a tier would be worse than
 * ordering by the user's preference and the provider's measured health.
 */

export interface AgentRequirement {
  /** Every capability the task cannot be done without. */
  readonly capabilities: readonly CapabilityKey[];
  /** Providers to try first, in order. Others follow. */
  readonly preferredProviders?: readonly ProviderId[];
  /** Providers that must never be used for this task. */
  readonly avoidProviders?: readonly ProviderId[];
}

export interface ProviderHealth {
  /** Consecutive failed calls. */
  readonly failures: number;
  /** Epoch ms before which the provider should be skipped. */
  readonly cooldownUntil?: number;
  readonly lastLatencyMs?: number;
}

export interface RoutingEnvironment {
  readonly configured: readonly ProviderConfig[];
  readonly health?: Partial<Record<ProviderId, ProviderHealth>>;
  /** Per-agent overrides, e.g. a user who pins vision work to Groq. */
  readonly requirements?: Partial<Record<string, AgentRequirement>>;
  /**
   * Capabilities proven by a live probe in this session, keyed
   * `providerId/modelId`. Lets a user-configured model become routable once it
   * actually passes, without editing the registry.
   */
  readonly verified?: Readonly<Record<string, readonly CapabilityKey[]>>;
  /** Clock injection for health checks in tests. */
  readonly now?: () => number;
}

export interface RoutingCandidate {
  readonly providerId: ProviderId;
  readonly modelId: string;
  readonly capabilities: ModelCapabilities;
}

export interface RejectedCandidate {
  readonly providerId: ProviderId;
  readonly modelId: string;
  readonly reason: string;
}

export interface RouteDecision {
  /** Best candidate, or undefined when nothing satisfies the requirement. */
  readonly route?: RoutingCandidate;
  /** Every other qualifying candidate, in preference order, for fallback. */
  readonly alternates: readonly RoutingCandidate[];
  readonly rejected: readonly RejectedCandidate[];
  /** Set only when no candidate qualifies. Explains what is missing. */
  readonly error?: string;
}

const coolingDown = (providerId: ProviderId, env: RoutingEnvironment): boolean => {
  const until = env.health?.[providerId]?.cooldownUntil;
  return until !== undefined && (env.now?.() ?? Date.now()) < until;
};

/**
 * Every configured (provider, model) that meets `requirement`, ordered by the
 * requirement's provider preference and then by configuration order.
 */
export function routeCandidates(
  requirement: AgentRequirement,
  env: RoutingEnvironment,
): RouteDecision {
  const preferred = requirement.preferredProviders ?? [];
  const avoid = new Set(requirement.avoidProviders ?? []);
  const rank = (providerId: ProviderId): number => {
    const index = preferred.indexOf(providerId);
    return index === -1 ? preferred.length : index;
  };
  const providers = env.configured
    .filter((config) => !avoid.has(config.provider.id))
    .slice()
    .sort((a, b) => rank(a.provider.id) - rank(b.provider.id));

  const candidates: RoutingCandidate[] = [];
  const rejected: RejectedCandidate[] = [];

  for (const config of providers) {
    const providerId = config.provider.id;
    if (config.models.length === 0) {
      rejected.push({
        providerId,
        modelId: "(none)",
        reason: `${config.provider.label} is configured but has no model selected.`,
      });
      continue;
    }
    if (coolingDown(providerId, env)) {
      for (const modelId of config.models) {
        rejected.push({
          providerId,
          modelId,
          reason: `${config.provider.label} is cooling down after recent failures.`,
        });
      }
      continue;
    }
    for (const modelId of config.models) {
      const missing = requirement.capabilities.find(
        (capability) =>
          !supportsCapability(providerId, modelId, capability) &&
          !env.verified?.[`${providerId}/${modelId}`]?.includes(capability),
      );
      if (missing) {
        rejected.push({
          providerId,
          modelId,
          reason:
            missingCapabilityReason(providerId, modelId, missing) ??
            `${providerId}/${modelId} has not passed a ${missing} test.`,
        });
        continue;
      }
      candidates.push({
        providerId,
        modelId,
        capabilities: declaredCapabilities(providerId, modelId),
      });
    }
  }

  const [route, ...alternates] = candidates;
  if (route) return { route, alternates, rejected };

  const needed = requirement.capabilities.join(" + ");
  return {
    alternates: [],
    rejected,
    error: rejected.length
      ? `No configured model supports ${needed}. ${rejected
          .map((entry) => entry.reason)
          .join(" ")}`
      : `No provider is configured for ${needed} work. Add credentials and a model in AI settings.`,
  };
}

/**
 * The fallback ladder for a decision. Every leg carries the same required
 * capabilities as the primary, which is what makes a fallback safe: it can
 * fail, but it cannot be a weaker model pretending to do the work.
 */
export function fallbackChain(
  decision: RouteDecision,
): readonly RoutingCandidate[] {
  return decision.route ? [decision.route, ...decision.alternates] : [];
}

/**
 * Guard for callers that assemble clients themselves: throws when a leg does
 * not meet the requirement, so a mis-wired ladder fails loudly instead of
 * sending a vision task to a text model.
 */
export function assertCapabilityPreserving(
  requirement: AgentRequirement,
  candidates: readonly RoutingCandidate[],
): void {
  for (const candidate of candidates) {
    for (const capability of requirement.capabilities) {
      if (!supportsCapability(candidate.providerId, candidate.modelId, capability)) {
        throw new Error(
          `Fallback ${candidate.providerId}/${candidate.modelId} does not support ${capability}.`,
        );
      }
    }
  }
}

/** Favor vision from Groq's Qwen; the rest stay as capable fallbacks. */
const VISION_PREFERENCE: readonly ProviderId[] = [
  "groq",
  "nvidia-nim",
  "cloudflare",
  "omniroute",
];

/** Text work: the gateway first, then the fast vendors, native last. */
const TEXT_PREFERENCE: readonly ProviderId[] = [
  "omniroute",
  "groq",
  "nvidia-nim",
  "cloudflare",
];

/** Requirement for each specialist role, used when no user override exists. */
export const AGENT_REQUIREMENTS: Readonly<Record<string, AgentRequirement>> = {
  scout: { capabilities: ["text", "toolCalling"] },
  footage: { capabilities: ["text", "toolCalling"] },
  story: { capabilities: ["text", "toolCalling"] },
  rhythm: { capabilities: ["text", "toolCalling"] },
  perception: { capabilities: ["vision", "toolCalling"] },
  reviewer: { capabilities: ["text", "toolCalling"] },
  cutter: { capabilities: ["text", "toolCalling"] },
  stylist: { capabilities: ["text", "toolCalling"] },
  words: { capabilities: ["text", "toolCalling"] },
  director: { capabilities: ["text", "toolCalling"] },
};

/**
 * Route one specialist. A user pin for the agent chooses among qualifying
 * models but can never *remove* a required capability from the role — that is
 * the silent degradation this module exists to prevent.
 */
export function routeAgent(agent: string, env: RoutingEnvironment): RouteDecision {
  const base = AGENT_REQUIREMENTS[agent];
  if (!base) throw new Error(`No routing requirement for agent "${agent}".`);
  const override = env.requirements?.[agent];
  const capabilities = override
    ? [...new Set([...base.capabilities, ...override.capabilities])]
    : base.capabilities;
  const requirement: AgentRequirement = {
    capabilities,
    preferredProviders:
      override?.preferredProviders ??
      base.preferredProviders ??
      (capabilities.includes("vision") ? VISION_PREFERENCE : TEXT_PREFERENCE),
    ...((override?.avoidProviders ?? base.avoidProviders)
      ? { avoidProviders: override?.avoidProviders ?? base.avoidProviders }
      : {}),
  };
  return routeCandidates(requirement, env);
}
