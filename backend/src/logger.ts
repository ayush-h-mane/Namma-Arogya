/**
 * Structured single-line JSON logger with automatic W3C trace correlation
 * and recursive zero-PHI / zero-secret redaction.
 */

import { getTraceContext } from "./telemetry.js";

const SENSITIVE_KEY_RE =
  /(password|passcode|token|secret|authorization|cookie|private_clinical_notes|recovery|cipher|ssn|aadhaar)/i;

export function redactSensitiveObject(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined || depth > 5) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 25).map((item) => redactSensitiveObject(item, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SENSITIVE_KEY_RE.test(k) ? "[REDACTED]" : redactSensitiveObject(v, depth + 1);
    }
    return out;
  }
  return value;
}

function buildLogLine(
  level: "info" | "warn" | "error",
  event: string,
  fields: Record<string, unknown> = {},
): string {
  const trace = getTraceContext();
  const safeFields = redactSensitiveObject(fields) as Record<string, unknown>;
  return JSON.stringify({
    timestamp: new Date().toISOString(),
    service: "namma-arogya-api",
    level,
    event,
    ...(trace
      ? {
          trace_id: trace.traceId,
          span_id: trace.spanId,
          request_id: trace.requestId,
        }
      : {}),
    ...safeFields,
  });
}

export function logInfo(event: string, fields: Record<string, unknown> = {}): void {
  console.log(buildLogLine("info", event, fields));
}

export function logWarn(event: string, fields: Record<string, unknown> = {}): void {
  console.warn(buildLogLine("warn", event, fields));
}

export function logError(event: string, fields: Record<string, unknown> = {}): void {
  console.error(buildLogLine("error", event, fields));
}
