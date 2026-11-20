/**
 * B2 CURRY — one 9s timeline cut to the measured reference rhythm.
 *
 * The reference's 25 diff peaks were reclassified (return-ratio + blank-frame
 * tests) into 20 events: 15 hard cuts, 3 strobes, 1 flash, 1 blank. That list
 * is serialised to `evaluation-files/test-b/motion/dna/curry-cuts.json` with
 * each event quantised onto this project's 30fps grid. This test builds ONE
 * project from that list — no ffmpeg concat, no page fades:
 *
 *   act curry  f  1.. 94   page one   (3.13s hold, enters on the first cut)
 *   act thirty f 95..189   page two   (opens on the measured cut at 3.13s)
 *   act four   f190..270   page three (opens on the measured cut at 6.30s)
 *
 * Inside an act the measured cuts switch the picture between the composed
 * page and a full-bleed insert, and the measured strobes/flashes paint solid
 * frames above everything. Every shot is a clip with a hard in/out; the only
 * timing that is authored here is which page/insert each shot opens on.
 *
 * The render is then measured from its own pixels with ffmpeg `signalstats`:
 * YDIF at every measured cut frame (hard-edit proof), YAVG on every flash
 * frame (colour), and the number of visual changes inside the burst window.
 *
 * Run:
 *   KOVE_TEST_B2_CURRY=1 pnpm --filter @kove-advanced/agent-runner test:run \
 *     src/test-b2-curry.tmp.test.ts
 */
import { execFile } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import type { Project, MediaItem } from "@kove-advanced/core/types/project";
import type { Clip, Track } from "@kove-advanced/core/types/timeline";
import { createMirrorSnapshot, MirrorCompositor } from "./mirror-compositor";
import { createEmptyProject, saveProjectFile } from "./project-io";
import {
  spreadLayout,
  spreadTrackList,
  type SpreadAsset,
  type SpreadLayers,
  type SpreadMedia,
  type SpreadPalette,
} from "./spread-layout";

const execFileAsync = promisify(execFile);

const WIDTH = 1024;
const HEIGHT = 576;
const FPS = 30;
const CURRY = resolve("../../evaluation-files/test-b/curry");
const PHOTOS = resolve(CURRY, "photos");
const DNA_FILE = resolve("../../evaluation-files/test-b/motion/dna/curry-cuts.json");
const OUT = resolve(CURRY, "out", "cut");
const RUN = process.env.KOVE_TEST_B2_CURRY === "1";

/** Front-most first: flash paints over inserts, inserts over the spread. */
const TRACKS = {
  flash: "curry-flash",
  insert: "curry-insert",
} as const;

// ---------------------------------------------------------------- cut dna

type FlashColor = "white" | "black" | "dark";

interface CutEvent {
  readonly id: string;
  readonly kind: "cut" | "flash" | "strobe" | "blank";
  readonly sourceFrames: readonly number[];
  readonly sourceSeconds: number;
  readonly targetFrame: number;
  readonly targetSeconds: number;
  readonly flashColors: readonly FlashColor[];
  readonly framesUntilNext: number;
  readonly durationMs: number;
}

interface CutDna {
  readonly schema: string;
  readonly source: {
    readonly file: string;
    readonly fps: number;
    readonly windowStartFrame: number;
    readonly windowEndFrame: number;
  };
  readonly target: {
    readonly width: number;
    readonly height: number;
    readonly fps: number;
    readonly frames: number;
    readonly durationSeconds: number;
  };
  readonly counts: {
    readonly sourceEvents: number;
    readonly realizedEvents: number;
    readonly cuts: number;
    readonly flashes: number;
    readonly dropped: number;
  };
  readonly acts: readonly {
    readonly id: ActId;
    readonly startFrame: number;
    readonly endFrame: number;
    readonly startSeconds: number;
    readonly endSeconds: number;
    readonly opensOnCut: string;
  }[];
  readonly events: readonly CutEvent[];
  readonly droppedEvents: readonly { readonly id: string; readonly reason: string }[];
}

