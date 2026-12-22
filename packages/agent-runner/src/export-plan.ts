import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { EditPlan } from "@kove-advanced/creation-schema";
import type { EvalProject, EvalPrompt } from "@kove-advanced/agent/eval/corpus";
import { createMirrorSnapshot, MirrorCompositor } from "./mirror-compositor";
import { replayPlan } from "./wow-eval";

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

export function probeMp4(path: string): Record<string, unknown> {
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
export function makeReviewCopy(original: string, reviewPath: string): Record<string, unknown> {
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

export function verifyRenderProbe(probe: Record<string, unknown>): { ok: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (probe.videoCodec !== "h264") reasons.push(`video codec is ${String(probe.videoCodec)}, not h264`);
  if (probe.audioCodec !== "aac") reasons.push(`audio codec is ${String(probe.audioCodec)}, not aac`);
  if (typeof probe.durationSec !== "number" || !Number.isFinite(probe.durationSec) || probe.durationSec <= 0) {
    reasons.push("render has no positive duration");
  }
  return { ok: reasons.length === 0, reasons };
}

export interface RenderedPlan {
  readonly renderPath: string;
  readonly reviewPath: string;
  readonly renderSha256: string;
  readonly reviewSha256: string;
  readonly probe: Record<string, unknown>;
  readonly reviewProbe: Record<string, unknown>;
  readonly settings: ReturnType<typeof harnessExportSettings>;
  readonly exportResult: { readonly duration: number; readonly framesRendered: number; readonly fileSize: number };
  readonly decode: { readonly ok: boolean; readonly reasons: readonly string[] };
}

export async function renderPlan(options: {
  readonly entry: EvalProject;
  readonly prompt: EvalPrompt;
  readonly corpusRoot: string;
  readonly plan: EditPlan;
  readonly renderPath: string;
  readonly genreId?: string;
  /** Project dimensions the replay must preserve (e.g. 1080x1920 vertical). */
  readonly settingsOverride?: { width: number; height: number };
  readonly chromiumExecutablePath?: string;
  readonly onProgress?: (message: string) => void;
}): Promise<RenderedPlan> {
  const reportPath = `${options.renderPath}.report.json`;
  if (existsSync(reportPath)) {
    return JSON.parse(readFileSync(reportPath, "utf8")) as RenderedPlan;
  }
  // A killed render can leave a partial MP4 with no report; exportVideo opens
  // with "wx", so clear only that incomplete artifact before retrying.
  if (existsSync(options.renderPath)) rmSync(options.renderPath, { force: true });

  const replayed = await replayPlan(
    options.entry,
    options.prompt,
    options.corpusRoot,
    options.plan,
    options.genreId,
    options.settingsOverride,
  );
  for (const mediaPath of Object.values(replayed.mediaPaths)) {
    if (!existsSync(mediaPath)) throw new Error(`Missing media for replay: ${mediaPath}`);
  }

  mkdirSync(dirname(options.renderPath), { recursive: true });
  const snapshot = await createMirrorSnapshot(replayed.project, replayed.mediaPaths);
  const compositor = new MirrorCompositor(options.chromiumExecutablePath);
  let exportResult: RenderedPlan["exportResult"];
  try {
    options.onProgress?.(`rendering ${options.renderPath}`);
    const settings = harnessExportSettings(replayed.project.settings);
    exportResult = await compositor.exportVideo(snapshot, options.renderPath, settings);
    const probe = probeMp4(options.renderPath);
    const reviewPath = options.renderPath.replace(/\.mp4$/i, ".review.mp4");
    const reviewProbe = makeReviewCopy(options.renderPath, reviewPath);
    for (const key of PROBE_FIELDS) {
      if (probe[key] !== reviewProbe[key]) {
        throw new Error(`Sanitized review copy differs on ${key}: ${String(probe[key])} vs ${String(reviewProbe[key])}`);
      }
    }
    const rendered: RenderedPlan = {
      renderPath: options.renderPath,
      reviewPath,
      renderSha256: createHash("sha256").update(readFileSync(options.renderPath)).digest("hex"),
      reviewSha256: createHash("sha256").update(readFileSync(reviewPath)).digest("hex"),
      probe,
      reviewProbe,
      settings,
      exportResult,
      decode: verifyRenderProbe(probe),
    };
    writeFileSync(reportPath, `${JSON.stringify(rendered, null, 2)}\n`, "utf8");
    return rendered;
  } finally {
    await compositor.close();
  }
}
