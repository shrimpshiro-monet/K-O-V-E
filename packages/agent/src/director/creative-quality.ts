/**
 * Creative-quality review.
 *
 * Why this module exists
 * ----------------------
 * The pre-existing pipeline conflates two different questions:
 *
 *   1. "Is this EditPlan structurally valid and does it realise the declared
 *      treatment?" — answered by `reviewEditPlan` (style/deviation) and
 *      `reviewMaterializedDraft` (execution fidelity).
 *   2. "Is this a good edit for the brief?" — a creative-judgment question
 *      that the density diagnostic *observes* but never *acts* on.
 *
 * The Curry showcase exposed the gap: a structurally valid plan scored 1.00 on
 * plan review and 1.00 on self-review with zero issues, yet its editorial
 * construction was substantially underdeveloped. Density deficiencies were
 * generated and then discarded; `needsRevision` stayed false and no revision
 * was applied.
 *
 * This module adds the missing creative-judgment stage. It is deliberately a
 * *pure function* over an EditPlan + prompt + (optional) CreativeDirection. It
 * never mutates the plan, never invents quotas, and never treats treatment
 * counts as quality requirements.
 *
 * What this module deliberately does NOT do
 * -----------------------------------------
 * - It does not infer narrative/emotional escalation from treatment density.
 *   `densityReview.profile.escalation` measures how many effects/moves/text
 *   fall in each third — a distribution of treatment, not a story arc. A
 *   restrained final moment can be a stronger payoff than an increasingly
 *   treated sequence. The arc is therefore not judged from treatment counts.
 * - It does not treat a long opening as weak on duration alone. A deliberate
 *   hold the brief asked for (e.g. gather → release → swish) is recognised via
 *   the segment rationale and the CreativeDirection's declared intent.
 * - It does not infer an unearned payoff from shot length or effect presence.
 *   A purposeful camera move or caption on the final shot is authored emphasis;
 *   a quiet ending with an articulated resolution is a deliberate choice.
 *
 * Editorial principles encoded here
 * ---------------------------------
 * - A structurally valid plan is not automatically a good edit.
 * - A brief-relevant creative weakness, judged against the brief's intent, can
 *   trigger a revision.
 * - Explicit creative restraint — hard cuts, no transitions, no music, natural
 *   audio — is respected: those absences are never treated as deficiencies.
 * - Deliberate, well-justified choices are not punished for being long, sparse
 *   or restrained.
 * - When rendered frames are unavailable, the visual review is reported as
 *   `"unavailable"` — never silently as a clean review.
 * - The function is single-pass and deterministic; it cannot loop.
 */

import type {
  CreativeDirection,
  EditPlan,
  RenderedFrameObservation,
  SpeedRampEasing,
} from "@kove-advanced/creation-schema";
import { computePlanPlacement } from "@kove-advanced/creation-schema";
import { EASING_FUNCTIONS, type EasingName } from "@kove-advanced/core/animation/easing-functions";

export type CreativeQualitySeverity = "minor" | "moderate" | "major";

export interface CreativeQualityDeviation {
  readonly code: string;
  readonly severity: CreativeQualitySeverity;
  /** Why this is a creative problem relative to the brief, not a count. */
  readonly rationale: string;
  /** Actionable, intent-preserving direction for a revision. */
  readonly directive: string;
}

export type VisualReviewStatus = "reviewed" | "unavailable";

export interface CreativeQualityReview {
  readonly score: number;
  readonly needsRevision: boolean;
  readonly deviations: readonly CreativeQualityDeviation[];
  readonly revisionBrief: string;
  readonly visualReviewStatus: VisualReviewStatus;
  /** Explicit constraints detected in the prompt, preserved for revision. */
  readonly explicitConstraints: readonly string[];
}

export interface ReviewCreativeQualityInput {
  readonly plan: EditPlan;
  readonly prompt?: string;
  readonly creativeDirection?: CreativeDirection | null;
  /** Rendered-frame observations, when the host can render timeline frames. */
  readonly renderedObservations?: readonly RenderedFrameObservation[];
}

