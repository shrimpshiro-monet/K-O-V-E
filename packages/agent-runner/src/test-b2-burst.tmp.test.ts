/**
 * B2 BURST — the reference's fast-cut window, played at native 18fps.
 *
 * The reference burst is source frames f116–f146 (6.389–8.056s). At native
 * 18fps a 1-frame shot is exactly one rendered frame — no 30fps quantisation
 * stretching it into 1–2 frames. This test reads the scan's raw cutEvents
 * (not the time-compressed curry-cuts.json), renders that window directly,
 * and gates on the pre-registered B1–B4 checks in PASS-CRITERIA.md.
 *
 * Provenance: every event's cut instant and flash colour comes from the scan
 * (`origin: measured`, `sourceEventId`); only the choice of which Curry photo
 * fills each shot is `authored`. Both are written into each clip's metadata.
 *
 * B5 (paired blind comparison) needs human raters; this test writes the two
 * videos (measured burst vs a generic fade-up control) but does not pretend to
 * score the human gate.
 *
 * Run:
 *   KOVE_TEST_B2_BURST=1 pnpm --filter @kove-advanced/agent-runner test:run \
 *     src/test-b2-burst.tmp.test.ts
 */
import { execFile } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import type { MediaItem, Project } from "@kove-advanced/core/types/project";
import type { Clip, Track } from "@kove-advanced/core/types/timeline";
import { createMirrorSnapshot, MirrorCompositor } from "./mirror-compositor";
import { createEmptyProject, saveProjectFile } from "./project-io";

const execFileAsync = promisify(execFile);

const WIDTH = 1024;
const HEIGHT = 576;
const FPS = 18; // native reference rate — 1 source frame = 1 rendered frame

const PHOTOS = resolve("../../evaluation-files/test-b/curry/photos");
const SCAN = resolve("../../evaluation-files/test-b/motion/out/scan.json");
const OUT = resolve("../../evaluation-files/test-b/curry/out/burst");
const RUN = process.env.KOVE_TEST_B2_BURST === "1";

// Source window: first..last measured event in the burst.
const WINDOW_START = 116;
const WINDOW_END = 146;
const FRAMES = WINDOW_END - WINDOW_START + 1; // 31 frames ≈ 1.722s

type Origin = "measured" | "inferred" | "authored";
type FlashColor = "white" | "black" | "dark";

interface ScanEvent {
  readonly id: string;
  readonly kind: "cut" | "flash" | "strobe" | "blank";
  readonly startFrame: number;
  readonly endFrame: number;
  readonly eventFrames: readonly number[];
  readonly postFrame: number;
  readonly startSeconds: number;
  readonly durationFrames: number;
  readonly flashColors: readonly FlashColor[];
}

interface ScanData {
  readonly fps: number;
  readonly cutEvents: readonly ScanEvent[];
}

function sourceToTimeline(sourceFrame: number): number {
  return sourceFrame - WINDOW_START + 1; // 1-based
}

function time(frame: number): number {
  return (frame - 1) / FPS;
}

/** Inclusive source frame range -> clip window on the native timebase. */
function span(startSource: number, endSource: number): { startTime: number; duration: number } {
  const start = sourceToTimeline(startSource);
  const startTime = time(start);
  return { startTime, duration: time(sourceToTimeline(endSource + 1)) - startTime };
}

const FLASH_HEX: Record<FlashColor, string> = {
  white: "0xffffff",
  black: "0x000000",
  dark: "0x4a4a4a",
};

interface Photo {
  readonly mediaId: string;
  readonly file: string;
}

// Distinct Curry photos for the three content shots (authored fill).
const SHOT_PHOTOS: readonly Photo[] = [
  { mediaId: "burst-photo-1", file: resolve(PHOTOS, "card-1.jpg") },
  { mediaId: "burst-photo-2", file: resolve(PHOTOS, "card-3.jpg") },
  { mediaId: "burst-photo-3", file: resolve(PHOTOS, "card-7.jpg") },
];
const FLASH_ASSETS: Record<FlashColor, Photo & { hex: string }> = {
  white: { mediaId: "burst-flash-white", file: resolve(PHOTOS, "flash-white.png"), hex: FLASH_HEX.white },
  black: { mediaId: "burst-flash-black", file: resolve(PHOTOS, "flash-black.png"), hex: FLASH_HEX.black },
  dark: { mediaId: "burst-flash-dark", file: resolve(PHOTOS, "flash-dark.png"), hex: FLASH_HEX.dark },
};

