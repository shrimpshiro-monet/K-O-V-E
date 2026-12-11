import type { EditPlan } from "./edit-plan";

export type SportsMomentEvent =
  | "action-peak"
  | "shot-release"
  | "crowd-reaction"
  | "celebration"
  | "dialogue-emphasis"
  | "unknown";

export interface RenderedFrameObservation {
  readonly timestamp: number;
  readonly sharpness: number;
  readonly subjectVisibility: number;
  readonly textLegibility: number;
  readonly audioEnergy?: number;
  readonly hasBlackFrame?: boolean;
}

export type RenderedQualityDimension =
  | "blackFrame"
  | "sharpness"
  | "subjectVisibility"
  | "textLegibility";

/**
 * Acceptance floors. `overall` is the score a render must reach to ship;
 * `dimension` is the per-dimension floor — an edit that is sharp and legible
 * but black at one instant still fails, which a single averaged score hides.
 *
 * Calibration: see `plan-review.test.ts` ("known weak edit") and
 * `quality-signals.test.ts`. Raising these without re-running that comparison
 * is just picking a different arbitrary number.
 */
export const QUALITY_FLOORS = {
  overall: 0.85,
  dimension: 0.7,
} as const;

export interface RenderedDraftReview {
  readonly score: number;
  readonly issues: readonly string[];
  /**
   * What these checks actually measure: heuristic PIXEL PROXIES (texture
   * coverage standing in for subject visibility, gradient contrast standing
   * in for text legibility), sampled over a handful of instants. Not semantic
   * subject detection and not OCR — the score must never be presented as
   * comprehensive visual QA.
   */
  readonly method: "heuristic-pixel-proxies";
  /**
   * Per-dimension score in 0..1 (share of sampled instants that passed).
   * These, not `score`, are what gate: a mean lets one broken instant dissolve
   * into eight good ones.
   */
  readonly dimensions: Readonly<Record<RenderedQualityDimension, number>>;
  /** Dimensions under the floor. Empty means the render is acceptable to ship. */
  readonly failing: readonly RenderedQualityDimension[];
}

/** Method label attached to every review, so consumers can quote it verbatim. */
export const RENDERED_REVIEW_METHOD = "heuristic-pixel-proxies";

export function scoreSportsMoment(input: {
  readonly motionPeak?: number;
  readonly audioEnergy?: number;
  readonly facePresenceRatio?: number;
  readonly hasTalkingHead?: boolean;
  readonly hasDialogue?: boolean;
  readonly shotBoundaryAtStart?: boolean;
}): { score: number; event: SportsMomentEvent } {
  const motion = clamp(input.motionPeak ?? 0);
  const audio = clamp(input.audioEnergy ?? 0);
  const face = clamp(input.facePresenceRatio ?? 0);
  const score = clamp(
    motion * 0.5
      + audio * 0.25
      + face * 0.1
      + (input.shotBoundaryAtStart ? 0.1 : 0)
      + (input.hasTalkingHead || input.hasDialogue ? 0.05 : 0),
  );
  const event: SportsMomentEvent = input.hasTalkingHead || input.hasDialogue
    ? "dialogue-emphasis"
    : audio >= 0.75 && motion >= 0.65
      ? "crowd-reaction"
      : motion >= 0.8
        ? "shot-release"
        : motion >= 0.55
          ? "action-peak"
          : "unknown";
  return { score, event };
}

export function snapTimeToBeat(
  time: number,
  beatTimestamps: readonly number[],
  tolerance = 0.2,
): number {
  const nearest = beatTimestamps.reduce<{ time: number; distance: number } | undefined>(
    (best, beat) => {
      const distance = Math.abs(time - beat);
      return distance <= tolerance && (!best || distance < best.distance)
        ? { time: beat, distance }
        : best;
    },
    undefined,
  );
  return nearest?.time ?? time;
}

