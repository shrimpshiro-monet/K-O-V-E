import { createHash, randomBytes, randomInt } from "node:crypto";
import { copyFileSync, createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  isColorGradeType,
  measureEditDensity,
  type EditPlan,
} from "@kove-advanced/creation-schema";
import { reviewEditPlan } from "../director/plan-review";
import {
  PINNED_SAMPLING,
  REPO_ROOT,
  resolveEvalLLMConfig,
  runBaseline,
  type BaselineSummary,
  type CaseArtifacts,
} from "./baseline";
import {
  corpusAssets,
  loadCorpus,
  missingAssets,
  resolveCorpusFile,
  type EvalProject,
  type EvalPrompt,
} from "./corpus";

export type Arm = "A" | "B";

export interface ArmConfig {
  /** Commit (or worktree checkout) that produced this arm's code. */
  readonly gitCommit: string;
  /** Path to the worktree, recorded for reproducibility (never a credential). */
  readonly worktree: string;
  /** Optional diff sha for an uncommitted candidate arm. */
  readonly diffSha?: string;
}

export interface ExperimentConfig {
  readonly experimentId: string;
  readonly corpusPath: string;
  readonly corpusRoot: string;
  readonly outputDir: string;
  readonly caseIds: readonly string[];
  readonly promptIds: readonly string[];
  /** Extra prompt applied to every selected case; kept separate from the corpus prompts. */
  readonly extraPrompts: readonly EvalPrompt[];
  readonly runsPerCombo: number;
  readonly arms: Readonly<Record<Arm, ArmConfig>>;
}

export const DEFAULT_EXPERIMENT: ExperimentConfig = {
  experimentId: "phase-3-1",
  corpusPath: join(REPO_ROOT, "evaluation-files", "projects.json"),
  corpusRoot: join(REPO_ROOT, "evaluation-files"),
  outputDir: join(REPO_ROOT, "evaluation-files", "experiments", "phase-3-1"),
  caseIds: ["sport-01", "game-01", "pod-01", "stream-01", "multi-03"],
  promptIds: ["detailed", "vague", "genre"],
  extraPrompts: [
    { id: "cinematic-look", type: "detailed", text: "Give this edit a cinematic look." },
    { id: "cinematic-grade", type: "detailed", text: "Apply a cinematic color grade with cool shadows and warm highlights." },
  ],
  runsPerCombo: 3,
  arms: {
    A: { gitCommit: "", worktree: "" },
    B: { gitCommit: "", worktree: "" },
  },
};

/** Select the experiment's cases and add the cinematic-look variation. */
export function buildExperimentCorpus(
  corpus: readonly EvalProject[],
  config: ExperimentConfig,
): EvalProject[] {
  return config.caseIds.map((caseId) => {
    const project = corpus.find((entry) => entry.id === caseId);
    if (!project) throw new Error(`Experiment case missing from corpus: ${caseId}`);
    const prompts = [
      ...config.promptIds.map((suffix) => {
        const prompt = project.prompts.find((candidate) =>
          candidate.id === suffix || candidate.id.endsWith(`-${suffix}`));
        if (!prompt) throw new Error(`Prompt missing: ${caseId}/${suffix}`);
        return prompt;
      }),
      ...config.extraPrompts,
    ];
    const ids = prompts.map((prompt) => prompt.id);
    if (new Set(ids).size !== ids.length) throw new Error(`Duplicate prompt id in ${caseId}`);
    return { ...project, prompts };
  });
}

/** Hard gate: run nothing until every referenced asset exists. */
export function validateExperiment(config: ExperimentConfig): string[] {
  const issues: string[] = [];
  if (!existsSync(config.corpusPath)) issues.push(`Missing corpus: ${config.corpusPath}`);
  if (config.caseIds.length === 0) issues.push("No cases selected");
  if (config.runsPerCombo < 1) issues.push("runsPerCombo must be >= 1");
  for (const arm of ["A", "B"] as const) {
    if (!config.arms[arm].gitCommit) issues.push(`Arm ${arm} has no pinned gitCommit`);
  }
  if (issues.length > 0) return issues;

  try {
    const corpus = buildExperimentCorpus(loadCorpus(config.corpusPath), config);
    issues.push(...missingAssets(corpus, config.corpusRoot));
  } catch (error) {
    issues.push(error instanceof Error ? error.message : String(error));
  }
  return issues;
}