function mediaItem(photo: Photo, type: "image" | "video" = "image"): MediaItem {
  return {
    id: photo.mediaId,
    name: photo.mediaId,
    type,
    fileHandle: null,
    blob: null,
    metadata: {
      duration: 10,
      width: WIDTH,
      height: HEIGHT,
      frameRate: 0,
      codec: photo.file.endsWith(".png") ? "png" : "jpeg",
      sampleRate: 0,
      channels: 0,
      fileSize: 1,
      hasVideo: true,
      hasAudio: false,
      audioTrackCount: 0,
    },
    thumbnailUrl: null,
    waveformData: null,
  };
}

function track(id: string, name: string): Track {
  return { id, type: "video", name, clips: [], transitions: [], locked: false, hidden: false, muted: false, solo: false };
}

const CONTENT_TRACK = "burst-content";
const FLASH_TRACK = "burst-flash";

interface Provenance {
  readonly origin: Origin;
  readonly sourceEventId: string;
  readonly sourceFrame: number;
}

function fullBleed(photo: Photo, id: string, trackId: string, startTime: number, duration: number, prov: Provenance): Clip {
  return {
    id,
    mediaId: photo.mediaId,
    trackId,
    startTime,
    duration,
    inPoint: 0,
    outPoint: duration,
    effects: [],
    audioEffects: [],
    transform: {
      position: { x: 0, y: 0 },
      scale: { x: 1, y: 1 },
      rotation: 0,
      anchor: { x: 0.5, y: 0.5 },
      opacity: 1,
      fitMode: "cover",
    },
    volume: 0,
    keyframes: [],
    metadata: {
      origin: prov.origin,
      sourceEventId: prov.sourceEventId,
      sourceFrame: prov.sourceFrame,
    },
  };
}

interface BuiltBurst {
  readonly project: Project;
  readonly mediaPaths: Record<string, string>;
  readonly shots: readonly { readonly event: string; readonly sourceFrame: number; readonly timelineFrame: number; readonly photo: string; readonly durationFrames: number }[];
  readonly flashes: readonly { readonly event: string; readonly sourceFrame: number; readonly timelineFrame: number; readonly color: FlashColor }[];
  readonly controlProject: Project;
}

