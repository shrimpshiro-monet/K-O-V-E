import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { EditPlan } from "@kove-advanced/creation-schema";
import { REPO_ROOT, type CaseArtifacts } from "./baseline";
import { loadCorpus } from "./corpus";
import {
  DEFAULT_EXPERIMENT,
  buildBlindReview,
  buildComparisonReport,
  buildExperimentCorpus,
  checkResumeIdentity,
  makeRunRecord,
  recordPath,
  runArm,
  validateAssetHashes,
  validateExperiment,
  writeBlindReview,
  writeComparisonReport,
  writeManifest,
  type ExperimentConfig,
  type RunRecord,
} from "./phase-3-1-ab";
import type { EvalProject } from "./corpus";

const tempRoots: string[] = [];
function tempConfig(): ExperimentConfig {
  const dir = mkdtempSync(join(tmpdir(), "kove-phase31-"));
  tempRoots.push(dir);
  return {
    ...DEFAULT_EXPERIMENT,
    corpusPath: join(REPO_ROOT, "evaluation-files", "projects.json"),
    corpusRoot: join(REPO_ROOT, "evaluation-files"),
    outputDir: dir,
    runsPerCombo: 1,
    arms: { A: { gitCommit: "aaaaaaa", worktree: "arm-a" }, B: { gitCommit: "bbbbbbb", worktree: "arm-b" } },
  };
}
afterAll(() => {
  for (const dir of tempRoots) {
    // Temporary fixtures only; no repo files are touched by offline tests.
    try { execFileSync("rm", ["-rf", dir]); } catch { /* best effort */ }
  }
});

const basePlan: EditPlan = {
  segments: [
    { sourceVideoId: "video-1", sourceStartTime: 0, sourceEndTime: 2, targetPosition: 0, effects: [], rationale: "hook" },
  ],
  textElements: [],
  effects: [],
  transitions: [],
  audioDecisions: [],
  metadata: { targetDuration: 2, targetPlatform: "social", genre: "test", pacing: "fast", rationale: "fixture" },
};

function artifacts(overrides: Partial<CaseArtifacts> = {}): CaseArtifacts {
  return {
    caseId: "sport-01/detailed",
    run: 0,
    firstPassPlan: basePlan,
    finalPlan: basePlan,
    revisionApplied: false,
    revisionReasons: [],
    toolOk: true,
    toolCode: null,
    materializes: true,
    ...overrides,
  };
}

describe("phase 3.1 A/B fixture layer (offline)", () => {
  it("selects the five cases and adds the cinematic-look variation", () => {
    const config = tempConfig();
    const corpus = buildExperimentCorpus(loadCorpus(config.corpusPath), config);
    expect(corpus.map((entry) => entry.id)).toEqual(config.caseIds);
    for (const entry of corpus) {
      expect(entry.prompts.map((prompt) => prompt.id)).toEqual([
        `${entry.id}-detailed`, `${entry.id}-vague`, `${entry.id}-genre`,
        "cinematic-look", "cinematic-grade",
      ]);
      expect(entry.prompts[3]?.text).toBe("Give this edit a cinematic look.");
      expect(entry.prompts[4]?.text).toBe(
        "Apply a cinematic color grade with cool shadows and warm highlights.",
      );
    }
  });

  it("matches the recorded hashes of all five cases' assets", async () => {
    const config = tempConfig();
    copyFileSync(
      join(REPO_ROOT, "evaluation-files", "experiments", "phase-3-1", "asset-hashes.json"),
      join(config.outputDir, "asset-hashes.json"),
    );
    expect(await validateAssetHashes(config)).toEqual([]);
  });

  it("validates assets before any run and pins both arms", () => {
    expect(validateExperiment(tempConfig())).toEqual([]);
    const broken = tempConfig();
    expect(validateExperiment({ ...broken, caseIds: ["does-not-exist"] })).toContain(
      "Experiment case missing from corpus: does-not-exist",
    );
    expect(validateExperiment({ ...broken, arms: { A: { gitCommit: "", worktree: "" }, B: broken.arms.B } }))
      .toContain("Arm A has no pinned gitCommit");
  });

  it("refuses to resume when the arm identity changed", () => {
    const config = tempConfig();
    const corpus = buildExperimentCorpus(loadCorpus(config.corpusPath), config);
    mkdirSync(join(config.outputDir, "arm-a"), { recursive: true });
    writeFileSync(join(config.outputDir, "arm-a", "campaign.json"), JSON.stringify({ gitCommit: "old-commit" }));
    expect(() => checkResumeIdentity(config, "A", corpus)).toThrow(/gitCommit changed/);
  });

  it("keeps both plans and detects a missing requested grade", () => {
    const config = tempConfig();
    // Broad creative intent: no explicit grade requirement is inferred.
    const broad = makeRunRecord(config, "B", artifacts(), "Give this edit a cinematic look.");
    expect(broad.first_pass_style_score).toBe(1);

    const graded = makeRunRecord(config, "B", artifacts(),
      "Apply a cinematic color grade with cool shadows and warm highlights.");
    expect(graded.first_pass_plan).toEqual(basePlan);
    expect(graded.final_plan).toEqual(basePlan);
    expect(graded.first_pass_style_score).toBeLessThanOrEqual(0.5);
    expect(graded.sampling_config).toEqual({ temperature: 0, seed: 1234 });

    const gradedPlan: EditPlan = {
      ...basePlan,
      effects: [{ type: "colorGrade", params: { contrast: 1.1 }, rationale: "look" }],
    };
    const withGrade = makeRunRecord(config, "B", artifacts({
      firstPassPlan: gradedPlan,
      finalPlan: gradedPlan,
    }), "Apply a cinematic color grade with cool shadows and warm highlights.");
    expect(withGrade.first_pass_style_score).toBe(1);
    expect(withGrade.grade_effect_count).toBe(1);
  });

  it("pairs arms and builds an anonymized blind package", () => {
    const config = tempConfig();
    const promptId = "sport-01-detailed";
    const aPath = recordPath(config, "A", "sport-01", promptId, 0);
    mkdirSync(join(aPath, ".."), { recursive: true });
    writeFileSync(aPath, `${JSON.stringify(makeRunRecord(config, "A", artifacts({ caseId: `sport-01/${promptId}` }), "test prompt"), null, 2)}\n`);
    const bRecord: RunRecord = makeRunRecord(config, "B", artifacts({
      caseId: `sport-01/${promptId}`, revisionApplied: true, revisionReasons: ["cutStyle mismatch"],
    }), "test prompt");
    const fakeRender = join(config.outputDir, "arm-b", "renders", "clip.mp4");
    mkdirSync(join(fakeRender, ".."), { recursive: true });
    writeFileSync(fakeRender, "not a real mp4");
    const bPath = recordPath(config, "B", "sport-01", promptId, 0);
    mkdirSync(join(bPath, ".."), { recursive: true });
    writeFileSync(bPath, `${JSON.stringify({ ...bRecord, render_file: fakeRender }, null, 2)}\n`);

    const report = buildComparisonReport(config);
    expect(report.pairs).toHaveLength(1);
    expect(report.unpaired).toMatchObject({ A: 1, B: 1, pairs: 1 });

    const blind = buildBlindReview(config);
    expect(blind.html).toContain("V-");
    expect(blind.html).not.toContain('"arm": "B"');
    expect(blind.mapping).toEqual([expect.objectContaining({ arm: "B", case_id: "sport-01" })]);
    expect(blind.csv).toContain("overall_publishability");
    expect(blind.html).not.toContain("arm-a");
    expect(blind.html).not.toContain("arm-b");

    writeBlindReview(config);
    const again = buildBlindReview(config);
    expect(again.mapping.map((entry) => entry.video_id)).toEqual(blind.mapping.map((entry) => entry.video_id));
    writeManifest(config);
    expect(validateExperiment(config)).toEqual([]);
  });
});

