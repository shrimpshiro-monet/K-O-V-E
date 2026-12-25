import { describe, expect, it } from "vitest";
import type {
  EditDensityReview,
  EditPlan,
  RenderedFrameObservation,
} from "@kove-advanced/creation-schema";
import { reviewCreativeQuality } from "./creative-quality";

/**
 * Regression tests for the creative-quality review.
 *
 * These cover the gap exposed by the Curry showcase: a structurally valid
 * EditPlan scored 1.00 on plan review and 1.00 on self-review with zero issues,
 * yet its editorial construction was substantially underdeveloped. The system
 * confused a valid plan with a good edit. These tests pin the fix: creative
 * judgment is separated from structural validity, explicit restraint is
 * respected, unavailable visual review is reported honestly, and revisions stay
 * bounded and intent-preserving.
 */

function makeDensityReview(escalation: "rising" | "flat" | "falling"): EditDensityReview {
  return {
    profile: {
      targetDuration: 45,
      shotCount: 3,
      shotsPerMinute: 4,
      medianShotDuration: 13.5,
      shortestShotDuration: 12,
      longestShotDuration: 19.5,
      shotLengthContrast: 1.6,
      treatedShotRatio: 0.33,
      effectHits: 0,
      effectHitsPerMinute: 0,
      distinctEffectTypes: 0,
      transitionCount: 0,
      distinctTransitionTypes: 0,
      textCount: 3,
      textsPerMinute: 4,
      distinctTextAnimations: 1,
      speedRampCount: 0,
      freezeFrameCount: 0,
      cameraMoveCount: 1,
      cameraMoveRatio: 0.33,
      distinctCameraMoves: 1,
      layoutVariety: 0,
      sfxHits: 0,
      audioLayers: 0,
      motionMomentCount: 0,
      hookShots: 0,
      hookWindow: 2,
      onBeatCutRatio: null,
      phaseIntensity: escalation === "rising" ? [1, 2, 3] : escalation === "falling" ? [3, 2, 1] : [2, 2, 2],
      escalation,
    },
    target: {},
    score: escalation === "rising" ? 0.9 : escalation === "falling" ? 0.4 : 0.6,
    deficiencies: [],
    summary: `density ${escalation}`,
  };
}

function segment(
  index: number,
  start: number,
  end: number,
  extra: Partial<EditPlan["segments"][number]> = {},
) {
  return {
    sourceVideoId: "video-1",
    sourceStartTime: start,
    sourceEndTime: end,
    targetPosition: index,
    effects: [],
    rationale: `shot ${index}`,
    ...extra,
  };
}

function basePlan(overrides: Partial<EditPlan> = {}): EditPlan {
  return {
    segments: [],
    textElements: [],
    effects: [],
    transitions: [],
    audioDecisions: [],
    metadata: {
      targetDuration: 45,
      targetPlatform: "tiktok",
      genre: "sports",
      pacing: "fast",
      rationale: "test",
    },
    ...overrides,
  };
}

/** The committed Curry-style plan: valid, but creatively underdeveloped. */
function curryPlan(): EditPlan {
  return basePlan({
    segments: [
      segment(0, 6, 18),
      segment(1, 23, 36.5),
      segment(2, 41, 60.5, {
        cameraMoves: [{ move: "slow-push" }],
      }),
    ],
    textElements: [
      { content: "hook", style: "caption", startTime: 1, duration: 2, rationale: "hook" },
      { content: "mid", style: "caption", startTime: 24, duration: 2, rationale: "mid" },
      { content: "payoff", style: "caption", startTime: 42, duration: 2, rationale: "payoff" },
    ],
    transitions: [],
    audioDecisions: [],
  });
}

const CURRY_PROMPT =
  "Curry sports showcase for TikTok. Use hard cuts and no transitions. No music — keep the natural source audio.";

