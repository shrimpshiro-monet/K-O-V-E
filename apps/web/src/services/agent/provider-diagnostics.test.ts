import { describe, expect, it } from "vitest";
import { toProbeConfig } from "./provider-diagnostics";

describe("toProbeConfig", () => {
  it("refuses to probe without a key", () => {
    const config = toProbeConfig({
      provider: "openai-compatible",
      baseUrl: "https://api.groq.com/openai/v1",
      model: "openai/gpt-oss-120b",
      apiKey: "",
    });
    expect(config).toEqual({ reason: expect.stringContaining("API key") });
  });

  it("does not pretend an Anthropic endpoint passed an OpenAI probe", () => {
    const config = toProbeConfig({
      provider: "anthropic-compatible",
      baseUrl: "https://api.anthropic.com/v1",
      model: "claude",
      apiKey: "key",
    });
    expect(config).toEqual({ reason: expect.stringContaining("Anthropic") });
  });

  it("maps Cloudflare to account credentials", () => {
    const config = toProbeConfig({
      provider: "cloudflare",
      baseUrl: "account-id",
      model: "@cf/google/gemma-4-26b-a4b-it",
      apiKey: "token",
    });
    expect(config).toMatchObject({
      providerId: "cloudflare",
      baseUrl: "account-id",
      model: "@cf/google/gemma-4-26b-a4b-it",
    });
  });

  it("maps a compatible endpoint to the vendor its host belongs to", () => {
    const nim = toProbeConfig({
      provider: "openai-compatible",
      baseUrl: "https://integrate.api.nvidia.com/v1",
      model: "nvidia/nemotron-3.5-super-vl-120b-a12b",
      apiKey: "key",
    });
    expect(nim).toMatchObject({
      providerId: "nvidia-nim",
      baseUrl: "https://integrate.api.nvidia.com/v1",
    });

    const groq = toProbeConfig({
      provider: "openai-compatible",
      baseUrl: "https://api.groq.com/openai/v1",
      model: "openai/gpt-oss-120b",
      apiKey: "key",
    });
    expect(groq).toMatchObject({ providerId: "groq" });
  });

  it("keeps an unknown compatible endpoint generic", () => {
    const config = toProbeConfig({
      provider: "openai-compatible",
      baseUrl: "https://llm.example.test/v1",
      model: "my-model",
      apiKey: "key",
    });
    expect(config).toMatchObject({ providerId: "openai-compatible" });
  });
});
