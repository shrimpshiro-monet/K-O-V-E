import {
  CreativeBriefSchema,
  CreativeDirectionSchema,
  validateCreativeBrief,
  validateCreativeDirection,
} from "@kove-advanced/creation-schema";
import type {
  CreativeBrief,
  CreativeDirection,
  DirectorValidationIssue,
  FrameEvidence,
  SegmentMap,
} from "@kove-advanced/creation-schema";
import type { DirectorFrameImage } from "../turn-context";

export interface CreativeDecision {
  readonly brief: CreativeBrief;
  readonly directions: readonly CreativeDirection[];
  readonly selectedDirectionId: string;
}

export interface CreativeDecisionParseResult {
  readonly decision: CreativeDecision | null;
  readonly issues: readonly DirectorValidationIssue[];
}

export interface IndexedSourceFrame {
  readonly image: DirectorFrameImage;
  readonly evidence: FrameEvidence;
}

/**
 * The visual-observation pass can inspect every trusted source frame in
 * batches, but the final editorial decision must also see pixels directly.
 * Keep that reduce request within the provider's eight-image payload limit
 * while spreading the attached frames across the full source sequence.
 */
export const MAX_CREATIVE_DECISION_IMAGES = 8;

export function selectCreativeDecisionFrames(
  frames: readonly IndexedSourceFrame[],
): readonly IndexedSourceFrame[] {
  if (frames.length <= MAX_CREATIVE_DECISION_IMAGES) return frames;
  const lastIndex = frames.length - 1;
  return Array.from({ length: MAX_CREATIVE_DECISION_IMAGES }, (_, index) => {
    const sourceIndex = Math.round(
      (index * lastIndex) / (MAX_CREATIVE_DECISION_IMAGES - 1),
    );
    return frames[sourceIndex]!;
  });
}

export function buildCreativePlanningPrompt(
  prompt: string,
  segmentMap: SegmentMap,
  frames: readonly FrameEvidence[],
): string {
  const frameIndex = frames
    .map(
      (frame) =>
        `${frame.evidenceId}: video=${frame.videoId}, segment=${frame.segmentId}, time=${frame.timestamp.toFixed(3)}s`,
    )
    .join("\n");
  return [
    "You are Monet's editorial decision stage. Do not produce or describe an EditPlan.",
    "Interpret the user's intent against the trusted footage, then call submit_creative_decision with a CreativeBrief, one or two CreativeDirections, and selectedDirectionId.",
    "Return one direction when the creative opportunity is clear. Return two only when the footage supports materially different interpretations; never generate alternatives to fill a quota.",
    "Do not force hook/setup/payoff roles or conventional genre recipes. You may break beat patterns, choose restraint, foreground a small reaction, preserve ambiguity, or use silence when the footage and intent support it.",
    "Separate observations from interpretation: every footage-specific claim must cite EvidenceRef entries that exist in the supplied SegmentMap or indexed source frames; relationship labels and interpretations are your editorial judgement.",
    "Select the direction that best serves the user's intent and explain its trade-offs in that direction. Cite evidence for its sequence and temporal choices.",
    `User request: ${prompt}`,
    "Trusted SegmentMap:",
    JSON.stringify(segmentMap),
    "Indexed source-frame evidence (these IDs are the only frame IDs you may cite):",
    frameIndex || "(no indexed source frames)",
  ].join("\n\n");
}

export function indexSourceFrames(
  segmentMap: SegmentMap,
  images: readonly DirectorFrameImage[],
): readonly IndexedSourceFrame[] {
  const indexed: IndexedSourceFrame[] = [];
  for (const image of images) {
    if (image.role === "reference" || !Number.isFinite(image.timestamp)) continue;
    const video = segmentMap.videos.find((candidate) => candidate.videoId === image.videoId);
    const segment = video?.segments.find(
      (candidate) => image.timestamp >= candidate.startTime && image.timestamp < candidate.endTime,
    );
    if (!segment) continue;

    indexed.push({
      image,
      evidence: {
        evidenceId: `source-frame-${indexed.length + 1}`,
        videoId: image.videoId,
        segmentId: segment.id,
        timestamp: image.timestamp,
      },
    });
  }
  return indexed;
}

function issue(code: string, message: string, path: string): DirectorValidationIssue {
  return { code, message, path, severity: "error" };
}

