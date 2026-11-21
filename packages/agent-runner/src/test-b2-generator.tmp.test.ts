/**
 * B2 GENERATOR GATES — G1-G4 on one 18 fps timeline.
 *
 * Gate definitions: evaluation-files/test-b/b2/GENERATOR-GATES.md, committed
 * before this run. This file is the gate runner: it records the git HEAD, its
 * own SHA-256, and the generator source's SHA-256 before and after the runs,
 * and refuses to run if either gate file differs from HEAD.
 *
 * Run:
 *   KOVE_TEST_B2_GENERATOR=1 pnpm --filter @kove-advanced/agent-runner \
 *     test:run src/test-b2-generator.tmp.test.ts
 *
 * Plan only (no provenance, no render):
 *   KOVE_TEST_B2_GENERATOR_PLAN=1 pnpm --filter @kove-advanced/agent-runner \
 *     test:run src/test-b2-generator.tmp.test.ts
 */
import { execFile, execFileSync } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { createMirrorSnapshot, MirrorCompositor } from "./mirror-compositor";
import {
  PLATE_INVERT_TARGET,
  PLATE_MEAN_RANGE,
  PLATE_DARK_TARGET,
  PLATE_STD_RANGE,
  buildBurstTimeline,
  retimeEvent,
  type BurstDna,
  type BuiltBurst,
  type GeneratorAssetSet,
  type GeneratorSolids,
} from "./burst-generator";
import { fileSha256, gateProvenance, headFileSha256 } from "./gate-provenance";

const execFileAsync = promisify(execFile);

const WIDTH = 1024;
const HEIGHT = 576;
const FPS = 18;
const FRAME_BYTES = WIDTH * HEIGHT;
const LAST_FRAME = 305;
const SAMPLE_WIDTH = 256;
const SAMPLE_HEIGHT = 144;

const DNA_PATH = resolve("../../evaluation-files/test-b/motion/dna/burst-events-final.json");
const OUT = resolve("../../evaluation-files/test-b/motion/out/generator");
const REPORT = resolve("../../evaluation-files/test-b/motion/gate-reports/generator.json");
const GENERATOR = fileURLToPath(new URL("./burst-generator.ts", import.meta.url));

const RUN = process.env.KOVE_TEST_B2_GENERATOR === "1";
const PLAN = process.env.KOVE_TEST_B2_GENERATOR_PLAN === "1";

const SETS: readonly GeneratorAssetSet[] = [
  {
    id: "A",
    label: "warm grey / oxblood",
    page: {
      mediaId: "gen-page-A",
      file: resolve("../../evaluation-files/test-b/general/photos/page-C.png"),
      width: 1024,
      height: 576,
    },
    hero: {
      mediaId: "gen-hero-A",
      file: resolve("../../evaluation-files/test-b/general/photos/card-3.jpg"),
      width: 480,
      height: 640,
    },
    palette: { ink: "#1a1614", letter: "#e8e0d2", accent: "#7a1f1f" },
  },
  {
    id: "B",
    label: "cream / navy",
    page: {
      mediaId: "gen-page-B",
      file: resolve("../../evaluation-files/test-b/curry/photos/page-curry.png"),
      width: 1024,
      height: 576,
    },
    hero: {
      mediaId: "gen-hero-B",
      file: resolve("../../evaluation-files/test-b/curry/photos/card-1.jpg"),
      width: 480,
      height: 640,
    },
    palette: { ink: "#12161f", letter: "#f4ecd8", accent: "#1d2a44" },
  },
];

interface FrameStats {
  readonly frame: number;
  readonly mean: number;
  readonly std: number;
  readonly ydif: number;
}

interface G1Row {
  readonly kind: "plate" | "return" | "cut" | "blank" | "exit";
  readonly frame: number;
  readonly eventId: string;
  readonly pass: boolean;
  readonly detail: string;
}

interface PlateRow {
  readonly frame: number;
  readonly polarity: "dark" | "inverted";
  readonly mean: number;
  readonly std: number;
  readonly pass: boolean;
  readonly brightnessPercent: number;
  readonly contrast: number;
  readonly modeledMean: number;
  readonly modeledStd: number;
}

function hexToFfmpegColor(hex: string): string {
  return `0x${hex.replace("#", "")}`;
}

async function writeSolid(path: string, color: string): Promise<string> {
  await rm(path, { force: true });
  await execFileAsync("ffmpeg", [
    "-y",
    "-f",
    "lavfi",
    "-i",
    `color=c=${hexToFfmpegColor(color)}:s=64x64`,
    "-frames:v",
    "1",
    path,
    "-loglevel",
    "error",
  ]);
  return path;
}

