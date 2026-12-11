import { tempoInvariantRhythmSimilarity } from "@kove-advanced/core/rhythm/tempo-invariant";
import type {
  EditDensityReview,
  EditDensityTarget,
  EditPlan,
  Genre,
  SegmentMap,
  StyleProfile,
  StyleProfileComparison,
  StyleProfileTarget,
  RenderedDraftReview,
  RenderedFrameObservation,
  PlanIntentReview,
} from "@kove-advanced/creation-schema";
import {
  canonicalizeTargetEffects,
  canonicalizeTargetTransitions,
  compareEditDensity,
  compareStyleProfile,
  formatDensityBrief,
  measureEditDensity,
  resolveDensityTarget,
  reviewPlanIntent,
  reviewRenderedDraft,
  QUALITY_FLOORS,
} from "@kove-advanced/creation-schema";
import type { PlannedEffectSpec, PlannedSegment } from "@kove-advanced/creation-schema";
import {
  estimateEffectCost,
  reviewEffectCost,
  type EffectCostEntry,
  type EffectCostReview,
} from "@kove-advanced/core/video/effect-cost-budget";

export interface EditPlanReview extends StyleProfileComparison {
  readonly profile: StyleProfile;
  readonly rhythmScore?: number;
  readonly target: StyleProfileTarget;
  readonly needsRevision: boolean;
  readonly rendered?: RenderedDraftReview;
  /**
   * How populated the timeline is (shot rate, treatments per minute, camera
   * motion, text/SFX layering, escalation). Style says "right palette"; density
   * says "someone actually edited this". Both gate the revision pass.
   */
  readonly density: EditDensityReview;
  /**
   * Upper-bound CPU cost of the plan's effects (audit table, sandbox
   * numbers). Flags plans whose effects would add more CPU work than the
   * budget allows — matters for long-form edits until the GPU path lands.
   */
  readonly effectCost: EffectCostReview;
  /** Human/LLM-readable list of density problems, ordered by severity. */
  readonly revisionBrief: string;
  /**
   * Whether the plan delivers what the brief explicitly asked for (sound,
   * animated text). `required` reports the brief; the audio decision contract
   * gates even when the brief said nothing, because an undeclared edit is
   * undecided rather than deliberately silent.
   */
  readonly intent: PlanIntentReview;
  /**
   * How many distinct treatments the shots actually carry. Reported, never
   * gated: a deliberately uniform edit is a valid one, but "eight shots, one
   * treatment" should be visible to the director and the human reading the
   * result instead of silently reading as variety.
   */
  readonly variety: PlanVariety;
  /**
   * Human-readable uniformity advisory, when the plan reads as uniform.
   * Delivered to the director with the plan result even when every gate
   * passes, and attached to the bounded repair prompt when one runs.
   */
  readonly varietyNote?: string;
}

export interface PlanVariety {
  readonly distinctShotTreatments: number;
  readonly distinctShotDurations: number;
}

export interface MaterializedDraftSummary {
  readonly clipIds: readonly string[];
  readonly textIds: readonly string[];
  readonly effectCount: number;
  readonly transitionCount: number;
  readonly audioCount: number;
}

export interface DraftSelfReview {
  readonly score: number;
  readonly issues: readonly string[];
  readonly lowConfidenceSegments: readonly string[];
  readonly execution: {
    readonly expectedEffects: number;
    readonly appliedEffects: number;
    readonly expectedTransitions: number;
    readonly appliedTransitions: number;
    readonly expectedTextElements: number;
    readonly appliedTextElements: number;
  };
  readonly needsRevision: boolean;
  /**
   * What actually fails, by name. A repair is triggered by this list, not by
   * an averaged score — averaging is how a black frame, a silent export and a
   * flat edit all scored in the nineties.
   */
  readonly gate: DraftGate;
}

export interface DraftGate {
  readonly ok: boolean;
  /** Named failures, e.g. "intent:audioIntent", "rendered:sharpness", "style". */
  readonly failing: readonly string[];
  readonly floors: { readonly overall: number; readonly dimension: number };
}

