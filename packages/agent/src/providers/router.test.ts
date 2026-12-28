import { describe, expect, it } from "vitest";
import {
  assertCapabilityPreserving,
  AGENT_REQUIREMENTS,
  fallbackChain,
  routeAgent,
  routeCandidates,
  type RoutingEnvironment,
} from "./router";
import { PROVIDER_REGISTRY, type ProviderConfig, type ProviderId } from "./registry";

const config = (providerId: ProviderId, models: string[]): ProviderConfig => ({
  provider: PROVIDER_REGISTRY[providerId],
  credentials: { providerId, apiKey: "test-key" },
  models,
});

const env = (
  configured: ProviderConfig[],
  extra: Partial<RoutingEnvironment> = {},
): RoutingEnvironment => ({ configured, ...extra });

describe("capability routing", () => {
  it("never routes a vision task to a text-only model", () => {
    const decision = routeCandidates(
      { capabilities: ["vision", "toolCalling"] },
      env([
        config("groq", ["openai/gpt-oss-120b"]),
        config("nvidia-nim", ["nvidia/nemotron-3.5-super-vl-120b-a12b"]),
      ]),
    );
    expect(decision.route).toMatchObject({
      providerId: "nvidia-nim",
      modelId: "nvidia/nemotron-3.5-super-vl-120b-a12b",
    });
    expect(decision.rejected.some((entry) => entry.reason.includes("vision"))).toBe(true);
  });

  it("prefers Groq for vision when it has a vision model", () => {
    const decision = routeAgent(
      "perception",
      env([
        config("nvidia-nim", ["nvidia/nemotron-3.5-super-vl-120b-a12b"]),
        config("groq", ["qwen/qwen3.8-27b"]),
      ]),
    );
    expect(decision.route).toMatchObject({ providerId: "groq", modelId: "qwen/qwen3.8-27b" });
  });

  it("fails explicitly when no configured model can see", () => {
    const decision = routeCandidates(
      { capabilities: ["vision"] },
      env([config("groq", ["openai/gpt-oss-120b"])]),
    );
    expect(decision.route).toBeUndefined();
    expect(decision.error).toContain("vision");
    expect(decision.error).toContain("not vision-capable");
  });

  it("skips providers that are cooling down after failures", () => {
    const decision = routeCandidates(
      { capabilities: ["text"] },
      env(
        [config("groq", ["openai/gpt-oss-120b"]), config("cloudflare", ["@cf/google/gemma-4-26b-a4b-it"])],
        {
          health: { groq: { failures: 3, cooldownUntil: 2_000 } },
          now: () => 1_000,
        },
      ),
    );
    expect(decision.route?.providerId).toBe("cloudflare");
    expect(decision.rejected.some((entry) => entry.reason.includes("cooling down"))).toBe(true);
  });

  it("respects provider preference among qualifying models", () => {
    const decision = routeCandidates(
      { capabilities: ["text", "toolCalling"], preferredProviders: ["groq"] },
      env([
        config("cloudflare", ["@cf/google/gemma-4-26b-a4b-it"]),
        config("groq", ["openai/gpt-oss-120b"]),
      ]),
    );
    expect(decision.route?.providerId).toBe("groq");
  });

  it("a user pin cannot strip a required capability from an agent", () => {
    const decision = routeAgent(
      "perception",
      env([config("groq", ["openai/gpt-oss-120b"])], {
        requirements: { perception: { capabilities: [], preferredProviders: ["groq"] } },
      }),
    );
    expect(decision.route).toBeUndefined();
    expect(decision.error).toContain("vision");
  });

  it("marks listed-but-dead models unroutable", () => {
    const decision = routeCandidates(
      { capabilities: ["text"] },
      env([config("nvidia-nim", ["z-ai/glm-5.3-flash"])]),
    );
    expect(decision.route).toBeUndefined();
    expect(decision.error).toContain("does not answer");
  });

  it("treats unknown models as text-only", () => {
    const decision = routeCandidates(
      { capabilities: ["vision"] },
      env([config("openai-compatible", ["my-custom-model"])]),
    );
    expect(decision.route).toBeUndefined();
    expect(decision.error).toContain("no capability record");
  });

  it("keeps every fallback leg capable", () => {
    const requirement = { capabilities: ["vision", "toolCalling"] } as const;
    const decision = routeCandidates(
      requirement,
      env([
        config("nvidia-nim", ["nvidia/nemotron-3.5-super-vl-120b-a12b"]),
        config("cloudflare", ["@cf/google/gemma-4-26b-a4b-it"]),
      ]),
    );
    const chain = fallbackChain(decision);
    expect(chain).toHaveLength(2);
    expect(() =>
      assertCapabilityPreserving({ capabilities: [...requirement.capabilities] }, chain),
    ).not.toThrow();
  });

  it("accepts runtime-probed capabilities for user models", () => {
    const decision = routeCandidates(
      { capabilities: ["vision"] },
      env([config("openai-compatible", ["my-custom-model"])], {
        verified: { "openai-compatible/my-custom-model": ["text", "vision"] },
      }),
    );
    expect(decision.route?.modelId).toBe("my-custom-model");
  });

  it("drops an OmniRoute alias that failed its probe, whatever /models claims", () => {
    const decision = routeAgent("scout", env([config("omniroute", ["auto/coding"])]));
    expect(decision.route).toBeUndefined();
    expect(decision.error).toContain("auto/coding");
  });

  it("routes text specialists to OmniRoute once a session probe re-verifies it, but never vision", () => {
    const decorated = env([config("omniroute", ["auto/coding"])], {
      verified: { "omniroute/auto/coding": ["text", "toolCalling"] },
    });
    expect(routeAgent("scout", decorated).route?.providerId).toBe("omniroute");
    const vision = routeAgent("perception", decorated);
    expect(vision.route).toBeUndefined();
    expect(vision.error).toContain("vision");
  });

  it("routes the numbers straight for every specialist", () => {
    const decorated = env([
      config("groq", ["openai/gpt-oss-120b", "qwen/qwen3.8-27b"]),
      config("nvidia-nim", ["nvidia/nemotron-3.5-super-vl-120b-a12b"]),
    ]);
    for (const agent of Object.keys(AGENT_REQUIREMENTS).filter((name) => name !== "perception")) {
      expect(routeAgent(agent, decorated).route, agent).toBeDefined();
    }
    expect(routeAgent("perception", decorated).route?.modelId).toBe("qwen/qwen3.8-27b");
  });
});
