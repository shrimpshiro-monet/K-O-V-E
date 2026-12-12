import { describe, expect, it } from "vitest";
import type { SegmentMap } from "./segment-map";
import type { CreativeBrief, CreativeDirection, EvidenceRef } from "../index";
import {
  CreativeBriefSchema,
  CreativeDirectionSchema,
  EvidenceRefSchema,
  validateCreativeBrief,
  validateCreativeDirection,
} from "../index";

const segmentMap: SegmentMap = {
  videos: [
    {
      videoId: "video-1",
      duration: 8,
      segments: [
        {
          id: "segment-1",
          startTime: 0,
          endTime: 4,
          description: "The speaker pauses, then smiles.",
          sceneType: "talking",
          motionLevel: "low",
          motionPeak: 0.7,
          hasDialogue: true,
          visualContent: "The speaker looks down and smiles.",
          confidence: 0.95,
          beatTimestamps: [2.5],
          transcript: [{ startTime: 1, endTime: 2, text: "I did not expect that." }],
        },
      ],
    },
  ],
};

const segmentEvidence: EvidenceRef = {
  type: "segment" as const,
  videoId: "video-1",
  segmentId: "segment-1",
  startTime: 0,
  endTime: 4,
};

const frameEvidence = {
  type: "frame" as const,
  videoId: "video-1",
  segmentId: "segment-1",
  startTime: 0.5,
  evidenceId: "frame-1",
};

const trustedFrames = [
  { evidenceId: "frame-1", videoId: "video-1", segmentId: "segment-1", timestamp: 0.5 },
];

const brief: CreativeBrief = {
  intent: {
    experience: "Make the audience lean in, then feel the speaker's relief.",
    audienceExpectation: "A personal moment, not a punchy highlight reel.",
    emotionalTrajectory: [{ emotion: "curiosity" }, { emotion: "relief" }],
  },
  premise: "The small smile is the emotional centre of the clip.",
  storyRoles: [],
  rhythm: { philosophy: "restrained", patternInterrupt: true },
  restraint: ["Do not add an effect to the smile."],
  evidence: [segmentEvidence],
};

const direction: CreativeDirection = {
  id: "quiet-payoff",
  premise: "Hold the pause so the smile lands without announcing it.",
  sequence: [
    {
      momentIds: ["segment-1"],
      evidence: [segmentEvidence],
      interpretation: "The pause earns a longer hold before the smile.",
    },
  ],
  relationships: [
    {
      from: { type: "transcript", videoId: "video-1", segmentId: "segment-1", startTime: 1, endTime: 2 },
      to: frameEvidence,
      interpretation: "The restrained delivery makes the small smile feel like a release.",
      evidence: [segmentEvidence],
    },
  ],
  temporalIntent: [
    {
      at: { type: "beat", videoId: "video-1", segmentId: "segment-1", startTime: 2.5 },
      treatment: "none",
      purpose: "Let the silence breathe past the beat.",
      intensity: "subtle",
      evidence: [{ type: "motion", videoId: "video-1", segmentId: "segment-1", startTime: 3 }],
    },
  ],
  tradeoffs: ["Keep the pause even if it makes the edit less dense."],
  evidence: [segmentEvidence],
};

describe("creative decision schemas", () => {
  it("accepts a grounded brief without imposing narrative roles", () => {
    const parsed = CreativeBriefSchema.safeParse(brief);

    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.storyRoles).toEqual([]);
    expect(CreativeBriefSchema.safeParse({ ...brief, storyRoles: undefined }).success).toBe(true);
  });

  it("accepts an unlabeled sequence and an open-ended relationship interpretation", () => {
    const parsed = CreativeDirectionSchema.safeParse(direction);

    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.sequence[0]?.role).toBeUndefined();
  });

  it("rejects malformed or underspecified evidence references", () => {
    expect(EvidenceRefSchema.safeParse({ ...segmentEvidence, startTime: -1 }).success).toBe(false);
    expect(EvidenceRefSchema.safeParse({ ...frameEvidence, evidenceId: undefined }).success).toBe(false);
    expect(CreativeDirectionSchema.safeParse({
      ...direction,
      sequence: [{ ...direction.sequence[0], evidence: [] }],
    }).success).toBe(false);
  });
});

describe("creative evidence validation", () => {
  it("accepts evidence only when each modality exists at the referenced source time", () => {
    const allEvidence = [
      segmentEvidence,
      frameEvidence,
      { type: "transcript" as const, videoId: "video-1", segmentId: "segment-1", startTime: 1.2, endTime: 1.8 },
      { type: "beat" as const, videoId: "video-1", segmentId: "segment-1", startTime: 2.5 },
      { type: "motion" as const, videoId: "video-1", segmentId: "segment-1", startTime: 3 },
    ];

    expect(validateCreativeBrief({ ...brief, evidence: allEvidence }, segmentMap, trustedFrames)).toEqual([]);
  });

  it("rejects claims that cite an unknown segment, absent transcript, or unindexed frame", () => {
    const invalidBrief = {
      ...brief,
      evidence: [
        { ...segmentEvidence, segmentId: "missing-segment" },
        { type: "transcript", videoId: "video-1", segmentId: "segment-1", startTime: 2.1, endTime: 2.4 },
        { ...frameEvidence, evidenceId: "missing-frame" },
      ],
    };

    const issues = validateCreativeBrief(invalidBrief, segmentMap, trustedFrames);
    expect(issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining(["unknown_segment", "unsupported_transcript_evidence", "unknown_frame_evidence"]),
    );
  });

  it("rejects evidence from a video that is not in the supplied SegmentMap", () => {
    const issues = validateCreativeBrief({
      ...brief,
      evidence: [{ ...segmentEvidence, videoId: "video-unknown" }],
    }, segmentMap);

    expect(issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "unknown_source_video" }),
    ]));
  });

  it("rejects a frame index entry with a non-finite timestamp", () => {
    const issues = validateCreativeBrief(
      { ...brief, evidence: [frameEvidence] },
      segmentMap,
      [{ ...trustedFrames[0]!, timestamp: Number.NaN }],
    );

    expect(issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "unknown_frame_evidence" }),
    ]));
  });

  it("rejects a direction whose sequence moment is not backed by its evidence", () => {
    const invalidDirection = {
      ...direction,
      sequence: [{ ...direction.sequence[0], momentIds: ["unseen-moment"] }],
    };

    expect(validateCreativeDirection(invalidDirection, segmentMap)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "unknown_moment" }),
      ]),
    );
  });

  it("rejects evidence ranges that extend outside the cited segment", () => {
    const issues = validateCreativeBrief({
      ...brief,
      evidence: [{ ...segmentEvidence, startTime: 3.5, endTime: 4.5 }],
    }, segmentMap, trustedFrames);

    expect(issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "evidence_out_of_range" }),
    ]));
  });
});
