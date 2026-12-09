import { afterAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "@playwright/test";
import {
  executeTool,
  makeAgentModelResolver,
  makeOpenAiCompatClient,
  type AgentEndpoint,
  type LLMClient,
} from "@kove-advanced/agent";
import { HeadlessHost } from "@kove-advanced/agent/headless-host";
import {
  loadGroqConfig,
  loadOmniRouteConfig,
} from "@kove-advanced/agent/providers/dev-vars";
import type { Project } from "@kove-advanced/core/types/project";
import { createEmptyProject } from "../project-io";
import { createCompositorMirrorFrameRunner } from "../mirror-frame-runner";

/**
 * LIVE E2E — real models, the real `delegate_tasks` tool, real Chromium pixels.
 *
 * Run: `pnpm test:e2e:live`
 * Strict: `KOVE_LIVE_STRICT=1 pnpm test:e2e:live` fails when anything was
 * blocked instead of run.
 *
 * Nothing here is mocked: specialists talk to OmniRoute/Groq over HTTPS, and the
 * visual critic looks at a frame composited by the Chromium VideoEngine from a
 * real image file. A missing key, browser, or ffmpeg is reported BLOCKED — it
 * is never counted as a pass.
 */

const ffmpeg = process.env.FFMPEG_PATH ?? "ffmpeg";
const ffmpegAbsent =
  (spawnSync(ffmpeg, ["-version"], { encoding: "utf8" }).error as NodeJS.ErrnoException | undefined)
    ?.code === "ENOENT";
const chromiumAbsent = !existsSync(process.env.CHROMIUM_EXECUTABLE_PATH ?? chromium.executablePath());

const GROQ = loadGroqConfig();
const OMNI = loadOmniRouteConfig();

const GROQ_MODEL = process.env.GROQ_TEXT_MODEL ?? "openai/gpt-oss-120b";
const GROQ_VISION_MODEL = process.env.GROQ_VISION_MODEL ?? "qwen/qwen3.8-27b";

const blocked: string[] = [];

afterAll(() => {
  if (blocked.length > 0) console.log(`\nBLOCKED: ${blocked.join("; ")}\n`);
  if (process.env.KOVE_LIVE_STRICT === "1" && blocked.length > 0) {
    throw new Error(`Strict live e2e failed: ${blocked.join("; ")}`);
  }
});

function groqClient(model: string): LLMClient | null {
  if (!GROQ) return null;
  return makeOpenAiCompatClient(
    {
      label: "groq",
      baseUrl: GROQ.baseUrl,
      apiKey: GROQ.apiKey,
      model,
      timeoutMs: 60_000,
    },
    { retries: 0 },
  );
}

function omniRouteClient(model: string): LLMClient | null {
  if (!OMNI) return null;
  return makeOpenAiCompatClient(
    {
      label: "omniroute",
      baseUrl: OMNI.baseUrl,
      apiKey: OMNI.apiKey,
      model,
      timeoutMs: 120_000,
    },
    { retries: 0 },
  );
}

/** A project with one real image on the timeline, rendered by Chromium. */
function projectWithImage(): Project {
  const base = createEmptyProject("Live vision project", {
    width: 160,
    height: 90,
    frameRate: 30,
  });
  return {
    ...base,
    mediaLibrary: {
      items: [
        {
          id: "solid-blue",
          name: "solid blue",
          type: "image",
          blob: null,
          fileHandle: null,
          thumbnailUrl: null,
          waveformData: null,
          metadata: {
            width: 160,
            height: 90,
            duration: 1,
            frameRate: 30,
            codec: "png",
            sampleRate: 0,
            channels: 0,
            fileSize: 0,
          },
        },
      ],
    },
    timeline: {
      ...base.timeline,
      duration: 1,
      tracks: [
        {
          id: "track",
          name: "Picture",
          type: "video",
          locked: false,
          hidden: false,
          muted: false,
          solo: false,
          transitions: [],
          clips: [
            {
              id: "clip",
              mediaId: "solid-blue",
              trackId: "track",
              startTime: 0,
              duration: 1,
              inPoint: 0,
              outPoint: 1,
              effects: [],
              audioEffects: [],
              transform: {
                position: { x: 0, y: 0 },
                scale: { x: 1, y: 1 },
                rotation: 0,
                opacity: 1,
                anchor: { x: 0.5, y: 0.5 },
              },
              volume: 1,
              keyframes: [],
            },
          ],
        },
      ],
    },
  } as Project;
}

interface DelegationOutcome {
  readonly agent: string;
  readonly ok: boolean;
  readonly toolCalls: number;
  readonly provider?: string;
  readonly model?: string;
  readonly error?: string;
  readonly stoppedReason?: string;
}

function outcomesOf(result: { data?: unknown }): DelegationOutcome[] {
  const data = result.data as { outcomes?: DelegationOutcome[] } | undefined;
  return data?.outcomes ?? [];
}

describe("live Monet orchestration", () => {
  it("runs two read-only specialists in parallel on different providers", async () => {
    const text = groqClient(GROQ_MODEL);
    const gateway = omniRouteClient(OMNI?.model ?? "");
    if (!text || !gateway || !OMNI) {
      blocked.push(
        !text
          ? "GROQ_API_KEY/GROQ_MODEL missing"
          : "OMNIROUTE_KEY/OMNIROUTE_MODEL missing",
      );
      return;
    }

    const base = createEmptyProject("Live delegation project", {
      width: 160,
      height: 90,
      frameRate: 30,
    });
    const project = {
      ...base,
      mediaLibrary: {
        items: [
          {
            id: "clip-1",
            name: "interview.mp4",
            type: "video",
            blob: null,
            fileHandle: null,
            thumbnailUrl: null,
            waveformData: null,
            metadata: {
              width: 1920,
              height: 1080,
              duration: 12,
              frameRate: 30,
              codec: "h264",
              sampleRate: 48_000,
              channels: 2,
              fileSize: 1_000_000,
            },
          },
        ],
      },
    } as Project;

    const host = new HeadlessHost(project, {
      llm: { client: text, provider: "openai" },
    });
    const endpoints: AgentEndpoint[] = [
      { providerId: "groq", model: GROQ_MODEL, client: text },
      { providerId: "omniroute", model: OMNI.model, client: gateway },
    ];
    host.resolveAgentClient = makeAgentModelResolver({
      endpoints,
      requirements: {
        scout: { capabilities: [], preferredProviders: ["groq"] },
        footage: { capabilities: [], preferredProviders: ["omniroute"] },
      },
    });

    const result = await executeTool(
      "delegate_tasks",
      {
        mode: "parallel",
        maxTokens: 8_000,
        tasks: [
          {
            agent: "scout",
            goal: "Call list_media and list_clips, then report exactly what the project contains: media names and ids, and clip count. Do not guess; use the tool results.",
          },
          {
            agent: "footage",
            goal: "Call list_media and list_clips, then report what footage is available in this project by name and duration. Do not guess; use the tool results.",
          },
        ],
      },
      host,
    );

    expect(result.ok, result.summary).toBe(true);
    const outcomes = outcomesOf(result);
    console.log("Live delegation:", JSON.stringify(outcomes, null, 2));
    expect(outcomes.map((outcome) => outcome.agent).sort()).toEqual(["footage", "scout"]);
    for (const outcome of outcomes) {
      expect(
        outcome.ok,
        `${outcome.agent} failed: ${outcome.error ?? outcome.stoppedReason ?? "unknown"}`,
      ).toBe(true);
      expect(outcome.toolCalls, `${outcome.agent} made no tool calls`).toBeGreaterThan(0);
      expect(outcome.model).toBeTruthy();
    }
    const providers = new Set(outcomes.map((outcome) => outcome.provider));
    expect(providers.size, `providers used: ${[...providers].join(", ")}`).toBe(2);
  });

  it("routes a tool-using specialist through OmniRoute", async () => {
    const client = omniRouteClient(OMNI?.model ?? "");
    if (!client || !OMNI) {
      blocked.push("OMNIROUTE_KEY/OMNIROUTE_MODEL missing");
      return;
    }

    const project = createEmptyProject("Live OmniRoute project", {
      width: 160,
      height: 90,
      frameRate: 30,
    });
    const host = new HeadlessHost(project, {
      llm: { client, provider: "openai" },
    });
    host.resolveAgentClient = makeAgentModelResolver({
      endpoints: [{ providerId: "omniroute", model: OMNI.model, client }],
      // This run is itself the probe for a gateway alias whose upstream model
      // can change, so record the capabilities the live suite just proved.
      verified: { [`omniroute/${OMNI.model}`]: ["text", "toolCalling"] },
    });

    const result = await executeTool(
      "delegate_tasks",
      {
        tasks: [
          {
            agent: "scout",
            goal: "You must call list_media and list_clips. Then report the project's media names and clip count from the tool results. Do not guess.",
          },
        ],
      },
      host,
    );

    expect(result.ok, result.summary).toBe(true);
    const outcomes = outcomesOf(result);
    console.log("Live OmniRoute delegation:", JSON.stringify(outcomes, null, 2));
    expect(outcomes).toHaveLength(1);
    expect(
      outcomes[0]?.ok,
      outcomes[0]?.error ?? outcomes[0]?.stoppedReason ?? "no outcome",
    ).toBe(true);
    expect(outcomes[0]?.provider).toBe("omniroute");
    expect(outcomes[0]?.model).toBe(OMNI.model);
    expect(outcomes[0]?.toolCalls, "the specialist made no tool calls").toBeGreaterThan(0);
  });

  it("lets the words specialist create a real text clip through OmniRoute", async () => {
    const client = omniRouteClient(OMNI?.model ?? "");
    if (!client || !OMNI) {
      blocked.push("OMNIROUTE_KEY/OMNIROUTE_MODEL missing");
      return;
    }

    const project = createEmptyProject("Live writer project", {
      width: 160,
      height: 90,
      frameRate: 30,
    });
    const host = new HeadlessHost(project, {
      llm: { client, provider: "openai" },
    });
    host.resolveAgentClient = makeAgentModelResolver({
      endpoints: [{ providerId: "omniroute", model: OMNI.model, client }],
      verified: { [`omniroute/${OMNI.model}`]: ["text", "toolCalling"] },
    });

    const result = await executeTool(
      "delegate_tasks",
      {
        tasks: [
          {
            agent: "words",
            goal: "Call create_text_clip exactly once with text \"LIVE SPECIALIST\", startTime 0, duration 2. Do not call any other editing tool. Then report the new text clip id.",
          },
        ],
      },
      host,
    );

    expect(result.ok, result.summary).toBe(true);
    const outcomes = outcomesOf(result);
    console.log("Live writer delegation:", JSON.stringify(outcomes, null, 2));
    expect(outcomes).toHaveLength(1);
    expect(
      outcomes[0]?.ok,
      outcomes[0]?.error ?? outcomes[0]?.stoppedReason ?? "no outcome",
    ).toBe(true);
    expect(outcomes[0]?.provider).toBe("omniroute");
    const textClips = host.getProject().textClips ?? [];
    expect(textClips.some((clip) => clip.text === "LIVE SPECIALIST")).toBe(true);
  });

  it("has the visual critic read a real Chromium-rendered frame through Groq", async () => {
    const client = groqClient(GROQ_VISION_MODEL);
    if (!client) {
      blocked.push("GROQ_API_KEY missing");
      return;
    }
    if (ffmpegAbsent || chromiumAbsent) {
      blocked.push(ffmpegAbsent ? "ffmpeg absent" : "Chromium absent");
      return;
    }

    const dir = await mkdtemp(path.join(tmpdir(), "kove-live-vision-"));
    const imagePath = path.join(dir, "solid-blue.png");
    const generated = spawnSync(
      ffmpeg,
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-f",
        "lavfi",
        "-i",
        "color=c=0x0000ff:s=160x90:d=1",
        "-frames:v",
        "1",
        imagePath,
      ],
      { encoding: "utf8" },
    );
    if (generated.status !== 0) {
      blocked.push(`ffmpeg fixture failed: ${generated.stderr?.slice(0, 200)}`);
      return;
    }

    const project = projectWithImage();
    const runner = createCompositorMirrorFrameRunner({
      referencePath: imagePath,
      getProject: () => project,
      mediaPaths: { "solid-blue": imagePath },
      ffmpegPath: ffmpeg,
      chromiumExecutablePath: process.env.CHROMIUM_EXECUTABLE_PATH,
    });
    let renders = 0;
    const host = new HeadlessHost(project, {
      llm: { client, provider: "openai" },
      timelineFrameRunner: async (request) => {
        renders++;
        return runner.renderTimelineFrame(request);
      },
    });
    host.resolveAgentClient = makeAgentModelResolver({
      endpoints: [{ providerId: "groq", model: GROQ_VISION_MODEL, client }],
    });

    try {
      const result = await executeTool(
        "delegate_tasks",
        {
          mode: "parallel",
          maxTokens: 16_000,
          tasks: [
            {
              agent: "perception",
              goal: "Call render_timeline_frame at time 0.2 seconds, look at the returned image, and state the dominant background colour. Answer with the plain colour name only (for example: blue, red, green).",
            },
          ],
        },
        host,
      );

      const outcomes = outcomesOf(result);
      console.log("Live perception:", JSON.stringify({ outcomes, renders }, null, 2));
      expect(outcomes).toHaveLength(1);
      expect(
        outcomes[0]?.ok,
        outcomes[0]?.error ?? outcomes[0]?.stoppedReason ?? "no outcome",
      ).toBe(true);
      expect(renders, "the critic never rendered a timeline frame").toBeGreaterThan(0);
      expect(outcomes[0]?.provider).toBe("groq");
      expect(outcomes[0]?.model).toBe(GROQ_VISION_MODEL);
      const digest = (result.data as { digest?: string } | undefined)?.digest ?? "";
      expect(digest.toLowerCase()).toContain("blue");
      console.log("Live perception:", { renders, digest });
    } finally {
      await runner.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