async function solidsFor(set: GeneratorAssetSet): Promise<GeneratorSolids> {
  const dir = resolve(OUT, `solids-${set.id}`);
  await mkdir(dir, { recursive: true });
  return {
    black: await writeSolid(resolve(dir, "black.png"), "#000000"),
    light: await writeSolid(resolve(dir, "light.png"), set.palette.letter),
    white: await writeSolid(resolve(dir, "white.png"), "#ffffff"),
    dark: await writeSolid(resolve(dir, "dark.png"), set.palette.ink),
  };
}

async function render(
  compositor: MirrorCompositor,
  built: BuiltBurst,
  mp4: string,
  keyframeInterval: number,
): Promise<number> {
  const snapshot = await createMirrorSnapshot(built.project, built.mediaPaths);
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
    keyframeInterval,
    audioSettings: { format: "aac", sampleRate: 48000, bitDepth: 16, bitrate: 128, channels: 2 },
  });
  return result.framesRendered;
}

function decodeGray(mp4: string): Buffer {
  return execFileSync(
    "ffmpeg",
    ["-v", "error", "-i", mp4, "-f", "rawvideo", "-pix_fmt", "gray", "-"],
    { maxBuffer: 320 * 1024 * 1024 },
  );
}

function frameStats(raw: Buffer): FrameStats[] {
  if (raw.length % FRAME_BYTES !== 0) {
    throw new Error(`gray decode is not a whole number of frames: ${raw.length} bytes`);
  }
  const frames = raw.length / FRAME_BYTES;
  const rows: FrameStats[] = [];
  let previous: Buffer | null = null;
  for (let index = 0; index < frames; index += 1) {
    const start = index * FRAME_BYTES;
    const frame = raw.subarray(start, start + FRAME_BYTES);
    let sum = 0;
    let sumSq = 0;
    for (let i = 0; i < frame.length; i += 1) {
      const value = frame[i]!;
      sum += value;
      sumSq += value * value;
    }
    const mean = sum / frame.length;
    const std = Math.sqrt(Math.max(0, sumSq / frame.length - mean * mean));
    let ydif = 0;
    if (previous) {
      let diff = 0;
      for (let i = 0; i < frame.length; i += 1) diff += Math.abs(frame[i]! - previous[i]!);
      ydif = diff / frame.length;
    }
    rows.push({ frame: index + 1, mean, std, ydif });
    previous = frame;
  }
  return rows;
}

function at(stats: readonly FrameStats[], frame: number): FrameStats {
  const row = stats[frame - 1];
  if (!row || row.frame !== frame) throw new Error(`no stats for frame ${frame}`);
  return row;
}

function plannedFrames(dna: BurstDna): Map<number, string> {
  const planned = new Map<number, string>();
  for (const event of dna.events) {
    if (event.kind === "cut") planned.set(event.targetFrame, event.id);
    for (const phase of event.phases ?? []) planned.set(phase.targetFrame, `${event.id}:${phase.kind}`);
  }
  for (const event of dna.events.filter((candidate) => candidate.kind === "flip")) {
    for (const frame of event.plates ?? []) planned.set(frame, `${event.id}:plate`);
    for (const frame of event.returns ?? []) planned.set(frame, `${event.id}:return`);
  }
  for (const event of dna.events.filter((candidate) => candidate.kind === "transition")) {
    const blank = event.phases?.find((phase) => phase.kind === "blank");
    const cut = event.phases?.find((phase) => phase.kind === "cut");
    if (blank && cut) {
      for (let frame = blank.targetFrame; frame < cut.targetFrame; frame += 1) {
        planned.set(frame, `${event.id}:blank`);
      }
    }
  }
  for (const event of dna.events.filter((candidate) => candidate.kind === "blank")) {
    planned.set(event.targetFrame, `${event.id}:blank`);
  }
  for (const event of dna.events.filter((candidate) => candidate.kind === "exit")) {
    const flash = event.phases?.find((phase) => phase.kind === "flash");
    const darks = (event.phases ?? []).filter((phase) => phase.kind === "dark");
    if (flash) planned.set(flash.targetFrame, `${event.id}:flash`);
    for (const dark of darks) planned.set(dark.targetFrame, `${event.id}:dark`);
  }
  return planned;
}

