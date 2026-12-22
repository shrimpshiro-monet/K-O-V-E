import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { EditPlan } from "@kove-advanced/creation-schema";
import type { CreativeDecision } from "../director/creative-planning";
import type { LLMClient, LLMSend } from "../llm";
import { makeClientFromSend, withRetry } from "../llm";
import { loadGroqConfig, loadNvidiaNimConfig } from "../providers/dev-vars";
import { makeOpenAiCompatSend } from "../providers/openai-compat";
import { setPlanEditCreativeEnabled, setPlanEditRankingEnabled } from "../registry";
import {
  CORPUS_DIR,
  PINNED_SAMPLING,
  REPO_ROOT,
  buildBaselineProject,
  pinnedSend,
  runBaselineCase,
  type BaselineCaseResult,
  type CaseArtifacts,
  type SamplingPinning,
} from "./baseline";
import type { EvalProject, EvalPrompt } from "./corpus";
import { loadCorpus } from "./corpus";
import { sampleFootageAnalysis, writeFootageAnalysis, type FootageAnalysis } from "./frames";

/**
 * Task 4A paired feasibility runner. Evaluation-only: it flips the existing
 * creative switch between arms and writes records under
 * evaluation-files/experiments/creative-pilot-1/.
 */

export const PILOT_EXPERIMENT = "creative-pilot-1";
export const PILOT_ABLATION_FIELD = "intent.emotionalTrajectory";

export type PilotArm = "A" | "B" | "C";

export interface PilotCaseSpec {
  readonly projectId: string;
  readonly category: string;
  readonly promptId: string;
  readonly genreId: string;
}

/** Fixed before the first live call; see PREREGISTRATION-4A.md. */
export const PILOT_CASES: readonly PilotCaseSpec[] = [
  { projectId: "sport-01", category: "sport", promptId: "sport-01-genre", genreId: "sports-highlight" },
  { projectId: "pod-01", category: "speech", promptId: "pod-01-genre", genreId: "podcast-clip" },
  { projectId: "multi-03", category: "multi", promptId: "multi-03-genre", genreId: "highlight-reel" },
];

export interface PilotModel {
  readonly provider: "nvidia-nim" | "groq";
  readonly model: string;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly sampling: SamplingPinning;
}

export interface ArmIdentity {
  readonly experiment: string;
  readonly caseId: string;
  readonly category: string;
  readonly promptId: string;
  readonly promptText: string;
  readonly genreId: string;
  readonly arm: PilotArm;
  readonly provider: string;
  readonly model: string;
  readonly sampling: SamplingPinning;
  readonly analysisHash: string;
}

export interface AblationRecord {
  readonly field: string;
  readonly status: "applied" | "not-applicable" | "not-run";
  readonly reason?: string;
}

export interface ArmRecord {
  readonly schemaVersion: 1;
  readonly experiment: string;
  readonly identityHash: string;
  readonly caseId: string;
  readonly category: string;
  readonly promptId: string;
  readonly promptText: string;
  readonly genreId: string;
  readonly arm: PilotArm;
  readonly provider: string;
  readonly model: string;
  readonly sampling: SamplingPinning;
  readonly analysisHash: string;
  readonly startedAt: string;
  readonly durationMs: number;
  readonly status: "completed" | "failed" | "not-run";
  readonly toolOk: boolean;
  readonly toolCode: string | null;
  readonly gates: BaselineCaseResult["gates"] | null;
  readonly gateResults: BaselineCaseResult["gateResults"] | null;
  readonly failures: readonly string[];
  readonly warnings: readonly string[];
  readonly transportAttempts: number;
  readonly creativeDecision: CreativeDecision | null;
  readonly firstPassPlan: EditPlan | null;
  readonly finalPlan: EditPlan | null;
  readonly ablation: AblationRecord | null;
}

interface PilotAnalysis {
  readonly spec: PilotCaseSpec;
  readonly entry: EvalProject;
  readonly prompt: EvalPrompt;
  readonly analysis: FootageAnalysis;
}

