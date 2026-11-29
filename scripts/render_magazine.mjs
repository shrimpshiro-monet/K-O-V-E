import { loadProjectFile } from "../packages/agent-runner/src/project-io.ts";
import { createMirrorSnapshot } from "../packages/agent-runner/src/mirror-compositor.ts";
import { MirrorCompositor } from "../packages/agent-runner/src/mirror-compositor.ts";
import { existsSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const repoRoot = resolve(".");
const outputDir = resolve(repoRoot, "evaluation-files/wow-reviews/curry-hero-montage");
const assetsDir = resolve(outputDir, "mag-assets");
const projectPath = resolve(outputDir, "curry-project-magazine.json");
const outputPath = resolve(outputDir, "curry-hero-magazine.mp4");
const reportPath = resolve(outputDir, "render-report-magazine.json");

const mediaPaths = {
  ignites: resolve(repoRoot, "evaluation-files/Steph Curry IGNITES For 56 PTS In Orlando | February 27, 2025.mp4"),
  "curry-clips": resolve(repoRoot, "evaluation-files/High Quality Steph Curry Clips for Edits! (2024-25).mp4"),
  "flash-white": resolve(outputDir, "white-flash.png"),
  "mag-page": resolve(assetsDir, "mag-page.png"),
  "mag-page2": resolve(assetsDir, "mag-page2.png"),
  "mag-red": resolve(assetsDir, "mag-red.png"),
  "polaroid-curry-close": resolve(assetsDir, "polaroid-curry-close.png"),
  "polaroid-curry-ball": resolve(assetsDir, "polaroid-curry-ball.png"),
  "polaroid-curry-shoot": resolve(assetsDir, "polaroid-curry-shoot.png"),
  "polaroid-curry-walk": resolve(assetsDir, "polaroid-curry-walk.png"),
  "polaroid-curry-stand": resolve(assetsDir, "polaroid-curry-stand.png"),
  "polaroid-curry-reeact": resolve(assetsDir, "polaroid-curry-reeact.png"),
};

for (const [k, v] of Object.entries(mediaPaths)) {
  if (!existsSync(v)) throw new Error(`Missing media ${k}: ${v}`);
}

const project = await loadProjectFile(projectPath);
for (const tr of project.timeline.tracks) {
  if (tr.type === "audio") tr.clips = [];
}
const snapshot = await createMirrorSnapshot(project, mediaPaths);
const compositor = new MirrorCompositor(process.env.CHROMIUM_EXECUTABLE_PATH);
let result;
try {
  await rm(outputPath, { force: true });
  result = await compositor.exportVideo(snapshot, outputPath, {
    format: "mp4", codec: "h264", width: 1024, height: 576, frameRate: 30,
    bitrate: 4_500, bitrateMode: "vbr", quality: 90, keyframeInterval: 60,
    audioSettings: { format: "aac", sampleRate: 48000, bitDepth: 16, bitrate: 128, channels: 2 },
  });
} finally {
  await compositor.close();
}
await writeFile(reportPath, `${JSON.stringify({
  project: "curry-project-magazine.json",
  output: "curry-hero-magazine.mp4",
  exporter: "K.O.V.E. browser ExportEngine via MirrorCompositor",
  resolution: "1024x576",
  frameRate: 30,
  ...result,
}, null, 2)}\n`);
console.info("magazine render", result);