/**
 * Language that signals a deliberate, sustained hold — the director chose to
 * let a moment play rather than cut early. A long opening carrying such
 * intent is not a weak hook.
 */
const DELIBERATE_HOLD_KEYWORDS = [
  "hold",
  "gather",
  "release",
  "swish",
  "sustain",
  "sustained",
  "linger",
  "dwell",
  "unhurried",
  "savor",
  "let it play",
  "let it breathe",
  "let it ride",
  "slow burn",
  "slow-burn",
];

/**
 * Language that signals a deliberate resolution — the director chose to land
 * the edit on a quiet or decisive ending. An untreated final shot carrying such
 * intent is an earned, deliberate payoff.
 */
const DELIBERATE_ENDING_KEYWORDS = [
  "resolve",
  "resolution",
  "land",
  "landing",
  "closing",
  "conclude",
  "conclusion",
  "finale",
  "payoff",
  "reveal",
  "rest",
  "end on",
  "close on",
];

/** Explicit-constraint phrases and the descriptor we surface for them. */
const EXPLICIT_CONSTRAINT_PATTERNS: readonly {
  readonly pattern: RegExp;
  readonly descriptor: string;
}[] = [
  { pattern: /no\s+transitions?\b/i, descriptor: "no transitions (hard cuts only)" },
  { pattern: /without\s+transitions?\b/i, descriptor: "no transitions (hard cuts only)" },
  { pattern: /hard\s+cuts?\b/i, descriptor: "hard cuts" },
  { pattern: /no\s+music\b/i, descriptor: "no added music" },
  { pattern: /natural\s+(audio|sound)\b/i, descriptor: "natural source audio" },
  { pattern: /source\s+audio\b/i, descriptor: "natural source audio" },
  { pattern: /no\s+effects?\b/i, descriptor: "no effects" },
  { pattern: /\brestraint\b/i, descriptor: "deliberate restraint" },
  { pattern: /\bminimal\b/i, descriptor: "deliberate restraint" },
  { pattern: /\bsubtle\b/i, descriptor: "deliberate restraint" },
  { pattern: /intentionally\s+(sparse|minimal|restrained|clean)/i, descriptor: "deliberate restraint" },
];

/**
 * Severity → score penalty. With a 0.7 revision threshold, a single `major`
 * (0.35 penalty → 0.65) falls below the line and triggers revision; a single
 * `moderate` (0.75) or `minor` (0.9) does not. This keeps severity semantics
 * consistent with revision behaviour: a major finding is revision-worthy on its
 * own; moderate/minor findings are advisory unless combined.
 */
const SEVERITY_PENALTY: Record<CreativeQualitySeverity, number> = {
  major: 0.35,
  moderate: 0.25,
  minor: 0.1,
};

const NEEDS_REVISION_THRESHOLD = 0.7;

/** Fraction of the edit treated as the opening "hook window". */
const HOOK_WINDOW_SECONDS = 2;

interface PlanTimelineShot {
  readonly index: number;
  /** Position in `plan.segments` — needed to recover which segment produced a
   *  shot after the shots are sorted chronologically. */
  readonly segmentIndex: number;
  readonly start: number;
  readonly end: number;
  readonly duration: number;
  readonly hasEffect: boolean;
  readonly hasCameraMove: boolean;
  readonly hasText: boolean;
  readonly hasRamp: boolean;
}