function atPath(
  path: string,
  issues: readonly DirectorValidationIssue[],
): DirectorValidationIssue[] {
  return issues.map((entry) => ({
    ...entry,
    path: entry.path ? `${path}.${entry.path}` : path,
  }));
}

export function parseCreativeDecision(
  input: unknown,
  segmentMap: SegmentMap,
  frames: readonly FrameEvidence[],
): CreativeDecisionParseResult {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return {
      decision: null,
      issues: [issue("invalid_creative_decision", "Creative decision must be an object.", "")],
    };
  }

  const raw = input as Record<string, unknown>;
  const issues: DirectorValidationIssue[] = [];
  const brief = CreativeBriefSchema.safeParse(raw.brief);
  if (brief.success) {
    issues.push(...atPath("brief", validateCreativeBrief(brief.data, segmentMap, frames)));
  } else {
    issues.push(...atPath("brief", validateCreativeBrief(raw.brief, segmentMap, frames)));
  }

  const rawDirections = raw.directions;
  if (!Array.isArray(rawDirections) || rawDirections.length < 1 || rawDirections.length > 2) {
    issues.push(issue(
      "invalid_direction_count",
      "Creative decision must contain one or two directions.",
      "directions",
    ));
  }

  const parsedDirections = Array.isArray(rawDirections)
    ? rawDirections.map((direction) => CreativeDirectionSchema.safeParse(direction))
    : [];
  if (Array.isArray(rawDirections)) {
    parsedDirections.forEach((parsed, index) => {
      issues.push(...atPath(
        `directions.${index}`,
        validateCreativeDirection(
          parsed.success ? parsed.data : rawDirections[index],
          segmentMap,
          frames,
        ),
      ));
    });
  }

  const validDirections = parsedDirections.flatMap((parsed) =>
    parsed.success ? [parsed.data] : [],
  );
  const directionIds = validDirections.map((direction) => direction.id);
  if (new Set(directionIds).size !== directionIds.length) {
    issues.push(issue(
      "duplicate_direction_id",
      "Creative direction IDs must be unique.",
      "directions",
    ));
  }

  const selectedDirectionId =
    typeof raw.selectedDirectionId === "string" ? raw.selectedDirectionId.trim() : "";
  if (!directionIds.includes(selectedDirectionId)) {
    issues.push(issue(
      "unknown_selected_direction",
      "Selected direction ID must match one of the returned directions.",
      "selectedDirectionId",
    ));
  }

  if (issues.length > 0 || !brief.success || validDirections.length !== parsedDirections.length) {
    return { decision: null, issues };
  }

  return {
    decision: {
      brief: brief.data,
      directions: validDirections,
      selectedDirectionId,
    },
    issues: [],
  };
}

export function validateCreativeDecision(
  input: unknown,
  segmentMap: SegmentMap,
  frames: readonly FrameEvidence[],
): readonly DirectorValidationIssue[] {
  return parseCreativeDecision(input, segmentMap, frames).issues;
}

/**
 * Evaluation-only prompt ablation: apply dotted-path replacements to a deep
 * copy of the validated brief. The source decision is never mutated, and the
 * result must still be a structurally valid CreativeBrief.
 */
export function applyBriefOverrides(
  brief: CreativeBrief,
  overrides: Readonly<Record<string, unknown>>,
): CreativeBrief {
  const clone = JSON.parse(JSON.stringify(brief)) as Record<string, unknown>;
  for (const [path, value] of Object.entries(overrides)) {
    const parts = path.split(".").filter(Boolean);
    if (parts.length === 0) throw new Error("Brief override path must not be empty.");
    let target = clone;
    for (const part of parts.slice(0, -1)) {
      const next = target[part];
      if (!next || typeof next !== "object" || Array.isArray(next)) {
        throw new Error(`Brief override path "${path}" does not exist.`);
      }
      target = next as Record<string, unknown>;
    }
    const leaf = parts[parts.length - 1]!;
    if (!(leaf in target)) {
      throw new Error(`Brief override path "${path}" does not exist.`);
    }
    target[leaf] = value;
  }
  const parsed = CreativeBriefSchema.safeParse(clone);
  if (!parsed.success) {
    throw new Error(
      `Brief overrides produced an invalid CreativeBrief: ${parsed.error.issues
        .map((issue) => `${issue.path.join(".")} ${issue.message}`)
        .join("; ")}`,
    );
  }
  return parsed.data;
}