// Live runs are opt-in and use the repo's existing KOVE_EVAL_* credentials.
// Run one arm per worktree, then generate the report/blind package from the
// finished run records. No credentials are written to any artifact.
const LIVE = process.env.KOVE_EVAL_PHASE31 === "1";
function liveConfig(): ExperimentConfig {
  const commit = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const aCommit = process.env.KOVE_EVAL_PHASE31_A_COMMIT ?? commit;
  const bCommit = process.env.KOVE_EVAL_PHASE31_B_COMMIT ?? commit;
  const corpusRoot = process.env.KOVE_EVAL_CORPUS_ROOT ?? DEFAULT_EXPERIMENT.corpusRoot;
  return {
    ...DEFAULT_EXPERIMENT,
    corpusRoot,
    corpusPath: join(corpusRoot, "projects.json"),
    outputDir: process.env.KOVE_EVAL_PHASE31_OUT ?? DEFAULT_EXPERIMENT.outputDir,
    arms: {
      A: { gitCommit: aCommit, worktree: process.env.KOVE_EVAL_PHASE31_A_WORKTREE ?? "" },
      B: { gitCommit: bCommit, worktree: process.env.KOVE_EVAL_PHASE31_B_WORKTREE ?? "" },
    },
    caseIds: process.env.KOVE_EVAL_PHASE31_CASES?.split(",").filter(Boolean) ?? DEFAULT_EXPERIMENT.caseIds,
    runsPerCombo: Number(process.env.KOVE_EVAL_RUNS ?? 3),
  };
}

/** Smoke selector: same frozen settings, one case/prompt instead of the full grid. */
function liveCorpus(config: ExperimentConfig): EvalProject[] {
  const corpus = buildExperimentCorpus(loadCorpus(config.corpusPath), config);
  const only = process.env.KOVE_EVAL_PHASE31_PROMPT_IDS?.split(",").filter(Boolean);
  if (!only) return corpus;
  return corpus
    .map((entry) => ({ ...entry, prompts: entry.prompts.filter((prompt) => only.includes(prompt.id)) }))
    .filter((entry) => entry.prompts.length > 0);
}

describe.skipIf(!LIVE)("phase 3.1 A/B live arm", () => {
  it("runs the selected arm with pinned sampling and saves first/final plans", async () => {
    const arm = process.env.KOVE_EVAL_PHASE31_ARM === "A" ? "A" : "B";
    const config = liveConfig();
    const issues = validateExperiment(config);
    if (issues.length > 0) throw new Error(`Experiment asset gate failed:\n${issues.join("\n")}`);
    writeManifest(config);
    const corpus = liveCorpus(config);
    const summary = await runArm(config, arm, corpus);
    expect(summary.results.length).toBeGreaterThan(0);
  }, 1_800_000);
});

const FINALIZE = process.env.KOVE_EVAL_PHASE31_FINALIZE === "1";
describe.skipIf(!FINALIZE)("phase 3.1 A/B finalize", () => {
  it("writes the paired report and anonymized blind package", () => {
    const config = liveConfig();
    const report = writeComparisonReport(config);
    writeBlindReview(config);
    expect(report).toHaveProperty("pairs");
  });
});