/** Streaming SHA-256 so multi-hundred-MB corpus media never loads into memory. */
async function sha256File(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

/** Local asset gate: the five cases' media/music/reference must match recorded hashes. */
export async function validateAssetHashes(config: ExperimentConfig): Promise<string[]> {
  const recordedPath = join(config.outputDir, "asset-hashes.json");
  if (!existsSync(recordedPath)) return [`Missing asset hash ledger: ${recordedPath}`];
  const recorded = JSON.parse(readFileSync(recordedPath, "utf8")) as Record<string, readonly { path: string; sha256: string }[]>;
  const issues: string[] = [];
  for (const caseId of config.caseIds) {
    const expected = recorded[caseId] ?? [];
    if (expected.length === 0) issues.push(`No recorded asset hashes for ${caseId}`);
    for (const asset of expected) {
      const file = resolveCorpusFile(config.corpusRoot, asset.path);
      if (!existsSync(file)) {
        issues.push(`Missing asset ${caseId}: ${asset.path}`);
        continue;
      }
      if ((await sha256File(file)) !== asset.sha256) {
        issues.push(`Asset hash mismatch ${caseId}: ${asset.path}`);
      }
    }
  }
  return issues;
}

function identity(config: ExperimentConfig, arm: Arm, corpus: readonly EvalProject[]): Record<string, unknown> {
  const { provider, model } = providerInfo();
  return {
    gitCommit: config.arms[arm].gitCommit,
    model,
    provider,
    promptSet: corpus.flatMap((entry) => entry.prompts.map((prompt) => `${entry.id}/${prompt.id}`)).sort(),
    corpusHash: createHash("sha256").update(JSON.stringify(corpus)).digest("hex"),
    runsPerCombo: config.runsPerCombo,
    sampling: PINNED_SAMPLING,
  };
}

/** Resume must not mix commits, models, prompts, corpora or sampling configs. */
export function checkResumeIdentity(
  config: ExperimentConfig,
  arm: Arm,
  corpus: readonly EvalProject[],
): void {
  const file = join(armDir(config, arm), "campaign.json");
  if (!existsSync(file)) return;
  const prior = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  const expected = identity(config, arm, corpus);
  for (const [key, value] of Object.entries(expected)) {
    if (JSON.stringify(prior[key]) !== JSON.stringify(value)) {
      throw new Error(
        `Refusing to resume arm ${arm}: ${key} changed. Archive ${file} and the arm's baseline report before starting a new campaign.`,
      );
    }
  }
}

function providerInfo(): { provider: string; model: string } {
  const config = resolveEvalLLMConfig();
  if (!config) return { provider: "injected-client", model: "unknown" };
  return { provider: config.kind, model: config.config.model };
}

function armDir(config: ExperimentConfig, arm: Arm): string {
  return join(config.outputDir, `arm-${arm.toLowerCase()}`);
}

function runFileName(caseId: string, promptId: string, run: number): string {
  const safe = (value: string): string => value.replace(/[^A-Za-z0-9._-]+/g, "_");
  return `${safe(caseId)}--${safe(promptId)}--run${run}.json`;
}

export interface RunRecord {
  readonly experiment_id: string;
  readonly arm: Arm;
  readonly git_commit: string;
  readonly run: number;
  readonly case_id: string;
  readonly prompt_id: string;
  readonly provider: string;
  readonly model: string;
  readonly sampling_config: typeof PINNED_SAMPLING;
  readonly first_pass_plan: EditPlan | null;
  readonly final_plan: EditPlan | null;
  readonly first_pass_style_score: number;
  readonly final_style_score: number;
  readonly density_metrics: ReturnType<typeof measureEditDensity> | null;
  readonly revision_triggered: boolean;
  readonly revision_reason: readonly string[];
  readonly effect_count: number;
  readonly grade_effect_count: number;
  readonly camera_move_ratio: number;
  readonly text_count: number;
  readonly sfx_count: number;
  readonly materialization_result: { ok: boolean; gate: boolean; toolCode: string | null };
  readonly export_result: unknown | null;
  readonly render_file: string | null;
  readonly review_file?: string | null;
  readonly review_sha256?: string | null;
  readonly review_probe?: unknown;
}

function planCounts(plan: EditPlan | null): Pick<RunRecord, "effect_count" | "grade_effect_count" | "camera_move_ratio" | "text_count" | "sfx_count"> {
  if (!plan) {
    return { effect_count: 0, grade_effect_count: 0, camera_move_ratio: 0, text_count: 0, sfx_count: 0 };
  }
  const effects = [
    ...plan.effects.map((effect) => effect.type),
    ...plan.segments.flatMap((segment) => [
      ...segment.effects,
      ...(segment.effectSpecs ?? []).map((spec) => spec.type),
    ]),
  ];
  const moving = plan.segments.filter((segment) => (segment.cameraMoves?.length ?? 0) > 0).length;
  return {
    effect_count: effects.length,
    grade_effect_count: effects.filter((type) => isColorGradeType(type)).length,
    camera_move_ratio: plan.segments.length > 0 ? moving / plan.segments.length : 0,
    text_count: plan.textElements.length,
    sfx_count: plan.audioDecisions.filter((decision) => decision.type === "sfx").length,
  };
}

// Evaluation-side grade-intent check. Kept in the harness so A and B run the
// identical measurement code regardless of their creative review signatures.
const GRADE_REQUEST = /\b(?:color[- ]?grad(?:e|ing)|cinematic (?:color|grade)|grade (?:this|it|the footage)|black and white|monochrome)\b/i;

function harnessStyleScore(plan: EditPlan, promptText: string): number {
  const base = reviewEditPlan(plan).score;
  const hasGrade = plan.effects.some((effect) => isColorGradeType(effect.type))
    || plan.segments.some((segment) =>
      segment.effects.some((type) => isColorGradeType(type))
      || (segment.effectSpecs ?? []).some((spec) => isColorGradeType(spec.type)));
  return GRADE_REQUEST.test(promptText) && !hasGrade ? Math.min(base, 0.5) : base;
}

/** Build one run's evidence record. Style scores are diagnostics, not gates. */
export function makeRunRecord(
  config: ExperimentConfig,
  arm: Arm,
  artifacts: CaseArtifacts,
  promptText: string,
): RunRecord {
  const { provider, model } = providerInfo();
  const [caseId, promptId] = artifacts.caseId.split("/");
  return {
    experiment_id: config.experimentId,
    arm,
    git_commit: config.arms[arm].gitCommit,
    run: artifacts.run,
    case_id: caseId ?? "",
    prompt_id: promptId ?? "",
    provider,
    model,
    sampling_config: PINNED_SAMPLING,
    first_pass_plan: artifacts.firstPassPlan,
    final_plan: artifacts.finalPlan,
    first_pass_style_score: artifacts.firstPassPlan ? harnessStyleScore(artifacts.firstPassPlan, promptText) : 0,
    final_style_score: artifacts.finalPlan ? harnessStyleScore(artifacts.finalPlan, promptText) : 0,
    density_metrics: artifacts.finalPlan
      ? measureEditDensity(artifacts.finalPlan)
      : artifacts.firstPassPlan
        ? measureEditDensity(artifacts.firstPassPlan)
        : null,
    revision_triggered: artifacts.revisionApplied,
    revision_reason: artifacts.revisionReasons,
    ...planCounts(artifacts.finalPlan),
    materialization_result: {
      ok: artifacts.toolOk,
      gate: artifacts.materializes,
      toolCode: artifacts.toolCode,
    },
    export_result: null,
    render_file: null,
  };
}

/** Run one arm with the existing pinned baseline runner (resumable). */
export async function runArm(
  config: ExperimentConfig,
  arm: Arm,
  corpus: readonly EvalProject[],
  onRecord?: (record: RunRecord) => void,
): Promise<BaselineSummary> {
  const armPath = armDir(config, arm);
  mkdirSync(join(armPath, "runs"), { recursive: true });
  mkdirSync(join(armPath, "renders"), { recursive: true });
  mkdirSync(join(armPath, "plans"), { recursive: true });
  const hashIssues = await validateAssetHashes(config);
  if (hashIssues.length > 0) {
    throw new Error(`Asset hash gate failed:\n${hashIssues.join("\n")}`);
  }
  checkResumeIdentity(config, arm, corpus);
  writeFileSync(
    join(armPath, "campaign.json"),
    `${JSON.stringify(identity(config, arm, corpus), null, 2)}\n`,
    "utf8",
  );
  const byPrompt = new Map(corpus.flatMap((entry) => entry.prompts.map((prompt) => [`${entry.id}/${prompt.id}`, prompt.text])));

  return runBaseline({
    corpus,
    root: config.corpusRoot,
    runsPerCombo: config.runsPerCombo,
    reportPath: join(armPath, "baseline.json"),
    planCopyDir: join(armPath, "plans"),
    resume: true,
    onCaseArtifacts: (artifacts) => {
      const record = makeRunRecord(config, arm, artifacts, byPrompt.get(artifacts.caseId) ?? "");
      writeFileSync(
        join(armPath, "runs", runFileName(record.case_id, record.prompt_id, artifacts.run)),
        `${JSON.stringify(record, null, 2)}\n`,
        "utf8",
      );
      onRecord?.(record);
    },
  });
}

function readRecords(config: ExperimentConfig, arm: Arm): RunRecord[] {
  const dir = join(armDir(config, arm), "runs");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => JSON.parse(readFileSync(join(dir, name), "utf8")) as RunRecord);
}

