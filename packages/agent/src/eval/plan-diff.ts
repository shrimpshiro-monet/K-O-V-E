import type {
  CreativeDirection,
  EditPlan,
  EvidenceRef,
  PlannedSegment,
} from "@kove-advanced/creation-schema";

/**
 * Evaluation-only comparison of two EditPlans. The question is whether a
 * creative decision changed the edit a viewer could see, not whether the
 * model's prose changed.
 */

export type PlanDifferenceKind =
  | "source"
  | "order"
  | "timing"
  | "treatment"
  | "text"
  | "audio"
  | "transition"
  | "metadata";

export interface PlanDifference {
  readonly kind: PlanDifferenceKind;
  readonly index?: number;
  readonly detail: string;
}

export interface PlanDiffResult {
  readonly meaningful: readonly PlanDifference[];
  readonly superficial: readonly PlanDifference[];
  readonly changed: boolean;
}

export interface NormalizedPlanSegment {
  readonly index: number;
  readonly videoId: string;
  readonly sourceStart: number;
  readonly sourceEnd: number;
  readonly duration: number;
  readonly sourceKey: string;
  readonly treatment: string;
}

const SOURCE_EPSILON_SECONDS = 0.25;
const DURATION_EPSILON_SECONDS = 0.5;

function round(value: number, places = 3): number {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

/**
 * Stable, label-free serialization. Rationale/name/id fields are editorial
 * prose or bookkeeping, not rendered decisions, so they never make a diff.
 */
export function stableValue(value: unknown): string {
  if (typeof value === "number") return String(round(value));
  if (typeof value === "string" || typeof value === "boolean" || value === null) {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(stableValue).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => key !== "rationale" && key !== "id" && key !== "name")
      .sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableValue(record[key])}`).join(",")}}`;
  }
  return "null";
}

function segmentDuration(segment: PlannedSegment): number {
  const speed = typeof segment.speed === "number" && segment.speed > 0 ? segment.speed : 1;
  return round((segment.sourceEndTime - segment.sourceStartTime) / speed);
}

export function normalizePlan(plan: EditPlan): readonly NormalizedPlanSegment[] {
  return plan.segments.map((segment, index) => ({
    index,
    videoId: segment.sourceVideoId,
    sourceStart: round(segment.sourceStartTime),
    sourceEnd: round(segment.sourceEndTime),
    duration: segmentDuration(segment),
    sourceKey: `${segment.sourceVideoId}:${round(segment.sourceStartTime, 2)}-${round(segment.sourceEndTime, 2)}`,
    treatment: stableValue({
      effects: segment.effects,
      effectSpecs: segment.effectSpecs,
      cameraMoves: segment.cameraMoves,
      hold: segment.hold,
      layout: segment.layout,
      speed: segment.speed,
      speedRamp: segment.speedRamp,
      trackIndex: segment.trackIndex,
      targetPosition: segment.targetPosition,
    }),
  }));
}

function sameMultiset(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  return [...left].sort().every((value, index) => value === [...right].sort()[index]);
}

