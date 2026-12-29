import { afterEach, describe, expect, it, vi } from "vitest";
import { callVisionWorker, parseMosaicConfig, pollAnalysisJob } from "./frame-extraction";

interface FakeResponse {
  ok: boolean;
  status?: number;
  json: () => Promise<unknown>;
}

const jsonResponse = (body: unknown, ok = true, status = 200): FakeResponse => ({
  ok,
  status,
  json: async () => body,
});

const DESCRIPTION = {
  timestamp: 1,
  description: "establishing - low motion",
  sceneType: "establishing",
  motionLevel: "low",
  hasDialogue: false,
  confidence: 0.9,
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("EditSignals design fields", () => {
  it("carries layout, typography, graphic elements, and semantic roles", () => {
    const signals = {
      shotType: "wide",
      transition: "unknown",
      overlayText: null,
      effects: [],
      colorTreatment: null,
      usedFor: [],
      layout: {
        grid: "3-column",
        margins: { top: 0.05, bottom: 0.05, left: 0.05, right: 0.05 },
        alignment: "left",
      },
      typography: [
        { role: "headline", fontSizeRatio: 0.08, fontWeight: 800, align: "left", xRatio: 0.05, yRatio: 0.15 },
      ],
      graphicElements: [
        { type: "accent-bar", widthRatio: 0.15, heightRatio: 0.03, fillColor: "#14b8a6", xRatio: 0.05, yRatio: 0.25 },
      ],
      semanticRoles: ["headline", "hero-image", "background"],
    };
    expect(signals.layout?.grid).toBe("3-column");
    expect(signals.typography?.[0]?.role).toBe("headline");
    expect(signals.graphicElements?.[0]?.type).toBe("accent-bar");
    expect(signals.semanticRoles).toContain("headline");
  });
});

describe("parseMosaicConfig", () => {
  it("parses rows-by-columns grids", () => {
    expect(parseMosaicConfig("4x4")).toEqual({ rows: 4, cols: 4 });
    expect(parseMosaicConfig(" 3 X 2 ")).toEqual({ rows: 3, cols: 2 });
  });

  it("rejects empty, malformed, and out-of-range grids", () => {
    expect(parseMosaicConfig(undefined)).toBeNull();
    expect(parseMosaicConfig("")).toBeNull();
    expect(parseMosaicConfig("banana")).toBeNull();
    expect(parseMosaicConfig("0x4")).toBeNull();
    expect(parseMosaicConfig("9x9")).toBeNull();
  });
});

describe("callVisionWorker", () => {
  it("keeps the legacy sync path for backends that answer with batches", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ batches: [{ batchIndex: 0, descriptions: [DESCRIPTION] }] }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await callVisionWorker("https://worker.example/run", "v1", 10, []);

    expect(result).toEqual([DESCRIPTION]);
    expect(fetchMock).toHaveBeenCalledTimes(1); // no polling happened
  });

  it("polls /jobs/{id} when the backend answers with a jobId", async () => {
    const calls: string[] = [];
    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = String(input);
      calls.push(url);
      if (!url.includes("/jobs/")) {
        return jsonResponse({ jobId: "abc123", status: "pending" });
      }
      // First poll: still running. Second poll: done.
      if (calls.filter((c) => c.includes("/jobs/")).length < 2) {
        return jsonResponse({ status: "running", result: null });
      }
      return jsonResponse({
        status: "completed",
        result: { batches: [{ batchIndex: 0, descriptions: [DESCRIPTION] }] },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await callVisionWorker("http://localhost:8000/analyze-frames", "v1", 10, []);

    expect(result).toEqual([DESCRIPTION]);
    expect(calls[0]).toBe("http://localhost:8000/analyze-frames");
    expect(calls.slice(1)).toEqual([
      "http://localhost:8000/jobs/abc123",
      "http://localhost:8000/jobs/abc123",
    ]);
  }, 10_000);
});

describe("pollAnalysisJob", () => {
  it("returns the result once the job completes", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        status: "completed",
        result: { batches: [{ batchIndex: 0, descriptions: [DESCRIPTION] }] },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await pollAnalysisJob("http://localhost:8000/jobs/x", {
      pollIntervalMs: 1,
    });
    expect(result.batches[0]?.descriptions).toEqual([DESCRIPTION]);
  });

  it("throws on a failed job", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({ status: "failed", result: { error: "boom" } }),
      ),
    );
    await expect(
      pollAnalysisJob("http://localhost:8000/jobs/x", { pollIntervalMs: 1 }),
    ).rejects.toThrow(/failed/i);
  });

  it("throws when the job is unknown (expired/swept)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ status: "unknown", error: "job not found" })),
    );
    await expect(
      pollAnalysisJob("http://localhost:8000/jobs/x", { pollIntervalMs: 1 }),
    ).rejects.toThrow(/not found/i);
  });

  it("throws when a completed job has no usable batches", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ status: "completed", result: null })),
    );
    await expect(
      pollAnalysisJob("http://localhost:8000/jobs/x", { pollIntervalMs: 1 }),
    ).rejects.toThrow(/usable result/i);
  });

  it("times out instead of polling forever", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ status: "running", result: null })),
    );
    await expect(
      pollAnalysisJob("http://localhost:8000/jobs/x", {
        pollIntervalMs: 1,
        timeoutMs: 5,
      }),
    ).rejects.toThrow(/timed out/i);
  });

  it("surfaces HTTP failures from the poll endpoint", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({}, false, 500)));
    await expect(
      pollAnalysisJob("http://localhost:8000/jobs/x", { pollIntervalMs: 1 }),
    ).rejects.toThrow(/HTTP 500/);
  });
});
