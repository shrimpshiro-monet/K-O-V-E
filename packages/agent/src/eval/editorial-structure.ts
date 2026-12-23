import type {
  CreativeDirection,
  EditPlan,
  EvidenceRef,
  PlannedSegment,
} from "@kove-advanced/creation-schema";

/**
 * Structural diagnostics for whether a compiled EditPlan honours the selected
 * CreativeDirection. This is deliberately not a "quality score": taste,
 * emotional impact, visual readability, and whether a moment is actually
 * compelling still require watching the render.
 *
 * The checks below catch broken editorial intent (missing/reordered moments
 * and unmaterialized treatment decisions) without rewarding decoration,
 * transition counts, camera-move quotas, or one preferred pacing profile.
 */

export interface EditorialDiagnostic {
  readonly code:
    | "sequence-moment-missing"
    | "sequence-order-mismatch"
    | "temporal-intent-missing";
  readonly severity: "warning";
  readonly path: string;
  readonly message: string;
}

interface TimelineRange {
  readonly start: number;
  readonly end: number;
}

function evidenceOverlapsSegment(
  evidence: EvidenceRef,
  segment: PlannedSegment,
): boolean {
  if (evidence.videoId !== segment.sourceVideoId) return false;
  const evidenceEnd = evidence.endTime ?? evidence.startTime;
  if (evidence.type === "frame") {
    return evidence.startTime >= segment.sourceStartTime - 1e-3 &&
      evidence.startTime <= segment.sourceEndTime + 1e-3;
  }
  return evidence.startTime <= segment.sourceEndTime + 1e-3 &&
    evidenceEnd >= segment.sourceStartTime - 1e-3;
}

function timelineRanges(plan: EditPlan): readonly TimelineRange[] {
  let cursor = 0;
  return plan.segments.map((segment) => {
    const start = segment.targetPosition ?? cursor;
    const speed = segment.speed && segment.speed > 0 ? segment.speed : 1;
    const duration = (segment.sourceEndTime - segment.sourceStartTime) / speed;
    const end = start + duration;
    cursor = end;
    return { start, end };
  });
}

function treatmentExists(
  plan: EditPlan,
  segmentIndex: number,
  treatment: CreativeDirection["temporalIntent"][number]["treatment"],
  range: TimelineRange,
): boolean {
  const segment = plan.segments[segmentIndex];
  if (!segment) return false;

  switch (treatment) {
    case "none":
      return true;
    case "camera":
      return (segment.cameraMoves?.length ?? 0) > 0;
    case "speed":
      return Boolean(segment.speedRamp) ||
        (segment.speed !== undefined && Math.abs(segment.speed - 1) > 1e-3);
    case "effect":
      return (segment.effectSpecs?.length ?? 0) > 0 ||
        plan.effects.some((effect) => effect.targetSegmentIndex === segmentIndex);
    case "text":
      return plan.textElements.some((text) =>
        text.startTime < range.end && text.startTime + text.duration > range.start,
      );
    case "transition":
      return plan.transitions.some((transition) =>
        transition.afterSegmentIndex === segmentIndex,
      );
    case "audio":
      return plan.audioDecisions.some((audio) =>
        audio.startTime < range.end && audio.startTime + audio.duration > range.start,
      );
  }
}

/**
 * Checks whether the selected direction survives compilation into the edit.
 * Diagnostics are advisory and must not be used as a generic aesthetic score.
 */
export function inspectEditorialPlan(
  plan: EditPlan,
  direction: CreativeDirection,
): readonly EditorialDiagnostic[] {
  const diagnostics: EditorialDiagnostic[] = [];
  const ranges = timelineRanges(plan);
  const sequencePositions: Array<{ itemIndex: number; first: number }> = [];

  direction.sequence.forEach((item, itemIndex) => {
    const matchingIndexes = plan.segments.flatMap((segment, segmentIndex) =>
      item.evidence.some((evidence) => evidenceOverlapsSegment(evidence, segment))
        ? [segmentIndex]
        : [],
    );

    if (matchingIndexes.length === 0) {
      diagnostics.push({
        code: "sequence-moment-missing",
        severity: "warning",
        path: `sequence.${itemIndex}`,
        message: `Selected editorial moment(s) ${item.momentIds.join(", ")} do not appear in the compiled edit.`,
      });
      return;
    }

    sequencePositions.push({ itemIndex, first: Math.min(...matchingIndexes) });
  });

  for (let index = 1; index < sequencePositions.length; index += 1) {
    const previous = sequencePositions[index - 1]!;
    const current = sequencePositions[index]!;
    if (current.first < previous.first) {
      diagnostics.push({
        code: "sequence-order-mismatch",
        severity: "warning",
        path: `sequence.${current.itemIndex}`,
        message: `Selected direction order is reversed: sequence item ${current.itemIndex} appears before item ${previous.itemIndex} in the compiled edit.`,
      });
    }
  }

  direction.temporalIntent.forEach((intent, intentIndex) => {
    if (intent.treatment === "none") return;
    const segmentIndex = plan.segments.findIndex((segment) =>
      evidenceOverlapsSegment(intent.at, segment),
    );
    if (segmentIndex < 0) {
      diagnostics.push({
        code: "temporal-intent-missing",
        severity: "warning",
        path: `temporalIntent.${intentIndex}`,
        message: `The source moment for requested ${intent.treatment} treatment is absent from the compiled edit.`,
      });
      return;
    }

    if (!treatmentExists(plan, segmentIndex, intent.treatment, ranges[segmentIndex]!)) {
      diagnostics.push({
        code: "temporal-intent-missing",
        severity: "warning",
        path: `temporalIntent.${intentIndex}`,
        message: `The selected direction requests ${intent.treatment} at ${intent.at.videoId}/${intent.at.segmentId}, but no matching treatment was materialized.`,
      });
    }
  });

  return diagnostics;
}
