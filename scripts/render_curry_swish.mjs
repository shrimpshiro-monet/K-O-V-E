import { loadProjectFile } from "../packages/agent-runner/src/project-io.ts";
import { createMirrorSnapshot } from "../packages/agent-runner/src/mirror-compositor.ts";
import { MirrorCompositor } from "../packages/agent-runner/src/mirror-compositor.ts";
import { existsSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const repoRoot = resolve(".");
const outputDir = resolve(repoRoot, "evaluation-files/editorial-showcase/curry-sport-01-tiktok");
const projectPath = resolve(outputDir, "curry-swish-project.json");
const outputPath = resolve(outputDir, "curry-swish.mp4");
const reportPath = resolve(outputDir, "curry-swish-report.json");

// Source footage (read-only, lives in the main checkout — gitignored, not committed here).
const sourceMedia = "/Users/hamza/Desktop/k.o.v.e/evaluation-files/High Quality Steph Curry Clips for Edits! (2024-25).mp4";
if (!existsSync(sourceMedia)) throw new Error(`Missing source media: ${sourceMedia}`);

const mediaPaths = { "curry-source": sourceMedia };

const project = await loadProjectFile(projectPath);
const snapshot = await createMirrorSnapshot(project, mediaPaths);
const compositor = new MirrorCompositor(process.env.CHROMIUM_EXECUTABLE_PATH);
let result;
try {
  await rm(outputPath, { force: true });
  result = await compositor.exportVideo(snapshot, outputPath, {
    format: "mp4",
    codec: "h264",
    width: 1080,
    height: 1920,
    frameRate: 30,
    bitrate: 12_000,
    bitrateMode: "vbr",
    quality: 85,
    keyframeInterval: 2,
    audioSettings: {
      format: "aac",
      sampleRate: 48000,
      bitDepth: 16,
      bitrate: 192,
      channels: 2,
    },
  });
} finally {
  await compositor.close();
}
await writeFile(
  reportPath,
  `${JSON.stringify(
    {
      project: "curry-swish-project.json",
      output: "curry-swish.mp4",
      exporter: "K.O.V.E. browser ExportEngine via MirrorCompositor",
      resolution: "1080x1920 vertical",
      frameRate: 30,
      ...result,
    },
    null,
    2,
  )}\n`,
);
console.info("rendered swish edit", result);