async function loadDna(): Promise<CutDna> {
  return JSON.parse(await readFile(DNA_FILE, "utf8")) as CutDna;
}

// ---------------------------------------------------------------- assets

interface Asset extends SpreadAsset {
  readonly file: string;
  readonly type: "image" | "video";
  readonly duration: number;
}

function asset(
  mediaId: string,
  file: string,
  width: number,
  height: number,
  type: "image" | "video" = "image",
): Asset {
  return {
    mediaId,
    file: resolve(PHOTOS, file),
    width,
    height,
    type,
    duration: type === "video" ? 3.2 : 10,
  };
}

const PAGE_CREAM = asset("page-cream", "page-curry.png", 1024, 576);
const COLUMN_NAVY = asset("column-navy", "column-curry.png", 293, 576);
const PAGE_NAVY = asset("page-navy", "page-navy.png", 1024, 576);
const COLUMN_CREAM = asset("column-cream", "column-cream.png", 293, 576);
const PAGE_SAND = asset("page-sand", "page-sand.png", 1024, 576);
const COLUMN_DEEP = asset("column-deep", "column-deep.png", 293, 576);

const ACCENT_JERSEY = asset("accent-jersey", "accent.jpg", 480, 640);
const ACCENT_CELEBRATION = asset("accent-celebration", "accent-celebration.jpg", 480, 640);
const ACCENT_SHOOTING = asset("accent-shooting", "accent-shooting.jpg", 480, 640);
const AVATAR = asset("avatar", "avatar.png", 300, 300);

const CARD_CELEBRATION = asset("card-celebration", "card-1.jpg", 480, 640);
const CARD_SHORT_VIDEO = asset("card-short", "card-2.mp4", 480, 640, "video");
const CARD_TROPHIES = asset("card-trophies", "card-3.jpg", 480, 640);
const CARD_SHOOTING = asset("card-shooting", "card-4.jpg", 480, 640);
const CARD_LONG_VIDEO = asset("card-long", "card-5.mp4", 480, 640, "video");
const CARD_AWARD = asset("card-award", "card-6.jpg", 480, 640);
const CARD_JERSEY = asset("card-jersey", "card-7.jpg", 480, 640);

const FLASH_HEX: Record<FlashColor, string> = {
  white: "0xffffff",
  black: "0x000000",
  // Mid-grey: the reference's "dark" flashes measure luma 50..160, not black.
  dark: "0x4a4a4a",
};

// ---------------------------------------------------------------- acts

type ActId = "curry" | "thirty" | "four";

interface ActSpec {
  readonly id: ActId;
  readonly page: Asset;
  readonly column: Asset;
  readonly accent: Asset;
  readonly avatar: Asset;
  readonly cards: readonly Asset[];
  readonly palette: SpreadPalette;
  readonly headline: string;
  readonly body: string;
}

const ACTS: readonly ActSpec[] = [
  {
    id: "curry",
    page: PAGE_CREAM,
    column: COLUMN_NAVY,
    accent: ACCENT_JERSEY,
    avatar: AVATAR,
    cards: [CARD_CELEBRATION, CARD_SHORT_VIDEO, CARD_TROPHIES],
    palette: { ink: "#16263f", letter: "#e8b34a" },
    headline: "CURRY",
    body:
      "Stephen Curry never arrives at the moment; he builds toward it. The warm-up is a ritual, " +
      "the shot is a decision, the celebration is the release. Four championships, two MVPs, one " +
      "motion, repeated until it looks effortless.",
  },
  {
    id: "thirty",
    page: PAGE_NAVY,
    column: COLUMN_CREAM,
    accent: ACCENT_CELEBRATION,
    avatar: AVATAR,
    cards: [CARD_SHOOTING, CARD_LONG_VIDEO, CARD_AWARD],
    palette: { ink: "#efe3cf", letter: "#12233f" },
    headline: "30",
    body:
      "Thirty is the number on the back, not the limit of the range. He shoots from the logo, " +
      "runs the floor, and makes the impossible look like repetition. The work is the story.",
  },
  {
    id: "four",
    page: PAGE_SAND,
    column: COLUMN_DEEP,
    accent: ACCENT_SHOOTING,
    avatar: AVATAR,
    cards: [CARD_JERSEY, CARD_TROPHIES, CARD_AWARD],
    palette: { ink: "#16263f", letter: "#e8b34a" },
    headline: "FOUR",
    body:
      "Four championships. Two MVPs. One motion. The celebration changes; the work does not. " +
      "The number stays on the back, and the standard stays in the room. The room is the same.",
  },
];