export function reviewMaterializedDraft(
  plan: EditPlan,
  segmentMap: SegmentMap,
  materialized: MaterializedDraftSummary,
  styleReview: EditPlanReview,
  renderedObservations?: readonly RenderedFrameObservation[],
): DraftSelfReview {
  const expectedEffects = plan.effects.length
    + plan.segments.reduce((sum, segment) => sum + segment.effects.length + (segment.effectSpecs?.length ?? 0), 0);
  const expectedTransitions = plan.transitions.length;
  const expectedTextElements = plan.textElements.length;
  const issues: string[] = [];
  let score = styleReview.score;
  const rendered = renderedObservations ? reviewRenderedDraft(renderedObservations) : undefined;
  if (rendered) {
    score = (score + rendered.score) / 2;
    issues.push(...rendered.issues);
  }
  issues.push(...styleReview.intent.issues);

  // Style already got its one bounded revision before commit
  // (`reviewEditPlan`); re-litigating it here would loop. This gate covers
  // what only the committed timeline can show: execution, intent, rendering.
  // Dimensions only drop below 1 when the plan actually contradicts the
  // contract, so no `required` guard here: an undeclared audio decision fails
  // even when the brief said nothing about sound.
  const failing: string[] = [];
  for (const dimension of Object.keys(styleReview.intent.dimensions) as (keyof PlanIntentReview["dimensions"])[]) {
    if (styleReview.intent.dimensions[dimension] < QUALITY_FLOORS.dimension) {
      failing.push(`intent:${dimension}`);
    }
  }
  if (rendered) {
    for (const dimension of rendered.failing) failing.push(`rendered:${dimension}`);
    if (rendered.score < QUALITY_FLOORS.overall) failing.push("rendered:overall");
  }

  if (materialized.effectCount < expectedEffects) {
    issues.push(`Only ${materialized.effectCount} of ${expectedEffects} planned effects were applied.`);
    score -= 0.2;
    failing.push("execution:effects");
  }
  if (materialized.transitionCount < expectedTransitions) {
    issues.push(`Only ${materialized.transitionCount} of ${expectedTransitions} planned transitions were applied.`);
    score -= 0.2;
    failing.push("execution:transitions");
  }
  if (materialized.textIds.length < expectedTextElements) {
    issues.push(`Only ${materialized.textIds.length} of ${expectedTextElements} planned text elements were applied.`);
    score -= 0.1;
    failing.push("execution:text");
  }
  // The plan asked for a placed audio clip and the timeline got none: the
  // export will be silent no matter how the frames score. `source` decisions
  // are declarative (video clips already carry their own audio) and `silence`
  // is deliberate, so neither expects an audio-track clip.
  const placedAudio = plan.audioDecisions.filter(
    (decision) => decision.type === "music" || decision.type === "sfx",
  );
  if (placedAudio.length > 0 && materialized.audioCount === 0) {
    issues.push("The plan declares placed audio but no audio clip was placed on the timeline.");
    failing.push("execution:audio");
  }

  const lowConfidenceSegments = segmentMap.videos.flatMap((video) => video.segments
    .filter((segment) => segment.confidence < 0.5)
    .map((segment) => `${video.videoId}:${segment.id}`));
  if (lowConfidenceSegments.length > 0) {
    issues.push(`${lowConfidenceSegments.length} source segment(s) have low analysis confidence and should be spot-checked.`);
    score -= 0.1;
  }

  const normalizedScore = Math.max(0, Math.min(1, score));
  return {
    score: normalizedScore,
    issues,
    lowConfidenceSegments,
    execution: {
      expectedEffects,
      appliedEffects: materialized.effectCount,
      expectedTransitions,
      appliedTransitions: materialized.transitionCount,
      expectedTextElements,
      appliedTextElements: materialized.textIds.length,
    },
    needsRevision: failing.length > 0,
    gate: {
      ok: failing.length === 0,
      failing,
      floors: { overall: QUALITY_FLOORS.overall, dimension: QUALITY_FLOORS.dimension },
    },
  };
}

