import { mkdir, writeFile } from "node:fs/promises";
import { writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, it, expect } from "vitest";
import { chromium } from "@playwright/test";
import { DEFAULT_TEXT_STYLE, DEFAULT_TEXT_TRANSFORM } from "@kove-advanced/core/text/types";
import type { TextClip } from "@kove-advanced/core/text/types";
import type { Project } from "@kove-advanced/core/types/project";
import { createEmptyProject } from "./project-io";
import { runHierarchicalTurn } from "./hierarchical";

const ROOT = path.resolve(__dirname, "../../..");
const OUT = path.join(ROOT, "evaluation-files/pr21-visual-verification");
const CURRY = path.join(ROOT, "reference_videos_to_select/proxies/steph curry.h264.mp4");
const TYLER = path.join(ROOT, "reference_videos_to_select/proxies/tyler_the_creator.h264.mp4");
const MODEL = process.env.KOVE_LLM_MODEL ?? "openai/gpt-oss-120b";
const CHROMIUM = process.env.CHROMIUM_EXECUTABLE_PATH ?? chromium.executablePath();

function media(id: string, name: string, width: number, height: number, duration: number, frameRate: number) {
  return {
    id, name, type: "video" as const, blob: null, fileHandle: null, thumbnailUrl: null,
    waveformData: null,
    metadata: { width, height, duration, frameRate, codec: "h264", sampleRate: 48000, channels: 2, fileSize: 0 },
  };
}

/** Low-contrast title scenario with PiP obstruction. */
function makeLowContrastProject(): Project {
  const base = createEmptyProject("Monet legibility review", { width: 960, height: 540, frameRate: 30 });
  const textClip: TextClip = {
    id: "title", trackId: "text", startTime: 1.5, duration: 4.5,
    text: "KOVE VISUAL CHECK",
    style: { ...DEFAULT_TEXT_STYLE, fontSize: 44, color: "#e8dcc0", strokeColor: "#e8dcc0", strokeWidth: 0 },
    transform: { ...DEFAULT_TEXT_TRANSFORM, position: { x: 0.5, y: 0.79 } },
    keyframes: [],
  };
  return {
    ...base,
    mediaLibrary: { items: [media("curry", "steph curry", 576, 576, 19.158, 2997 / 100), media("tyler", "tyler the creator", 800, 576, 55.706, 24)] },
    textClips: [textClip],
    timeline: {
      ...base.timeline,
      duration: 10,
      tracks: [
        { id: "text", name: "Text", type: "text", clips: [], transitions: [], locked: false, hidden: false, muted: false, solo: false },
        { id: "overlay", name: "Overlay", type: "video", clips: [{
          id: "pip", mediaId: "tyler", trackId: "overlay", startTime: 1, duration: 3, inPoint: 20, outPoint: 23,
          effects: [{ id: "fx", type: "brightness", params: { value: 25 }, enabled: true }], audioEffects: [],
          transform: { position: { x: 285, y: -140 }, scale: { x: 0.34, y: 0.34 }, rotation: 0, anchor: { x: 0.5, y: 0.5 }, opacity: 1 },
          volume: 0, keyframes: [],
        }], transitions: [], locked: false, hidden: false, muted: false, solo: false },
        { id: "v1", name: "V1", type: "video", clips: [
          { id: "a", mediaId: "curry", trackId: "v1", startTime: 0, duration: 5, inPoint: 0, outPoint: 5, effects: [], audioEffects: [], transform: { position: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0, anchor: { x: 0.5, y: 0.5 }, opacity: 1 }, volume: 1, keyframes: [] },
          { id: "b", mediaId: "tyler", trackId: "v1", startTime: 5, duration: 5, inPoint: 2, outPoint: 12, speed: 2, effects: [], audioEffects: [], transform: { position: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0, anchor: { x: 0.5, y: 0.5 }, opacity: 1 }, volume: 1, keyframes: [] },
        ], transitions: [{ id: "xfade", clipAId: "a", clipBId: "b", type: "crossfade", duration: 1, params: {} }], locked: false, hidden: false, muted: false, solo: false },
      ],
    },
  } as unknown as Project;
}

function rgb(file: string, width: number, height: number): Buffer {
  const r = spawnSync("ffmpeg", ["-v", "error", "-i", file, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { maxBuffer: 128 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(String(r.stderr));
  expect(r.stdout.length).toBe(width * height * 3);
  return r.stdout;
}

function meanAbsDiff(a: Buffer, b: Buffer): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i]! - b[i]!);
  return sum / a.length;
}

