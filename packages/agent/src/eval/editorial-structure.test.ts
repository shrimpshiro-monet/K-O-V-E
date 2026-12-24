import { describe, expect, it } from "vitest";
import type {
  CreativeDirection,
  EditPlan,
  PlannedCameraMove,
  PlannedEffectSpec,
  PlannedSegment,
  PlannedSpeedRamp,
  SegmentMap,
} from "@kove-advanced/creation-schema";
import { inspectEditorialPlan } from "./editorial-structure";

const segmentMap: SegmentMap = {
  videos: [
    {
      videoId: "video-1",
      duration: 12,
      segments: [
        {
          id: "segment-1",
          startTime: 0,
          endTime: 4,
          description: "Curry gathers and drives.",
          sceneType: "action",
          motionLevel: "high",
          hasDialogue: false,
          visualContent: "Curry drives into the lane.",
          confidence: 0.9,
        },
        {
          id: "segment-2",
          startTime: 4,
          endTime: 8,
          description: "Release and swish.",
          sceneType: "action",
          motionLevel: "high",
          hasDialogue: false,
          visualContent: "Curry releases the shot.",
          confidence: 0.9,
        },
        {
          id: "segment-3",
          startTime: 8,
          endTime: 12,
          description: "Crowd reaction.",
          sceneType: "action",
          motionLevel: "medium",
          hasDialogue: false,
          visualContent: "Crowd cheers.",
          confidence: 0.9,
        },
      ],
    },
  ],
};

function segment({
  id,
  startTime = 0,
  endTime = 4,
  speed,
  speedRamp,
  cameraMoves,
  effects,
  effectSpecs,
  trackIndex,
  targetPosition,
}: {
  id: string;
  startTime?: number;
  endTime?: number;
  speed?: number;
  speedRamp?: PlannedSpeedRamp;
  cameraMoves?: readonly PlannedCameraMove[];
  effects?: readonly string[];
  effectSpecs?: readonly PlannedEffectSpec[];
  trackIndex?: number;
  targetPosition?: number;
}): PlannedSegment {
  return {
    sourceVideoId: "video-1",
    sourceStartTime: startTime,
    sourceEndTime: endTime,
    trackIndex,
    targetPosition,
    speed,
    speedRamp,
    cameraMoves: cameraMoves ?? [],
    effects: effects ?? [],
    effectSpecs: effectSpecs ?? [],
    layout: undefined,
    hold: undefined,
    rationale: `Segment ${id}`,
  };
}

const basePlan: EditPlan = {
  segments: [segment({ id: "seg-1", endTime: 4 }), segment({ id: "seg-2", startTime: 4, endTime: 8 })],
  textElements: [],
  effects: [],
  transitions: [],
  audioDecisions: [],
  metadata: {
    targetDuration: 8,
    targetPlatform: "tiktok",
    genre: "sports-montage",
    pacing: "fast",
    rationale: "Curry highlight",
  },
};

function direction({
  temporalIntent = [],
  evidence = [],
  sequence = [],
  relationships = [],
}: {
  temporalIntent?: readonly {
    readonly at: { readonly type: string; readonly videoId: string; readonly segmentId: string; readonly startTime: number; readonly endTime?: number };
    readonly treatment: "none" | "speed" | "camera" | "effect" | "text" | "transition" | "audio";
    readonly purpose: string;
    readonly intensity: "subtle" | "medium" | "strong";
    readonly evidence?: readonly { readonly type: string; readonly videoId: string; readonly segmentId: string; readonly startTime: number; readonly endTime?: number }[];
  }[];
  evidence?: readonly { readonly type: string; readonly videoId: string; readonly segmentId: string; readonly startTime: number; readonly endTime?: number }[];
  sequence?: readonly {
    readonly momentIds: readonly string[];
    readonly evidence: readonly { readonly type: string; readonly videoId: string; readonly segmentId: string; readonly startTime: number; readonly endTime?: number }[];
  }[];
  relationships?: readonly {
    readonly from: { readonly type: string; readonly videoId: string; readonly segmentId: string; readonly startTime: number; readonly endTime?: number };
    readonly to: { readonly type: string; readonly videoId: string; readonly segmentId: string; readonly startTime: number; readonly endTime?: number };
    readonly interpretation: string;
    readonly evidence: readonly { readonly type: string; readonly videoId: string; readonly segmentId: string; readonly startTime: number; readonly endTime?: number }[];
  }[];
}): CreativeDirection {
  return {
    id: "curry-highlight",
    premise: "Three Curry makes, counted down 3-2-1.",
    sequence: sequence as any,
    relationships: relationships as any,
    temporalIntent: temporalIntent as any,
    tradeoffs: ["Keep the release held on each shot."],
    evidence: evidence as any,
  };
}

