# Namma Arogya — Scalability, Performance, Resilience & Observability Architecture

This document summarizes the 26 production engineering controls implemented across Namma Arogya (`ap-south-1`).

---

## 1. Caching, Traffic Shaping & Database Health
- **Redis Cache + Shared Rate Limiting (`backend/src/redisCache.ts`, `rateLimit.ts`):**
  - Zero-dependency RESP2/TLS client connects to `REDIS_URL` (`redis://` or `rediss://`) protected by a `CircuitBreaker` (`redis_cache`, `1500ms` timeout).
  - Caches non-PHI clinic directory (`/api/v1/portal/clinics`, 30s TTL) and RBAC policy matrix (`/api/v1/platform/rbac-matrix`, 300s TTL) with `X-Cache: HIT|MISS` headers and prefix invalidation on facility/doctor updates.
  - Degrades transparently to a bounded in-memory LRU TTL store (`2,000` entries) when `REDIS_URL` is unset.
- **N+1 Query Elimination:**
  - Batched multi-row inserts via PostgreSQL `unnest(...)` in `billingRepository.ts` (`clinic_bill_items`), `clinicalRepository.ts` (`prescription_items`), `financialsRepository.ts` (`pharmacy_bill_items`), and `insuranceRepository.ts` (`user_notifications`).
- **Parameterized SQL Injection Defense:**
  - All 19 PostgreSQL repositories exclusively use positional `$1, $2, ...` bindings; `backend/src/reliabilityPerformance.test.ts` runs a static check verifying zero raw template interpolation inside SQL strings.
- **Pagination:**
  - Server-side `limit`/`offset` pagination (`backend/src/pagination.ts`) on clinic directory, facility staff, facility/reception/pharmacy bills, platform verification queue, and SIEM security events, paired with `frontend/src/components/PaginationControls.tsx`.
- **Brotli (`br`) & Gzip Compression (`backend/src/compression.ts`):**
  - Compresses JSON responses `>= 1024` bytes using Brotli (`quality: 4`) or Gzip based on `Accept-Encoding`, setting `Content-Encoding` and `Vary: Accept-Encoding`. Static web assets are also edge-compressed by AWS CloudFront.

---

## 2. Stateless Horizontal Scaling, Resilience & Idempotency
- **Stateless Compute & Load Balancing:**
  - Zero in-memory session storage on API workers (`HttpOnly; Secure; SameSite=Lax` Amplify cookies + `X-Clinic-Session` HMAC tokens + Postgres/Redis state). Traffic distributes evenly behind AWS Amplify / CloudFront across stateless containers in `ap-south-1`.
- **Circuit Breakers & Request Timeouts (`backend/src/circuitBreaker.ts`, `amplifyAuth.ts`, `s3Storage.ts`):**
  - Named circuit breakers (`amplify_auth`, `s3_storage`, `redis_cache`) open on threshold failures (`503 SERVICE_DEGRADED` + `Retry-After`) and probe in `half_open` state after cooldown.
  - Node HTTP server enforces `requestTimeout: 30_000ms` / `headersTimeout: 10_000ms`, API handler enforces `25_000ms` `504 GATEWAY_TIMEOUT`, and PostgreSQL pool enforces `statement_timeout: 15_000ms`.
- **Asynchronous Background Job Queue (`backend/src/jobQueue.ts`, `migrations/20261227020000_namma_arogya_v4_idempotency_and_jobs.sql`):**
  - Offloads non-critical writes (e.g., SIEM `security_events` persistence) with exponential backoff retries (`max_attempts = 3`) and dead-letter status tracking.
- **Idempotency Keys (`backend/src/idempotency.ts`, `frontend/src/lib/apiClient.ts`, `v3ApiClient.ts`):**
  - Clients attach `Idempotency-Key` UUIDs on appointments, prescriptions dispensing, reception & pharmacy billing/payments, payroll, and expense writes. Replays return cached outcomes (`X-Idempotent-Replayed: true`); conflicting payload reuse returns `409 IDEMPOTENCY_KEY_CONFLICT`.

---

## 3. Observability, Tracing, p95 Latency & Automated Rollback
- **W3C Distributed Tracing (`backend/src/telemetry.ts`):**
  - Propagates W3C `traceparent` across `AsyncLocalStorage`, returning `traceparent`, `X-Trace-Id`, and `Server-Timing: app;dur=<ms>` on every API response, with optional non-blocking OTLP JSON export via `OTEL_EXPORTER_OTLP_ENDPOINT`.
- **Structured Zero-PHI Logging (`backend/src/logger.ts`):**
  - Single-line JSON logs correlated with `trace_id`, `span_id`, and `request_id` with automatic redaction of sensitive keys and zero PHI emission.
- **p50 / p95 / p99 Latency Monitoring (`GET /api/v1/platform/observability` & CloudWatch):**
  - Live `LatencyHistogram` exposes per-route and global percentiles in the Platform Admin console; `infrastructure/security/provision-aws-security.ps1` defines CloudWatch metric `NammaArogyaApiLatencyMs` and p95 alarm `NammaArogya-API-P95-LatencyHigh` (`>= 1000ms`).
- **Automated Rollback (`infrastructure/security/verify-and-rollback.mjs`, `.github/workflows/deploy-verify-rollback.yml`):**
  - Runs readiness and 18 HTTP smoke checks with retries and executes `aws amplifygen3 rollback -e <env> --yes` if post-deploy checks fail. See [release evidence](SECURITY_AND_DR_PLAN.md#release-evidence) for the separate MFA, restore and privacy checks.

---

## 4. Frontend Responsiveness, CLS Prevention & UX Polish
- **Debouncing (`frontend/src/lib/useDebounce.ts`):** `250ms` debounce on Owner roster search, Patient Rx search, Reception queue filter, and Lab order search.
- **WebP & Lazy-Loaded Media Helper (`frontend/src/components/OptimizedImage.tsx`):** `<picture>` with `<source type="image/webp" />`, `loading="lazy"`, `decoding="async"`, and explicit `width`/`height` (currently the app uses lightweight inline crisp SVGs + `favicon.svg`).
- **Skeleton Loaders & Empty States:** Full-page `PortalSkeleton` plus inline `InlineSkeleton` loaders (`rows`, `min-height`) and contextual `EmptyState` views across portals.
- **Optimistic UI:** Instant optimistic updates with error rollback in Owner member status, Platform SIEM event resolution, Nurse care tasks, and Reception queue actions.
- **CLS Prevention & Smooth Transitions (`frontend/src/styles.css`, `App.tsx`):** `scrollbar-gutter: stable`, reserved panel `min-height`, GPU-only `@keyframes naPageEnter` route transitions honoring `prefers-reduced-motion: reduce`, and responsive breakpoints down to mobile screens.
