import { describe, expect, it } from "vitest";
import { providerIdForBaseUrl } from "./registry";

describe("providerIdForBaseUrl", () => {
  it("recognises the first-class vendor hosts", () => {
    expect(providerIdForBaseUrl("https://api.groq.com/openai/v1")).toBe("groq");
    expect(providerIdForBaseUrl("https://integrate.api.nvidia.com/v1")).toBe("nvidia-nim");
    expect(providerIdForBaseUrl("https://api.cloudflare.com/client/v4/accounts/x/ai/v1")).toBe(
      "cloudflare",
    );
  });

  it("does not guess for unknown or malformed endpoints", () => {
    expect(providerIdForBaseUrl("https://llm.example.test/v1")).toBeUndefined();
    expect(providerIdForBaseUrl("not a url")).toBeUndefined();
    expect(providerIdForBaseUrl("")).toBeUndefined();
  });
});
