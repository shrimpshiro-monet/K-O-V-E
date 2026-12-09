import { afterAll, describe, expect, it } from "vitest";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  parseJsonObject,
  probeProvider,
  providerChat,
  type ProviderProbeConfig,
  type ProviderProbeReport,
} from "../diagnostics";
import type { CapabilityKey, ProviderId } from "../registry";
import {
  loadGroqConfig,
  loadNvidiaNimConfig,
  loadOmniRouteConfig,
  loadWorkersAIConfig,
} from "../dev-vars";

/**
 * LIVE PROVIDER SUITE — real requests, real credentials, no mocks.
 *
 * Run: `pnpm test:live:providers`
 * Strict: `KOVE_LIVE_STRICT=1 pnpm test:live:providers` (fails unless every
 * first-class provider was configured and passed).
 *
 * What each target proves:
 * - authentication + connectivity (a real completion),
 * - text completion,
 * - a real tool-call round trip (tool call returned, result sent back, model
 *   answered from it),
 * - structured output validated against a schema,
 * - genuine image bytes for models declared vision-capable, with a correct
 *   answer about known pixel content,
 * - error handling for a real failed request.
 *
 * A provider without credentials is reported NOT CONFIGURED — never passed.
 */

interface LiveTarget {
  readonly providerId: ProviderId;
  readonly label: string;
  readonly model: string;
  readonly config: ProviderProbeConfig | null;
  readonly blockedReason?: string;
}

interface LiveResult {
  readonly providerId: ProviderId;
  readonly model: string;
  readonly status: "PASS" | "FAIL" | "BLOCKED" | "NOT CONFIGURED";
  readonly verified: readonly CapabilityKey[];
  readonly roundTrip: "PASS" | "FAIL" | "SKIPPED";
  readonly latencyMs: number;
  readonly detail?: string;
}

const CF = loadWorkersAIConfig();
const NVIDIA = loadNvidiaNimConfig();
const GROQ = loadGroqConfig();
const OMNI = loadOmniRouteConfig();

const groqModels = (process.env.GROQ_MODELS ?? "openai/gpt-oss-120b,qwen/qwen3.8-27b")
  .split(",")
  .map((entry) => entry.trim())
  .filter(Boolean);

const targets: LiveTarget[] = [
  {
    providerId: "cloudflare",
    label: "Cloudflare Workers AI",
    model: CF?.model ?? "@cf/google/gemma-4-26b-a4b-it",
    config: CF
      ? {
          providerId: "cloudflare",
          model: CF.model,
          apiKey: CF.apiToken,
          baseUrl: CF.accountId,
          timeoutMs: 90_000,
        }
      : null,
    ...(CF ? {} : { blockedReason: "CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN missing" }),
  },
  {
    providerId: "nvidia-nim",
    label: "NVIDIA NIM",
    model: NVIDIA?.model ?? "nvidia/nemotron-3.5-super-vl-120b-a12b",
    config: NVIDIA
      ? {
          providerId: "nvidia-nim",
          model: NVIDIA.model,
          apiKey: NVIDIA.apiKey,
          baseUrl: NVIDIA.baseUrl,
          timeoutMs: 90_000,
        }
      : null,
    ...(NVIDIA ? {} : { blockedReason: "NVIDIA_NIM_API_KEY missing" }),
  },
  ...groqModels.map(
    (model): LiveTarget => ({
      providerId: "groq",
      label: "Groq",
      model,
      config: GROQ
        ? {
            providerId: "groq",
            model,
            apiKey: GROQ.apiKey,
            baseUrl: GROQ.baseUrl,
            timeoutMs: 60_000,
          }
        : null,
      ...(GROQ ? {} : { blockedReason: "GROQ_API_KEY missing" }),
    }),
  ),
  {
    providerId: "omniroute",
    label: "OmniRoute gateway",
    model: OMNI?.model ?? "auto/coding",
    config: OMNI
      ? {
          providerId: "omniroute",
          model: OMNI.model,
          apiKey: OMNI.apiKey,
          baseUrl: OMNI.baseUrl,
          timeoutMs: 30_000,
        }
      : null,
    ...(OMNI ? {} : { blockedReason: "OMNIROUTE_KEY + OMNIROUTE_MODEL missing" }),
  },
];

const results: LiveResult[] = [];

/**
 * Real round trip: model calls a tool, the result is sent back, and the model
 * must answer from that result. Proves the provider accepts the full message
 * sequence, not just that it emits a tool call.
 */
async function toolRoundTrip(
  config: ProviderProbeConfig,
): Promise<{ status: "PASS" | "FAIL"; detail: string }> {
  // A second attempt only when the model's answer ignored the result: CF's
  // Gemma occasionally returns an empty second turn at temperature 0.
  let last: { status: "PASS" | "FAIL"; detail: string } = {
    status: "FAIL",
    detail: "not attempted",
  };
  for (let attempt = 1; attempt <= 2; attempt++) {
    last = await toolRoundTripOnce(config);
    if (last.status === "PASS") {
      return attempt === 1 ? last : { ...last, detail: `${last.detail} (attempt ${attempt})` };
    }
  }
  return last;
}