export function reviewEditPlan(
  plan: EditPlan,
  genre?: Genre,
  referenceAnalysis?: unknown,
  segmentMap?: SegmentMap,
  userPrompt?: string,
): EditPlanReview {
  const profile = measureEditPlanStyle(plan);
  const target = mergeStyleTargets(genreTarget(genre), referenceTarget(referenceAnalysis));
  const baseline = compareStyleProfile(profile, target);
  // Plan review compares style, not exact 1:1 timing. Keep Mirror's measured
  // reference/refinement rhythmSimilarity on the raw duration clock.
  const rhythmScore = target.rhythmCurve?.length ? tempoInvariantRhythmSimilarity(target.rhythmCurve, profile.rhythmCurve ?? []) : undefined;
  const comparison = rhythmScore === undefined ? baseline : {
    score: (baseline.score + rhythmScore) / 2,
    deviations: rhythmScore < 0.7 ? [...baseline.deviations, `rhythm shape similarity ${rhythmScore.toFixed(2)} (DTW)`] : baseline.deviations,
  };
  const density = compareEditDensity(
    measureEditDensity(plan, segmentMap),
    densityTarget(genre, plan.metadata.pacing),
  );

  // Intent is reported pre-commit and gated after materialization: the timeline
  // must exist before "declared sound but placed none" can be judged, and a
  // second pre-commit revision round would only delay that judgement.
  const intent = reviewPlanIntent(plan, userPrompt);
  const variety = measurePlanVariety(plan);
  // Density is a gate, not a suggestion: a plan can match the genre palette and
  // still be eight splices. Both scores must clear their bar before execution.
  const needsRevision = comparison.score < 0.6 || density.score < 0.6;

  const effectCost = reviewEffectCost(
    estimateEffectCost(collectPlanEffectEntries(plan), PLAN_REVIEW_FPS),
    planTimelineDurationSec(plan),
    { fps: PLAN_REVIEW_FPS },
  );

  const varietyNote = plan.segments.length >= 4 && variety.distinctShotTreatments === 1
    ? `All ${plan.segments.length} shots share one treatment signature (same effects, same speed, no camera move) and ${variety.distinctShotDurations} distinct duration(s) — uniform by construction rather than by choice. Vary the treatment where the story changes, or keep it deliberately.`
    : undefined;
  const baseBrief = [
    buildRevisionBrief(comparison.score, comparison.deviations, density),
    ...intent.issues,
    ...(varietyNote ? [varietyNote] : []),
  ].join("\n\n");
  const revisionBrief =
    effectCost.warnings.length > 0
      ? `${baseBrief}\n\nEffect-cost review (upper-bound sandbox estimates): ${effectCost.warnings.join(" ")}`
      : baseBrief;

  return {
    ...comparison,
    profile,
    rhythmScore,
    target,
    density,
    effectCost,
    needsRevision,
    revisionBrief,
    intent,
    variety,
    varietyNote,
  };
}

/**
 * Distinct treatments and durations across the shots. Reported, never gated:
 * the point is to make uniformity visible, not to force a quota of effects.
 * A timeline-wide grade duplicated onto every clip counts as ONE treatment.
 */
export function measurePlanVariety(plan: EditPlan): PlanVariety {
  const treatments = new Set<string>();
  const durations = new Set<string>();
  for (const segment of plan.segments) {
    const effects = [
      ...segment.effects,
      ...(segment.effectSpecs ?? []).map((spec) => spec.type),
    ].slice().sort();
    treatments.add(JSON.stringify([
      effects,
      segment.speed ?? 1,
      (segment.cameraMoves ?? []).length > 0,
    ]));
    durations.add(segmentDurationSec(segment).toFixed(2));
  }
  return {
    distinctShotTreatments: treatments.size,
    distinctShotDurations: durations.size,
  };
}

/**
 * fps used to turn effect durations into frame counts for the cost budget.
 * Plans don't carry fps; 30 is the long-form default the export path uses.
 */
export const PLAN_REVIEW_FPS = 30;

function segmentDurationSec(segment: PlannedSegment): number {
  const source = Math.max(0, segment.sourceEndTime - segment.sourceStartTime);
  const speed =
    typeof segment.speed === "number" && Number.isFinite(segment.speed) && segment.speed > 0
      ? segment.speed
      : 1;
  return source / speed;
}

/** Planned timeline length: the sum of segment durations. */
export function planTimelineDurationSec(plan: EditPlan): number {
  return plan.segments.reduce((sum, segment) => sum + segmentDurationSec(segment), 0);
}

/** How long a spec's effect is actually active inside its host window. */
function specActiveSeconds(
  spec: Pick<PlannedEffectSpec, "startOffset" | "duration">,
  hostSeconds: number,
): number {
  const offset =
    typeof spec.startOffset === "number" && Number.isFinite(spec.startOffset)
      ? Math.max(0, spec.startOffset)
      : 0;
  const remaining = Math.max(0, hostSeconds - offset);
  const duration =
    typeof spec.duration === "number" && Number.isFinite(spec.duration) && spec.duration > 0
      ? Math.min(spec.duration, remaining)
      : remaining;
  return Math.max(0, duration);
}