/**
 * The playback duration a segment actually occupies, mirroring the renderer's
 * own `SpeedEngine.getEffectiveDuration` semantics exactly (so the reviewer's
 * timeline does not disagree with the materialized playback):
 *
 * - A constant `speed` scales the source span: `sourceSpan / speed`.
 * - A `speedRamp` changes the rate continuously. Speed-ramp keyframe `time`
 *   values are **segment-relative** (`0..sourceSpan`) — the same coordinate
 *   system `normalizeEditPlan` and the renderer use, NOT absolute
 *   source-media timestamps. The playback duration is the integral of
 *   `1/speed` over `[0, sourceSpan]`.
 * - Each keyframe carries an `easing` applied to the **speed-value**
 *   interpolation (`speed = kf1.speed + (kf2.speed - kf1.speed) * eased`),
 *   not the time mapping. We integrate numerically with the renderer's easing
 *   functions rather than assuming a linear curve, so an eased ramp is not
 *   miscomputed as if it were linear.
 * - Freeze frames are deliberately NOT added here. The renderer's
 *   `getEffectiveDuration` does not include them either: a freeze frame holds
 *   a source frame for its own `duration` at an output-time `startTime`,
 *   extending the *playback* timeline via `getSourceTimeAtPlaybackTime`, not
 *   the source-playback integral. Summing freeze durations would overstate the
 *   segment's source-playback duration and is not how the renderer sizes it.
 *
 * Reconstructing the timeline with the raw source span would misplace the
 * shot's true playback end and misjudge whether it carries an authored
 * emphasis or a deliberate hold.
 */
function effectiveShotDuration(segment: EditPlan["segments"][number]): number {
  const sourceDuration = Math.max(0, segment.sourceEndTime - segment.sourceStartTime);
  const ramp = segment.speedRamp;
  if (!ramp) {
    return sourceDuration / (segment.speed && segment.speed > 0 ? segment.speed : 1);
  }
  // Keyframe times are segment-relative (0..sourceDuration); integrate over
  // that interval. Mirror the renderer's numerical integration (1000 steps).
  const keyframes = [...ramp.keyframes].sort((a, b) => a.time - b.time);
  if (keyframes.length === 0) {
    return sourceDuration / (segment.speed && segment.speed > 0 ? segment.speed : 1);
  }
  const steps = 1000;
  const dt = sourceDuration / steps;
  let timeline = 0;
  for (let i = 0; i < steps; i++) {
    const t = i * dt;
    timeline += dt / speedAtSourceTime(keyframes, t);
  }
  return timeline;
}

/**
 * The playback speed at a segment-relative source time, mirroring the
 * renderer's `SpeedEngine.getSpeedAtSourceTime`: clamp to the first/last
 * keyframe outside the range, and between keyframes interpolate the speed
 * value using the *leading* keyframe's easing (defaulting to linear, the same
 * default the materializer applies when persisting a ramp).
 */
function speedAtSourceTime(
  keyframes: ReadonlyArray<{ time: number; speed: number; easing?: SpeedRampEasing }>,
  sourceTime: number,
): number {
  const first = keyframes[0]!;
  const last = keyframes[keyframes.length - 1]!;
  if (sourceTime <= first.time) return first.speed;
  if (sourceTime >= last.time) return last.speed;
  for (let i = 0; i < keyframes.length - 1; i++) {
    const kf1 = keyframes[i]!;
    const kf2 = keyframes[i + 1]!;
    if (sourceTime >= kf1.time && sourceTime <= kf2.time) {
      const duration = kf2.time - kf1.time;
      const linearProgress = duration > 0 ? (sourceTime - kf1.time) / duration : 0;
      const easingName = (kf1.easing ?? "linear") as EasingName;
      const easingFn = EASING_FUNCTIONS[easingName];
      const easedProgress = easingFn ? easingFn(Math.max(0, Math.min(1, linearProgress))) : linearProgress;
      return kf1.speed + (kf2.speed - kf1.speed) * easedProgress;
    }
  }
  return first.speed;
}

