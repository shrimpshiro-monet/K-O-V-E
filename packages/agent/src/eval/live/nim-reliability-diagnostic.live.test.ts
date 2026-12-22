import { describe, expect, it } from "vitest";
import { selectPilotModel, makePilotClient } from "../creative-pilot";
import { clearDiagnosticAttempts, getDiagnosticAttempts } from "../diagnostic-recorder";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const CREATIVE_PROMPT = `Return a CreativeBrief, one or two CreativeDirections, and the selectedDirectionId by calling submit_creative_decision.

User request: Cut a 15-second sports highlight with speed ramps at key moments, color grade flashes during the payoff, contrast and saturation pulses on action shots, and crossfade transitions between clips.

Indexed source-frame evidence (these IDs are the only frame IDs you may cite):
source-frame-1: video=video-1, segment=video-1-seg-0, time=0.0s
source-frame-2: video=video-1, segment=video-1-seg-0, time=2.6s
source-frame-3: video=video-1, segment=video-1-seg-1, time=5.2s
source-frame-4: video=video-1, segment=video-1-seg-1, time=7.8s
source-frame-5: video=video-1, segment=video-1-seg-2, time=10.4s`;

const CREATIVE_TOOL = {
  type: "function",
  function: {
    name: "submit_creative_decision",
    description: "Submit a creative decision with brief, directions, and selected direction",
    parameters: {
      type: "object",
      properties: {
        brief: { type: "object" },
        directions: {
          type: "array",
          minItems: 1,
          maxItems: 2,
          items: { type: "object" },
        },
        selectedDirectionId: { type: "string" },
      },
      required: ["brief", "directions", "selectedDirectionId"],
    },
  },
};

const SAMPLE_SIZE = 10;

interface RunResult {
  run: number;
  ok: boolean;
  toolCalled: boolean;
  toolName: string | null;
  stopReason: string | null;
  transportFailure: boolean;
  durationMs: number;
  errorMessage: string | null;
}

describe.skipIf(!process.env.KOVE_EVAL_CREATIVE_PILOT)("NIM reliability diagnostic", () => {
  it("runs 10 effect-heavy creative decision calls and records reliability metrics", async () => {
    const model = selectPilotModel("nim");
    const { client } = makePilotClient(model);

    const results: RunResult[] = [];

    for (let run = 0; run < SAMPLE_SIZE; run += 1) {
      clearDiagnosticAttempts();
      const startedAt = Date.now();

      try {
        const response = await client.complete({
          system: "You are Monet's editorial decision stage. Call submit_creative_decision with a valid brief.",
          messages: [{ role: "user", content: CREATIVE_PROMPT }],
          tools: [CREATIVE_TOOL],
          maxTokens: 8192,
          toolChoice: "required",
        });

        const toolCall = response.toolUses.find((t) => t.name === "submit_creative_decision");
        results.push({
          run: run + 1,
          ok: true,
          toolCalled: !!toolCall,
          toolName: toolCall?.name ?? null,
          stopReason: response.stopReason,
          transportFailure: false,
          durationMs: Date.now() - startedAt,
          errorMessage: null,
        });
      } catch (error) {
        const attempts = getDiagnosticAttempts();
        const transportFailure = attempts.some(
          (a) => a.errorClassification === "transient" || a.responseStatus === "failure",
        );
        results.push({
          run: run + 1,
          ok: false,
          toolCalled: false,
          toolName: null,
          stopReason: null,
          transportFailure,
          durationMs: Date.now() - startedAt,
          errorMessage: error instanceof Error ? error.message : String(error),
        });
      }
    }

    // Aggregate
    const totalRuns = results.length;
    const toolCalledRuns = results.filter((r) => r.toolCalled).length;
    const transportFailureRuns = results.filter((r) => r.transportFailure).length;

    const report = {
      timestamp: new Date().toISOString(),
      sampleSize: totalRuns,
      model: { provider: model.provider, model: model.model },
      prompt: CREATIVE_PROMPT,
      results,
      aggregate: {
        completedRuns: results.filter((r) => r.ok).length,
        toolCalledRate: toolCalledRuns / totalRuns,
        transportFailureRate: transportFailureRuns / totalRuns,
      },
    };

    const corpusRoot = process.env.KOVE_EVAL_CORPUS_ROOT || "/Users/hamza/Desktop/k.o.v.e/evaluation-files";
    const reportDir = resolve(corpusRoot, "experiments", "creative-pilot-1", "creative-pilot-1-v3");
    mkdirSync(reportDir, { recursive: true });
    writeFileSync(resolve(reportDir, "nim-reliability-diagnostic.json"), JSON.stringify(report, null, 2) + "\n", "utf8");

    // eslint-disable-next-line no-console
    console.log("\n=== NIM Reliability Diagnostic ===");
    // eslint-disable-next-line no-console
    console.log(`Sample size: ${totalRuns}`);
    // eslint-disable-next-line no-console
    console.log(`Tool call rate: ${(toolCalledRuns / totalRuns * 100).toFixed(1)}%`);
    // eslint-disable-next-line no-console
    console.log(`Transport failure rate: ${(transportFailureRuns / totalRuns * 100).toFixed(1)}%`);

    expect(totalRuns).toBe(SAMPLE_SIZE);
  }, 600_000);
});
