import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import type { AIInputTraceUpdate } from "@kove-advanced/agent";
import { createDirectorTraceZip } from "./director-trace-bundle";

const sourceFrame = (dataUrl: string, timestamp: number, requestIndex = 0) => ({
  requestIndex,
  dataUrl,
  metadataAvailable: true,
  videoId: "video-1",
  mediaName: "curry.mp4",
  timestamp,
  width: 1280,
  height: 720,
  role: "source" as const,
});

const renderedFrame = (dataUrl: string, timestamp: number) => ({
  videoId: "timeline",
  timestamp,
  dataUrl,
  width: 720,
  height: 720,
});

const readBlob = (blob: Blob): Promise<ArrayBuffer> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });

const makeTrace = (): AIInputTraceUpdate =>
  ({
    run: {
      brief: "Create a 15-second Curry highlight.",
      projectId: "project-1",
      startingRevision: 0,
      projectDurationSeconds: 0,
      sourceAssets: [{ assetId: "video-1", name: "curry.mp4", type: "video", duration: 418.2 }],
      configuredProvider: "openai-compatible",
      configuredModel: "test-model",
      routeCandidates: ["OpenAI-compatible"],
      routeTransitions: [],
      build: { commit: "abc1234", worktree: "dirty" },
    },
    vision: {
      worker: "vision-worker",
      frameCount: 1,
      videos: [],
      segmentMap: { videos: [] },
    },
    director: {
      provider: "openai",
      endpointProvider: "openai-compatible",
      model: "test-model",
      brief: "Create a 15-second Curry highlight.",
      projectId: "project-1",
      sourceAssets: [{ videoId: "video-1", name: "curry.mp4" }],
      segmentMap: {
        videos: [{
          videoId: "video-1",
          duration: 418.2,
          segments: [{
            id: "segment-1",
            startTime: 30,
            endTime: 40,
            description: "Curry moves into a shot.",
            sceneType: "action",
            motionLevel: "high",
            hasDialogue: false,
            visualContent: "Curry",
            confidence: 0.9,
          }],
        }],
      },
      requests: [
        {
          stage: "shortlist",
          purpose: "moment-ranking",
          system: "Rank the footage.",
          messages: [{
            role: "user",
            content: [
              { type: "text", text: "Rank source moments." },
              { type: "image", mediaType: "image/jpeg", base64: "RkFLRQ==" },
            ],
          }],
          tools: [],
          maxTokens: 1024,
          inputFrames: [sourceFrame("data:image/jpeg;base64,RkFLRQ==", 32)],
          result: {
            status: "succeeded",
            toolCalls: [{
              name: "submit_moment_shortlist",
              input: {
                hook: { sourceVideoId: "video-1", startTime: 31, endTime: 33, role: "hook", why: "Curry attacks the rim." },
                moments: [],
              },
            }],
          },
        },
        {
          stage: "planning",
          purpose: "initial-plan",
          system: "Build the edit.",
          messages: [{
            role: "user",
            content: [
              { type: "text", text: "Plan from these frames." },
              { type: "image", mediaType: "image/jpeg", base64: "RkFLRQ==" },
              { type: "image", mediaType: "image/jpeg", base64: "QkFS" },
            ],
          }],
          tools: [],
          maxTokens: 4096,
          inputFrames: [
            sourceFrame("data:image/jpeg;base64,RkFLRQ==", 32),
            sourceFrame("data:image/jpeg;base64,QkFS", 35, 1),
          ],
          result: {
            status: "succeeded",
            toolCalls: [{
              name: "submit_edit_plan",
              input: { segments: [{ sourceVideoId: "video-1", sourceStartTime: 31, sourceEndTime: 34, rationale: "builds to the shot" }] },
            }],
          },
        },
        {
          stage: "repair",
          purpose: "plan-review",
          system: "Revise if necessary.",
          messages: [{
            role: "assistant",
            content: "Unstructured response must not be exported.",
            toolUses: [],
          }, {
            role: "user",
            content: "No image was attached to this request.",
          }],
          tools: [],
          maxTokens: 2048,
          inputFrames: [],
          result: { status: "succeeded", toolCalls: [] },
        },
      ],
      shortlist: {
        status: "accepted",
        toolCall: {
          name: "submit_moment_shortlist",
          input: { hook: { sourceVideoId: "video-1", startTime: 31, endTime: 33, why: "Curry attacks the rim." } },
        },
        moments: {
          hook: { sourceVideoId: "video-1", startTime: 31, endTime: 33, role: "hook", why: "Curry attacks the rim." },
          moments: [],
        },
      },
      planArtifacts: {
        firstPassPlan: {
          segments: [{ sourceVideoId: "video-1", sourceStartTime: 31, sourceEndTime: 34 }],
          textElements: [],
        },
        finalPlan: {
          segments: [{ sourceVideoId: "video-1", sourceStartTime: 34, sourceEndTime: 37 }],
          textElements: [],
        },
        revisionApplied: true,
        revisionReasons: ["move the payoff later"],
      },
      validation: { initialIssues: [], finalIssues: [], repairAttempted: false, repairSucceeded: false },
      planReview: { score: 0.8, deviations: ["move the payoff later"], revisionApplied: true },
      materialization: {
        revision: 4,
        canvas: { width: 720, height: 720 },
        durationSeconds: 15,
        tracks: [{
          id: "video-track",
          type: "video",
          clips: [{
            id: "clip-1",
            mediaId: "video-1",
            trackId: "video-track",
            startTime: 0,
            duration: 15,
            inPoint: 30,
            outPoint: 45,
            effects: [],
            audioEffects: [],
            transform: {
              position: { x: 0, y: 0 },
              scale: { x: 1, y: 1 },
              rotation: 0,
              anchor: { x: 0.5, y: 0.5 },
              opacity: 1,
              fitMode: "cover",
            },
            volume: 1,
            keyframes: [],
          }],
          transitions: [],
        }],
        textClips: [],
      },
      renderReview: {
        status: "reviewed",
        initial: {
          method: "heuristic-pixel-proxies",
          score: 0.55,
          issues: ["text contrast is low"],
          sampleTimes: [0.5],
          observations: [],
          frames: [renderedFrame("data:image/jpeg;base64,UkVOREVS", 0.5)],
        },
        final: {
          method: "heuristic-pixel-proxies",
          score: 0.8,
          issues: [],
          sampleTimes: [0.5],
          observations: [],
          frames: [renderedFrame("data:image/jpeg;base64,UkVOREVS", 0.5)],
        },
        repairOutcome: "applied",
        repairNote: "repair improved contrast",
      },
      semanticSubjectCoordinates: {
        available: false,
        reason: "Not produced by current frame analysis.",
      },
    },
  }) as unknown as AIInputTraceUpdate;

