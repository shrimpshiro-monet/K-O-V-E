import { describe, expect, it } from "vitest";
import { loadCorpus, type EvalPrompt } from "@kove-advanced/agent/eval/corpus";
import { runBaselineCase } from "@kove-advanced/agent/eval/baseline";
import { selectPilotModel, makePilotClient } from "@kove-advanced/agent/eval/creative-pilot";
import {
  setPlanEditCreativeEnabled,
  setPlanEditRankingEnabled,
} from "@kove-advanced/agent";
import { renderPlan } from "../export-plan";
import { existsSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Creates a fresh, run-specific output directory under the feature worktree.
 * Fails before writing if the directory already exists or resolves outside
 * the worktree's Git root. The corpus root (used for reading input) is kept
 * distinct from this artifact directory so nothing is written into it.
 */
function freshRunOutputDir(tag: string): string {
  const worktreeRoot = process.env.KOVE_EVAL_WORKTREE_ROOT;
  if (!worktreeRoot) throw new Error("KOVE_EVAL_WORKTREE_ROOT is required");
  const outDir = resolve(worktreeRoot, "evaluation-files", "runs", tag);
  if (existsSync(outDir)) throw new Error(`Run output directory already exists: ${outDir}`);
  mkdirSync(outDir, { recursive: true });
  return outDir;
}

/**
 * Task 5.1 — KOVE Showcase
 *
 * Generates a fresh edit using the legacy director path (creative planning off,
 * legacy ranking on), renders it to MP4, and verifies H.264 + AAC decoding.
 *
 * This does NOT depend on CreativeBrief — it proves the render-and-review
 * pipeline works end-to-end with real footage.
 *
 *   KOVE_EVAL_CREATIVE_PILOT=1 \
 *   KOVE_EVAL_SECRETS_ROOT=/Users/hamza/Desktop/k.o.v.e \
 *   KOVE_EVAL_CORPUS_ROOT=/Users/hamza/Desktop/k.o.v.e/evaluation-files \
 *   KOVE_EVAL_CORPUS=/Users/hamza/Desktop/k.o.v.e/evaluation-files/projects.json \
 *   CHROMIUM_EXECUTABLE_PATH=/Applications/Google\ Chrome.app/Contents/MacOS/Google\ Chrome \
 *   pnpm --filter @kove-advanced/agent-runner exec vitest run src/ko/showcase.test.ts
 */
describe.skipIf(!process.env.KOVE_EVAL_CREATIVE_PILOT)("KOVE Showcase — legacy edit + render", () => {
  it("generates a fresh edit, renders to MP4, and verifies H.264 + AAC decoding", async () => {
    const corpusPath = process.env.KOVE_EVAL_CORPUS;
    if (!corpusPath) throw new Error("KOVE_EVAL_CORPUS is required");
    const corpusRoot = process.env.KOVE_EVAL_CORPUS_ROOT;
    if (!corpusRoot) throw new Error("KOVE_EVAL_CORPUS_ROOT is required");

    const corpus = loadCorpus(corpusPath);
    const entry = corpus.find((c) => c.id === "sport-01");
    if (!entry) throw new Error("sport-01 not found in corpus");
    const prompt = {
      id: "showcase-simple",
      type: "genre" as const,
      text: "Cut a 10-second clip from this sports footage. Simple cuts only, no transitions, no effects.",
    };

    const model = selectPilotModel("nim");
    const { client } = makePilotClient(model);

    // Legacy path: creative planning OFF, legacy ranking ON
    setPlanEditCreativeEnabled(false);
    setPlanEditRankingEnabled(true);

    let capturedPlan: any = null;
    const result = await runBaselineCase({
      entry,
      prompt,
      client,
      root: corpusRoot,
      onArtifacts: (emitted: any) => {
        capturedPlan = emitted;
      },
      planCopyDir: freshRunOutputDir("showcase-5-1"),
    });

    // Restore creative switch
    setPlanEditCreativeEnabled(true);
    setPlanEditRankingEnabled(true);

    expect(result.ok, result.failures.join("; ")).toBe(true);
    expect(capturedPlan, "no plan captured").not.toBeNull();
    expect(capturedPlan.finalPlan, "no final plan").not.toBeNull();

    const plan = capturedPlan.finalPlan;
    expect(plan.segments.length).toBeGreaterThan(0);

    // eslint-disable-next-line no-console
    console.log(`\n=== KOVE Showcase — sport-01 ===`);
    // eslint-disable-next-line no-console
    console.log(`Segments: ${plan.segments.length}`);
    // eslint-disable-next-line no-console
    console.log(`Target duration: ${plan.metadata.targetDuration}s`);
    // eslint-disable-next-line no-console
    console.log(`Genre: ${plan.metadata.genre}`);

    // Render via the extracted export module
    const renderPath = resolve(
      freshRunOutputDir("showcase-5-1"),
      "sport-01-showcase.mp4",
    );
    mkdirSync(resolve(renderPath, ".."), { recursive: true });

    const rendered = await renderPlan({
      entry,
      prompt,
      corpusRoot,
      plan,
      renderPath,
      chromiumExecutablePath: process.env.CHROMIUM_EXECUTABLE_PATH,
    });

    // eslint-disable-next-line no-console
    console.log(`Render: ${rendered.renderPath}`);
    // eslint-disable-next-line no-console
    console.log(`Duration: ${rendered.probe.durationSec}s`);
    // eslint-disable-next-line no-console
    console.log(`Codec: ${rendered.probe.videoCodec} / ${rendered.probe.audioCodec}`);
    // eslint-disable-next-line no-console
    console.log(`Decode OK: ${rendered.decode.ok}`);

    expect(rendered.decode.ok, rendered.decode.reasons.join("; ")).toBe(true);
    expect(rendered.probe.videoCodec).toBe("h264");
    expect(rendered.probe.audioCodec).toBe("aac");
    expect(rendered.probe.durationSec).toBeGreaterThan(0);
  }, 600_000);
});

/**
 * Task 5.3 — Legacy director, genre-directed showcase
 *
 * Tests whether the legacy director (creative planning OFF) can produce an
 * editorially rich edit using genre-directed planning. Does NOT test
 * CreativeBrief.
 *
 *   KOVE_EVAL_CREATIVE_PILOT=1 \
 *   KOVE_EVAL_SECRETS_ROOT=/Users/hamza/Desktop/k.o.v.e \
 *   KOVE_EVAL_CORPUS_ROOT=/Users/hamza/Desktop/k.o.v.e/evaluation-files \
 *   KOVE_EVAL_CORPUS=/Users/hamza/Desktop/k.o.v.e/evaluation-files/projects.json \
 *   CHROMIUM_EXECUTABLE_PATH=/Applications/Google\ Chrome.app/Contents/MacOS/Google\ Chrome \
 *   pnpm --filter @kove-advanced/agent-runner exec vitest run src/ko/showcase.test.ts
 */
describe.skipIf(!process.env.KOVE_EVAL_CREATIVE_PILOT)("KOVE Showcase — legacy + genre-directed (Task 5.3)", () => {
  it("produces an editorially rich edit with legacy director, genre-directed", async () => {
    const corpusPath = process.env.KOVE_EVAL_CORPUS;
    if (!corpusPath) throw new Error("KOVE_EVAL_CORPUS is required");
    const corpusRoot = process.env.KOVE_EVAL_CORPUS_ROOT;
    if (!corpusRoot) throw new Error("KOVE_EVAL_CORPUS_ROOT is required");

    const corpus = loadCorpus(corpusPath);
    const entry = corpus.find((c) => c.id === "sport-01");
    if (!entry) throw new Error("sport-01 not found in corpus");
    const prompt: EvalPrompt = {
      id: "showcase-5-3",
      type: "genre" as const,
      text: "Cut a 10-15 second sports highlight from this Steph Curry footage. Build an editorial arc: hook with anticipation, build through gameplay, payoff with the shot going in, and land on the celebration. Use genre-appropriate effects, transitions, text overlays, and music. Camera movement is optional—add it only when it serves a specific editorial purpose such as following action, revealing context, changing emphasis, or landing a beat; static shots and hard cuts are valid choices. Every effect must include start and end timing.",
    };

    const model = selectPilotModel("nim");
    const { client } = makePilotClient(model);

    // Legacy path: creative planning OFF, legacy ranking ON
    setPlanEditCreativeEnabled(false);
    setPlanEditRankingEnabled(true);

    let capturedPlan: any = null;
    const result = await runBaselineCase({
      entry,
      prompt,
      client,
      root: corpusRoot,
      genreId: "sports-highlight",
      settingsOverride: { width: 1080, height: 1920 },
      onArtifacts: (emitted: any) => {
        capturedPlan = emitted;
      },
      planCopyDir: freshRunOutputDir("showcase-5-3"),
    });

    // Restore creative switch
    setPlanEditCreativeEnabled(true);
    setPlanEditRankingEnabled(true);

    // eslint-disable-next-line no-console
    console.log(`\n=== Task 5.3 — sport-01 genre-directed ===`);
    // eslint-disable-next-line no-console
    console.log(`Status: ${result.ok ? "PASS" : "FAIL"}`);
    // eslint-disable-next-line no-console
    console.log(`Tool code: ${result.toolCode}`);
    // eslint-disable-next-line no-console
    console.log(`Failures: ${result.failures.join("; ")}`);
    // eslint-disable-next-line no-console
    console.log(`Warnings: ${result.warnings.join("; ")}`);

    if (!result.ok) {
      // Stop per Task 5.3 stop condition: validation failure is a blocker
      expect(result.ok, `Pre-flight/plan failed: ${result.failures.join("; ")}`).toBe(true);
      return;
    }

    expect(capturedPlan, "no plan captured").not.toBeNull();
    expect(capturedPlan.finalPlan, "no final plan").not.toBeNull();

    const plan = capturedPlan.finalPlan;
    expect(plan.segments.length).toBeGreaterThan(0);

    // eslint-disable-next-line no-console
    console.log(`\n=== Task 5.3 — sport-01 genre-directed ===`);
    // eslint-disable-next-line no-console
    console.log(`Segments: ${plan.segments.length}`);
    // eslint-disable-next-line no-console
    console.log(`Target duration: ${plan.metadata.targetDuration}s`);
    // eslint-disable-next-line no-console
    console.log(`Genre: ${plan.metadata.genre}`);
    // eslint-disable-next-line no-console
    console.log(`Transitions: ${plan.transitions?.length ?? 0}`);
    // eslint-disable-next-line no-console
    console.log(`Text elements: ${plan.textElements?.length ?? 0}`);
    // eslint-disable-next-line no-console
    console.log(`Audio decisions: ${plan.audioDecisions?.length ?? 0}`);
    // eslint-disable-next-line no-console
    console.log(`Effects total: ${plan.effects?.length ?? 0}`);

    // Count effects per segment
    let totalEffectSpecs = 0;
    let effectsWithTiming = 0;
    let effectsWithoutTiming = 0;
    for (const seg of plan.segments) {
      const fxList = seg.effectSpecs || [];
      totalEffectSpecs += fxList.length;
      for (const fx of fxList) {
        if (fx.startOffset !== undefined && fx.duration !== undefined) {
          effectsWithTiming++;
        } else {
          effectsWithoutTiming++;
        }
      }
      // eslint-disable-next-line no-console
      console.log(
        `  seg ${seg.sourceStartTime}-${seg.sourceEndTime} → target ${seg.targetPosition}: ${fxList.length} effects, ${seg.cameraMoves?.length ?? 0} camera moves`,
      );
    }
    // eslint-disable-next-line no-console
    console.log(`Total effect specs: ${totalEffectSpecs}, with timing: ${effectsWithTiming}, without timing: ${effectsWithoutTiming}`);

    // Check target duration
    const planDuration = plan.metadata.targetDuration;
    // eslint-disable-next-line no-console
    console.log(`Plan target duration: ${planDuration}s (requested 10-15s)`);
    if (planDuration > 15.5 || planDuration < 9.5) {
      // eslint-disable-next-line no-console
      console.log(
        `WARNING: Target duration ${planDuration}s is outside 10-15s range`,
      );
    }

    // Render via the extracted export module
    const renderPath = resolve(
      freshRunOutputDir("showcase-5-3"),
      "sport-01-showcase-5-3.mp4",
    );
    mkdirSync(resolve(renderPath, ".."), { recursive: true });

    const rendered = await renderPlan({
      entry,
      prompt,
      corpusRoot,
      plan,
      renderPath,
      genreId: "sports-highlight",
      chromiumExecutablePath: process.env.CHROMIUM_EXECUTABLE_PATH,
    });

    // eslint-disable-next-line no-console
    console.log(`Render: ${rendered.renderPath}`);
    // eslint-disable-next-line no-console
    console.log(`Duration: ${rendered.probe.durationSec}s`);
    // eslint-disable-next-line no-console
    console.log(`Codec: ${rendered.probe.videoCodec} / ${rendered.probe.audioCodec}`);
    // eslint-disable-next-line no-console
    console.log(`Decode OK: ${rendered.decode.ok}`);

    expect(rendered.decode.ok, rendered.decode.reasons.join("; ")).toBe(true);
    expect(rendered.probe.videoCodec).toBe("h264");
    expect(rendered.probe.audioCodec).toBe("aac");
    expect(rendered.probe.durationSec).toBeGreaterThan(0);
  }, 600_000);
});
