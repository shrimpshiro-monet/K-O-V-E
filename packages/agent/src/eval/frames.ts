import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import type { SegmentMap, VideoSegment, VideoSegmentMap } from "@kove-advanced/creation-schema";
import type { Project } from "@kove-advanced/core/types/project";
import type { DirectorFrameImage } from "../turn-context";
import { probeMedia } from "./baseline";
import { resolveCorpusFile } from "./corpus";

/**
 * Evaluation-only footage analysis.
 *
 * This is deliberately not the production vision analyzer: it samples real
 * frames on a deterministic grid and splits each source at detected scene
 * cuts, with generic descriptions. Both arms receive the same map and frames,
 * so the comparison isolates creative planning rather than analysis drift.
 */

export const MAX_FRAMES_PER_VIDEO = 32;
export const MIN_FRAMES_PER_VIDEO = 12;
export const FRAME_WIDTH = 480;
export const MAX_SEGMENTS_PER_VIDEO = 120;
export const SCENE_THRESHOLD = 0.35;
export const MIN_SEGMENT_SECONDS = 1;
export const FALLBACK_WINDOW_SECONDS = 10;

export interface SampledFrame {
  readonly videoId: string;
  readonly timestamp: number;
  readonly filePath: string;
  readonly sha256: string;
  readonly width: number;
  readonly height: number;
}

export interface FootageAnalysis {
  readonly segmentMap: SegmentMap;
  readonly images: readonly DirectorFrameImage[];
  readonly frames: readonly SampledFrame[];
  readonly frameHashes: Readonly<Record<string, string>>;
  readonly analysisHash: string;
}

export function frameCountForDuration(duration: number): number {
  if (!Number.isFinite(duration) || duration <= 0) return MIN_FRAMES_PER_VIDEO;
  return Math.min(
    MAX_FRAMES_PER_VIDEO,
    Math.max(MIN_FRAMES_PER_VIDEO, Math.ceil(duration / FALLBACK_WINDOW_SECONDS)),
  );
}

export function frameTimestamps(duration: number, count: number): number[] {
  if (!Number.isFinite(duration) || duration <= 0 || count <= 0) return [];
  const safeCount = Math.max(1, Math.floor(count));
  return Array.from({ length: safeCount }, (_, index) =>
    Math.min(duration - 0.001, ((index + 0.5) * duration) / safeCount),
  );
}

function resampleCuts(cuts: readonly number[], maximumSegments: number): number[] {
  if (cuts.length - 1 <= maximumSegments) return [...cuts];
  const last = cuts[cuts.length - 1]!;
  const step = (cuts.length - 1) / maximumSegments;
  const resampled: number[] = [];
  for (let index = 0; index <= maximumSegments; index += 1) {
    const value = index === maximumSegments
      ? last
      : cuts[Math.min(cuts.length - 1, Math.round(index * step))]!;
    if (resampled.length === 0 || value > resampled[resampled.length - 1]!) {
      resampled.push(value);
    }
  }
  if (resampled[resampled.length - 1] !== last) resampled.push(last);
  return resampled;
}

/**
 * Builds contiguous, generic segments from detected cuts. Boundaries that
 * would create sub-second fragments are dropped; a source with no usable cut
 * falls back to fixed windows. Every segment carries a real time range but no
 * editorial label.
 */
function semanticsFor(category?: string): Pick<
  VideoSegment,
  "sceneType" | "motionLevel" | "hasDialogue"
> {
  if (category === "speech") {
    return { sceneType: "talking", motionLevel: "low", hasDialogue: true };
  }
  if (category === "sport") {
    return { sceneType: "action", motionLevel: "high", hasDialogue: false };
  }
  return { sceneType: "b-roll", motionLevel: "medium", hasDialogue: false };
}

export function buildSegmentsFromBoundaries(
  videoId: string,
  mediaName: string,
  duration: number,
  boundaries: readonly number[],
  category?: string,
): VideoSegment[] {
  const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : 0.001;
  const detected = [...new Set(
    boundaries
      .filter((time) => Number.isFinite(time) && time > MIN_SEGMENT_SECONDS && time < safeDuration - MIN_SEGMENT_SECONDS)
      .sort((a, b) => a - b),
  )];

  let cuts: number[] = [0];
  for (const time of detected) {
    const previous = cuts[cuts.length - 1]!;
    if (time - previous >= MIN_SEGMENT_SECONDS && safeDuration - time >= MIN_SEGMENT_SECONDS) {
      cuts.push(time);
    }
  }
  cuts.push(safeDuration);

  if (cuts.length < 3) {
    cuts = [0];
    for (let time = FALLBACK_WINDOW_SECONDS; time < safeDuration - MIN_SEGMENT_SECONDS; time += FALLBACK_WINDOW_SECONDS) {
      cuts.push(time);
    }
    cuts.push(safeDuration);
  }

  cuts = resampleCuts(cuts, MAX_SEGMENTS_PER_VIDEO);
  const semantics = semanticsFor(category);

  return cuts.slice(0, -1).map((start, index) => {
    const end = cuts[index + 1]!;
    return {
      id: `${videoId}-scene-${index + 1}`,
      startTime: start,
      endTime: end,
      description: `${mediaName} — ${start.toFixed(1)}s–${end.toFixed(1)}s`,
      ...semantics,
      visualContent: mediaName,
      confidence: 0.5,
    };
  });
}

