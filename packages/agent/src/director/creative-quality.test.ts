import { describe, expect, it } from "vitest";
import type {
  CreativeDirection,
  EditPlan,
  RenderedFrameObservation,
} from "@kove-advanced/creation-schema";
import { buildPlanTimeline, reviewCreativeQuality } from "./creative-quality";

/**
 * Regression tests for the creative-quality review.
 *
 * These cover the gap exposed by the Curry showcase and the corrections
 * requested in PR #24 review: the reviewer must be intent-aware (not duration
 * alone), must not equate treatment density with narrative arc, must credit
 * purposeful camera/text as payoff emphasis, must have severity semantics that
 * match revision behaviour, and must interpret the timeline with real placement
 * semantics.
 */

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
    trackIndex: 0,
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
        rationale: "closing push",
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
  it("1 — a deliberate long sports opening is not automatically penalized", () => {
    // A 12s opening that the brief asked for (gather → release → swish) is a
    // chosen hold, not a weak hook. The rationale articulates the intent.
    const plan = basePlan({
      segments: [
        segment(0, 0, 12, { rationale: "Hold the gather, release and full swish for impact." }),
        segment(1, 12, 18, { cameraMoves: [{ move: "slow-push" }], rationale: "build" }),
        segment(2, 18, 24, { cameraMoves: [{ move: "punch-in" }], rationale: "payoff" }),
      ],
      textElements: [],
      metadata: { ...basePlan().metadata, targetDuration: 24 },
    });
    const review = reviewCreativeQuality({ plan, prompt: "Curry sports showcase, start on the gather and hold the release and swish." });

    expect(review.deviations.map((d) => d.code)).not.toContain("weak_hook");
    expect(review.needsRevision).toBe(false);
  });

  it("2 — a long opening without supporting intent is still flagged", () => {
    // A 12s opening with a generic rationale on a hook-critical brief has no
    // articulated reason for the hold, so it is a weak hook.
    const plan = curryPlan();
    const review = reviewCreativeQuality({ plan, prompt: CURRY_PROMPT });

    const codes = review.deviations.map((d) => d.code);
    expect(codes).toContain("weak_hook");
    expect(review.needsRevision).toBe(true);
  });

  it("3 — falling treatment density does not automatically mean a falling arc", () => {
    // Early shots are heavily treated, late shots are not (falling treatment
    // density), but the narrative is coherent: a clean opening and an earned
    // payoff. The reviewer must not flag a narrative-arc problem from the
    // treatment distribution.
    const plan = basePlan({
      segments: [
        segment(0, 0, 2, {
          cameraMoves: [{ move: "punch-in" }],
          effectSpecs: [{ type: "chromatic-aberration", params: {}, rationale: "hit" }],
          rationale: "hook",
        }),
        segment(1, 2, 4, {
          cameraMoves: [{ move: "slow-push" }],
          effectSpecs: [{ type: "glow", params: {}, rationale: "hit" }],
          rationale: "build",
        }),
        segment(2, 4, 6, { cameraMoves: [{ move: "pull-back" }], rationale: "payoff" }),
      ],
      textElements: [],
      metadata: { ...basePlan().metadata, targetDuration: 6 },
    });
    const review = reviewCreativeQuality({ plan, prompt: "Sports highlight with a building arc." });

    const codes = review.deviations.map((d) => d.code);
    expect(codes).not.toContain("falling_arc");
    expect(codes).not.toContain("flat_arc");
    expect(review.needsRevision).toBe(false);
  });

  it("4 — a restrained final payoff with purposeful camera movement is accepted", () => {
    // The final shot is untreated in effects but carries a deliberate camera
    // move — authored emphasis — so the payoff is earned.
    const plan = basePlan({
      segments: [
        segment(0, 0, 3, { cameraMoves: [{ move: "punch-in" }], rationale: "hook" }),
        segment(1, 3, 6, { cameraMoves: [{ move: "slow-push" }], rationale: "build" }),
        segment(2, 6, 9, { cameraMoves: [{ move: "pull-back" }], rationale: "resolve the shot" }),
      ],
      textElements: [],
      metadata: { ...basePlan().metadata, targetDuration: 9 },
    });
    const review = reviewCreativeQuality({ plan, prompt: "Sports showcase with a restrained, deliberate ending." });

    expect(review.deviations.map((d) => d.code)).not.toContain("unearned_payoff");
    expect(review.needsRevision).toBe(false);
  });

  it("5 — a genuinely weak payoff is detectable", () => {
    // The final shot carries no authored emphasis and the plan does not
    // articulate a resolution, so the payoff is unearned — even though the
    // plan is structurally valid.
    const plan = basePlan({
      segments: [
        segment(0, 0, 3, { cameraMoves: [{ move: "punch-in" }], rationale: "hook" }),
        segment(1, 3, 6, { cameraMoves: [{ move: "slow-push" }], rationale: "build" }),
        segment(2, 6, 11, { rationale: "shot 2" }),
      ],
      textElements: [],
      metadata: { ...basePlan().metadata, targetDuration: 11 },
    });
    const review = reviewCreativeQuality({ plan, prompt: "Sports showcase with a clear payoff." });

    expect(review.deviations.map((d) => d.code)).toContain("unearned_payoff");
  });

  it("6 — a single major deviation triggers revision", () => {
    // One major finding (weak_hook) must be revision-worthy on its own. With a
    // 0.35 penalty the score is 0.65, below the 0.7 threshold.
    const plan = curryPlan();
    const review = reviewCreativeQuality({ plan, prompt: CURRY_PROMPT });

    expect(review.deviations).toHaveLength(1);
    expect(review.deviations[0]!.severity).toBe("major");
    expect(review.score).toBeLessThan(0.7);
    expect(review.needsRevision).toBe(true);
  });

  it("6b — a single moderate or minor deviation does not trigger revision alone", () => {
    // A single moderate (unearned_payoff, 0.75) or minor (thin_opening, 0.9)
    // finding is advisory; it does not force a revision on its own.
    const moderateOnly = basePlan({
      segments: [
        segment(0, 0, 2, { cameraMoves: [{ move: "punch-in" }], rationale: "hook" }),
        segment(1, 2, 5, { cameraMoves: [{ move: "slow-push" }], rationale: "build" }),
        segment(2, 5, 10, { rationale: "shot 2" }),
      ],
      textElements: [],
      metadata: { ...basePlan().metadata, targetDuration: 10 },
    });
    const moderate = reviewCreativeQuality({ plan: moderateOnly, prompt: "Sports showcase with a clear payoff." });
    expect(moderate.deviations.map((d) => d.severity)).toEqual(["moderate"]);
    expect(moderate.needsRevision).toBe(false);

    const minorOnly = basePlan({
      segments: [
        segment(0, 0, 3, { rationale: "shot 0" }),
        segment(1, 3, 5, { cameraMoves: [{ move: "slow-push" }], rationale: "build" }),
        segment(2, 5, 7, { cameraMoves: [{ move: "punch-in" }], rationale: "payoff" }),
      ],
      textElements: [],
      metadata: { ...basePlan().metadata, targetDuration: 7 },
    });
    const minor = reviewCreativeQuality({ plan: minorOnly, prompt: "Sports highlight." });
    expect(minor.deviations.map((d) => d.severity)).toEqual(["minor"]);
    expect(minor.needsRevision).toBe(false);
  });

  it("7 — timeline gaps and overlaps are interpreted correctly", () => {
    // Explicit targetPosition creates a gap; a second track creates an
    // overlap. The timeline must use real placement, not a sequential cursor.
    const plan = basePlan({
      segments: [
        { ...segment(0, 0, 4), targetPosition: 0, trackIndex: 0 },
        { ...segment(1, 0, 4), targetPosition: 10, trackIndex: 0 },
        { ...segment(2, 0, 4), targetPosition: 2, trackIndex: 1 },
      ],
      textElements: [
        { content: "in shot 0", style: "caption", startTime: 1, duration: 1, rationale: "caption" },
        { content: "in the gap", style: "caption", startTime: 7, duration: 1, rationale: "caption" },
      ],
      metadata: { ...basePlan().metadata, targetDuration: 14 },
    });
    const timeline = buildPlanTimeline(plan);

    expect(timeline.shots[0]!.start).toBe(0);
    expect(timeline.shots[0]!.end).toBe(4);
    // Gap: shot 1 starts at its explicit targetPosition, not right after shot 0.
    expect(timeline.shots[1]!.start).toBe(10);
    // Overlap: shot 2 sits on a different track, overlapping shot 0.
    expect(timeline.shots[2]!.start).toBe(2);
    expect(timeline.totalDuration).toBe(14);
    // Text association uses the same coordinates: the caption at 1s lands on
    // shot 0; the caption at 7s is in the gap and associates with no shot.
    expect(timeline.shots[0]!.hasText).toBe(true);
    expect(timeline.shots.filter((shot) => shot.hasText)).toHaveLength(1);
  });

  it("explicit creative restraint is respected", () => {
    const plan = curryPlan();
    const review = reviewCreativeQuality({ plan, prompt: CURRY_PROMPT });

    expect(review.explicitConstraints).toContain("no transitions (hard cuts only)");
    expect(review.explicitConstraints).toContain("hard cuts");
    expect(review.explicitConstraints).toContain("no added music");
    expect(review.explicitConstraints).toContain("natural source audio");

    // No deviation may assert a transition or music deficiency.
    for (const deviation of review.deviations) {
      expect(deviation.rationale.toLowerCase()).not.toContain("transition");
      expect(deviation.rationale.toLowerCase()).not.toContain("music");
    }
    expect(review.revisionBrief).toContain("Preserve these explicit constraints");
    expect(review.revisionBrief).toContain("no transitions");
  });

  it("unavailable visual review is represented honestly", () => {
    const plan = curryPlan();
    const unavailable = reviewCreativeQuality({ plan, prompt: CURRY_PROMPT });
    expect(unavailable.visualReviewStatus).toBe("unavailable");

    const observations: RenderedFrameObservation[] = [
      { timestamp: 0, sharpness: 0.8, subjectVisibility: 0.7, textLegibility: 0.9 },
    ];
    const reviewed = reviewCreativeQuality({
      plan,
      prompt: CURRY_PROMPT,
      renderedObservations: observations,
    });
    expect(reviewed.visualReviewStatus).toBe("reviewed");
  });

  it("revision brief preserves intent and explicit constraints", () => {
    const plan = curryPlan();
    const review = reviewCreativeQuality({ plan, prompt: CURRY_PROMPT });
    expect(review.needsRevision).toBe(true);
    expect(review.revisionBrief).toContain("Preserve these explicit constraints");
    expect(review.revisionBrief).toContain("hard cuts");
    expect(review.revisionBrief).toContain("a strong opening");
    expect(review.revisionBrief).toContain("Do not add effects, transitions, text or camera moves to satisfy a quota");
    expect(review.revisionBrief).toContain("keeping every choice that already works");
  });

  it("no endless revision loops — pure and deterministic, never mutates the plan", () => {
    const plan = curryPlan();
    const input = { plan, prompt: CURRY_PROMPT };
    const first = reviewCreativeQuality(input);
    const second = reviewCreativeQuality(input);
    expect(second).toEqual(first);
    expect(first.needsRevision).toBe(true);

    const before = JSON.stringify(plan);
    reviewCreativeQuality(input);
    expect(JSON.stringify(plan)).toBe(before);
  });

  it("CreativeDirection sequence roles inform intent", () => {
    // A CreativeDirection that declares a payoff role makes the brief expect a
    // payoff even when the prompt wording is neutral.
    const plan = basePlan({
      segments: [
        segment(0, 0, 3, { cameraMoves: [{ move: "punch-in" }], rationale: "hook" }),
        segment(1, 3, 6, { cameraMoves: [{ move: "slow-push" }], rationale: "build" }),
        segment(2, 6, 11, { rationale: "shot 2" }),
      ],
      textElements: [],
      metadata: { ...basePlan().metadata, targetDuration: 11, genre: "documentary" },
    });
    const direction: CreativeDirection = {
      id: "dir-1",
      premise: "test",
      sequence: [
        { momentIds: ["m1"], role: "hook", evidence: [{ type: "segment", videoId: "video-1", segmentId: "s1", startTime: 0 }], interpretation: "open" },
        { momentIds: ["m2"], role: "payoff", evidence: [{ type: "segment", videoId: "video-1", segmentId: "s2", startTime: 6 }], interpretation: "final beat" },
      ],
      temporalIntent: [],
      tradeoffs: [],
      evidence: [{ type: "segment", videoId: "video-1", segmentId: "s1", startTime: 0 }],
    };
    const review = reviewCreativeQuality({ plan, prompt: "A calm edit.", creativeDirection: direction });
    expect(review.deviations.map((d) => d.code)).toContain("unearned_payoff");
  });
});
