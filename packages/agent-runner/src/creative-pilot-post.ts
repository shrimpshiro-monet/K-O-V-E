import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { CreativeDirection, EditPlan } from "@kove-advanced/creation-schema";
import type { EvalProject } from "@kove-advanced/agent/eval/corpus";
import { loadCorpus } from "@kove-advanced/agent/eval/corpus";
import type { ArmRecord } from "@kove-advanced/agent/eval/creative-pilot";
import { PILOT_CASES, PILOT_EXPERIMENT } from "@kove-advanced/agent/eval/creative-pilot";
import { compareAblation, measureAblationSignal } from "@kove-advanced/agent/eval/ablation-signals";
import { diffEditPlans, traceDirectionEvidence } from "@kove-advanced/agent/eval/plan-diff";
import { createBlindPacket, type PacketKey } from "./blind-packet";
import { judgesEnabled, runJudges, type JudgeResult } from "./creative-judges";
import { renderPlan, type RenderedPlan } from "./export-plan";

/**
 * Task 4A post stage: render every valid arm, compare actual plans, build the
 * randomized blind packet, and optionally run the supplementary vision judges.
 */

export interface RenderRecord {
  readonly caseId: string;
  readonly arm: string;
  readonly status: "rendered" | "no-plan" | "failed";
  readonly renderPath?: string;
  readonly reviewPath?: string;
  readonly decode?: { readonly ok: boolean; readonly reasons: readonly string[] };
  readonly error?: string;
}

export interface PilotPostResult {
  readonly experiment: string;
  readonly records: number;
  readonly renders: readonly RenderRecord[];
  readonly packetPath: string | null;
  readonly judge: JudgeResult | null;
  readonly diff: readonly CaseDiff[];
  readonly feasibility: Feasibility;
}

interface CaseDiff {
  readonly caseId: string;
  readonly category: string;
  readonly bVsA: ReturnType<typeof diffEditPlans> | null;
  readonly cVsB: ReturnType<typeof diffEditPlans> | null;
  readonly cVsA: ReturnType<typeof diffEditPlans> | null;
  readonly traceability: {
    readonly b: ReturnType<typeof traceDirectionEvidence> | null;
    readonly c: ReturnType<typeof traceDirectionEvidence> | null;
  };
  readonly ablation: ReturnType<typeof compareAblation> | null;
}

interface Feasibility {
  readonly ready: boolean;
  readonly reasons: readonly string[];
  readonly armsExpected: number;
  readonly armsRecorded: number;
  readonly bVsAMeaningful: boolean;
  readonly ablationStatus: "changed" | "not-applicable" | "redundant" | "not-measurable" | "missing";
  readonly aTechnicalFailures: number;
  readonly bTechnicalFailures: number;
  readonly blindPacketPresent: boolean;
}

function readArmRecords(experimentRoot: string): ArmRecord[] {
  const runDir = resolve(experimentRoot, "runs");
  if (!existsSync(runDir)) throw new Error(`No runs directory at ${runDir}`);
  return readdirSync(runDir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => JSON.parse(readFileSync(resolve(runDir, name), "utf8")) as ArmRecord);
}

function planOf(record: ArmRecord | undefined): EditPlan | null {
  return record?.finalPlan ?? record?.firstPassPlan ?? null;
}

function selectedDirection(record: ArmRecord | undefined): CreativeDirection | null {
  const decision = record?.creativeDecision;
  if (!decision) return null;
  return decision.directions.find((direction) => direction.id === decision.selectedDirectionId) ?? null;
}

function usablePlan(record: ArmRecord): boolean {
  return record.toolOk
    && planOf(record) !== null
    && record.gates?.planValidates === true
    && record.gates?.materializes === true;
}

function renderPathFor(experimentRoot: string, record: ArmRecord): string {
  return resolve(experimentRoot, "renders", record.caseId, `${record.arm}.mp4`);
}