export function reviewRenderedDraft(
  observations: readonly RenderedFrameObservation[],
): RenderedDraftReview {
  if (observations.length === 0) {
    return {
      score: 0,
      issues: ["No rendered frame observations were provided."],
      method: RENDERED_REVIEW_METHOD,
      dimensions: { blackFrame: 0, sharpness: 0, subjectVisibility: 0, textLegibility: 0 },
      failing: ["blackFrame", "sharpness", "subjectVisibility", "textLegibility"],
    };
  }
  const issues: string[] = [];
  const blackFrames = observations.filter((observation) => observation.hasBlackFrame).length;
  const lowSharpness = observations.filter((observation) => observation.sharpness < 0.25).length;
  const lowVisibility = observations.filter((observation) => observation.subjectVisibility < 0.35).length;
  const unreadableText = observations.filter((observation) => observation.textLegibility < 0.4).length;
  if (blackFrames > 0) issues.push(`${blackFrames} rendered frame(s) are black or empty.`);
  if (lowSharpness > 0) issues.push(`${lowSharpness} rendered frame(s) are too soft (gradient-energy proxy).`);
  if (lowVisibility > 0) issues.push(`${lowVisibility} rendered frame(s) may lose the primary subject (texture-coverage proxy, not semantic subject detection).`);
  if (unreadableText > 0) issues.push(`${unreadableText} rendered frame(s) have low text legibility (gradient-contrast proxy, not OCR).`);

  const count = observations.length;
  const dimensions: Record<RenderedQualityDimension, number> = {
    blackFrame: 1 - blackFrames / count,
    sharpness: 1 - lowSharpness / count,
    subjectVisibility: 1 - lowVisibility / count,
    textLegibility: 1 - unreadableText / count,
  };
  // Any black frame fails outright: "one instant of eight is black" is not a
  // 0.87 render, it is a hole in the edit.
  const failing = (Object.keys(dimensions) as RenderedQualityDimension[]).filter(
    (dimension) =>
      dimensions[dimension] < QUALITY_FLOORS.dimension
      || (dimension === "blackFrame" && blackFrames > 0),
  );
  const score = (dimensions.blackFrame + dimensions.sharpness
    + dimensions.subjectVisibility + dimensions.textLegibility) / 4;

  return { score, issues, method: RENDERED_REVIEW_METHOD, dimensions, failing };
}

// ---- Plan intent ------------------------------------------------------------
// A plan is structurally valid without ever saying what it sounds like. These
// checks read the user's brief for the two intent-sensitive decisions (sound,
// text motion) and fail a plan that contradicts the request. When the brief is
// silent on a dimension, it is not required and cannot gate — static
// typography and an intentionally silent cut are both valid choices.

export type PlanIntentDimension = "audioIntent" | "textMotionIntent";

export interface PlanIntentReview {
  readonly dimensions: Readonly<Record<PlanIntentDimension, number>>;
  readonly required: Readonly<Record<PlanIntentDimension, boolean>>;
  readonly issues: readonly string[];
  readonly passing: boolean;
}

const SILENCE_REQUEST = /\b(?:no (?:music|audio|sound|soundtrack|sfx)|without (?:music|audio|sound|soundtrack)|silent|silence|muted|sans music)\b/i;
const TEXT_MOTION_REQUEST = /\b(?:animated (?:text|titles?|captions?|type|typography)|text animation|kinetic (?:type|typography|text)|type[- ]?on|motion (?:text|typography))\b/i;

export function reviewPlanIntent(plan: EditPlan, prompt?: string): PlanIntentReview {
  const request = prompt?.trim() ?? "";
  const audioRequired = request.length > 0 && !SILENCE_REQUEST.test(request);
  const textMotionRequired = request.length > 0 && TEXT_MOTION_REQUEST.test(request);
  const issues: string[] = [];

  const audible = plan.audioDecisions.filter((decision) => decision.type !== "silence");
  let audioIntent = 1;
  if (audioRequired) {
    if (audible.length === 0) {
      audioIntent = 0;
      issues.push(
        plan.audioDecisions.length === 0
          ? "The plan declares no audio at all — no music, no source audio and no intentional silence. Declare the sound, or state that the edit is deliberately silent."
          : "The plan declares only silence although the brief does not ask for a silent edit.",
      );
    } else {
      const sourceless = audible.filter((decision) => !decision.sourceVideoId);
      if (sourceless.length > 0) {
        audioIntent = 0;
        issues.push(
          `${sourceless.length} audio decision(s) name no sourceVideoId, so they render silent.`,
        );
      }
    }
  }

  let textMotionIntent = 1;
  if (textMotionRequired) {
    const animated = plan.textElements.filter(
      (element) => element.animation !== undefined && element.animation !== "none",
    );
    if (plan.textElements.length === 0) {
      textMotionIntent = 0;
      issues.push("The brief asks for animated text but the plan has no text element.");
    } else if (animated.length === 0) {
      textMotionIntent = 0;
      issues.push(
        'The brief asks for animated text but every text element is static (no animation, or "none").',
      );
    }
  }

  return {
    dimensions: { audioIntent, textMotionIntent },
    required: { audioIntent: audioRequired, textMotionIntent: textMotionRequired },
    issues,
    passing: audioIntent >= QUALITY_FLOORS.dimension && textMotionIntent >= QUALITY_FLOORS.dimension,
  };
}

function clamp(value: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
}
