import { describe, it, expect, beforeEach, vi } from "vitest";
import type { AIInputTraceUpdate, RunTurnInput, RunTurnResult } from "@kove-advanced/agent";
import type { ReferenceProfile } from "@kove-advanced/core/mirror/reference-profile";

const h = vi.hoisted(() => ({
  runTurn: vi.fn(),
  getSecret: vi.fn(async () => "test-key"),
  isSessionUnlocked: vi.fn(() => true),
  makeBYOKClient: vi.fn(() => ({ complete: vi.fn() })),
  makeOmniRouteGatewayClient: vi.fn(() => ({ complete: vi.fn() })),
  makeFallbackLadder: vi.fn((opts: {
    legs: Array<{
      name: string;
      client: { complete: (input: unknown) => Promise<unknown> };
      input?: (input: unknown) => unknown;
    }>;
    acceptResponse?: (response: unknown, input: unknown) => boolean;
    onFallback?: (error: unknown, from: string, to: string) => void;
  }) => ({
    complete: vi.fn(async (input: unknown) => opts.legs[0].client.complete(input)),
  })),
  selectToolsForPrompt: vi.fn((_context?: string, _options?: unknown): string[] => []),
  undo: vi.fn(async () => ({ success: true })),
  importMedia: vi.fn(async () => ({ success: true })),
  setMediaAnalysisRole: vi.fn(async () => ({ success: true })),
  measureReferenceVideo: vi.fn(),
  enrichReferenceVideo: vi.fn(),
  applyReferenceStructure: vi.fn(),
  attachReferenceProfile: vi.fn(),
  projectState: {
    hasOpenProject: true,
    projectId: "project-a",
    mediaItems: [] as unknown[],
    timelineClips: 0,
  },
  undoStackSize: 0,
  settings: {
    defaultLlmProvider: "openai-compatible" as string | null,
    llmBaseUrl: "https://gateway.example/v1",
    llmModel: "account-tool-model",
    configuredServices: ["openai-compatible"] as string[],
    agentAutoConfirm: false,
    agentDryRun: false,
  },
}));

vi.mock("@kove-advanced/agent", async () => {
  // The intent helpers stay real: the store's behavior is what is under test.
  const intent = await import("@kove-advanced/agent/mirror-intent");
  return {
    runTurn: h.runTurn,
    toAnthropicTools: () => [],
    toOpenAITools: () => [],
    buildSystemPrompt: () => "system",
    selectToolsForPrompt: h.selectToolsForPrompt,
    isDirectorRequest: (prompt: string) =>
      /\b(edit|video|footage|clip|cut|trim|highlight|reel|montage|reference|b-roll|vlog|podcast|timeline|sequence|splice|join)\b/i.test(
        prompt,
      ),
    setAnalysisMode: () => {},
    parseReferenceIntent: intent.parseReferenceIntent,
    referenceIntentDirective: intent.referenceIntentDirective,
    makeFallbackLadder: h.makeFallbackLadder,
    makeAgentModelResolver: () => undefined,
    providerIdForBaseUrl: () => undefined,
    getProvider: (id: string) => ({
      id,
      label: id,
      protocol: "openai",
      auth: "bearer",
      models: [],
      retry: { retries: 0 },
      timeoutMs: 1_000,
    }),
    routeAgent: () => ({
      alternates: [],
      rejected: [],
      error: "routing is exercised in provider-routing.test.ts",
    }),
  };
});

it("captures brief, source identity, configured model, and build metadata for the current run", async () => {
  h.projectState.mediaItems = [{
    id: "curry-source",
    name: "curry.mp4",
    type: "video",
    metadata: { duration: 418.2 },
  }];
  h.runTurn.mockImplementation(
    impl(async ({ messages }) => ({
      text: "Done!",
      messages,
      toolCalls: 0,
      stoppedReason: "end_turn",
      committed: true,
    })),
  );

  await store().send("Make a Curry highlight");

  expect(store().aiInputTrace?.run).toMatchObject({
    brief: "Make a Curry highlight",
    projectId: "project-a",
    startingRevision: 0,
    projectDurationSeconds: 0,
    sourceAssets: [{
      assetId: "curry-source",
      name: "curry.mp4",
      type: "video",
      duration: 418.2,
    }],
    configuredProvider: "openai-compatible",
    configuredModel: "account-tool-model",
    routeCandidates: ["OpenAI-compatible"],
    routeTransitions: [],
    build: { worktree: expect.stringMatching(/^(clean|dirty|unknown)$/) },
  });
});

vi.mock("../services/secure-storage", () => ({
  isSessionUnlocked: h.isSessionUnlocked,
  getSecret: h.getSecret,
}));

vi.mock("../services/agent/live-host", () => ({
  LiveEditorHost: class {
    setMirrorReference(): void {}
    getProject() {
      return {
        id: h.projectState.projectId,
        timeline: {
          tracks: Array.from({ length: h.projectState.timelineClips }, () => ({ clips: [{}] })),
        },
        mediaLibrary: { items: h.projectState.mediaItems },
      };
    }
  },
}));

vi.mock("../services/mirror/reference-flow", () => ({
  measureReferenceVideo: h.measureReferenceVideo,
  enrichReferenceVideo: h.enrichReferenceVideo,
  applyReferenceStructure: h.applyReferenceStructure,
  attachReferenceProfile: h.attachReferenceProfile,
}));

vi.mock("../services/agent/llm-transport", () => ({
  makeBYOKClient: h.makeBYOKClient,
  makeOmniRouteGatewayClient: h.makeOmniRouteGatewayClient,
}));

vi.mock("./settings-store", () => ({
  useSettingsStore: {
    getState: () => h.settings,
  },
}));

vi.mock("./project-store", () => ({
  useProjectStore: {
    getState: () => ({
      hasOpenProject: h.projectState.hasOpenProject,
      project: {
        id: h.projectState.projectId,
        mediaLibrary: { items: h.projectState.mediaItems },
      },
      undo: h.undo,
      importMedia: h.importMedia,
      setMediaAnalysisRole: h.setMediaAnalysisRole,
      actionExecutor: {
        getHistory: () => ({ getUndoStackSize: () => h.undoStackSize }),
      },
    }),
  },
}));

