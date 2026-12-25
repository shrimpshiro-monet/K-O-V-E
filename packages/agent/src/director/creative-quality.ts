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
 * construction was substantially underdeveloped (3 shots, 0 effects, 0
 * transitions, falling treatment density, a 12s static opening on a
 * hook-critical sports-showcase brief). Density deficiencies were generated and
 * then discarded; `needsRevision` stayed false and no revision was applied.
 *
 * This module adds the missing creative-judgment stage. It is deliberately a
 * *pure function* over an EditPlan + prompt + (optional) CreativeDirection and
 * density review. It never mutates the plan, never invents quotas, and never
 * treats treatment counts as quality requirements.
 *
 * Editorial principles encoded here
 * ---------------------------------
 * - A structurally valid plan is not automatically a good edit (Test 1).
 * - A brief-relevant creative weakness (weak hook, falling arc, unearned
 *   payoff, no editorial voice) can trigger a revision (Test 2/6).
 * - Explicit creative restraint — hard cuts, no transitions, no music, natural
 *   audio — is respected: those absences are never treated as deficiencies
 *   (Test 3). Generic genre recommendations never manufacture a revision.
 * - Deliberate restraint that *serves* the brief is acceptable (Test 5).
 * - When rendered frames are unavailable, the visual review is reported as
 *   `"unavailable"` — never silently as a clean review (Test 4).
 * - The revision brief preserves the original intent and explicit constraints
 *   so a revision does not replace the edit with a generic recipe (Test 7).
 * - The function is single-pass and deterministic; it cannot loop (Test 8).
 */

import type {
  CreativeDirection,
  EditDensityReview,
  EditPlan,
  RenderedFrameObservation,
} from "@kove-advanced/creation-schema";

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
  /** Density review from `reviewEditPlan`; used for escalation/hook signals. */
  readonly densityReview?: EditDensityReview;
  /** Rendered-frame observations, when the host can render timeline frames. */
  readonly renderedObservations?: readonly RenderedFrameObservation[];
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
  "hype-",
];

/** Words/phrases that signal the brief expects a building arc. */
const ARC_CRITICAL_HINTS = [
  "build",
  "escalate",
  "rising",
  "arc",
  "journey",
  "build-up",
  "climax",
  "payoff",
  "showcase",
  "countdown",
  "performance",
  "montage",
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
  { pattern: /\bno\s+build\b/i, descriptor: "steady pacing (no build)" },
  { pattern: /\bsteady\s+(pacing|pace)\b/i, descriptor: "steady pacing (no build)" },
  { pattern: /\bflat\s+(pacing|pace|arc)\b/i, descriptor: "steady pacing (no build)" },
];

/** Severity → score penalty. Keeps the threshold (0.6) meaningful. */
const SEVERITY_PENALTY: Record<CreativeQualitySeverity, number> = {
  major: 0.35,
  moderate: 0.25,
  minor: 0.1,
};

const NEEDS_REVISION_THRESHOLD = 0.6;

/** Fraction of the edit treated as the opening "hook window". */
const HOOK_WINDOW_SECONDS = 2;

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

interface PlanTimeline {
  /** Segments in timeline order with computed start/duration. */
  readonly shots: readonly {
    readonly index: number;
    readonly start: number;
    readonly duration: number;
    readonly hasEffect: boolean;
    readonly hasCameraMove: boolean;
    readonly hasText: boolean;
    readonly hasRamp: boolean;
  }[];
  readonly totalDuration: number;
  readonly hookWindow: number;
}

/**
 * Reconstruct a minimal timeline from the plan so the creative review can judge
 * the opening, the arc, and the payoff without mutating the plan. Uses source
 * segment spans and sequential placement; this is an assessment proxy, not a
 * render.
 */
function buildPlanTimeline(plan: EditPlan): PlanTimeline {
  const ordered = [...plan.segments].map((segment, index) => ({
    index,
    segment,
  }));
  // Honour an explicit target position when present, otherwise keep order.
  ordered.sort((a, b) => {
    const ta = a.segment.targetPosition ?? Number.MAX_SAFE_INTEGER;
    const tb = b.segment.targetPosition ?? Number.MAX_SAFE_INTEGER;
    if (ta !== tb) return ta - tb;
    return a.index - b.index;
  });

  let cursor = 0;
  const shots = ordered.map(({ index, segment }) => {
    const duration = Math.max(0, segment.sourceEndTime - segment.sourceStartTime);
    const start = cursor;
    cursor += duration;
    const hasEffect =
      segment.effects.length > 0 || (segment.effectSpecs?.length ?? 0) > 0;
    const hasCameraMove = (segment.cameraMoves?.length ?? 0) > 0;
    const hasRamp = segment.speedRamp !== undefined;
    const hasText = plan.textElements.some(
      (text) => text.startTime >= start - 0.001 && text.startTime < start + duration + 0.001,
    );
    return { index, start, duration, hasEffect, hasCameraMove, hasText, hasRamp };
  });

  const totalDuration = shots.reduce((sum, shot) => sum + shot.duration, 0);
  const hookWindow =
    totalDuration > 0 && totalDuration < 8
      ? Math.max(HOOK_WINDOW_SECONDS, totalDuration * 0.35)
      : HOOK_WINDOW_SECONDS;

  return { shots, totalDuration, hookWindow };
}