function g1Rows(stats: readonly FrameStats[], dna: BurstDna): { rows: G1Row[]; unplanned: number[] } {
  const rows: G1Row[] = [];
  const planned = plannedFrames(dna);

  for (const frame of [116, 131, 133, 142]) {
    const current = at(stats, frame);
    const before = at(stats, frame - 1);
    const after = at(stats, frame + 1);
    rows.push({
      kind: "plate",
      frame,
      eventId: planned.get(frame) ?? "?",
      pass: current.mean < 60 && before.mean > 100 && after.mean > 100,
      detail: `mean ${current.mean.toFixed(1)}, neighbours ${before.mean.toFixed(1)}/${after.mean.toFixed(1)}`,
    });
  }

  for (const frame of [117, 132, 134, 143]) {
    const current = at(stats, frame);
    const plate = at(stats, frame - 1);
    rows.push({
      kind: "return",
      frame,
      eventId: planned.get(frame) ?? "?",
      pass: current.mean > 100 && plate.mean < 60,
      detail: `mean ${current.mean.toFixed(1)} after plate ${plate.mean.toFixed(1)}`,
    });
  }

  for (const [frame, eventId] of planned) {
    if (!eventId.endsWith(":cut") && !dna.events.some((event) => event.id === eventId && event.kind === "cut")) {
      continue;
    }
    const current = at(stats, frame);
    const next = at(stats, frame + 1);
    rows.push({
      kind: "cut",
      frame,
      eventId,
      pass: current.ydif >= 20 && next.ydif < 15,
      detail: `YDIF ${current.ydif.toFixed(1)}, next ${next.ydif.toFixed(1)}`,
    });
  }

  for (const [frame, eventId] of planned) {
    if (!eventId.endsWith(":blank")) continue;
    const current = at(stats, frame);
    const light = current.mean > 200;
    const black = current.mean < 20;
    rows.push({
      kind: "blank",
      frame,
      eventId,
      pass: light || black,
      detail: `mean ${current.mean.toFixed(1)} (${light ? "light" : black ? "black" : "neither"})`,
    });
  }

  const flash = at(stats, 303);
  const dark304 = at(stats, 304);
  const dark305 = at(stats, 305);
  rows.push({
    kind: "exit",
    frame: 303,
    eventId: "bf16",
    pass: flash.mean > 220 && dark304.mean < 45 && dark305.mean < 45,
    detail: `303 ${flash.mean.toFixed(1)}, 304 ${dark304.mean.toFixed(1)}, 305 ${dark305.mean.toFixed(1)}`,
  });

  const unplanned: number[] = [];
  for (let frame = 2; frame <= LAST_FRAME; frame += 1) {
    if (at(stats, frame).ydif >= 20 && !planned.has(frame)) unplanned.push(frame);
  }
  return { rows, unplanned };
}

function plateRows(stats: readonly FrameStats[], built: BuiltBurst): PlateRow[] {
  return built.plates.map((plate) => {
    const row = at(stats, plate.frame);
    return {
      frame: plate.frame,
      polarity: plate.polarity,
      mean: Number(row.mean.toFixed(2)),
      std: Number(row.std.toFixed(2)),
      pass:
        row.mean >= PLATE_MEAN_RANGE[0] &&
        row.mean <= PLATE_MEAN_RANGE[1] &&
        row.std >= PLATE_STD_RANGE[0] &&
        row.std <= PLATE_STD_RANGE[1],
      brightnessPercent: plate.levels.brightnessPercent,
      contrast: plate.levels.contrast,
      modeledMean: Number(plate.levels.modeledMean.toFixed(2)),
      modeledStd: Number(plate.levels.modeledStd.toFixed(2)),
    };
  });
}

function grayMean(path: string): number {
  const raw = execFileSync(
    "ffmpeg",
    ["-v", "error", "-i", path, "-f", "rawvideo", "-pix_fmt", "gray", "-"],
    { maxBuffer: 32 * 1024 * 1024 },
  );
  let sum = 0;
  for (const value of raw) sum += value;
  return sum / raw.length;
}

interface FrameHash {
  readonly frame: number;
  readonly hash: string;
}

async function frameHashes(mp4: string): Promise<FrameHash[]> {
  const { stdout } = await execFileAsync("ffmpeg", ["-v", "error", "-i", mp4, "-f", "framehash", "-"]);
  return stdout
    .split("\n")
    .filter((line) => line.trim() !== "" && !line.startsWith("#"))
    .map((line) => {
      const fields = line.split(",").map((field) => field.trim());
      // stream_index, frame, pts, duration, size, hash
      return { frame: Number(fields[1]) + 1, hash: fields[fields.length - 1]! };
    });
}