/** Paired metrics only — no creative ranking. Human ratings live in the blind sheet. */
export function buildComparisonReport(config: ExperimentConfig): Record<string, unknown> {
  const a = readRecords(config, "A");
  const b = readRecords(config, "B");
  const pairKey = (record: RunRecord): string => `${record.case_id}/${record.prompt_id}|${record.run}`;
  const byA = new Map(a.map((record) => [pairKey(record), record]));
  const pairs = b.flatMap((candidate) => {
    const match = byA.get(pairKey(candidate));
    return match ? [{ A: match, B: candidate }] : [];
  });
  const mean = (values: readonly number[]): number =>
    values.length > 0 ? Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 1000) / 1000 : 0;
  return {
    experiment_id: config.experimentId,
    note: "Diagnostics only. Structural metrics and style scores are not human preference.",
    pairs: pairs.map((pair) => ({
      case_id: pair.B.case_id,
      prompt_id: pair.B.prompt_id,
      run: pair.B.run,
      A: {
        first_style: pair.A.first_pass_style_score,
        final_style: pair.A.final_style_score,
        effects: pair.A.effect_count,
        grade_effects: pair.A.grade_effect_count,
        revision: pair.A.revision_triggered,
        revision_reason: pair.A.revision_reason,
      },
      B: {
        first_style: pair.B.first_pass_style_score,
        final_style: pair.B.final_style_score,
        effects: pair.B.effect_count,
        grade_effects: pair.B.grade_effect_count,
        revision: pair.B.revision_triggered,
        revision_reason: pair.B.revision_reason,
      },
    })),
    means: {
      A: {
        first_style: mean(pairs.map((pair) => pair.A.first_pass_style_score)),
        effects: mean(pairs.map((pair) => pair.A.effect_count)),
        revision_rate: mean(pairs.map((pair) => Number(pair.A.revision_triggered))),
      },
      B: {
        first_style: mean(pairs.map((pair) => pair.B.first_pass_style_score)),
        effects: mean(pairs.map((pair) => pair.B.effect_count)),
        revision_rate: mean(pairs.map((pair) => Number(pair.B.revision_triggered))),
      },
    },
    unpaired: { A: a.length, B: b.length, pairs: pairs.length },
  };
}