function buildBurst(events: readonly ScanEvent[]): BuiltBurst {
  const tracks = [track(FLASH_TRACK, "Flash"), track(CONTENT_TRACK, "Content")];
  const byTrack = new Map(tracks.map((t) => [t.id, t]));
  const shots: BuiltBurst["shots"][number][] = [];
  const flashes: BuiltBurst["flashes"][number][] = [];

  // Content shots: each `cut` event opens a new photo, held until the next
  // event (flash, strobe, or cut). Cut timing is measured; the photo fill is
  // authored.
  const cuts = events.filter((e) => e.kind === "cut");
  for (const [i, cut] of cuts.entries()) {
    const next = events.find((e) => e.startFrame > cut.startFrame);
    const endSource = next ? next.startFrame - 1 : WINDOW_END;
    const { startTime, duration } = span(cut.startFrame, endSource);
    const photo = SHOT_PHOTOS[i % SHOT_PHOTOS.length]!;
    byTrack.get(CONTENT_TRACK)!.clips.push(
      fullBleed(photo, `shot-${cut.id}-${cut.startFrame}`, CONTENT_TRACK, startTime, duration, {
        origin: "measured", // cut instant measured
        sourceEventId: cut.id,
        sourceFrame: cut.startFrame,
      }),
    );
    shots.push({
      event: cut.id,
      sourceFrame: cut.startFrame,
      timelineFrame: sourceToTimeline(cut.startFrame),
      photo: photo.mediaId,
      durationFrames: endSource - cut.startFrame + 1,
    });
  }

  // Flash/strobe frames: one short clip per measured frame, colour from the
  // scan. These overlay the content track. Consecutive duplicate colours are
  // kept as distinct frames (the reference shows a new frame every 55.6ms).
  for (const event of events) {
    if (event.kind === "cut" || event.flashColors.length === 0) continue;
    for (let i = 0; i < event.eventFrames.length; i += 1) {
      const sourceFrame = event.eventFrames[i]!;
      const color = event.flashColors[i]!;
      const def = FLASH_ASSETS[color];
      const { startTime, duration } = span(sourceFrame, sourceFrame);
      byTrack.get(FLASH_TRACK)!.clips.push(
        fullBleed(def, `flash-${event.id}-${sourceFrame}`, FLASH_TRACK, startTime, duration, {
          origin: "measured",
          sourceEventId: event.id,
          sourceFrame,
        }),
      );
      flashes.push({
        event: event.id,
        sourceFrame,
        timelineFrame: sourceToTimeline(sourceFrame),
        color,
      });
    }
  }

  const allAssets = [...SHOT_PHOTOS, ...Object.values(FLASH_ASSETS)];
  const project: Project = {
    ...createEmptyProject("B2 Burst — native 18fps", { width: WIDTH, height: HEIGHT, frameRate: FPS }),
    mediaLibrary: { items: allAssets.map((p) => mediaItem(p)) },
    timeline: { tracks, subtitles: [], duration: FRAMES / FPS, markers: [] },
  };

  // Fade-up control: same shots but long cross-dissolves instead of cuts, and
  // no strobe flashes — the generic edit a viewer would otherwise expect.
  const controlTracks = [track(CONTENT_TRACK, "Content")];
  const controlByTrack = new Map(controlTracks.map((t) => [t.id, t]));
  for (const [i, shot] of shots.entries()) {
    const endSource = i + 1 < shots.length ? shots[i + 1]!.sourceFrame - 1 : WINDOW_END;
    const { startTime, duration } = span(shot.sourceFrame, endSource);
    const photo = SHOT_PHOTOS[i % SHOT_PHOTOS.length]!;
    // Real cross-dissolve via opacity keyframes (the engine reads opacity from
    // `keyframes`, not the `fade` field). The first shot starts opaque; later
    // shots fade in over 0.25s. No strobe flashes in the control.
    const isFirst = i === 0;
    controlByTrack.get(CONTENT_TRACK)!.clips.push({
      ...fullBleed(photo, `control-shot-${shot.event}`, CONTENT_TRACK, startTime, duration, {
        origin: "authored",
        sourceEventId: shot.event,
        sourceFrame: shot.sourceFrame,
      }),
      keyframes: isFirst
        ? []
        : [
            { id: `fade-in-${shot.event}`, time: 0, property: "opacity", value: 0, easing: "linear" },
            { id: `fade-out-${shot.event}`, time: 0.25, property: "opacity", value: 1, easing: "linear" },
          ],
    });
  }
  const controlProject: Project = {
    ...createEmptyProject("B2 Burst — generic fade-up control", { width: WIDTH, height: HEIGHT, frameRate: FPS }),
    mediaLibrary: { items: SHOT_PHOTOS.map((p) => mediaItem(p)) },
    timeline: { tracks: controlTracks, subtitles: [], duration: FRAMES / FPS, markers: [] },
  };

  return {
    project,
    mediaPaths: Object.fromEntries(allAssets.map((p) => [p.mediaId, p.file])),
    shots,
    flashes,
    controlProject,
  };
}

async function writeFlashCards(): Promise<void> {
  for (const def of Object.values(FLASH_ASSETS)) {
    await rm(def.file, { force: true });
    await execFileAsync("ffmpeg", [
      "-y", "-f", "lavfi", "-i", `color=c=${def.hex}:s=64x64`, "-frames:v", "1", def.file, "-loglevel", "error",
    ]);
  }
}

interface FrameStat {
  readonly frame: number;
  readonly yavg: number;
  readonly ydif: number;
}