export function diffEditPlans(left: EditPlan, right: EditPlan): PlanDiffResult {
  const meaningful: PlanDifference[] = [];
  const superficial: PlanDifference[] = [];
  const a = normalizePlan(left);
  const b = normalizePlan(right);

  if (a.length !== b.length) {
    meaningful.push({
      kind: "source",
      detail: `shot count changed ${a.length} → ${b.length}`,
    });
  }

  const common = Math.min(a.length, b.length);
  for (let index = 0; index < common; index += 1) {
    const before = a[index]!;
    const after = b[index]!;
    if (
      before.videoId !== after.videoId ||
      Math.abs(before.sourceStart - after.sourceStart) >= SOURCE_EPSILON_SECONDS ||
      Math.abs(before.sourceEnd - after.sourceEnd) >= SOURCE_EPSILON_SECONDS
    ) {
      meaningful.push({
        kind: "source",
        index,
        detail: `shot ${index + 1} source changed ${before.sourceKey} → ${after.sourceKey}`,
      });
      continue;
    }
    if (Math.abs(before.duration - after.duration) >= DURATION_EPSILON_SECONDS) {
      meaningful.push({
        kind: "timing",
        index,
        detail: `shot ${index + 1} hold changed ${before.duration.toFixed(3)}s → ${after.duration.toFixed(3)}s`,
      });
    }
    if (before.treatment !== after.treatment) {
      meaningful.push({
        kind: "treatment",
        index,
        detail: `shot ${index + 1} treatment changed`,
      });
    }
  }

  if (
    a.length === b.length &&
    sameMultiset(a.map((segment) => segment.sourceKey), b.map((segment) => segment.sourceKey)) &&
    a.some((segment, index) => segment.sourceKey !== b[index]?.sourceKey)
  ) {
    meaningful.push({ kind: "order", detail: "the same shots were reordered" });
  }

  const treatmentGroups: Array<{
    kind: PlanDifferenceKind;
    left: unknown;
    right: unknown;
    label: string;
  }> = [
    { kind: "text", left: left.textElements, right: right.textElements, label: "text elements" },
    { kind: "audio", left: left.audioDecisions, right: right.audioDecisions, label: "audio decisions" },
    { kind: "transition", left: left.transitions, right: right.transitions, label: "transitions" },
  ];
  for (const group of treatmentGroups) {
    if (stableValue(group.left) !== stableValue(group.right)) {
      meaningful.push({ kind: group.kind, detail: `${group.label} changed` });
    }
  }

  if (Math.abs(left.metadata.targetDuration - right.metadata.targetDuration) >= DURATION_EPSILON_SECONDS) {
    meaningful.push({
      kind: "timing",
      detail: `target duration changed ${round(left.metadata.targetDuration)}s → ${round(right.metadata.targetDuration)}s`,
    });
  }

  const metadataKeys = ["genre", "targetPlatform", "pacing", "rationale"] as const;
  for (const key of metadataKeys) {
    if (left.metadata[key] !== right.metadata[key]) {
      superficial.push({
        kind: "metadata",
        detail: `metadata.${key} changed`,
      });
    }
  }
  if (left.segments.some((segment, index) => segment.rationale !== right.segments[index]?.rationale)) {
    superficial.push({ kind: "metadata", detail: "shot rationale text changed" });
  }

  return { meaningful, superficial, changed: meaningful.length > 0 };
}

export interface TraceabilityResult {
  readonly plannedSegments: number;
  readonly coveredSegments: number;
  readonly ratio: number;
  readonly uncovered: readonly {
    readonly index: number;
    readonly videoId: string;
    readonly sourceStart: number;
    readonly sourceEnd: number;
  }[];
}

function directionEvidence(direction: CreativeDirection): readonly EvidenceRef[] {
  const refs: EvidenceRef[] = [
    ...direction.evidence,
    ...direction.sequence.flatMap((item) => item.evidence),
    ...direction.temporalIntent.flatMap((intent) => [intent.at, ...intent.evidence]),
    ...(direction.relationships?.flatMap((relationship) => [
      relationship.from,
      relationship.to,
      ...relationship.evidence,
    ]) ?? []),
  ];
  const seen = new Set<string>();
  return refs.filter((reference) => {
    const key = JSON.stringify(reference);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function overlaps(reference: EvidenceRef, start: number, end: number): boolean {
  if (reference.type === "frame") {
    return reference.startTime >= start - 1e-3 && reference.startTime <= end + 1e-3;
  }
  const referenceEnd = reference.endTime ?? reference.startTime;
  return reference.startTime <= end + 1e-3 && referenceEnd >= start - 1e-3;
}

/**
 * Fraction of planned source ranges covered by a cited evidence range. This
 * measures grounding, not creative merit: a plan can be fully traceable and
 * still be a bad edit, or discover a valid relationship the analyzer did not
 * label.
 */
export function traceDirectionEvidence(
  plan: EditPlan,
  direction: CreativeDirection,
): TraceabilityResult {
  const refs = directionEvidence(direction);
  const uncovered: TraceabilityResult["uncovered"][number][] = [];
  let covered = 0;
  for (const [index, segment] of plan.segments.entries()) {
    const hit = refs.some(
      (reference) =>
        reference.videoId === segment.sourceVideoId &&
        overlaps(reference, segment.sourceStartTime, segment.sourceEndTime),
    );
    if (hit) {
      covered += 1;
    } else {
      uncovered.push({
        index,
        videoId: segment.sourceVideoId,
        sourceStart: segment.sourceStartTime,
        sourceEnd: segment.sourceEndTime,
      });
    }
  }
  return {
    plannedSegments: plan.segments.length,
    coveredSegments: covered,
    ratio: plan.segments.length === 0 ? 0 : covered / plan.segments.length,
    uncovered,
  };
}
