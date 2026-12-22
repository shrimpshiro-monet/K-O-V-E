import { describe, expect, it } from "vitest";
import type { CreativeDirection, EditPlan, PlannedSegment } from "@kove-advanced/creation-schema";
import { compareAblation, measureAblationSignal } from "./ablation-signals";

function segment(videoId: string, start: number, end: number): PlannedSegment {
  return {
    sourceVideoId: videoId,
    sourceStartTime: start,
    sourceEndTime: end,
    effects: [],
    rationale: "shot",
  };
}

function plan(...segments: PlannedSegment[]): EditPlan {
  return {
    segments,
    textElements: [],
    effects: [],
    transitions: [],
    audioDecisions: [],
    metadata: {
      targetDuration: segments.reduce((sum, item) => sum + (item.sourceEndTime - item.sourceStartTime), 0),
      targetPlatform: "tiktok",
      genre: "test",
      pacing: "medium",
      rationale: "test",
    },
  };
}

function direction(
  items: CreativeDirection["sequence"],
): CreativeDirection {
  return {
    id: "test",
    premise: "test",
    sequence: items,
    temporalIntent: [],
    tradeoffs: [],
    evidence: items.flatMap((item) => item.evidence),
  };
}

const payoffDirection = direction([
  {
    role: "payoff",
    momentIds: ["s"],
    interpretation: "peak",
    evidence: [{ type: "segment", videoId: "v", segmentId: "s", startTime: 8, endTime: 10 }],
  },
]);

describe("ablation signals", () => {
  it("detects an earlier sport payoff as the preregistered change", () => {
    const before = measureAblationSignal(plan(segment("v", 0, 2), segment("v", 8, 10)), payoffDirection, "sport");
    const after = measureAblationSignal(plan(segment("v", 8, 10), segment("v", 0, 2)), payoffDirection, "sport");
    expect(compareAblation("sport", before, after).status).toBe("changed");
  });

  it("reports redundancy when the payoff stays in place", () => {
    const before = measureAblationSignal(plan(segment("v", 0, 2), segment("v", 8, 10)), payoffDirection, "sport");
    expect(compareAblation("sport", before, before).status).toBe("redundant");
  });

  it("measures speech preface before the explanatory point", () => {
    const speechDirection = direction([
      {
        role: "hook",
        momentIds: ["r"],
        interpretation: "reaction",
        evidence: [{ type: "segment", videoId: "v", segmentId: "r", startTime: 0, endTime: 2 }],
      },
      {
        role: "development",
        momentIds: ["p"],
        interpretation: "point",
        evidence: [{ type: "segment", videoId: "v", segmentId: "p", startTime: 8, endTime: 10 }],
      },
    ]);
    const before = measureAblationSignal(
      plan(segment("v", 0, 2), segment("v", 8, 10)),
      speechDirection,
      "speech",
    );
    const after = measureAblationSignal(plan(segment("v", 8, 10)), speechDirection, "speech");
    expect(before.prefaceSeconds).toBe(2);
    expect(compareAblation("speech", before, after).status).toBe("changed");
  });

  it("detects an earlier second source video in mixed footage", () => {
    const mixedDirection = direction([
      {
        role: "setup",
        momentIds: ["a"],
        interpretation: "first",
        evidence: [{ type: "segment", videoId: "a", segmentId: "s", startTime: 0, endTime: 2 }],
      },
    ]);
    const before = measureAblationSignal(plan(segment("a", 0, 2), segment("b", 0, 2)), mixedDirection, "multi");
    const after = measureAblationSignal(plan(segment("b", 0, 2), segment("a", 0, 2)), mixedDirection, "multi");
    expect(before.secondVideoFirstIndex).toBe(1);
    expect(compareAblation("multi", before, after).status).toBe("changed");
  });
});