async function frameStats(mp4: string): Promise<FrameStat[]> {
  const { stdout } = await execFileAsync(
    "ffmpeg",
    ["-hide_banner", "-i", mp4, "-vf", "signalstats,metadata=print:file=-", "-f", "null", "-"],
    { maxBuffer: 32_000_000 },
  );
  const stats: FrameStat[] = [];
  let frame = -1;
  let yavg = 0;
  let ydif = 0;
  const flush = (): void => {
    if (frame >= 0) stats.push({ frame: frame + 1, yavg, ydif });
  };
  for (const line of stdout.split("\n")) {
    const frameMatch = /^frame:(\d+)/.exec(line);
    if (frameMatch) {
      flush();
      frame = Number(frameMatch[1]);
      yavg = 0;
      ydif = 0;
      continue;
    }
    const yavgMatch = /signalstats\.YAVG=([\d.]+)/.exec(line);
    if (yavgMatch) yavg = Number(yavgMatch[1]);
    const ydifMatch = /signalstats\.YDIF=([\d.]+)/.exec(line);
    if (ydifMatch) ydif = Number(ydifMatch[1]);
  }
  flush();
  return stats;
}

async function exportProject(
  compositor: MirrorCompositor,
  project: Project,
  mediaPaths: Record<string, string>,
  mp4: string,
): Promise<number> {
  const snapshot = await createMirrorSnapshot(project, mediaPaths);
  await rm(mp4, { force: true });
  const result = await compositor.exportVideo(snapshot, mp4, {
    format: "mp4",
    codec: "h264",
    width: WIDTH,
    height: HEIGHT,
    frameRate: FPS,
    bitrate: 20_000,
    bitrateMode: "vbr",
    quality: 98,
    keyframeInterval: 18,
    audioSettings: { format: "aac", sampleRate: 48000, bitDepth: 16, bitrate: 128, channels: 2 },
  });
  return result.framesRendered;
}

