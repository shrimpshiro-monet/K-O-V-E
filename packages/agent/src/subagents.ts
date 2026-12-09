/**
 * Subagents: scoped, context-isolated workers the director can fan out to.
 *
 * Why they exist at all — the same two reasons coding agents grew them:
 *
 * 1. **Context isolation.** Every tool result the director makes is appended to
 *    its own conversation forever. Surveying a timeline, reading every clip and
 *    probing the audio can bury the actual request in tens of thousands of
 *    tokens before any edit happens. A subagent does that work in a fresh
 *    conversation and returns a paragraph; only the paragraph lands in the
 *    parent's history.
 *
 * 2. **Specialization.** One model holding all ~330 tool schemas spends part of
 *    its attention deciding which of them not to use. A subagent is handed the
 *    six tools its job needs and a system prompt that says what "done" looks
 *    like, which is a much easier problem.
 *
 * Speed comes from both: less context per completion, and independent scouts
 * running at the same time instead of one after another.
 *
 * Each subagent is a real `runTurn` — same host, same undo transaction
 * discipline, same retry and budget machinery — with its own system prompt,
 * tool allowlist, message list and budget. It cannot see the parent's history
 * and the parent only sees what it reports back.
 */

import { runTurn, type StopReason } from "./loop";
import type { EditingHost } from "./host";
import type { LLMClient, LLMUsage } from "./llm";
import type { CapabilityKey } from "./providers/registry";

/** Turns a tool allowlist into provider-formatted tool defs. */
export type ToolFormatter = (names: readonly string[]) => unknown[];

/** Which model a specialist was assigned, and the client that talks to it. */
export interface SubagentModelBinding {
  readonly client: LLMClient;
  readonly formatTools: ToolFormatter;
  /** Reported in telemetry, e.g. "groq" / "openai/gpt-oss-120b". */
  readonly provider?: string;
  readonly model?: string;
}

export interface SubagentSpec {
  /** Stable id the orchestrator passes in `delegate_tasks`. */
  readonly name: string;
  /** Human label for logs and digests. */
  readonly title: string;
  /** What this worker is for — read by whoever delegates. */
  readonly description: string;
  /** Role prompt. This is the whole point of a subagent. */
  readonly system: string;
  /** Tool allowlist. Anything not listed is unreachable from the subagent. */
  readonly tools: readonly string[];
  /**
   * Capabilities this specialist cannot work without. The router must not
   * assign it a model lacking any of these; "vision" here is what stops a
   * rendered-frame critic being handed a text-only model.
   */
  readonly requires?: readonly CapabilityKey[];
  /**
   * True when the subagent only reads. Read-only subagents are safe to run
   * alongside each other, so they are the ones that actually go parallel.
   */
  readonly readOnly?: boolean;
  readonly limits?: {
    readonly maxSteps?: number;
    readonly maxToolCalls?: number;
    readonly maxTokens?: number;
  };
}

export interface SubagentTask {
  /** A registered subagent name. */
  readonly agent: string;
  /** What to accomplish. Self-contained: the subagent sees nothing else. */
  readonly goal: string;
}

export type SubagentStopReason =
  | StopReason
  | "unknown_agent"
  | "no_tools"
  | "no_llm"
  | "error";

export interface SubagentOutcome {
  readonly agent: string;
  readonly goal: string;
  readonly ok: boolean;
  /** The subagent's final answer. Truncated before it reaches the parent. */
  readonly text: string;
  readonly toolCalls: number;
  readonly stoppedReason: SubagentStopReason;
  readonly usage: LLMUsage;
  /** Which provider/model actually ran this task (routing telemetry). */
  readonly provider?: string;
  readonly model?: string;
  readonly latencyMs?: number;
  readonly error?: string;
}

export interface RunSubagentsOptions {
  readonly host: EditingHost;
  /** Fallback client when no per-agent binding is resolved. */
  readonly llm: LLMClient;
  /** `toAnthropicTools` or `toOpenAITools`, depending on the provider. */
  readonly formatTools: ToolFormatter;
  /**
   * Resolve a provider/model for one specialist. Return undefined to use the
   * shared client only when no capability registry exists. Callers that route
   * by capability must return a binding whose model satisfies `spec.requires`,
   * or throw with the reason — a throw fails that task explicitly instead of
   * running a vision specialist on a text model.
   */
  readonly resolveModel?: (spec: SubagentSpec) => SubagentModelBinding | undefined;
  readonly specs: readonly SubagentSpec[];
  readonly tasks: readonly SubagentTask[];
  /**
   * "auto" (default) parallelizes only when every task is read-only, because
   * two writers holding transactions on one timeline is how you get torn edits.
   */
  readonly mode?: "auto" | "parallel" | "serial";
  /** Max tasks in flight at once. Default 4. */
  readonly maxConcurrency?: number;
  /** Total token ceiling shared across every subagent in this fan-out. */
  readonly budget?: { readonly maxTokens?: number };
  readonly onOutcome?: (outcome: SubagentOutcome) => void;
}