const DIMENSIONS = [
  "story",
  "rhythm",
  "visual_consistency",
  "motion_effects",
  "typography",
  "sound",
  "overall_publishability",
] as const;

interface BlindEntry {
  readonly video_id: string;
  readonly arm: Arm;
  readonly case_id: string;
  readonly prompt_id: string;
  readonly run: number;
  readonly render_file: string;
}

function armPairKey(record: RunRecord): string {
  return `${record.case_id}/${record.prompt_id}|${record.run}`;
}

/**
 * Anonymized review package. IDs are cryptographically random, assigned once
 * per campaign, and stored only in the separate unblind key. A/B order is
 * reshuffled per pair, and videos are copied to opaque filenames so no arm
 * name leaks through a path.
 */
export function buildBlindReview(config: ExperimentConfig): {
  html: string;
  csv: string;
  mapping: readonly BlindEntry[];
} {
  const reviewDir = join(config.outputDir, "blind-review");
  const mediaDir = join(reviewDir, "media");
  mkdirSync(mediaDir, { recursive: true });
  const keyPath = join(reviewDir, "unblind-key.json");
  const mapping: BlindEntry[] = existsSync(keyPath)
    ? JSON.parse(readFileSync(keyPath, "utf8")) as BlindEntry[]
    : [];
  const byKey = new Map(mapping.map((entry) =>
    [`${entry.arm}|${entry.case_id}|${entry.prompt_id}|${entry.run}`, entry]));
  const used = new Set(mapping.map((entry) => entry.video_id));
  const claim = (record: RunRecord): string => {
    const key = `${record.arm}|${record.case_id}|${record.prompt_id}|${record.run}`;
    const existing = byKey.get(key);
    if (existing) return existing.video_id;
    let id: string;
    do { id = `V-${randomBytes(4).toString("hex").toUpperCase()}`; } while (used.has(id));
    used.add(id);
    const file = record.review_file ?? record.render_file;
    if (!file) throw new Error(`Run ${key} has no rendered file`);
    const entry: BlindEntry = {
      video_id: id,
      arm: record.arm,
      case_id: record.case_id,
      prompt_id: record.prompt_id,
      run: record.run,
      render_file: file,
    };
    mapping.push(entry);
    byKey.set(key, entry);
    return id;
  };

  const a = readRecords(config, "A");
  const b = readRecords(config, "B");
  const byA = new Map(a.map((record) => [armPairKey(record), record]));
  const pairs = b.flatMap((candidate) => {
    const match = byA.get(armPairKey(candidate));
    return match ? [{ A: match, B: candidate }] : [];
  });
  const ordered = pairs.flatMap((pair) => randomInt(2) === 0 ? [pair.A, pair.B] : [pair.B, pair.A]);

  const sections: string[] = [];
  const ids: string[] = [];
  for (const record of ordered) {
    // Prefer the metadata-free copy; older records without one fall back to
    // the original export.
    const file = record.review_file ?? record.render_file;
    if (!file || !existsSync(file)) continue;
    const id = claim(record);
    copyFileSync(file, join(mediaDir, `${id}.mp4`));
    ids.push(id);
    const questions = DIMENSIONS.map((dimension) =>
      `<fieldset><legend>${dimension.replace(/_/g, " ")}</legend>` +
      [1, 2, 3, 4, 5].map((score) =>
        `<label><input type="radio" name="${id}-${dimension}" value="${score}"> ${score}</label>`,
      ).join(" ") + "</fieldset>",
    ).join("\n");
    sections.push(
      `<section><h2>${id}</h2><p>Anonymous export</p><video src="media/${id}.mp4" controls preload="metadata"></video>${questions}</section>`,
    );
  }
  const choices = ids.map((id) => `<option value="${id}">${id}</option>`).join("");
  const html = `<!doctype html>
<html lang="en"><meta charset="utf-8"><title>${config.experimentId} blind review</title>
<style>body{font:15px system-ui;max-width:60rem;margin:2rem auto}fieldset{border:0;margin:.5rem 0}video{width:480px;margin:1rem 2rem 1rem 0}section{border-top:1px solid #ccc;padding:1rem 0}button{padding:.6rem 1rem}textarea{display:block;width:100%}</style>
<h1>Blind edit review — ${config.experimentId}</h1>
<p>Score each anonymous export 1–5 on every dimension, then say which you would publish. Do not infer which system made it. Export your answers as JSON.</p>
<label>Reviewer id <input id="participant"></label>
<div id="videos">${sections.join("\n") || "<p>No rendered exports yet.</p>"}</div>
<label>Which edit would you publish? <select id="publish-choice"><option value="">—</option>${choices}<option value="both">Both equally good</option><option value="neither">Neither</option><option value="undecided">Cannot decide</option></select></label>
<label>Why <textarea id="why"></textarea></label>
<script>
const ids = ${JSON.stringify(ids)};
const dims = ${JSON.stringify(DIMENSIONS)};
function collect(){return {participant_id:document.querySelector('#participant').value||'anonymous',ratings:ids.map(id=>{const out={video_id:id};dims.forEach(d=>{const el=document.querySelector('input[name="'+id+'-'+d+'"]:checked');out[d]=el?Number(el.value):null});return out}),preferred_video:document.querySelector('#publish-choice')?.value||'',why:document.querySelector('#why')?.value||''}}
function download(){const blob=new Blob([JSON.stringify(collect(),null,2)],{type:'application/json'});const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='blind-ratings.json';a.click()}
</script>
<button onclick="download()">Download ratings</button>
`;
  // Persist immediately: IDs are assigned once per campaign, not per render.
  writeFileSync(keyPath, `${JSON.stringify(mapping, null, 2)}\n`, "utf8");
  const csv = `participant_id,preferred_video,why,video_id,${DIMENSIONS.join(",")}\n`;
  return { html, csv, mapping };
}

