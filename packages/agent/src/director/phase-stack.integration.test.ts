import { beforeEach, describe, expect, it } from "vitest";
import { executeTool } from "../executor";
import { MockLLMClient, type LLMClient, type LLMResponse, type LLMTurnInput } from "../llm";
import { HeadlessHost } from "../headless-host";
import { setPlanEditCreativeEnabled, setPlanEditRankingEnabled } from "../registry";
import type { Project } from "@kove-advanced/core/types/project";

beforeEach(() => {
  setPlanEditCreativeEnabled(false);
  setPlanEditRankingEnabled(false);
});

const END: LLMResponse = { text: "Done.", stopReason: "end_turn", toolUses: [] };

function planResponse(input: Record<string, unknown>): LLMResponse {
  return {
    text: "",
    stopReason: "tool_use",
    toolUses: [{ id: `plan-${Math.random().toString(36).slice(2)}`, name: "submit_edit_plan", input }],
  };
}

class CountingLLM implements LLMClient {
  calls = 0;
  readonly systems: string[] = [];
  readonly users: string[] = [];
  private readonly inner: MockLLMClient;
  constructor(script: LLMResponse[]) {
    this.inner = new MockLLMClient([...script, END]);
  }
  async complete(input: LLMTurnInput): Promise<LLMResponse> {
    this.calls += 1;
    if (input.system) this.systems.push(input.system);
    for (const message of input.messages ?? []) {
      if ("content" in message && typeof message.content === "string") {
        this.users.push(message.content);
      }
    }
    return this.inner.complete();
  }
}

function makeProject(): Project {
  return {
    id: "integrity-project",
    name: "Integrity",
    createdAt: 0,
    modifiedAt: 0,
    settings: { width: 1920, height: 1080, frameRate: 30, sampleRate: 48000, channels: 2 },
    timeline: { duration: 0, tracks: [], subtitles: [], markers: [] },
    mediaLibrary: {
      items: [
        { id: "video-1", name: "footage.mp4", type: "video" as const, fileHandle: null, blob: null, metadata: { duration: 10, width: 1920, height: 1080, frameRate: 30, codec: "h264", sampleRate: 48000, channels: 2, fileSize: 1000, hasVideo: true, hasAudio: false }, thumbnailUrl: null, waveformData: null, isPlaceholder: true },
        { id: "audio-1", name: "track.mp3", type: "audio" as const, fileHandle: null, blob: null, metadata: { duration: 30, width: 0, height: 0, frameRate: 30, codec: "mp3", sampleRate: 44100, channels: 2, fileSize: 1000, hasVideo: false, hasAudio: true }, thumbnailUrl: null, waveformData: null, isPlaceholder: true },
      ],
    },
  };
}

function validPlan(overrides: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    segments: [
      { sourceVideoId: "video_0", sourceStartTime: 0, sourceEndTime: 4, trackIndex: 0, targetPosition: 0, effects: [], rationale: "hook" },
      { sourceVideoId: "video_0", sourceStartTime: 4, sourceEndTime: 8, trackIndex: 0, targetPosition: 4, effects: [], rationale: "payoff" },
    ],
    textElements: [],
    effects: [],
    transitions: [{ afterSegmentIndex: 0, type: "crossfade", duration: 0.25, rationale: "smooth cut" }],
    audioDecisions: [],
    metadata: {
      targetDuration: 8,
      targetPlatform: "social",
      genre: "social-reel",
      pacing: "fast",
      rationale: "integrity fixture",
    },
    ...overrides,
  };
}

function harness(script: LLMResponse[], project: Project = makeProject()): any {
  const host = new HeadlessHost(project);
  const createdTextOverlays: any[] = [];
  host.createTextOverlay = async (options: any): Promise<any> => {
    createdTextOverlays.push(options);
    return { id: `text-${createdTextOverlays.length}`, trackId: "text-track" };
  };
  host.removeOverlay = async (): Promise<boolean> => true;

  const state: any = {
    host,
    project,
    llm: new CountingLLM(script),
    createdTextOverlays,
    setLlm: () => {
      state.llm = new CountingLLM(script);
      (host as any).llm = { client: state.llm, provider: "openai" };
      return state.llm;
    },
  };
  (host as any).llm = { client: state.llm, provider: "openai" };
  return state;
}

describe("Phase stack integration - simple test", () => {
  it("basic plan_edit works with makeProject()", async () => {
    const h = harness([planResponse(validPlan())]);
    const result = await executeTool("plan_edit", { prompt: "make a highlight" }, h.host);

    console.log("=== Result ===");
    console.log(`ok: ${result.ok}`);
    if (!result.ok) {
      console.log(`error: ${JSON.stringify(result.error ?? null)}`);
    }

    expect(result.ok).toBe(true);
  });
});
