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

const undecidedPlan: EditPlan = {
  segments: [{ sourceVideoId: "video-1", sourceStartTime: 0, sourceEndTime: 2, targetPosition: 0, effects: [], rationale: "shot" }],
  textElements: [],
  effects: [],
  transitions: [],
  audioDecisions: [],
  metadata: { targetDuration: 2, targetPlatform: "social", genre: "highlight-reel", pacing: "fast", rationale: "test" },
};

const silenceDecision = {
  type: "silence" as const,
  startTime: 0,
  duration: 2,
  rationale: "only the crowd is audible and it is unusable",
};
const musicDecision = {
  type: "music" as const,
  sourceVideoId: "music-1",
  startTime: 0,
  duration: 2,
  rationale: "beat bed",
};

describe("plan intent", () => {
  it("fails a plan that never declares an audio decision, even with no brief", () => {
    const intent = reviewPlanIntent(undecidedPlan);
    expect(intent.passing).toBe(false);
    expect(intent.required.audioIntent).toBe(false); // the brief asked for nothing
    expect(intent.issues.join(" ")).toContain("declares no audio decision");
  });

  it("accepts intentional silence with a meaningful rationale", () => {
    const intent = reviewPlanIntent(
      { ...undecidedPlan, audioDecisions: [silenceDecision] },
      "make it silent, no music",
    );
    expect(intent.required.audioIntent).toBe(false);
    expect(intent.passing).toBe(true);
  });

  it("rejects a silence decision whose rationale is just the word", () => {
    const intent = reviewPlanIntent({
      ...undecidedPlan,
      audioDecisions: [{ ...silenceDecision, rationale: "silence" }],
    });
    expect(intent.passing).toBe(false);
    expect(intent.issues.join(" ")).toContain("no meaningful rationale");
  });

  it("does not let a silence word anywhere in the brief switch audio validation off", () => {
    const prompt = "silent intro, music drop at the reveal";
    expect(reviewPlanIntent(undecidedPlan, prompt).required.audioIntent).toBe(true);
    const silenceOnly = reviewPlanIntent({ ...undecidedPlan, audioDecisions: [silenceDecision] }, prompt);
    expect(silenceOnly.passing).toBe(false);
    expect(silenceOnly.issues.join(" ")).toContain("asks for sound");
  });

  it("accepts a mixed silent intro and music drop", () => {
    const intent = reviewPlanIntent(
      {
        ...undecidedPlan,
        audioDecisions: [silenceDecision, { ...musicDecision, startTime: 0.5, duration: 1.5 }],
      },
      "silent intro, music drop at the reveal",
    );
    expect(intent.passing).toBe(true);
    expect(intent.required.audioIntent).toBe(true);
  });

  it("accepts source audio as an explicit decision without placing a clip", () => {
    const intent = reviewPlanIntent(
      {
        ...undecidedPlan,
        audioDecisions: [{ type: "source", sourceVideoId: "video-1", startTime: 0, duration: 2, rationale: "keep the room tone" }],
      },
      "preserve the atmosphere",
    );
    expect(intent.passing).toBe(true);
  });

  it("fails an audible decision that names no source, because it renders silent", () => {
    const intent = reviewPlanIntent(
      { ...undecidedPlan, audioDecisions: [{ ...musicDecision, sourceVideoId: undefined }] },
      "make a highlight",
    );
    expect(intent.passing).toBe(false);
    expect(intent.issues.join(" ")).toContain("sourceVideoId");
  });

  it.each([
    "Preserve the original audio.",
    "Keep Curry's dialogue.",
    "Retain the crowd ambience.",
    "Keep the sound from the footage.",
    "Don't remove the original audio.",
    "Do not mute the music.",
  ])("treats %j as a request for audible sound", (prompt) => {
    // A silence-only plan cannot satisfy an explicit source-audio instruction.
    expect(reviewPlanIntent(undecidedPlan, prompt).required.audioIntent).toBe(true);
    const silenceOnly = reviewPlanIntent({ ...undecidedPlan, audioDecisions: [silenceDecision] }, prompt);
    expect(silenceOnly.passing).toBe(false);
    expect(silenceOnly.issues.join(" ")).toContain("asks for sound");
  });

  it.each([
    "Remove the original audio.",
    "Don't keep Curry's dialogue.",
    "Drop the crowd ambience.",
    "Mute the sound from the footage.",
  ])("treats %j as no request for audible sound", (prompt) => {
    expect(reviewPlanIntent(undecidedPlan, prompt).required.audioIntent).toBe(false);
    expect(reviewPlanIntent({ ...undecidedPlan, audioDecisions: [silenceDecision] }, prompt).passing).toBe(true);
  });

  it("does not read a quality judgement as a request for sound", () => {
    expect(reviewPlanIntent(undecidedPlan, "make it sound good").required.audioIntent).toBe(false);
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
      ...undecidedPlan,
      audioDecisions: [musicDecision],
      textElements: [textElement],
    };
    expect(reviewPlanIntent(withText, "make a highlight").passing).toBe(true);
    expect(reviewPlanIntent(withText, "make a highlight with kinetic typography").passing).toBe(false);
    expect(
      reviewPlanIntent({ ...withText, textElements: [{ ...textElement, animation: "pop" }] }, "kinetic text please").passing,
    ).toBe(true);
  });
});