const ZERO_USAGE: LLMUsage = { inputTokens: 0, outputTokens: 0 };

const DEFAULT_LIMITS = { maxSteps: 6, maxToolCalls: 16 };

/** Hard cap on how much of a subagent's answer reaches the parent's context. */
const DIGEST_TEXT_LIMIT = 1200;

const truncate = (text: string, limit: number): string => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= limit ? flat : `${flat.slice(0, limit - 1)}…`;
};

/**
 * Runs every task and returns one outcome per task, in the order asked.
 *
 * A task that names an unknown agent (or one whose tools are all missing)
 * fails as its own outcome rather than aborting the fan-out: one bad delegation
 * should cost one scout, not the whole request.
 */
export async function runSubagents(
  options: RunSubagentsOptions,
): Promise<SubagentOutcome[]> {
  const { host, llm, formatTools, specs, tasks, budget, onOutcome } = options;

  const byName = new Map(specs.map((spec) => [spec.name, spec]));

  const fail = (
    task: SubagentTask,
    stoppedReason: SubagentStopReason,
    error: string,
  ): SubagentOutcome => ({
    agent: task.agent,
    goal: task.goal,
    ok: false,
    text: "",
    toolCalls: 0,
    stoppedReason,
    usage: ZERO_USAGE,
    error,
  });

  // Shared ceiling: split evenly so a chatty scout cannot starve the rest.
  const total = budget?.maxTokens;
  const share =
    total !== undefined && tasks.length > 0
      ? Math.max(1, Math.floor(total / tasks.length))
      : undefined;

  const runOne = async (task: SubagentTask): Promise<SubagentOutcome> => {
    const spec = byName.get(task.agent);
    if (!spec) {
      const known = specs.map((entry) => entry.name).join(", ");
      return fail(task, "unknown_agent", `No subagent named "${task.agent}". Available: ${known}`);
    }

    let binding: SubagentModelBinding | undefined;
    try {
      binding = options.resolveModel?.(spec);
    } catch (error) {
      return fail(task, "no_llm", message(error));
    }
    // A host with a provider registry must prove a model can do the job. Only
    // hosts without one inherit the shared client (documented in host.ts).
    if (options.resolveModel && !binding && spec.requires?.length) {
      return fail(
        task,
        "no_llm",
        `No model could be assigned to "${spec.name}" (needs ${spec.requires.join(" + ")}).`,
      );
    }
    const client = binding?.client ?? llm;
    const formatToolsForAgent = binding?.formatTools ?? formatTools;

    let toolDefs: unknown[];
    try {
      toolDefs = formatToolsForAgent(spec.tools);
    } catch (error) {
      return fail(task, "no_tools", `Could not resolve tools: ${message(error)}`);
    }
    if (toolDefs.length === 0) {
      return fail(task, "no_tools", `Subagent "${spec.name}" has no usable tools.`);
    }

    const startedAt = Date.now();
    let turnError: string | undefined;
    try {
      const result = await runTurn({
        host,
        llm: client,
        tools: toolDefs,
        system: spec.system,
        // The subagent's entire world: no parent history, no sibling traffic.
        messages: [{ role: "user", content: task.goal }],
        limits: {
          maxSteps: spec.limits?.maxSteps ?? DEFAULT_LIMITS.maxSteps,
          maxToolCalls: spec.limits?.maxToolCalls ?? DEFAULT_LIMITS.maxToolCalls,
          ...(spec.limits?.maxTokens ?? share
            ? { maxTokens: spec.limits?.maxTokens ?? share }
            : {}),
        },
        turnLabel: `subagent:${spec.name}`,
        onEvent: (event) => {
          if (event.type === "error") turnError = event.error.message;
        },
      });

      const outcome: SubagentOutcome = {
        agent: spec.name,
        goal: task.goal,
        ok: result.stoppedReason === "end_turn",
        text: truncate(result.text, DIGEST_TEXT_LIMIT),
        toolCalls: result.toolCalls,
        stoppedReason: result.stoppedReason,
        usage: result.usage,
        latencyMs: Date.now() - startedAt,
        ...(result.stoppedReason !== "end_turn" && turnError ? { error: turnError } : {}),
        ...(binding?.provider ? { provider: binding.provider } : {}),
        ...(binding?.model ? { model: binding.model } : {}),
      };
      onOutcome?.(outcome);
      return outcome;
    } catch (error) {
      const latencyMs = Date.now() - startedAt;
      const outcome = fail(task, "error", message(error));
      return {
        ...outcome,
        latencyMs,
        ...(binding?.provider ? { provider: binding.provider } : {}),
        ...(binding?.model ? { model: binding.model } : {}),
      };
    }
  };

  const anyWriter = tasks.some((task) => byName.get(task.agent)?.readOnly !== true);
  const parallel =
    options.mode === "parallel" ||
    (options.mode !== "serial" && !anyWriter && tasks.length > 1);

  if (!parallel) {
    const results: SubagentOutcome[] = [];
    for (const task of tasks) results.push(await runOne(task));
    return results;
  }

  // Bounded pool: a fan-out must not open one provider request per task.
  const limit = Math.max(1, Math.min(options.maxConcurrency ?? 4, tasks.length));
  const results = new Array<SubagentOutcome>(tasks.length);
  let next = 0;
  const workers = Array.from({ length: limit }, async () => {
    for (;;) {
      const index = next++;
      if (index >= tasks.length) return;
      results[index] = await runOne(tasks[index]!);
    }
  });
  await Promise.all(workers);
  return results;
}

