import { createHash } from "node:crypto";

/** Type of operation being performed by the provider request. */
export type DiagnosticOperationType =
  | "planning"
  | "repair"
  | "batch_analysis"
  | "aggregation"
  | "verification";

/** Status of the provider response. */
export type DiagnosticResponseStatus = "success" | "failure" | "transport_error";

/** Classification of any error that occurred. */
export type DiagnosticErrorClassification =
  | "none"
  | "transient"
  | "semantic"
  | "quota"
  | "unknown";

/** One recorded provider request attempt. */
export interface DiagnosticRequestAttempt {
  /** The type of operation (planning, repair, etc.). */
  readonly operationType: DiagnosticOperationType;
  /** Attempt number within this operation (0 = first attempt). */
  readonly attemptNumber: number;
  /** SHA-256 hash (first 16 hex chars) of the request payload. */
  readonly payloadHash: string;
  /** ISO-8601 timestamp when the attempt was made. */
  readonly timestamp: string;
  /** Whether the provider call succeeded, failed, or was a transport error. */
  readonly responseStatus: DiagnosticResponseStatus;
  /** The model's finish reason, if available. */
  readonly finishReason: string | null;
  /** Classification of any error. */
  readonly errorClassification: DiagnosticErrorClassification;
  /** Error message, if any. */
  readonly errorMessage: string | null;
}

const attempts: DiagnosticRequestAttempt[] = [];

/** Record a single provider request attempt. */
export function recordDiagnosticAttempt(attempt: DiagnosticRequestAttempt): void {
  attempts.push(attempt);
}

/** Retrieve all recorded attempts (copy). */
export function getDiagnosticAttempts(): readonly DiagnosticRequestAttempt[] {
  return [...attempts];
}

/** Clear all recorded attempts. */
export function clearDiagnosticAttempts(): void {
  attempts.length = 0;
}

/** Compute a short SHA-256 hash of a value for diagnostic tracing. */
export function computePayloadHash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);
}

/** Classify an error based on its message. Mirrors the logic in requestPlan. */
export function classifyError(error: Error | null): DiagnosticErrorClassification {
  if (!error) return "none";
  const message = error.message;
  if (/quota|allocation|used up|429|code.?:?4006/i.test(message)) return "quota";
  if (/408|timeout|timed out|5\d{2}|ECONNRESET|fetch failed/i.test(message)) return "transient";
  return "unknown";
}