/**
 * The actual timeline extent a segment occupies — what `shot.end` must be for
 * the reviewer's reconstructed timeline to match the materialized playback.
 *
 * This is distinct from `effectiveShotDuration` (which mirrors the renderer's
 * `SpeedEngine.getEffectiveDuration`, the *source-playback* integral and
 * deliberately excludes freeze frames). Freeze frames hold a source frame for
 * their own `duration` at an output-time `startTime`: `getSourceTimeAtPlaybackTime`
 * returns the held frame during `[startTime, startTime+duration)` and maps
 * `adjustedTime = playbackTime − Σ(completed freeze holds)` through the
 * variable-speed curve otherwise. Each freeze therefore inserts `duration`
 * seconds of playback into the timeline, so the actual extent is the
 * source-playback integral plus the freeze holds.
 *
 * A freeze positioned beyond the natural variable-speed end adds a tail hold
 * (the source is clamped at `sourceDuration` until the freeze starts), so the
 * extent is at least the end of the last freeze. Taking the max with the last
 * freeze's end keeps the reconstruction faithful when a freeze sits past the
 * source-playback end, not just when it sits inside it.
 */
function timelineExtent(segment: EditPlan["segments"][number]): number {
  const sourcePlayback = effectiveShotDuration(segment);
  const freezes = segment.speedRamp?.freezeFrames ?? [];
  if (freezes.length === 0) return sourcePlayback;
  const sumFreeze = freezes.reduce((sum, freeze) => sum + Math.max(0, freeze.duration), 0);
  const lastFreezeEnd = freezes.reduce(
    (max, freeze) => Math.max(max, freeze.startTime + Math.max(0, freeze.duration)),
    0,
  );
  return Math.max(sourcePlayback + sumFreeze, lastFreezeEnd);
}

export interface PlanTimeline {
  readonly shots: readonly PlanTimelineShot[];
  readonly totalDuration: number;
  readonly hookWindow: number;
}

/**
 * Reconstruct the plan's timeline using the real placement semantics
 * (`computePlanPlacement`): explicit `targetPosition`, transition butt-joins,
 * and per-track placement. This preserves gaps the plan asked for and allows
 * overlaps across tracks, rather than assuming every shot starts immediately
 * after the previous one. Text-to-shot association uses the same coordinates.
 *
 * Placement vs. playback extent: each shot's `start` comes from
 * `computePlanPlacement`, which sizes track ends from the *source span* — the
 * same placement the materializer uses to lay clips down. Each shot's
 * `end`/`duration` use `timelineExtent`, the actual *playback* extent (source
 * span scaled by speed, the 1/speed integral for a ramp, plus freeze-frame
 * holds). For a speed-adjusted segment these two disagree: a slow ramp's
 * playback can extend past the source-span box, and an implicitly-placed next
 * segment starts at the source-span track end. That overlap is real renderer
 * behaviour, so the reviewer represents it (the slow shot's playback end may
 * sit past the next shot's start) rather than masking it by forcing a
 * source-span duration. Freeze frames extend the extent at their output-time
 * positions, so a shot with freezes ends later than its source-playback
 * integral alone would suggest.
 *
 * Pure: reads only the plan, returns a timeline view. The plan is not mutated.
 */
export function buildPlanTimeline(plan: EditPlan): PlanTimeline {
  const positions = computePlanPlacement(plan);
  const shots: PlanTimelineShot[] = plan.segments.map((segment, index) => {
    const duration = timelineExtent(segment);
    const start = positions[index] ?? 0;
    const end = start + duration;
    const hasEffect =
      segment.effects.length > 0 || (segment.effectSpecs?.length ?? 0) > 0;
    const hasCameraMove = (segment.cameraMoves?.length ?? 0) > 0;
    const hasRamp = segment.speedRamp !== undefined;
    // Text associates to a shot by interval overlap: a caption that begins
    // before the shot but is visible during part of it counts, and a caption
    // that begins after the shot has ended does not. Start-time-only matching
    // would miss captions that straddle a shot boundary.
    const hasText = plan.textElements.some((text) => {
      const textStart = text.startTime;
      const textEnd = textStart + Math.max(0, text.duration);
      return textStart < end - 0.001 && textEnd > start + 0.001;
    });
    return { index, segmentIndex: index, start, end, duration, hasEffect, hasCameraMove, hasText, hasRamp };
  });

  // Shots are ordered by their real timeline position, not by their position
  // in `plan.segments`. The reviewer treats `shots[0]` as the opening and the
  // last element as the ending; those must be the chronologically first and
  // last shots for the hook/payoff judgements to describe the actual edit.
  shots.sort((a, b) =>
    a.start !== b.start ? a.start - b.start : a.segmentIndex - b.segmentIndex,
  );

  const totalDuration = shots.reduce((max, shot) => Math.max(max, shot.end), 0);
  const hookWindow =
    totalDuration > 0 && totalDuration < 8
      ? Math.max(HOOK_WINDOW_SECONDS, totalDuration * 0.35)
      : HOOK_WINDOW_SECONDS;

  return { shots, totalDuration, hookWindow };
}

