import { describe, expect, it } from "vitest";
import type { EditPlan, Genre } from "@kove-advanced/creation-schema";
import { rhythmSimilarity } from "@kove-advanced/core/rhythm/dtw";
import { measureEditPlanStyle, reviewEditPlan, reviewMaterializedDraft } from "./plan-review";

const plan: EditPlan = {
  segments: [
    {
      sourceVideoId: "video-1",
      sourceStartTime: 0,
      sourceEndTime: 2,
      targetPosition: 0,
      effects: ["chromatic-aberration"],
      rationale: "hook",
    },
    {
      sourceVideoId: "video-1",
      sourceStartTime: 2,
      sourceEndTime: 4,
      targetPosition: 2,
      effects: [],
      rationale: "payoff",
    },
  ],
  textElements: [],
  effects: [],
  transitions: [{ afterSegmentIndex: 0, type: "hardCut", duration: 0, rationale: "cut" }],
  audioDecisions: [],
  metadata: {
    targetDuration: 4,
    targetPlatform: "social",
    genre: "highlight-reel",
    pacing: "fast",
    rationale: "test",
  },
};

describe("edit plan review", () => {
  it("scores the ordered rhythm of a measured reference instead of only cut rate", () => {
    const same = reviewEditPlan(plan, undefined, { shots: [], rhythmCurve: [2, 2] });
    const different = reviewEditPlan(plan, undefined, { shots: [], rhythmCurve: [0.2, 3.8] });
    expect(same.profile.rhythmCurve).toEqual([2, 2]);
    expect(same.rhythmScore).toBe(1);
    expect(different.rhythmScore).toBeLessThan(same.rhythmScore!);
    expect(different.score).toBeLessThan(same.score);
  });

  it("reviews relative pacing style across duration scales without changing exact Mirror scoring", () => {
    const retimed = reviewEditPlan(plan, undefined, { shots: [], rhythmCurve: [4, 4] });
    const differentShape = reviewEditPlan(plan, undefined, { shots: [], rhythmCurve: [1, 7] });
    expect(rhythmSimilarity([4, 4], [2, 2])).toBeLessThan(1);
    expect(retimed.rhythmScore).toBe(1);
    expect(differentShape.rhythmScore).toBeLessThan(retimed.rhythmScore!);
  });

  it("measures plan style and accepts a matching target", () => {
    const profile = measureEditPlanStyle(plan);
    expect(profile.cutsPerMinute).toBe(30);
    expect(profile.effectPalette).toEqual(["chromatic-aberration"]);

    const review = reviewEditPlan(plan, {
      id: "highlight-reel",
      name: "Highlight Reel",
      description: "Fast highlight",
      rules: {
        pacing: "fast",
        transitionPreference: ["hardCut"],
        effectPalette: ["chromatic-aberration"],
        textStyle: "minimal",
        cutStyle: "hard",
        musicRole: "rhythmic",
      },
      cutsPerMinuteTarget: [24, 45],
    });

    expect(review.score).toBe(1);
    // Style is a perfect match, but this fixture is two splices with one
    // effect — the density gate is what stops that shape from shipping.
    expect(review.density.score).toBeLessThan(0.6);
    expect(review.needsRevision).toBe(true);
    expect(review.revisionBrief).toContain("Density score");
    expect(review.revisionBrief).not.toContain("cameraMoves");
  });

  it("accepts a populated plan whose density matches its pacing", () => {
    const dense: EditPlan = {
      ...plan,
      segments: Array.from({ length: 10 }, (_, index) => ({
        sourceVideoId: "video-1",
        sourceStartTime: index * 0.4,
        sourceEndTime: index * 0.4 + (index % 3 === 0 ? 0.35 : 0.9),
        targetPosition: index,
        effects: [],
        cameraMoves: [{ move: index % 3 === 0 ? "handheld" : index % 3 === 1 ? "slow-push" : "punch-in" }],
        effectSpecs: [
          { type: "chromatic-aberration", params: { amount: 20 }, intensity: 0.8, duration: 0.3, rationale: "hit" },
        ],
        ...(index > 6 ? { speedRamp: { keyframes: [{ time: 0, speed: 1 }, { time: 0.4, speed: 0.4 }] } } : {}),
        rationale: `shot ${index}`,
      })),
      textElements: [0, 2, 4, 6].map((index) => ({
        content: `caption ${index}`,
        style: "caption" as const,
        startTime: index,
        duration: 1,
        animation: ["pop", "slide-up", "typewriter", "cascade"][index % 4]!,
        rationale: "caption",
      })),
      transitions: [
        { afterSegmentIndex: 2, type: "flash", duration: 0.2, rationale: "chapter" },
        { afterSegmentIndex: 6, type: "whipPan", duration: 0.2, rationale: "chapter" },
      ],
      audioDecisions: [
        { type: "music", sourceVideoId: "audio-1", startTime: 0, duration: 8, volume: 0.7, rationale: "bed" },
        ...[0, 2, 5].map((index) => ({
          type: "sfx" as const,
          sourceVideoId: "audio-1",
          startTime: index,
          duration: 0.2,
          volume: 1,
          rationale: "hit",
        })),
      ],
      metadata: { ...plan.metadata, targetDuration: 8, pacing: "fast" },
    };

    const review = reviewEditPlan(dense, undefined);
    expect(review.density.score).toBeGreaterThan(0.75);
    expect(review.needsRevision).toBe(false);
    expect(review.density.profile.cameraMoveRatio).toBe(1);
  });

  it("self-reviews materialization and flags low-confidence footage", () => {
    const styleReview = reviewEditPlan(plan);
    const review = reviewMaterializedDraft(plan, {
      videos: [{
        videoId: "video-1",
        duration: 4,
        segments: [{
          id: "segment-1",
          startTime: 0,
          endTime: 4,
          description: "uncertain shot",
          sceneType: "action",
          motionLevel: "high",
          hasDialogue: false,
          visualContent: "uncertain shot",
          confidence: 0.2,
        }],
      }],
    }, {
      clipIds: ["clip-1", "clip-2"],
      textIds: [],
      effectCount: 0,
      transitionCount: 1,
      audioCount: 0,
    }, styleReview);

    expect(review.lowConfidenceSegments).toEqual(["video-1:segment-1"]);
    expect(review.execution.expectedTransitions).toBe(1);
    expect(review.issues.some((issue) => issue.includes("low analysis confidence"))).toBe(true);
  });

  // Calibration for QUALITY_FLOORS: the dimensions must separate the edit that
  // was rejected by eye from one that reads as directed. Both are structurally
  // valid plans — that is the point.
  it("gate separates the known weak uniform edit from a directed one", () => {
    const prompt = "15 second Steph Curry highlight";
    const weak: EditPlan = {
      segments: Array.from({ length: 8 }, (_, index) => ({
        sourceVideoId: "video-1",
        sourceStartTime: index * 2,
        sourceEndTime: index * 2 + 2,
        targetPosition: index * 2,
        effects: ["contrast", "saturation"],
        rationale: "highlight beat",
      })),
      textElements: [
        { content: "STEPH CURRY", style: "title", startTime: 0.15, duration: 2.25, rationale: "title" },
      ],
      effects: [],
      transitions: [0, 2, 4, 6].map((index) => ({ afterSegmentIndex: index, type: "crossZoom" as const, duration: 0.18, rationale: "emphasize the highlight beat" })),
      audioDecisions: [],
      metadata: { targetDuration: 16, targetPlatform: "social", genre: "sports-highlight", pacing: "fast", rationale: "highlight" },
    };
    const directed: EditPlan = {
      ...weak,
      segments: [
        { sourceVideoId: "video-1", sourceStartTime: 0, sourceEndTime: 0.8, targetPosition: 0, effects: ["vignette"], rationale: "cold open on the release" },
        { sourceVideoId: "video-1", sourceStartTime: 6, sourceEndTime: 7.2, targetPosition: 0.8, effects: ["monochrome"], rationale: "portrait beat" },
        { sourceVideoId: "video-1", sourceStartTime: 9, sourceEndTime: 13, targetPosition: 2, effects: ["contrast"], speed: 0.5, rationale: "slow the signature gesture" },
        { sourceVideoId: "video-1", sourceStartTime: 14, sourceEndTime: 14.6, targetPosition: 6, effects: [], rationale: "cut on the crowd" },
      ],
      transitions: [{ afterSegmentIndex: 1, type: "flash" as const, duration: 0.12, rationale: "impact into the payoff" }],
      audioDecisions: [{ type: "music", sourceVideoId: "audio-1", startTime: 0, duration: 6.6, volume: 0.7, rationale: "beat bed" }],
    };
    const review = (planToReview: EditPlan) => reviewMaterializedDraft(
      planToReview,
      { videos: [] },
      {
        clipIds: planToReview.segments.map((_, index) => `clip-${index}`),
        textIds: planToReview.textElements.map((_, index) => `text-${index}`),
        effectCount: planToReview.segments.reduce((sum, segment) => sum + segment.effects.length, 0),
        transitionCount: planToReview.transitions.length,
        audioCount: planToReview.audioDecisions.filter((decision) => decision.type !== "silence").length,
      },
      reviewEditPlan(planToReview, undefined, undefined, undefined, prompt),
    );

    const weakReview = review(weak);
    expect(weakReview.gate.ok).toBe(false);
    expect(weakReview.gate.failing).toContain("intent:audioIntent");
    expect(weakReview.score).toBeGreaterThan(0.6); // the old gate would have shipped it
    expect(reviewEditPlan(weak, undefined, undefined, undefined, prompt).variety.distinctShotTreatments).toBe(1);

    const directedReview = review(directed);
    expect(directedReview.gate.ok).toBe(true);
    expect(reviewEditPlan(directed, undefined, undefined, undefined, prompt).variety.distinctShotTreatments).toBeGreaterThan(1);
  });

  it("reports a uniform plan as an advisory without gating it", () => {
    const uniform: EditPlan = {
      segments: Array.from({ length: 4 }, (_, index) => ({
        sourceVideoId: "video-1",
        sourceStartTime: index * 0.8,
        sourceEndTime: index * 0.8 + 0.8,
        targetPosition: index * 0.8,
        effects: ["contrast", "saturation"],
        rationale: "same treatment",
      })),
      textElements: [],
      effects: [],
      transitions: [],
      audioDecisions: [
        { type: "source", sourceVideoId: "video-1", startTime: 0, duration: 3.2, rationale: "keep the room tone and crowd" },
      ],
      metadata: { targetDuration: 3.2, targetPlatform: "social", genre: "test", pacing: "fast", rationale: "uniform by choice" },
    };
    // Empty style target and no density minimums: the ONLY thing notable about
    // this plan is that its four shots share one treatment signature.
    const lenient: Genre = {
      id: "variety-test",
      name: "Variety test",
      description: "no density minimums, nothing to compare stylistically",
      rules: {
        pacing: "fast",
        transitionPreference: [],
        effectPalette: [],
        textStyle: "none",
        cutStyle: "hard",
        musicRole: "background",
      },
      styleProfile: {},
      densityTarget: {
        shotsPerMinute: [0, 1000],
        minimumShotContrast: 1,
        effectHitsPerMinute: [0, 1000],
        minimumEffectTypes: 1,
        minimumTreatedShotRatio: 0,
        minimumTransitions: 0,
        minimumTransitionTypes: 0,
        textsPerMinute: [0, 1000],
        minimumTextAnimations: 0,
        minimumSpeedRamps: 0,
        minimumSfxHits: 0,
        minimumMotionMoments: 0,
        hookShots: 0,
        requiresEscalation: false,
      },
    };

    const review = reviewEditPlan(uniform, lenient);
    expect(review.needsRevision).toBe(false);
    expect(review.variety.distinctShotTreatments).toBe(1);
    expect(review.varietyNote).toContain("uniform");

    const materialized = reviewMaterializedDraft(
      uniform,
      { videos: [] },
      { clipIds: ["clip-1", "clip-2", "clip-3", "clip-4"], textIds: [], effectCount: 8, transitionCount: 0, audioCount: 0 },
      review,
    );
    expect(materialized.gate.ok).toBe(true);
    expect(materialized.gate.failing.join(",")).not.toContain("variety");
  });

  it("fails a plan that declares sound the timeline never got", () => {
    const withSound: EditPlan = {
      ...plan,
      audioDecisions: [{ type: "music", sourceVideoId: "audio-1", startTime: 0, duration: 4, rationale: "bed" }],
    };
    const review = reviewMaterializedDraft(
      withSound,
      { videos: [] },
      { clipIds: ["clip-1", "clip-2"], textIds: [], effectCount: 1, transitionCount: 1, audioCount: 0 },
      reviewEditPlan(withSound, undefined, undefined, undefined, "make a highlight"),
    );
    expect(review.gate.failing).toContain("execution:audio");
  });
});