/** Which creative-intent dimensions the brief expects. */
interface CreativeIntent {
  readonly hookCritical: boolean;
  readonly arcCritical: boolean;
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
  const arcCritical =
    fastPacing ||
    performanceGenre ||
    containsAny(combined, ARC_CRITICAL_HINTS);
  const payoffCritical =
    roles.has("payoff") ||
    performanceGenre ||
    containsAny(combined, PAYOFF_CRITICAL_HINTS);

  return { hookCritical, arcCritical, payoffCritical };
}

/** Whether an explicit constraint justifies suppressing a given weakness. */
function isSuppressed(
  constraint: string,
  code: string,
): boolean {
  // Stylistic constraints (hard cuts, no transitions, no music, natural audio)
  // never suppress coherence weaknesses — they only suppress treatment-count
  // concerns, which this module does not assert in the first place. They are
  // surfaced so the revision brief can preserve them.
  if (constraint === "no effects" || constraint === "deliberate restraint") {
    // Even under restraint, a hook-critical brief still needs an opening that
    // serves it. Restraint suppresses only the "no editorial voice at all"
    // extreme, never hook/arc/payoff coherence.
    if (code === "no_treatment_voice") return true;
  }
  if (constraint === "steady pacing (no build)") {
    if (code === "falling_arc" || code === "flat_arc") return true;
  }
  return false;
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
  const { plan, prompt, creativeDirection, densityReview, renderedObservations } = input;

  const explicitConstraints = detectExplicitConstraints(prompt);
  const intent = resolveCreativeIntent(plan, prompt, creativeDirection);
  const timeline = buildPlanTimeline(plan);
  const { shots, totalDuration, hookWindow } = timeline;

  const deviations: CreativeQualityDeviation[] = [];

  // ---- Hook: does the opening serve a hook-critical brief? ---------------
  // A weak hook is a genuine creative weakness only when the brief expects one
  // AND the opening is a long static hold: the first shot runs far past the
  // hook window with no cut, so the edit never lands an opening beat. A single
  // caption or effect on a 12s hold does not make it a strong hook — the hook
  // window is about establishing momentum quickly. A short opening shot (even
  // untreated) on a non-hook brief is fine and never flagged here.
  if (intent.hookCritical && shots.length >= 2) {
    const first = shots[0]!;
    const longHold = first.duration > hookWindow * 2;
    if (longHold) {
      deviations.push({
        code: "weak_hook",
        severity: "major",
        rationale:
          `The brief expects a strong opening, but the first shot is a ` +
          `${first.duration.toFixed(1)}s hold that runs far past the ${hookWindow.toFixed(1)}s hook ` +
          `window with no cut, so the edit never lands an opening beat.`,
        directive:
          `Rework the opening so the first ${hookWindow.toFixed(1)}s earns attention: open on the ` +
          `strongest available footage with a deliberate cut, caption or camera emphasis that serves ` +
          `the brief. Keep the hard-cut / no-transition approach — the fix is about the opening choice ` +
          `and emphasis, not about adding transitions or effects.`,
      });
    }
  }

  // ---- Arc: does the edit build where the brief expects it to? ------------
  // Escalation comes from the density review when available; otherwise infer a
  // simple rising/flat/falling signal from per-shot treatment counts.
  const escalation = resolveEscalation(densityReview, shots, totalDuration);
  if (intent.arcCritical && shots.length >= 2) {
    if (escalation === "falling") {
      deviations.push({
        code: "falling_arc",
        severity: "moderate",
        rationale:
          `The brief expects the edit to build, but treatment intensity falls across the ` +
          `timeline, so momentum drains instead of accumulating toward the payoff.`,
        directive:
          `Re-balance the arc so later shots carry at least as much emphasis as earlier ones: ` +
          `give the closing beats a deliberate cut, caption or camera choice that escalates. ` +
          `Do not add transitions or music — escalate through shot choice and emphasis.`,
      });
    } else if (escalation === "flat" && shots.length >= 3) {
      deviations.push({
        code: "flat_arc",
        severity: "minor",
        rationale:
          `The brief expects a building arc, but treatment intensity is flat throughout, ` +
          `so the edit has no sense of progression.`,
        directive:
          `Add a gentle sense of escalation across the edit by varying shot length and emphasis ` +
          `so the closing beats feel earned. Keep the existing restraint; this is about shape, not density.`,
      });
    }
  }

  // ---- Payoff: is the ending earned? -------------------------------------
  // The payoff is unearned when the brief expects one, the final shot is the
  // longest, it carries no effect (the strongest emphasis signal), and the arc
  // is not rising — a caption on a long, un-effected final shot with falling
  // momentum does not earn the payoff. A rising arc or an effected final shot
  // counts as earned.
  if (intent.payoffCritical && shots.length >= 2) {
    const last = shots[shots.length - 1]!;
    const longestShot = shots.reduce(
      (max, shot) => (shot.duration > max.duration ? shot : max),
      shots[0]!,
    );
    const hasEmphasisElsewhere = shots.some(
      (shot) => shot !== last && (shot.hasEffect || shot.hasText || shot.hasCameraMove),
    );
    if (
      last === longestShot &&
      !last.hasEffect &&
      escalation !== "rising" &&
      hasEmphasisElsewhere
    ) {
      deviations.push({
        code: "unearned_payoff",
        severity: "moderate",
        rationale:
          `The brief expects a payoff, but the final shot is the longest, carries no effect, ` +
          `and the arc is ${escalation}, so the ending is not earned.`,
        directive:
          `Give the final shot a deliberate emphasis (an effect, a decisive camera choice, or a cut ` +
          `choice) that resolves the brief, so the payoff is earned rather than assumed.`,
      });
    }
  }

  // ---- Editorial voice: is there any authored choice at all? -------------
  // Only fires for hook-critical / showcase briefs where the plan is a flat
  // sequence of raw clips with zero authored treatment. A restrained edit that
  // still makes deliberate choices is never flagged here.
  if (intent.hookCritical && shots.length > 0) {
    const authoredShots = shots.filter(
      (shot) => shot.hasEffect || shot.hasCameraMove || shot.hasText || shot.hasRamp,
    ).length;
    if (authoredShots === 0) {
      deviations.push({
        code: "no_treatment_voice",
        severity: "major",
        rationale:
          `The brief expects an authored edit, but no shot carries any effect, camera move, ` +
          `text or ramp — the plan is a flat sequence of raw clips with no editorial voice.`,
        directive:
          `Introduce at least one deliberate authored choice per phase that serves the brief ` +
          `(a purposeful camera move, a caption, or a cut choice). This is about intent, not quota.`,
      });
    }
  }

  // Suppress weaknesses that an explicit constraint fully justifies.
  const effective = deviations.filter(
    (deviation) => !explicitConstraints.some((c) => isSuppressed(c, deviation.code)),
  );

  let score = 1;
  for (const deviation of effective) {
    score -= SEVERITY_PENALTY[deviation.severity];
  }
  score = clamp01(score);

  const needsRevision = score < NEEDS_REVISION_THRESHOLD;
  const visualReviewStatus: VisualReviewStatus =
    renderedObservations && renderedObservations.length > 0 ? "reviewed" : "unavailable";

  const revisionBrief = buildRevisionBrief(effective, explicitConstraints, intent, needsRevision);

  return {
    score: Math.round(score * 1000) / 1000,
    needsRevision,
    deviations: effective,
    revisionBrief,
    visualReviewStatus,
    explicitConstraints,
  };
}

