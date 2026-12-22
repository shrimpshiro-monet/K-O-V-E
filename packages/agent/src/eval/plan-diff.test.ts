import { describe, expect, it } from "vitest";
import type { CreativeDirection, EditPlan, PlannedSegment } from "@kove-advanced/creation-schema";
import { diffEditPlans, traceDirectionEvidence } from "./plan-diff";

function segment(overrides: Partial<PlannedSegment> = {}): PlannedSegment {
  return {
    sourceVideoId: "video-1",
    sourceStartTime: 0,
    sourceEndTime: 4,
    effects: [],
    rationale: "a shot",
    ...overrides,
  };
}

function plan(segments: readonly PlannedSegment[], overrides: Partial<EditPlan> = {}): EditPlan {
  return {
    segments,
    textElements: [],
    effects: [],
    transitions: [],
    audioDecisions: [],
    metadata: {
      targetDuration: segments.reduce(
        (sum, item) => sum + (item.sourceEndTime - item.sourceStartTime),
        0,
      ),
      targetPlatform: "tiktok",
      genre: "test",
      pacing: "medium",
      rationale: "test plan",
    },
    ...overrides,
  };
}

const direction: CreativeDirection = {
  id: "quiet-open",
  premise: "Open on the reaction.",
  sequence: [{
    momentIds: ["segment-1"],
    evidence: [{
      type: "segment",
      videoId: "video-1",
      segmentId: "segment-1",
      startTime: 0,
      endTime: 5,
    }],
    interpretation: "The reaction earns the later shot.",
  }],
  temporalIntent: [],
  tradeoffs: ["Less immediate action."],
  evidence: [{
    type: "segment",
    videoId: "video-1",
    segmentId: "segment-1",
    startTime: 0,
    endTime: 5,
  }],
};

describe("diffEditPlans", () => {
  it("reports no meaningful change for identical edits", () => {
    const result = diffEditPlans(plan([segment()]), plan([segment()]));
    expect(result.changed).toBe(false);
    expect(result.meaningful).toEqual([]);
  });

  it("reports a pure reorder as meaningful", () => {
    const result = diffEditPlans(
      plan([segment({ sourceStartTime: 0 }), segment({ sourceStartTime: 5 })]),
      plan([segment({ sourceStartTime: 5 }), segment({ sourceStartTime: 0 })]),
    );
    expect(result.changed).toBe(true);
    expect(result.meaningful.some((difference) => difference.kind === "order")).toBe(true);
  });

  it("reports a different source range as meaningful", () => {
    const result = diffEditPlans(
      plan([segment({ sourceStartTime: 0 })]),
      plan([segment({ sourceStartTime: 5 })]),
    );
    expect(result.meaningful.some((difference) => difference.kind === "source")).toBe(true);
  });

  it("reports a hold change as meaningful timing", () => {
    const result = diffEditPlans(
      plan([segment({ sourceEndTime: 4 })]),
      plan([segment({ sourceEndTime: 5.5 })]),
    );
    expect(result.meaningful.some((difference) => difference.kind === "timing")).toBe(true);
  });

  it("reports a treatment change as meaningful", () => {
    const result = diffEditPlans(
      plan([segment()]),
      plan([segment({ cameraMoves: [{ move: "slow-push", intensity: 0.4 }] })]),
    );
    expect(result.meaningful.some((difference) => difference.kind === "treatment")).toBe(true);
  });

  it("keeps rationale-only changes superficial", () => {
    const result = diffEditPlans(
      plan([segment({ rationale: "first wording" })]),
      plan([segment({ rationale: "very different wording" })]),
    );
    expect(result.changed).toBe(false);
    expect(result.superficial.length).toBeGreaterThan(0);
  });

  it("reports text, audio, and transition changes", () => {
    const base = plan([segment()]);
    const changed = plan([segment()], {
      textElements: [{
        content: "HELLO",
        style: "title",
        startTime: 0,
        duration: 1,
        rationale: "test",
      }],
      audioDecisions: [{
        type: "music",
        startTime: 0,
        duration: 4,
        rationale: "test",
      }],
      transitions: [{
        afterSegmentIndex: 0,
        type: "cross-dissolve",
        duration: 0.5,
        rationale: "test",
      }],
    });
    const result = diffEditPlans(base, changed);
    expect(result.meaningful.map((difference) => difference.kind)).toEqual(
      expect.arrayContaining(["text", "audio", "transition"]),
    );
  });
});

describe("traceDirectionEvidence", () => {
  it("measures how many planned ranges overlap cited evidence", () => {
    const traced = traceDirectionEvidence(
      plan([
        segment({ sourceStartTime: 1, sourceEndTime: 3 }),
        segment({ sourceStartTime: 8, sourceEndTime: 9 }),
      ]),
      direction,
    );
    expect(traced.plannedSegments).toBe(2);
    expect(traced.coveredSegments).toBe(1);
    expect(traced.ratio).toBe(0.5);
    expect(traced.uncovered).toEqual([{ index: 1, videoId: "video-1", sourceStart: 8, sourceEnd: 9 }]);
  });

  it("treats a cited frame timestamp inside the planned range as coverage", () => {
    const traced = traceDirectionEvidence(
      plan([segment({ sourceStartTime: 1, sourceEndTime: 3 })]),
      {
        ...direction,
        evidence: [{
          type: "frame",
          videoId: "video-1",
          segmentId: "segment-1",
          startTime: 2,
          evidenceId: "frame-1",
        }],
      },
    );
    expect(traced.ratio).toBe(1);
  });
});
