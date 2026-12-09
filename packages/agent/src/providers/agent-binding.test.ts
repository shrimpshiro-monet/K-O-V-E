import { describe, expect, it } from "vitest";
import type { LLMClient } from "../llm";
import { makeAgentModelResolver, type AgentEndpoint } from "./agent-binding";

const client = { complete: async () => ({}) } as unknown as LLMClient;

const endpoint = (providerId: AgentEndpoint["providerId"], model: string): AgentEndpoint => ({
  providerId,
  model,
  client,
});

describe("makeAgentModelResolver", () => {
  it("returns undefined when nothing is configured", () => {
    expect(makeAgentModelResolver({ endpoints: [] })).toBeUndefined();
  });

  it("routes a tool-using specialist to a model verified for tool calling", () => {
    const resolve = makeAgentModelResolver({
      endpoints: [endpoint("cloudflare", "@cf/google/gemma-4-26b-a4b-it")],
    });
    const binding = resolve?.({ name: "scout", requires: ["text", "toolCalling"] });
    expect(binding?.provider).toBe("cloudflare");
    expect(binding?.model).toBe("@cf/google/gemma-4-26b-a4b-it");
    expect(binding?.formatTools(["list_clips"])).toHaveLength(1);
  });

  it("refuses vision work when only a text-only model is configured", () => {
    const resolve = makeAgentModelResolver({
      endpoints: [endpoint("groq", "openai/gpt-oss-120b")],
    });
    expect(() => resolve?.({ name: "perception", requires: ["vision"] })).toThrow(
      /vision/,
    );
  });

  it("skips a text model in favour of a verified vision model", () => {
    const resolve = makeAgentModelResolver({
      endpoints: [
        endpoint("groq", "openai/gpt-oss-120b"),
        endpoint("groq", "qwen/qwen3.8-27b"),
      ],
    });
    const binding = resolve?.({ name: "perception", requires: ["vision"] });
    expect(binding?.model).toBe("qwen/qwen3.8-27b");
  });

  it("fails explicitly when the requested agent has no requirement definition", () => {
    const resolve = makeAgentModelResolver({
      endpoints: [endpoint("cloudflare", "@cf/google/gemma-4-26b-a4b-it")],
    });
    expect(() => resolve?.({ name: "unknown-agent" })).toThrow(/No routing requirement/);
  });

  it("falls back to another model that passed the same capability check", async () => {
    const failing = {
      complete: async () => {
        throw new Error("quota exhausted");
      },
    } as unknown as LLMClient;
    const working = {
      complete: async () => ({ text: "fallback answer", toolUses: [], stopReason: "end_turn" }),
    } as unknown as LLMClient;
    const resolve = makeAgentModelResolver({
      endpoints: [
        { providerId: "nvidia-nim", model: "nvidia/nemotron-3.5-super-vl-120b-a12b", client: failing },
        { providerId: "cloudflare", model: "@cf/google/gemma-4-26b-a4b-it", client: working },
      ],
    });
    const binding = resolve?.({ name: "perception", requires: ["vision", "toolCalling"] });
    const response = await binding?.client.complete({ messages: [], tools: [] });
    expect(response?.text).toBe("fallback answer");
    expect(binding?.provider).toBe("cloudflare");
  });
});