async function toolRoundTripOnce(
  config: ProviderProbeConfig,
): Promise<{ status: "PASS" | "FAIL"; detail: string }> {
  const tools = [
    {
      type: "function",
      function: {
        name: "read_marker",
        description: "Read a marker value from the project.",
        parameters: {
          type: "object",
          properties: { name: { type: "string" } },
          required: ["name"],
          additionalProperties: false,
        },
      },
    },
  ];
  const first = await providerChat(config, {
    model: config.model,
    messages: [{ role: "user", content: "Call read_marker with name=colour. Do not answer yet." }],
    tools,
    tool_choice: "auto",
    max_completion_tokens: 300,
    temperature: 0,
  });
  if (first.networkError) return { status: "FAIL", detail: first.networkError };
  if (first.status < 200 || first.status >= 300) {
    return { status: "FAIL", detail: `tool request HTTP ${first.status}: ${first.text.slice(0, 160)}` };
  }
  const call = (
    (first.body as {
      choices?: Array<{
        message?: {
          tool_calls?: Array<{
            id?: string;
            function?: { name?: string; arguments?: string };
          }>;
        };
      }>;
    })?.choices?.[0]?.message?.tool_calls ?? []
  ).find((entry) => entry.function?.name === "read_marker");
  if (!call) return { status: "FAIL", detail: "model did not call read_marker" };
  const args = parseJsonObject(call.function?.arguments ?? "");
  if (!args) return { status: "FAIL", detail: "tool arguments were not JSON" };

  const second = await providerChat(config, {
    model: config.model,
    messages: [
      { role: "user", content: "Call read_marker with name=colour. Do not answer yet." },
      {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: call.id ?? "round-trip-1",
            type: "function",
            function: { name: "read_marker", arguments: JSON.stringify(args) },
          },
        ],
      },
      {
        role: "tool",
        tool_call_id: call.id ?? "round-trip-1",
        content: '{"value":"kove-tool-ok"}',
      },
      {
        role: "user",
        content: "Reply with exactly the value the marker returned, nothing else.",
      },
    ],
    tools,
    tool_choice: "none",
    max_completion_tokens: 300,
    temperature: 0,
  });
  if (second.networkError) return { status: "FAIL", detail: second.networkError };
  if (second.status < 200 || second.status >= 300) {
    return { status: "FAIL", detail: `round trip HTTP ${second.status}: ${second.text.slice(0, 160)}` };
  }
  const message = (second.body as {
    choices?: Array<{ message?: { content?: unknown; reasoning_content?: unknown } }>;
  })?.choices?.[0]?.message;
  const text = [message?.content, message?.reasoning_content]
    .filter((entry): entry is string => typeof entry === "string")
    .join("\n");
  if (!text.toLowerCase().includes("kove-tool-ok")) {
    return { status: "FAIL", detail: `model ignored the tool result: "${text.slice(0, 120)}"` };
  }
  return { status: "PASS", detail: "tool result returned to the model and used" };
}

const matrix: string[] = [];

afterAll(() => {
  matrix.push(
    "",
    "LIVE PROVIDER MATRIX",
    "provider            model                                        status         round-trip  verified                        latency",
  );
  for (const result of results) {
    matrix.push(
      [
        result.providerId.padEnd(18),
        result.model.padEnd(44),
        result.status.padEnd(14),
        result.roundTrip.padEnd(11),
        (result.verified.join("+") || "-").padEnd(31),
        `${result.latencyMs}ms`,
      ].join(" "),
    );
    if (result.detail) matrix.push(`  ↳ ${result.detail}`);
  }
  console.log(`\n${matrix.join("\n")}\n`);

  const reportPath =
    process.env.KOVE_LIVE_REPORT ?? resolve(process.cwd(), "../../live-provider-report.json");
  try {
    writeFileSync(
      reportPath,
      JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2),
    );
  } catch {
    // A report file is evidence, not a requirement for the run to count.
  }

  const strict = process.env.KOVE_LIVE_STRICT === "1";
  const failing = results.filter((result) => result.status !== "PASS");
  if (strict && failing.length > 0) {
    throw new Error(
      `Strict live run failed: ${failing
        .map((result) => `${result.providerId}/${result.model}=${result.status}`)
        .join(", ")}`,
    );
  }
});

describe("live providers", () => {
  for (const target of targets) {
    it(`${target.label} · ${target.model}`, async () => {
      if (!target.config) {
        results.push({
          providerId: target.providerId,
          model: target.model,
          status: "NOT CONFIGURED",
          verified: [],
          roundTrip: "SKIPPED",
          latencyMs: 0,
          detail: target.blockedReason,
        });
        return;
      }

      let report: ProviderProbeReport;
      try {
        report = await probeProvider(target.config);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        results.push({
          providerId: target.providerId,
          model: target.model,
          status: "FAIL",
          verified: [],
          roundTrip: "SKIPPED",
          latencyMs: 0,
          detail,
        });
        throw error;
      }

      const roundTrip =
        report.status === "PASS"
          ? await toolRoundTrip(target.config)
          : { status: "SKIPPED" as const, detail: "probe failed" };

      // A request that never reached the endpoint proves nothing about the
      // provider, so it is reported BLOCKED rather than passed or failed.
      const unreachable = /fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|getaddrinfo|request exceeded/i;
      const unreachableFailure =
        report.status === "FAIL" && unreachable.test(report.text.detail);

      const status =
        report.status === "PASS" && roundTrip.status === "PASS"
          ? "PASS"
          : report.status === "BLOCKED" || unreachableFailure
            ? "BLOCKED"
            : "FAIL";

      results.push({
        providerId: target.providerId,
        model: target.model,
        status,
        verified: report.verified,
        roundTrip: roundTrip.status,
        latencyMs: report.totalLatencyMs,
        ...(report.detail || roundTrip.detail ? { detail: report.detail ?? roundTrip.detail } : {}),
      });

      if (status === "BLOCKED") return; // reported, never treated as a pass
      expect(report.status, report.detail).toBe("PASS");
      expect(roundTrip.status, roundTrip.detail).toBe("PASS");
    });
  }
});
