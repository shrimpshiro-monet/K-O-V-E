/**
 * Hierarchical Creative Intelligence — minimal POC orchestrator.
 *
 * Orchestrates a Director-led editing turn where Monet delegates specialist
 * work via delegate_tasks, evaluates findings, applies accepted corrections,
 * and verifies through rendered frames.
 *
 * Reuses: delegate_tasks, runSubagents(), existing specialist allowlists,
 * EditingHost, transaction handling, rendering infrastructure.
 *
 * Does NOT rewrite: runTurn(), loop.ts, the rendering engine, editing tools.
 */

import type { EditingHost } from "@kove-advanced/agent/host";
import type { LLMClient, LLMResponse, LLMTurnInput, LoopMessage, LoopToolResult, LlmProviderName } from "@kove-advanced/agent/llm";
import type { Project } from "@kove-advanced/core/types/project";
import { buildSystemPrompt } from "@kove-advanced/agent/system-prompt";
import { buildHierarchicalDirectorPrompt } from "@kove-advanced/agent/director/hierarchical";
import { selectToolsForPrompt } from "@kove-advanced/agent/tool-router";
import { toOpenAITools, toAnthropicTools } from "@kove-advanced/agent/registry";
import { runTurn } from "@kove-advanced/agent/loop";
import { HeadlessHost } from "@kove-advanced/agent/headless-host";
import { executeTool } from "@kove-advanced/agent/executor";
import { createCompositorMirrorFrameRunner } from "./mirror-frame-runner";
import { makeNodeLLMClient } from "./node-llm";

/** One delegation event captured for evidence. */
export interface DelegationRecord {
  readonly step: number;
  readonly tasks: Array<{ readonly agent: string; readonly goal: string }>;
  readonly outcomes: Array<{
    readonly agent: string;
    readonly ok: boolean;
    readonly text: string;
    readonly toolCalls: number;
    readonly stoppedReason: string;
    readonly tokens: number;
  }>;
}

/** One targeted revision captured for evidence. */
export interface RevisionRecord {
  readonly step: number;
  readonly tool: string;
  readonly input: Record<string, unknown>;
  readonly result: LoopToolResult | null;
  readonly accepted: boolean;
}

/** One before/after frame pair captured for evidence. */
export interface FrameRecord {
  readonly timestamp: number;
  readonly beforeDataUrl?: string;
  readonly afterDataUrl?: string;
  readonly pixelDiff: number;
}

export interface HierarchicalTurnResult {
  readonly project: Project;
  readonly stoppedReason: string;
  readonly toolCalls: number;
  readonly delegations: DelegationRecord[];
  readonly revisions: RevisionRecord[];
  readonly frames: FrameRecord[];
  readonly assessment: string;
  readonly usage: { readonly inputTokens: number; readonly outputTokens: number };
  readonly projectBeforeJson: string;
  readonly projectAfterJson: string;
  readonly llmCalls: Array<{
    readonly step: number;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly error: string | null;
  }>;
  readonly contextBreakdown: {
    readonly systemPromptChars: number;
    readonly toolSchemasChars: number;
    readonly userPromptChars: number;
    readonly step1HistoryChars: number;
    readonly step1InputTokens: number;
    readonly step2InputTokens: number;
  };
}

/** Extract text content from a LoopMessage for context size measurement. */
function messageText(message: LoopMessage): string {
  if (message.role === "assistant") return message.content ?? "";
  if (message.role === "tool") {
    return message.results
      .map((r) =>
        typeof r.content === "string" ? r.content : JSON.stringify(r.content)
      )
      .join("\n");
  }
  return typeof message.content === "string"
    ? message.content
    : JSON.stringify(message.content);
}

/** Wraps an LLM client to capture every request/response for evidence. */
class CapturingLLMClient implements LLMClient {
  readonly calls: Array<{
    readonly input: unknown;
    readonly response: LLMResponse | null;
    readonly error: string | null;
    readonly inputTokens: number;
    readonly outputTokens: number;
  }> = [];

  constructor(private readonly inner: LLMClient) {}

  async complete(input: LLMTurnInput): Promise<LLMResponse> {
    try {
      const response = await this.inner.complete(input);
      this.calls.push({
        input,
        response,
        error: null,
        inputTokens: response.usage?.inputTokens ?? 0,
        outputTokens: response.usage?.outputTokens ?? 0,
      });
      return response;
    } catch (error) {
      this.calls.push({
        input,
        response: null,
        error: error instanceof Error ? error.message : String(error),
        inputTokens: 0,
        outputTokens: 0,
      });
      throw error;
    }
  }
}

