/**
 * B2 FLIP GATE — can the measured dark/bright flip be rendered with existing
 * primitives through the export path?
 *
 * PRE-REGISTERED (commit BEFORE the fit and BEFORE any render):
 *
 *   Sites (bright -> dark): 130->131, 132->133, 141->142.
 *   Pass bar per site = 1.25 x that pair's own affine MAE:
 *     18.49, 13.03, 33.13 (from the committed classify_flips.py run).
 *
 *   Route A — the requested stack, verbatim:
 *     base clip + white solid clip with blendMode "difference" at opacity
 *     alpha + a brightness/contrast adjustment layer after the blend.
 *     Diagnostic: renderFrame does not read clip.blendMode (only adjustment
 *     layers and the separate composite() helper do), so this is expected to
 *     output a bright white-mixed frame, not the target.
 *
 *   Route B — hard flip plate, existing clip effects at opacity 1:
 *     base clip effects [invert(1), brightness, contrast], no blend.
 *     Fit brightnessPercent + contrast per site (model B in fit_flip_stack.py).
 *
 *   Route C — blend-equivalent, existing adjustment layers:
 *     invert adjustment layer at opacity alpha (normal blend) + a
 *     brightness/contrast adjustment layer at opacity 1.
 *     Mathematically identical to white-solid difference at opacity alpha
 *     followed by brightness/contrast. Fit alpha + brightness + contrast
 *     per site (model C in fit_flip_stack.py).
 *
 *   PASS = route B or route C meets the bar on ALL THREE sites. Either result
 *   means no engine change is needed; route A passing would be even stronger.
 *   Route A alone failing does not fail the gate.
 *
 *   Negative control: base clip with no effects, exported and compared to the
 *   target. Its MAE must reproduce the committed DIRECT frame difference
 *   (D(131,130)=168.8, D(133,132)=178.9, D(142,141)=154.6), proving the
 *   export->decode->MAE measurement is sound. The affine MAE is the residual
 *   AFTER the best linear fit, not the raw frame difference; comparing the raw
 *   base to it was a control bug, corrected here without changing any gate.
 *
 * Housekeeping (not a gate change): the route-A white card is generated into
 * the gitignored out/ directory with ffmpeg, so the test no longer depends on
 * `flash-white.png`. The report is written to
 * `evaluation-files/test-b/motion/gate-reports/flip-gate.json` with the git HEAD
 * and this gate file's SHA-256; the run refuses if this file is dirty.
 *
 * f116 is NOT part of this gate: affine slope -0.24, so it is labelled
 * dark/bright, not invert.
 *
 * Run:
 *   KOVE_TEST_B2_FLIP_GATE=1 pnpm --filter @kove-advanced/agent-runner test:run \
 *     src/test-b2-flip-gate.tmp.test.ts
 */
import { execFile } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { fileSha256, gateProvenance } from "./gate-provenance";
import { createEmptyProject } from "./project-io";
import { createMirrorSnapshot, MirrorCompositor } from "./mirror-compositor";
import type { AdjustmentLayer } from "@kove-advanced/core/video/adjustment-layer-engine";
import type { Effect, Clip, Track, Transform } from "@kove-advanced/core/types/timeline";
import type { MediaItem, Project } from "@kove-advanced/core/types/project";
import type { BlendMode } from "@kove-advanced/core/video/types";

const execFileAsync = promisify(execFile);

const WIDTH = 1024;
const HEIGHT = 576;
const FPS = 18;
const DURATION = 0.05; // < 1/18s -> exactly one exported frame at t=0

const FRAMES = resolve("../../evaluation-files/test-b/motion/out/native");
const PARAMS = resolve("../../evaluation-files/test-b/motion/dna/flip-gate-params.json");
const OUT = resolve("../../evaluation-files/test-b/motion/out/flip-gate");
const GATE_REPORT = resolve("../../evaluation-files/test-b/motion/gate-reports/flip-gate.json");
const WHITE = resolve(OUT, "white.png");
const RUN = process.env.KOVE_TEST_B2_FLIP_GATE === "1";

