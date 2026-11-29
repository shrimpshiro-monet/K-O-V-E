import { describe, expect, it } from "vitest";
import type { EditPlan } from "@kove-advanced/creation-schema";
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
    // Two splices with one effect: density is reported but never forces a
    // revision — a sparse edit that matches the style target can ship.
    expect(review.density.score).toBeLessThan(0.6);
    expect(review.needsRevision).toBe(false);
    expect(review.revisionBrief).not.toContain("Density score");
    expect(review.revisionBrief).not.toContain("cameraMoves");
  });

  it("accepts a well-timed edit with zero effects", () => {
    const clean: EditPlan = {
      ...plan,
      segments: plan.segments.map((segment) => ({ ...segment, effects: [] })),
    };
    const review = reviewEditPlan(clean, {
      id: "clean",
      name: "Clean",
      description: "Nothing needs decorating",
      rules: {
        pacing: "fast",
        transitionPreference: ["hardCut"],
        effectPalette: [],
        textStyle: "minimal",
        cutStyle: "hard",
        musicRole: "background",
      },
      cutsPerMinuteTarget: [24, 45],
    });

    expect(review.profile.effectPalette).toEqual([]);
    expect(review.score).toBe(1);
    expect(review.needsRevision).toBe(false);
    expect(review.revisionBrief).not.toContain("Density");
  });

  it("requests a revision for bad style even when the timeline is crowded with effects", () => {
    const busy: EditPlan = {
      ...plan,
      segments: plan.segments.map((segment) => ({
        ...segment,
        effects: ["glow", "vignette", "chromatic-aberration", "grain", "sharpen"],
      })),
    };
    const review = reviewEditPlan(busy, {
      id: "soft",
      name: "Soft",
      description: "Slow, soft edit",
      rules: {
        pacing: "slow",
        transitionPreference: ["crossfade"],
        effectPalette: ["vignette"],
        textStyle: "minimal",
        cutStyle: "soft",
        musicRole: "background",
      },
      cutsPerMinuteTarget: [5, 10],
    });

    expect(review.profile.effectPalette.length).toBeGreaterThanOrEqual(3);
    expect(review.score).toBeLessThan(0.6);
    expect(review.needsRevision).toBe(true);
    expect(review.deviations.join(" ")).toContain("cutStyle");
    expect(review.revisionBrief).toContain("Style match");
    expect(review.revisionBrief).not.toContain("Density score");
  });

  it("detects a requested cinematic grade the plan never applies", () => {
    const request = "Give this a cinematic grade";

    const graded = reviewEditPlan({
      ...plan,
      segments: plan.segments.map((segment) => ({ ...segment, effects: ["colorGrade"] })),
    }, undefined, undefined, undefined, request);
    expect(graded.deviations.join(" ")).not.toContain("grade");
    expect(graded.needsRevision).toBe(false);

    const ungraded = reviewEditPlan(plan, undefined, undefined, undefined, request);
    expect(ungraded.deviations.join(" ")).toContain("grade");
    expect(ungraded.score).toBeLessThanOrEqual(0.5);
    expect(ungraded.needsRevision).toBe(true);
    expect(ungraded.revisionBrief).toContain("grade");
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
});