import { describe, expect, it, vi } from "vitest";
import { parseJsonObject, probeProvider, type ProviderProbeConfig } from "./diagnostics";

type Body = Record<string, unknown>;

const json = (value: unknown, status = 200): Response =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });

const completion = (message: Record<string, unknown>): Response =>
  json({ choices: [{ message }] });

/** Answers each probe from the request body; counts calls per kind. */
function fakeFetch(visionText = "left=blue, right=yellow, center=red") {
  const seen: string[] = [];
  const fetchFn = vi.fn(async (_url: string | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Body;
    const messages = body.messages as Array<{ content: unknown }>;
    const hasImage = JSON.stringify(messages).includes("image_url");
    const hasTools = Array.isArray(body.tools);
    if (body.model && String(body.model).startsWith("kove-missing-model")) {
      seen.push("error");
      return json({ error: { message: "model not found" } }, 404);
    }
    if (hasTools) {
      seen.push("tools");
      return completion({
        content: "",
        tool_calls: [
          {
            id: "call-1",
            function: {
              name: "report_colors",
              arguments: JSON.stringify({ left: "blue", right: "yellow", center: "red" }),
            },
          },
        ],
      });
    }
    if (body.response_format) {
      seen.push("structured");
      return completion({
        content: JSON.stringify({ left: "blue", right: "yellow", center: "red" }),
      });
    }
    if (hasImage) {
      seen.push("vision");
      return completion({ content: visionText });
    }
    seen.push("text");
    return completion({ content: "kove-ok" });
  });
  return { fetchFn: fetchFn as unknown as typeof fetch, seen };
}

const config = (overrides: Partial<ProviderProbeConfig> = {}): ProviderProbeConfig => ({
  providerId: "nvidia-nim",
  model: "nvidia/nemotron-3.5-super-vl-120b-a12b",
  apiKey: "test-key",
  ...overrides,
});

describe("provider diagnostics", () => {
  it("passes only the capabilities a real response proved", async () => {
    const { fetchFn, seen } = fakeFetch();
    const report = await probeProvider(config({ fetchFn }));
    expect(report.status).toBe("PASS");
    expect(report.verified).toEqual([
      "text",
      "vision",
      "toolCalling",
      "structuredOutput",
    ]);
    expect(seen).toEqual(["text", "tools", "structured", "vision", "error"]);
    expect(report.connectivity.status).toBe("PASS");
    expect(report.errorHandling.detail).toContain("404");
  });

  it("fails a declared vision model that cannot name the colours", async () => {
    const { fetchFn } = fakeFetch("I cannot see the image.");
    const report = await probeProvider(config({ fetchFn }));
    expect(report.status).toBe("FAIL");
    expect(report.vision.status).toBe("FAIL");
    expect(report.verified).not.toContain("vision");
  });

  it("skips vision for a model that does not declare it", async () => {
    const { fetchFn } = fakeFetch();
    const report = await probeProvider(
      config({
        fetchFn,
        providerId: "groq",
        model: "openai/gpt-oss-120b",
      }),
    );
    expect(report.status).toBe("PASS");
    expect(report.vision.status).toBe("SKIPPED");
    expect(report.verified).not.toContain("vision");
  });

  it("reports BLOCKED without credentials instead of passing", async () => {
    const report = await probeProvider(config({ apiKey: "" }));
    expect(report.status).toBe("BLOCKED");
    expect(report.verified).toEqual([]);
  });

  it("stops after a failed text check", async () => {
    const fetchFn = vi.fn(async () => completion({ content: "unrelated" })) as unknown as typeof fetch;
    const report = await probeProvider(config({ fetchFn }));
    expect(report.status).toBe("FAIL");
    expect(report.toolCalling.status).toBe("SKIPPED");
  });
});

describe("parseJsonObject", () => {
  it("reads fenced JSON", () => {
    expect(parseJsonObject('```json\n{"a":1}\n```')).toEqual({ a: 1 });
  });
  it("ignores prose around the object", () => {
    expect(parseJsonObject('Sure: {"a":1} done')).toEqual({ a: 1 });
  });
  it("rejects arrays and garbage", () => {
    expect(parseJsonObject("[1,2]")).toBeUndefined();
    expect(parseJsonObject("no json")).toBeUndefined();
  });
});