/** Derive an escalation signal from the density review or, failing that, the plan. */
function resolveEscalation(
  densityReview: EditDensityReview | undefined,
  shots: PlanTimeline["shots"],
  totalDuration: number,
): "rising" | "flat" | "falling" {
  if (densityReview) {
    return densityReview.profile.escalation;
  }
  // Fallback: compare treatment emphasis across the first and last thirds.
  if (shots.length < 2 || totalDuration <= 0) return "flat";
  const third = totalDuration / 3;
  const emphasis = (shot: (typeof shots)[number]) =>
    (shot.hasEffect ? 1 : 0) + (shot.hasCameraMove ? 1 : 0) + (shot.hasText ? 1 : 0) + (shot.hasRamp ? 1 : 0);
  const firstThird = shots
    .filter((shot) => shot.start < third)
    .reduce((sum, shot) => sum + emphasis(shot), 0);
  const lastThird = shots
    .filter((shot) => shot.start >= totalDuration - third)
    .reduce((sum, shot) => sum + emphasis(shot), 0);
  if (lastThird > firstThird * 1.15) return "rising";
  if (lastThird < firstThird * 0.85) return "falling";
  return "flat";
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
  if (intent.hookCritical || intent.arcCritical || intent.payoffCritical) {
    const expected: string[] = [];
    if (intent.hookCritical) expected.push("a strong opening");
    if (intent.arcCritical) expected.push("a building arc");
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
