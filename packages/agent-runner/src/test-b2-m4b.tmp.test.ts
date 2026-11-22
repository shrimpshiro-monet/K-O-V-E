/**
 * B2 M4b — the corrected stage-2 end-to-end band gate, at 18 fps.
 *
 * Gate definition: evaluation-files/test-b/b2/GENERATOR-GATES.md §M4b, committed
 * before this run. M4 is not edited; its failure stays in PASS-CRITERIA.md.
 *
 * What differs from M4:
 * - the render is 18 fps, the reference's own rate, so render frame N lands on
 *   reference frame 274 + (N-1) exactly — no 30 fps grid offset;
 * - f276 is a lattice duplicate, so it is a missing observation, not a point to
 *   score against a continuous curve;
 * - the same frames are scored in absolute pixels against the reference's direct
 *   band samples, not against a normalized continuous fit.
 *
 * Run:
 *   KOVE_TEST_B2_M4B=1 pnpm --filter @kove-advanced/agent-runner test:run \
 *     src/test-b2-m4b.tmp.test.ts
 */
import { execFile } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import type { MediaItem, Project } from "@kove-advanced/core/types/project";
import type { Clip, Track } from "@kove-advanced/core/types/timeline";
import type { Mask } from "@kove-advanced/core/video/mask-engine";
import { createMirrorSnapshot, MirrorCompositor } from "./mirror-compositor";
import { createEmptyProject, saveProjectFile } from "./project-io";
import { loadMotionDna, revealMask } from "./motion-dna";
import { fileSha256, gateProvenance } from "./gate-provenance";

const execFileAsync = promisify(execFile);

const WIDTH = 1024;
const HEIGHT = 576;
const FPS = 18;
/** 9 reference instants (274-282) at 18 fps. */
const FRAMES = 9;
const DURATION = FRAMES / FPS;
const FIRST_REFERENCE_FRAME = 274;
const EXCLUDED_REFERENCE_FRAME = 276;
const RMSE_LIMIT = 10.6;
const MAX_ABS_LIMIT = 21;