/**
 * Which picture each measured cut opens on. Pages are the three acts; inserts
 * are full-bleed photos from the same batch. Every cut therefore lands on a
 * different picture than the frame before it.
 */
const SHOT_PLAN: Record<string, { kind: "page"; act: ActId } | { kind: "insert"; mediaId: string }> = {
  e00: { kind: "page", act: "curry" },
  e02: { kind: "page", act: "thirty" },
  e04: { kind: "insert", mediaId: CARD_CELEBRATION.mediaId },
  e06: { kind: "page", act: "thirty" },
  e07: { kind: "insert", mediaId: CARD_SHOOTING.mediaId },
  e08: { kind: "page", act: "thirty" },
  e09: { kind: "insert", mediaId: CARD_AWARD.mediaId },
  e11: { kind: "page", act: "four" },
  e12: { kind: "insert", mediaId: CARD_JERSEY.mediaId },
  e13: { kind: "page", act: "four" },
  e14: { kind: "insert", mediaId: CARD_TROPHIES.mediaId },
  e15: { kind: "page", act: "four" },
  e16: { kind: "insert", mediaId: CARD_LONG_VIDEO.mediaId },
  e19: { kind: "page", act: "four" },
};

// ---------------------------------------------------------------- project

function time(frame: number): number {
  return (frame - 1) / FPS;
}

/** Inclusive frame range -> clip window. Boundaries are computed from absolute
 *  frame times so that a clip's end is bit-identical to the next clip's start;
 *  start + frameCount accumulates float error and bleeds one frame. */
function span(startFrame: number, endFrame: number): { startTime: number; duration: number } {
  const startTime = time(startFrame);
  return { startTime, duration: time(endFrame + 1) - startTime };
}

