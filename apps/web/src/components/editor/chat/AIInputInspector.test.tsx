import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AIInputTraceUpdate } from "@kove-advanced/agent";
import { AIInputInspector } from "./AIInputInspector";

const { createDirectorTraceZipMock } = vi.hoisted(() => ({
  createDirectorTraceZipMock: vi.fn(),
}));

vi.mock("@/services/agent/director-trace-bundle", () => ({
  createDirectorTraceZip: createDirectorTraceZipMock,
}));

const trace: AIInputTraceUpdate = {
  vision: {
    worker: "vision-worker",
    frameCount: 1,
    videos: [{
      videoId: "video-1",
      name: "skate.mp4",
      duration: 12,
      frameCount: 1,
      batches: [{
        batchIndex: 0,
        sourceTimestamps: [2.5],
        imageCount: 1,
        images: [{
          timestamp: 2.5,
          width: 320,
          height: 180,
          imageDataBase64: "ZmFrZQ==",
        }],
      }],
    }],
    segmentMap: {
      videos: [{
        videoId: "video-1",
        duration: 12,
        segments: [{
          id: "segment-1",
          startTime: 2,
          endTime: 3,
          description: "Skater lands a trick.",
          sceneType: "action",
          motionLevel: "high",
          hasDialogue: false,
          visualContent: "Skater",
          confidence: 0.9,
        }],
      }],
    },
  },
  director: {
    provider: "openai",
    brief: "Build a 12-second skate edit.",
    projectId: "project-1",
    sourceAssets: [{ videoId: "video-1", name: "skate.mp4" }],
    segmentMap: {
      videos: [{
        videoId: "video-1",
        duration: 12,
        segments: [{
          id: "segment-1",
          startTime: 2,
          endTime: 3,
          description: "Skater lands a trick.",
          sceneType: "action",
          motionLevel: "high",
          hasDialogue: false,
          visualContent: "Skater",
          confidence: 0.9,
        }],
      }],
    },
    requests: [{
      stage: "planning",
      purpose: "initial-plan",
      system: "Director system prompt",
      messages: [{ role: "user", content: "Build a 12-second skate edit." }],
      tools: [{ function: { name: "submit_edit_plan" } }],
      maxTokens: 4096,
      inputFrames: [],
    }],
    semanticSubjectCoordinates: { available: false, reason: "Not available in the frame analysis." },
  },
  run: {
    brief: "Build a 12-second skate edit.",
    projectId: "project-1",
    startingRevision: 0,
    projectDurationSeconds: 0,
    sourceAssets: [{ assetId: "video-1", name: "skate.mp4", type: "video", duration: 12 }],
    configuredProvider: "openai-compatible",
    configuredModel: "test-model",
    routeCandidates: ["OpenAI-compatible"],
    routeTransitions: [],
    build: { commit: "abc1234", worktree: "clean" },
  },
};

const completeTrace = {
  ...trace,
  director: {
    ...trace.director!,
    planArtifacts: {
      firstPassPlan: null,
      finalPlan: null,
      revisionApplied: false,
      revisionReasons: [],
    },
    materialization: {
      revision: 1,
      canvas: { width: 720, height: 720 },
      durationSeconds: 12,
      tracks: [],
      textClips: [],
    },
  },
} as AIInputTraceUpdate;

const originalCreateObjectURL = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
const originalRevokeObjectURL = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");

afterEach(() => {
  if (originalCreateObjectURL) Object.defineProperty(URL, "createObjectURL", originalCreateObjectURL);
  else Reflect.deleteProperty(URL, "createObjectURL");
  if (originalRevokeObjectURL) Object.defineProperty(URL, "revokeObjectURL", originalRevokeObjectURL);
  else Reflect.deleteProperty(URL, "revokeObjectURL");
  vi.restoreAllMocks();
});

beforeEach(() => {
  createDirectorTraceZipMock.mockReset();
});

describe("AIInputInspector", () => {
  it("shows actual vision frames and clarifies that planner requests may include images", () => {
    render(<AIInputInspector trace={trace} onClose={vi.fn()} />);

    expect(screen.getByRole("dialog", { name: "What Monet sees" })).toBeInTheDocument();
    expect(screen.getByText(/actual sampled images may be attached to moment-shortlist and planning requests/i)).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Vision input frame at 2.50 seconds" })).toHaveAttribute(
      "src",
      "data:image/jpeg;base64,ZmFrZQ==",
    );
  });

  it("shows the captured planner prompt, messages, and analysis map", () => {
    render(<AIInputInspector trace={trace} onClose={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "Planner request" }));
    expect(screen.getByText("Director system prompt")).toBeInTheDocument();
    expect(screen.getByText(/Build a 12-second skate edit/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Analysis map" }));
    expect(screen.getByText(/Skater lands a trick/)).toBeInTheDocument();
  });

  it("exports only after the user asks and downloads the named bundle", async () => {
    createDirectorTraceZipMock.mockReturnValue(new Blob(["zip"]));
    const createObjectURL = vi.fn(() => "blob:trace");
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: createObjectURL });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revokeObjectURL });
    let downloadName = "";
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      downloadName = this.download;
    });

    render(<AIInputInspector trace={completeTrace} onClose={vi.fn()} />);
    const downloadButton = screen.getByRole("button", { name: "Download trace bundle" });
    expect(downloadButton).toBeEnabled();
    expect(createDirectorTraceZipMock).not.toHaveBeenCalled();

    fireEvent.click(downloadButton);

    await waitFor(() => expect(createDirectorTraceZipMock).toHaveBeenCalledWith(completeTrace));
    expect(createObjectURL).toHaveBeenCalledWith(expect.any(Blob));
    expect(downloadName).toBe("curry-director-trace.zip");
    await waitFor(() => expect(revokeObjectURL).toHaveBeenCalledWith("blob:trace"));
  });

  it("disables export for incomplete captures and surfaces ZIP failures", () => {
    render(<AIInputInspector trace={{ ...trace, run: undefined }} onClose={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Download trace bundle" })).toBeDisabled();

    createDirectorTraceZipMock.mockImplementationOnce(() => {
      throw new Error("ZIP assembly failed");
    });
    render(<AIInputInspector trace={completeTrace} onClose={vi.fn()} />);
    fireEvent.click(screen.getAllByRole("button", { name: "Download trace bundle" })[1]!);

    expect(screen.getByRole("alert")).toHaveTextContent("ZIP assembly failed");
  });
});
