import { z } from "zod";
import type { DirectorValidationIssue } from "./validate";
import type { SegmentMap, VideoSegment } from "./segment-map";

const EVIDENCE_TYPES = ["segment", "frame", "transcript", "beat", "motion"] as const;
const EDITORIAL_ROLES = ["hook", "setup", "development", "payoff", "landing"] as const;

/** References observed source data; editorial interpretation stays in separate text fields. */
export const EvidenceRefSchema = z
  .object({
    type: z.enum(EVIDENCE_TYPES),
    videoId: z.string().min(1),
    segmentId: z.string().min(1),
    startTime: z.number().finite().nonnegative(),
    endTime: z.number().finite().nonnegative().optional(),
    evidenceId: z.string().min(1).optional(),
  })
  .superRefine((reference, context) => {
    if (reference.endTime !== undefined && reference.endTime < reference.startTime) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["endTime"],
        message: "endTime must not precede startTime.",
      });
    }
    if (reference.type === "frame" && !reference.evidenceId) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["evidenceId"],
        message: "Frame evidence requires an evidenceId.",
      });
    }
  });

export type EvidenceRef = z.infer<typeof EvidenceRefSchema>;

export interface FrameEvidence {
  readonly evidenceId: string;
  readonly videoId: string;
  readonly segmentId: string;
  readonly timestamp: number;
}

const EvidenceListSchema = z.array(EvidenceRefSchema).min(1);

const EditorialRoleSchema = z.object({
  role: z.enum(EDITORIAL_ROLES),
  momentIds: z.array(z.string().min(1)).min(1),
  evidence: EvidenceListSchema,
  rationale: z.string().trim().min(1),
});

const EmotionBeatSchema = z.object({
  emotion: z.string().trim().min(1),
});

export const CreativeBriefSchema = z.object({
  intent: z.object({
    experience: z.string().trim().min(1),
    audienceExpectation: z.string().trim().min(1),
    emotionalTrajectory: z.array(EmotionBeatSchema),
  }),
  premise: z.string().trim().min(1),
  storyRoles: z.array(EditorialRoleSchema).optional(),
  rhythm: z
    .object({
      philosophy: z.enum(["restrained", "medium", "dense"]),
      patternInterrupt: z.boolean(),
    })
    .optional(),
  climax: z
    .object({
      evidence: EvidenceListSchema,
      required: z.boolean(),
    })
    .optional(),
  restraint: z.array(z.string().trim().min(1)).optional(),
  evidence: EvidenceListSchema,
});

export type CreativeBrief = z.infer<typeof CreativeBriefSchema>;

const CreativeSequenceItemSchema = z.object({
  momentIds: z.array(z.string().min(1)).min(1),
  role: z.enum(EDITORIAL_ROLES).optional(),
  evidence: EvidenceListSchema,
  interpretation: z.string().trim().min(1),
});

const CreativeRelationshipSchema = z.object({
  from: EvidenceRefSchema,
  to: EvidenceRefSchema,
  interpretation: z.string().trim().min(1),
  evidence: EvidenceListSchema,
});

const TemporalIntentSchema = z.object({
  at: EvidenceRefSchema,
  treatment: z.enum(["none", "speed", "camera", "effect", "text", "transition", "audio"]),
  purpose: z.string().trim().min(1),
  intensity: z.enum(["subtle", "medium", "strong"]),
  evidence: EvidenceListSchema,
});

export const CreativeDirectionSchema = z.object({
  id: z.string().trim().min(1),
  premise: z.string().trim().min(1),
  sequence: z.array(CreativeSequenceItemSchema).min(1),
  relationships: z.array(CreativeRelationshipSchema).optional(),
  temporalIntent: z.array(TemporalIntentSchema),
  tradeoffs: z.array(z.string().trim().min(1)),
  evidence: EvidenceListSchema,
});

export type CreativeDirection = z.infer<typeof CreativeDirectionSchema>;

const RANGE_EPSILON_SECONDS = 1e-3;

function validationIssue(code: string, message: string, path: string): DirectorValidationIssue {
  return { code, message, path, severity: "error" };
}

function schemaIssues(error: z.ZodError): DirectorValidationIssue[] {
  return error.issues.map((entry) =>
    validationIssue(
      "invalid_creative_structure",
      entry.message,
      entry.path.map(String).join("."),
    ),
  );
}

function supportsEvidenceType(reference: EvidenceRef, segment: VideoSegment): boolean {
  const endTime = reference.endTime ?? reference.startTime;
  switch (reference.type) {
    case "segment":
    case "motion":
      return true;
    case "transcript":
      return segment.transcript?.some(
        (line) =>
          line.text.trim().length > 0 &&
          line.startTime <= endTime + RANGE_EPSILON_SECONDS &&
          line.endTime >= reference.startTime - RANGE_EPSILON_SECONDS,
      ) ?? false;
    case "beat":
      return segment.beatTimestamps?.some(
        (timestamp) =>
          timestamp >= reference.startTime - RANGE_EPSILON_SECONDS &&
          timestamp <= endTime + RANGE_EPSILON_SECONDS,
      ) ?? false;
    case "frame":
      return true;
  }
}