describe("createDirectorTraceZip", () => {
  it("exports exact request/render frames with ordered references and no inline image payloads", async () => {
    const blob = createDirectorTraceZip(makeTrace());
    const files = unzipSync(new Uint8Array(await readBlob(blob)));
    const traceJson = strFromU8(files["trace.json"]!);
    const trace = JSON.parse(traceJson) as {
      schemaVersion: string;
      run: { configuredModel: string; build: { commit: string; worktree: string } };
      director: {
        requests: Array<{
          inputFrames: Array<{ assetPath: string; timestamp?: number }>;
          messages: Array<{ content: Array<{ type: string; base64?: string; assetPath?: string }> | string }>;
        }>;
        planArtifacts: { firstPassPlan: { segments: Array<{ sourceStartTime: number }> }; finalPlan: { segments: Array<{ sourceStartTime: number }> } };
        planChanges: { changedFields: Array<{ path: string; beforePresent: boolean; afterPresent: boolean; before: number; after: number }> };
        renderReview: { initial: { frames: Array<{ assetPath: string }> }; final: { frames: Array<{ assetPath: string }> } };
        semanticSubjectCoordinates: { available: boolean };
      };
    };

    expect(blob.type).toBe("application/zip");
    expect(trace.schemaVersion).toBe("kove.director-decision-trace/v1");
    expect(trace.run).toMatchObject({
      configuredModel: "test-model",
      build: { commit: "abc1234", worktree: "dirty" },
    });
    expect(trace.director.requests[0]?.inputFrames[0]).toMatchObject({
      assetPath: "frames/inputs/request-001-frame-001.jpg",
      timestamp: 32,
    });
    expect(trace.director.requests[1]?.inputFrames.map((frame) => frame.timestamp)).toEqual([32, 35]);
    expect(trace.director.requests[1]?.inputFrames.map((frame) => frame.assetPath)).toEqual([
      "frames/inputs/request-002-frame-001.jpg",
      "frames/inputs/request-002-frame-002.jpg",
    ]);
    expect(trace.director.requests[2]?.inputFrames).toEqual([]);
    expect(trace.director.requests[2]?.messages[0]?.content).toContain(
      "[unstructured assistant response omitted]",
    );
    expect(trace.director.requests[1]?.messages[0]?.content).toEqual([
      { type: "text", text: "Plan from these frames." },
      { type: "image", mediaType: "image/jpeg", assetPath: "frames/inputs/request-002-frame-001.jpg" },
      { type: "image", mediaType: "image/jpeg", assetPath: "frames/inputs/request-002-frame-002.jpg" },
    ]);
    expect(trace.director.planArtifacts.firstPassPlan.segments[0]?.sourceStartTime).toBe(31);
    expect(trace.director.planArtifacts.finalPlan.segments[0]?.sourceStartTime).toBe(34);
    expect(trace.director.planChanges.changedFields).toContainEqual({
      path: "segments[0].sourceStartTime",
      beforePresent: true,
      afterPresent: true,
      before: 31,
      after: 34,
    });
    expect(trace.director.renderReview.initial.frames[0]?.assetPath).toBe(
      "frames/render-review/initial-frame-001.jpg",
    );
    expect(trace.director.renderReview.final.frames[0]?.assetPath).toBe(
      "frames/render-review/final-frame-001.jpg",
    );
    expect(trace.director.semanticSubjectCoordinates.available).toBe(false);
    expect(traceJson).not.toContain("RkFLRQ==");
    expect(traceJson).not.toContain("UkVOREVS");
    expect(traceJson).not.toContain("Unstructured response must not be exported.");

    expect(strFromU8(files["frames/inputs/request-001-frame-001.jpg"]!)).toBe("FAKE");
    expect(strFromU8(files["frames/inputs/request-002-frame-002.jpg"]!)).toBe("BAR");
    expect(strFromU8(files["frames/render-review/initial-frame-001.jpg"]!)).toBe("RENDER");
    expect(strFromU8(files["frames/render-review/final-frame-001.jpg"]!)).toBe("RENDER");
    expect(JSON.parse(strFromU8(files["render/reference.json"]!))).toEqual({
      projectId: "project-1",
      revision: 4,
      durationSeconds: 15,
      status: "not-exported",
    });
  });

  it("fails rather than packaging inconsistent request-image evidence", () => {
    const trace = makeTrace() as AIInputTraceUpdate & {
      director: NonNullable<AIInputTraceUpdate["director"]>;
    };
    const invalidTrace = {
      ...trace,
      director: {
        ...trace.director,
        requests: trace.director.requests.map((request, index) =>
          index === 0 ? { ...request, inputFrames: [] } : request,
        ),
      },
    } as AIInputTraceUpdate;

    expect(() => createDirectorTraceZip(invalidTrace)).toThrow(/image count/i);
  });
});