const CURRY = resolve("../../evaluation-files/test-b/curry");
const PRINT = resolve(CURRY, "photos/page-curry.png");
const BACKDROP = resolve(CURRY, "photos/page-navy.png");
const DNA = resolve("../../evaluation-files/test-b/motion/dna/band-reveal.json");
const REFERENCE = resolve("../../evaluation-files/test-b/motion/out/band.json");
const OUT = resolve("../../evaluation-files/test-b/motion/out/m4b");
const ANALYZER = resolve("../../evaluation-files/test-b/motion/analyze_reference.py");
const PYTHON = resolve("../../packages/python-engine/.venv/bin/python");
const REPORT = resolve("../../evaluation-files/test-b/motion/gate-reports/m4b.json");
const RUN = process.env.KOVE_TEST_B2_M4B === "1";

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
  const tracks: Track[] = withPrint ? [print, backdrop] : [backdrop];
  backdrop.clips.push(fullFrame("motion-backdrop", "backdrop", "motion-backdrop"));
  if (withPrint) print.clips.push(fullFrame("motion-print", "print", "motion-print"));

  return {
    ...createEmptyProject(withPrint ? "B2 M4b — print" : "B2 M4b — plate", {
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
    keyframeInterval: 1,
    audioSettings: { format: "aac", sampleRate: 48000, bitDepth: 16, bitrate: 128, channels: 2 },
  });
  return result.framesRendered;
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
  readonly seconds: number;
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

interface ReferenceSample {
  readonly frame: number;
  readonly seconds: number;
  readonly height: number;
  readonly fraction: number;
  readonly t: number;
}

interface ReferenceBand {
  readonly fps: number;
  readonly height: number;
  readonly samples: readonly ReferenceSample[];
}

async function measureBand(framesDir: string, plate: string, out: string): Promise<BandReport> {
  await execFileAsync(PYTHON, [
    ANALYZER, "diffband",
    "--dir", framesDir,
    "--plate", plate,
    "--start", "1",
    "--end", String(FRAMES),
    "--fps", String(FPS),
    "--out", out,
  ], { maxBuffer: 16_000_000 });
  return JSON.parse(await readFile(out, "utf8")) as BandReport;
}

describe.skipIf(!RUN)("B2 M4b — band reveal at the reference rate", () => {
  it("renders 18 fps at the reference instants and scores the non-duplicate samples", async () => {
    const dna = await loadMotionDna(DNA);
    expect(dna.channel).toBe("visibleHeight");
    expect(dna.uniqueSamples).toBe(8);
    expect(dna.droppedFrames).toEqual([EXCLUDED_REFERENCE_FRAME]);
    expect(dna.measured?.toFraction).toBeCloseTo(0.6111, 4);

    const reveal = revealMask(dna, {
      id: "m4b-slit",
      clipId: "motion-print",
      width: WIDTH,
      height: HEIGHT,
      renderFps: FPS,
    });
    // One keyframe per 18 fps instant, 0..8/18 inclusive: the measured end lands
    // exactly on the last render frame, so no extra fractional keyframe.
    expect(reveal.keyframes).toBe(FRAMES);
    expect(reveal.bandPx.to).toBeCloseTo(352, 0);

    await rm(OUT, { recursive: true, force: true });
    await mkdir(OUT, { recursive: true });

    const printProject = buildProject(true, reveal.mask);
    const plateProject = buildProject(false);
    await saveProjectFile(resolve(OUT, "m4b-print-project.json"), printProject);
    await saveProjectFile(resolve(OUT, "m4b-plate-project.json"), plateProject);

    const compositor = new MirrorCompositor(process.env.CHROMIUM_EXECUTABLE_PATH);
    let printFrames = 0;
    let plateFrames = 0;
    try {
      printFrames = await exportProject(
        compositor,
        printProject,
        { print: PRINT, backdrop: BACKDROP },
        resolve(OUT, "m4b-print.mp4"),
      );
      plateFrames = await exportProject(
        compositor,
        plateProject,
        { backdrop: BACKDROP },
        resolve(OUT, "m4b-plate.mp4"),
      );

      const decodedPrint = await decodeAll(resolve(OUT, "m4b-print.mp4"), resolve(OUT, "frames"));
      const decodedPlate = await decodeAll(resolve(OUT, "m4b-plate.mp4"), resolve(OUT, "plate"));
      expect(decodedPrint).toBe(FRAMES);
      expect(decodedPlate).toBe(FRAMES);
    } finally {
      await compositor.close();
    }
    expect(printFrames).toBe(FRAMES);
    expect(plateFrames).toBe(FRAMES);

    const measured = await measureBand(
      resolve(OUT, "frames"),
      resolve(OUT, "plate", "0001.png"),
      resolve(OUT, "m4b-band.json"),
    );
    const reference = JSON.parse(await readFile(REFERENCE, "utf8")) as ReferenceBand;
    expect(measured.height).toBe(HEIGHT);
    expect(measured.samples).toHaveLength(FRAMES);
    expect(reference.samples).toHaveLength(FRAMES);
    expect(reference.samples[0]!.frame).toBe(FIRST_REFERENCE_FRAME);

    // 18 fps means the render grid IS the reference grid: render frame N is
    // reference frame 274 + (N-1). The ±0.5 reference-frame allowance is
    // therefore unused (offset 0), not silently widened.
    const rows = measured.samples.map((sample, index) => {
      const ref = reference.samples[index]!;
      const referenceFrame = FIRST_REFERENCE_FRAME + index;
      expect(ref.frame).toBe(referenceFrame);
      return {
        renderFrame: sample.frame,
        referenceFrame,
        seconds: Number(((sample.frame - 1) / FPS).toFixed(4)),
        reference: ref.height,
        measured: sample.height,
        error: sample.height - ref.height,
        excluded: referenceFrame === EXCLUDED_REFERENCE_FRAME,
        widthFraction: Number(sample.widthFraction.toFixed(4)),
        fillFraction: Number(sample.fillFraction.toFixed(4)),
      };
    });

    const scored = rows.filter((row) => !row.excluded);
    expect(scored).toHaveLength(8);
    const errors = scored.map((row) => row.error);
    const rmse = Math.sqrt(errors.reduce((sum, error) => sum + error * error, 0) / errors.length);
    const maxAbs = Math.max(...errors.map(Math.abs));
    const pass = rmse <= RMSE_LIMIT && maxAbs <= MAX_ABS_LIMIT;

    const provenance = gateProvenance(fileURLToPath(import.meta.url));
    const report = {
      schema: "kove.test-b.m4b-report/1",
      ...provenance,
      gate: "M4b",
      gateDefinition: "evaluation-files/test-b/b2/GENERATOR-GATES.md#m4b--same-18-fps-pass",
      dnaFile: "evaluation-files/test-b/motion/dna/band-reveal.json",
      dnaSha256: fileSha256(DNA),
      referenceFile: "evaluation-files/test-b/motion/out/band.json",
      referenceSha256: fileSha256(REFERENCE),
      timebase: {
        fps: FPS,
        firstReferenceFrame: FIRST_REFERENCE_FRAME,
        referenceFrames: FRAMES,
        durationSeconds: DURATION,
        alignment: "exact: render frame N = reference frame 274 + (N-1)",
        referenceFrameShift: 0,
        allowanceReferenceFrames: 0.5,
      },
      mask: {
        keyframes: reveal.keyframes,
        bandPx: { from: Number(reveal.bandPx.from.toFixed(2)), to: Number(reveal.bandPx.to.toFixed(2)) },
      },
      thresholds: { rmsePx: RMSE_LIMIT, maxAbsPx: MAX_ABS_LIMIT },
      excludedReferenceFrames: [EXCLUDED_REFERENCE_FRAME],
      excludedReason: "18-frame resampler lattice duplicate (band-reveal.json droppedFrames)",
      rows,
      scoredRows: scored.length,
      rmse: Number(rmse.toFixed(3)),
      maxAbs: Number(maxAbs.toFixed(3)),
      maxAbsFrame: scored.reduce((best, row) =>
        Math.abs(row.error) > Math.abs(best.error) ? row : best,
      ).referenceFrame,
      pass,
      m4: "unchanged failure: M4b is the corrected gate, not an edit to M4",
    };
    await mkdir(resolve("../../evaluation-files/test-b/motion/gate-reports"), { recursive: true });
    await writeFile(REPORT, JSON.stringify(report, null, 2) + "\n");

    console.log(`\n=== M4b (18 fps, reference instants) ===`);
    for (const row of rows) {
      console.log(
        `  render f${String(row.renderFrame).padStart(2)} = ref f${row.referenceFrame} ` +
          `ref ${String(row.reference).padStart(4)}px render ${String(row.measured).padStart(4)}px ` +
          `err ${String(row.error).padStart(4)}px` +
          `${row.excluded ? "  (excluded: lattice duplicate)" : ""} ` +
          `width=${row.widthFraction.toFixed(3)} fill=${row.fillFraction.toFixed(3)}`,
      );
    }
    console.log(
      `  rmse ${rmse.toFixed(2)}px (limit ${RMSE_LIMIT})  max ${maxAbs.toFixed(2)}px ` +
        `(limit ${MAX_ABS_LIMIT})  scored ${scored.length}/9 -> ${pass ? "PASS" : "FAIL"}`,
    );

    expect(rmse, `M4b band RMSE ${rmse.toFixed(2)}px`).toBeLessThanOrEqual(RMSE_LIMIT);
    expect(maxAbs, `M4b band maxAbs ${maxAbs.toFixed(2)}px`).toBeLessThanOrEqual(MAX_ABS_LIMIT);
  }, 600_000);
});
