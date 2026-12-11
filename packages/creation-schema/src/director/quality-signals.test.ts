import { describe, expect, it } from "vitest";
import { RENDERED_REVIEW_METHOD, reviewPlanIntent, reviewRenderedDraft, scoreSportsMoment, snapTimeToBeat } from "./quality-signals";
import type { EditPlan } from "./edit-plan";

describe("quality signals", () => {
  it("ranks high-energy sports moments", () => {
    const result = scoreSportsMoment({ motionPeak: 0.9, audioEnergy: 0.8, facePresenceRatio: 0.4 });
    expect(result.score).toBeGreaterThan(0.65);
    expect(result.event).toBe("crowd-reaction");
  });

  it("snaps timing to a nearby beat without moving distant cuts", () => {
    expect(snapTimeToBeat(2.08, [2, 4])).toBe(2);
    expect(snapTimeToBeat(2.5, [2, 4])).toBe(2.5);
  });

  it("flags visible render defects", () => {
    const review = reviewRenderedDraft([
      { timestamp: 0, sharpness: 0.1, subjectVisibility: 0.2, textLegibility: 0.8, hasBlackFrame: true },
      { timestamp: 1, sharpness: 0.9, subjectVisibility: 0.9, textLegibility: 0.9 },
    ]);
    expect(review.score).toBeLessThan(0.7);
    expect(review.issues).toHaveLength(3);
    // Every review is labeled as a heuristic: pixel proxies, not semantic QA.
    expect(review.method).toBe(RENDERED_REVIEW_METHOD);
    const text = review.issues.join(" ");
    expect(text).toContain("(gradient-energy proxy)");
    expect(text).toContain("(texture-coverage proxy, not semantic subject detection)");
  });

  it("a healthy draft still carries the heuristic method label", () => {
    const review = reviewRenderedDraft([{ timestamp: 0, sharpness: 0.9, subjectVisibility: 0.9, textLegibility: 0.9 }]);
    expect(review.score).toBe(1);
    expect(review.issues).toHaveLength(0);
    expect(review.method).toBe(RENDERED_REVIEW_METHOD);
  });

  it("no observations is honest zero, not an invented score", () => {
    const review = reviewRenderedDraft([]);
    expect(review.score).toBe(0);
    expect(review.method).toBe(RENDERED_REVIEW_METHOD);
  });

  it("text legibility issues are named as contrast proxies, not OCR", () => {
    const review = reviewRenderedDraft([
      { timestamp: 0, sharpness: 0.9, subjectVisibility: 0.9, textLegibility: 0.2 },
    ]);
    expect(review.issues.join(" ")).toContain("(gradient-contrast proxy, not OCR)");
  });

  it("one black instant in eight fails the gate even though the mean stays high", () => {
    // The old score was 1 - penalty/n, so a single hole in an eight-instant
    // render cost 0.04 and shipped. Dimension gates are what catch it.
    const observations = Array.from({ length: 8 }, (_, index) => ({
      timestamp: index,
      sharpness: 0.9,
      subjectVisibility: 0.9,
      textLegibility: 0.9,
      ...(index === 3 ? { hasBlackFrame: true } : {}),
    }));
    const review = reviewRenderedDraft(observations);
    expect(review.score).toBeGreaterThan(0.85);
    expect(review.failing).toContain("blackFrame");
  });

  it("a clean render has no failing dimensions", () => {
    const review = reviewRenderedDraft(
      Array.from({ length: 4 }, (_, timestamp) => ({ timestamp, sharpness: 0.9, subjectVisibility: 0.9, textLegibility: 0.9 })),
    );
    expect(review.failing).toEqual([]);
  });
});

const silentPlan: EditPlan = {
  segments: [{ sourceVideoId: "video-1", sourceStartTime: 0, sourceEndTime: 2, targetPosition: 0, effects: [], rationale: "shot" }],
  textElements: [],
  effects: [],
  transitions: [],
  audioDecisions: [],
  metadata: { targetDuration: 2, targetPlatform: "social", genre: "highlight-reel", pacing: "fast", rationale: "test" },
};

describe("plan intent", () => {
  it("does not require audio when the brief says nothing about sound", () => {
    const intent = reviewPlanIntent(silentPlan);
    expect(intent.required.audioIntent).toBe(false);
    expect(intent.passing).toBe(true);
  });

  it("fails a plan that declares no audio for a brief that did not ask for silence", () => {
    const intent = reviewPlanIntent(silentPlan, "make a 15s Steph Curry highlight");
    expect(intent.required.audioIntent).toBe(true);
    expect(intent.passing).toBe(false);
    expect(intent.issues.join(" ")).toContain("declares no audio");
  });

  it("accepts an explicitly silent edit when the brief asks for silence", () => {
    const intent = reviewPlanIntent(
      { ...silentPlan, audioDecisions: [{ type: "silence", startTime: 0, duration: 2, rationale: "silent treatment" }] },
      "make it silent, no music",
    );
    expect(intent.required.audioIntent).toBe(false);
    expect(intent.passing).toBe(true);
  });

  it("fails a music decision that names no source, because it renders silent", () => {
    const intent = reviewPlanIntent(
      { ...silentPlan, audioDecisions: [{ type: "music", startTime: 0, duration: 2, rationale: "bed" }] },
      "make a highlight",
    );
    expect(intent.passing).toBe(false);
    expect(intent.issues.join(" ")).toContain("sourceVideoId");
  });

  it("requires animated text only when the brief asks for it", () => {
    const textElement = {
      content: "STEPH",
      style: "title" as const,
      startTime: 0,
      duration: 1,
      rationale: "title",
    };
    const withText: EditPlan = {
      ...silentPlan,
      audioDecisions: [{ type: "music", sourceVideoId: "music-1", startTime: 0, duration: 2, rationale: "bed" }],
      textElements: [textElement],
    };
    expect(reviewPlanIntent(withText, "make a highlight").passing).toBe(true);
    expect(reviewPlanIntent(withText, "make a highlight with kinetic typography").passing).toBe(false);
    expect(
      reviewPlanIntent({ ...withText, textElements: [{ ...textElement, animation: "pop" }] }, "kinetic text please").passing,
    ).toBe(true);
  });
});