async function renderArms(options: {
  experimentRoot: string;
  corpusRoot: string;
  corpus: readonly EvalProject[];
  records: readonly ArmRecord[];
  chromiumExecutablePath?: string;
}): Promise<RenderRecord[]> {
  const renders: RenderRecord[] = [];
  for (const record of options.records) {
    const plan = planOf(record);
    if (!plan) {
      renders.push({ caseId: record.caseId, arm: record.arm, status: "no-plan" });
      continue;
    }
    const entry = options.corpus.find((candidate) => candidate.id === record.caseId);
    if (!entry) {
      renders.push({
        caseId: record.caseId,
        arm: record.arm,
        status: "failed",
        error: `Unknown corpus entry ${record.caseId}`,
      });
      continue;
    }
    const prompt = entry.prompts.find((candidate) => candidate.id === record.promptId);
    if (!prompt) {
      renders.push({
        caseId: record.caseId,
        arm: record.arm,
        status: "failed",
        error: `Unknown prompt ${record.promptId}`,
      });
      continue;
    }
    try {
      const rendered: RenderedPlan = await renderPlan({
        entry,
        prompt,
        corpusRoot: options.corpusRoot,
        plan,
        renderPath: renderPathFor(options.experimentRoot, record),
        genreId: record.genreId,
        chromiumExecutablePath: options.chromiumExecutablePath,
      });
      renders.push({
        caseId: record.caseId,
        arm: record.arm,
        status: "rendered",
        renderPath: rendered.renderPath,
        reviewPath: rendered.reviewPath,
        decode: rendered.decode,
      });
    } catch (error) {
      renders.push({
        caseId: record.caseId,
        arm: record.arm,
        status: "failed",
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return renders;
}

function buildCaseDiffs(records: readonly ArmRecord[]): CaseDiff[] {
  return PILOT_CASES.map((spec) => {
    const arms = new Map(records.filter((record) => record.caseId === spec.projectId).map((record) => [record.arm, record]));
    const a = planOf(arms.get("A"));
    const b = planOf(arms.get("B"));
    const c = planOf(arms.get("C"));
    const bDirection = selectedDirection(arms.get("B"));
    const cDirection = selectedDirection(arms.get("C"));
    return {
      caseId: spec.projectId,
      category: spec.category,
      bVsA: a && b ? diffEditPlans(a, b) : null,
      cVsB: b && c ? diffEditPlans(b, c) : null,
      cVsA: a && c ? diffEditPlans(a, c) : null,
      traceability: {
        b: b && bDirection ? traceDirectionEvidence(b, bDirection) : null,
        c: c && cDirection ? traceDirectionEvidence(c, cDirection) : null,
      },
      ablation:
        b && c && bDirection
          ? compareAblation(
              spec.category,
              measureAblationSignal(b, bDirection, spec.category),
              measureAblationSignal(c, bDirection, spec.category),
            )
          : null,
    };
  });
}

function technicalFailure(record: ArmRecord | undefined, render: RenderRecord | undefined): boolean {
  if (!record || !usablePlan(record)) return true;
  return !render || render.status !== "rendered" || render.decode?.ok !== true;
}

function buildFeasibility(options: {
  records: readonly ArmRecord[];
  renders: readonly RenderRecord[];
  diffs: readonly CaseDiff[];
  packetPath: string | null;
}): Feasibility {
  const reasons: string[] = [];
  const expected = PILOT_CASES.length * 3;
  const recorded = options.records.length;
  if (recorded !== expected) reasons.push(`recorded ${recorded}/${expected} arms`);
  for (const record of options.records) {
    if (record.status === "failed" && record.failures.length === 0) {
      reasons.push(`${record.caseId}/${record.arm} failed without an attributable reason`);
    }
    if (record.status === "not-run" && !record.ablation?.reason) {
      reasons.push(`${record.caseId}/${record.arm} was not run without a reason`);
    }
  }

  const bVsAMeaningful = options.diffs.some((diff) => (diff.bVsA?.meaningful.length ?? 0) > 0);
  if (!bVsAMeaningful) reasons.push("B vs A produced no meaningful plan change");
  if (!options.diffs.some((diff) => (diff.traceability.b?.ratio ?? 0) > 0)) {
    reasons.push("B plans cite no traceable evidence");
  }

  const ablationStatuses = options.diffs.map((diff) => {
    const record = options.records.find((candidate) => candidate.caseId === diff.caseId && candidate.arm === "C");
    if (!record) return "missing" as const;
    if (record.status === "not-run") return "not-applicable" as const;
    return diff.ablation?.status ?? "not-measurable" as const;
  });
  if (ablationStatuses.includes("missing") || ablationStatuses.includes("not-measurable")) {
    reasons.push("the preregistered ablation signal is missing or not measurable");
  }
  if (ablationStatuses.every((status) => status === "not-applicable")) {
    reasons.push("the ablation was not applicable: B returned no non-empty trajectory");
  }

  for (const record of options.records) {
    if (usablePlan(record)) {
      const render = options.renders.find((candidate) => candidate.caseId === record.caseId && candidate.arm === record.arm);
      if (!render || render.status !== "rendered" || render.decode?.ok !== true) {
        reasons.push(`${record.caseId}/${record.arm} has a valid plan but no decodable render`);
      }
    }
  }

  const aTechnicalFailures = options.records
    .filter((record) => record.arm === "A")
    .filter((record) => technicalFailure(
      record,
      options.renders.find((render) => render.caseId === record.caseId && render.arm === record.arm),
    )).length;
  const bTechnicalFailures = options.records
    .filter((record) => record.arm === "B")
    .filter((record) => technicalFailure(
      record,
      options.renders.find((render) => render.caseId === record.caseId && render.arm === record.arm),
    )).length;
  if (bTechnicalFailures > aTechnicalFailures) {
    reasons.push(`B technical failures (${bTechnicalFailures}) exceed A (${aTechnicalFailures})`);
  }

  if (!options.packetPath) reasons.push("blind packet was not generated");
  const ablationStatus: Feasibility["ablationStatus"] = ablationStatuses.includes("missing")
    ? "missing"
    : ablationStatuses.includes("not-measurable")
      ? "not-measurable"
      : ablationStatuses.includes("changed")
        ? "changed"
        : ablationStatuses.every((status) => status === "not-applicable")
          ? "not-applicable"
          : "redundant";

  return {
    ready: reasons.length === 0,
    reasons,
    armsExpected: expected,
    armsRecorded: recorded,
    bVsAMeaningful,
    ablationStatus,
    aTechnicalFailures,
    bTechnicalFailures,
    blindPacketPresent: options.packetPath !== null,
  };
}

function writeDiffReport(experimentRoot: string, diffs: readonly CaseDiff[]): void {
  writeFileSync(resolve(experimentRoot, "diff-report.json"), `${JSON.stringify(diffs, null, 2)}\n`, "utf8");
  const lines = ["# 4A Plan Diff Report", ""];
  for (const diff of diffs) {
    lines.push(`## ${diff.caseId} (${diff.category})`, "");
    for (const [label, comparison] of [
      ["B vs A", diff.bVsA],
      ["C vs B", diff.cVsB],
      ["C vs A", diff.cVsA],
    ] as const) {
      if (!comparison) {
        lines.push(`- ${label}: unavailable`);
        continue;
      }
      lines.push(
        `- ${label}: ${comparison.meaningful.length} meaningful, ${comparison.superficial.length} superficial`,
      );
      for (const difference of comparison.meaningful.slice(0, 12)) {
        lines.push(`  - ${difference.kind}: ${difference.detail}`);
      }
    }
    lines.push(
      `- B traceability: ${diff.traceability.b ? `${(diff.traceability.b.ratio * 100).toFixed(0)}%` : "unavailable"}`,
      `- C traceability: ${diff.traceability.c ? `${(diff.traceability.c.ratio * 100).toFixed(0)}%` : "unavailable"}`,
      `- Ablation: ${diff.ablation ? `${diff.ablation.status} — ${diff.ablation.detail}` : "unavailable"}`,
      "",
    );
  }
  writeFileSync(resolve(experimentRoot, "diff-report.md"), `${lines.join("\n")}\n`, "utf8");
}

/** The evaluated code is uncommitted, so HEAD alone cannot identify it. */
function sourceState(): Record<string, unknown> | null {
  try {
    const head = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    const branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { encoding: "utf8" }).trim();
    const status = execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], { encoding: "utf8" });
    const diff = execFileSync("git", ["diff"], { encoding: "utf8" });
    return {
      head,
      branch,
      dirty: status.trim().length > 0,
      treeHash: createHash("sha256").update(diff).update(status).digest("hex"),
    };
  } catch {
    return null;
  }
}

export async function runPilotPost(options: {
  readonly experimentRoot: string;
  readonly corpusRoot: string;
  readonly secretsRoot: string;
  readonly corpusPath?: string;
  readonly chromiumExecutablePath?: string;
  readonly runVisionJudges?: boolean;
}): Promise<PilotPostResult> {
  const corpusPath = options.corpusPath ?? resolve(options.corpusRoot, "projects.json");
  const corpus = loadCorpus(corpusPath);
  const records = readArmRecords(options.experimentRoot);
  const renders = await renderArms({
    experimentRoot: options.experimentRoot,
    corpusRoot: options.corpusRoot,
    corpus,
    records,
    chromiumExecutablePath: options.chromiumExecutablePath,
  });
  const diffs = buildCaseDiffs(records);
  writeDiffReport(options.experimentRoot, diffs);

  const packetSources = renders
    .filter((render) => render.status === "rendered" && render.reviewPath)
    .map((render) => {
      const record = records.find((candidate) => candidate.caseId === render.caseId && candidate.arm === render.arm);
      return {
        caseId: render.caseId,
        promptText: record?.promptText ?? "",
        arm: render.arm,
        reviewPath: render.reviewPath!,
      };
    });
  let packetPath: string | null = null;
  let key: PacketKey | null = null;
  if (packetSources.length > 0) {
    const packet = createBlindPacket({
      sources: packetSources,
      packetDir: resolve(options.experimentRoot, "blind-review"),
      keyPath: resolve(options.experimentRoot, "blind-key.json"),
      seed: process.env.KOVE_EVAL_CREATIVE_SEED || PILOT_EXPERIMENT,
    });
    packetPath = packet.packetPath;
    key = packet.key;
  }

  let judge: JudgeResult | null = null;
  if (options.runVisionJudges ?? judgesEnabled()) {
    if (!key) throw new Error("No blind packet key; cannot run judges.");
    const clips = key.items
      .map((item) => {
        const record = records.find((candidate) => candidate.caseId === item.caseId && candidate.arm === item.arm);
        const render = renders.find((candidate) => candidate.caseId === item.caseId && candidate.arm === item.arm);
        if (!record || !render?.reviewPath) return null;
        return {
          caseId: item.caseId,
          promptText: record.promptText,
          opaqueId: item.opaqueId,
          reviewPath: render.reviewPath,
        };
      })
      .filter((clip): clip is NonNullable<typeof clip> => clip !== null);
    judge = await runJudges({
      clips,
      outputDir: resolve(options.experimentRoot, "judge"),
      secretsRoot: options.secretsRoot,
    });
  }

  const feasibility = buildFeasibility({ records, renders, diffs, packetPath });
  const result: PilotPostResult = {
    experiment: PILOT_EXPERIMENT,
    records: records.length,
    renders,
    packetPath,
    judge,
    diff: diffs,
    feasibility,
  };
  mkdirSync(options.experimentRoot, { recursive: true });
  writeFileSync(
    resolve(options.experimentRoot, "post-summary.json"),
    `${JSON.stringify({ ...result, sourceState: sourceState() }, null, 2)}\n`,
    "utf8",
  );
  return result;
}
