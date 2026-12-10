import { llmHttpError, makeClientFromSend, parseRetryAfterMs, withRetry } from "../llm";
import type { LLMClient, LLMSend } from "../llm";

/**
 * Shared OpenAI-compatible transport for first-class providers that speak the
 * protocol with bearer auth and a fixed base URL (Groq, NVIDIA NIM, and any
 * user-configured endpoint that has no browser-specific routing needs).
 *
 * Workers AI (account-id path) and OmniRoute (SSE folding, long generations)
 * keep their dedicated transports — this does not replace them.
 */
export interface OpenAiCompatConfig {
  readonly label: string;
  /** `https://host/v1`, no trailing slash required. */
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
  /** Whole-request cap. A provider that never answers must not pin a turn. */
  readonly timeoutMs?: number;
}

export interface OpenAiCompatOptions {
  readonly fetchFn?: typeof fetch;
  readonly signal?: AbortSignal;
  readonly maxTokens?: number;
  /** 0 when a fallback ladder owns failover. */
  readonly retries?: number;
}

export function makeOpenAiCompatSend(
  cfg: OpenAiCompatConfig,
  opts: OpenAiCompatOptions = {},
): LLMSend {
  const fetchFn = opts.fetchFn ?? fetch;
  const url = `${cfg.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const timeoutMs = cfg.timeoutMs ?? 120_000;
  return async (body: unknown): Promise<unknown> => {
    if (opts.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const controller = new AbortController();
    const onAbort = (): void => controller.abort();
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchFn(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${cfg.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw llmHttpError(
          cfg.label,
          res.status,
          text,
          parseRetryAfterMs(res.headers.get("retry-after")),
        );
      }
      return res.json();
    } catch (error) {
      if (opts.signal?.aborted) throw new DOMException("Aborted", "AbortError");
      if (controller.signal.aborted && !(error instanceof Error && "status" in error)) {
        throw llmHttpError(cfg.label, 504, `${cfg.label} request exceeded ${timeoutMs}ms`);
      }
      throw error;
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
    }
  };
}

export function makeOpenAiCompatClient(
  cfg: OpenAiCompatConfig,
  opts: OpenAiCompatOptions = {},
): LLMClient {
  const send = withRetry(makeOpenAiCompatSend(cfg, opts), {
    retries: opts.retries ?? 2,
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
  return makeClientFromSend({
    provider: "openai",
    model: cfg.model,
    ...(opts.maxTokens !== undefined ? { maxTokens: opts.maxTokens } : {}),
    send,
  });
}