function provenanceSummary(built: BuiltBurst): {
  clips: number;
  keyframes: number;
  eventIds: string[];
  missing: string[];
  missingTargetOrigin: string[];
  plateEvents: string[];
  overlayEvents: string[];
} {
  const clips = built.provenance.filter((row) => row.objectType === "clip");
  const keyframes = built.provenance.filter((row) => row.objectType === "keyframe");
  const eventIds = [...new Set(built.provenance.map((row) => row.sourceEventId))].sort();
  const expected = built.cuts.map((cut) => cut.eventId);
  const all = new Set([
    "opening",
    ...expected,
    ...built.plates.map((plate) => plate.eventId),
    ...built.overlays.map((overlay) => overlay.eventId),
  ]);
  const missing = [...all].filter((id) => !eventIds.includes(id));
  const missingTargetOrigin = built.provenance
    .filter((row) => row.targetOrigin !== "authored")
    .map((row) => row.objectId);
  return {
    clips: clips.length,
    keyframes: keyframes.length,
    eventIds,
    missing,
    missingTargetOrigin,
    plateEvents: [...new Set(built.plates.map((plate) => plate.eventId))].sort(),
    overlayEvents: [...new Set(built.overlays.map((overlay) => overlay.eventId))].sort(),
  };
}

describe.skipIf(!RUN && !PLAN)("B2 generator gates — one 18 fps timeline", () => {
  it("builds one timeline from DNA + assets and runs G1-G4", async () => {
    const dna = JSON.parse(await readFile(DNA_PATH, "utf8")) as BurstDna;
    expect(dna.schema).toBe("kove.test-b.burst-events/4");
    expect(dna.events).toHaveLength(15);
    expect(dna.counts.sourceFrames).toBe(24);

    await rm(OUT, { recursive: true, force: true });
    await mkdir(OUT, { recursive: true });

    const solids = new Map<string, GeneratorSolids>();
    for (const set of SETS) solids.set(set.id, await solidsFor(set));

    const built = new Map<string, BuiltBurst>();
    for (const set of SETS) {
      built.set(set.id, buildBurstTimeline(dna, set, solids.get(set.id)!));
    }
    const builtA = built.get("A")!;
    const builtB = built.get("B")!;

    if (PLAN) {
      console.log("\n=== PLAN ===");
      console.log(`shots ${builtA.shots.length}`);
      for (const shot of builtA.shots) {
        console.log(
          `  f${String(shot.startFrame).padStart(3)}-${String(shot.endFrame).padStart(3)} ` +
            `${shot.look.padEnd(11)} ${shot.eventId}`,
        );
      }
      console.log("plates");
      for (const plate of builtA.plates) {
        console.log(
          `  f${plate.frame} ${plate.polarity} ${plate.treatment} ` +
            `b=${plate.levels.brightnessPercent.toFixed(1)}% c=${plate.levels.contrast.toFixed(2)} ` +
            `modeled ${plate.levels.modeledMean.toFixed(1)}/${plate.levels.modeledStd.toFixed(1)}`,
        );
      }
      console.log("set B plates");
      for (const plate of builtB.plates) {
        console.log(
          `  f${plate.frame} b=${plate.levels.brightnessPercent.toFixed(1)}% ` +
            `c=${plate.levels.contrast.toFixed(2)} ` +
            `modeled ${plate.levels.modeledMean.toFixed(1)}/${plate.levels.modeledStd.toFixed(1)}`,
        );
      }
      console.log("overlays");
      for (const overlay of builtA.overlays) {
        console.log(
          `  f${overlay.startFrame}-${overlay.endFrame} ${overlay.kind} ${overlay.eventId}`,
        );
      }
      console.log("provenance", JSON.stringify(provenanceSummary(builtA)));
      return;
    }

    const provenance = gateProvenance(fileURLToPath(import.meta.url));
    const generatorBefore = fileSha256(GENERATOR);
    const generatorHead = headFileSha256(GENERATOR);
    expect(generatorBefore, "generator source must match HEAD before the run").toBe(generatorHead);

    const retimedDna = retimeEvent(dna, "bf06", 3);
    const retimed = buildBurstTimeline(retimedDna, SETS[0]!, solids.get("A")!);

    const compositor = new MirrorCompositor(process.env.CHROMIUM_EXECUTABLE_PATH);
    let baseFrames = 0;
    let retimedFrames = 0;
    let bFrames = 0;
    const sampleChanged: number[] = [];
    try {
      baseFrames = await render(compositor, builtA, resolve(OUT, "generator-A.mp4"), 1);
      bFrames = await render(compositor, builtB, resolve(OUT, "generator-B.mp4"), 1);
      retimedFrames = await render(compositor, retimed, resolve(OUT, "generator-A-retimed.mp4"), 1);

      // G3.1: measure upstream of the lossy encoder. The decoded H.264 stream is
      // not bit-deterministic even for one project (see GENERATOR-GATES.md).
      const baseSnapshot = await createMirrorSnapshot(builtA.project, builtA.mediaPaths);
      const retimedSnapshot = await createMirrorSnapshot(retimed.project, retimed.mediaPaths);
      for (let frame = 1; frame <= LAST_FRAME; frame += 1) {
        const at = (frame - 1) / FPS;
        const left = await compositor.sample(baseSnapshot, at, SAMPLE_WIDTH, SAMPLE_HEIGHT);
        const right = await compositor.sample(retimedSnapshot, at, SAMPLE_WIDTH, SAMPLE_HEIGHT);
        let same = left.data.length === right.data.length;
        if (same) {
          for (let index = 0; index < left.data.length; index += 1) {
            if (left.data[index] !== right.data[index]) {
              same = false;
              break;
            }
          }
        }
        if (!same) sampleChanged.push(frame);
      }
    } finally {
      await compositor.close();
    }
    expect(baseFrames).toBe(LAST_FRAME);
    expect(bFrames).toBe(LAST_FRAME);
    expect(retimedFrames).toBe(LAST_FRAME);

    const statsA = frameStats(decodeGray(resolve(OUT, "generator-A.mp4")));
    const statsB = frameStats(decodeGray(resolve(OUT, "generator-B.mp4")));
    expect(statsA).toHaveLength(LAST_FRAME);
    expect(statsB).toHaveLength(LAST_FRAME);

    const g1 = g1Rows(statsA, dna);
    const g1B = g1Rows(statsB, dna);
    const platesA = plateRows(statsA, builtA);
    const platesB = plateRows(statsB, builtB);

    const pageMeanA = grayMean(SETS[0]!.page.file);
    const pageMeanB = grayMean(SETS[1]!.page.file);

    const baseHashes = await frameHashes(resolve(OUT, "generator-A.mp4"));
    const retimedHashes = await frameHashes(resolve(OUT, "generator-A-retimed.mp4"));
    expect(baseHashes).toHaveLength(LAST_FRAME);
    expect(retimedHashes).toHaveLength(LAST_FRAME);
    const decodedChanged: number[] = [];
    for (const row of baseHashes) {
      const other = retimedHashes[row.frame - 1]!;
      if (row.hash !== other.hash) decodedChanged.push(row.frame);
    }

    const provenanceA = provenanceSummary(builtA);
    const provenanceB = provenanceSummary(builtB);

    const generatorAfter = fileSha256(GENERATOR);
    const generatorDiff = generatorAfter !== generatorBefore;

    const g1Pass = g1.rows.every((row) => row.pass) && g1.unplanned.length === 0;
    const g1BPass = g1B.rows.every((row) => row.pass) && g1B.unplanned.length === 0;
    const g2Pass =
      platesA.every((row) => row.pass) &&
      platesB.every((row) => row.pass) &&
      Math.abs(pageMeanA - pageMeanB) >= 10 &&
      SETS[0]!.palette.ink !== SETS[1]!.palette.ink &&
      SETS[0]!.palette.letter !== SETS[1]!.palette.letter &&
      SETS[0]!.palette.accent !== SETS[1]!.palette.accent &&
      !generatorDiff &&
      generatorBefore === generatorHead &&
      generatorAfter === generatorHead;
    const g3Pass =
      sampleChanged.length > 0 &&
      sampleChanged.every((frame) => frame >= 167 && frame <= 169);
    const g4Pass =
      provenanceA.missing.length === 0 &&
      provenanceA.missingTargetOrigin.length === 0 &&
      provenanceB.missing.length === 0 &&
      provenanceB.missingTargetOrigin.length === 0 &&
      ["bf01", "bf02", "bf03"].every((id) => provenanceA.plateEvents.includes(id)) &&
      ["bf04", "bf09", "bf16"].every((id) => provenanceA.overlayEvents.includes(id));

    const report = {
      schema: "kove.test-b.generator-report/1",
      ...provenance,
      generatorFile: "packages/agent-runner/src/burst-generator.ts",
      generatorSha256Before: generatorBefore,
      generatorSha256After: generatorAfter,
      generatorSha256Head: generatorHead,
      generatorDiff,
      dnaFile: "evaluation-files/test-b/motion/dna/burst-events-final.json",
      dnaSha256: fileSha256(DNA_PATH),
      timebase: { fps: FPS, lastFrame: LAST_FRAME, durationSeconds: LAST_FRAME / FPS },
      sets: SETS.map((set) => ({
        id: set.id,
        label: set.label,
        page: set.page.file,
        hero: set.hero.file,
        palette: set.palette,
        pageMeanLuma: set.id === "A" ? pageMeanA : pageMeanB,
      })),
      pageMeanA,
      pageMeanB,
      g1: { pass: g1Pass, rows: g1.rows, unplanned: g1.unplanned },
      g1SetB: { pass: g1BPass, rows: g1B.rows, unplanned: g1B.unplanned },
      g2: {
        pass: g2Pass,
        plateMeanRange: PLATE_MEAN_RANGE,
        plateStdRange: PLATE_STD_RANGE,
        invertTarget: PLATE_INVERT_TARGET,
        darkTarget: PLATE_DARK_TARGET,
        platesA,
        platesB,
      },
      g3: {
        pass: g3Pass,
        method: "pre-encode luma, 256x144, exact equality",
        retime: { event: "bf06", from: 167, to: 170 },
        changedFrames: sampleChanged,
        outsideChangedCount: sampleChanged.filter((frame) => frame < 167 || frame > 169).length,
        decodedHashDiagnostic: {
          changedFrames: decodedChanged,
          outsideChangedCount: decodedChanged.filter((frame) => frame < 167 || frame > 169).length,
          note: "H.264 export is not bit-deterministic; used as a diagnostic only (G3.1)",
        },
      },
      g4: {
        pass: g4Pass,
        setA: provenanceA,
        setB: provenanceB,
      },
    };

    await mkdir(resolve("../../evaluation-files/test-b/motion/gate-reports"), { recursive: true });
    await writeFile(REPORT, JSON.stringify(report, null, 2) + "\n");

    console.log("\n=== G1 (set A) ===");
    for (const row of g1.rows) {
      console.log(
        `  ${row.kind.padEnd(6)} f${String(row.frame).padStart(3)} ${row.eventId.padEnd(7)} ` +
          `${row.pass ? "PASS" : "FAIL"}  ${row.detail}`,
      );
    }
    console.log(`  unplanned YDIF>=20: ${g1.unplanned.length === 0 ? "none" : g1.unplanned.join(",")}`);
    console.log(`G1 ${g1Pass ? "PASS" : "FAIL"} (set B ${g1BPass ? "PASS" : "FAIL"})`);

    console.log("\n=== G2 ===");
    console.log(`  page mean luma A ${pageMeanA.toFixed(1)}  B ${pageMeanB.toFixed(1)}`);
    for (const row of [...platesA, ...platesB]) {
      console.log(
        `  f${row.frame} ${row.polarity.padEnd(8)} mean ${row.mean.toFixed(1)} std ${row.std.toFixed(1)} ` +
          `${row.pass ? "PASS" : "FAIL"}  (b=${row.brightnessPercent.toFixed(1)}% c=${row.contrast.toFixed(2)} ` +
          `modeled ${row.modeledMean.toFixed(1)}/${row.modeledStd.toFixed(1)})`,
      );
    }
    console.log(`G2 ${g2Pass ? "PASS" : "FAIL"}`);

    console.log("\n=== G3 ===");
    console.log(`  pre-encode changed: ${sampleChanged.join(",")}`);
    console.log(`  decoded hash (diagnostic): ${decodedChanged.join(",")}`);
    console.log(`G3 ${g3Pass ? "PASS" : "FAIL"}`);

    console.log("\n=== G4 ===");
    console.log(
      `  clips ${provenanceA.clips}, keyframes ${provenanceA.keyframes}, ` +
        `events ${provenanceA.eventIds.length}, missing ${provenanceA.missing.length}`,
    );
    console.log(`G4 ${g4Pass ? "PASS" : "FAIL"}`);

    expect(g1Pass, "G1 instants").toBe(true);
    expect(g1BPass, "G1 instants (set B)").toBe(true);
    expect(g2Pass, "G2 zero hand edits").toBe(true);
    expect(g3Pass, "G3 retime").toBe(true);
    expect(g4Pass, "G4 provenance").toBe(true);
  }, 1_800_000);
});