function containsAny(text: string, hints: readonly string[]): boolean {
  return hints.some((hint) => text.includes(hint));
}

/** Detect explicit creative constraints in the prompt text. */
function detectExplicitConstraints(prompt: string | undefined): string[] {
  if (!prompt) return [];
  const seen = new Set<string>();
  for (const { pattern, descriptor } of EXPLICIT_CONSTRAINT_PATTERNS) {
    if (pattern.test(prompt) && !seen.has(descriptor)) {
      seen.add(descriptor);
    }
  }
  return [...seen];
}

/** Which creative-intent dimensions the brief expects. */
interface CreativeIntent {
  readonly hookCritical: boolean;
  readonly payoffCritical: boolean;
}

function resolveCreativeIntent(
  plan: EditPlan,
  prompt: string | undefined,
  creativeDirection: CreativeDirection | null | undefined,
): CreativeIntent {
  const promptText = (prompt ?? "").toLowerCase();
  const genre = (plan.metadata.genre ?? "").toLowerCase();
  const combined = `${promptText} ${genre}`;

  // The CreativeDirection's declared sequence roles are authoritative when
  // present: a direction that names a hook/payoff role means the brief expects
  // one, regardless of prompt wording.
  const roles = new Set(
    (creativeDirection?.sequence ?? [])
      .map((item) => item.role)
      .filter((role): role is "hook" | "payoff" => role === "hook" || role === "payoff"),
  );

  const fastPacing = plan.metadata.pacing === "fast";
  const performanceGenre = /sports|performance|music-video|dance|action/.test(genre);

  const hookCritical =
    roles.has("hook") ||
    fastPacing ||
    performanceGenre ||
    containsAny(combined, HOOK_CRITICAL_HINTS);
  const payoffCritical =
    roles.has("payoff") ||
    performanceGenre ||
    containsAny(combined, PAYOFF_CRITICAL_HINTS);

  return { hookCritical, payoffCritical };
}

/** Words/phrases that signal the brief expects a strong opening. */
const HOOK_CRITICAL_HINTS = [
  "showcase",
  "countdown",
  "performance",
  "hook",
  "tiktok",
  "viral",
  "reel",
  "short",
  "sports",
  "montage",
  "highlight",
  "hype",
];

/** Words/phrases that signal the brief expects a clear payoff/ending. */
const PAYOFF_CRITICAL_HINTS = [
  "payoff",
  "climax",
  "ending",
  "finale",
  "reveal",
  "showcase",
  "countdown",
  "performance",
];

/**
 * Does the opening articulate a deliberate, sustained hold? Reads the
 * chronologically-first segment's rationale and the CreativeDirection's
 * declared opening intent. A long opening carrying this intent is a chosen
 * choice, not a weak hook.
 */