function validateEvidenceRefs(
  refs: readonly { readonly reference: EvidenceRef; readonly path: string }[],
  segmentMap: SegmentMap,
  frames: readonly FrameEvidence[],
): DirectorValidationIssue[] {
  const issues: DirectorValidationIssue[] = [];

  for (const { reference, path } of refs) {
    const video = segmentMap.videos.find((candidate) => candidate.videoId === reference.videoId);
    if (!video) {
      issues.push(validationIssue(
        "unknown_source_video",
        `Evidence references unknown video "${reference.videoId}".`,
        path,
      ));
      continue;
    }

    const segment = video.segments.find((candidate) => candidate.id === reference.segmentId);
    if (!segment) {
      issues.push(validationIssue(
        "unknown_segment",
        `Evidence references unknown segment "${reference.segmentId}" in video "${reference.videoId}".`,
        path,
      ));
      continue;
    }

    const endTime = reference.endTime ?? reference.startTime;
    if (
      reference.startTime < segment.startTime - RANGE_EPSILON_SECONDS ||
      reference.startTime >= segment.endTime + RANGE_EPSILON_SECONDS ||
      endTime > segment.endTime + RANGE_EPSILON_SECONDS
    ) {
      issues.push(validationIssue(
        "evidence_out_of_range",
        `Evidence time range is outside segment "${segment.id}".`,
        path,
      ));
      continue;
    }

    if (reference.type === "frame") {
      const frameExists = frames.some(
        (candidate) =>
          candidate.evidenceId === reference.evidenceId &&
          candidate.videoId === reference.videoId &&
          candidate.segmentId === reference.segmentId &&
          Number.isFinite(candidate.timestamp) &&
          Math.abs(candidate.timestamp - reference.startTime) <= RANGE_EPSILON_SECONDS,
      );
      if (!frameExists) {
        issues.push(validationIssue(
          "unknown_frame_evidence",
          `Frame evidence "${reference.evidenceId}" does not match an indexed source frame.`,
          path,
        ));
      }
      continue;
    }

    if (!supportsEvidenceType(reference, segment)) {
      issues.push(validationIssue(
        `unsupported_${reference.type}_evidence`,
        `The cited segment does not contain ${reference.type} evidence in the requested time range.`,
        path,
      ));
    }
  }

  return issues;
}

function validateMomentIds(
  momentIds: readonly string[],
  evidence: readonly EvidenceRef[],
  segmentMap: SegmentMap,
  path: string,
): DirectorValidationIssue[] {
  const issues: DirectorValidationIssue[] = [];
  for (const momentId of momentIds) {
    const exists = segmentMap.videos.some((video) =>
      video.segments.some((segment) => segment.id === momentId),
    );
    if (!exists) {
      issues.push(validationIssue(
        "unknown_moment",
        `Editorial sequence references unknown moment "${momentId}".`,
        path,
      ));
    } else if (!evidence.some((reference) => reference.segmentId === momentId)) {
      issues.push(validationIssue(
        "unsupported_moment",
        `Editorial moment "${momentId}" is not backed by its sequence evidence.`,
        path,
      ));
    }
  }
  return issues;
}

export function validateCreativeBrief(
  input: unknown,
  segmentMap: SegmentMap,
  frames: readonly FrameEvidence[] = [],
): readonly DirectorValidationIssue[] {
  const parsed = CreativeBriefSchema.safeParse(input);
  if (!parsed.success) return schemaIssues(parsed.error);

  const brief = parsed.data;
  const refs: { reference: EvidenceRef; path: string }[] = [
    ...brief.evidence.map((reference, index) => ({ reference, path: `evidence.${index}` })),
    ...(brief.climax?.evidence.map((reference, index) => ({
      reference,
      path: `climax.evidence.${index}`,
    })) ?? []),
    ...(brief.storyRoles?.flatMap((role, roleIndex) =>
      role.evidence.map((reference, index) => ({
        reference,
        path: `storyRoles.${roleIndex}.evidence.${index}`,
      })),
    ) ?? []),
  ];
  const issues = validateEvidenceRefs(refs, segmentMap, frames);

  for (const [index, role] of (brief.storyRoles ?? []).entries()) {
    issues.push(...validateMomentIds(
      role.momentIds,
      role.evidence,
      segmentMap,
      `storyRoles.${index}.momentIds`,
    ));
  }

  return issues;
}

export function validateCreativeDirection(
  input: unknown,
  segmentMap: SegmentMap,
  frames: readonly FrameEvidence[] = [],
): readonly DirectorValidationIssue[] {
  const parsed = CreativeDirectionSchema.safeParse(input);
  if (!parsed.success) return schemaIssues(parsed.error);

  const direction = parsed.data;
  const refs: { reference: EvidenceRef; path: string }[] = [
    ...direction.evidence.map((reference, index) => ({ reference, path: `evidence.${index}` })),
    ...direction.sequence.flatMap((item, itemIndex) =>
      item.evidence.map((reference, index) => ({
        reference,
        path: `sequence.${itemIndex}.evidence.${index}`,
      })),
    ),
    ...(direction.relationships?.flatMap((relationship, index) => [
      { reference: relationship.from, path: `relationships.${index}.from` },
      { reference: relationship.to, path: `relationships.${index}.to` },
      ...relationship.evidence.map((reference, evidenceIndex) => ({
        reference,
        path: `relationships.${index}.evidence.${evidenceIndex}`,
      })),
    ]) ?? []),
    ...direction.temporalIntent.flatMap((intent, index) => [
      { reference: intent.at, path: `temporalIntent.${index}.at` },
      ...intent.evidence.map((reference, evidenceIndex) => ({
        reference,
        path: `temporalIntent.${index}.evidence.${evidenceIndex}`,
      })),
    ]),
  ];
  const issues = validateEvidenceRefs(refs, segmentMap, frames);

  for (const [index, item] of direction.sequence.entries()) {
    issues.push(...validateMomentIds(
      item.momentIds,
      item.evidence,
      segmentMap,
      `sequence.${index}.momentIds`,
    ));
  }

  return issues;
}