function mediaItem(def: Asset): MediaItem {
  const isVideo = def.type === "video";
  return {
    id: def.mediaId,
    name: def.mediaId,
    type: def.type,
    fileHandle: null,
    blob: null,
    metadata: {
      duration: def.duration,
      width: def.width,
      height: def.height,
      frameRate: isVideo ? FPS : 0,
      codec: isVideo ? "h264" : def.file.endsWith(".png") ? "png" : "jpeg",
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

function track(id: string, type: Track["type"], name: string): Track {
  return { id, type, name, clips: [], transitions: [], locked: false, hidden: false, muted: false, solo: false };
}

function buildAct(spec: ActSpec, duration: number): SpreadLayers {
  const media: SpreadMedia = {
    page: spec.page,
    column: spec.column,
    accent: spec.accent,
    avatar: spec.avatar,
    cards: spec.cards,
  };
  return spreadLayout({
    width: WIDTH,
    height: HEIGHT,
    duration,
    palette: spec.palette,
    fonts: { display: "Anton", body: "Courier Prime" },
    content: { headline: spec.headline, body: spec.body },
    media,
    // No motion: the page is composed and held, so a shot change is a hard cut
    // rather than a replayed entrance fade.
    motion: undefined,
    grid: { headlineBleed: 0.86 },
  });
}

function retime(clip: Clip, prefix: string, startTime: number, duration: number): Clip {
  return {
    ...clip,
    id: `${prefix}-${clip.id}`,
    startTime,
    duration,
    outPoint: Math.min(duration, clip.outPoint || duration),
    keyframes: clip.keyframes.map((kf) => ({ ...kf, id: `${prefix}-${kf.id}` })),
  };
}

function fullBleed(def: Asset, id: string, trackId: string, startTime: number, duration: number): Clip {
  return {
    id,
    mediaId: def.mediaId,
    trackId,
    startTime,
    duration,
    inPoint: 0,
    outPoint: Math.min(duration, def.duration),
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
  };
}

interface BuiltCut {
  readonly project: Project;
  readonly mediaPaths: Record<string, string>;
  readonly cuts: readonly CutEvent[];
  readonly shots: readonly {
    readonly event: string;
    readonly startFrame: number;
    readonly endFrame: number;
    readonly content: string;
  }[];
  readonly flashes: readonly { readonly event: string; readonly frame: number; readonly color: FlashColor }[];
}

function buildCut(dna: CutDna): BuiltCut {
  const totalFrames = dna.target.frames;
  const duration = totalFrames / FPS;
  const tracks: Track[] = [
    track(TRACKS.flash, "video", "Flash"),
    track(TRACKS.insert, "video", "Inserts"),
    ...spreadTrackList(),
  ];
  const byTrack = new Map(tracks.map((item) => [item.id, item]));

  const layers = new Map<ActId, SpreadLayers>(ACTS.map((spec) => [spec.id, buildAct(spec, duration)]));

  const cuts = dna.events.filter((event) => event.kind === "cut");
  const shots: BuiltCut["shots"][number][] = [];
  const flashes: BuiltCut["flashes"][number][] = [];
  const textClips: SpreadLayers["textClips"][number][] = [];

  for (const [index, cut] of cuts.entries()) {
    const plan = SHOT_PLAN[cut.id];
    if (!plan) throw new Error(`no shot plan for measured cut ${cut.id}`);
    const startFrame = cut.targetFrame;
    const endFrame = index + 1 < cuts.length ? cuts[index + 1]!.targetFrame - 1 : totalFrames;
    const { startTime, duration: shotDuration } = span(startFrame, endFrame);
    const prefix = `${cut.id}-${startFrame}`;

    if (plan.kind === "page") {
      const act = layers.get(plan.act);
      if (!act) throw new Error(`unknown act ${plan.act}`);
      for (const clip of act.clips) {
        byTrack.get(clip.trackId)!.clips.push(retime(clip, prefix, startTime, shotDuration));
      }
      // The page carries its own type; text clips are retimed with it.
      textClips.push(
        ...act.textClips.map((clip) => ({
          ...clip,
          id: `${prefix}-${clip.id}`,
          startTime,
          duration: shotDuration,
          keyframes: clip.keyframes.map((kf) => ({ ...kf, id: `${prefix}-${kf.id}` })),
        })),
      );
    } else {
      const def = ALL_ASSETS.find((item) => item.mediaId === plan.mediaId);
      if (!def) throw new Error(`unknown insert ${plan.mediaId}`);
      byTrack.get(TRACKS.insert)!.clips.push(
        fullBleed(def, `${prefix}-insert`, TRACKS.insert, startTime, shotDuration),
      );
    }
    shots.push({ event: cut.id, startFrame, endFrame, content: plan.kind === "page" ? `page:${plan.act}` : `insert:${plan.mediaId}` });
  }

  for (const event of dna.events) {
    if (event.kind === "cut") continue;
    const colors = event.flashColors.length > 0 ? event.flashColors : (["black"] as const);
    for (let i = 0; i < event.framesUntilNext; i += 1) {
      const frame = event.targetFrame + i;
      const color = colors[Math.floor((i * colors.length) / event.framesUntilNext)]!;
      const def = FLASH_ASSETS[color];
      const window = span(frame, frame);
      byTrack.get(TRACKS.flash)!.clips.push({
        ...fullBleed(def, `flash-${event.id}-${frame}`, TRACKS.flash, window.startTime, window.duration),
        transform: {
          position: { x: 0, y: 0 },
          scale: { x: 1, y: 1 },
          rotation: 0,
          anchor: { x: 0.5, y: 0.5 },
          opacity: 1,
          fitMode: "stretch",
        },
      });
      flashes.push({ event: event.id, frame, color });
    }
  }

  const usedMedia = new Set<string>([
    ...tracks.flatMap((item) => item.clips.map((clip) => clip.mediaId)),
    ...flashes.map((flash) => FLASH_ASSETS[flash.color].mediaId),
  ]);
  const assets = ALL_ASSETS.filter((item) => usedMedia.has(item.mediaId));
  const project: Project = {
    ...createEmptyProject("B2 Curry — measured cut", { width: WIDTH, height: HEIGHT, frameRate: FPS }),
    mediaLibrary: { items: [...assets, ...Object.values(FLASH_ASSETS)].map(mediaItem) },
    timeline: { tracks, subtitles: [], duration, markers: [] },
    textClips: [...textClips],
  };
  return {
    project,
    mediaPaths: Object.fromEntries([...assets, ...Object.values(FLASH_ASSETS)].map((item) => [item.mediaId, item.file])),
    cuts,
    shots,
    flashes,
  };
}

// ---------------------------------------------------------------- flash media

const FLASH_ASSETS: Record<FlashColor, Asset> = {
  white: asset("flash-white", "flash-white.png", 64, 64),
  black: asset("flash-black", "flash-black.png", 64, 64),
  dark: asset("flash-dark", "flash-dark.png", 64, 64),
};

const ALL_ASSETS: readonly Asset[] = [
  PAGE_CREAM,
  COLUMN_NAVY,
  PAGE_NAVY,
  COLUMN_CREAM,
  PAGE_SAND,
  COLUMN_DEEP,
  ACCENT_JERSEY,
  ACCENT_CELEBRATION,
  ACCENT_SHOOTING,
  AVATAR,
  CARD_CELEBRATION,
  CARD_SHORT_VIDEO,
  CARD_TROPHIES,
  CARD_SHOOTING,
  CARD_LONG_VIDEO,
  CARD_AWARD,
  CARD_JERSEY,
];

async function writeFlashCards(): Promise<void> {
  for (const [color, hex] of Object.entries(FLASH_HEX) as [FlashColor, string][]) {
    const path = FLASH_ASSETS[color].file;
    await rm(path, { force: true });
    await execFileAsync("ffmpeg", [
      "-y", "-f", "lavfi", "-i", `color=c=${hex}:s=64x64`, "-frames:v", "1", path, "-loglevel", "error",
    ]);
  }
}

// ---------------------------------------------------------------- measure

interface FrameStat {
  /** 1-based timeline frame. */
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

// ---------------------------------------------------------------- test

describe.skipIf(!RUN)("B2 Curry — one timeline, measured cut rhythm", () => {
  it("cuts a 9s Curry edit on the reference's classified event frames", async () => {
    const dna = await loadDna();
    expect(dna.schema).toBe("kove.test-b.curry-cuts/1");
    expect(dna.target.width).toBe(WIDTH);
    expect(dna.target.height).toBe(HEIGHT);
    expect(dna.target.fps).toBe(FPS);
    expect(dna.counts.realizedEvents + dna.counts.dropped).toBe(dna.counts.sourceEvents);
    expect(dna.droppedEvents).toHaveLength(1);
    expect(dna.acts.map((act) => act.id)).toEqual(["curry", "thirty", "four"]);

    const cutIds = dna.events.filter((event) => event.kind === "cut").map((event) => event.id);
    expect(Object.keys(SHOT_PLAN).sort()).toEqual([...cutIds].sort());

    await rm(OUT, { recursive: true, force: true });
    await mkdir(OUT, { recursive: true });
    await writeFlashCards();

    const built = buildCut(dna);
    const { project } = built;
    const totalFrames = dna.target.frames;
    expect(project.timeline.duration).toBeCloseTo(totalFrames / FPS, 6);
    expect(built.shots).toHaveLength(cutIds.length);

    // Shots tile the timeline with no gap and no overlap.
    expect(built.shots[0]!.startFrame).toBe(1);
    for (const [i, shot] of built.shots.entries()) {
      if (i + 1 < built.shots.length) {
        expect(shot.endFrame).toBe(built.shots[i + 1]!.startFrame - 1);
      } else {
        expect(shot.endFrame).toBe(totalFrames);
      }
    }

    await saveProjectFile(resolve(OUT, "curry-cut-project.json"), project);

    const compositor = new MirrorCompositor(process.env.CHROMIUM_EXECUTABLE_PATH);
    const mp4 = resolve(OUT, "curry-cut.mp4");
    let framesRendered = 0;
    try {
      const snapshot = await createMirrorSnapshot(project, built.mediaPaths);
      const result = await compositor.exportVideo(snapshot, mp4, {
        format: "mp4",
        codec: "h264",
        width: WIDTH,
        height: HEIGHT,
        frameRate: FPS,
        bitrate: 20_000,
        bitrateMode: "vbr",
        quality: 98,
        keyframeInterval: 30,
        audioSettings: { format: "aac", sampleRate: 48000, bitDepth: 16, bitrate: 128, channels: 2 },
      });
      framesRendered = result.framesRendered;
    } finally {
      await compositor.close();
    }
    expect(framesRendered).toBe(totalFrames);

    const probe = await execFileAsync("ffprobe", [
      "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", mp4,
    ]);
    expect(Math.abs(Number(probe.stdout.trim()) - totalFrames / FPS)).toBeLessThan(0.1);

    const stats = await frameStats(mp4);
    expect(stats).toHaveLength(totalFrames);
    const at = (frame: number): FrameStat => {
      const stat = stats[frame - 1];
      if (!stat) throw new Error(`no rendered frame ${frame}`);
      return stat;
    };

    // 1. Hard-edit proof: every realised cut spikes, and the frame after it
    //    holds (a fade would spread the change over many frames).
    const cutReport = built.cuts.map((cut) => {
      const after = at(cut.targetFrame);
      const nextFrame = cut.targetFrame + 1 <= totalFrames ? at(cut.targetFrame + 1) : null;
      return {
        id: cut.id,
        frame: cut.targetFrame,
        seconds: Number(cut.targetSeconds.toFixed(4)),
        sourceFrames: cut.sourceFrames,
        ydif: Number(after.ydif.toFixed(3)),
        nextYdif: nextFrame ? Number(nextFrame.ydif.toFixed(3)) : null,
        opens: built.shots.find((shot) => shot.event === cut.id)?.content ?? "",
      };
    });
    for (const cut of cutReport.slice(1)) {
      expect(cut.ydif, `cut ${cut.id} f${cut.frame} hard-edit YDIF`).toBeGreaterThanOrEqual(25);
      if (cut.nextYdif !== null) {
        expect(cut.nextYdif, `cut ${cut.id} f${cut.frame} holds after edit`).toBeLessThan(12);
      }
    }

    // 2. Flash colour + duration, measured from the render.
    const flashReport = built.flashes.map((flash) => {
      const stat = at(flash.frame);
      return {
        event: flash.event,
        frame: flash.frame,
        color: flash.color,
        yavg: Number(stat.yavg.toFixed(1)),
        ms: Number((1000 / FPS).toFixed(1)),
      };
    });
    for (const flash of flashReport) {
      if (flash.color === "white") expect(flash.yavg, `flash f${flash.frame} white`).toBeGreaterThan(200);
      else if (flash.color === "black") expect(flash.yavg, `flash f${flash.frame} black`).toBeLessThan(35);
      else expect(flash.yavg, `flash f${flash.frame} dark`).toBeGreaterThanOrEqual(35);
    }
    for (const event of dna.events.filter((item) => item.kind !== "cut")) {
      const measured = flashReport.filter((flash) => flash.event === event.id).length;
      expect(measured, `flash ${event.id} length`).toBe(event.framesUntilNext);
    }

    // 3. Burst density, measured from the render: every visual change in the
    //    reference's burst window survives at 30fps.
    const BURST_START = 3.1;
    const BURST_END = 3.98;
    const burstChanges = stats.filter((stat) => {
      const t = (stat.frame - 1) / FPS;
      return t >= BURST_START && t < BURST_END && stat.ydif >= 25;
    });
    const burstEvents = dna.events.filter(
      (event) => event.targetSeconds >= BURST_START && event.targetSeconds < BURST_END,
    );
    expect(burstEvents.map((event) => event.id)).toEqual(["e01", "e02", "e03", "e04", "e05", "e06"]);
    // 3 single-frame flashes + 2 three-frame strobes + 3 cuts = 10 changes.
    expect(burstChanges).toHaveLength(10);

    // Nothing else in the render should look like an edit.
    const eventFrames = new Set<number>();
    for (const event of dna.events) {
      for (let i = 0; i < Math.max(1, event.framesUntilNext); i += 1) eventFrames.add(event.targetFrame + i);
    }
    const quietSpikes = stats.filter(
      (stat) => stat.frame > 1 && !eventFrames.has(stat.frame) && stat.ydif >= 25,
    );
    expect(quietSpikes.map((stat) => stat.frame), "unplanned edits").toEqual([]);

    const report = {
      schema: "kove.test-b.curry-cut-report/1",
      dna: {
        file: "evaluation-files/test-b/motion/dna/curry-cuts.json",
        source: dna.source,
        counts: dna.counts,
      },
      acts: dna.acts,
      shots: built.shots,
      cuts: cutReport,
      flashes: flashReport,
      burst: {
        windowSeconds: [BURST_START, BURST_END],
        measuredChanges: burstChanges.map((stat) => stat.frame),
        events: burstEvents.map((event) => event.id),
        changesPerSecond: Number((burstChanges.length / (BURST_END - BURST_START)).toFixed(2)),
      },
      quietSpikes: quietSpikes.map((stat) => stat.frame),
    };
    await writeFile(resolve(OUT, "cut-report.json"), JSON.stringify(report, null, 2) + "\n");

    // Contact sheet across the burst for eyeballing.
    await execFileAsync("ffmpeg", [
      "-y", "-i", mp4, "-vf", "select='between(n,88,127)',scale=256:-1,tile=8x5",
      "-frames:v", "1", resolve(OUT, "burst-sheet.png"), "-loglevel", "error",
    ]);
    await execFileAsync("ffmpeg", [
      "-y", "-i", mp4, "-vf", "select='not(mod(n,15))',scale=240:-1,tile=6x3",
      "-frames:v", "1", resolve(OUT, "overview-sheet.png"), "-loglevel", "error",
    ]);

    console.log(`curry cut: ${totalFrames} frames -> ${mp4}`);
    console.log(`  acts: ${dna.acts.map((act) => `${act.id}=f${act.startFrame}..${act.endFrame}`).join("  ")}`);
    for (const cut of cutReport) {
      console.log(
        `  cut ${cut.id} f${String(cut.frame).padStart(3)} ${cut.seconds.toFixed(3)}s ` +
          `ydif=${cut.ydif.toFixed(1).padStart(5)} -> ${cut.opens}`,
      );
    }
    console.log(
      `  burst ${BURST_START}-${BURST_END}s: ${burstChanges.length} changes ` +
        `(${report.burst.changesPerSecond}/s) at frames ${report.burst.measuredChanges.join(",")}`,
    );
    console.log(`  flashes: ${flashReport.length} frames, ${flashReport.map((flash) => flash.color).join(",")}`);
  }, 900_000);
});
