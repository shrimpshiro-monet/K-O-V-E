import {
  CAPABILITY_KEYS,
  getProvider,
  type CapabilityKey,
  type ProviderId,
} from "./registry";

/**
 * Real provider diagnostics: connection, capabilities, and error handling.
 *
 * Every check sends an actual request to the configured model. Nothing here
 * infers a capability from the provider's catalogue, and a check that cannot
 * run reports itself as skipped — it never counts as a pass.
 *
 * Used by the settings UI ("test provider") and by the live test suite, so
 * the two can never drift into different definitions of "working".
 */

/** 48×48 probe image: blue left half, yellow right half, red circle centre. */
export const PROBE_IMAGE_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAIAAADYYG7QAAAAeklEQVR4nO3Ouw3AIBAEUWLHFOH+6yF2B85JnYB375D80YymgFcKSdW9JT/blhwQIECAAAEC9D7QUevoB0ATTcyUAt1qAqY4SNS4piDI0lgmQIAAAfooyDWJmhRIN+maLEgxWZoFoLnJ1awBXQ8IAAECBAgQoD+DaFgHu6S4ZuZXbrEAAAAASUVORK5CYII=";

export type ProbeStatus = "PASS" | "FAIL" | "SKIPPED";

export interface ProbeCheck {
  readonly status: ProbeStatus;
  readonly detail: string;
  readonly latencyMs?: number;
}

export interface ProviderProbeReport {
  readonly providerId: ProviderId;
  readonly modelId: string;
  /** PASS only when connectivity, text, and every declared capability passed. */
  readonly status: "PASS" | "FAIL" | "BLOCKED";
  readonly connectivity: ProbeCheck;
  readonly text: ProbeCheck;
  readonly toolCalling: ProbeCheck;
  readonly structuredOutput: ProbeCheck;
  readonly vision: ProbeCheck;
  readonly errorHandling: ProbeCheck;
  /** Capabilities this run actually proved for this exact model. */
  readonly verified: readonly CapabilityKey[];
  readonly totalLatencyMs: number;
  readonly detail?: string;
}

export interface ProviderProbeConfig {
  readonly providerId: ProviderId;
  readonly model: string;
  readonly apiKey: string;
  /** Cloudflare account id, or a compatible endpoint's base URL. */
  readonly baseUrl?: string;
  readonly fetchFn?: typeof fetch;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

const ok = (detail: string, latencyMs: number): ProbeCheck => ({
  status: "PASS",
  detail,
  latencyMs,
});
const bad = (detail: string, latencyMs?: number): ProbeCheck => ({
  status: "FAIL",
  detail,
  ...(latencyMs !== undefined ? { latencyMs } : {}),
});
const skip = (detail: string): ProbeCheck => ({ status: "SKIPPED", detail });

function chatUrl(config: ProviderProbeConfig): string {
  const provider = getProvider(config.providerId);
  if (config.providerId === "cloudflare") {
    if (!config.baseUrl) throw new Error("Cloudflare probe needs an account id.");
    return `https://api.cloudflare.com/client/v4/accounts/${config.baseUrl}/ai/v1/chat/completions`;
  }
  const base = (config.baseUrl ?? provider.baseUrl ?? "").replace(/\/+$/, "");
  if (!base) throw new Error(`${provider.label} probe needs a base URL.`);
  return `${base}/chat/completions`;
}

export interface ProviderChatResult {
  readonly status: number;
  readonly body: unknown;
  readonly text: string;
  readonly latencyMs: number;
  readonly networkError?: string;
}

type RawResult = ProviderChatResult;

/** Raw provider chat call. Shared with the live suite (tool round trips). */
export async function providerChat(
  config: ProviderProbeConfig,
  body: Record<string, unknown>,
): Promise<RawResult> {
  return rawChat(config, body);
}

async function rawChat(
  config: ProviderProbeConfig,
  body: Record<string, unknown>,
): Promise<RawResult> {
  const fetchFn = config.fetchFn ?? fetch;
  const started = Date.now();
  const controller = new AbortController();
  const timeoutMs = config.timeoutMs ?? 45_000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = (): void => controller.abort();
  config.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const res = await fetchFn(chatUrl(config), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text) as unknown;
    } catch {
      // keep raw text
    }
    return { status: res.status, body: parsed, text, latencyMs: Date.now() - started };
  } catch (error) {
    return {
      status: 0,
      body: undefined,
      text: "",
      latencyMs: Date.now() - started,
      networkError:
        error instanceof Error && error.name === "AbortError"
          ? `request exceeded ${timeoutMs}ms`
          : error instanceof Error
            ? error.message
            : String(error),
    };
  } finally {
    clearTimeout(timer);
    config.signal?.removeEventListener("abort", onAbort);
  }
}

/** Assistant content only — never reasoning, which often contains prose braces. */
function assistantContent(body: unknown): string {
  const content = (body as {
    choices?: Array<{ message?: { content?: unknown } }>;
  })?.choices?.[0]?.message?.content;
  return typeof content === "string" ? content.trim() : "";
}