import { useChatStore } from "./chat-store";
import { useChatHistoryStore } from "./chat-history-store";

type RunTurnImpl = (input: RunTurnInput) => Promise<RunTurnResult>;
type RunTurnImplLoose = (
  input: RunTurnInput,
) => Promise<Omit<RunTurnResult, "usage"> & Partial<Pick<RunTurnResult, "usage">>>;
const impl = (fn: RunTurnImplLoose): RunTurnImpl => async (input) => {
  const result = await fn(input);
  return { usage: { inputTokens: 0, outputTokens: 0 }, ...result };
};

const flush = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 0));

const store = () => useChatStore.getState();

/** A measured reference, as the flow would produce it on this device. */
const referenceProfile = {
  version: "kove.mirror.v2",
  fps: { num: 30, den: 1 },
  fpsSource: "web-metadata",
  durationFrames: 60,
  aspectRatio: { width: 576, height: 640 },
  shots: [
    { startFrame: 0, endFrame: 30, cameraMotion: { dominantMove: "static" }, captionWindows: [] },
    { startFrame: 30, endFrame: 60, cameraMotion: { dominantMove: "pan-left" }, captionWindows: [] },
  ],
  rhythmCurve: [30, 30],
  beatGridMs: [0, 500],
} as unknown as ReferenceProfile;

const mediaItem = (overrides: Record<string, unknown> = {}) => ({
  id: "media-source",
  name: "source.mp4",
  type: "video",
  analysisRole: undefined,
  blob: new Blob([new Uint8Array([1, 2, 3])], { type: "video/mp4" }),
  fileHandle: null,
  metadata: { duration: 12 },
  ...overrides,
});

/** The user message the model actually received on the last turn. */
const sentUserContent = (): string => {
  const call = h.runTurn.mock.calls.at(-1)?.[0] as
    | { messages: Array<{ role: string; content: string }> }
    | undefined;
  const last = call?.messages.at(-1);
  return last?.role === "user" ? last.content : "";
};

