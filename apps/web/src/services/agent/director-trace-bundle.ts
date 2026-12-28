import { strToU8, zipSync } from "fflate";
import type {
  AIInputDirectorFrame,
  AIInputDirectorRenderSample,
  AIInputDirectorRequest,
  AIInputTraceUpdate,
} from "@kove-advanced/agent";
import type { LoopMessage, LoopUserBlock } from "@kove-advanced/agent";

const SCHEMA_VERSION = "kove.director-decision-trace/v1";

interface FrameAsset {
  readonly bytes: Uint8Array;
  readonly mimeType: string;
  readonly base64: string;
}

function decodeFrame(dataUrl: string): FrameAsset {
  const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
  if (!match) throw new Error("Trace frame is not a valid base64 image data URL.");
  const mimeType = match[1]!;
  const base64 = match[2]!;
  let binary: string;
  try {
    binary = atob(base64);
  } catch {
    throw new Error("Trace frame contains invalid base64 image data.");
  }
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  return { bytes, mimeType, base64 };
}

function imageExtension(mimeType: string): string {
  return mimeType === "image/jpeg" ? "jpg" : mimeType.slice("image/".length);
}

function requestFrames(
  request: AIInputDirectorRequest,
  requestIndex: number,
  files: Record<string, Uint8Array>,
): Array<AIInputDirectorFrame & { assetPath: string }> {
  return request.inputFrames.map((frame, frameIndex) => {
    if (frame.requestIndex !== frameIndex) {
      throw new Error(`Request ${requestIndex + 1} has unordered frame metadata.`);
    }
    const decoded = decodeFrame(frame.dataUrl);
    const path = `frames/inputs/request-${String(requestIndex + 1).padStart(3, "0")}-frame-${String(frameIndex + 1).padStart(3, "0")}.${imageExtension(decoded.mimeType)}`;
    files[path] = decoded.bytes;
    return { ...frame, assetPath: path };
  });
}

function serializedMessages(
  messages: readonly LoopMessage[],
  frames: readonly (AIInputDirectorFrame & { assetPath: string })[],
  requestIndex: number,
): unknown[] {
  const imageCount = messages.reduce(
    (count, message) =>
      count +
      (message.role === "user" && Array.isArray(message.content)
        ? message.content.filter((block) => block.type === "image").length
        : 0),
    0,
  );
  if (imageCount !== frames.length) {
    throw new Error(
      `Request ${requestIndex + 1} image count does not match its captured frame evidence.`,
    );
  }
  let frameIndex = 0;
  const output = messages.map((message) => {
    if (message.role === "assistant") {
      return { ...message, content: "[unstructured assistant response omitted]" };
    }
    if (message.role !== "user" || !Array.isArray(message.content)) return message;
    const content = message.content.map((block: LoopUserBlock) => {
      if (block.type !== "image") return block;
      const frame = frames[frameIndex++];
      if (!frame) {
        throw new Error(`Request ${requestIndex + 1} has an image without captured frame evidence.`);
      }
      const decoded = decodeFrame(frame.dataUrl);
      if (decoded.mimeType !== block.mediaType || block.base64 !== decoded.base64) {
        throw new Error(`Request ${requestIndex + 1} image bytes do not match its captured frame.`);
      }
      return { type: "image", mediaType: block.mediaType, assetPath: frame.assetPath };
    });
    return { ...message, content };
  });
  if (frameIndex !== frames.length) {
    throw new Error(
      `Request ${requestIndex + 1} image count does not match its captured frame evidence.`,
    );
  }
  return output;
}

