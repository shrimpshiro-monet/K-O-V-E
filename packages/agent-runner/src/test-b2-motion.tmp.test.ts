/**
 * B2 MOTION — one measured reveal, played by the mask primitive.
 *
 * The analyzer measures the reference's horizontal band reveal
 * (evaluation-files/test-b/motion/dna/band-reveal.json). The reference does not
 * scale a card: it opens a full-width slit around a fixed centre and a
 * full-size print is revealed through it. This test plays that curve through a
 * keyframed rectangular mask instead of uniform scale.
 *
 * Both a print render and a print-free plate are exported. The analyzer
 * differences them, then this test gates the render on **silhouette and
 * height**, not height alone: a centred growing card shares the height curve
 * but not the silhouette.
 *
 * Run:
 *   KOVE_TEST_B2_MOTION=1 pnpm --filter @kove-advanced/agent-runner test:run \
 *     src/test-b2-motion.tmp.test.ts
 */
import { execFile } from "node:child_process";
import { mkdir, readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import type { MediaItem, Project } from "@kove-advanced/core/types/project";
import type { Clip, Track } from "@kove-advanced/core/types/timeline";
import type { Mask } from "@kove-advanced/core/video/mask-engine";
import { createMirrorSnapshot, MirrorCompositor } from "./mirror-compositor";
import { createEmptyProject, saveProjectFile } from "./project-io";
import { loadMotionDna, fittedEasing, revealMask } from "./motion-dna";

const execFileAsync = promisify(execFile);

const WIDTH = 1024;
const HEIGHT = 576;
const FPS = 30;
const DURATION = 1.4;

const CURRY = resolve("../../evaluation-files/test-b/curry");
const PRINT = resolve(CURRY, "photos/page-curry.png");
const BACKDROP = resolve(CURRY, "photos/page-navy.png");
const DNA = resolve("../../evaluation-files/test-b/motion/dna/band-reveal.json");
const OUT = resolve("../../evaluation-files/test-b/motion/out/render");
const ANALYZER = resolve("../../evaluation-files/test-b/motion/analyze_reference.py");
const PYTHON = resolve("../../packages/python-engine/.venv/bin/python");
const RUN = process.env.KOVE_TEST_B2_MOTION === "1";

function media(id: string): MediaItem {
  return {
    id,
    name: id,
    type: "image",
    fileHandle: null,
    blob: null,
    metadata: {
      duration: 10,
      width: WIDTH,
      height: HEIGHT,
      frameRate: 0,
      codec: "png",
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

function track(id: string): Track {
  return {
    id,
    type: "video",
    name: id,
    clips: [],
    transitions: [],
    locked: false,
    hidden: false,
    muted: false,
    solo: false,
  };
}

function fullFrame(id: string, mediaId: string, trackId: string): Clip {
  return {
    id,
    mediaId,
    trackId,
    startTime: 0,
    duration: DURATION,
    inPoint: 0,
    outPoint: DURATION,
    effects: [],
    audioEffects: [],
    transform: {
      // position is an offset from canvas centre; {0,0} centres the full-frame image.
      position: { x: 0, y: 0 },
      scale: { x: 1, y: 1 },
      rotation: 0,
      anchor: { x: 0.5, y: 0.5 },
      opacity: 1,
      fitMode: "contain",
    },
    volume: 0,
    keyframes: [],
  };
}

function buildProject(withPrint: boolean, mask?: Mask): Project {
  const print = track("motion-print");
  const backdrop = track("motion-backdrop");
  // Front-most track is index 0: the print paints over the backdrop.
  const tracks: Track[] = withPrint ? [print, backdrop] : [backdrop];
  backdrop.clips.push(fullFrame("motion-backdrop", "backdrop", "motion-backdrop"));
  if (withPrint) print.clips.push(fullFrame("motion-print", "print", "motion-print"));

  return {
    ...createEmptyProject(withPrint ? "B2 Motion — print" : "B2 Motion — plate", {
      width: WIDTH,
      height: HEIGHT,
      frameRate: FPS,
    }),
    mediaLibrary: { items: [media("print"), media("backdrop")] },
    timeline: { tracks, subtitles: [], duration: DURATION, markers: [] },
    textClips: [],
    ...(withPrint && mask ? { masks: [mask] } : {}),
  };
}

async function exportProject(
  compositor: MirrorCompositor,
  project: Project,
  mediaPaths: Record<string, string>,
  mp4: string,
): Promise<void> {
  const snapshot = await createMirrorSnapshot(project, mediaPaths);
  await rm(mp4, { force: true });
  await compositor.exportVideo(snapshot, mp4, {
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
}

async function decodeAll(mp4: string, dir: string): Promise<number> {
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  await execFileAsync("ffmpeg", [
    "-y", "-i", mp4, "-vsync", "0", resolve(dir, "%04d.png"), "-loglevel", "error",
  ]);
  const { stdout } = await execFileAsync("ls", [dir]);
  return stdout.trim().split("\n").filter(Boolean).length;
}

interface BandSample {
  readonly frame: number;
  readonly top: number;
  readonly bottom: number;
  readonly height: number;
  readonly xLeft: number;
  readonly xRight: number;
  readonly widthFraction: number;
  readonly fillFraction: number;
}

interface BandReport {
  readonly fps: number;
  readonly height: number;
  readonly samples: readonly BandSample[];
}

async function measureBand(framesDir: string, plate: string, out: string): Promise<BandReport> {
  await execFileAsync(PYTHON, [
    ANALYZER, "diffband",
    "--dir", framesDir,
    "--plate", plate,
    "--start", "1",
    "--end", String(Math.round(DURATION * FPS)),
    "--fps", String(FPS),
    "--out", out,
  ], { maxBuffer: 16_000_000 });
  return JSON.parse(await readFile(out, "utf8")) as BandReport;
}


describe.skipIf(!RUN)("B2 motion — measured slit reveal", () => {
  it("plays the measured band as a full-width mask, not a growing card", async () => {
    const dna = await loadMotionDna(DNA);
    expect(dna.channel).toBe("visibleHeight");
    expect(dna.samples).toHaveLength(8);
    expect(dna.profile).toBe("smooth");
    expect(dna.fit.family).toBe("bezier");
    expect(dna.fit.rmse).toBeLessThan(0.05);
    expect(dna.from).toBeCloseTo(0.0255, 4);
    expect(dna.to).toBe(1);
    expect(dna.droppedFrames).toEqual([276]);
    expect(dna.uniqueSamples).toBe(8);
    expect(dna.measured).toBeDefined();

    const reveal = revealMask(dna, {
      id: "slit",
      clipId: "motion-print",
      width: WIDTH,
      height: HEIGHT,
    });
    // Two keyframes per measured sample would be the lattice again; this is the
    // fitted curve baked at the render rate.
    expect(reveal.keyframes).toBe(15);

    await rm(OUT, { recursive: true, force: true });
    await mkdir(OUT, { recursive: true });

    const printProject = buildProject(true, reveal.mask);
    const plateProject = buildProject(false);
    const printPaths = { print: PRINT, backdrop: BACKDROP };
    const platePaths = { backdrop: BACKDROP };
    await saveProjectFile(resolve(OUT, "motion-project.json"), printProject);
    await saveProjectFile(resolve(OUT, "motion-plate-project.json"), plateProject);

    const compositor = new MirrorCompositor(process.env.CHROMIUM_EXECUTABLE_PATH);
    try {
      const printMp4 = resolve(OUT, "motion-test.mp4");
      const plateMp4 = resolve(OUT, "motion-plate.mp4");
      await exportProject(compositor, printProject, printPaths, printMp4);
      await exportProject(compositor, plateProject, platePaths, plateMp4);

      const frames = await decodeAll(printMp4, resolve(OUT, "frames"));
      const plateFrames = await decodeAll(plateMp4, resolve(OUT, "plate"));
      expect(frames).toBe(Math.round(DURATION * FPS));
      expect(plateFrames).toBe(frames);
    } finally {
      await compositor.close();
    }

    const report = await measureBand(
      resolve(OUT, "frames"),
      resolve(OUT, "plate", "0001.png"),
      resolve(OUT, "render-band.json"),
    );
    expect(report.height).toBe(HEIGHT);
    expect(report.samples).toHaveLength(Math.round(DURATION * FPS));

    // 1. Height against the measured curve, compared at each render frame's own
    //    time (no interpolation between render frames, which would alias the
    //    steep part of the curve at 30fps). The renderer bakes the fitted bezier
    //    at the render rate, so expected uses the same fit easing.
    const measured = dna.measured!;
    const span = dna.durationFrames / dna.fps;
    const fullHeight = measured.toFraction * HEIGHT;
    const ease = fittedEasing(dna);
    const rows = report.samples.map((sample) => {
      const seconds = (sample.frame - 1) / FPS;
      const t = Math.max(0, Math.min(1, seconds / span));
      const value = dna.from + (dna.to - dna.from) * ease(t);
      const expected = fullHeight * value;
      return {
        frame: sample.frame,
        seconds: Number(seconds.toFixed(4)),
        expected: Number(expected.toFixed(1)),
        measured: Number(sample.height.toFixed(1)),
        error: Number((sample.height - expected).toFixed(1)),
        widthFraction: Number(sample.widthFraction.toFixed(4)),
        fillFraction: Number(sample.fillFraction.toFixed(4)),
      };
    });
    const errors = rows.map((row) => row.error);
    const rmse = Math.sqrt(errors.reduce((sum, error) => sum + error * error, 0) / errors.length);
    const maxAbs = Math.max(...errors.map(Math.abs));
    expect(rmse, `band height RMSE (${rmse.toFixed(2)}px)`).toBeLessThanOrEqual(3);
    expect(maxAbs, `band height max error`).toBeLessThanOrEqual(6);

    // 2. Silhouette: every open band spans the frame, edge to edge. A centred
    //    card would score ~0.38 here at every height.
    const opened = report.samples.filter((sample) => sample.height >= 20);
    expect(opened.length).toBeGreaterThan(10);
    for (const sample of opened) {
      expect(sample.widthFraction, `f${sample.frame} band width`).toBeGreaterThanOrEqual(0.98);
      expect(sample.fillFraction, `f${sample.frame} band fill`).toBeGreaterThanOrEqual(0.9);
      expect(sample.xLeft, `f${sample.frame} left edge`).toBeLessThanOrEqual(2);
      expect(sample.xRight, `f${sample.frame} right edge`).toBeGreaterThanOrEqual(WIDTH - 3);
    }

    console.log(`masked reveal: ${report.samples.length} frames -> ${resolve(OUT, "motion-test.mp4")}`);
    console.log(`  band ${reveal.bandPx.from.toFixed(1)}px -> ${reveal.bandPx.to.toFixed(1)}px over ${span.toFixed(4)}s`);
    for (const row of rows) {
      console.log(
        `  f${String(row.frame).padStart(2)} t=${((row.frame - 1) / FPS).toFixed(3)} ` +
          `expected=${String(row.expected).padStart(5)}px measured=${String(row.measured).padStart(5)}px ` +
          `err=${String(row.error).padStart(5)} width=${row.widthFraction.toFixed(3)} fill=${row.fillFraction.toFixed(3)}`,
      );
    }
  }, 600_000);
});