export function writeComparisonReport(config: ExperimentConfig): Record<string, unknown> {
  const report = buildComparisonReport(config);
  writeFileSync(join(config.outputDir, "comparison-report.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");
  return report;
}

export function writeBlindReview(config: ExperimentConfig): void {
  const reviewDir = join(config.outputDir, "blind-review");
  mkdirSync(reviewDir, { recursive: true });
  const { html, csv, mapping } = buildBlindReview(config);
  writeFileSync(join(reviewDir, "review-sheet.html"), html, "utf8");
  writeFileSync(join(reviewDir, "ratings-template.csv"), csv, "utf8");
  writeFileSync(join(reviewDir, "unblind-key.json"), `${JSON.stringify(mapping, null, 2)}\n`, "utf8");
}

export function writeManifest(config: ExperimentConfig): void {
  mkdirSync(config.outputDir, { recursive: true });
  const { provider, model } = providerInfo();
  const manifest = {
    experiment_id: config.experimentId,
    generated_at: new Date().toISOString(),
    corpus: config.corpusPath,
    corpus_root: config.corpusRoot,
    cases: config.caseIds,
    prompts: [...config.promptIds, ...config.extraPrompts.map((prompt) => prompt.id)],
    runs_per_combo: config.runsPerCombo,
    sampling_config: PINNED_SAMPLING,
    provider,
    model,
    arms: config.arms,
    credentials_in_report: false,
  };
  writeFileSync(join(config.outputDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
}

export function loadRunRecord(path: string): RunRecord {
  return JSON.parse(readFileSync(path, "utf8")) as RunRecord;
}

export function corpusPaths(config: ExperimentConfig): readonly string[] {
  const corpus = loadCorpus(config.corpusPath);
  return buildExperimentCorpus(corpus, config).flatMap(corpusAssets).map((asset) =>
    resolveCorpusFile(config.corpusRoot, asset),
  );
}

export function recordPath(config: ExperimentConfig, arm: Arm, caseId: string, promptId: string, run: number): string {
  return join(armDir(config, arm), "runs", runFileName(caseId, promptId, run));
}