function renderSample(
  sample: AIInputDirectorRenderSample,
  phase: "initial" | "final",
  files: Record<string, Uint8Array>,
): Record<string, unknown> {
  const frames = sample.frames.map((frame, frameIndex) => {
    const decoded = decodeFrame(frame.dataUrl);
    const path = `frames/render-review/${phase}-frame-${String(frameIndex + 1).padStart(3, "0")}.${imageExtension(decoded.mimeType)}`;
    files[path] = decoded.bytes;
    const { dataUrl: _dataUrl, ...metadata } = frame;
    return { ...metadata, assetPath: path };
  });
  return { ...sample, frames };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface PlanChange {
  readonly path: string;
  readonly beforePresent: boolean;
  readonly afterPresent: boolean;
  readonly before?: unknown;
  readonly after?: unknown;
}

function diffPlans(before: unknown, after: unknown, path = ""): PlanChange[] {
  if (Object.is(before, after)) return [];
  if (Array.isArray(before) && Array.isArray(after)) {
    const changes: PlanChange[] = [];
    for (let index = 0; index < Math.max(before.length, after.length); index += 1) {
      const beforePresent = index < before.length;
      const afterPresent = index < after.length;
      const itemPath = `${path}[${index}]`;
      if (!beforePresent || !afterPresent) {
        changes.push({
          path: itemPath,
          beforePresent,
          afterPresent,
          ...(beforePresent ? { before: before[index] } : {}),
          ...(afterPresent ? { after: after[index] } : {}),
        });
      } else {
        changes.push(...diffPlans(before[index], after[index], itemPath));
      }
    }
    return changes;
  }
  if (isRecord(before) && isRecord(after)) {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
    return keys.flatMap((key) => {
      const beforePresent = Object.hasOwn(before, key);
      const afterPresent = Object.hasOwn(after, key);
      const itemPath = path ? `${path}.${key}` : key;
      if (!beforePresent || !afterPresent) {
        return [{
          path: itemPath,
          beforePresent,
          afterPresent,
          ...(beforePresent ? { before: before[key] } : {}),
          ...(afterPresent ? { after: after[key] } : {}),
        }];
      }
      return diffPlans(before[key], after[key], itemPath);
    });
  }
  return [{ path: path || "$", beforePresent: true, afterPresent: true, before, after }];
}

export function createDirectorTraceZip(trace: AIInputTraceUpdate): Blob {
  const run = trace.run;
  const director = trace.director;
  if (!run || !director || director.requests.length === 0) {
    throw new Error("A run brief and at least one director request are required to export a trace.");
  }

  const files: Record<string, Uint8Array> = {};
  const requests = director.requests.map((request, requestIndex) => {
    const frames = requestFrames(request, requestIndex, files);
    const inputFrames = frames.map(({ dataUrl: _dataUrl, ...frame }) => frame);
    return {
      ...request,
      inputFrames,
      messages: serializedMessages(request.messages, frames, requestIndex),
    };
  });
  const renderReview = director.renderReview
    ? {
        ...director.renderReview,
        ...(director.renderReview.initial
          ? {
              initial: renderSample(director.renderReview.initial, "initial", files),
            }
          : {}),
        ...(director.renderReview.final
          ? {
              final: renderSample(director.renderReview.final, "final", files),
            }
          : {}),
      }
    : undefined;
  const firstPlan = director.planArtifacts?.firstPassPlan;
  const finalPlan = director.planArtifacts?.finalPlan;
  const exportedDirector = {
    ...director,
    requests,
    ...(renderReview ? { renderReview } : {}),
    ...(director.planArtifacts
      ? {
          planChanges: {
            revisionApplied: director.planArtifacts.revisionApplied,
            revisionReasons: director.planArtifacts.revisionReasons,
            changedFields: diffPlans(firstPlan, finalPlan),
          },
        }
      : {}),
  };
  const visionSummary = trace.vision
    ? {
        worker: trace.vision.worker,
        frameCount: trace.vision.frameCount,
        videos: trace.vision.videos.map((video) => ({
          videoId: video.videoId,
          name: video.name,
          duration: video.duration,
          frameCount: video.frameCount,
          batches: video.batches.map((batch) => ({
            batchIndex: batch.batchIndex,
            sourceTimestamps: batch.sourceTimestamps,
            imageCount: batch.imageCount,
            ...(batch.mosaic ? { mosaic: batch.mosaic } : {}),
          })),
        })),
        segmentMap: trace.vision.segmentMap,
        ...(trace.vision.note ? { note: trace.vision.note } : {}),
      }
    : undefined;
  const traceJson = {
    schemaVersion: SCHEMA_VERSION,
    run,
    ...(visionSummary ? { vision: visionSummary } : {}),
    director: exportedDirector,
  };
  const materialization = director.materialization;
  const renderReference = {
    projectId: run.projectId,
    revision: materialization?.revision ?? run.startingRevision,
    durationSeconds: materialization?.durationSeconds ?? run.projectDurationSeconds,
    status: materialization ? "not-exported" : "not-rendered",
  };
  files["trace.json"] = Uint8Array.from(strToU8(JSON.stringify(traceJson, null, 2)));
  files["render/reference.json"] = Uint8Array.from(strToU8(JSON.stringify(renderReference, null, 2)));
  const archive = zipSync(files, { level: 6 });
  const blobBytes = new ArrayBuffer(archive.byteLength);
  new Uint8Array(blobBytes).set(archive);
  return new Blob([blobBytes], { type: "application/zip" });
}