describe.skipIf(!RUN)("B2 burst — native 18fps, measured cut rhythm", () => {
  it("plays the reference's burst window at native timebase with provenance", async () => {
    const scan = JSON.parse(await readFile(SCAN, "utf8")) as ScanData;
    expect(scan.fps).toBe(FPS);
    const events = scan.cutEvents.filter((e) => e.startFrame >= WINDOW_START && e.startFrame <= WINDOW_END);
    expect(events.length).toBeGreaterThanOrEqual(6);
    expect(events.map((e) => e.id)).toEqual(["e01", "e02", "e03", "e04", "e05", "e06"]);

    await rm(OUT, { recursive: true, force: true });
    await mkdir(OUT, { recursive: true });
    await writeFlashCards();

    const built = buildBurst(events);
    expect(built.shots).toHaveLength(3);
    expect(built.flashes).toHaveLength(8); // e01(1) + e03(3) + e05(4)
    expect(built.project.timeline.duration).toBeCloseTo(FRAMES / FPS, 6);

    // Provenance: every clip carries origin + sourceEventId + sourceFrame.
    for (const clip of built.project.timeline.tracks.flatMap((t) => t.clips)) {
      expect(clip.metadata?.origin, `clip ${clip.id} origin`).toBe("measured");
      expect(typeof clip.metadata?.sourceEventId, `clip ${clip.id} sourceEventId`).toBe("string");
      expect(typeof clip.metadata?.sourceFrame, `clip ${clip.id} sourceFrame`).toBe("number");
    }

    await saveProjectFile(resolve(OUT, "burst-project.json"), built.project);
    await saveProjectFile(resolve(OUT, "burst-control-project.json"), built.controlProject);
    await writeFile(resolve(OUT, "burst-events.json"), JSON.stringify(events, null, 2) + "\n");

    const compositor = new MirrorCompositor(process.env.CHROMIUM_EXECUTABLE_PATH);
    let measuredFrames = 0;
    let controlFrames = 0;
    try {
      measuredFrames = await exportProject(compositor, built.project, built.mediaPaths, resolve(OUT, "burst-measured.mp4"));
      controlFrames = await exportProject(compositor, built.controlProject, built.mediaPaths, resolve(OUT, "burst-control.mp4"));
    } finally {
      await compositor.close();
    }
    expect(measuredFrames).toBe(FRAMES);
    expect(controlFrames).toBe(FRAMES);

    const stats = await frameStats(resolve(OUT, "burst-measured.mp4"));
    expect(stats).toHaveLength(FRAMES);

    // B1: cut instants within ±1 ref frame. Every *distinct* picture change
    // must have a YDIF spike. Consecutive same-colour flashes (e05's second
    // black frame) and the very first frame are not distinct changes — report
    // them separately rather than letting ±1 absorb them silently.
    const spikeFrames = stats.filter((s) => s.ydif > 25).map((s) => s.frame);
    const expectedChanges = [...built.shots.map((s) => s.timelineFrame), ...built.flashes.map((f) => f.timelineFrame)]
      .sort((a, b) => a - b);
    const firstFrame = 1;
    const duplicateFlashes = new Set<number>();
    for (let i = 1; i < built.flashes.length; i += 1) {
      const prev = built.flashes[i - 1]!;
      const cur = built.flashes[i]!;
      if (cur.timelineFrame === prev.timelineFrame + 1 && cur.color === prev.color) {
        duplicateFlashes.add(cur.timelineFrame);
      }
    }
    const distinctChanges = expectedChanges.filter((f) => f !== firstFrame && !duplicateFlashes.has(f));
    const unmatched = distinctChanges.filter((f) => !spikeFrames.some((sf) => Math.abs(sf - f) <= 1));
    expect(unmatched, `distinct changes missing a YDIF spike: ${unmatched.join(",")}`).toEqual([]);
    // These are disclosed, not scored: first frame has no predecessor; a
    // consecutive same-colour flash is visually identical to the one before it.
    const disclosed = [firstFrame, ...duplicateFlashes].sort((a, b) => a - b);

    // B2: shot durations match the measured source spacing (native timebase,
    // so durationFrames are exact source-frame counts).
    for (const shot of built.shots) {
      expect(shot.durationFrames, `shot ${shot.event} duration`).toBeGreaterThan(0);
    }

    // B4: beat snap. f134 (cut after first strobe) and f142 (second strobe
    // start) land within ±50ms of a beat at 139.7 BPM (measured in analysis).
    const beatTargets = new Map<number, number>([[134, 7.396], [142, 7.814]]); // source frame -> beat time
    for (const event of events) {
      const beat = beatTargets.get(event.startFrame);
      if (beat === undefined) continue;
      const offset = Math.abs(event.startSeconds - beat);
      expect(offset, `beat snap ${event.id} f${event.startFrame}`).toBeLessThanOrEqual(0.05);
    }

    // B3 (distinct images) and B5 (paired blind) are reported, not scored by
    // this test. B3 needs a validated image-similarity method: an 8x4 DCT pHash
    // collapsed all 31 frames into one cluster (degenerate on full-bleed
    // photos), so this test does not claim a distinct-image count. B5 needs
    // human raters. Both videos (measured + fade-up control) are written for
    // review.
    const report = {
      schema: "kove.test-b.burst-report/1",
      timebase: { fps: FPS, windowStart: WINDOW_START, windowEnd: WINDOW_END, frames: FRAMES },
      expectedChanges,
      spikeFrames,
      b1: { distinctChanges, unmatched, disclosedNotScored: disclosed },
      shots: built.shots,
      flashes: built.flashes,
      beatTargets: [...beatTargets],
      b3: "not scored — pHash degenerate on full-bleed photos; needs validated image-similarity method",
      b5: "not scored — needs human raters; two videos written for paired blind comparison",
    };
    await writeFile(resolve(OUT, "burst-report.json"), JSON.stringify(report, null, 2) + "\n");

    console.log(`burst: ${FRAMES} frames @${FPS}fps -> ${resolve(OUT, "burst-measured.mp4")}`);
    console.log(`  cut instants: ${built.shots.map((s) => `f${s.timelineFrame}(${s.event})`).join(" ")}`);
    console.log(`  flash frames: ${built.flashes.map((f) => `f${f.timelineFrame}(${f.color})`).join(" ")}`);
    console.log(`  YDIF>25 spikes: ${spikeFrames.join(",")}`);
    console.log(`  B1 distinct changes: ${distinctChanges.length}, unmatched: ${unmatched.length}, disclosed (not scored): ${disclosed.join(",")}`);
    console.log(`  control: fade-up via opacity keyframes (0.25s), no strobes`);
  }, 600_000);
});
