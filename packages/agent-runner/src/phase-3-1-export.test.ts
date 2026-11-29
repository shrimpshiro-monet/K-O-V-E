import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { EditPlan } from "@kove-advanced/creation-schema";
import { loadCorpus } from "@kove-advanced/agent/eval/corpus";
import { createMirrorSnapshot, MirrorCompositor } from "./mirror-compositor";
import { replayPlan } from "./wow-eval";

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

/** Settings mirror apps/web/src/services/agent/export-job-runner.ts exactly. */
export function harnessExportSettings(project: { width: number; height: number; frameRate: number }) {
  return {
    format: "mp4" as const,
    codec: "h264" as const,
    width: project.width,
    height: project.height,
    frameRate: project.frameRate,
    bitrate: 12000,
    bitrateMode: "vbr" as const,
    quality: 85,
    keyframeInterval: 2,
    audioSettings: { format: "aac" as const, sampleRate: 48000, bitDepth: 16, bitrate: 192, channels: 2 },
  } as const;
}

function probeMp4(path: string): Record<string, unknown> {
  const raw = execFileSync("ffprobe",
    ["-v", "error", "-show_format", "-show_streams", "-of", "json", path],
    { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  const parsed = JSON.parse(raw) as {
    format?: { duration?: string; tags?: Record<string, unknown> };
    streams?: readonly Record<string, unknown>[];
  };
  const video = parsed.streams?.find((stream) => stream.codec_type === "video") ?? {};
  const audio = parsed.streams?.find((stream) => stream.codec_type === "audio") ?? {};
  return {
    durationSec: Number(parsed.format?.duration ?? 0),
    width: video.width ?? null,
    height: video.height ?? null,
    frameRate: video.avg_frame_rate ?? null,
    videoCodec: video.codec_name ?? null,
    audioCodec: audio.codec_name ?? null,
    sampleRate: audio.sample_rate ?? null,
    channels: audio.channels ?? null,
    tags: parsed.format?.tags ?? {},
    streamTags: (parsed.streams ?? []).map((stream) => stream.tags ?? {}),
  };
}

const PROBE_FIELDS = ["durationSec", "width", "height", "frameRate", "videoCodec", "audioCodec", "sampleRate", "channels"] as const;
const IDENTIFYING_TAGS = /^(creation_time|title|comment|artist|album|author|copyright|description)$/i;

/** Stream-copy review artifact with all identifying metadata stripped. */
function makeReviewCopy(original: string, reviewPath: string): Record<string, unknown> {
  execFileSync("ffmpeg", [
    "-y", "-v", "error", "-i", original, "-map", "0", "-c", "copy",
    "-map_metadata", "-1", "-fflags", "+bitexact", "-flags:a", "+bitexact", reviewPath,
  ], { maxBuffer: 16 * 1024 * 1024 });
  const probe = probeMp4(reviewPath);
  const tags = [probe.tags as Record<string, unknown>, ...(probe.streamTags as readonly Record<string, unknown>[])];
  for (const tagSet of tags) {
    for (const key of Object.keys(tagSet)) {
      if (IDENTIFYING_TAGS.test(key)) throw new Error(`Review copy still carries metadata tag: ${key}`);
    }
  }
  return probe;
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

    const replayed = await replayPlan(entry, prompt, corpusRoot, plan);
    for (const mediaPath of Object.values(replayed.mediaPaths)) {
      if (!existsSync(mediaPath)) throw new Error(`Missing media for replay: ${mediaPath}`);
    }

    mkdirSync(dirname(renderPath), { recursive: true });
    const snapshot = await createMirrorSnapshot(replayed.project, replayed.mediaPaths);
    const compositor = new MirrorCompositor(process.env.CHROMIUM_EXECUTABLE_PATH);
    let exportResult;
    try {
      const settings = harnessExportSettings(replayed.project.settings);
      exportResult = {
        settings,
        ...await compositor.exportVideo(snapshot, renderPath, settings),
        sha256: createHash("sha256").update(readFileSync(renderPath)).digest("hex"),
        probe: probeMp4(renderPath),
      };
    } finally {
      await compositor.close();
    }

    const reviewPath = renderPath.replace(/\.mp4$/i, ".review.mp4");
    const reviewProbe = makeReviewCopy(renderPath, reviewPath);
    const originalProbe = (exportResult as { probe: Record<string, unknown> }).probe;
    for (const key of PROBE_FIELDS) {
      if (originalProbe[key] !== reviewProbe[key]) {
        throw new Error(`Sanitized review copy differs on ${key}: ${String(originalProbe[key])} vs ${String(reviewProbe[key])}`);
      }
    }
    const patched = {
      ...record,
      export_result: exportResult,
      render_file: renderPath,
      review_file: reviewPath,
      review_sha256: createHash("sha256").update(readFileSync(reviewPath)).digest("hex"),
      review_probe: reviewProbe,
    };
    writeFileSync(recordPath, `${JSON.stringify(patched, null, 2)}\n`, "utf8");
    writeFileSync(`${renderPath}.report.json`, `${JSON.stringify({ ...exportResult, review_probe: reviewProbe }, null, 2)}\n`, "utf8");
    expect(existsSync(reviewPath)).toBe(true);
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