/** Pull assistant text incl. reasoning-only answers some models emit. */
function assistantText(body: unknown): string {
  const message = (body as {
    choices?: Array<{
      message?: { content?: unknown; reasoning_content?: unknown };
    }>;
  })?.choices?.[0]?.message;
  const parts = [message?.content, message?.reasoning_content].filter(
    (entry): entry is string => typeof entry === "string",
  );
  return parts.join("\n").trim();
}

function toolCalls(body: unknown): Array<{ name: string; args: string }> {
  const message = (body as {
    choices?: Array<{
      message?: {
        tool_calls?: Array<{ function?: { name?: string; arguments?: string } }>;
      };
    }>;
  })?.choices?.[0]?.message;
  return (message?.tool_calls ?? []).flatMap((call) =>
    call.function?.name
      ? [{ name: call.function.name, args: call.function.arguments ?? "" }]
      : [],
  );
}

const COLORS_TOOL = {
  type: "function",
  function: {
    name: "report_colors",
    description: "Report the left half, right half and centre colour of an image.",
    parameters: {
      type: "object",
      properties: {
        left: { type: "string" },
        right: { type: "string" },
        center: { type: "string" },
      },
      required: ["left", "right", "center"],
      additionalProperties: false,
    },
  },
};

const COLORS_SCHEMA = {
  type: "object",
  properties: {
    left: { type: "string" },
    right: { type: "string" },
    center: { type: "string" },
  },
  required: ["left", "right", "center"],
  additionalProperties: false,
};