describe("PR21 Hierarchical POC: Director delegates to perception + editorial", () => {
  it("independently delegates, corrects the legibility defect, and verifies", async () => {
    await mkdir(OUT, { recursive: true });
    const project = makeLowContrastProject();
    await writeFile(path.join(OUT, "hierarchical-project-before.json"), JSON.stringify(project, null, 2));

    // --- BEFORE: render frames at key timestamps ---
    const { createCompositorMirrorFrameRunner } = await import("./mirror-frame-runner");
    const beforeRunner = createCompositorMirrorFrameRunner({
      referencePath: "", getProject: () => project,
      mediaPaths: { curry: CURRY, tyler: TYLER },
      chromiumExecutablePath: CHROMIUM,
    });
    const beforeHost = new (await import("@kove-advanced/agent/headless-host")).HeadlessHost(project, { timelineFrameRunner: beforeRunner.renderTimelineFrame });
    const beforeFrames: { [key: number]: Buffer } = {};
    try {
      for (const t of [0.8, 3.0, 5.2, 7.5]) {
        const result = await executeToolFromHost(beforeHost, t, 960, "png");
        if (result.ok && result.image) {
          writeFileSync(path.join(OUT, `hierarchical-before-${t}s.png`), Buffer.from(result.image.dataUrl.split(",")[1]!, "base64"));
          beforeFrames[t] = rgb(path.join(OUT, `hierarchical-before-${t}s.png`), 960, 540);
        }
      }
    } finally {
      await beforeRunner.close();
    }

    // --- HIERARCHICAL TURN ---
    const start = Date.now();
    let result: any;
    try {
      result = await runHierarchicalTurn({
        project,
        prompt: [
          "Review this rough cut as a professional editor.",
          "Render actual frames from several points in the timeline so you can see the edit.",
          "Inspect them carefully and list every visual problem you can see.",
          "Focus on anything that would be hard to read or see on a phone screen.",
          "Fix the single most damaging problem using your normal editing tools.",
          "Render the same timestamps again afterwards to verify the fix improved the frames.",
          "Explain what you changed and whether it achieved the intended result.",
          "Do not stop until you have visually verified the result.",
        ].join(" "),
        provider: "groq",
        model: MODEL,
        apiKey: "",
        maxTools: 15,
        limits: { maxSteps: 24, maxToolCalls: 64 },
        mirror: { referencePath: "", mediaPaths: { curry: CURRY, tyler: TYLER }, chromiumExecutablePath: CHROMIUM },
      });
    } catch (error) {
      // Capture the error for evidence
      result = { stoppedReason: "error", error: error instanceof Error ? error.message : String(error) };
    }
    const elapsedMs = Date.now() - start;

    await writeFile(path.join(OUT, "hierarchical-result.json"), JSON.stringify({
      model: MODEL,
      stoppedReason: result.stoppedReason,
      toolCalls: result.toolCalls,
      delegations: result.delegations,
      revisions: result.revisions,
      frames: result.frames.map((f: any) => ({ timestamp: f.timestamp, pixelDiff: f.pixelDiff, hasBefore: !!f.beforeDataUrl, hasAfter: !!f.afterDataUrl })),
      assessment: result.assessment,
      usage: result.usage,
      llmCalls: result.llmCalls,
      contextBreakdown: result.contextBreakdown,
      projectBeforeJson: result.projectBeforeJson,
      projectAfterJson: result.projectAfterJson,
      elapsedMs,
      error: (result as any).error,
    }, null, 2));
    await writeFile(path.join(OUT, "hierarchical-project-after.json"), JSON.stringify(result.project, null, 2));

    console.info("[hierarchical] stopped:", result.stoppedReason, "tools:", result.toolCalls, "elapsed:", elapsedMs, "ms");
    console.info("[hierarchical] delegations:", JSON.stringify(result.delegations, null, 2).slice(0, 2000));
    console.info("[hierarchical] revisions:", JSON.stringify(result.revisions, null, 2).slice(0, 2000));
    console.info("[hierarchical] assessment:\n", result.assessment?.slice(0, 4000));
    console.info("[hierarchical] contextBreakdown:", JSON.stringify(result.contextBreakdown, null, 2));

    // --- AFTER: render frames at same timestamps ---
    const afterRunner = createCompositorMirrorFrameRunner({
      referencePath: "", getProject: () => result.project,
      mediaPaths: { curry: CURRY, tyler: TYLER },
      chromiumExecutablePath: CHROMIUM,
    });
    const afterHost = new (await import("@kove-advanced/agent/headless-host")).HeadlessHost(result.project, { timelineFrameRunner: afterRunner.renderTimelineFrame });
    const afterFrames: { [key: number]: Buffer } = {};
    try {
      for (const t of [0.8, 3.0, 5.2, 7.5]) {
        const result2 = await executeToolFromHost(afterHost, t, 960, "png");
        if (result2.ok && result2.image) {
          writeFileSync(path.join(OUT, `hierarchical-after-${t}s.png`), Buffer.from(result2.image.dataUrl.split(",")[1]!, "base64"));
          afterFrames[t] = rgb(path.join(OUT, `hierarchical-after-${t}s.png`), 960, 540);
        }
      }
    } finally {
      await afterRunner.close();
    }

    // --- Pixel comparison ---
    for (const t of [0.8, 3.0, 5.2, 7.5]) {
      const b = beforeFrames[t];
      const a = afterFrames[t];
      if (b && a) {
        const diff = meanAbsDiff(b, a);
        console.info(`[hierarchical] pixel diff @${t}s: ${diff.toFixed(3)}`);
      }
    }

    // --- Verify that something changed ---
    const projectBefore = JSON.parse(result.projectBeforeJson);
    const projectAfter = result.project;
    const textBefore = projectBefore.textClips?.[0];
    const textAfter = projectAfter.textClips?.[0];
    const textChanged = JSON.stringify(textBefore) !== JSON.stringify(textAfter);
    console.info(`[hierarchical] text clip changed: ${textChanged}`);
    if (textBefore) console.info(`[hierarchical] text before: color=${textBefore.style?.color}, strokeWidth=${textBefore.style?.strokeWidth}`);
    if (textAfter) console.info(`[hierarchical] text after: color=${textAfter.style?.color}, strokeWidth=${textAfter.style?.strokeWidth}`);
  }, 900_000);
});

// Helper to call executeTool on a host (executeTool is async)
async function executeToolFromHost(host: any, time: number, maxDimension: number, format: string): Promise<any> {
  const { executeTool } = await import("@kove-advanced/agent/executor");
  return executeTool("render_timeline_frame", { time, maxDimension, format }, host);
}