export function detectSceneBoundaries(
  file: string,
  ffmpegPath = "ffmpeg",
  timeoutMs = 120_000,
): number[] {
  const result = spawnSync(
    ffmpegPath,
    [
      "-hide_banner",
      "-nostats",
      "-i",
      file,
      "-filter:v",
      `select='gt(scene,${SCENE_THRESHOLD})',showinfo`,
      "-an",
      "-f",
      "null",
      "-",
    ],
    { encoding: "utf8", maxBuffer: 32 * 1024 * 1024, timeout: timeoutMs },
  );
  if (result.status !== 0) return [];
  const text = `${result.stderr ?? ""}\n${result.stdout ?? ""}`;
  const times = [...text.matchAll(/pts_time:\s*([0-9]+(?:\.[0-9]+)?)/g)]
    .map((match) => Number(match[1]))
    .filter((time) => Number.isFinite(time));
  return [...new Set(times)].sort((a, b) => a - b);
}

function extractFrame(
  sourceFile: string,
  outputFile: string,
  timestamp: number,
  ffmpegPath: string,
): void {
  const result = spawnSync(
    ffmpegPath,
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-ss",
      timestamp.toFixed(3),
      "-i",
      sourceFile,
      "-frames:v",
      "1",
      "-vf",
      `scale=${FRAME_WIDTH}:-2`,
      "-q:v",
      "3",
      outputFile,
    ],
    { encoding: "utf8", maxBuffer: 4 * 1024 * 1024, timeout: 60_000 },
  );
  if (result.status !== 0) {
    throw new Error(
      `ffmpeg frame extraction failed at ${timestamp.toFixed(3)}s for ${sourceFile}: ` +
        `${(result.stderr ?? "").slice(0, 500)}`,
    );
  }
}

export function sourceVideoItems(project: Project): Project["mediaLibrary"]["items"] {
  return project.mediaLibrary.items.filter(
    (item) => item.type === "video" && item.analysisRole !== "reference",
  );
}

export interface SampleFootageOptions {
  readonly project: Project;
  readonly corpusRoot: string;
  readonly outputDir: string;
  readonly ffmpegPath?: string;
  /** Recorded corpus category; sets generic scene semantics, never labels. */
  readonly category?: string;
  /** Test hook; production callers use the ffmpeg-backed detector. */
  readonly detectBoundaries?: (file: string, duration: number) => readonly number[];
}

export function sampleFootageAnalysis(options: SampleFootageOptions): FootageAnalysis {
  const ffmpegPath = options.ffmpegPath ?? "ffmpeg";
  const framesDir = resolve(options.outputDir, "frames");
  mkdirSync(framesDir, { recursive: true });

  const videos: VideoSegmentMap[] = [];
  const images: DirectorFrameImage[] = [];
  const frames: SampledFrame[] = [];
  const frameHashes: Record<string, string> = {};

  for (const item of sourceVideoItems(options.project)) {
    const file = resolveCorpusFile(options.corpusRoot, item.name);
    let duration = item.metadata.duration;
    if (!Number.isFinite(duration) || duration <= 0) {
      duration = probeMedia(file).duration;
    }
    if (!Number.isFinite(duration) || duration <= 0) {
      throw new Error(`Cannot sample ${item.name}: duration is unavailable`);
    }

    const boundaries = options.detectBoundaries
      ? options.detectBoundaries(file, duration)
      : detectSceneBoundaries(file, ffmpegPath);
    const segments = buildSegmentsFromBoundaries(
      item.id,
      item.name,
      duration,
      boundaries,
      options.category,
    );
    videos.push({ videoId: item.id, duration, segments });

    const videoDir = resolve(framesDir, item.id);
    mkdirSync(videoDir, { recursive: true });
    const count = frameCountForDuration(duration);
    const timestamps = frameTimestamps(duration, count);
    const sourceWidth = item.metadata.width > 0 ? item.metadata.width : 16;
    const sourceHeight = item.metadata.height > 0 ? item.metadata.height : 9;
    const width = FRAME_WIDTH;
    const height = Math.max(2, Math.round((FRAME_WIDTH * sourceHeight) / sourceWidth / 2) * 2);

    for (const [index, timestamp] of timestamps.entries()) {
      const outputFile = resolve(videoDir, `frame-${String(index + 1).padStart(2, "0")}.jpg`);
      extractFrame(file, outputFile, timestamp, ffmpegPath);
      const bytes = readFileSync(outputFile);
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      frameHashes[`${item.id}/${index + 1}`] = sha256;
      frames.push({ videoId: item.id, timestamp, filePath: outputFile, sha256, width, height });
      images.push({
        videoId: item.id,
        mediaName: item.name,
        timestamp,
        dataUrl: `data:image/jpeg;base64,${bytes.toString("base64")}`,
        width,
        height,
        role: "source",
      });
    }
  }

  const segmentMap: SegmentMap = { videos };
  const analysisHash = createHash("sha256")
    .update(JSON.stringify({ segmentMap, frameHashes }))
    .digest("hex");
  return { segmentMap, images, frames, frameHashes, analysisHash };
}

export function writeFootageAnalysis(
  analysis: FootageAnalysis,
  outputDir: string,
): void {
  mkdirSync(outputDir, { recursive: true });
  writeFileSync(
    resolve(outputDir, "analysis.json"),
    `${JSON.stringify({
      analysisHash: analysis.analysisHash,
      segmentMap: analysis.segmentMap,
      frames: analysis.frames.map((frame) => ({
        videoId: frame.videoId,
        timestamp: frame.timestamp,
        sha256: frame.sha256,
        width: frame.width,
        height: frame.height,
      })),
    }, null, 2)}\n`,
    "utf8",
  );
}
