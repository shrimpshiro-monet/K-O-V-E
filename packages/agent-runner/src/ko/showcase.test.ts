import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { loadCorpus, missingAssets, type EvalPrompt } from "@kove-advanced/agent/eval/corpus";
import { runBaselineCase, resolveRunOutputDir, assertOutputPathAllowed } from "@kove-advanced/agent/eval/baseline";
import { selectPilotModel, makePilotClient } from "@kove-advanced/agent/eval/creative-pilot";
import {
  setPlanEditCreativeEnabled,
  setPlanEditRankingEnabled,
} from "@kove-advanced/agent";
import { renderPlan, harnessExportSettings } from "../export-plan";
import { replayPlan } from "../wow-eval";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import type { EditPlan } from "@kove-advanced/creation-schema";

/**
 * Creates the single run directory for a showcase run and derives both the
 * plan-copy and the render path from it, so every plan, render, report and
 * review artifact lands inside one unique, isolated directory.
 *
 * Uses the shared output-isolation helpers: the directory is canonicalized
 * and verified after creation, symlink escapes into the main checkout are
 * rejected, and a second call for the same run throws instead of creating
 * (or writing into) a second directory.
 *
 * Requires KOVE_EVAL_MAIN_ROOT to point at the main checkout root; the
 * worktree's parent directory is NOT a valid fallback for a nested worktree.
 */
function showcaseRun(tag: string, renderName: string): { planCopyDir: string; renderPath: string } {
  const mainRoot = process.env.KOVE_EVAL_MAIN_ROOT;
  if (!mainRoot) {
    throw new Error(
      'KOVE_EVAL_MAIN_ROOT is required (the main checkout root, e.g. /Users/hamza/Desktop/k.o.v.e)',
    );
  }
  const canonicalMain = existsSync(mainRoot) ? realpathSync(mainRoot) : mainRoot;
  if (!existsSync(resolve(canonicalMain, ".git")) || !existsSync(resolve(canonicalMain, "evaluation-files"))) {
    throw new Error(`KOVE_EVAL_MAIN_ROOT is not a main checkout root: ${canonicalMain}`);
  }
  // Canonicalize once so every isolation check compares the same form.
  process.env.KOVE_EVAL_MAIN_ROOT = canonicalMain;

  const runDir = resolveRunOutputDir(tag, "run0");
  const renderPath = resolve(runDir, renderName);
  assertOutputPathAllowed(renderPath, runDir);
  return { planCopyDir: runDir, renderPath };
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
 *   KOVE_EVAL_WORKTREE_ROOT=/Users/hamza/Desktop/k.o.v.e/.worktrees/monet-creative-phase-one \
 *   KOVE_EVAL_MAIN_ROOT=/Users/hamza/Desktop/k.o.v.e \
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

    // One run directory, created once, shared by the plan copy and the render.
    const { planCopyDir, renderPath } = showcaseRun("showcase-5-1", "sport-01-showcase.mp4");
    // eslint-disable-next-line no-console
    console.log(`\n[showcase-5-1] run dir: ${planCopyDir} — planning (live model)…`);

    // Legacy path: creative planning OFF, legacy ranking ON
    setPlanEditCreativeEnabled(false);
    setPlanEditRankingEnabled(true);

    let capturedPlan: any = null;
    let result!: Awaited<ReturnType<typeof runBaselineCase>>;
    try {
      result = await runBaselineCase({
        entry,
        prompt,
        client,
        root: corpusRoot,
        onArtifacts: (emitted: any) => {
          capturedPlan = emitted;
        },
        planCopyDir,
        planOutputDir: resolve(planCopyDir, "plans"),
      });
    } finally {
      // Restore the process-wide flags whatever happens above.
      setPlanEditCreativeEnabled(true);
      setPlanEditRankingEnabled(true);
    }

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

    // Render via the extracted export module, into the same run directory.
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

    expect(rendered.renderPath.startsWith(`${planCopyDir}${sep}`)).toBe(true);
    expect(rendered.decode.ok, rendered.decode.reasons.join("; ")).toBe(true);
    expect(rendered.probe.videoCodec).toBe("h264");
    expect(rendered.probe.audioCodec).toBe("aac");
    expect(rendered.probe.durationSec).toBeGreaterThan(0);
  }, 1800_000);
});