const message = (error: unknown): string => {
  if (error instanceof Error) return error.message || error.name || "unknown error";
  const text = String(error);
  return text && text !== "[object Object]" ? text : JSON.stringify(error) ?? "unknown error";
};

/**
 * Collapses outcomes into the few hundred tokens the parent actually sees.
 *
 * This is the context-isolation payoff: N subagents may have made dozens of
 * tool calls and read thousands of tokens each, and the parent's history grows
 * by this string — not by any of it.
 */
export function formatSubagentDigest(outcomes: readonly SubagentOutcome[]): string {
  if (outcomes.length === 0) return "No subagent tasks ran.";

  const lines = outcomes.map((outcome, index) => {
    const status = outcome.ok ? "ok" : `FAILED (${outcome.stoppedReason})`;
    const ranBy =
      outcome.provider || outcome.model
        ? ` · ${[outcome.provider, outcome.model].filter(Boolean).join(":")}`
        : "";
    const head = `${index + 1}. [${outcome.agent}] ${status}${ranBy} · ${outcome.toolCalls} tool call(s)`;
    const body = outcome.ok
      ? outcome.text || "(no report)"
      : (outcome.error ?? outcome.text ?? "unknown error");
    // Truncated here as well as at the source: this string is what actually
    // enters the parent's history, so the ceiling belongs to the thing that
    // writes it rather than to whoever happened to build the outcome.
    return `${head}\n   ${truncate(body, DIGEST_TEXT_LIMIT)}`;
  });

  const failures = outcomes.filter((outcome) => !outcome.ok).length;
  const toolCalls = outcomes.reduce((sum, outcome) => sum + outcome.toolCalls, 0);
  const usage = outcomes.reduce<LLMUsage>(
    (sum, outcome) => ({
      inputTokens: sum.inputTokens + outcome.usage.inputTokens,
      outputTokens: sum.outputTokens + outcome.usage.outputTokens,
    }),
    ZERO_USAGE,
  );

  return [
    `${outcomes.length} subagent task(s): ${outcomes.length - failures} ok, ${failures} failed · ${toolCalls} tool call(s) · ${usage.inputTokens + usage.outputTokens} tokens.`,
    "",
    ...lines,
  ].join("\n");
}

/** One-line-per-agent catalogue for prompts and tool descriptions. */
export function describeSubagents(specs: readonly SubagentSpec[]): string {
  return specs
    .map((spec) => {
      const caps = spec.requires?.length ? `, needs ${spec.requires.join("+")}` : "";
      const access = spec.readOnly === true ? "read-only" : "can edit";
      return `- ${spec.name} (${access}${caps}): ${spec.description}`;
    })
    .join("\n");
}
