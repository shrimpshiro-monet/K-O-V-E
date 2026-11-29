import { existsSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadProjectFile } from "./project-io";
import { createMirrorSnapshot, MirrorCompositor } from "./mirror-compositor";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const outputDir = resolve(repoRoot, "evaluation-files/wow-reviews/curry-hero-montage");
const projectPath = resolve(outputDir, "curry-project-v11.json");
const outputPath = resolve(outputDir, "curry-hero-v11.mp4");
const reportPath = resolve(outputDir, "render-report-v11.json");

const mediaPaths = {
  "ignites": resolve(repoRoot, "evaluation-files/Steph Curry IGNITES For 56 PTS In Orlando | February 27, 2025.mp4"),
  "curry-source": resolve(repoRoot, "evaluation-files/High Quality Steph Curry Clips for Edits! (2024-25).mp4"),
  "black-card": resolve(outputDir, "black-hold.png"),
  "flash-white": resolve(outputDir, "white-flash.png"),
};

describe("v10 render", () => {
  it.skipIf(!existsSync(projectPath))("exports the v10 project through the K.O.V.E. browser ExportEngine", async () => {
    const project = await loadProjectFile(projectPath);
    const snapshot = await createMirrorSnapshot(project, mediaPaths);
    const compositor = new MirrorCompositor(process.env.CHROMIUM_EXECUTABLE_PATH);
    let result: Awaited<ReturnType<typeof compositor.exportVideo>>;
    try {
      await rm(outputPath, { force: true });
      result = await compositor.exportVideo(snapshot, outputPath, {
        format: "mp4",
        codec: "h264",
        width: 576,
        height: 640,
        frameRate: 30,
        bitrate: 4_500,
        bitrateMode: "vbr",
        quality: 90,
        keyframeInterval: 60,
        audioSettings: {
          format: "aac",
          sampleRate: 48000,
          bitDepth: 16,
          bitrate: 128,
          channels: 2,
        },
      });
    } finally {
      await compositor.close();
    }
    await writeFile(reportPath, `${JSON.stringify({
      project: "curry-project-v11.json",
      output: "curry-hero-v11.mp4",
      exporter: "K.O.V.E. browser ExportEngine via MirrorCompositor",
      resolution: "576x640",
      frameRate: 30,
      ...result,
    }, null, 2)}\n`);
    console.info("v10 render", result);
    expect(result.framesRendered).toBeGreaterThan(500);
  }, 900_000);
});
