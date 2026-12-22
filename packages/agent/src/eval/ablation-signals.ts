import type { CreativeDirection, EditPlan, EvidenceRef } from "@kove-advanced/creation-schema";
import { normalizePlan } from "./plan-diff";

/**
 * Evaluation-only detector for the preregistered ablation signal. It reads
 * only the selected direction's sequence order and evidence ranges, never the
 * brief's prose, so a changed plan cannot confirm itself by wording.
 */

export interface AblationSignal {
  readonly measurable: boolean;
  readonly reason?: string;
  readonly payoffIndex: number | null;
  readonly holdBeforePayoff: number | null;
  readonly pointIndex: number | null;
  readonly prefaceShots: number | null;
  readonly prefaceSeconds: number | null;
  readonly secondVideoFirstIndex: number | null;
  readonly secondVideoFirstTime: number | null;
  readonly videoAlternations: number | null;
}

export interface AblationComparison {
  readonly status: "changed" | "redundant" | "not-measurable";
  readonly expected: string;
  readonly before: AblationSignal;
  readonly after: AblationSignal;
  readonly detail: string;
}

function overlaps(reference: EvidenceRef, videoId: string, start: number, end: number): boolean {
  if (reference.videoId !== videoId) return false;
  if (reference.type === "frame") {
    return reference.startTime >= start - 1e-3 && reference.startTime <= end + 1e-3;
  }
  const referenceEnd = reference.endTime ?? reference.startTime;
  return reference.startTime <= end + 1e-3 && referenceEnd >= start - 1e-3;
}

function shotIndexForItem(
  plan: EditPlan,
  evidence: readonly EvidenceRef[],
): number | null {
  const normalized = normalizePlan(plan);
  for (const [index, segment] of normalized.entries()) {
    if (evidence.some((reference) => overlaps(reference, segment.videoId, segment.sourceStart, segment.sourceEnd))) {
      return index;
    }
  }
  return null;
}

function holdBefore(plan: EditPlan, index: number | null): number | null {
  if (index === null) return null;
  return normalizePlan(plan)
    .slice(0, index)
    .reduce((sum, segment) => sum + segment.duration, 0);
}

function emptySignal(reason: string): AblationSignal {
  return {
    measurable: false,
    reason,
    payoffIndex: null,
    holdBeforePayoff: null,
    pointIndex: null,
    prefaceShots: null,
    prefaceSeconds: null,
    secondVideoFirstIndex: null,
    secondVideoFirstTime: null,
    videoAlternations: null,
  };
}

export function measureAblationSignal(
  plan: EditPlan,
  direction: CreativeDirection,
  category: string,
): AblationSignal {
  const normalized = normalizePlan(plan);
  if (normalized.length === 0) return emptySignal("the plan has no shots");

  if (category === "sport") {
    const payoff = direction.sequence.find((item) => item.role === "payoff")
      ?? direction.sequence[direction.sequence.length - 1];
    const payoffIndex = payoff ? shotIndexForItem(plan, payoff.evidence) : null;
    if (payoffIndex === null) return emptySignal("the direction has no payoff shot in the plan");
    return {
      ...emptySignal(""),
      measurable: true,
      reason: undefined,
      payoffIndex,
      holdBeforePayoff: holdBefore(plan, payoffIndex),
    };
  }

  if (category === "speech") {
    const point = direction.sequence.find(
      (item) => item.role === "development" || item.role === "payoff",
    ) ?? direction.sequence[direction.sequence.length - 1];
    const pointIndex = point ? shotIndexForItem(plan, point.evidence) : null;
    if (pointIndex === null) return emptySignal("the direction has no explanatory point in the plan");
    const before = normalized.slice(0, pointIndex);
    const preface = direction.sequence
      .filter((item) => item !== point)
      .flatMap((item) => item.evidence);
    const reactionShots = before.filter((segment) =>
      preface.some((reference) => overlaps(reference, segment.videoId, segment.sourceStart, segment.sourceEnd)),
    );
    return {
      ...emptySignal(""),
      measurable: true,
      reason: undefined,
      pointIndex,
      prefaceShots: reactionShots.length,
      prefaceSeconds: before.reduce((sum, segment) => sum + segment.duration, 0),
    };
  }

  const directionFirstVideo =
    direction.sequence[0]?.evidence[0]?.videoId ?? direction.evidence[0]?.videoId;
  const firstVideo = directionFirstVideo ?? normalized[0]?.videoId;
  if (!firstVideo) return emptySignal("the plan has no shots");
  const secondIndex = normalized.findIndex((segment) => segment.videoId !== firstVideo);
  if (secondIndex < 0) return emptySignal("the plan uses one source video");
  let alternations = 0;
  for (let index = 1; index < normalized.length; index += 1) {
    if (normalized[index]?.videoId !== normalized[index - 1]?.videoId) alternations += 1;
  }
  return {
    ...emptySignal(""),
    measurable: true,
    reason: undefined,
    secondVideoFirstIndex: secondIndex,
    secondVideoFirstTime: holdBefore(plan, secondIndex),
    videoAlternations: alternations,
  };
}

export function compareAblation(
  category: string,
  before: AblationSignal,
  after: AblationSignal,
): AblationComparison {
  if (!before.measurable || !after.measurable) {
    return {
      status: "not-measurable",
      expected: expectedChange(category),
      before,
      after,
      detail: before.reason ?? after.reason ?? "the preregistered signal is absent",
    };
  }

  if (category === "sport") {
    const earlier = (after.payoffIndex ?? 0) < (before.payoffIndex ?? 0);
    const shorter = (after.holdBeforePayoff ?? 0) + 0.5 <= (before.holdBeforePayoff ?? 0);
    return {
      status: earlier || shorter ? "changed" : "redundant",
      expected: expectedChange(category),
      before,
      after,
      detail: `payoff index ${before.payoffIndex}→${after.payoffIndex}, hold ${before.holdBeforePayoff?.toFixed(2)}s→${after.holdBeforePayoff?.toFixed(2)}s`,
    };
  }

  if (category === "speech") {
    const earlier = (after.pointIndex ?? 0) < (before.pointIndex ?? 0);
    const shorter = (after.prefaceSeconds ?? 0) + 0.5 <= (before.prefaceSeconds ?? 0);
    const fewer = (after.prefaceShots ?? 0) < (before.prefaceShots ?? 0);
    return {
      status: earlier || shorter || fewer ? "changed" : "redundant",
      expected: expectedChange(category),
      before,
      after,
      detail: `point index ${before.pointIndex}→${after.pointIndex}, preface ${before.prefaceSeconds?.toFixed(2)}s→${after.prefaceSeconds?.toFixed(2)}s`,
    };
  }

  const earlier = (after.secondVideoFirstIndex ?? 0) < (before.secondVideoFirstIndex ?? 0);
  const fewer = (after.videoAlternations ?? 0) < (before.videoAlternations ?? 0);
  return {
    status: earlier || fewer ? "changed" : "redundant",
    expected: expectedChange(category),
    before,
    after,
    detail: `second video ${before.secondVideoFirstIndex}→${after.secondVideoFirstIndex}, alternations ${before.videoAlternations}→${after.videoAlternations}`,
  };
}

export function expectedChange(category: string): string {
  if (category === "sport") {
    return "the payoff shot appears earlier or with a shorter hold before it";
  }
  if (category === "speech") {
    return "the explanatory point starts earlier with less reaction/setup coverage";
  }
  return "the second source video enters earlier or the plan alternates less";
}
