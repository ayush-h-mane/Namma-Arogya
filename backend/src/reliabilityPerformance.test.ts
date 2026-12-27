import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createApiRequestHandler } from "./app.js";
import type { AuthGateway } from "./amplifyAuth.js";
import { CircuitBreaker, CircuitBreakerOpenError, CircuitBreakerRegistry } from "./circuitBreaker.js";
import { chooseEncoding, compressBufferSync } from "./compression.js";
import { InMemoryIdempotencyStore } from "./idempotency.js";
import { BackgroundJobQueue } from "./jobQueue.js";
import { redactSensitiveObject } from "./logger.js";
import { paginateArray } from "./pagination.js";
import { FixedWindowRateLimiter } from "./rateLimit.js";
import { StatelessCache } from "./redisCache.js";
import {
  formatTraceparent,
  LatencyHistogram,
  parseTraceparent,
} from "./telemetry.js";

function createMinimalStubDeps() {
  const auth = {
    getAuthenticatedUser: vi.fn(async () => ({
      id: "pat-user-1",
      email: "pat@example.org",
      name: "Test Patient",
      emailVerified: true,
    })),
  } as unknown as AuthGateway;

  const clinics = Array.from({ length: 18 }, (_, idx) => ({
    clinic_id: `clinic-${idx + 1}`,
    clinic_slug: `clinic-${idx + 1}`,
    clinic_name: `Namma Arogya Clinic #${idx + 1} Bengaluru Verification Center`,
    city: "Bengaluru",
    state: "Karnataka",
    facility_type: "clinic",
    doctors: [
      {
        doctor_user_id: `doc-${idx + 1}`,
        full_name: `Dr. Sample Clinician ${idx + 1}`,
        specialty: "General Medicine",
        discipline: "medical",
      },
    ],
  }));

  const bookingRepo = {
    listParticipatingClinics: vi.fn(async () => clinics),
    bookPatientAppointment: vi.fn(async () => ({
      id: "appt-001",
      status: "scheduled",
      clinic_id: "11111111-1111-4111-8111-111111111111",
      doctor_user_id: "doc-1",
      scheduled_start_at: "2026-12-28T09:00:00.000Z",
    })),
  };

  const platformRepo = {
    getPlatformWorkspace: vi.fn(async () => ({
      admin: { user_id: "pat-user-1", full_name: "Platform Admin" },
      active_clinics: 2,
      total_clinics: 3,
      verified_doctors: 4,
      verified_staff: 6,
      open_security_events: 0,
      emergency_overrides_24h: 0,
    })),
    recordSecurityEvent: vi.fn(async () => undefined),
  };

  return { auth, bookingRepo, platformRepo };
}

function sendRawHttp(params: {
  port: number;
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: unknown;
}): Promise<{ statusCode: number; headers: http.IncomingHttpHeaders; rawBody: Buffer }> {
  return new Promise((resolve, reject) => {
    const serialized = params.body !== undefined ? JSON.stringify(params.body) : undefined;
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: params.port,
        method: params.method,
        path: params.path,
        headers: {
          ...(serialized ? { "content-type": "application/json", "content-length": String(Buffer.byteLength(serialized)) } : {}),
          ...(params.headers ?? {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        res.on("end", () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            headers: res.headers,
            rawBody: Buffer.concat(chunks),
          });
        });
      },
    );
    req.on("error", reject);
    if (serialized) req.write(serialized);
    req.end();
  });
}