/**
 * Flattens every effect a plan will put on the timeline into cost entries:
 * segment-scoped names (full segment), segment effect specs (their window),
 * and top-level plan effects (target segment window or whole timeline).
 */
export function collectPlanEffectEntries(plan: EditPlan): readonly EffectCostEntry[] {
  const timelineSec = planTimelineDurationSec(plan);
  const entries: EffectCostEntry[] = [];

  for (const segment of plan.segments) {
    const segSec = segmentDurationSec(segment);
    for (const type of segment.effects) entries.push({ type, durationSec: segSec });
    for (const spec of segment.effectSpecs ?? []) {
      entries.push({ type: spec.type, durationSec: specActiveSeconds(spec, segSec) });
    }
  }

  for (const effect of plan.effects) {
    const target =
      typeof effect.targetSegmentIndex === "number"
        ? plan.segments[effect.targetSegmentIndex]
        : undefined;
    const hostSec = target ? segmentDurationSec(target) : timelineSec;
    entries.push({ type: effect.type, durationSec: specActiveSeconds(effect, hostSec) });
  }

  return entries;
}

/**
 * Density target for a genre: the pacing preset (fast/medium/slow) with the
 * genre's own overrides applied on top. A genre with no explicit pacing falls
 * back to its rules.
 */
export function densityTarget(
  genre?: Genre,
  fallbackPacing: Genre["pacing"] = "medium",
): EditDensityTarget {
  // With no genre selected, the plan's own declared pacing is the fairest
  // baseline — a plan that calls itself "fast" is judged against the fast
  // floor instead of the medium one.
  const pacing = genre?.pacing ?? genre?.rules.pacing ?? fallbackPacing;
  return resolveDensityTarget(pacing, genre?.densityTarget);
}

/**
 * One brief for one bounded revision attempt. The style deviations are
 * phrased as measurable gaps; the density section lists concrete additions.
 * Keeping both in a single message is what makes the second plan a real edit
 * instead of a differently-broken first draft.
 */
export function buildRevisionBrief(
  styleScore: number,
  deviations: readonly string[],
  density: EditDensityReview,
): string {
  const lines: string[] = [];
  if (styleScore < 0.6) {
    lines.push(
      `Style match is ${styleScore.toFixed(2)} against the genre target. Deviations: ` +
      `${deviations.join("; ") || "bring the measurable style profile closer to target"}.`,
    );
  }
  lines.push(formatDensityBrief(density));
  return lines.join("\n\n");
}

export function measureEditPlanStyle(plan: EditPlan): StyleProfile {
  const targetDuration = plan.metadata.targetDuration > 0
    ? plan.metadata.targetDuration
    : plan.segments.reduce(
      (sum, segment) => sum + Math.max(0, segment.sourceEndTime - segment.sourceStartTime),
      0,
    );
  const shotDurations = plan.segments
    .map((segment) => Math.max(0, segment.sourceEndTime - segment.sourceStartTime))
    .sort((left, right) => left - right);
  // Normalize palettes to what the renderer will actually draw, so legacy
  // names ("hardCut", "warmth", "zoom-punch") measure the same way the style
  // target does instead of permanently tanking the score.
  const rawTransitionTypes = [...new Set(plan.transitions.map((transition) => transition.type))];
  const transitionPalette = canonicalizeTargetTransitions(rawTransitionTypes);
  const effectPalette = canonicalizeTargetEffects([
    ...new Set([
      ...plan.effects.map((effect) => effect.type),
      ...plan.segments.flatMap((segment) => segment.effects),
    ]),
  ]);
  // cutStyle uses the RAW names: hardCut entries still mean "hard cut" even
  // though they are not rendered as transitions.
  const cutStyle = rawTransitionTypes.length === 0
    // No transition entries means every junction is a cut — that IS a
    // hard-cut edit (plans no longer need to emit hardCut entries).
    ? plan.segments.length > 1 ? "hard" : "unknown"
    : rawTransitionTypes.every((type) => ["crossfade", "dipToBlack", "dipToWhite", "fade"].includes(type))
      ? "soft"
      : rawTransitionTypes.every((type) =>
        [
          "hardCut",
          "cut",
          "flash",
          "glitch",
          "whipPan",
          // Second-wave punch-throughs: they land ON the beat like a cut does,
          // so a plan built from them still reads as a hard-cut edit.
          "crossZoom",
          "zoomBlur",
          "motionSmear",
          "strobeCut",
          "impactShake",
          "vhsScan",
          "pixelSort",
          "filmRoll",
        ].includes(type),
      )
        ? "hard"
        : "mixed";

  return {
    version: "1.0.0",
    pacing: plan.metadata.pacing === "medium" ? "moderate" : plan.metadata.pacing,
    cutsPerMinute: targetDuration > 0 ? plan.segments.length / (targetDuration / 60) : 0,
    rhythmCurve: plan.segments.map(segmentDurationSec),
    medianShotDuration: shotDurations.length > 0
      ? shotDurations[Math.floor(shotDurations.length / 2)]!
      : 0,
    cutOnBeatRatio: null,
    effectDensity: targetDuration > 0 ? effectPalette.length / (targetDuration / 60) : 0,
    transitionDensity: targetDuration > 0 ? plan.transitions.length / (targetDuration / 60) : 0,
    textOverlayDensity: targetDuration > 0 ? plan.textElements.length / (targetDuration / 60) : 0,
    shotTypeDistribution: {},
    cutStyle,
    effectPalette,
    transitionPalette,
    detectedBpm: null,
    dialogueRatio: 0,
    musicRatio: plan.audioDecisions.some((decision) => decision.type === "music") ? 1 : 0,
    confidence: 1,
  };
}

