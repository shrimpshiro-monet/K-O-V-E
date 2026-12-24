import type {
  CreativeDirection,
  EditPlan,
  EvidenceRef,
  PlannedSegment,
  SegmentMap,
} from "@kove-advanced/creation-schema";

const RANGE_EPSILON_SECONDS = 1e-3;

/** Advisory diagnostics only — never an error, never gates a plan. */
export interface EditorialDiagnostic {
  readonly code:
    | "unrealized_treatment"
    | "broad_range_evidence"
    | "unplaced_transition"
    | "unreferenced_audio"
    | "speed_position_mismatch";
  readonly severity: "advisory";
  readonly message: string;
  readonly path?: string;
}

function diagnostic(
  code: EditorialDiagnostic["code"],
  message: string,
  path?: string,
): EditorialDiagnostic {
  return { code, severity: "advisory", message, ...(path ? { path } : {}) };
}

function segmentSourceDuration(segment: PlannedSegment): number {
  return Math.max(0, segment.sourceEndTime - segment.sourceStartTime);
}

/** Speed-adjusted timeline duration of a segment (raw `speed` field). */
function segmentTimelineDuration(segment: PlannedSegment): number {
  const source = segmentSourceDuration(segment);
  const speed =
    typeof segment.speed === "number" && Number.isFinite(segment.speed) && segment.speed > 0
      ? segment.speed
      : 1;
  return source / speed;
}

function isFullSegmentRange(reference: EvidenceRef, segment: { readonly startTime: number; readonly endTime: number }): boolean {
  if (reference.type !== "segment") return false;
  const start = reference.startTime;
  const end = reference.endTime ?? reference.startTime;
  const segmentDuration = segment.endTime - segment.startTime;
  const citedDuration = end - start;
  return (
    segmentDuration > 0 &&
    citedDuration >= segmentDuration - RANGE_EPSILON_SECONDS &&
    start <= segment.startTime + RANGE_EPSILON_SECONDS &&
    end >= segment.endTime - RANGE_EPSILON_SECONDS
  );
}

