import { describe, expect, it } from "vitest";
import type {
  CreativeDirection,
  EditPlan,
  EvidenceRef,
  PlannedSegment,
} from "@kove-advanced/creation-schema";
import { inspectEditorialPlan } from "./editorial-structure";

const reaction: EvidenceRef = {
  type: "segment",
  videoId: "source-1",
  segmentId: "reaction",
  startTime: 0,
  endTime: 2,
};
const shot: EvidenceRef = {
  type: "segment",
  videoId: "source-1",
  segmentId: "shot",
  startTime: 5,
  endTime: 8,
};

function direction(overrides: Partial<CreativeDirection> = {}): CreativeDirection {
  return {
    id: "reaction-then-shot",
    premise: "The quiet reaction creates anticipation for the shot.",
    sequence: [
      {
        momentIds: ["reaction"],
        evidence: [reaction],
        interpretation: "A held reaction creates a question.",
      },
      {
        momentIds: ["shot"],
        evidence: [shot],
        interpretation: "The shot resolves the question.",
      },
    ],
    temporalIntent: [],
    tradeoffs: ["Delay the action hook in favour of anticipation."],
    evidence: [reaction, shot],
    ...overrides,
  };
}

function segment(
  sourceStartTime: number,
  sourceEndTime: number,
  targetPosition: number,
  overrides: Partial<PlannedSegment> = {},
): PlannedSegment {
  return {
    sourceVideoId: "source-1",
    sourceStartTime,
    sourceEndTime,
    targetPosition,
    effects: [],
    rationale: "Selected because it advances the intended sequence.",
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
        (end, item) => Math.max(end, (item.targetPosition ?? 0) + item.sourceEndTime - item.sourceStartTime),
        0,
      ),
      targetPlatform: "social",
      genre: "editorial-fixture",
      pacing: "medium",
      rationale: "Fixture for direction-to-edit integrity.",
    },
    ...overrides,
  };
}

describe("inspectEditorialPlan", () => {
  it("accepts a quiet, hard-cut edit when restraint is the selected creative intent", () => {
    const quietDirection = direction({
      temporalIntent: [],
    });
    const quietPlan = plan([
      segment(0, 2, 0),
      segment(5, 8, 2),
    ]);

    expect(inspectEditorialPlan(quietPlan, quietDirection)).toEqual([]);
  });

  it("detects when the compiled edit reverses the selected narrative sequence", () => {
    const reversed = plan([
      segment(5, 8, 0),
      segment(0, 2, 3),
    ]);

    expect(inspectEditorialPlan(reversed, direction())).toEqual([
      expect.objectContaining({
        code: "sequence-order-mismatch",
        path: "sequence.1",
      }),
    ]);
  });

  it("detects a selected moment that disappeared during compilation", () => {
    const missingShot = plan([segment(0, 2, 0)]);

    expect(inspectEditorialPlan(missingShot, direction())).toEqual([
      expect.objectContaining({
        code: "sequence-moment-missing",
        path: "sequence.1",
      }),
    ]);
  });

  it("checks that requested treatments are materialized at their cited source moment", () => {
    const temporalIntent: CreativeDirection["temporalIntent"] = [
      {
        at: shot,
        treatment: "camera",
        purpose: "A subtle push gives the release emphasis.",
        intensity: "subtle",
        evidence: [shot],
      },
      {
        at: shot,
        treatment: "speed",
        purpose: "Briefly stretch the release.",
        intensity: "medium",
        evidence: [shot],
      },
      {
        at: shot,
        treatment: "effect",
        purpose: "A restrained accent marks the release.",
        intensity: "subtle",
        evidence: [shot],
      },
      {
        at: shot,
        treatment: "text",
        purpose: "Identify the player at the payoff.",
        intensity: "subtle",
        evidence: [shot],
      },
      {
        at: shot,
        treatment: "transition",
        purpose: "Carry the movement into the next shot.",
        intensity: "subtle",
        evidence: [shot],
      },
      {
        at: shot,
        treatment: "audio",
        purpose: "Let the impact sound punctuate the release.",
        intensity: "medium",
        evidence: [shot],
      },
    ];
    const treated = plan([
      segment(5, 8, 0, {
        cameraMoves: [{ move: "slow-push", intensity: 0.3 }],
        speed: 0.8,
        effectSpecs: [{
          type: "glow",
          params: {},
          rationale: "A subtle release accent.",
        }],
      }),
    ], {
      textElements: [{
        content: "CURRY",
        style: "title",
        startTime: 0,
        duration: 2,
        rationale: "Identify the player at the payoff.",
      }],
      transitions: [{
        afterSegmentIndex: 0,
        type: "crossfade",
        duration: 0.15,
        rationale: "Carry the movement into the next shot.",
      }],
      audioDecisions: [{
        type: "sfx",
        startTime: 0,
        duration: 0.2,
        volume: 0.5,
        rationale: "Punctuate the release.",
      }],
    });

    expect(inspectEditorialPlan(treated, direction({ temporalIntent }))).toEqual([]);
  });

  it("reports a requested treatment that the compiler did not materialize", () => {
    const temporalIntent: CreativeDirection["temporalIntent"] = [{
      at: shot,
      treatment: "camera",
      purpose: "Push into the release.",
      intensity: "subtle",
      evidence: [shot],
    }];
    const untreated = plan([segment(5, 8, 0)]);

    expect(inspectEditorialPlan(untreated, direction({ temporalIntent }))).toEqual([
      expect.objectContaining({
        code: "temporal-intent-missing",
        path: "temporalIntent.0",
      }),
    ]);
  });

  it("does not require a treatment when the direction explicitly chooses none", () => {
    const temporalIntent: CreativeDirection["temporalIntent"] = [{
      at: shot,
      treatment: "none",
      purpose: "Keep the release clean and natural.",
      intensity: "subtle",
      evidence: [shot],
    }];

    expect(
      inspectEditorialPlan(plan([segment(5, 8, 0)]), direction({ temporalIntent })),
    ).toEqual([]);
  });
});
