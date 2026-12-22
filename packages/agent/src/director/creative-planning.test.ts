import { describe, expect, it } from "vitest";
import type {
  CreativeBrief,
  CreativeDirection,
  FrameEvidence,
  SegmentMap,
} from "@kove-advanced/creation-schema";
import type { DirectorFrameImage } from "../turn-context";
import {
  applyBriefOverrides,
  indexSourceFrames,
  parseCreativeDecision,
  validateCreativeDecision,
} from "./creative-planning";

const segmentMap: SegmentMap = {
  videos: [{
    videoId: "video-1",
    duration: 5,
    segments: [{
      id: "segment-1",
      startTime: 0,
      endTime: 5,
      description: "A person pauses and smiles.",
      sceneType: "talking",
      motionLevel: "low",
      hasDialogue: true,
      visualContent: "A person pauses and smiles.",
      confidence: 0.9,
      transcript: [{ startTime: 1, endTime: 2, text: "I did not expect that." }],
    }],
  }],
};

const segmentEvidence = {
  type: "segment" as const,
  videoId: "video-1",
  segmentId: "segment-1",
  startTime: 0,
  endTime: 5,
};

const brief: CreativeBrief = {
  intent: {
    experience: "Build curiosity, then land on relief.",
    audienceExpectation: "A personal moment with natural pacing.",
    emotionalTrajectory: [{ emotion: "curiosity" }, { emotion: "relief" }],
  },
  premise: "The small smile is the emotional centre.",
  evidence: [segmentEvidence],
};

function direction(id: string): CreativeDirection {
  return {
    id,
    premise: "Hold the pause so the smile lands.",
    sequence: [{
      momentIds: ["segment-1"],
      evidence: [segmentEvidence],
      interpretation: "The pause earns a longer hold before the smile.",
    }],
    temporalIntent: [],
    tradeoffs: ["Keep the pause even if the edit is less dense."],
    evidence: [segmentEvidence],
  };
}

const frameEvidence: FrameEvidence[] = [{
  evidenceId: "frame-1",
  videoId: "video-1",
  segmentId: "segment-1",
  timestamp: 2,
}];

describe("validateCreativeDecision", () => {
  it("indexes only source images that fall inside a trusted segment", () => {
    const sourceFrame: DirectorFrameImage = {
      videoId: "video-1",
      timestamp: 2,
      dataUrl: "data:image/jpeg;base64,ZmFrZQ==",
      width: 1,
      height: 1,
      role: "source",
    };
    const outOfRangeFrame: DirectorFrameImage = {
      ...sourceFrame,
      timestamp: 5,
    };
    const referenceFrame: DirectorFrameImage = {
      ...sourceFrame,
      videoId: "reference-only",
      role: "reference",
    };

    expect(indexSourceFrames(segmentMap, [sourceFrame, outOfRangeFrame, referenceFrame])).toEqual([
      {
        image: sourceFrame,
        evidence: {
          evidenceId: "source-frame-1",
          videoId: "video-1",
          segmentId: "segment-1",
          timestamp: 2,
        },
      },
    ]);
  });

  it("accepts a single grounded direction without requiring alternatives", () => {
    expect(validateCreativeDecision({
      brief,
      directions: [direction("quiet-payoff")],
      selectedDirectionId: "quiet-payoff",
    }, segmentMap, frameEvidence)).toEqual([]);
  });

  it("returns the typed selected direction for the compiler after validation", () => {
    expect(parseCreativeDecision({
      brief,
      directions: [direction("quiet-payoff")],
      selectedDirectionId: "quiet-payoff",
    }, segmentMap, frameEvidence)).toEqual({
      decision: {
        brief,
        directions: [direction("quiet-payoff")],
        selectedDirectionId: "quiet-payoff",
      },
      issues: [],
    });
  });

  it("accepts two supported directions and a selected direction", () => {
    expect(validateCreativeDecision({
      brief,
      directions: [direction("quiet-payoff"), direction("action-first")],
      selectedDirectionId: "quiet-payoff",
    }, segmentMap, frameEvidence)).toEqual([]);
  });

  it("rejects an empty direction list", () => {
    expect(validateCreativeDecision({
      brief,
      directions: [],
      selectedDirectionId: "quiet-payoff",
    }, segmentMap, frameEvidence)).not.toEqual([]);
  });

  it("rejects more than two directions", () => {
    expect(validateCreativeDecision({
      brief,
      directions: [direction("one"), direction("two"), direction("three")],
      selectedDirectionId: "one",
    }, segmentMap, frameEvidence)).not.toEqual([]);
  });

  it("rejects duplicate direction IDs", () => {
    expect(validateCreativeDecision({
      brief,
      directions: [direction("same"), direction("same")],
      selectedDirectionId: "same",
    }, segmentMap, frameEvidence)).not.toEqual([]);
  });

  it("rejects a selected direction that was not returned", () => {
    expect(validateCreativeDecision({
      brief,
      directions: [direction("quiet-payoff")],
      selectedDirectionId: "missing",
    }, segmentMap, frameEvidence)).not.toEqual([]);
  });

  it("rejects a brief that cites an unindexed frame", () => {
    expect(validateCreativeDecision({
      brief: {
        ...brief,
        evidence: [{
          type: "frame",
          videoId: "video-1",
          segmentId: "segment-1",
          startTime: 2,
          evidenceId: "not-indexed",
        }],
      },
      directions: [direction("quiet-payoff")],
      selectedDirectionId: "quiet-payoff",
    }, segmentMap, frameEvidence)).not.toEqual([]);
  });

  it("rejects direction evidence whose modality is absent at the cited time", () => {
    expect(validateCreativeDecision({
      brief,
      directions: [{
        ...direction("quiet-payoff"),
        evidence: [{
          type: "transcript",
          videoId: "video-1",
          segmentId: "segment-1",
          startTime: 2.5,
          endTime: 3,
        }],
      }],
      selectedDirectionId: "quiet-payoff",
    }, segmentMap, frameEvidence)).not.toEqual([]);
  });

  it("rejects a frame reference from a video absent from trusted source analysis", () => {
    expect(validateCreativeDecision({
      brief: {
        ...brief,
        evidence: [{
          type: "frame",
          videoId: "reference-only",
          segmentId: "reference-segment",
          startTime: 2,
          evidenceId: "reference-frame",
        }],
      },
      directions: [direction("quiet-payoff")],
      selectedDirectionId: "quiet-payoff",
    }, segmentMap, frameEvidence)).not.toEqual([]);
  });
});

describe("applyBriefOverrides", () => {
  it("empties one field in the prompt copy without mutating the source brief", () => {
    const ablated = applyBriefOverrides(brief, { "intent.emotionalTrajectory": [] });
    expect(ablated.intent.emotionalTrajectory).toEqual([]);
    expect(brief.intent.emotionalTrajectory).toEqual([
      { emotion: "curiosity" },
      { emotion: "relief" },
    ]);
  });

  it("rejects an unknown path instead of silently ignoring a misconfigured ablation", () => {
    expect(() => applyBriefOverrides(brief, { "intent.notAField": [] })).toThrow(
      /does not exist/,
    );
  });

  it("rejects an override that makes the brief structurally invalid", () => {
    expect(() => applyBriefOverrides(brief, { "intent.experience": "" })).toThrow(
      /invalid CreativeBrief/,
    );
  });
});
