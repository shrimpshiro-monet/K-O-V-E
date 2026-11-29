import { loadProjectFile } from "../packages/agent-runner/src/project-io.ts";
import { createMirrorSnapshot } from "../packages/agent-runner/src/mirror-compositor.ts";
import { MirrorCompositor } from "../packages/agent-runner/src/mirror-compositor.ts";
import { existsSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const repoRoot = resolve(".");
const projectPath = resolve(repoRoot, "steph-curry-highlight-project.json");
const outputPath = resolve(repoRoot, "steph-curry-highlight-render.mp4");
const reportPath = resolve(repoRoot, "steph-curry-highlight-render-report.json");

// The project references a "_stage2_edit.mp4" that isn't on disk; inPoints
// (2.7..28.7s) all fall inside the real source file, so map it here.
const mediaPaths = {
  "curry-highlights": resolve(repoRoot, "evaluation-files/High Quality Steph Curry Clips for Edits! (2024-25).mp4"),
  "curry-reference": resolve(repoRoot, "reference_library/steph curry.MP4"),
};

for (const [k, v] of Object.entries(mediaPaths)) {
  if (!existsSync(v)) throw new Error(`Missing media ${k}: ${v}`);
}

const project = await loadProjectFile(projectPath);
const snapshot = await createMirrorSnapshot(project, mediaPaths);
const compositor = new MirrorCompositor(process.env.CHROMIUM_EXECUTABLE_PATH);
let result;
try {
  await rm(outputPath, { force: true });
  result = await compositor.exportVideo(snapshot, outputPath, {
    format: "mp4", codec: "h264", width: 576, height: 576, frameRate: 30,
    bitrate: 4_500, bitrateMode: "vbr", quality: 90, keyframeInterval: 60,
    audioSettings: { format: "aac", sampleRate: 48000, bitDepth: 16, bitrate: 128, channels: 2 },
  });
} finally {
  await compositor.close();
}
await writeFile(reportPath, `${JSON.stringify({
  project: "steph-curry-highlight-project.json",
  output: "steph-curry-highlight-render.mp4",
  exporter: "K.O.V.E. browser ExportEngine via MirrorCompositor",
  resolution: "576x576",
  frameRate: 30,
  mediaNote: "curry-highlights mapped to real High Quality Steph Curry Clips (2024-25).mp4",
  ...result,
}, null, 2)}\n`);
console.info("highlight render", result);