interface StageResult {
  readonly manifestPath: string;
  readonly records: readonly ArmRecord[];
}

class PreflightFailure extends Error {
  constructor(
    message: string,
    readonly record: ArmRecord,
  ) {
    super(message);
    this.name = "PreflightFailure";
  }
}

function sha256(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function pilotEnabled(): boolean {
  return process.env.KOVE_EVAL_CREATIVE_PILOT === "1";
}

/** Credentials may live in the main checkout while this runs in a worktree. */
export function pilotSecretsRoot(): string {
  return process.env.KOVE_EVAL_SECRETS_ROOT || REPO_ROOT;
}

export function selectPilotModel(
  provider: "nim" | "groq" = (process.env.KOVE_EVAL_CREATIVE_PILOT_MODEL as "nim" | "groq") || "nim",
  repoRoot: string = pilotSecretsRoot(),
): PilotModel {
  if (provider === "groq") {
    const config = loadGroqConfig(repoRoot);
    if (!config) throw new Error("GROQ_API_KEY is missing; cannot run the creative pilot on Groq.");
    return {
      provider: "groq",
      model: process.env.GROQ_MODEL || "qwen/qwen3.8-27b",
      baseUrl: config.baseUrl,
      apiKey: config.apiKey,
      sampling: PINNED_SAMPLING,
    };
  }
  const config = loadNvidiaNimConfig(repoRoot);
  if (!config) {
    throw new Error("NVIDIA_NIM_API_KEY is missing; cannot run the creative pilot on NVIDIA NIM.");
  }
  return {
    provider: "nvidia-nim",
    model: config.model,
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    sampling: PINNED_SAMPLING,
  };
}

export function makePilotClient(model: PilotModel): { client: LLMClient; attempts: () => number } {
  let attempts = 0;
  const transport = makeOpenAiCompatSend({
    label: model.provider,
    baseUrl: model.baseUrl,
    apiKey: model.apiKey,
    model: model.model,
    // NIM's reasoning model can take several minutes per plan call; a cap
    // below that makes withRetry restart a call that was already progressing.
    timeoutMs: 600_000,
  });
  const counted: LLMSend = async (body) => {
    attempts += 1;
    return transport(body);
  };
  const send = withRetry(pinnedSend(counted, model.sampling), { retries: 2 });
  return {
    client: makeClientFromSend({
      provider: "openai",
      model: model.model,
      maxTokens: 8192,
      send,
    }),
    attempts: () => attempts,
  };
}

function identityFor(options: {
  spec: PilotCaseSpec;
  prompt: EvalPrompt;
  arm: PilotArm;
  model: PilotModel;
  analysisHash: string;
}): ArmIdentity {
  return {
    experiment: PILOT_EXPERIMENT,
    caseId: options.spec.projectId,
    category: options.spec.category,
    promptId: options.prompt.id,
    promptText: options.prompt.text,
    genreId: options.spec.genreId,
    arm: options.arm,
    provider: options.model.provider,
    model: options.model.model,
    sampling: options.model.sampling,
    analysisHash: options.analysisHash,
  };
}

function recordPath(runDir: string, caseId: string, arm: PilotArm): string {
  return resolve(runDir, `${caseId}-${arm}.json`);
}

function readRecord(path: string): ArmRecord | null {
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf8")) as ArmRecord;
}

function writeRecord(path: string, record: ArmRecord): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`, "utf8");
}

function baseRecord(options: {
  identity: ArmIdentity;
  identityHash: string;
  status: ArmRecord["status"];
  startedAt: string;
  durationMs: number;
  result?: BaselineCaseResult;
  artifacts?: CaseArtifacts | null;
  decision?: CreativeDecision | null;
  transportAttempts: number;
  ablation?: AblationRecord | null;
}): ArmRecord {
  return {
    schemaVersion: 1,
    experiment: PILOT_EXPERIMENT,
    identityHash: options.identityHash,
    caseId: options.identity.caseId,
    category: options.identity.category,
    promptId: options.identity.promptId,
    promptText: options.identity.promptText,
    genreId: options.identity.genreId,
    arm: options.identity.arm,
    provider: options.identity.provider,
    model: options.identity.model,
    sampling: options.identity.sampling,
    analysisHash: options.identity.analysisHash,
    startedAt: options.startedAt,
    durationMs: options.durationMs,
    status: options.status,
    toolOk: options.result ? options.result.toolCode === null : false,
    toolCode: options.result?.toolCode ?? null,
    gates: options.result?.gates ?? null,
    gateResults: options.result?.gateResults ?? null,
    failures: options.result?.failures ?? [],
    warnings: options.result?.warnings ?? [],
    transportAttempts: options.transportAttempts,
    creativeDecision: options.decision ?? null,
    firstPassPlan: options.artifacts?.firstPassPlan ?? null,
    finalPlan: options.artifacts?.finalPlan ?? null,
    ablation: options.ablation ?? null,
  };
}

async function runArm(options: {
  readonly spec: PilotCaseSpec;
  readonly entry: EvalProject;
  readonly prompt: EvalPrompt;
  readonly analysis: FootageAnalysis;
  readonly model: PilotModel;
  readonly arm: PilotArm;
  readonly runDir: string;
  readonly planCopyDir: string;
  readonly corpusRoot: string;
  readonly decision?: CreativeDecision;
}): Promise<ArmRecord> {
  const identity = identityFor({
    spec: options.spec,
    prompt: options.prompt,
    arm: options.arm,
    model: options.model,
    analysisHash: options.analysis.analysisHash,
  });
  const identityHash = sha256(identity);
  const outputPath = recordPath(options.runDir, options.spec.projectId, options.arm);
  const existing = readRecord(outputPath);
  if (existing) {
    if (existing.identityHash !== identityHash) {
      throw new Error(
        `Refusing to resume ${options.spec.projectId}/${options.arm}: record identity does not match the current model, prompt, or analysis.`,
      );
    }
    return existing;
  }

  if (options.arm === "C" && !options.decision) {
    const startedAt = new Date().toISOString();
    const record = baseRecord({
      identity,
      identityHash,
      status: "not-run",
      startedAt,
      durationMs: 0,
      decision: null,
      transportAttempts: 0,
      ablation: {
        field: PILOT_ABLATION_FIELD,
        status: "not-applicable",
        reason: "B produced no validated creative decision.",
      },
    });
    writeRecord(outputPath, record);
    return record;
  }

  const startedAt = new Date().toISOString();
  const started = Date.now();
  const { client, attempts } = makePilotClient(options.model);
  const emitted: { artifacts: CaseArtifacts | null } = { artifacts: null };
  const captured: { decision: CreativeDecision | null } = { decision: null };
  let result: BaselineCaseResult | null = null;

  setPlanEditCreativeEnabled(options.arm !== "A");
  setPlanEditRankingEnabled(true);
  try {
    result = await runBaselineCase({
      entry: options.entry,
      prompt: options.prompt,
      client,
      root: options.corpusRoot,
      analysis: {
        segmentMap: options.analysis.segmentMap,
        frameCount: options.analysis.images.length,
        images: options.analysis.images,
      },
      genreId: options.spec.genreId,
      ...(options.arm === "C" && options.decision
        ? {
            creativeDecisionOverride: options.decision,
            creativeBriefOverrides: { [PILOT_ABLATION_FIELD]: [] },
          }
        : {}),
      onArtifacts: (artifacts) => {
        emitted.artifacts = artifacts;
      },
      onCreativeDecision: (decision) => {
        captured.decision = decision;
      },
      planCopyDir: options.planCopyDir,
    });
  } finally {
    setPlanEditCreativeEnabled(true);
    setPlanEditRankingEnabled(true);
  }

  const decision = captured.decision ?? emitted.artifacts?.creativeDecision ?? null;
  const record = baseRecord({
    identity,
    identityHash,
    status: result.ok ? "completed" : "failed",
    startedAt,
    durationMs: Date.now() - started,
    result,
    artifacts: emitted.artifacts,
    decision,
    transportAttempts: attempts(),
    ablation:
      options.arm === "C"
        ? {
            field: PILOT_ABLATION_FIELD,
            status:
              decision && decision.brief.intent.emotionalTrajectory.length === 0
                ? "not-applicable"
                : "applied",
          }
        : null,
  });
  writeRecord(outputPath, record);
  return record;
}

function loadPilotInputs(outputRoot: string, corpusRoot: string): PilotAnalysis[] {
  const corpusPath = process.env.KOVE_EVAL_CORPUS || resolve(corpusRoot, "projects.json");
  const corpus = loadCorpus(corpusPath);
  return PILOT_CASES.map((spec) => {
    const entry = corpus.find((candidate) => candidate.id === spec.projectId);
    if (!entry) throw new Error(`Pilot fixture "${spec.projectId}" is missing from ${corpusPath}`);
    const prompt = entry.prompts.find((candidate) => candidate.id === spec.promptId);
    if (!prompt) throw new Error(`Pilot prompt "${spec.promptId}" is missing from ${corpusPath}`);
    const built = buildBaselineProject(entry, corpusRoot);
    const outputDir = resolve(outputRoot, "analysis", spec.projectId);
    const analysis = sampleFootageAnalysis({
      project: built.project,
      corpusRoot,
      outputDir,
      category: spec.category,
    });
    writeFootageAnalysis(analysis, outputDir);
    return { spec, entry, prompt, analysis };
  });
}

function writeManifest(options: {
  outputRoot: string;
  model: PilotModel;
  inputs: readonly PilotAnalysis[];
}): string {
  const manifestPath = resolve(options.outputRoot, "manifest.json");
  const manifest = {
    schemaVersion: 1,
    experiment: PILOT_EXPERIMENT,
    createdAt: new Date().toISOString(),
    commit: process.env.KOVE_EVAL_COMMIT || null,
    corpusRoot: process.env.KOVE_EVAL_CORPUS_ROOT || CORPUS_DIR,
    director: {
      provider: options.model.provider,
      model: options.model.model,
      sampling: options.model.sampling,
    },
    arms: ["A", "B", "C"],
    ablation: PILOT_ABLATION_FIELD,
    cases: options.inputs.map(({ spec, entry, prompt, analysis }) => ({
      caseId: spec.projectId,
      category: spec.category,
      promptId: prompt.id,
      promptText: prompt.text,
      genreId: spec.genreId,
      media: entry.media,
      music: entry.music,
      reference: entry.reference,
      analysisHash: analysis.analysisHash,
      frameHashes: analysis.frameHashes,
      segmentCounts: analysis.segmentMap.videos.map((video) => ({
        videoId: video.videoId,
        segments: video.segments.length,
      })),
    })),
  };
  if (existsSync(manifestPath)) {
    const existing = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      director?: { provider?: string; model?: string };
      cases?: readonly { caseId?: string; analysisHash?: string }[];
    };
    if (
      existing.director?.provider !== manifest.director.provider ||
      existing.director?.model !== manifest.director.model
    ) {
      throw new Error("Existing manifest uses a different director model; archive it before restarting.");
    }
    const byId = new Map((existing.cases ?? []).map((entry) => [entry.caseId, entry.analysisHash]));
    for (const entry of manifest.cases) {
      if (byId.get(entry.caseId) !== entry.analysisHash) {
        throw new Error("Existing manifest analysis hash does not match; archive it before restarting.");
      }
    }
    return manifestPath;
  }
  mkdirSync(options.outputRoot, { recursive: true });
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return manifestPath;
}

function archivePreflight(outputRoot: string, provider: string): void {
  const archive = resolve(outputRoot, "preflight", provider);
  mkdirSync(archive, { recursive: true });
  const runs = resolve(outputRoot, "runs");
  if (existsSync(runs)) renameSync(runs, resolve(archive, "runs"));
  const manifest = resolve(outputRoot, "manifest.json");
  if (existsSync(manifest)) renameSync(manifest, resolve(archive, "manifest.json"));
}

async function runStage(options: {
  readonly corpusRoot: string;
  readonly outputRoot: string;
  readonly model: PilotModel;
  readonly inputs: readonly PilotAnalysis[];
}): Promise<StageResult> {
  const manifestPath = writeManifest({
    outputRoot: options.outputRoot,
    model: options.model,
    inputs: options.inputs,
  });
  const runDir = resolve(options.outputRoot, "runs");
  mkdirSync(runDir, { recursive: true });
  const records: ArmRecord[] = [];

  for (const input of options.inputs) {
    const a = await runArm({
      ...input,
      model: options.model,
      arm: "A",
      runDir,
      corpusRoot: options.corpusRoot,
      planCopyDir: resolve(options.outputRoot, "plans", input.spec.projectId),
    });
    records.push(a);
    const usablePlan =
      a.toolOk &&
      a.finalPlan !== null &&
      a.gates?.planValidates === true &&
      a.gates?.materializes === true;
    if (input.spec.projectId === "sport-01" && !usablePlan) {
      archivePreflight(options.outputRoot, options.model.provider);
      throw new PreflightFailure(
        `Preflight failed on sport-01/A (${a.toolCode ?? "no valid plan"}). The stage was archived under preflight/.`,
        a,
      );
    }

    const b = await runArm({
      ...input,
      model: options.model,
      arm: "B",
      runDir,
      corpusRoot: options.corpusRoot,
      planCopyDir: resolve(options.outputRoot, "plans", input.spec.projectId),
    });
    records.push(b);

    const trajectory = b.creativeDecision?.brief.intent.emotionalTrajectory ?? [];
    const c = await runArm({
      ...input,
      model: options.model,
      arm: "C",
      runDir,
      corpusRoot: options.corpusRoot,
      planCopyDir: resolve(options.outputRoot, "plans", input.spec.projectId),
      ...(trajectory.length > 0 && b.creativeDecision ? { decision: b.creativeDecision } : {}),
    });
    records.push(c);
  }

  return { manifestPath, records };
}

/**
 * Runs the bounded 4A stage. The NIM director is tried first; a preflight
 * capability failure archives that stage and restarts once on the approved
 * Groq fallback. No model is mixed within a stage.
 */
export async function runCreativePilot(options?: {
  readonly corpusRoot?: string;
  readonly outputRoot?: string;
}): Promise<StageResult & { readonly provider: string }> {
  const corpusRoot = options?.corpusRoot
    ?? process.env.KOVE_EVAL_CORPUS_ROOT
    ?? CORPUS_DIR;
  const outputRoot = options?.outputRoot
    ?? process.env.KOVE_EVAL_CREATIVE_PILOT_OUT
    ?? resolve(corpusRoot, "experiments", PILOT_EXPERIMENT);
  const provider = (process.env.KOVE_EVAL_CREATIVE_PILOT_MODEL as "nim" | "groq") || "nim";
  const inputs = loadPilotInputs(outputRoot, corpusRoot);
  const model = selectPilotModel(provider, pilotSecretsRoot());

  try {
    const result = await runStage({ corpusRoot, outputRoot, model, inputs });
    return { ...result, provider: model.provider };
  } catch (error) {
    if (!(error instanceof PreflightFailure) || provider !== "nim") throw error;
    const fallback = selectPilotModel("groq", pilotSecretsRoot());
    const result = await runStage({ corpusRoot, outputRoot, model: fallback, inputs });
    return { ...result, provider: fallback.provider };
  }
}