// Committed direct frame differences from classify_flips.py's `d` column.
const DIRECT_MAE: Record<number, number> = { 130: 168.8, 132: 178.9, 141: 154.6 };

interface SiteParams {
  readonly sourceFrame: number;
  readonly targetFrame: number;
  readonly affineMae: number;
  readonly bar: number;
  readonly modelB: { readonly brightnessPercent: number; readonly contrast: number };
  readonly modelC: { readonly alpha: number; readonly brightnessPercent: number; readonly contrast: number };
}

interface GateParams {
  readonly schema: string;
  readonly sites: readonly SiteParams[];
}

interface GateRow {
  sourceFrame: number;
  targetFrame: number;
  affineMae: number;
  bar: number;
  baseMae: number;
  routeAMae: number;
  routeAMean: number;
  routeBMae: number;
  routeCMae: number;
  routeBPass: boolean;
  routeCPass: boolean;
}

function mediaItem(id: string, file: string, width: number, height: number): MediaItem {
  return {
    id,
    name: id,
    type: "image",
    fileHandle: null,
    blob: null,
    metadata: {
      duration: 10,
      width,
      height,
      frameRate: 0,
      codec: file.endsWith(".png") ? "png" : "jpeg",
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
  return { id, type: "video", name: id, clips: [], transitions: [], locked: false, hidden: false, muted: false, solo: false };
}

function transform(opacity = 1): Transform {
  return {
    position: { x: 0, y: 0 },
    scale: { x: 1, y: 1 },
    rotation: 0,
    anchor: { x: 0.5, y: 0.5 },
    opacity,
    fitMode: "cover",
  };
}

function effect(id: string, type: string, params: Record<string, unknown>): Effect {
  return { id, type, params, enabled: true };
}

function clip(
  id: string,
  mediaId: string,
  trackId: string,
  effects: readonly Effect[] = [],
  opacity = 1,
  blendMode: BlendMode = "normal",
): Clip {
  return {
    id,
    mediaId,
    trackId,
    startTime: 0,
    duration: DURATION,
    inPoint: 0,
    outPoint: DURATION,
    effects: [...effects],
    audioEffects: [],
    transform: transform(opacity),
    volume: 0,
    keyframes: [],
    blendMode,
  };
}

function adjustment(
  id: string,
  trackId: string,
  effects: readonly Effect[],
  opacity: number,
): AdjustmentLayer {
  return {
    id,
    trackId,
    name: id,
    startTime: 0,
    duration: DURATION,
    effects: [...effects],
    opacity,
    blendMode: "normal",
    enabled: true,
    affectedTracks: "all",
    transform: transform(1),
  };
}

interface Built {
  readonly project: Project;
  readonly mediaPaths: Record<string, string>;
}

function buildBase(site: SiteParams, effects: readonly Effect[] = []): Built {
  const baseId = `flip-base-${site.sourceFrame}`;
  const t = track("base");
  t.clips.push(clip(`base-clip-${site.sourceFrame}`, baseId, t.id, effects));
  const project: Project = {
    ...createEmptyProject(`flip gate ${site.sourceFrame}`, { width: WIDTH, height: HEIGHT, frameRate: FPS }),
    mediaLibrary: { items: [mediaItem(baseId, `${FRAMES}/${String(site.sourceFrame).padStart(4, "0")}.png`, WIDTH, HEIGHT)] },
    timeline: { tracks: [t], subtitles: [], duration: DURATION, markers: [] },
  };
  return { project, mediaPaths: { [baseId]: `${FRAMES}/${String(site.sourceFrame).padStart(4, "0")}.png` } };
}

function buildRouteA(site: SiteParams): Built {
  const baseId = `flip-base-${site.sourceFrame}`;
  const whiteId = "flip-white";
  const baseTrack = track("base");
  const whiteTrack = track("white");
  baseTrack.clips.push(clip(`base-clip-${site.sourceFrame}`, baseId, baseTrack.id));
  whiteTrack.clips.push(
    clip("white-clip", whiteId, whiteTrack.id, [], site.modelC.alpha, "difference"),
  );
  const project: Project = {
    ...createEmptyProject(`flip gate A ${site.sourceFrame}`, { width: WIDTH, height: HEIGHT, frameRate: FPS }),
    mediaLibrary: {
      items: [
        mediaItem(baseId, `${FRAMES}/${String(site.sourceFrame).padStart(4, "0")}.png`, WIDTH, HEIGHT),
        mediaItem(whiteId, WHITE, 64, 64),
      ],
    },
    timeline: { tracks: [whiteTrack, baseTrack], subtitles: [], duration: DURATION, markers: [] },
    adjustmentLayers: [
      adjustment("levels", baseTrack.id, [
        effect("brightness", "brightness", { value: site.modelC.brightnessPercent }),
        effect("contrast", "contrast", { value: site.modelC.contrast }),
      ], 1),
    ],
  };
  return {
    project,
    mediaPaths: {
      [baseId]: `${FRAMES}/${String(site.sourceFrame).padStart(4, "0")}.png`,
      [whiteId]: WHITE,
    },
  };
}

function buildRouteB(site: SiteParams): Built {
  return buildBase(site, [
    effect("invert", "invert", { amount: 1 }),
    effect("brightness", "brightness", { value: site.modelB.brightnessPercent }),
    effect("contrast", "contrast", { value: site.modelB.contrast }),
  ]);
}

function buildRouteC(site: SiteParams): Built {
  const built = buildBase(site);
  const levelsTrack = built.project.timeline.tracks[0]!;
  return {
    ...built,
    project: {
      ...built.project,
      adjustmentLayers: [
        adjustment("invert-blend", levelsTrack.id, [
          effect("invert", "invert", { amount: 1 }),
        ], site.modelC.alpha),
        adjustment("levels", levelsTrack.id, [
          effect("brightness", "brightness", { value: site.modelC.brightnessPercent }),
          effect("contrast", "contrast", { value: site.modelC.contrast }),
        ], 1),
      ],
    },
  };
}

async function writeWhiteCard(): Promise<void> {
  await rm(WHITE, { force: true });
  await execFileAsync("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "color=c=white:s=64x64", "-frames:v", "1", WHITE, "-loglevel", "error",
  ]);
}

async function exportFrame(
  compositor: MirrorCompositor,
  built: Built,
  mp4: string,
): Promise<number> {  const snapshot = await createMirrorSnapshot(built.project, built.mediaPaths);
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
  expect(result.framesRendered).toBe(1);
  return result.framesRendered;
}

async function decodeGray(input: string, raw: string): Promise<Buffer> {
  await rm(raw, { force: true });
  await execFileAsync("ffmpeg", [
    "-v", "error", "-y", "-i", input,
    "-frames:v", "1",
    "-f", "rawvideo", "-pix_fmt", "gray", raw,
  ]);
  return readFile(raw);
}

function mae(a: Buffer, b: Buffer): number {
  if (a.length !== b.length) throw new Error(`size mismatch ${a.length} vs ${b.length}`);
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) sum += Math.abs(a[i]! - b[i]!);
  return sum / a.length;
}