describe("inspectEditorialPlan", () => {
  it("surfaces no diagnostics for a plan that realizes every declared treatment", () => {
    const dir = direction({
      temporalIntent: [
        {
          at: { type: "segment", videoId: "video-1", segmentId: "segment-1", startTime: 0 },
          treatment: "speed",
          purpose: "Slow the drive.",
          intensity: "medium",
        },
        {
          at: { type: "segment", videoId: "video-1", segmentId: "segment-1", startTime: 0 },
          treatment: "camera",
          purpose: "Push in.",
          intensity: "subtle",
        },
        {
          at: { type: "segment", videoId: "video-1", segmentId: "segment-1", startTime: 0 },
          treatment: "effect",
          purpose: "Grade the shot.",
          intensity: "subtle",
        },
        {
          at: { type: "segment", videoId: "video-1", segmentId: "segment-1", startTime: 0 },
          treatment: "transition",
          purpose: "Cut to the next.",
          intensity: "subtle",
        },
        {
          at: { type: "segment", videoId: "video-1", segmentId: "segment-1", startTime: 0 },
          treatment: "text",
          purpose: "Number card.",
          intensity: "subtle",
        },
        {
          at: { type: "segment", videoId: "video-1", segmentId: "segment-1", startTime: 0 },
          treatment: "audio",
          purpose: "Crowd bed.",
          intensity: "subtle",
        },
      ],
    });
    const plan: EditPlan = {
      ...basePlan,
      segments: [
        segment({ id: "seg-1", endTime: 4, speedRamp: { keyframes: [{ time: 0, speed: 1 }, { time: 2, speed: 0.5 }] }, cameraMoves: [{ move: "slow-push" }], effects: ["grain"], effectSpecs: [{ type: "brightness", params: {}, rationale: "lift" }] }),
        segment({ id: "seg-2", startTime: 4, endTime: 8 }),
      ],
      transitions: [{ afterSegmentIndex: 0, type: "crossfade", duration: 0.25, rationale: "cut" }],
      textElements: [{ content: "3", style: "title", startTime: 0, duration: 1, rationale: "card" }],
      audioDecisions: [{ type: "music", startTime: 0, duration: 8, rationale: "bed" }],
    };

    const diagnostics = inspectEditorialPlan(dir, plan, segmentMap);

    expect(diagnostics).toEqual([]);
  });

  it("warns when a declared treatment has no plan structure", () => {
    const dir = direction({
      temporalIntent: [
        {
          at: { type: "segment", videoId: "video-1", segmentId: "segment-1", startTime: 0 },
          treatment: "camera",
          purpose: "Push in.",
          intensity: "subtle",
        },
        {
          at: { type: "segment", videoId: "video-1", segmentId: "segment-1", startTime: 0 },
          treatment: "audio",
          purpose: "Crowd bed.",
          intensity: "subtle",
        },
      ],
    });

    const diagnostics = inspectEditorialPlan(dir, basePlan, segmentMap);

    const codes = diagnostics.map((d) => d.code);
    expect(codes).toContain("unrealized_treatment");
    expect(diagnostics.some((d) => d.path === "temporalIntent.0")).toBe(true);
    expect(diagnostics.some((d) => d.path === "temporalIntent.1")).toBe(true);
    // All are advisory, none are errors.
    expect(diagnostics.every((d) => d.severity === "advisory")).toBe(true);
  });

  it("does not warn for treatments the direction never declared", () => {
    const dir = direction({
      temporalIntent: [
        {
          at: { type: "segment", videoId: "video-1", segmentId: "segment-1", startTime: 0 },
          treatment: "none",
          purpose: "Hold the shot.",
          intensity: "subtle",
        },
      ],
    });

    const diagnostics = inspectEditorialPlan(dir, basePlan, segmentMap);

    expect(diagnostics.filter((d) => d.code === "unrealized_treatment")).toEqual([]);
  });

  it("flags evidence that cites a full segment as broad_range_evidence", () => {
    const dir = direction({
      evidence: [{ type: "segment", videoId: "video-1", segmentId: "segment-1", startTime: 0, endTime: 4 }],
    });

    const diagnostics = inspectEditorialPlan(dir, basePlan, segmentMap);

    expect(diagnostics.map((d) => d.code)).toEqual(["broad_range_evidence"]);
    expect(diagnostics[0]!.path).toBe("evidence.0");
    expect(diagnostics[0]!.message).toContain("segment-1");
  });

  it("does not flag a tight, specific evidence range", () => {
    const dir = direction({
      evidence: [{ type: "segment", videoId: "video-1", segmentId: "segment-1", startTime: 1, endTime: 2 }],
    });

    const diagnostics = inspectEditorialPlan(dir, basePlan, segmentMap);

    expect(diagnostics.filter((d) => d.code === "broad_range_evidence")).toEqual([]);
  });

  it("flags transitions anchored outside the plan or after the final segment", () => {
    const dir = direction({});
    const plan: EditPlan = {
      ...basePlan,
      transitions: [
        { afterSegmentIndex: 5, type: "crossfade", duration: 0.25, rationale: "oob" },
        { afterSegmentIndex: 1, type: "crossfade", duration: 0.25, rationale: "after last" },
      ],
    };

    const diagnostics = inspectEditorialPlan(dir, plan, segmentMap);

    const codes = diagnostics.map((d) => d.code);
    expect(codes.filter((c) => c === "unplaced_transition").length).toBe(2);
    expect(diagnostics.some((d) => d.path === "transitions.0.afterSegmentIndex")).toBe(true);
    expect(diagnostics.some((d) => d.path === "transitions.1.afterSegmentIndex")).toBe(true);
  });

  it("flags audio decisions with unknown or out-of-range source video", () => {
    const dir = direction({});
    const plan: EditPlan = {
      ...basePlan,
      audioDecisions: [
        { type: "music", sourceVideoId: "video-missing", startTime: 0, duration: 4, rationale: "bed" },
        { type: "music", sourceVideoId: "video-1", sourceStartTime: 0, sourceEndTime: 999, startTime: 0, duration: 4, rationale: "bed" },
      ],
    };

    const diagnostics = inspectEditorialPlan(dir, plan, segmentMap);

    const codes = diagnostics.map((d) => d.code);
    expect(codes.filter((c) => c === "unreferenced_audio").length).toBe(2);
    expect(diagnostics.some((d) => d.path === "audioDecisions.0.sourceVideoId")).toBe(true);
    expect(diagnostics.some((d) => d.path === "audioDecisions.1")).toBe(true);
  });

  it("flags a segment whose raw speed deviates from 1x", () => {
    const dir = direction({});
    const plan: EditPlan = {
      ...basePlan,
      segments: [segment({ id: "seg-1", endTime: 4, speed: 0.5 }), segment({ id: "seg-2", startTime: 4, endTime: 8 })],
    };

    const diagnostics = inspectEditorialPlan(dir, plan, segmentMap);

    expect(diagnostics.map((d) => d.code)).toEqual(["speed_position_mismatch"]);
    expect(diagnostics[0]!.path).toBe("segments.0.speed");
    expect(diagnostics[0]!.message).toContain("0.50x");
  });

  it("returns diagnostics without altering the plan", () => {
    const dir = direction({
      temporalIntent: [{ at: { type: "segment", videoId: "video-1", segmentId: "segment-1", startTime: 0 }, treatment: "camera", purpose: "x", intensity: "subtle" }],
    });

    const before = JSON.stringify(basePlan);
    const diagnostics = inspectEditorialPlan(dir, basePlan, segmentMap);
    const after = JSON.stringify(basePlan);

    expect(diagnostics.length).toBeGreaterThan(0);
    expect(before).toBe(after);
    expect(diagnostics.every((d) => d.severity === "advisory")).toBe(true);
  });

  it("treats an explicit 'none' treatment as a valid choice (no unrealized warning)", () => {
    const dir = direction({
      temporalIntent: [
        { at: { type: "segment", videoId: "video-1", segmentId: "segment-1", startTime: 0 }, treatment: "none", purpose: "Hold the shot.", intensity: "subtle" },
        { at: { type: "segment", videoId: "video-1", segmentId: "segment-1", startTime: 0 }, treatment: "speed", purpose: "Slow the drive.", intensity: "medium" },
      ],
    });
    const plan: EditPlan = {
      ...basePlan,
      segments: [segment({ id: "seg-1", endTime: 4, speed: 0.5 }), segment({ id: "seg-2", startTime: 4, endTime: 8 })],
    };

    const diagnostics = inspectEditorialPlan(dir, plan, segmentMap);

    const codes = diagnostics.map((d) => d.code);
    // "none" must not warn; "speed" is realized via raw speed field.
    expect(codes).not.toContain("unrealized_treatment");
    expect(diagnostics.every((d) => d.severity === "advisory")).toBe(true);
  });

  it("emits no diagnostics for an empty direction against a minimal plan", () => {
    const dir = direction({});
    const diagnostics = inspectEditorialPlan(dir, basePlan, segmentMap);

    expect(diagnostics).toEqual([]);
  });

  it("does not flag speedRamp as a speed_position_mismatch (it is proper structure)", () => {
    const dir = direction({});
    const plan: EditPlan = {
      ...basePlan,
      segments: [
        segment({ id: "seg-1", endTime: 4, speedRamp: { keyframes: [{ time: 0, speed: 1 }, { time: 2, speed: 0.5 }] } }),
        segment({ id: "seg-2", startTime: 4, endTime: 8 }),
      ],
    };

    const diagnostics = inspectEditorialPlan(dir, plan, segmentMap);

    expect(diagnostics.filter((d) => d.code === "speed_position_mismatch")).toEqual([]);
    // speedRamp realizes the speed treatment, so no unrealized_treatment either.
    expect(diagnostics.filter((d) => d.code === "unrealized_treatment")).toEqual([]);
  });

  it("every diagnostic code carries advisory severity", () => {
    const dir = direction({
      temporalIntent: [{ at: { type: "segment", videoId: "video-1", segmentId: "segment-1", startTime: 0 }, treatment: "camera", purpose: "x", intensity: "subtle" }],
    });
    const plan: EditPlan = {
      ...basePlan,
      transitions: [{ afterSegmentIndex: 5, type: "crossfade", duration: 0.25, rationale: "oob" }],
      audioDecisions: [{ type: "music", sourceVideoId: "missing", startTime: 0, duration: 4, rationale: "bed" }],
    };

    const diagnostics = inspectEditorialPlan(dir, plan, segmentMap);

    expect(diagnostics.length).toBeGreaterThan(0);
    expect(diagnostics.every((d) => d.severity === "advisory")).toBe(true);
    expect(
      diagnostics.every((d) =>
        [
          "unrealized_treatment",
          "broad_range_evidence",
          "unplaced_transition",
          "unreferenced_audio",
          "speed_position_mismatch",
        ].includes(d.code),
      ),
    ).toBe(true);
  });
});

describe("segment planner fixtures", () => {
  it("builds a minimal valid segment", () => {
    const seg = segment({ id: "s", endTime: 3 });
    expect(seg.sourceStartTime).toBe(0);
    expect(seg.sourceEndTime).toBe(3);
  });
});