/**
 * Task 5.3 — Legacy director, genre-directed showcase
 *
 * Tests whether the legacy director (creative planning OFF) can produce an
 * editorially rich edit using genre-directed planning. Does NOT test
 * CreativeBrief.
 *
 *   KOVE_EVAL_CREATIVE_PILOT=1 \
 *   KOVE_EVAL_WORKTREE_ROOT=/Users/hamza/Desktop/k.o.v.e/.worktrees/monet-creative-phase-one \
 *   KOVE_EVAL_MAIN_ROOT=/Users/hamza/Desktop/k.o.v.e \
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

    // Vertical 9:16 output: set once here, then preserved through
    // runBaselineCase → renderPlan → replayPlan → buildBaselineProject → export.
    const settingsOverride = { width: 1080, height: 1920 };

    // One run directory, created once, shared by the plan copy and the render.
    const { planCopyDir, renderPath } = showcaseRun("showcase-5-3", "sport-01-showcase-5-3.mp4");
    // eslint-disable-next-line no-console
    console.log(`\n[showcase-5-3] run dir: ${planCopyDir} — planning (live model)…`);

    // Legacy path: creative planning OFF, legacy ranking ON
    setPlanEditCreativeEnabled(false);
    setPlanEditRankingEnabled(true);

    let capturedPlan: any = null;
    let result!: Awaited<ReturnType<typeof runBaselineCase>>;
    try {
      result = await runBaselineCase({
        entry,
        prompt,
        client,
        root: corpusRoot,
        genreId: "sports-highlight",
        settingsOverride,
        onArtifacts: (emitted: any) => {
          capturedPlan = emitted;
        },
        planCopyDir,
        planOutputDir: resolve(planCopyDir, "plans"),
      });
    } finally {
      // Restore the process-wide flags whatever happens above.
      setPlanEditCreativeEnabled(true);
      setPlanEditRankingEnabled(true);
    }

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

    // Render via the extracted export module, into the same run directory,
    // preserving the vertical project settings through the replay path.
    const rendered = await renderPlan({
      entry,
      prompt,
      corpusRoot,
      plan,
      renderPath,
      genreId: "sports-highlight",
      settingsOverride,
      chromiumExecutablePath: process.env.CHROMIUM_EXECUTABLE_PATH,
    });

    // eslint-disable-next-line no-console
    console.log(`Render: ${rendered.renderPath}`);
    // eslint-disable-next-line no-console
    console.log(`Duration: ${rendered.probe.durationSec}s`);
    // eslint-disable-next-line no-console
    console.log(`Codec: ${rendered.probe.videoCodec} / ${rendered.probe.audioCodec}`);
    // eslint-disable-next-line no-console
    console.log(`Dimensions: ${rendered.probe.width}x${rendered.probe.height}`);
    // eslint-disable-next-line no-console
    console.log(`Decode OK: ${rendered.decode.ok}`);

    expect(rendered.renderPath.startsWith(`${planCopyDir}${sep}`)).toBe(true);
    expect(rendered.decode.ok, rendered.decode.reasons.join("; ")).toBe(true);
    expect(rendered.probe.videoCodec).toBe("h264");
    expect(rendered.probe.audioCodec).toBe("aac");
    expect(rendered.probe.durationSec).toBeGreaterThan(0);
    // The actual exported MP4 must be vertical, not just the project settings.
    expect(rendered.probe.width, "exported MP4 width").toBe(1080);
    expect(rendered.probe.height, "exported MP4 height").toBe(1920);
  }, 1800_000);
});

// ---------------------------------------------------------------------------
// Deterministic coverage — no provider calls, no renders.
// ---------------------------------------------------------------------------

describe("showcase run isolation", () => {
  let tempWorktree: string;
  let tempMain: string;
  let savedWorktreeRoot: string | undefined;
  let savedMainRoot: string | undefined;

  beforeEach(() => {
    savedWorktreeRoot = process.env.KOVE_EVAL_WORKTREE_ROOT;
    savedMainRoot = process.env.KOVE_EVAL_MAIN_ROOT;
    tempWorktree = mkdtempSync(join(tmpdir(), "kove-showcase-wt-"));
    mkdirSync(resolve(tempWorktree, ".git"), { recursive: true });
    tempMain = mkdtempSync(join(tmpdir(), "kove-showcase-main-"));
    mkdirSync(resolve(tempMain, ".git"), { recursive: true });
    mkdirSync(resolve(tempMain, "evaluation-files"), { recursive: true });
    process.env.KOVE_EVAL_WORKTREE_ROOT = tempWorktree;
    process.env.KOVE_EVAL_MAIN_ROOT = tempMain;
  });

  afterEach(() => {
    if (savedWorktreeRoot === undefined) delete process.env.KOVE_EVAL_WORKTREE_ROOT;
    else process.env.KOVE_EVAL_WORKTREE_ROOT = savedWorktreeRoot;
    if (savedMainRoot === undefined) delete process.env.KOVE_EVAL_MAIN_ROOT;
    else process.env.KOVE_EVAL_MAIN_ROOT = savedMainRoot;
    rmSync(tempWorktree, { recursive: true, force: true });
    rmSync(tempMain, { recursive: true, force: true });
  });

  it("creates the run directory exactly once and reuses it for plan copy and render", () => {
    const { planCopyDir, renderPath } = showcaseRun("showcase-5-1", "sport-01-showcase.mp4");

    expect(planCopyDir).toContain(`${sep}runs${sep}showcase-5-1${sep}run0`);
    expect(dirname(renderPath)).toBe(planCopyDir);

    // A second call for the same run must fail loudly instead of creating a
    // second directory — this is the double-invocation bug, pinned.
    expect(() => showcaseRun("showcase-5-1", "sport-01-showcase.mp4")).toThrow(/already exists/);

    const runsRoot = resolve(
      tempWorktree,
      "evaluation-files/experiments/creative-pilot-1/creative-pilot-1-v3/runs/showcase-5-1",
    );
    expect(readdirSync(runsRoot)).toEqual(["run0"]);
  });

  it("points the render path inside the isolated run directory", () => {
    const { planCopyDir, renderPath } = showcaseRun("showcase-5-3", "sport-01-showcase-5-3.mp4");

    expect(renderPath.startsWith(`${planCopyDir}${sep}`)).toBe(true);
    expect(() => assertOutputPathAllowed(renderPath, planCopyDir)).not.toThrow();
    expect(() => assertOutputPathAllowed(`${renderPath}.report.json`, planCopyDir)).not.toThrow();
    expect(() => assertOutputPathAllowed(`${renderPath}.review.mp4`, planCopyDir)).not.toThrow();
    expect(() =>
      assertOutputPathAllowed(resolve(planCopyDir, "plans", "showcase-5-3-run0.json"), planCopyDir),
    ).not.toThrow();
    // Never inside the main checkout's evaluation-files.
    expect(renderPath.startsWith(resolve(realpathSync(tempMain), "evaluation-files"))).toBe(false);
  });

  it("rejects a render path that symlinks out of the run directory", () => {
    const { planCopyDir } = showcaseRun("showcase-5-1", "sport-01-showcase.mp4");
    const outside = mkdtempSync(join(tmpdir(), "kove-showcase-out-"));
    try {
      symlinkSync(outside, resolve(planCopyDir, "escape"));
      expect(() =>
        assertOutputPathAllowed(resolve(planCopyDir, "escape", "sport-01-showcase.mp4"), planCopyDir),
      ).toThrow(/escapes run directory/);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("refuses a run directory redirected into the main checkout", () => {
    symlinkSync(
      resolve(realpathSync(tempMain), "evaluation-files"),
      resolve(tempWorktree, "evaluation-files"),
    );
    expect(() => showcaseRun("showcase-5-1", "sport-01-showcase.mp4")).toThrow(
      /main checkout evaluation-files/,
    );
    // Nothing may have been created inside the main checkout.
    expect(existsSync(resolve(tempMain, "evaluation-files", "experiments"))).toBe(false);
  });

  it("requires an explicit, valid KOVE_EVAL_MAIN_ROOT", () => {
    delete process.env.KOVE_EVAL_MAIN_ROOT;
    expect(() => showcaseRun("showcase-5-1", "sport-01-showcase.mp4")).toThrow(/KOVE_EVAL_MAIN_ROOT/);
    process.env.KOVE_EVAL_MAIN_ROOT = resolve(tempWorktree, "not-a-checkout");
    expect(() => showcaseRun("showcase-5-1", "sport-01-showcase.mp4")).toThrow(/not a main checkout root/);
  });
});

describe("Task 5.3 vertical settings survive the replay path", () => {
  // packages/agent-runner/src/ko → repository root
  const ROOT = resolve(new URL("../../../../", import.meta.url).pathname);
  const planPath = resolve(ROOT, "evaluation-files/plans/sport-01/showcase-5-3-run0.json");
  const mediaRoot = resolve(
    process.env.KOVE_EVAL_MAIN_ROOT ?? "/Users/hamza/Desktop/k.o.v.e",
    "evaluation-files",
  );

  const corpus = loadCorpus(resolve(ROOT, "evaluation-files/projects.json"));
  const entry = corpus.find((candidate) => candidate.id === "sport-01");
  // Media is gitignored; on a checkout without the footage there is nothing
  // to replay, so the proof runs only where the corpus assets exist.
  const enabled = Boolean(entry) && missingAssets([entry!], mediaRoot).length === 0 && existsSync(planPath);

  it.skipIf(!enabled)("keeps 1080x1920 through replayPlan into harnessExportSettings", async () => {
    const plan = JSON.parse(readFileSync(planPath, "utf8")) as EditPlan;
    const prompt: EvalPrompt = {
      id: "showcase-5-3",
      type: "genre",
      text: "Cut a 10-15 second sports highlight from this Steph Curry footage.",
    };

    const replayed = await replayPlan(
      entry!,
      prompt,
      mediaRoot,
      plan,
      "sports-highlight",
      { width: 1080, height: 1920 },
    );

    expect(replayed.project.settings).toMatchObject({ width: 1080, height: 1920 });
    // The export settings the render consumes are derived from that project.
    expect(harnessExportSettings(replayed.project.settings)).toMatchObject({
      width: 1080,
      height: 1920,
    });
  }, 120_000);
});