function hasDeliberateOpeningIntent(
  plan: EditPlan,
  creativeDirection: CreativeDirection | null | undefined,
  openingSegmentIndex: number,
): boolean {
  const first = plan.segments[openingSegmentIndex];
  const rationale = (first?.rationale ?? "").toLowerCase();
  const firstSequence = creativeDirection?.sequence?.[0];
  const interpretation = (firstSequence?.interpretation ?? "").toLowerCase();
  const text = `${rationale} ${interpretation}`;
  return DELIBERATE_HOLD_KEYWORDS.some((keyword) => text.includes(keyword));
}

/**
 * Does the ending articulate a deliberate resolution? Reads the
 * chronologically-last segment's rationale and the CreativeDirection's
 * declared closing intent. An untreated final shot carrying this intent is an
 * earned, deliberate payoff.
 */
function hasDeliberateEndingIntent(
  plan: EditPlan,
  creativeDirection: CreativeDirection | null | undefined,
  endingSegmentIndex: number,
): boolean {
  const last = plan.segments[endingSegmentIndex];
  const rationale = (last?.rationale ?? "").toLowerCase();
  const lastSequence = creativeDirection?.sequence?.[creativeDirection.sequence.length - 1];
  const interpretation = (lastSequence?.interpretation ?? "").toLowerCase();
  const text = `${rationale} ${interpretation}`;
  return DELIBERATE_ENDING_KEYWORDS.some((keyword) => text.includes(keyword));
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

/**
 * Assess the creative quality of an EditPlan against its brief.
 *
 * Pure: reads only its arguments, returns a review object. The plan is never
 * mutated. The result feeds the revision gate alongside the existing style and
 * self reviews; it is advisory everywhere except where `needsRevision` is true.
 */
export function reviewCreativeQuality(
  input: ReviewCreativeQualityInput,
): CreativeQualityReview {
  const { plan, prompt, creativeDirection, renderedObservations } = input;

  const explicitConstraints = detectExplicitConstraints(prompt);
  const intent = resolveCreativeIntent(plan, prompt, creativeDirection);
  const timeline = buildPlanTimeline(plan);
  const { shots, hookWindow } = timeline;

  const deviations: CreativeQualityDeviation[] = [];

  // ---- Hook: does the opening serve a hook-critical brief? ---------------
  // A long opening is only a weak hook when the brief expects a strong opening
  // AND the long hold carries no deliberate intent. Duration alone never
  // establishes hook quality: a deliberate gather → release → swish hold the
  // brief asked for is a chosen choice, not a weak hook. A medium-length
  // opening with no cut in the hook window and no deliberate intent earns a
  // minor note that the opening could land its beat sooner.
  if (intent.hookCritical && shots.length >= 2) {
    const first = shots[0]!;
    const deliberateHold = hasDeliberateOpeningIntent(plan, creativeDirection, first.segmentIndex);
    if (!deliberateHold) {
      if (first.duration > hookWindow * 2) {
        deviations.push({
          code: "weak_hook",
          severity: "major",
          rationale:
            `The brief expects a strong opening, but the first shot is a ` +
            `${first.duration.toFixed(1)}s hold that runs far past the ${hookWindow.toFixed(1)}s hook ` +
            `window, and nothing in the plan or creative direction articulates why it should hold that ` +
            `long, so the edit never lands an opening beat.`,
          directive:
            `Either justify the hold in the opening choice (and keep it if the footage earns it), or ` +
            `rework the opening so the first ${hookWindow.toFixed(1)}s lands a deliberate beat — a cut, ` +
            `caption or camera emphasis that serves the brief. Keep the hard-cut / no-transition approach; ` +
            `the fix is about the opening choice, not about adding transitions or effects.`,
        });
      } else if (first.duration > hookWindow) {
        deviations.push({
          code: "thin_opening",
          severity: "minor",
          rationale:
            `The brief expects a strong opening, but the first shot is ` +
            `${first.duration.toFixed(1)}s with no cut inside the ${hookWindow.toFixed(1)}s hook window ` +
            `and no articulated reason for the hold, so the opening could land its beat sooner.`,
          directive:
            `Tighten the opening so a beat lands within the first ${hookWindow.toFixed(1)}s — a cut, ` +
            `caption or camera emphasis — unless the footage specifically earns the current hold.`,
        });
      }
    }
  }

  // ---- Payoff: is the ending earned? -------------------------------------
  // The payoff is unearned only when the brief expects one, the final shot
  // carries no authored emphasis at all (no effect, camera move, text or ramp),
  // and the plan does not articulate a deliberate resolution. A purposeful
  // camera move or caption on the final shot is authored emphasis; a quiet
  // ending with an articulated resolution is a deliberate choice. Shot length
  // and effect presence alone never establish whether a payoff is earned.
  if (intent.payoffCritical && shots.length >= 2) {
    const last = shots[shots.length - 1]!;
    const hasAuthoredEmphasis =
      last.hasEffect || last.hasCameraMove || last.hasText || last.hasRamp;
    const deliberateEnding = hasDeliberateEndingIntent(plan, creativeDirection, last.segmentIndex);
    if (!hasAuthoredEmphasis && !deliberateEnding) {
      deviations.push({
        code: "unearned_payoff",
        severity: "moderate",
        rationale:
          `The brief expects a payoff, but the final shot carries no effect, camera move, text or ` +
          `ramp, and the plan does not articulate a deliberate resolution, so the ending is not earned.`,
        directive:
          `Give the final shot a deliberate emphasis that resolves the brief — a purposeful camera move, ` +
          `a caption, or a cut choice — or articulate why the quiet ending is the intended resolution.`,
      });
    }
  }

  // No treatment-count deviation exists here. The reviewer never requires a
  // minimum number of effects, transitions, camera moves, text or ramps: an
  // edit with no effects can be excellent, and explicit restraint is respected.
  // The only findings above are coherence weaknesses judged against the brief's
  // intent (hook, payoff), never stylistic quotas.

  let score = 1;
  for (const deviation of deviations) {
    score -= SEVERITY_PENALTY[deviation.severity];
  }
  score = clamp01(score);

  const needsRevision = score < NEEDS_REVISION_THRESHOLD;
  const visualReviewStatus: VisualReviewStatus =
    renderedObservations && renderedObservations.length > 0 ? "reviewed" : "unavailable";

  const revisionBrief = buildRevisionBrief(deviations, explicitConstraints, intent, needsRevision);

  return {
    score: Math.round(score * 1000) / 1000,
    needsRevision,
    deviations,
    revisionBrief,
    visualReviewStatus,
    explicitConstraints,
  };
}

function buildRevisionBrief(
  deviations: readonly CreativeQualityDeviation[],
  explicitConstraints: readonly string[],
  intent: CreativeIntent,
  needsRevision: boolean,
): string {
  if (!needsRevision) {
    return "Creative review: the edit serves its brief. No creative revision required.";
  }
  const lines: string[] = [
    "## Internal creative review — revise once to serve the brief better",
    "",
    "The EditPlan is structurally valid, but the creative review found brief-relevant weaknesses.",
  ];
  if (explicitConstraints.length > 0) {
    lines.push(
      `Preserve these explicit constraints from the original brief: ${explicitConstraints.join("; ")}.`,
    );
  }
  if (intent.hookCritical || intent.payoffCritical) {
    const expected: string[] = [];
    if (intent.hookCritical) expected.push("a strong opening");
    if (intent.payoffCritical) expected.push("an earned payoff");
    lines.push(`The brief expects: ${expected.join(", ")}.`);
  }
  lines.push("");
  lines.push("Address the following, keeping every choice that already works:");
  for (const deviation of deviations) {
    lines.push(`- [${deviation.severity}] ${deviation.rationale} Fix: ${deviation.directive}`);
  }
  lines.push("");
  lines.push(
    "Do not add effects, transitions, text or camera moves to satisfy a quota. Fix only the creative " +
      "weaknesses named above while preserving the original intent and explicit constraints.",
  );
  return lines.join("\n");
}