function mean(a: Buffer): number {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) sum += a[i]!;
  return sum / a.length;
}

describe.skipIf(!RUN)("B2 flip gate — existing primitives through ExportEngine", () => {
  it("renders the three flip sites and reports the pre-registered MAE gate", async () => {
    const provenance = gateProvenance(fileURLToPath(import.meta.url));
    const params = JSON.parse(await readFile(PARAMS, "utf8")) as GateParams;
    expect(params.schema).toBe("kove.test-b.flip-gate-params/1");
    expect(params.sites).toHaveLength(3);

    await rm(OUT, { recursive: true, force: true });
    await mkdir(OUT, { recursive: true });
    await mkdir(resolve("../../evaluation-files/test-b/motion/gate-reports"), { recursive: true });
    await writeWhiteCard();

    const compositor = new MirrorCompositor(process.env.CHROMIUM_EXECUTABLE_PATH);
    const rows: GateRow[] = [];
    try {
      for (const site of params.sites) {
        const tag = `${site.sourceFrame}-${site.targetFrame}`;
        const targetPng = `${FRAMES}/${String(site.targetFrame).padStart(4, "0")}.png`;
        const targetRaw = await decodeGray(targetPng, resolve(OUT, `target-${tag}.gray`));

        const base = buildBase(site);
        await exportFrame(compositor, base, resolve(OUT, `base-${tag}.mp4`));
        const baseMae = mae(await decodeGray(resolve(OUT, `base-${tag}.mp4`), resolve(OUT, `base-${tag}.gray`)), targetRaw);

        const routeA = buildRouteA(site);
        await exportFrame(compositor, routeA, resolve(OUT, `routeA-${tag}.mp4`));
        const aRaw = await decodeGray(resolve(OUT, `routeA-${tag}.mp4`), resolve(OUT, `routeA-${tag}.gray`));

        const routeB = buildRouteB(site);
        await exportFrame(compositor, routeB, resolve(OUT, `routeB-${tag}.mp4`));
        const bMae = mae(await decodeGray(resolve(OUT, `routeB-${tag}.mp4`), resolve(OUT, `routeB-${tag}.gray`)), targetRaw);

        const routeC = buildRouteC(site);
        await exportFrame(compositor, routeC, resolve(OUT, `routeC-${tag}.mp4`));
        const cMae = mae(await decodeGray(resolve(OUT, `routeC-${tag}.mp4`), resolve(OUT, `routeC-${tag}.gray`)), targetRaw);

        rows.push({
          sourceFrame: site.sourceFrame,
          targetFrame: site.targetFrame,
          affineMae: site.affineMae,
          bar: site.bar,
          baseMae,
          routeAMae: mae(aRaw, targetRaw),
          routeAMean: mean(aRaw),
          routeBMae: bMae,
          routeCMae: cMae,
          routeBPass: bMae <= site.bar,
          routeCPass: cMae <= site.bar,
        });
      }
    } finally {
      await compositor.close();
    }

    await writeFile(resolve(OUT, "report.json"), JSON.stringify({ rows }, null, 2) + "\n");
    const report = {
      schema: "kove.test-b.flip-gate-report/1",
      ...provenance,
      paramsFile: "evaluation-files/test-b/motion/dna/flip-gate-params.json",
      paramsSha256: fileSha256(PARAMS),
      rows,
    };
    await writeFile(GATE_REPORT, JSON.stringify(report, null, 2) + "\n");

    console.log("\n=== FLIP GATE (export path: ExportEngine -> renderFrame) ===");
    console.log("site       affine  bar    base   routeA  meanA  routeB  routeC  B  C");
    for (const r of rows) {
      console.log(
        `${r.sourceFrame}->${r.targetFrame}  ${r.affineMae.toFixed(2)}  ${r.bar.toFixed(2)}  ` +
        `${r.baseMae.toFixed(2)}  ${r.routeAMae.toFixed(2)}  ${r.routeAMean.toFixed(1)}  ` +
        `${r.routeBMae.toFixed(2)}  ${r.routeCMae.toFixed(2)}  ` +
        `${r.routeBPass ? "Y" : "N"}  ${r.routeCPass ? "Y" : "N"}`,
      );
    }

    // Control: the unprocessed base export must reproduce the committed
    // direct frame difference, not the affine residual.
    for (const r of rows) {
      const direct = DIRECT_MAE[r.sourceFrame]!;
      expect(Math.abs(r.baseMae - direct), `base control ${r.sourceFrame}`).toBeLessThan(6.0);
    }

    // Pre-registered gate: B or C on all three sites.
    const bPass = rows.every((r) => r.routeBPass);
    const cPass = rows.every((r) => r.routeCPass);
    expect(bPass || cPass, `flip gate failed: B=${bPass} C=${cPass}`).toBe(true);
  }, 600_000);
});