export function inspectEditorialPlan(
  direction: CreativeDirection,
  plan: EditPlan,
  segmentMap: SegmentMap,
): readonly EditorialDiagnostic[] {
  const issues: EditorialDiagnostic[] = [];

  // ---- 1. Treatment -> plan structure correspondence -----------------------
  // Declared editorial intents should be reflected somewhere in the plan.
  // Missing structure is advisory: a restrained edit may deliberately skip a
  // treatment, so this never gates or rewrites the plan.
  const hasSpeed =
    plan.segments.some(
      (segment) =>
        segment.speedRamp ||
        (typeof segment.speed === "number" && segment.speed !== 1),
    ) || false;
  const hasCamera = plan.segments.some((segment) => (segment.cameraMoves?.length ?? 0) > 0);
  const hasEffect =
    plan.effects.length > 0 ||
    plan.segments.some(
      (segment) => segment.effects.length > 0 || (segment.effectSpecs?.length ?? 0) > 0,
    );
  const hasTransition = plan.transitions.length > 0;
  const hasText = plan.textElements.length > 0;
  const hasAudio = plan.audioDecisions.length > 0;

  const treatmentPresent: Record<string, boolean> = {
    speed: hasSpeed,
    camera: hasCamera,
    effect: hasEffect,
    transition: hasTransition,
    text: hasText,
    audio: hasAudio,
  };

  const treatmentStructure: Record<string, string> = {
    speed: "speedRamp/speed",
    camera: "cameraMoves",
    effect: "effects/effectSpecs",
    transition: "transitions",
    text: "textElements",
    audio: "audioDecisions",
  };

  for (const [index, intent] of direction.temporalIntent.entries()) {
    if (treatmentPresent[intent.treatment] === false) {
      issues.push(
        diagnostic(
          "unrealized_treatment",
          `Temporal intent ${index} requests a "${intent.treatment}" treatment but the compiled EditPlan carries no corresponding structure (${treatmentStructure[intent.treatment]}).`,
          `temporalIntent.${index}`,
        ),
      );
    }
  }

  // ---- 2. Evidence specificity (a broad range is not proof of a moment) ---
  const videosById = new Map(segmentMap.videos.map((video) => [video.videoId, video]));

  const evidenceRefs: Array<{ reference: EvidenceRef; path: string }> = [];
  const addRefs = (refs: readonly EvidenceRef[], pathPrefix: string): void => {
    for (const [index, reference] of refs.entries()) {
      evidenceRefs.push({ reference, path: `${pathPrefix}.${index}` });
    }
  };

  addRefs(direction.evidence ?? [], "evidence");
  for (const [itemIndex, item] of direction.sequence.entries()) {
    addRefs(item.evidence ?? [], `sequence.${itemIndex}.evidence`);
  }
  if (direction.relationships) {
    for (const [relIndex, relationship] of direction.relationships.entries()) {
      evidenceRefs.push(
        { reference: relationship.from, path: `relationships.${relIndex}.from` },
        { reference: relationship.to, path: `relationships.${relIndex}.to` },
      );
      addRefs(relationship.evidence ?? [], `relationships.${relIndex}.evidence`);
    }
  }
  for (const [tiIndex, intent] of direction.temporalIntent.entries()) {
    evidenceRefs.push({ reference: intent.at, path: `temporalIntent.${tiIndex}.at` });
    addRefs(intent.evidence ?? [], `temporalIntent.${tiIndex}.evidence`);
  }

  for (const { reference, path } of evidenceRefs) {
    if (reference.type !== "segment") continue;
    const video = videosById.get(reference.videoId);
    if (!video) continue;
    const segment = video.segments.find((candidate) => candidate.id === reference.segmentId);
    if (!segment) continue;
    if (isFullSegmentRange(reference, segment)) {
      issues.push(
        diagnostic(
          "broad_range_evidence",
          `Evidence at ${path} cites the full ${(segment.endTime - segment.startTime).toFixed(3)}s segment "${segment.id}"; a broad source range is not proof that a specific moment inside it was included.`,
          path,
        ),
      );
    }
  }

  // ---- 3. Transitions inspect the actual schema structures -----------------
  for (const [index, transition] of plan.transitions.entries()) {
    const path = `transitions.${index}`;
    if (!Number.isInteger(transition.afterSegmentIndex)) {
      issues.push(
        diagnostic(
          "unplaced_transition",
          `Transition ${index} has a non-integer afterSegmentIndex; it is not anchored to any segment.`,
          `${path}.afterSegmentIndex`,
        ),
      );
      continue;
    }
    if (transition.afterSegmentIndex < 0 || transition.afterSegmentIndex >= plan.segments.length) {
      issues.push(
        diagnostic(
          "unplaced_transition",
          `Transition ${index} anchors after segment ${transition.afterSegmentIndex}, which is outside the plan's ${plan.segments.length} segment(s).`,
          `${path}.afterSegmentIndex`,
        ),
      );
      continue;
    }
    if (transition.afterSegmentIndex === plan.segments.length - 1) {
      issues.push(
        diagnostic(
          "unplaced_transition",
          `Transition ${index} is placed after the final segment (${transition.afterSegmentIndex}); it has no following clip to blend into.`,
          `${path}.afterSegmentIndex`,
        ),
      );
    }
  }

  // ---- 4. Audio treatment inspects the actual schema structures ------------
  for (const [index, audio] of plan.audioDecisions.entries()) {
    const path = `audioDecisions.${index}`;
    if (audio.sourceVideoId === undefined || !audio.sourceVideoId) continue;
    const video = videosById.get(audio.sourceVideoId);
    if (!video) {
      issues.push(
        diagnostic(
          "unreferenced_audio",
          `Audio decision ${index} references unknown video "${audio.sourceVideoId}".`,
          `${path}.sourceVideoId`,
        ),
      );
      continue;
    }
    const start = typeof audio.sourceStartTime === "number" ? audio.sourceStartTime : 0;
    const end = typeof audio.sourceEndTime === "number" ? audio.sourceEndTime : video.duration;
    if (start < 0 || end > video.duration + RANGE_EPSILON_SECONDS || end <= start) {
      issues.push(
        diagnostic(
          "unreferenced_audio",
          `Audio decision ${index} cites source range ${start.toFixed(3)}–${end.toFixed(3)}s on "${audio.sourceVideoId}" (video is ${video.duration.toFixed(3)}s), which is not a valid source window.`,
          path,
        ),
      );
    }
  }

  // ---- 5. Timeline positions account for speed and target positions --------
  // Placement and overlap checks use source duration, not the speed-adjusted
  // runtime, so a slowed segment can silently crowd its neighbour. Flag every
  // segment whose raw `speed` deviates from 1x as an editorial note.
  for (const [index, segment] of plan.segments.entries()) {
    if (
      typeof segment.speed === "number" &&
      Number.isFinite(segment.speed) &&
      segment.speed > 0 &&
      segment.speed !== 1
    ) {
      const path = `segments.${index}`;
      const source = segmentSourceDuration(segment);
      const timeline = segmentTimelineDuration(segment);
      issues.push(
        diagnostic(
          "speed_position_mismatch",
          `Segment ${index} plays ${source.toFixed(3)}s of source at ${segment.speed.toFixed(2)}x (${timeline.toFixed(3)}s on the timeline). Placement and overlap checks use source duration, not the speed-adjusted runtime, so its targetPosition may not reflect its true occupied span.`,
          `${path}.speed`,
        ),
      );
    }
  }

  return issues;
}