describe("creative quality review", () => {
  it("Test 1 — structural correctness is not creative quality", () => {
    // A structurally valid plan (segments, text, metadata all well-formed) can
    // still be creatively underdeveloped. The creative review must flag it even
    // though the plan would pass structural validation.
    const plan = curryPlan();
    const review = reviewCreativeQuality({
      plan,
      prompt: CURRY_PROMPT,
      densityReview: makeDensityReview("falling"),
    });

    expect(plan.segments).toHaveLength(3);
    expect(review.needsRevision).toBe(true);
    expect(review.score).toBeLessThan(0.6);
    expect(review.deviations.length).toBeGreaterThan(0);
    // The weakness is creative, not structural: no deviation claims the plan is
    // invalid or mis-materialized.
    for (const deviation of review.deviations) {
      expect(deviation.code).not.toBe("invalid_plan");
    }
  });

  it("Test 2 — relevant deficiencies can trigger revision", () => {
    // A brief-relevant creative weakness (weak hook on a hook-critical brief,
    // falling arc) must be capable of triggering a revision.
    const plan = curryPlan();
    const review = reviewCreativeQuality({
      plan,
      prompt: CURRY_PROMPT,
      densityReview: makeDensityReview("falling"),
    });

    const codes = review.deviations.map((d) => d.code);
    expect(codes).toContain("weak_hook");
    expect(codes).toContain("falling_arc");
    expect(review.needsRevision).toBe(true);
    expect(review.revisionBrief).toContain("revise once");
  });

  it("Test 3 — explicit creative restraint is respected", () => {
    // Hard cuts, no transitions, no music, natural audio: the absence of
    // transitions and music must NOT be treated as a deficiency, and the
    // generic genre recommendation for transitions must not manufacture a
    // revision.
    const plan = curryPlan();
    const review = reviewCreativeQuality({
      plan,
      prompt: CURRY_PROMPT,
      densityReview: makeDensityReview("falling"),
    });

    expect(review.explicitConstraints).toContain("no transitions (hard cuts only)");
    expect(review.explicitConstraints).toContain("hard cuts");
    expect(review.explicitConstraints).toContain("no added music");
    expect(review.explicitConstraints).toContain("natural source audio");

    // No deviation may assert a transition or music deficiency.
    for (const deviation of review.deviations) {
      expect(deviation.code).not.toBe("missing_transitions");
      expect(deviation.code).not.toBe("missing_music");
      expect(deviation.rationale.toLowerCase()).not.toContain("transition");
      expect(deviation.rationale.toLowerCase()).not.toContain("music");
    }
    // The revision brief must tell the director to preserve the constraints.
    expect(review.revisionBrief).toContain("Preserve these explicit constraints");
    expect(review.revisionBrief).toContain("no transitions");
  });

  it("Test 4 — unavailable visual review is represented honestly", () => {
    const plan = curryPlan();

    // Without rendered observations the visual review must be "unavailable",
    // never silently "reviewed".
    const unavailable = reviewCreativeQuality({
      plan,
      prompt: CURRY_PROMPT,
      densityReview: makeDensityReview("falling"),
    });
    expect(unavailable.visualReviewStatus).toBe("unavailable");

    // With rendered observations it is honestly "reviewed".
    const observations: RenderedFrameObservation[] = [
      { timestamp: 0, sharpness: 0.8, subjectVisibility: 0.7, textLegibility: 0.9 },
    ];
    const reviewed = reviewCreativeQuality({
      plan,
      prompt: CURRY_PROMPT,
      densityReview: makeDensityReview("falling"),
      renderedObservations: observations,
    });
    expect(reviewed.visualReviewStatus).toBe("reviewed");

    // An unavailable review is an evidence limitation, not a reason to force a
    // revision on its own: a coherent restrained edit with no render stays
    // clean on the visual axis.
    const coherent = basePlan({
      segments: [
        segment(0, 0, 4, { effects: [], cameraMoves: [{ move: "slow-push" }] }),
        segment(1, 4, 8),
        segment(2, 8, 12, { cameraMoves: [{ move: "punch-in" }] }),
      ],
      textElements: [
        { content: "open", style: "caption", startTime: 0, duration: 2, rationale: "hook" },
        { content: "close", style: "caption", startTime: 9, duration: 2, rationale: "payoff" },
      ],
      metadata: { ...basePlan().metadata, pacing: "medium", genre: "interview" },
    });
    const noRender = reviewCreativeQuality({ plan: coherent, prompt: "A calm interview edit." });
    expect(noRender.visualReviewStatus).toBe("unavailable");
    // The visual status is honest; it does not itself force a revision.
    expect(noRender.needsRevision).toBe(false);
  });

  it("Test 5 — good restrained editing remains acceptable", () => {
    // A deliberately restrained edit that serves its brief must not be
    // penalized for few effects, few transitions, long shots, minimal text, or
    // no speed ramps.
    const restrained = basePlan({
      segments: [
        segment(0, 0, 10, { cameraMoves: [{ move: "slow-push" }] }),
        segment(1, 10, 20),
        segment(2, 20, 30, { cameraMoves: [{ move: "pull-back" }] }),
      ],
      textElements: [
        { content: "title", style: "caption", startTime: 0, duration: 3, rationale: "hook" },
      ],
      transitions: [],
      audioDecisions: [],
      metadata: { ...basePlan().metadata, pacing: "medium", genre: "documentary" },
    });
    const review = reviewCreativeQuality({
      plan: restrained,
      prompt: "A restrained documentary edit. Minimal treatment, long holds, no effects.",
    });

    expect(review.needsRevision).toBe(false);
    expect(review.score).toBeGreaterThanOrEqual(0.6);
    expect(review.explicitConstraints).toContain("deliberate restraint");
    // No deviation demands more effects, transitions, or ramps.
    for (const deviation of review.deviations) {
      expect(deviation.code).not.toBe("no_treatment_voice");
    }
  });

  it("Test 6 — genuine creative weaknesses remain detectable", () => {
    // Incoherent progression, weak opening, and unearned payoff must be
    // detectable even when the EditPlan is technically valid.
    const plan = curryPlan();
    const review = reviewCreativeQuality({
      plan,
      prompt: CURRY_PROMPT,
      densityReview: makeDensityReview("falling"),
    });

    const codes = review.deviations.map((d) => d.code);
    expect(codes).toContain("weak_hook");
    expect(codes).toContain("falling_arc");
    expect(codes).toContain("unearned_payoff");
    // Each deviation carries an actionable, intent-preserving directive.
    for (const deviation of review.deviations) {
      expect(deviation.directive.length).toBeGreaterThan(0);
    }
  });

  it("Test 7 — revision does not destroy the original intent", () => {
    const plan = curryPlan();
    const review = reviewCreativeQuality({
      plan,
      prompt: CURRY_PROMPT,
      densityReview: makeDensityReview("falling"),
    });

    expect(review.needsRevision).toBe(true);
    // The brief preserves explicit constraints.
    expect(review.revisionBrief).toContain("Preserve these explicit constraints");
    expect(review.revisionBrief).toContain("hard cuts");
    expect(review.revisionBrief).toContain("no transitions");
    // The brief states what the brief expects (hook, arc, payoff).
    expect(review.revisionBrief).toContain("strong opening");
    expect(review.revisionBrief).toContain("building arc");
    expect(review.revisionBrief).toContain("earned payoff");
    // It must not instruct the model to satisfy a quota.
    expect(review.revisionBrief).toContain("Do not add effects, transitions, text or camera moves to satisfy a quota");
    // It must tell the director to keep what already works.
    expect(review.revisionBrief).toContain("keeping every choice that already works");
  });

  it("Test 8 — no endless revision loops", () => {
    const plan = curryPlan();
    const input = {
      plan,
      prompt: CURRY_PROMPT,
      densityReview: makeDensityReview("falling"),
    };

    // The function is pure and deterministic: repeated calls on the same input
    // yield identical results, so it cannot drive an unbounded loop.
    const first = reviewCreativeQuality(input);
    const second = reviewCreativeQuality(input);
    expect(second).toEqual(first);
    expect(first.needsRevision).toBe(true);

    // The plan object is never mutated by the review.
    const before = JSON.stringify(plan);
    reviewCreativeQuality(input);
    expect(JSON.stringify(plan)).toBe(before);

    // A coherent plan stays clean across repeated calls — no oscillation.
    const coherent = basePlan({
      segments: [
        segment(0, 0, 3, { cameraMoves: [{ move: "punch-in" }] }),
        segment(1, 3, 6),
        segment(2, 6, 9, { cameraMoves: [{ move: "slow-push" }] }),
      ],
      textElements: [
        { content: "open", style: "caption", startTime: 0, duration: 2, rationale: "hook" },
        { content: "close", style: "caption", startTime: 7, duration: 2, rationale: "payoff" },
      ],
      metadata: { ...basePlan().metadata, pacing: "fast", genre: "sports" },
    });
    const coherentInput = { plan: coherent, prompt: "Sports highlight, fast pacing." };
    const a = reviewCreativeQuality(coherentInput);
    const b = reviewCreativeQuality(coherentInput);
    expect(a.needsRevision).toBe(false);
    expect(b).toEqual(a);
  });
});