describe("Scalability, Reliability, Compression, Tracing & Idempotency", () => {
  const servers: http.Server[] = [];

  afterEach(async () => {
    await Promise.all(
      servers.map((srv) => new Promise<void>((resolve) => srv.close(() => resolve()))),
    );
    servers.length = 0;
  });

  it("supports StatelessCache TTL hit/miss/prefix invalidation cleanly", async () => {
    const cache = new StatelessCache();
    expect(await cache.getJson("clinics:list")).toBeNull();
    await cache.setJson("clinics:list", { count: 2 }, 30);
    expect(await cache.getJson("clinics:list")).toEqual({ count: 2 });
    const stats = cache.getStats();
    expect(stats.mode).toBe("memory_fallback");
    expect(stats.hits).toBe(1);
    expect(stats.misses).toBe(1);
    await cache.invalidatePrefix("clinics:");
    expect(await cache.getJson("clinics:list")).toBeNull();
  });

  it("transitions CircuitBreaker Closed -> Open -> Half-Open -> Closed and enforces timeout", async () => {
    let fakeNow = 1_000;
    const breaker = new CircuitBreaker({
      name: "test_dep",
      failureThreshold: 2,
      cooldownMs: 500,
      timeoutMs: 40,
      nowMs: () => fakeNow,
    });

    await expect(
      breaker.execute(() => new Promise((resolve) => setTimeout(() => resolve("late"), 200))),
    ).rejects.toThrow(/timed out/i);
    await expect(breaker.execute(() => Promise.reject(new Error("boom")))).rejects.toThrow("boom");

    expect(breaker.getState()).toBe("open");
    await expect(breaker.execute(() => Promise.resolve("ok"))).rejects.toBeInstanceOf(
      CircuitBreakerOpenError,
    );

    fakeNow += 600;
    expect(breaker.getState()).toBe("half_open");
    expect(await breaker.execute(() => Promise.resolve("recovered"))).toBe("recovered");
    expect(breaker.getState()).toBe("closed");
  });

  it("processes BackgroundJobQueue retries and marks permanent failures cleanly", async () => {
    const queue = new BackgroundJobQueue({ baseBackoffMs: 5 });
    let flakeyAttempts = 0;
    queue.registerHandler("test.flakey", async () => {
      flakeyAttempts += 1;
      if (flakeyAttempts < 2) throw new Error("transient failure");
    });
    queue.registerHandler("test.fatal", async () => {
      throw new Error("permanent failure");
    });

    await queue.enqueue("test.flakey", { x: 1 }, { maxAttempts: 3 });
    await queue.enqueue("test.fatal", { x: 2 }, { maxAttempts: 2 });
    await queue.drainForTests();

    expect(flakeyAttempts).toBe(2);
    const stats = queue.getStats();
    expect(stats.completed).toBe(1);
    expect(stats.failed).toBe(1);
  });

  it("computes W3C traceparent, p50/p95/p99 latency percentiles, Brotli compression & redaction", () => {
    const tp = formatTraceparent("0af7651916cd43dd8448eb211c80319c", "b7ad6b7169203331", true);
    expect(parseTraceparent(tp)).toEqual({
      traceId: "0af7651916cd43dd8448eb211c80319c",
      parentSpanId: "b7ad6b7169203331",
      sampled: true,
    });

    const hist = new LatencyHistogram();
    for (let i = 1; i <= 100; i += 1) {
      hist.record("/api/v1/test", i * 10, 200);
    }
    const summary = hist.getSummary();
    expect(summary.global.p50_ms).toBe(500);
    expect(summary.global.p95_ms).toBe(950);
    expect(summary.global.p99_ms).toBe(990);

    expect(chooseEncoding("gzip, deflate, br")).toBe("br");
    const sample = Buffer.from("namma-arogya ".repeat(150));
    const compressed = compressBufferSync(sample, "br");
    expect(compressed.length).toBeLessThan(sample.length);
    expect(zlib.brotliDecompressSync(compressed).toString("utf8")).toBe(sample.toString("utf8"));

    expect(
      redactSensitiveObject({
        password: "secret",
        private_clinical_notes: "sensitive",
        route: "/api/v1/ok",
      }),
    ).toEqual({
      password: "[REDACTED]",
      private_clinical_notes: "[REDACTED]",
      route: "/api/v1/ok",
    });

    expect(paginateArray([1, 2, 3, 4, 5], { limit: 2, offset: 2 })).toEqual({
      items: [3, 4],
      pagination: { limit: 2, offset: 2, total: 5, has_more: true, next_offset: 4 },
    });
  });

  it("denies draft access without sign-in, the app header, the portal role or required MFA", async () => {
    const stubs = createMinimalStubDeps();
    const getStatus = vi.fn(async () => ({ mfa_required: true }));
    const handler = createApiRequestHandler({
      auth: stubs.auth,
      repo: {} as never,
      doctorRepo: { getDoctorContext: async () => ({ profile: null }) } as never,
      longitudinalRepo: {} as never,
      clinicalRepo: {} as never,
      reportRepo: {} as never,
      mfaRepo: { getStatus } as never,
      rateLimiter: new FixedWindowRateLimiter(),
      backendHealthCheck: async () => true,
      appUrl: "https://namma-arogya.amplify.app",
    });
    const server = http.createServer((req, res) => { void handler(req, res); });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const read = (portal: string, header = "1") => sendRawHttp({
      port, method: "POST", path: "/api/v1/profile/drafts",
      headers: { "x-draft-request": header },
      body: { portal, action: "read", clinic: "", context: "", form: "account-profile" },
    });
    expect((await read("portal")).statusCode).toBe(403);
    getStatus.mockResolvedValue({ mfa_required: false });
    expect((await read("portal", "0")).statusCode).toBe(403);
    expect((await read("platform")).statusCode).toBe(403);
    vi.mocked(stubs.auth.getAuthenticatedUser).mockResolvedValue(null);
    expect((await read("portal")).statusCode).toBe(401);
  });

  it("enforces caching, Brotli compression, pagination, W3C tracing, observability & idempotency over HTTP", async () => {
    const stubs = createMinimalStubDeps();
    const cache = new StatelessCache();
    const idempotencyStore = new InMemoryIdempotencyStore();
    const jobQueue = new BackgroundJobQueue();
    const latencyHistogram = new LatencyHistogram();
    const circuitBreakers = new CircuitBreakerRegistry();

    const handler = createApiRequestHandler({
      auth: stubs.auth,
      repo: { checkReady: async () => true } as never,
      doctorRepo: { getDoctorContext: vi.fn(async () => ({ profile: null, clinics: [] })) } as never,
      longitudinalRepo: {} as never,
      clinicalRepo: {} as never,
      reportRepo: {} as never,
      bookingRepo: stubs.bookingRepo as never,
      platformRepo: stubs.platformRepo as never,
      rateLimiter: new FixedWindowRateLimiter(),
      backendHealthCheck: async () => true,
      appUrl: "https://namma-arogya.amplify.app",
      cache,
      idempotencyStore,
      jobQueue,
      latencyHistogram,
      circuitBreakers,
    });

    const srv = http.createServer((req, res) => {
      void handler(req, res);
    });
    servers.push(srv);
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const { port } = srv.address() as AddressInfo;

    // 1. First clinics request -> X-Cache: MISS + Brotli + Pagination + W3C traceparent
    const res1 = await sendRawHttp({
      port,
      method: "GET",
      path: "/api/v1/portal/clinics?limit=5&offset=5",
      headers: {
        "accept-encoding": "br, gzip",
        traceparent: "00-11111111111111111111111111111111-2222222222222222-01",
      },
    });
    expect(res1.statusCode).toBe(200);
    expect(res1.headers["x-cache"]).toBe("MISS");
    expect(res1.headers["content-encoding"]).toBe("br");
    expect(res1.headers["vary"]).toBe("Accept-Encoding");
    expect(res1.headers["x-trace-id"]).toBe("11111111111111111111111111111111");
    expect(String(res1.headers["server-timing"] ?? "")).toContain("app;dur=");
    const page1 = JSON.parse(zlib.brotliDecompressSync(res1.rawBody).toString("utf8"));
    expect(page1.items).toHaveLength(5);
    expect(page1.pagination).toEqual({
      limit: 5,
      offset: 5,
      total: 18,
      has_more: true,
      next_offset: 10,
    });

    // 2. Second clinics request -> X-Cache: HIT without calling DB repository again
    const res2 = await sendRawHttp({
      port,
      method: "GET",
      path: "/api/v1/portal/clinics?limit=5&offset=0",
      headers: { "accept-encoding": "br" },
    });
    expect(res2.statusCode).toBe(200);
    expect(res2.headers["x-cache"]).toBe("HIT");
    expect(stubs.bookingRepo.listParticipatingClinics).toHaveBeenCalledTimes(1);

    // 3. Idempotency replay & payload mismatch conflict on appointment booking
    const apptPayload = {
      clinic_id: "11111111-1111-4111-8111-111111111111",
      doctor_user_id: "doc-1",
      scheduled_start_at: "2026-12-28T09:00:00.000Z",
      scheduled_end_at: "2026-12-28T09:30:00.000Z",
      visit_type: "consultation",
      notes: "Follow-up check",
    };
    const idemKey = "idem-appt-0001";
    const post1 = await sendRawHttp({
      port,
      method: "POST",
      path: "/api/v1/portal/appointments",
      headers: { "idempotency-key": idemKey },
      body: apptPayload,
    });
    expect(post1.statusCode).toBe(201);
    expect(post1.headers["x-idempotent-replayed"]).toBeUndefined();

    const post2 = await sendRawHttp({
      port,
      method: "POST",
      path: "/api/v1/portal/appointments",
      headers: { "idempotency-key": idemKey },
      body: apptPayload,
    });
    expect(post2.statusCode).toBe(201);
    expect(post2.headers["x-idempotent-replayed"]).toBe("true");
    expect(stubs.bookingRepo.bookPatientAppointment).toHaveBeenCalledTimes(1);

    const conflict = await sendRawHttp({
      port,
      method: "POST",
      path: "/api/v1/portal/appointments",
      headers: { "idempotency-key": idemKey },
      body: { ...apptPayload, notes: "Tampered different payload" },
    });
    expect(conflict.statusCode).toBe(409);
    expect(JSON.parse(conflict.rawBody.toString("utf8")).code).toBe("IDEMPOTENCY_KEY_CONFLICT");

    // 4. Platform Admin Observability endpoint exposes p95 latency + cache + queue
    const obs = await sendRawHttp({
      port,
      method: "GET",
      path: "/api/v1/platform/observability",
    });
    expect(obs.statusCode).toBe(200);
    const obsBody = JSON.parse(obs.rawBody.toString("utf8"));
    expect(obsBody.latency.total_requests).toBeGreaterThanOrEqual(5);
    expect(typeof obsBody.latency.global.p95_ms).toBe("number");
    expect(obsBody.cache.hits).toBeGreaterThanOrEqual(1);
    expect(obsBody.job_queue).toBeDefined();
  });

  it("enforces request timeouts (504 GATEWAY_TIMEOUT) so slow dependencies never hang requests", async () => {
    const slowAuth = {
      getAuthenticatedUser: () => new Promise(() => undefined),
    } as unknown as AuthGateway;

    const handler = createApiRequestHandler({
      auth: slowAuth,
      repo: { checkReady: async () => true } as never,
      doctorRepo: { getDoctorContext: vi.fn(async () => ({ profile: null, clinics: [] })) } as never,
      longitudinalRepo: {} as never,
      clinicalRepo: {} as never,
      reportRepo: {} as never,
      rateLimiter: new FixedWindowRateLimiter(),
      backendHealthCheck: async () => true,
      appUrl: "https://namma-arogya.amplify.app",
      requestTimeoutMs: 40,
    });

    const srv = http.createServer((req, res) => {
      void handler(req, res);
    });
    servers.push(srv);
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const { port } = srv.address() as AddressInfo;

    const resp = await sendRawHttp({
      port,
      method: "GET",
      path: "/api/v1/portal/profile",
    });
    expect(resp.statusCode).toBe(504);
    expect(JSON.parse(resp.rawBody.toString("utf8")).code).toBe("GATEWAY_TIMEOUT");
  });

  it("enforces parameterized SQL across all repository modules with zero unsafe string interpolation", () => {
    const srcDir = path.dirname(fileURLToPath(import.meta.url));
    const repoFiles = fs
      .readdirSync(srcDir)
      .filter((f) => f === "repository.ts" || f.endsWith("Repository.ts"));
    expect(repoFiles.length).toBeGreaterThanOrEqual(15);

    const allowedStaticTemplateVars = new Set([
      "BILL_SELECT",
      "factorsTable",
      "sessionsTable",
    ]);
    const unsafeMatches: string[] = [];

    for (const file of repoFiles) {
      const content = fs.readFileSync(path.join(srcDir, file), "utf8");
      const queryRe = /\.query(?:<[^>]+>)?\(\s*`([\s\S]*?)`/g;
      let match: RegExpExecArray | null;
      while ((match = queryRe.exec(content)) !== null) {
        const sqlTemplate = match[1] ?? "";
        const interpRe = /\$\{([^}]+)\}/g;
        let interp: RegExpExecArray | null;
        while ((interp = interpRe.exec(sqlTemplate)) !== null) {
          const expr = (interp[1] ?? "").trim();
          if (!allowedStaticTemplateVars.has(expr)) {
            unsafeMatches.push(`${file}: \${${expr}}`);
          }
        }
      }
    }

    expect(unsafeMatches).toEqual([]);
  });
});