describe("chat-store", () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.stubEnv("VITE_CLOUDFLARE_ACCOUNT_ID_2", "");
    vi.stubEnv("VITE_CLOUDFLARE_API_TOKEN_2", "");
    vi.stubEnv("VITE_CLOUDFLARE_ACCOUNT_ID_3", "");
    vi.stubEnv("VITE_LOUDFLARE_ACCOUNT_ID_3", "");
    vi.stubEnv("VITE_CLOUDFLARE_API_TOKEN_3", "");
    store().reset();
    useChatHistoryStore.getState().clearHistory();
    vi.clearAllMocks();
    h.getSecret.mockResolvedValue("test-key");
    h.isSessionUnlocked.mockReturnValue(true);
    h.undo.mockResolvedValue({ success: true });
    h.projectState.hasOpenProject = true;
    h.projectState.projectId = "project-a";
    h.settings.defaultLlmProvider = "openai-compatible";
    h.settings.llmBaseUrl = "https://gateway.example/v1";
    h.settings.llmModel = "account-tool-model";
    h.settings.configuredServices = ["openai-compatible"];
    h.settings.agentAutoConfirm = false;
    h.settings.agentDryRun = false;
    h.undoStackSize = 0;
    h.projectState.mediaItems = [];
    h.projectState.timelineClips = 0;
    h.importMedia.mockResolvedValue({ success: true });
    h.setMediaAnalysisRole.mockResolvedValue({ success: true });
    h.measureReferenceVideo.mockReset();
    h.enrichReferenceVideo.mockReset();
    h.applyReferenceStructure.mockReset();
    h.attachReferenceProfile.mockReset();
    h.applyReferenceStructure.mockResolvedValue({
      shotItemIds: ["clip-1"],
      summary: "Applied 1 shot",
      warnings: [],
    });
  });

  it("refuses to run without an open project", async () => {
    h.projectState.hasOpenProject = false;
    await store().send("hello");
    expect(h.runTurn).not.toHaveBeenCalled();
    expect(store().error).toMatch(/project/i);
    expect(store().status).toBe("idle");
  });

  it("refuses to run when the secure session is locked", async () => {
    h.isSessionUnlocked.mockReturnValue(false);
    await store().send("hello");
    expect(h.runTurn).not.toHaveBeenCalled();
    expect(store().error).toMatch(/unlock/i);
  });

  it("ignores empty input", async () => {
    await store().send("   ");
    expect(h.runTurn).not.toHaveBeenCalled();
    expect(store().messages).toHaveLength(0);
  });

  it("runs a turn and records user + assistant messages", async () => {
    h.runTurn.mockImplementation(
      impl(async ({ onEvent, messages }) => {
        onEvent?.({ type: "text_delta", text: "working" });
        onEvent?.({ type: "turn_complete", text: "Done!" });
        return {
          text: "Done!",
          messages: [
            ...messages,
            { role: "assistant", content: "Done!", toolUses: [] },
          ],
          toolCalls: 0,
          stoppedReason: "end_turn",
          committed: true,
        };
      }),
    );

    await store().send("hello");
    const st = store();
    expect(st.status).toBe("idle");
    expect(st.lastTurnCommitted).toBe(true);
    expect(st.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(st.messages[0].text).toBe("hello");
    expect(st.messages[1].text).toBe("Done!");
    expect(st.conversation.at(-1)).toEqual({
      role: "assistant",
      content: "Done!",
      toolUses: [],
    });
  });

  it("saves completed conversations and starts a fresh chat", async () => {
    h.runTurn.mockImplementation(
      impl(async ({ messages }) => ({
        text: "Done!",
        messages,
        toolCalls: 0,
        stoppedReason: "end_turn",
        committed: true,
      })),
    );

    await store().send("Create an opening title");
    const saved = useChatHistoryStore.getState().conversations[0];
    expect(saved).toMatchObject({
      projectId: "project-a",
      title: "Create an opening title",
    });

    store().newChat();

    expect(store().messages).toEqual([]);
    expect(store().currentConversationId).toBeNull();
    expect(useChatHistoryStore.getState().conversations[0].id).toBe(saved.id);
  });

  it("keeps AI input diagnostics volatile and clears them with a new chat", async () => {
    const trace: AIInputTraceUpdate = {
      director: {
        provider: "openai",
        brief: "Make an edit",
        projectId: "project-a",
        sourceAssets: [],
        segmentMap: { videos: [] },
        requests: [{
          stage: "planning",
          purpose: "initial-plan",
          system: "Director prompt",
          messages: [{ role: "user", content: "Make an edit" }],
          tools: [],
          maxTokens: 4096,
          inputFrames: [],
        }],
        semanticSubjectCoordinates: { available: false, reason: "Not available in the frame analysis." },
      },
    };
    h.runTurn.mockImplementation(
      impl(async ({ host, messages }) => {
        host.reportAIInputTrace?.(trace);
        return {
          text: "Done!",
          messages,
          toolCalls: 0,
          stoppedReason: "end_turn",
          committed: true,
        };
      }),
    );

    await store().send("Make an edit");

    expect(store().aiInputTrace).toMatchObject(trace);
    expect(store().aiInputTrace?.run?.brief).toBe("Make an edit");
    store().newChat();
    expect(store().aiInputTrace).toBeNull();
    expect(useChatHistoryStore.getState().conversations[0]).not.toHaveProperty("aiInputTrace");
  });

  it("opens a saved conversation for viewing and follow-up", async () => {
    h.runTurn.mockImplementation(
      impl(async ({ messages }) => ({
        text: "Done!",
        messages,
        toolCalls: 0,
        stoppedReason: "end_turn",
        committed: true,
      })),
    );
    await store().send("Fix the intro");
    const savedId = useChatHistoryStore.getState().conversations[0].id;
    store().newChat();

    store().openConversation(savedId);

    expect(store().currentConversationId).toBe(savedId);
    expect(store().messages[0].text).toBe("Fix the intro");
    expect(store().conversation[0]).toEqual({
      role: "user",
      content: "Fix the intro",
    });
  });

  it("uses the final result text even when an adapter emits no text event", async () => {
    h.runTurn.mockImplementation(
      impl(async ({ messages }) => ({
        text: "## Finished\n\n- Updated the intro",
        messages,
        toolCalls: 0,
        stoppedReason: "end_turn",
        committed: true,
      })),
    );

    await store().send("update intro");

    expect(store().messages.at(-1)?.text).toBe("## Finished\n\n- Updated the intro");
  });

  it("explains empty model replies and output-limit stops", async () => {
    h.runTurn
      .mockImplementationOnce(
        impl(async ({ messages }) => ({
          text: "",
          messages,
          toolCalls: 0,
          stoppedReason: "end_turn",
          committed: true,
        })),
      )
      .mockImplementationOnce(
        impl(async ({ messages }) => ({
          text: "Partial",
          messages,
          toolCalls: 0,
          stoppedReason: "budget",
          committed: true,
        })),
      );

    await store().send("first");
    expect(store().messages.at(-1)?.notice).toMatch(/empty response/i);

    await store().send("second");
    expect(store().messages.at(-1)?.text).toBe("Partial");
    expect(store().messages.at(-1)?.notice).toMatch(/response or token limit/i);
  });

  it("passes a custom provider model ID through to the BYOK client", async () => {
    h.settings.llmModel = "gpt-custom-account-model";
    h.runTurn.mockImplementation(
      impl(async ({ messages }) => ({
        text: "ok",
        messages,
        toolCalls: 0,
        stoppedReason: "end_turn",
        committed: true,
      })),
    );

    await store().send("hello");

    expect(h.makeBYOKClient).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "openai-compatible",
        model: "gpt-custom-account-model",
      }),
    );
  });

  describe("OmniRoute → Workers ladder (zero-config provider)", () => {
    const stubCloudflareEnv = (): void => {
      vi.stubEnv("VITE_CLOUDFLARE_API_TOKEN", "cf-token");
      vi.stubEnv("VITE_CLOUDFLARE_ACCOUNT_ID", "cf-acct");
      vi.stubEnv("VITE_CLOUDFLARE_AI_MODEL", "@cf/test-model");
    };
    const stubGatewayEnv = (): void => {
      vi.stubEnv("VITE_OMNIROUTE_BASE_URL", "http://localhost:20128/v1");
      vi.stubEnv("VITE_OMNIROUTE_KEY", "omni-key");
      vi.stubEnv("VITE_OMNIROUTE_MODEL", "vendor/pinned-model");
    };
    const okTurn: RunTurnImpl = impl(async ({ messages }) => ({
      text: "ok",
      messages,
      toolCalls: 0,
      stoppedReason: "end_turn",
      committed: true,
    }));
    const selectOptions = (index: number): { maxTools?: number } =>
      (h.selectToolsForPrompt.mock.calls[index]?.[1] ?? {}) as { maxTools?: number };

    it("leads with the gateway and keeps Workers as the replay side", async () => {
      h.settings.defaultLlmProvider = "cloudflare";
      h.settings.llmModel = "";
      stubCloudflareEnv();
      stubGatewayEnv();
      vi.stubEnv("VITE_NVIDIA_NIM_BASE_URL", "https://nim.example/v1");
      vi.stubEnv("VITE_NVIDIA_NIM_API_KEY", "nim-key");
      vi.stubEnv("VITE_NVIDIA_NIM_MODEL", "nim-model");
      h.runTurn.mockImplementation(okTurn);

      await store().send("cut this into a highlight");

      expect(h.makeOmniRouteGatewayClient).toHaveBeenCalledWith(
        expect.objectContaining({
          baseUrl: "http://localhost:20128/v1",
          apiKey: "omni-key",
          model: "vendor/pinned-model",
        }),
      );
      expect(h.makeBYOKClient).toHaveBeenCalledWith(
        expect.objectContaining({ provider: "cloudflare", model: "@cf/test-model" }),
      );
      expect(h.makeFallbackLadder).toHaveBeenCalledTimes(1);
      const ladder = h.makeFallbackLadder.mock.calls[0][0];
      expect(ladder.legs.map((leg) => leg.name)).toEqual([
        "OmniRoute",
        "Cloudflare Workers AI",
        "NVIDIA NIM",
      ]);
      expect(ladder.legs[0].client).toBe(h.makeOmniRouteGatewayClient.mock.results[0].value);
      expect(ladder.legs[1].client).toBe(h.makeBYOKClient.mock.results[0].value);
      expect(ladder.legs[1].input).toBeTypeOf("function");
      expect(ladder.onFallback).toBeTypeOf("function");
      // The gateway side gets the full routed toolset, the workers replay the
      // proven 25-tool cap with its matching prompt.
      expect(selectOptions(0).maxTools).toBe(120);
      expect(selectOptions(1).maxTools).toBe(25);
      expect(h.runTurn).toHaveBeenCalledOnce();
    });

    it("lets a typed settings model override the gateway's pinned model", async () => {
      h.settings.defaultLlmProvider = "cloudflare";
      h.settings.llmModel = "vendor/user-chosen-model";
      stubCloudflareEnv();
      stubGatewayEnv();
      h.runTurn.mockImplementation(okTurn);

      await store().send("hello");

      expect(h.makeOmniRouteGatewayClient).toHaveBeenCalledWith(
        expect.objectContaining({ model: "vendor/user-chosen-model" }),
      );
    });

    it("keeps the gateway pinned model when the settings model is a Workers slug", async () => {
      h.settings.defaultLlmProvider = "cloudflare";
      h.settings.llmModel = "@cf/test-model";
      stubCloudflareEnv();
      stubGatewayEnv();
      h.runTurn.mockImplementation(okTurn);

      await store().send("hello");

      expect(h.makeOmniRouteGatewayClient).toHaveBeenCalledWith(
        expect.objectContaining({ model: "vendor/pinned-model" }),
      );
      expect(h.makeBYOKClient).toHaveBeenCalledWith(
        expect.objectContaining({ model: "@cf/test-model" }),
      );
    });

    it("stays on Workers alone when no other provider is configured", async () => {
      h.settings.defaultLlmProvider = "cloudflare";
      h.settings.llmModel = "";
      h.settings.llmBaseUrl = "";
      h.settings.configuredServices = [];
      stubCloudflareEnv();
      h.runTurn.mockImplementation(okTurn);

      await store().send("hello");

      expect(h.makeOmniRouteGatewayClient).not.toHaveBeenCalled();
      expect(h.makeFallbackLadder).not.toHaveBeenCalled();
      expect(selectOptions(0).maxTools).toBe(25);
      expect(h.runTurn).toHaveBeenCalledOnce();
    });

    it("falls back to NIM when the gateway is absent", async () => {
      h.settings.defaultLlmProvider = "cloudflare";
      h.settings.llmModel = "";
      stubCloudflareEnv();
      vi.stubEnv("VITE_NVIDIA_NIM_BASE_URL", "https://nim.example/v1");
      vi.stubEnv("VITE_NVIDIA_NIM_API_KEY", "nim-key");
      vi.stubEnv("VITE_NVIDIA_NIM_MODEL", "nim-model");
      h.runTurn.mockImplementation(okTurn);

      await store().send("make a highlight");

      expect(h.makeFallbackLadder).toHaveBeenCalledTimes(1);
      const ladder = h.makeFallbackLadder.mock.calls[0][0];
      expect(ladder.legs.map((leg) => leg.name)).toEqual([
        "Cloudflare Workers AI",
        "NVIDIA NIM",
      ]);
      expect(ladder.legs[1].input).toBeTypeOf("function");
      expect(h.makeBYOKClient).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: "openai-compatible",
          apiKey: "nim-key",
          model: "nim-model",
        }),
      );
    });

    it("tries secondary Workers AI accounts before NIM", async () => {
      h.settings.defaultLlmProvider = "cloudflare";
      h.settings.llmModel = "";
      stubCloudflareEnv();
      vi.stubEnv("VITE_CLOUDFLARE_ACCOUNT_ID_2", "cf-acct-2");
      vi.stubEnv("VITE_CLOUDFLARE_API_TOKEN_2", "cf-token-2");
      vi.stubEnv("VITE_LOUDFLARE_ACCOUNT_ID_3", "cf-acct-3");
      vi.stubEnv("VITE_CLOUDFLARE_API_TOKEN_3", "cf-token-3");
      vi.stubEnv("VITE_NVIDIA_NIM_BASE_URL", "https://nim.example/v1");
      vi.stubEnv("VITE_NVIDIA_NIM_API_KEY", "nim-key");
      vi.stubEnv("VITE_NVIDIA_NIM_MODEL", "nim-model");
      h.runTurn.mockImplementation(okTurn);

      await store().send("make a highlight");

      const ladder = h.makeFallbackLadder.mock.calls[0][0];
      expect(ladder.legs.map((leg) => leg.name)).toEqual([
        "Cloudflare Workers AI",
        "Cloudflare Workers AI (account 2)",
        "Cloudflare Workers AI (account 3)",
        "NVIDIA NIM",
      ]);
      expect(h.makeBYOKClient).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: "cloudflare",
          baseUrl: "cf-acct-2",
          apiKey: "cf-token-2",
          cloudflareProxyPrefix: "/api/cf-ai-2",
          cloudflareRetries: 0,
        }),
      );
      expect(h.makeBYOKClient).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: "cloudflare",
          baseUrl: "cf-acct-3",
          apiKey: "cf-token-3",
          cloudflareProxyPrefix: "/api/cf-ai-3",
          cloudflareRetries: 0,
        }),
      );
    });

    it("appends extra OpenAI-compatible providers after NIM", async () => {
      h.settings.defaultLlmProvider = "cloudflare";
      h.settings.llmModel = "";
      stubCloudflareEnv();
      vi.stubEnv("VITE_NVIDIA_NIM_BASE_URL", "https://nim.example/v1");
      vi.stubEnv("VITE_NVIDIA_NIM_API_KEY", "nim-key");
      vi.stubEnv("VITE_NVIDIA_NIM_MODEL", "nim-model");
      vi.stubEnv(
        "VITE_AGENT_FALLBACK_PROVIDERS",
        JSON.stringify([
          {
            label: "OpenRouter",
            baseUrl: "https://openrouter.ai/api/v1",
            apiKey: "or-key",
            model: "or/model",
          },
        ]),
      );
      h.runTurn.mockImplementation(okTurn);

      await store().send("make a highlight");

      const ladder = h.makeFallbackLadder.mock.calls[0][0];
      expect(ladder.legs.map((leg) => leg.name)).toEqual([
        "Cloudflare Workers AI",
        "NVIDIA NIM",
        "OpenRouter",
      ]);
      expect(h.makeBYOKClient).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: "openai-compatible",
          baseUrl: "https://openrouter.ai/api/v1",
          apiKey: "or-key",
          model: "or/model",
        }),
      );
    });

    it("advances providers when a director model answers without planning", async () => {
      h.settings.defaultLlmProvider = "cloudflare";
      h.settings.llmModel = "";
      h.projectState.mediaItems = [mediaItem()];
      stubCloudflareEnv();
      stubGatewayEnv();
      vi.stubEnv("VITE_NVIDIA_NIM_BASE_URL", "https://nim.example/v1");
      vi.stubEnv("VITE_NVIDIA_NIM_API_KEY", "nim-key");
      vi.stubEnv("VITE_NVIDIA_NIM_MODEL", "nim-model");
      h.runTurn.mockImplementation(okTurn);

      await store().send("Create a highlight reel from this video");

      const ladder = h.makeFallbackLadder.mock.calls[0][0];
      const prose = { text: "Your edit is ready.", toolUses: [], stopReason: "end_turn" };
      expect(ladder.acceptResponse?.(prose, {})).toBe(false);
      expect(
        ladder.acceptResponse?.({ ...prose, text: "Which clips should I keep?" }, {}),
      ).toBe(true);

      // Once plan_edit has placed clips, a text-only summary is a valid finish.
      h.projectState.timelineClips = 1;
      expect(ladder.acceptResponse?.(prose, {})).toBe(true);
    });

    it("leads with the configured gateway even for explicit BYOK providers", async () => {
      stubCloudflareEnv();
      stubGatewayEnv();
      h.runTurn.mockImplementation(okTurn);

      await store().send("hello");

      // The user's own, observable gateway is leg one for ANY configured API
      // format (pinned to the gateway's model), and the explicit BYOK endpoint
      // demotes to the secondary leg.
      expect(h.makeOmniRouteGatewayClient).toHaveBeenCalledWith(
        expect.objectContaining({ model: "vendor/pinned-model" }),
      );
      expect(h.makeFallbackLadder).toHaveBeenCalled();
      const legs = h.makeFallbackLadder.mock.calls[0][0].legs as Array<{ name: string }>;
      expect(legs.map((leg) => leg.name)).toEqual(["OmniRoute", "OpenAI-compatible"]);
      expect(h.makeBYOKClient).toHaveBeenCalledWith(
        expect.objectContaining({ provider: "openai-compatible" }),
      );
    });

    it("surfaces a provider failure as a notice while the turn continues", async () => {
      h.settings.defaultLlmProvider = "cloudflare";
      h.settings.llmModel = "";
      stubCloudflareEnv();
      stubGatewayEnv();
      h.runTurn.mockImplementation(okTurn);

      await store().send("hello");

      const ladder = h.makeFallbackLadder.mock.calls[0][0];
      expect(ladder.onFallback).toBeTypeOf("function");
      ladder.onFallback?.(
        new Error("connect ECONNREFUSED 127.0.0.1:20128"),
        "OmniRoute",
        "Cloudflare Workers AI",
      );

      const last = store().messages.at(-1);
      expect(last?.notice).toMatch(/OmniRoute unreachable \(connect ECONNREFUSED/);
      expect(last?.notice).toMatch(/continuing on Cloudflare Workers AI/);
      expect(store().error ?? null).toBeNull();
      expect(store().aiInputTrace?.run?.routeTransitions).toEqual([{
        from: "OmniRoute",
        to: "Cloudflare Workers AI",
        reason: "request-failed",
      }]);
    });

    it("reports an unusable completion as a provider switch", async () => {
      h.settings.defaultLlmProvider = "cloudflare";
      h.settings.llmModel = "";
      stubCloudflareEnv();
      stubGatewayEnv();
      h.runTurn.mockImplementation(okTurn);

      await store().send("hello");

      const ladder = h.makeFallbackLadder.mock.calls[0][0];
      const unusable = new Error("Cloudflare Workers AI did not produce a usable completion");
      unusable.name = "UnusableCompletionError";
      ladder.onFallback?.(unusable, "Cloudflare Workers AI", "NVIDIA NIM");

      const last = store().messages.at(-1);
      expect(last?.notice).toMatch(/Cloudflare Workers AI did not produce a usable completion/);
      expect(last?.notice).toMatch(/continuing on NVIDIA NIM/);
    });
  });

  it("runs against a keyless OpenAI-compatible endpoint", async () => {
    h.settings.defaultLlmProvider = "openai-compatible";
    h.settings.llmBaseUrl = "http://localhost:11434/v1/";
    h.settings.llmModel = "llama3.2";
    h.settings.configuredServices = [];
    h.isSessionUnlocked.mockReturnValue(false);
    h.runTurn.mockImplementation(
      impl(async ({ messages }) => ({
        text: "ok",
        messages,
        toolCalls: 0,
        stoppedReason: "end_turn",
        committed: true,
      })),
    );

    await store().send("hello local model");

    expect(h.getSecret).not.toHaveBeenCalled();
    expect(h.makeBYOKClient).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "openai-compatible",
        model: "llama3.2",
        baseUrl: "http://localhost:11434/v1",
        apiKey: "",
      }),
    );
    expect(h.runTurn).toHaveBeenCalledOnce();
  });

  it("blocks a compatible provider until endpoint and model are configured", async () => {
    h.settings.defaultLlmProvider = "openai-compatible";
    h.settings.llmModel = "";

    await store().send("hello");

    expect(h.runTurn).not.toHaveBeenCalled();
    expect(store().error).toMatch(/model id/i);
  });

  it("requires the user to choose an API format", async () => {
    h.settings.defaultLlmProvider = null;

    await store().send("hello");

    expect(h.runTurn).not.toHaveBeenCalled();
    expect(store().error).toMatch(/api format/i);
  });

  it("runs against an Anthropic-compatible endpoint", async () => {
    h.settings.defaultLlmProvider = "anthropic-compatible";
    h.settings.llmBaseUrl = "https://anthropic-gateway.example/v1/messages";
    h.settings.llmModel = "gateway/claude-tool-model";
    h.settings.configuredServices = [];
    h.isSessionUnlocked.mockReturnValue(false);
    h.runTurn.mockImplementation(
      impl(async ({ messages }) => ({
        text: "ok",
        messages,
        toolCalls: 0,
        stoppedReason: "end_turn",
        committed: true,
      })),
    );

    await store().send("hello compatible model");

    expect(h.makeBYOKClient).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "anthropic-compatible",
        model: "gateway/claude-tool-model",
        baseUrl: "https://anthropic-gateway.example/v1",
        apiKey: "",
      }),
    );
    expect(h.runTurn).toHaveBeenCalledOnce();
  });

  it("clears the conversation when the open project changes", async () => {
    h.runTurn.mockImplementation(
      impl(async ({ messages }) => ({
        text: "ok",
        messages,
        toolCalls: 0,
        stoppedReason: "end_turn",
        committed: true,
      })),
    );
    store().setProjectContext("project-a");
    await store().send("edit project A");
    expect(store().messages.length).toBeGreaterThan(0);

    store().setProjectContext("project-b");

    expect(store().projectId).toBe("project-b");
    expect(store().messages).toHaveLength(0);
    expect(store().conversation).toHaveLength(0);
  });

  it("returns to an actionable error state when a turn throws", async () => {
    h.runTurn.mockRejectedValue(new Error("provider unavailable"));

    await store().send("hello");

    expect(store().status).toBe("error");
    expect(store().error).toBe("provider unavailable");
    expect(store().abortController).toBeNull();
  });

  it("accumulates token usage across turns", async () => {
    h.runTurn.mockImplementation(
      impl(async ({ messages }) => ({
        text: "ok",
        messages,
        toolCalls: 0,
        stoppedReason: "end_turn",
        committed: true,
        usage: { inputTokens: 100, outputTokens: 40 },
      })),
    );

    await store().send("one");
    await store().send("two");

    expect(store().usage).toEqual({ inputTokens: 200, outputTokens: 80 });
  });

  it("reflects tool calls and results on the assistant message", async () => {
    h.runTurn.mockImplementation(
      impl(async ({ onEvent }) => {
        const call = { id: "t1", name: "addTextClip", args: { text: "Hi" } };
        onEvent?.({ type: "tool_call", call });
        onEvent?.({
          type: "tool_result",
          call,
          result: { ok: true, summary: "Added text" },
        });
        onEvent?.({ type: "turn_complete", text: "Added." });
        return {
          text: "Added.",
          messages: [],
          toolCalls: 1,
          stoppedReason: "end_turn",
          committed: true,
        };
      }),
    );

    await store().send("add text");
    const assistant = store().messages.find((m) => m.role === "assistant");
    expect(assistant?.toolCalls).toHaveLength(1);
    expect(assistant?.toolCalls[0].status).toBe("done");
    expect(assistant?.toolCalls[0].result?.summary).toBe("Added text");
  });

  it("marks rejected tool results distinctly from errors", async () => {
    h.runTurn.mockImplementation(
      impl(async ({ onEvent }) => {
        const call = { id: "t1", name: "deleteClip", args: {} };
        onEvent?.({ type: "tool_call", call });
        onEvent?.({
          type: "tool_result",
          call,
          result: {
            ok: false,
            summary: "Rejected by user",
            error: { code: "REJECTED", message: "User rejected this action" },
          },
        });
        return {
          text: "",
          messages: [],
          toolCalls: 1,
          stoppedReason: "end_turn",
          committed: true,
        };
      }),
    );

    await store().send("delete");
    const assistant = store().messages.find((m) => m.role === "assistant");
    expect(assistant?.toolCalls[0].status).toBe("rejected");
  });

  it("gates destructive calls through pendingConfirm", async () => {
    let decision: string | undefined;
    h.runTurn.mockImplementation(
      impl(async ({ onEvent, confirmGate }) => {
        const call = { id: "t1", name: "deleteClip", args: {} };
        onEvent?.({ type: "tool_call", call });
        decision = await confirmGate!(call);
        onEvent?.({
          type: "tool_result",
          call,
          result: { ok: true, summary: "Deleted" },
        });
        return {
          text: "ok",
          messages: [],
          toolCalls: 1,
          stoppedReason: "end_turn",
          committed: true,
        };
      }),
    );

    const pending = store().send("delete clip");
    await flush();
    expect(store().status).toBe("awaiting_confirm");
    expect(store().pendingConfirm?.call.name).toBe("deleteClip");

    store().resolveConfirm("approve");
    await pending;

    expect(decision).toBe("approve");
    expect(store().status).toBe("idle");
    expect(store().pendingConfirm).toBeNull();
  });

  it("stop() rejects a pending confirmation", async () => {
    let decision: string | undefined;
    h.runTurn.mockImplementation(
      impl(async ({ confirmGate }) => {
        decision = await confirmGate!({
          id: "t1",
          name: "deleteClip",
          args: {},
        });
        return {
          text: "",
          messages: [],
          toolCalls: 1,
          stoppedReason: "end_turn",
          committed: false,
        };
      }),
    );

    const pending = store().send("delete");
    await flush();
    expect(store().status).toBe("awaiting_confirm");

    store().stop();
    await pending;

    expect(decision).toBe("reject");
    expect(store().pendingConfirm).toBeNull();
  });

  it("undoLastTurn undoes once and clears the committed flag", async () => {
    h.runTurn.mockImplementation(
      impl(async ({ messages }) => ({
        text: "",
        messages,
        toolCalls: 0,
        stoppedReason: "end_turn",
        committed: true,
      })),
    );

    await store().send("do something");
    expect(store().lastTurnCommitted).toBe(true);

    await store().undoLastTurn();
    expect(h.undo).toHaveBeenCalledTimes(1);
    expect(store().lastTurnCommitted).toBe(false);

    await store().undoLastTurn();
    expect(h.undo).toHaveBeenCalledTimes(1);
  });

  it("surfaces an error result as error status", async () => {
    h.runTurn.mockImplementation(
      impl(async ({ onEvent, messages }) => {
        onEvent?.({
          type: "error",
          error: { code: "LOOP_ERROR", message: "boom" },
        });
        return {
          text: "",
          messages,
          toolCalls: 0,
          stoppedReason: "error",
          committed: false,
        };
      }),
    );

    await store().send("break it");
    expect(store().status).toBe("error");
    expect(store().error).toBe("boom");
    expect(store().lastTurnCommitted).toBe(false);
  });

  it("auto-approves destructive calls when the policy is on (no confirm UI)", async () => {
    h.settings.agentAutoConfirm = true;
    let decision: string | undefined;
    h.runTurn.mockImplementation(
      impl(async ({ confirmGate }) => {
        decision = await confirmGate!({ id: "t1", name: "deleteClip", args: {} });
        return {
          text: "ok",
          messages: [],
          toolCalls: 1,
          stoppedReason: "end_turn",
          committed: true,
        };
      }),
    );

    await store().send("delete it");
    expect(decision).toBe("approve_for_turn");
    expect(store().pendingConfirm).toBeNull();
    expect(store().status).toBe("idle");
  });

  it("passes dryRun to runTurn when the dry-run policy is on", async () => {
    h.settings.agentDryRun = true;
    let sawDryRun: boolean | undefined;
    h.runTurn.mockImplementation(
      impl(async ({ dryRun, messages }) => {
        sawDryRun = dryRun;
        return {
          text: "planned",
          messages,
          toolCalls: 0,
          stoppedReason: "end_turn",
          committed: true,
        };
      }),
    );

    await store().send("plan an edit");
    expect(sawDryRun).toBe(true);
  });

  it("treats Stop as a clean stop, not an error", async () => {
    h.runTurn.mockImplementation(
      impl(async ({ confirmGate }) => {
        await confirmGate!({ id: "t1", name: "deleteClip", args: {} });
        return {
          text: "",
          messages: [],
          toolCalls: 1,
          stoppedReason: "error",
          committed: false,
        };
      }),
    );
    const pending = store().send("delete it");
    await flush();
    expect(store().status).toBe("awaiting_confirm");
    const controller = store().abortController;
    store().stop();
    expect(controller?.signal.aborted).toBe(true);
    await pending;
    expect(store().status).toBe("idle");
    expect(store().error).toBeNull();
  });

  it("discards an in-flight completion after reset()", async () => {
    let release: (() => void) | undefined;
    h.runTurn.mockImplementation(
      impl(
        () =>
          new Promise((resolve) => {
            release = () =>
              resolve({
                text: "late",
                messages: [{ role: "assistant", content: "late", toolUses: [] }],
                toolCalls: 0,
                stoppedReason: "end_turn",
                committed: true,
              });
          }),
      ),
    );
    const pending = store().send("hi");
    await flush();
    expect(store().messages.length).toBeGreaterThan(0);
    store().reset();
    expect(store().messages).toHaveLength(0);
    release?.();
    await pending;
    // The superseded completion must not write messages/committed back.
    expect(store().messages).toHaveLength(0);
    expect(store().lastTurnCommitted).toBe(false);
  });

  it("undoLastTurn becomes a no-op once a later edit lands on the undo stack", async () => {
    h.undoStackSize = 0;
    h.runTurn.mockImplementation(
      impl(async ({ messages }) => ({
        text: "",
        messages,
        toolCalls: 1,
        stoppedReason: "end_turn",
        committed: true,
      })),
    );
    await store().send("do");
    expect(store().lastTurnCommitted).toBe(true);
    // Simulate a manual edit after the turn (undo stack advanced).
    h.undoStackSize = 3;
    await store().undoLastTurn();
    expect(h.undo).not.toHaveBeenCalled();
    expect(store().lastTurnCommitted).toBe(false);
  });

  it("ignores a second send while a turn is running", async () => {
    let release: (() => void) | undefined;
    h.runTurn.mockImplementation(
      impl(
        () =>
          new Promise((resolve) => {
            release = () =>
              resolve({
                text: "",
                messages: [],
                toolCalls: 0,
                stoppedReason: "end_turn",
                committed: true,
              });
          }),
      ),
    );
    const first = store().send("first");
    await flush();
    expect(store().status).toBe("running");
    await store().send("second");
    expect(h.runTurn).toHaveBeenCalledTimes(1);
    expect(store().messages.filter((m) => m.role === "user")).toHaveLength(1);
    release?.();
    await first;
  });

  it("reset clears conversation state", async () => {
    h.runTurn.mockImplementation(
      impl(async ({ messages }) => ({
        text: "",
        messages,
        toolCalls: 0,
        stoppedReason: "end_turn",
        committed: true,
      })),
    );
    await store().send("hi");
    expect(store().messages.length).toBeGreaterThan(0);

    store().reset();
    expect(store().messages).toHaveLength(0);
    expect(store().conversation).toHaveLength(0);
    expect(store().lastTurnCommitted).toBe(false);
    expect(store().status).toBe("idle");
  });

  it("tags an attached reference video so the model treats it as style, not footage", async () => {
    const file = new File([new Uint8Array([1, 2, 3])], "ref.webm", { type: "video/webm" });
    h.importMedia.mockImplementation(async () => {
      h.projectState.mediaItems = [mediaItem({ id: "media-ref", name: "ref.webm" })];
      return { success: true };
    });

    await store().attachReference(file);

    expect(h.setMediaAnalysisRole).toHaveBeenCalledWith("media-ref", "reference");
    expect(store().reference).toMatchObject({ mediaId: "media-ref", name: "ref.webm" });
  });

  it("tags the item the import created, not whichever one arrived first", async () => {
    const file = new File([new Uint8Array([1, 2, 3])], "ref.webm", { type: "video/webm" });
    // A source import finishes while the reference import is in flight: the
    // library now holds both, and the reference must be the one the import
    // reported — not the first item that appeared.
    h.projectState.mediaItems = [mediaItem({ id: "media-source", name: "source.webm" })];
    h.importMedia.mockImplementation(async () => {
      h.projectState.mediaItems = [
        mediaItem({ id: "media-source", name: "source.webm" }),
        mediaItem({ id: "media-ref", name: "ref.webm" }),
      ];
      return { success: true, actionId: "media-ref" };
    });

    await store().attachReference(file);

    expect(h.setMediaAnalysisRole).toHaveBeenCalledWith("media-ref", "reference");
    expect(h.setMediaAnalysisRole).not.toHaveBeenCalledWith("media-source", "reference");
    expect(store().reference).toMatchObject({ mediaId: "media-ref" });
  });

  it("rebuilds the footage from the reference and tells the model to add craft on top", async () => {
    h.projectState.mediaItems = [
      mediaItem({ id: "media-ref", name: "ref.webm", analysisRole: "reference" }),
      mediaItem({ id: "media-source", name: "source.mp4" }),
    ];
    h.measureReferenceVideo.mockResolvedValue({
      profile: referenceProfile,
      clock: { fps: { num: 30, den: 1 } },
    });
    h.enrichReferenceVideo.mockResolvedValue(referenceProfile);
    h.runTurn.mockImplementation(
      impl(async ({ messages }) => ({
        text: "Done",
        messages,
        toolCalls: 0,
        stoppedReason: "end_turn",
        committed: true,
      })),
    );

    await store().send("/mirror make the cuts punchier");

    expect(h.applyReferenceStructure).toHaveBeenCalledTimes(1);
    expect(h.attachReferenceProfile).not.toHaveBeenCalled();
    const content = sentUserContent();
    expect(content).toContain("REPLICATE");
    expect(content).toContain("Do NOT call plan_edit");
    expect(content).toContain("2 shots");
    expect(content).toContain("30/1 fps");
    expect(store().messages[0].reference).toMatchObject({
      name: "ref.webm",
      intent: "replicate",
    });
    // The structure is on the timeline, so the model must not be forced to
    // plan again — it adds craft to what is already there.
    expect(h.runTurn.mock.calls.at(-1)?.[0]?.directorPlanApplied).toBe(true);
  });

  it("keeps the reference as guidance only for the reference intent", async () => {
    h.projectState.mediaItems = [
      mediaItem({ id: "media-ref", name: "ref.webm", analysisRole: "reference" }),
      mediaItem({ id: "media-source", name: "source.mp4" }),
    ];
    h.measureReferenceVideo.mockResolvedValue({
      profile: referenceProfile,
      clock: { fps: { num: 30, den: 1 } },
    });
    h.enrichReferenceVideo.mockResolvedValue(referenceProfile);
    h.runTurn.mockImplementation(
      impl(async ({ messages }) => ({
        text: "Done",
        messages,
        toolCalls: 0,
        stoppedReason: "end_turn",
        committed: true,
      })),
    );

    await store().send("/reference keep the vibe");

    expect(h.attachReferenceProfile).toHaveBeenCalledTimes(1);
    expect(h.applyReferenceStructure).not.toHaveBeenCalled();
    expect(sentUserContent()).toContain("REFERENCE");
    expect(h.runTurn.mock.calls.at(-1)?.[0]?.directorPlanApplied).toBe(false);
  });

  it("uses the intent picked in the composer when the message is silent", async () => {
    h.projectState.mediaItems = [
      mediaItem({ id: "media-ref", name: "ref.webm", analysisRole: "reference" }),
      mediaItem({ id: "media-source", name: "source.mp4" }),
    ];
    h.measureReferenceVideo.mockResolvedValue({
      profile: referenceProfile,
      clock: { fps: { num: 30, den: 1 } },
    });
    h.enrichReferenceVideo.mockResolvedValue(referenceProfile);
    h.runTurn.mockImplementation(
      impl(async ({ messages }) => ({
        text: "Done",
        messages,
        toolCalls: 0,
        stoppedReason: "end_turn",
        committed: true,
      })),
    );
    store().setReferenceIntent("recreate");

    await store().send("make it mine");

    expect(h.applyReferenceStructure).toHaveBeenCalledTimes(1);
    expect(sentUserContent()).toContain("RECREATE");
  });

  it("reports a failed measurement to the model instead of failing the turn", async () => {
    h.projectState.mediaItems = [
      mediaItem({ id: "media-ref", name: "ref.webm", analysisRole: "reference" }),
      mediaItem({ id: "media-source", name: "source.mp4" }),
    ];
    h.measureReferenceVideo.mockRejectedValue(new Error("decode failed"));
    h.runTurn.mockImplementation(
      impl(async ({ messages }) => ({
        text: "Done",
        messages,
        toolCalls: 0,
        stoppedReason: "end_turn",
        committed: true,
      })),
    );

    await store().send("/mirror");

    expect(h.runTurn).toHaveBeenCalled();
    expect(h.applyReferenceStructure).not.toHaveBeenCalled();
    const content = sentUserContent();
    expect(content).toContain("could not be measured");
    expect(content).toContain("was NOT applied");
  });

  it("asks for a reference when the intent is requested without one", async () => {
    h.runTurn.mockImplementation(
      impl(async ({ messages }) => ({
        text: "Done",
        messages,
        toolCalls: 0,
        stoppedReason: "end_turn",
        committed: true,
      })),
    );

    await store().send("/mirror");

    expect(h.measureReferenceVideo).not.toHaveBeenCalled();
    expect(sentUserContent()).toContain("No reference video is attached");
  });
});