/** Extract the first JSON object, tolerating markdown fences. */
export function parseJsonObject(text: string): Record<string, unknown> | undefined {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const candidate = fenced?.[1] ?? text;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end <= start) return undefined;
  try {
    const parsed: unknown = JSON.parse(candidate.slice(start, end + 1));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

const COLORS: readonly string[] = ["blue", "yellow", "red"];

function namesAllColors(text: string): boolean {
  const lower = text.toLowerCase();
  return COLORS.every((color) => lower.includes(color));
}

async function probeText(config: ProviderProbeConfig): Promise<ProbeCheck> {
  const result = await rawChat(config, {
    model: config.model,
    messages: [{ role: "user", content: "Reply with exactly: kove-ok" }],
    max_completion_tokens: 300,
    temperature: 0,
  });
  if (result.networkError) return bad(result.networkError, result.latencyMs);
  if (result.status < 200 || result.status >= 300) {
    return bad(`HTTP ${result.status}: ${result.text.slice(0, 200)}`, result.latencyMs);
  }
  const text = assistantText(result.body);
  if (!text.toLowerCase().includes("kove-ok")) {
    return bad(`Answered but did not follow the instruction: "${text.slice(0, 120)}"`, result.latencyMs);
  }
  return ok("text completion returned", result.latencyMs);
}

async function probeToolCalling(config: ProviderProbeConfig): Promise<ProbeCheck> {
  // tool_choice "auto" first: some models (qwen on Groq) reject "required"
  // with a 400 even though they can call tools.
  for (const choice of ["auto", "required"] as const) {
    const result = await rawChat(config, {
      model: config.model,
      messages: [
        {
          role: "user",
          content: "Call report_colors now. Put a colour word in each field.",
        },
      ],
      tools: [COLORS_TOOL],
      tool_choice: choice,
      max_completion_tokens: 300,
      temperature: 0,
    });
    if (result.networkError) return bad(result.networkError, result.latencyMs);
    if (result.status < 200 || result.status >= 300) {
      if (choice === "required") {
        return bad(`HTTP ${result.status}: ${result.text.slice(0, 200)}`, result.latencyMs);
      }
      continue;
    }
    const calls = toolCalls(result.body);
    const call = calls.find((entry) => entry.name === "report_colors");
    if (!call) continue;
    const args = parseJsonObject(call.args);
    if (!args || !("left" in args && "right" in args && "center" in args)) {
      return bad(`tool call arguments were not usable: ${call.args.slice(0, 120)}`, result.latencyMs);
    }
    return ok("returned a valid report_colors tool call", result.latencyMs);
  }
  return bad("model did not return a usable tool call");
}

async function probeStructured(config: ProviderProbeConfig): Promise<ProbeCheck> {
  const result = await rawChat(config, {
    model: config.model,
    messages: [
      {
        role: "user",
        content: "Return left=blue, right=yellow, center=red as JSON matching the schema.",
      },
    ],
    response_format: {
      type: "json_schema",
      json_schema: { name: "colors", strict: true, schema: COLORS_SCHEMA },
    },
    max_completion_tokens: 800,
    temperature: 0,
  });
  if (result.networkError) return bad(result.networkError, result.latencyMs);
  if (result.status < 200 || result.status >= 300) {
    return bad(`HTTP ${result.status}: ${result.text.slice(0, 200)}`, result.latencyMs);
  }
  const parsed = parseJsonObject(assistantContent(result.body));
  if (!parsed) return bad("response was not a JSON object", result.latencyMs);
  const missing = ["left", "right", "center"].filter(
    (key) => typeof parsed[key] !== "string",
  );
  if (missing.length > 0) {
    return bad(`JSON object missing ${missing.join(", ")}`, result.latencyMs);
  }
  return ok("returned schema-valid JSON", result.latencyMs);
}

async function probeVision(config: ProviderProbeConfig): Promise<ProbeCheck> {
  const result = await rawChat(config, {
    model: config.model,
    messages: [
      {
        role: "user",
        content: [
          {
            type: "text",
            text: "What colour is the left half, the right half, and the circle in the centre? Answer: left=..., right=..., center=...",
          },
          {
            type: "image_url",
            image_url: { url: `data:image/png;base64,${PROBE_IMAGE_BASE64}` },
          },
        ],
      },
    ],
    max_completion_tokens: 400,
    temperature: 0,
  });
  if (result.networkError) return bad(result.networkError, result.latencyMs);
  if (result.status < 200 || result.status >= 300) {
    return bad(`HTTP ${result.status}: ${result.text.slice(0, 200)}`, result.latencyMs);
  }
  const text = assistantText(result.body);
  if (!namesAllColors(text)) {
    return bad(`did not identify blue/yellow/red: "${text.slice(0, 160)}"`, result.latencyMs);
  }
  return ok("identified the three colours in real image bytes", result.latencyMs);
}

async function probeErrors(config: ProviderProbeConfig): Promise<ProbeCheck> {
  const result = await rawChat(config, {
    model: `kove-missing-model-${Date.now()}`,
    messages: [{ role: "user", content: "hi" }],
    max_completion_tokens: 8,
  });
  if (result.networkError) return bad(result.networkError, result.latencyMs);
  if (result.status >= 200 && result.status < 300) {
    return bad("provider accepted a nonexistent model id", result.latencyMs);
  }
  return ok(`rejected a bad model with HTTP ${result.status}`, result.latencyMs);
}

/**
 * Run every applicable check for one configured model.
 *
 * `BLOCKED` means no request could be made at all (missing credentials or
 * endpoint) — it is never a pass. Declared capabilities that fail make the
 * overall status FAIL, and only proven capabilities appear in `verified`.
 */
export async function probeProvider(
  config: ProviderProbeConfig,
): Promise<ProviderProbeReport> {
  const started = Date.now();
  const declared = getProvider(config.providerId).models.find(
    (model) => model.id === config.model,
  );
  if (!config.apiKey) {
    const blocked = bad("no API key configured");
    return {
      providerId: config.providerId,
      modelId: config.model,
      status: "BLOCKED",
      connectivity: blocked,
      text: blocked,
      toolCalling: blocked,
      structuredOutput: blocked,
      vision: blocked,
      errorHandling: blocked,
      verified: [],
      totalLatencyMs: 0,
      detail: "No credentials.",
    };
  }

  const text = await probeText(config);
  if (text.status !== "PASS") {
    const failed = bad(text.detail, text.latencyMs ?? 0);
    return {
      providerId: config.providerId,
      modelId: config.model,
      status: "FAIL",
      connectivity: failed,
      text,
      toolCalling: skip("not attempted: text check failed"),
      structuredOutput: skip("not attempted: text check failed"),
      vision: skip("not attempted: text check failed"),
      errorHandling: skip("not attempted: text check failed"),
      verified: [],
      totalLatencyMs: Date.now() - started,
      detail: text.detail,
    };
  }

  const declares = (capability: CapabilityKey): boolean =>
    declared?.capabilities[capability] === true;

  const toolCalling = declares("toolCalling")
    ? await probeToolCalling(config)
    : skip("model is not declared tool-calling");
  const structuredOutput = declares("structuredOutput")
    ? await probeStructured(config)
    : skip("model is not declared structured-output");
  const vision = declares("vision")
    ? await probeVision(config)
    : skip("model is not declared vision-capable");
  const errorHandling = await probeErrors(config);

  const verified: CapabilityKey[] = ["text"];
  if (toolCalling.status === "PASS") verified.push("toolCalling");
  if (structuredOutput.status === "PASS") verified.push("structuredOutput");
  if (vision.status === "PASS") verified.push("vision");

  const required: ProbeCheck[] = [text, toolCalling, structuredOutput, vision].filter(
    (check) => check.status !== "SKIPPED",
  );
  const failures = required.filter((check) => check.status === "FAIL");
  const status = failures.length > 0 ? "FAIL" : "PASS";

  return {
    providerId: config.providerId,
    modelId: config.model,
    status,
    connectivity: ok("authenticated request completed", text.latencyMs ?? 0),
    text,
    toolCalling,
    structuredOutput,
    vision,
    errorHandling,
    verified: CAPABILITY_KEYS.filter((key) => verified.includes(key)),
    totalLatencyMs: Date.now() - started,
    ...(failures.length > 0
      ? { detail: failures.map((check) => check.detail).join(" ") }
      : {}),
  };
}