function genreTarget(genre?: Genre): StyleProfileTarget | undefined {
  if (!genre) return undefined;
  const target = genre.styleProfile ?? {
    pacing: genre.pacing ?? genre.rules.pacing,
    cutsPerMinute: genre.cutsPerMinuteTarget,
    cutStyle: genre.rules.cutStyle,
    effectPalette: genre.effectPalette ?? genre.rules.effectPalette,
    transitionPalette: genre.transitionPalette ?? genre.rules.transitionPreference,
  };
  // Canonicalize target palettes with the same renderer-backed vocabulary the
  // plan is validated against, so a genre suggesting "hardCut"/"warmth" can be
  // matched by a plan that correctly emits no entry / "temperature".
  return {
    ...target,
    effectPalette: target.effectPalette
      ? canonicalizeTargetEffects(target.effectPalette)
      : target.effectPalette,
    transitionPalette: target.transitionPalette
      ? canonicalizeTargetTransitions(target.transitionPalette)
      : target.transitionPalette,
  };
}

function referenceTarget(value: unknown): StyleProfileTarget | undefined {
  const root = asRecord(value);
  const videos = Array.isArray(root?.videos) ? root.videos : [];
  const referenceVideo = videos.find((video) => asRecord(video)?.role === "reference") ?? videos[0];
  const profile = asRecord(asRecord(referenceVideo)?.styleProfile) ?? (Array.isArray(root?.shots) ? root : undefined);
  if (!profile) return undefined;
  const rhythmCurve = Array.isArray(profile.rhythmCurve) && profile.rhythmCurve.every((n) => typeof n === "number" && Number.isFinite(n) && n > 0)
    ? profile.rhythmCurve as number[] : undefined;

  return {
    pacing: asPacing(profile.pacing),
    rhythmCurve,
    cutsPerMinute: asRange(profile.cutsPerMinute),
    cutStyle: asCutStyle(profile.cutStyle),
    effectPalette: asStringArray(profile.effectPalette),
    transitionPalette: asStringArray(profile.transitionPalette),
  };
}

function mergeStyleTargets(
  base: StyleProfileTarget | undefined,
  override: StyleProfileTarget | undefined,
): StyleProfileTarget {
  return {
    ...base,
    ...override,
  };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function asStringArray(value: unknown): readonly string[] | undefined {
  return Array.isArray(value) && value.every((item) => typeof item === "string")
    ? value as string[]
    : undefined;
}

function asRange(value: unknown): readonly [number, number] | undefined {
  return Array.isArray(value) && value.length === 2 && value.every((item) => typeof item === "number")
    ? [value[0] as number, value[1] as number]
    : undefined;
}

function asPacing(value: unknown): StyleProfileTarget["pacing"] {
  return value === "fast" || value === "moderate" || value === "medium" || value === "slow" || value === "unknown"
    ? value
    : undefined;
}

function asCutStyle(value: unknown): StyleProfileTarget["cutStyle"] {
  return value === "hard" || value === "soft" || value === "mixed" || value === "unknown"
    ? value
    : undefined;
}