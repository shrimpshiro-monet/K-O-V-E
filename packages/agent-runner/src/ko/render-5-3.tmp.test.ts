import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { EditPlan } from "@kove-advanced/creation-schema";
import { loadCorpus, missingAssets } from "@kove-advanced/agent/eval/corpus";
import { renderPlan } from "../export-plan";

// packages/agent-runner/src/ko → repository root
const ROOT = resolve(new URL("../../../../", import.meta.url).pathname);
const RUN_DIR = resolve(
  ROOT,
  "evaluation-files/experiments/creative-pilot-1/creative-pilot-1-v3/runs/showcase-5-3/run0",
);
const PLAN_PATH = resolve(RUN_DIR, "plans/showcase-5-3-run0.json");
const mediaRoot = resolve(process.env.KOVE_EVAL_MAIN_ROOT ?? "/Users/hamza/Desktop/k.o.v.e", "evaluation-files");

/**
 * Renders the plan the live Task 5.3 run produced, without any provider
 * call — the model work already happened; this only replays and exports.
 * Keeps the run's vertical 1080x1920 settings through the export path.
 */
describe.skipIf(!existsSync(PLAN_PATH))("render saved Task 5.3 plan", () => {
  it("replays the produced plan to a vertical H.264 MP4 inside the run directory", async () => {
    const corpus = loadCorpus(resolve(ROOT, "evaluation-files/projects.json"));
    const entry = corpus.find((candidate) => candidate.id === "sport-01");
    expect(entry, "sport-01 not found in corpus").toBeTruthy();
    expect(missingAssets([entry!], mediaRoot), "corpus media missing").toEqual([]);

    const plan = JSON.parse(readFileSync(PLAN_PATH, "utf8")) as EditPlan;
    const prompt = {
      id: "showcase-5-3",
      type: "genre" as const,
      text: "Cut a 10-15 second sports highlight from this Steph Curry footage.",
    };

    const rendered = await renderPlan({
      entry: entry!,
      prompt,
      corpusRoot: mediaRoot,
      plan,
      renderPath: resolve(RUN_DIR, "sport-01-showcase-5-3.mp4"),
      genreId: "sports-highlight",
      settingsOverride: { width: 1080, height: 1920 },
      chromiumExecutablePath: process.env.CHROMIUM_EXECUTABLE_PATH,
    });

    // eslint-disable-next-line no-console
    console.log(`Render: ${rendered.renderPath}`);
    // eslint-disable-next-line no-console
    console.log(`Probe: ${rendered.probe.width}x${rendered.probe.height}, ${rendered.probe.durationSec}s, ${rendered.probe.videoCodec}/${rendered.probe.audioCodec}`);
    // eslint-disable-next-line no-console
    console.log(`Decode OK: ${rendered.decode.ok}`);

    expect(rendered.renderPath.startsWith(RUN_DIR)).toBe(true);
    expect(rendered.decode.ok, rendered.decode.reasons.join("; ")).toBe(true);
    expect(rendered.probe.videoCodec).toBe("h264");
    expect(rendered.probe.audioCodec).toBe("aac");
    expect(rendered.probe.width, "exported MP4 width").toBe(1080);
    expect(rendered.probe.height, "exported MP4 height").toBe(1920);
    expect(rendered.probe.durationSec).toBeGreaterThan(9);
  }, 600_000);
});