/** Render one frame at a timestamp and return the dataUrl. */
async function renderFrame(
  host: EditingHost,
  time: number,
  maxDimension = 512
): Promise<{ ok: boolean; dataUrl?: string; error?: string }> {
  const result = await executeTool(
    "render_timeline_frame",
    { time, maxDimension, format: "jpeg" },
    host
  );
  if (!result.ok) {
    return { ok: false, error: JSON.stringify(result.error) };
  }
  return { ok: true, dataUrl: result.image?.dataUrl ?? undefined };
}

/** Compute mean absolute difference between two PNG dataUrls. */
async function pixelDiff(beforeUrl: string, afterUrl: string): Promise<number> {
  const { spawnSync } = await import("node:child_process");
  const decode = (dataUrl: string): Buffer => {
    const base64 = dataUrl.split(",")[1] ?? "";
    const bytes = Buffer.from(base64, "base64");
    const r = spawnSync(
      "ffmpeg",
      ["-v", "error", "-i", "pipe:0", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
      { input: bytes, maxBuffer: 256 * 1024 * 1024 }
    );
    if (r.status !== 0) throw new Error(String(r.stderr));
    return r.stdout;
  };
  const [a, b] = await Promise.all([decode(beforeUrl), decode(afterUrl)]);
  const len = Math.min(a.length, b.length);
  let sum = 0;
  for (let i = 0; i < len; i++) sum += Math.abs(a[i]! - b[i]!);
  return sum / len;
}

/**
 * Run one hierarchical editing turn: Director delegates to specialists,
 * integrates findings, applies accepted corrections, and verifies.
 */
export async function runHierarchicalTurn(
  opts: {
    project: Project;
    prompt: string;
    provider: "groq" | "anthropic" | "openai" | "cloudflare" | "omni" | "auto";
    model: string;
    apiKey: string;
    llm?: LLMClient;
    limits?: { maxSteps?: number; maxToolCalls?: number; maxTokens?: number };
    maxTools?: number;
    mirror?: {
      referencePath: string;
      mediaPaths?: Readonly<Record<string, string>>;
      chromiumExecutablePath?: string;
    };
  }
): Promise<HierarchicalTurnResult> {
  const { project, prompt, provider, model, apiKey, llm: userLlm, limits, maxTools = 25, mirror } = opts;

  // ---- Capture project state before ----
  const projectBeforeJson = JSON.stringify(project);

  // ---- Build LLM client with capture ----
  const inner =
    userLlm ??
    makeNodeLLMClient({
      provider,
      model,
      apiKey,
      maxTokens: limits?.maxTokens,
    });
  const llm = new CapturingLLMClient(inner);

  // ---- Build host with mirror for rendering ----
  let hostRef: HeadlessHost | undefined;
  const runner = mirror
    ? createCompositorMirrorFrameRunner({
        ...mirror,
        getProject: () => hostRef!.getProject(),
      })
    : undefined;
  const host: HeadlessHost = new HeadlessHost(project, {
    timelineFrameRunner: runner?.renderTimelineFrame,
    llm: { client: inner, provider: provider as LlmProviderName },
  });
  hostRef = host;

  // ---- Render before frames at key timestamps ----
  const beforeTimestamps = [0.8, 3.0, 5.2, 7.5];
  const beforeFrames: { [key: number]: string } = {};
  if (runner) {
    for (const t of beforeTimestamps) {
      const frame = await renderFrame(host, t);
      if (frame.ok && frame.dataUrl) beforeFrames[t] = frame.dataUrl;
    }
  }

  // ---- Select tools ----
  // Director delegates frame inspection to perception subagent, so it does
  // not need render_timeline_frame directly. This keeps base64 image data
  // out of the Director's conversation history.
  // delegate_tasks is always included so the Director can delegate specialist
  // work regardless of maxTools cap.
  const directorExcludedTools = new Set(["render_timeline_frame"]);
  let selectedToolNames = selectToolsForPrompt(prompt, { maxTools }).filter(
    (name) => !directorExcludedTools.has(name),
  );
  if (!selectedToolNames.includes("delegate_tasks")) {
    selectedToolNames = [...selectedToolNames, "delegate_tasks"];
  }
  const tools =
    provider === "anthropic"
      ? toAnthropicTools(selectedToolNames)
      : toOpenAITools(selectedToolNames);

  // ---- Build Director system prompt with delegation ----
  const basePrompt = buildSystemPrompt(host, selectedToolNames);
  const system = buildHierarchicalDirectorPrompt(basePrompt);
  const systemPromptChars = system.length;
  const toolSchemasChars = JSON.stringify(tools).length;
  const userPromptChars = prompt.length;

  // ---- Run the Director turn ----
  const result = await runTurn({
    host,
    llm,
    tools,
    system,
    messages: [{ role: "user", content: prompt }],
    limits,
    turnLabel: "Hierarchical edit",
  });

  // ---- Extract evidence from messages ----
  const delegations: DelegationRecord[] = [];
  const revisions: RevisionRecord[] = [];
  const frameTimes: number[] = [];

  let step = 0;
  for (const message of result.messages) {
    step++;
    if (message.role === "assistant") {
      for (const use of message.toolUses) {
        if (use.name === "delegate_tasks") {
          delegations.push({
            step,
            tasks: Array.isArray(use.input?.tasks)
              ? use.input.tasks.map((t: any) => ({ agent: t.agent, goal: t.goal }))
              : [],
            outcomes: [],
          });
        }
        if (
          [
            "update_text_clip",
            "set_clip_speed",
            "add_transition",
            "trim_clip",
            "move_clip",
          ].includes(use.name)
        ) {
          revisions.push({
            step,
            tool: use.name,
            input: use.input ?? {},
            result: null,
            accepted: true,
          });
        }
        if (use.name === "render_timeline_frame") {
          frameTimes.push(Number(use.input?.time) || 0);
        }
      }
    }
    if (message.role === "tool") {
      // Match delegate_tasks results to delegation records
      for (const r of message.results) {
        const content =
          typeof r.content === "string" ? r.content : JSON.stringify(r.content);
        const lastDelegation = delegations[delegations.length - 1];
        if (lastDelegation && lastDelegation.outcomes.length === 0) {
          lastDelegation.outcomes.push({
            agent: "subagent",
            ok: r.isError === false,
            text: content,
            toolCalls: 0,
            stoppedReason: "end_turn",
            tokens: 0,
          });
        }
      }
    }
  }

  // ---- Fill in revision results from tool result messages ----
  let revIndex = 0;
  for (const message of result.messages) {
    if (message.role === "tool") {
      for (const r of message.results) {
        if (revIndex < revisions.length && revisions[revIndex].result === null) {
          const revision = revisions[revIndex];
          revisions[revIndex] = {
            ...revision,
            result: r,
            accepted: r.isError === false,
          };
          revIndex++;
        }
      }
    }
  }

  // ---- Render after frames at same timestamps ----
  const afterFrames: { [key: number]: string } = {};
  if (runner) {
    for (const t of beforeTimestamps) {
      const frame = await renderFrame(host, t);
      if (frame.ok && frame.dataUrl) afterFrames[t] = frame.dataUrl;
    }
  }

  // ---- Compute pixel diffs ----
  const frames: FrameRecord[] = [];
  for (const t of beforeTimestamps) {
    const before = beforeFrames[t];
    const after = afterFrames[t];
    let diff = 0;
    if (before && after) {
      try {
        diff = await pixelDiff(before, after);
      } catch {
        diff = -1; // decode failed
      }
    }
    frames.push({ timestamp: t, beforeDataUrl: before, afterDataUrl: after, pixelDiff: diff });
  }

  // ---- Capture project state after ----
  const projectAfterJson = JSON.stringify(host.getProject());

  // Extract per-call input tokens from captured LLM calls
  const step1InputTokens = llm.calls.length > 0 ? llm.calls[0].inputTokens : 0;
  const step2InputTokens = llm.calls.length > 1 ? llm.calls[1].inputTokens : 0;

  // Estimate step 1 history chars (assistant message + tool result)
  let step1HistoryChars = 0;
  for (const message of result.messages.slice(0, 2)) {
    step1HistoryChars += messageText(message).length;
  }

  // ---- Build final assessment ----
  const assistantMessages = result.messages.filter(
    (m): m is Extract<LoopMessage, { role: "assistant" }> => m.role === "assistant"
  );
  const lastAssistantText =
    assistantMessages.length > 0
      ? assistantMessages[assistantMessages.length - 1].content
      : "";

  return {
    project: host.getProject(),
    stoppedReason: result.stoppedReason,
    toolCalls: result.toolCalls,
    delegations,
    revisions,
    frames,
    assessment: lastAssistantText,
    usage: result.usage,
    projectBeforeJson,
    projectAfterJson,
    llmCalls: llm.calls.map((c, index) => ({
      step: index + 1,
      inputTokens: c.inputTokens,
      outputTokens: c.outputTokens,
      error: c.error,
    })),
    contextBreakdown: {
      systemPromptChars,
      toolSchemasChars,
      userPromptChars,
      step1HistoryChars,
      step1InputTokens,
      step2InputTokens,
    },
  };
}
