/**
 * Lightweight W3C Trace Context (`traceparent`), AsyncLocalStorage request propagation,
 * p50/p95/p99 API latency histogram, and optional OTLP/HTTP JSON span exporter.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";

export interface TraceContext {
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId: string | null;
  readonly requestId: string;
}

const TRACEPARENT_RE = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/i;
const traceStorage = new AsyncLocalStorage<TraceContext>();

export function generateTraceId(): string {
  return randomBytes(16).toString("hex");
}

export function generateSpanId(): string {
  return randomBytes(8).toString("hex");
}

export function parseTraceparent(
  headerValue: string,
): { traceId: string; parentSpanId: string; sampled: boolean } | null {
  const m = headerValue.trim().match(TRACEPARENT_RE);
  if (!m) return null;
  const traceId = m[1]!.toLowerCase();
  const parentSpanId = m[2]!.toLowerCase();
  if (/^0+$/.test(traceId) || /^0+$/.test(parentSpanId)) return null;
  const flags = Number.parseInt(m[3]!, 16);
  return {
    traceId,
    parentSpanId,
    sampled: (flags & 1) === 1,
  };
}

export function formatTraceparent(traceId: string, spanId: string, sampled = true): string {
  return `00-${traceId}-${spanId}-${sampled ? "01" : "00"}`;
}

export function runWithTraceContext<T>(ctx: TraceContext, fn: () => T): T {
  return traceStorage.run(ctx, fn);
}

export function getTraceContext(): TraceContext | undefined {
  return traceStorage.getStore();
}

export interface LatencyBucketStats {
  readonly count: number;
  readonly errors: number;
  readonly error_rate_pct: number;
  readonly p50_ms: number;
  readonly p95_ms: number;
  readonly p99_ms: number;
  readonly max_ms: number;
}

export interface LatencySummarySnapshot {
  readonly window_sample_cap: number;
  readonly total_requests: number;
  readonly slow_requests_over_750ms: number;
  readonly global: LatencyBucketStats;
  readonly by_route: Record<string, LatencyBucketStats>;
}

interface RouteBucket {
  samples: number[];
  totalCount: number;
  errorCount: number;
}

function roundMs(value: number): number {
  return Math.round(value * 100) / 100;
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return roundMs(sorted[idx]!);
}

function summarizeBucket(bucket: RouteBucket): LatencyBucketStats {
  const sorted = [...bucket.samples].sort((a, b) => a - b);
  const maxVal = sorted.length > 0 ? sorted[sorted.length - 1]! : 0;
  const errorRate =
    bucket.totalCount > 0 ? Math.round((bucket.errorCount / bucket.totalCount) * 10000) / 100 : 0;
  return {
    count: bucket.totalCount,
    errors: bucket.errorCount,
    error_rate_pct: errorRate,
    p50_ms: percentile(sorted, 0.5),
    p95_ms: percentile(sorted, 0.95),
    p99_ms: percentile(sorted, 0.99),
    max_ms: roundMs(maxVal),
  };
}

export class LatencyHistogram {
  private readonly maxSamplesPerBucket: number;
  private readonly globalBucket: RouteBucket = { samples: [], totalCount: 0, errorCount: 0 };
  private readonly routes = new Map<string, RouteBucket>();
  private slowRequests = 0;

  constructor(options: { maxSamplesPerBucket?: number } = {}) {
    this.maxSamplesPerBucket = options.maxSamplesPerBucket ?? 2000;
  }

  private pushSample(bucket: RouteBucket, durationMs: number, isError: boolean): void {
    bucket.totalCount += 1;
    if (isError) bucket.errorCount += 1;
    if (bucket.samples.length >= this.maxSamplesPerBucket) {
      bucket.samples.shift();
    }
    bucket.samples.push(Math.max(0, durationMs));
  }

  record(routeKey: string, durationMs: number, statusCode: number): void {
    const isError = statusCode >= 500;
    if (durationMs > 750) {
      this.slowRequests += 1;
    }
    this.pushSample(this.globalBucket, durationMs, isError);

    let bucket = this.routes.get(routeKey);
    if (!bucket) {
      if (this.routes.size >= 250) {
        // Guard against cardinality explosion
        return;
      }
      bucket = { samples: [], totalCount: 0, errorCount: 0 };
      this.routes.set(routeKey, bucket);
    }
    this.pushSample(bucket, durationMs, isError);
  }

  getSummary(topRoutesLimit = 20): LatencySummarySnapshot {
    const entries = [...this.routes.entries()]
      .sort((a, b) => b[1].totalCount - a[1].totalCount)
      .slice(0, topRoutesLimit);
    const byRoute: Record<string, LatencyBucketStats> = {};
    for (const [key, bucket] of entries) {
      byRoute[key] = summarizeBucket(bucket);
    }
    return {
      window_sample_cap: this.maxSamplesPerBucket,
      total_requests: this.globalBucket.totalCount,
      slow_requests_over_750ms: this.slowRequests,
      global: summarizeBucket(this.globalBucket),
      by_route: byRoute,
    };
  }
}

export function normalizeRoutePattern(pathname: string): string {
  return pathname
    .replace(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
      ":id",
    )
    .replace(/^(\/api\/v1\/clinics\/)[^/]+/, "$1:clinicSlug");
}

/**
 * Best-effort non-blocking OTLP/HTTP JSON trace export when OTEL_EXPORTER_OTLP_ENDPOINT is set.
 * Never logs PHI and never slows down API responses.
 */
export function exportSpanToOtlp(span: {
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  name: string;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  statusCode: number;
}): void {
  const baseEndpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim().replace(/\/+$/, "");
  if (!baseEndpoint) return;

  const endpoint = baseEndpoint.endsWith("/v1/traces")
    ? baseEndpoint
    : `${baseEndpoint}/v1/traces`;

  const payload = {
    resourceSpans: [
      {
        resource: {
          attributes: [
            { key: "service.name", value: { stringValue: "namma-arogya-api" } },
          ],
        },
        scopeSpans: [
          {
            scope: { name: "namma-arogya-http" },
            spans: [
              {
                traceId: span.traceId,
                spanId: span.spanId,
                ...(span.parentSpanId ? { parentSpanId: span.parentSpanId } : {}),
                name: span.name,
                kind: 2,
                startTimeUnixNano: span.startTimeUnixNano,
                endTimeUnixNano: span.endTimeUnixNano,
                attributes: [
                  { key: "http.response.status_code", value: { intValue: String(span.statusCode) } },
                ],
                status: { code: span.statusCode >= 500 ? 2 : 1 },
              },
            ],
          },
        ],
      },
    ],
  };

  void fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(3000),
  }).catch(() => undefined);
}
