import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { EditPlan } from "@kove-advanced/creation-schema";
import { loadCorpus } from "@kove-advanced/agent/eval/corpus";
import { harnessExportSettings, renderPlan } from "./export-plan";

const ROOT = resolve(new URL("../../../", import.meta.url).pathname);
const ENABLED = process.env.KOVE_EVAL_PHASE31_EXPORT === "1";

interface RunRecord {
  readonly case_id: string;
  readonly prompt_id: string;
  readonly first_pass_plan?: EditPlan | null;
  readonly final_plan?: EditPlan | null;
  readonly export_result?: unknown;
  readonly render_file?: string | null;
  readonly review_file?: string | null;
  readonly review_sha256?: string | null;
  readonly review_probe?: unknown;
}



/**
 * Browser ExportEngine stage for the A/B harness. Materialization alone does
 * not produce a reviewable MP4; this replays the saved final plan and renders
 * it with the same export path the app uses.
 *
 *   KOVE_EVAL_PHASE31_EXPORT=1 \
 *   KOVE_EVAL_PHASE31_RECORD=<run-record.json> \
 *   KOVE_EVAL_PHASE31_RENDER=<output.mp4> \
 *   pnpm --filter @kove-advanced/agent-runner test:run src/phase-3-1-export.test.ts
 */
describe.skipIf(!ENABLED)("phase 3.1 export stage", () => {
  it("exports a saved plan and patches the run record", async () => {
    const recordPath = resolve(process.env.KOVE_EVAL_PHASE31_RECORD ?? "");
    const renderPath = resolve(process.env.KOVE_EVAL_PHASE31_RENDER ?? "");
    if (!recordPath || !renderPath) {
      throw new Error("Set KOVE_EVAL_PHASE31_RECORD and KOVE_EVAL_PHASE31_RENDER");
    }
    const record = JSON.parse(readFileSync(recordPath, "utf8")) as RunRecord;
    const plan = record.final_plan ?? record.first_pass_plan;
    if (!plan) throw new Error(`Run record has no plan: ${recordPath}`);

    const corpusPath = resolve(ROOT, process.env.KOVE_EVAL_CORPUS ?? "evaluation-files/projects.json");
    const corpusRoot = resolve(ROOT, process.env.KOVE_EVAL_CORPUS_ROOT ?? "evaluation-files");
    const corpus = loadCorpus(corpusPath);
    const entry = corpus.find((candidate) => candidate.id === record.case_id);
    const prompt = entry?.prompts.find((candidate) => candidate.id === record.prompt_id);
    if (!entry || !prompt) throw new Error(`Unknown case/prompt: ${record.case_id}/${record.prompt_id}`);

    const rendered = await renderPlan({
      entry,
      prompt,
      corpusRoot,
      plan,
      renderPath,
      chromiumExecutablePath: process.env.CHROMIUM_EXECUTABLE_PATH,
    });
    const patched = {
      ...record,
      export_result: rendered.exportResult,
      render_file: rendered.renderPath,
      review_file: rendered.reviewPath,
      review_sha256: rendered.reviewSha256,
      review_probe: rendered.reviewProbe,
    };
    writeFileSync(recordPath, `${JSON.stringify(patched, null, 2)}\n`, "utf8");
    expect(existsSync(rendered.reviewPath)).toBe(true);
    expect(rendered.decode.ok, rendered.decode.reasons.join("; ")).toBe(true);
  }, 600_000);
});

describe("phase 3.1 export parity (offline)", () => {
  it("uses the same settings and backend as the application export path", () => {
    const app = readFileSync(join(ROOT, "apps/web/src/services/agent/export-job-runner.ts"), "utf8");
    for (const token of [
      "bitrate: 12000", "bitrateMode: \"vbr\"", "quality: 85", "keyframeInterval: 2",
      "sampleRate: 48000, bitDepth: 16, bitrate: 192, channels: 2",
    ]) {
      expect(app, token).toContain(token);
    }
    expect(harnessExportSettings({ width: 1920, height: 1080, frameRate: 30 })).toMatchObject({
      format: "mp4", codec: "h264", width: 1920, height: 1080, frameRate: 30,
      bitrate: 12000, bitrateMode: "vbr", quality: 85, keyframeInterval: 2,
      audioSettings: { format: "aac", sampleRate: 48000, bitDepth: 16, bitrate: 192, channels: 2 },
    });
    const compositor = readFileSync(join(ROOT, "packages/agent-runner/src/mirror-browser.ts"), "utf8");
    expect(compositor).toContain("new ExportEngine");
  });
});
