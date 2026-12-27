/**
 * Namma Arogya V1 (Slices 1 + 2) HTTP API handler for AWS Amplify Gen 3 (`@aws-amplifygen3/adapter-nodejs`).
 *
 * Security invariants:
 * - Zero PHI in logs or audit metadata.
 * - RFC 7807 `application/problem+json` error responses with `X-Request-Id`.
 * - Strict security headers (`Cache-Control: no-store, private`, `X-Frame-Options: DENY`, etc.).
 * - Strict JSON size cap (16 KB) & Zod `.strict()` zero-Aadhaar / immutability enforcement.
 * - Doctor-only single-active-clinic login denial (`409 ACTIVE_CLINIC_SESSION_EXISTS`) without
 *   altering multi-device session behavior for patients or non-doctor staff.
 */

import { createHash, randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { ZodError } from "zod";

import { AuthGatewayError, type AuthGateway } from "./amplifyAuth.js";
import {
  BillingPortalError,
  type BillingRepository,
} from "./billingRepository.js";
import { BookingError, type BookingRepository } from "./bookingRepository.js";
import { CircuitBreakerOpenError, CircuitBreakerRegistry } from "./circuitBreaker.js";
import {
  ClinicalDomainError,
  type ClinicalRepository,
} from "./clinicalRepository.js";
import {
  chooseEncoding,
  compressBufferSync,
  MIN_COMPRESS_BYTES,
} from "./compression.js";
import {
  ConsentFamilyPortalError,
  type ConsentFamilyRepository,
} from "./consentFamilyRepository.js";
import {
  DoctorAccessError,
  DoctorSessionConflictError,
  type DoctorRepository,
} from "./doctorRepository.js";
import { FieldEncryptionError } from "./fieldCrypto.js";
import { accessDraft, draftSchema, hasDraftGrant } from "./formDrafts.js";
import { FinancialsPortalError, type FinancialsRepository } from "./financialsRepository.js";
import {
  executeIdempotent,
  IdempotencyConflictError,
  InMemoryIdempotencyStore,
  type IdempotencyStore,
} from "./idempotency.js";
import { InsurancePortalError, type InsuranceRepository } from "./insuranceRepository.js";
import { BackgroundJobQueue } from "./jobQueue.js";
import { LabPortalError, type LabRepository } from "./labRepository.js";
import { logError, logInfo, logWarn } from "./logger.js";
import { inspectReportMagicBytes } from "./magicBytes.js";
import {
  InMemoryProfileAvatarRepository,
  type ProfileAvatarRepository,
} from "./profileAvatarRepository.js";
import {
  PatientAccessGrantRequiredError,
  PatientLookupNotFoundError,
  type LongitudinalRepository,
} from "./longitudinalRepository.js";
import {
  AUTH_FORGOT_RULES,
  AUTH_LOGIN_RULES,
  AUTH_MFA_RULES,
  AUTH_REGISTER_RULES,
  DOCTOR_PATIENT_LOOKUP_RULES,
  FixedWindowRateLimiter,
  type RateLimitDecision,
} from "./rateLimit.js";
import { ManagerPortalError, type ManagerRepository } from "./managerRepository.js";
import { MfaError, type MfaRepository } from "./mfaRepository.js";
import { NursePortalError, type NurseRepository } from "./nurseRepository.js";
import { OwnerPortalError, type OwnerRepository } from "./ownerRepository.js";
import {
  PharmacyInventoryError,
  type PharmacyInventoryRepository,
} from "./pharmacyInventoryRepository.js";
import { PharmacyPortalError, type PharmacyRepository } from "./pharmacyRepository.js";
import { PlatformPortalError, type PlatformRepository } from "./platformRepository.js";
import { paginateArray, parsePaginationParams } from "./pagination.js";
import { ReceptionPortalError, type ReceptionRepository } from "./receptionRepository.js";
import { StatelessCache } from "./redisCache.js";
import type { ReportRepository } from "./reportRepository.js";
import { RbacAuthorizationError } from "./rbac.js";
import { SecurityShield } from "./securityShield.js";
import {
  exportSpanToOtlp,
  formatTraceparent,
  generateSpanId,
  generateTraceId,
  getTraceContext,
  LatencyHistogram,
  normalizeRoutePattern,
  parseTraceparent,
  runWithTraceContext,
} from "./telemetry.js";
import { handleV3Routes } from "./v3Routes.js";
import {
  DuplicatePatientError,
  PatientIdAllocationError,
  type PatientRepository,
} from "./repository.js";
import {
  AssignNurseTaskSchema,
  BookPatientAppointmentSchema,
  CancelPatientAppointmentSchema,
  ChemistRegisterSchema,
  ConfirmLabReportUploadSchema,
  CreateAddendumSchema,
  CreateAppointmentSchema,
  CreateClinicBillSchema,
  CreateEncounterSchema,
  CreateFacilitySchema,
  CreateHistoryEntrySchema,
  CreateLabOrderSchema,
  CreatePrescriptionSchema,
  DoctorPatientLookupSchema,
  ForgotPasswordSchema,
  InitiateLabReportUploadSchema,
  InitiateReportUploadSchema,
  InsurerRegisterSchema,
  LabTechRegisterSchema,
  LoginSchema,
  MfaChallengeSchema,
  MfaEnrollSchema,
  MfaVerifySchema,
  OnboardDoctorSchema,
  OnboardStaffSchema,
  OwnerRegisterSchema,
  PatientRegisterSchema,
  PharmacyPatientLookupSchema,
  ReceptionBookAppointmentSchema,
  ReceptionPatientLookupSchema,
  ReceptionUpdateAppointmentStatusSchema,
  RecordBillPaymentSchema,
  RecordNurseVitalsSchema,
  RecordPrescriptionDispenseSchema,
  ResetPasswordSchema,
  RetractReportSchema,
  StartDoctorClinicSessionSchema,
  UnblockIpsSchema,
  UpdateDoctorAppointmentStatusSchema,
  UpdateAccountProfileSchema,
  UpdateDraftEncounterSchema,
  UpdateLabOrderStatusSchema,
  UpdateNurseTaskStatusSchema,
  UpdateOwnerMemberStatusSchema,
  UpdatePatientProfileSchema,
  UploadProfileAvatarSchema,
  VoidClinicBillSchema,
} from "./schemas.js";

const MAX_BODY_BYTES = 32 * 1024;
const MAX_AVATAR_JSON_BYTES = 252 * 1024;
const MAX_AVATAR_DECODED_BYTES = 180 * 1024;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DOCTOR_WORKSPACE_RE = /^\/api\/v1\/clinics\/([^/]+)\/doctor\/workspace$/;
const DOCTOR_PATIENT_LOOKUP_RE = /^\/api\/v1\/clinics\/([^/]+)\/doctor\/patients\/lookup$/;
const DOCTOR_LONGITUDINAL_RE =
  /^\/api\/v1\/clinics\/([^/]+)\/doctor\/patients\/([^/]+)\/longitudinal-record$/;
const DOCTOR_CREATE_ENCOUNTER_RE =
  /^\/api\/v1\/clinics\/([^/]+)\/doctor\/patients\/([^/]+)\/encounters$/;
const DOCTOR_ENCOUNTER_RE = /^\/api\/v1\/clinics\/([^/]+)\/doctor\/encounters\/([^/]+)$/;
const DOCTOR_FINALIZE_ENCOUNTER_RE =
  /^\/api\/v1\/clinics\/([^/]+)\/doctor\/encounters\/([^/]+)\/finalize$/;
const DOCTOR_ENCOUNTER_RX_RE =
  /^\/api\/v1\/clinics\/([^/]+)\/doctor\/encounters\/([^/]+)\/prescriptions$/;
const DOCTOR_REPORT_UPLOAD_INIT_RE =
  /^\/api\/v1\/clinics\/([^/]+)\/doctor\/encounters\/([^/]+)\/reports\/upload-url$/;
const DOCTOR_REPORT_CONFIRM_RE =
  /^\/api\/v1\/clinics\/([^/]+)\/doctor\/reports\/([^/]+)\/confirm$/;
const DOCTOR_REPORT_DOWNLOAD_RE =
  /^\/api\/v1\/clinics\/([^/]+)\/doctor\/reports\/([^/]+)\/download-url$/;
const DOCTOR_REPORT_RETRACT_RE =
  /^\/api\/v1\/clinics\/([^/]+)\/doctor\/reports\/([^/]+)\/retract$/;
const DOCTOR_HISTORY_ENTRY_RE =
  /^\/api\/v1\/clinics\/([^/]+)\/doctor\/patients\/([^/]+)\/history-entries$/;
const DOCTOR_APPOINTMENT_RE =
  /^\/api\/v1\/clinics\/([^/]+)\/doctor\/patients\/([^/]+)\/appointments$/;
const DOCTOR_NURSE_TASKS_RE =
  /^\/api\/v1\/clinics\/([^/]+)\/doctor\/patients\/([^/]+)\/nurse-tasks$/;
const DOCTOR_NURSE_OBS_RE =
  /^\/api\/v1\/clinics\/([^/]+)\/doctor\/patients\/([^/]+)\/nurse-observations$/;
const DOCTOR_LAB_ORDERS_RE =
  /^\/api\/v1\/clinics\/([^/]+)\/doctor\/patients\/([^/]+)\/lab-orders$/;
const LAB_ORDER_STATUS_RE = /^\/api\/v1\/lab\/orders\/([^/]+)$/;
const LAB_ORDER_UPLOAD_INIT_RE = /^\/api\/v1\/lab\/orders\/([^/]+)\/report\/upload-url$/;
const LAB_ORDER_UPLOAD_CONFIRM_RE =
  /^\/api\/v1\/lab\/orders\/([^/]+)\/report\/([^/]+)\/confirm$/;
const NURSE_TASK_PATCH_RE = /^\/api\/v1\/nurse\/tasks\/([^/]+)$/;
const PHARMACY_DISPENSE_RE = /^\/api\/v1\/pharmacy\/prescriptions\/([^/]+)\/dispense$/;
const RECEPTION_APPT_CHECKIN_RE =
  /^\/api\/v1\/reception\/appointments\/([^/]+)\/check-in$/;
const RECEPTION_APPT_STATUS_RE = /^\/api\/v1\/reception\/appointments\/([^/]+)$/;
const RECEPTION_BILL_PAY_RE = /^\/api\/v1\/reception\/bills\/([^/]+)\/pay$/;
const RECEPTION_BILL_VOID_RE = /^\/api\/v1\/reception\/bills\/([^/]+)\/void$/;
const DOCTOR_CLINIC_QUEUE_RE = /^\/api\/v1\/clinics\/([^/]+)\/doctor\/appointments$/;
const DOCTOR_CLINIC_APPT_STATUS_RE =
  /^\/api\/v1\/clinics\/([^/]+)\/doctor\/appointments\/([^/]+)$/;
const DOCTOR_ADDENDA_RE = /^\/api\/v1\/clinics\/([^/]+)\/doctor\/addenda$/;
const PORTAL_REVOKE_GRANT_RE = /^\/api\/v1\/portal\/access-grants\/([^/]+)\/revoke$/;
const PORTAL_REPORT_DOWNLOAD_RE = /^\/api\/v1\/portal\/reports\/([^/]+)\/download-url$/;
const PORTAL_CANCEL_APPT_RE = /^\/api\/v1\/portal\/appointments\/([^/]+)\/cancel$/;
const OWNER_FACILITY_STAFF_RE = /^\/api\/v1\/owner\/facilities\/([^/]+)\/staff$/;
const OWNER_FACILITY_DOCTORS_RE = /^\/api\/v1\/owner\/facilities\/([^/]+)\/doctors$/;
const OWNER_FACILITY_BILLS_RE = /^\/api\/v1\/owner\/facilities\/([^/]+)\/bills$/;
const OWNER_FACILITY_MEMBER_RE = /^\/api\/v1\/owner\/facilities\/([^/]+)\/members\/([^/]+)$/;
const PORTAL_READONLY_CLINICAL_RE =
  /^\/api\/v1\/portal\/(records|summary|encounters|history|prescriptions|reports|appointments)(\/.*)?$/;

export interface ApiAppDependencies {
  readonly auth: AuthGateway;
  readonly repo: PatientRepository;
  readonly doctorRepo: DoctorRepository;
  readonly longitudinalRepo: LongitudinalRepository;
  readonly clinicalRepo: ClinicalRepository;
  readonly reportRepo: ReportRepository;
  readonly bookingRepo?: BookingRepository;
  readonly ownerRepo?: OwnerRepository;
  readonly nurseRepo?: NurseRepository;
  readonly pharmacyRepo?: PharmacyRepository;
  readonly receptionRepo?: ReceptionRepository;
  readonly labRepo?: LabRepository;
  readonly billingRepo?: BillingRepository;
  readonly consentFamilyRepo?: ConsentFamilyRepository;
  readonly managerRepo?: ManagerRepository;
  readonly pharmacyInventoryRepo?: PharmacyInventoryRepository;
  readonly financialsRepo?: FinancialsRepository;
  readonly platformRepo?: PlatformRepository;
  readonly insuranceRepo?: InsuranceRepository;
  readonly mfaRepo?: MfaRepository;
  readonly profileAvatarRepo?: ProfileAvatarRepository;
  readonly enforceDoctorMfa?: boolean;
  readonly enforcePrivilegedMfa?: boolean;
  readonly requireWriteConsentOtp?: boolean;
  readonly securityShield?: SecurityShield;
  readonly cache?: StatelessCache;
  readonly idempotencyStore?: IdempotencyStore;
  readonly jobQueue?: BackgroundJobQueue;
  readonly latencyHistogram?: LatencyHistogram;
  readonly circuitBreakers?: CircuitBreakerRegistry;
  readonly requestTimeoutMs?: number;
  readonly rateLimiter: FixedWindowRateLimiter;
  readonly backendHealthCheck: () => Promise<boolean>;
  readonly appUrl: string;
}

function getHeader(req: IncomingMessage, name: string): string {
  const val = req.headers[name.toLowerCase()];
  if (Array.isArray(val)) return val[0] ?? "";
  return val ?? "";
}

function resolveRequestId(req: IncomingMessage): string {
  const incoming = getHeader(req, "x-request-id").trim();
  return UUID_RE.test(incoming) ? incoming : randomUUID();
}

function resolveClientIp(req: IncomingMessage): string {
  const xff = getHeader(req, "x-forwarded-for");
  const first = xff.split(",")[0]?.trim();
  if (first) return first.slice(0, 64);
  return (req.socket.remoteAddress ?? "unknown").slice(0, 64);
}

function hashSessionCookieToken(cookieHeader: string): string {
  const match = cookieHeader.match(/amplifygen3\.session_token=([^;\s]+)/);
  const raw = match?.[1] ?? "anonymous";
  return createHash("sha256").update(raw).digest("hex");
}

function applySecurityHeaders(res: ServerResponse, requestId: string): void {
  const trace = getTraceContext();
  if (trace) {
    res.setHeader("X-Trace-Id", trace.traceId);
    res.setHeader("traceparent", formatTraceparent(trace.traceId, trace.spanId));
  }
  res.setHeader("X-Request-Id", requestId);
  res.setHeader("Strict-Transport-Security", "max-age=63072000; includeSubDomains; preload");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  );
  res.setHeader(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  );
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.setHeader("X-Permitted-Cross-Domain-Policies", "none");
  res.setHeader("Cache-Control", "no-store, private");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
}

function applyRateLimitHeaders(res: ServerResponse, decision: RateLimitDecision): void {
  res.setHeader("X-RateLimit-Limit", String(decision.limit));
  res.setHeader("X-RateLimit-Remaining", String(decision.remaining));
  res.setHeader("X-RateLimit-Reset", String(decision.resetEpoch));
  if (!decision.allowed) {
    res.setHeader("Retry-After", String(decision.retryAfter));
  }
}

function sendJsonBase(
  res: ServerResponse,
  statusCode: number,
  body: unknown,
  requestId: string,
  acceptEncoding = "",
  durationMs?: number,
): void {
  applySecurityHeaders(res, requestId);
  if (durationMs !== undefined) {
    res.setHeader("Server-Timing", `app;dur=${durationMs.toFixed(2)}`);
  }
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  const raw = Buffer.from(JSON.stringify(body), "utf8");
  const encoding = raw.length >= MIN_COMPRESS_BYTES ? chooseEncoding(acceptEncoding) : null;
  if (encoding) {
    const compressed = compressBufferSync(raw, encoding);
    res.setHeader("Content-Encoding", encoding);
    res.setHeader("Vary", "Accept-Encoding");
    res.end(compressed);
    return;
  }
  res.end(raw);
}

function sendProblemBase(
  res: ServerResponse,
  params: {
    status: number;
    code: string;
    title: string;
    detail: string;
    instance: string;
    requestId: string;
    durationMs?: number;
    extra?: Record<string, unknown>;
  },
): void {
  applySecurityHeaders(res, params.requestId);
  if (params.durationMs !== undefined) {
    res.setHeader("Server-Timing", `app;dur=${params.durationMs.toFixed(2)}`);
  }
  res.statusCode = params.status;
  res.setHeader("Content-Type", "application/problem+json; charset=utf-8");
  res.end(
    JSON.stringify({
      type: `https://nammaarogya.app/errors/${params.code.toLowerCase()}`,
      code: params.code,
      title: params.title,
      status: params.status,
      detail: params.detail,
      instance: params.instance,
      request_id: params.requestId,
      ...(params.extra ?? {}),
    }),
  );
}

function formatZodError(err: ZodError): string {
  const first = err.issues[0];
  if (!first) return "Request payload validation failed.";
  const path = first.path.length > 0 ? `${first.path.join(".")}: ` : "";
  return `${path}${first.message}`;
}

class WafIpsBlockedError extends Error {
  constructor(
    readonly statusCode: 400 | 403 | 405 | 413,
    readonly code: string,
    readonly title: string,
    message: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "WafIpsBlockedError";
  }
}

async function readJsonBody(
  req: IncomingMessage,
  inspectCtx?: {
    securityShield: SecurityShield;
    pathname: string;
    clientIp: string;
    requestId: string;
  },
  maxBytes: number = MAX_BODY_BYTES,
): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new AuthGatewayError(
        413,
        "PAYLOAD_TOO_LARGE",
        "Request payload too large",
        "Request body exceeds maximum permitted size.",
      );
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) return {};
  if (inspectCtx) {
    const bodyCheck = inspectCtx.securityShield.inspectJsonBodyText({
      bodyText: text,
      pathname: inspectCtx.pathname,
      clientIp: inspectCtx.clientIp,
      requestId: inspectCtx.requestId,
    });
    if (!bodyCheck.allowed) {
      throw new WafIpsBlockedError(
        bodyCheck.status,
        bodyCheck.code,
        bodyCheck.title,
        bodyCheck.detail,
        bodyCheck.retryAfterSeconds,
      );
    }
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new AuthGatewayError(
      400,
      "INVALID_JSON",
      "Malformed JSON body",
      "Request body must be valid JSON.",
    );
  }
}

export function createApiRequestHandler(deps: ApiAppDependencies) {
  const circuitBreakers = deps.circuitBreakers ?? new CircuitBreakerRegistry();
  const cache = deps.cache ?? new StatelessCache({ registry: circuitBreakers });
  const idempotencyStore = deps.idempotencyStore ?? new InMemoryIdempotencyStore();
  const jobQueue = deps.jobQueue ?? new BackgroundJobQueue();
  const latencyHistogram = deps.latencyHistogram ?? new LatencyHistogram();
  const requestTimeoutMs = deps.requestTimeoutMs ?? 25_000;
  const defaultProfileAvatarRepo = new InMemoryProfileAvatarRepository();

  if (deps.platformRepo?.recordSecurityEvent) {
    const recordSecurityEvent = deps.platformRepo.recordSecurityEvent.bind(deps.platformRepo);
    jobQueue.registerHandler("siem.persist_security_event", async (payload) => {
      await recordSecurityEvent({
        eventType: String(payload.eventType),
        severity: payload.severity as "low" | "medium" | "high" | "critical",
        actorUserId: (payload.actorUserId as string | null) ?? null,
        clinicId: (payload.clinicId as string | null) ?? null,
        clientIp: String(payload.clientIp ?? "unknown"),
        requestId: String(payload.requestId ?? randomUUID()),
        details: (payload.details as Record<string, unknown>) ?? {},
      });
    });
  }

  const securityShield =
    deps.securityShield ??
    new SecurityShield({
      onPersistEvent: deps.platformRepo?.recordSecurityEvent
        ? async (ev) => {
            await jobQueue.enqueue("siem.persist_security_event", {
              eventType: ev.eventType,
              severity: ev.severity,
              actorUserId: ev.actorUserId ?? null,
              clinicId: ev.clinicId ?? null,
              clientIp: ev.clientIp,
              requestId: ev.requestId,
              details: ev.details,
            });
          }
        : undefined,
    });

  return async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const requestId = resolveRequestId(req);
    const clientIp = resolveClientIp(req);
    const method = (req.method ?? "GET").toUpperCase();
    const urlObj = new URL(req.url ?? "/", "http://localhost");
    const pathname = urlObj.pathname;
    const acceptEncoding = getHeader(req, "accept-encoding");
    const startHr = process.hrtime.bigint();
    const startTimeUnixNano = (BigInt(Date.now()) * 1_000_000n).toString();
    const parsedTrace = parseTraceparent(getHeader(req, "traceparent"));
    const traceCtx = {
      traceId: parsedTrace?.traceId ?? generateTraceId(),
      spanId: generateSpanId(),
      parentSpanId: parsedTrace?.parentSpanId ?? null,
      requestId,
    };

    const elapsedMs = () => Number(process.hrtime.bigint() - startHr) / 1_000_000;
    const sendJson = (targetRes: ServerResponse, status: number, body: unknown, reqId: string) =>
      sendJsonBase(targetRes, status, body, reqId, acceptEncoding, elapsedMs());
    const sendProblem = (
      targetRes: ServerResponse,
      params: Parameters<typeof sendProblemBase>[1],
    ) => sendProblemBase(targetRes, { ...params, durationMs: elapsedMs() });

    const readShieldedJson = (incoming: IncomingMessage) =>
      readJsonBody(incoming, { securityShield, pathname, clientIp, requestId });

    return runWithTraceContext(traceCtx, async () => {
      let timeoutTimer: NodeJS.Timeout | undefined;
      try {
        const timeoutPromise = new Promise<never>((_, reject) => {
          timeoutTimer = setTimeout(() => {
            reject(
              new AuthGatewayError(
                504,
                "GATEWAY_TIMEOUT",
                "Request timed out",
                "The server timed out while completing this request. Please retry.",
              ),
            );
          }, requestTimeoutMs);
        });

        await Promise.race([
          (async () => {
            try {
      const headCheck = securityShield.inspectRequestHead({
        method,
        rawUrl: req.url ?? "/",
        pathname,
        contentLengthHeader: getHeader(req, "content-length"),
        clientIp,
        requestId,
      });
      if (!headCheck.allowed) {
        if (headCheck.retryAfterSeconds) {
          res.setHeader("Retry-After", String(headCheck.retryAfterSeconds));
        }
        sendProblem(res, {
          status: headCheck.status,
          code: headCheck.code,
          title: headCheck.title,
          detail: headCheck.detail,
          instance: pathname,
          requestId,
        });
        return;
      }
      // Health checks (unthrottled liveness & readiness)
      if (method === "GET" && (pathname === "/api/v1/health/live" || pathname === "/health/live")) {
        sendJson(res, 200, { status: "ok" }, requestId);
        return;
      }

      if (method === "GET" && (pathname === "/api/v1/health/ready" || pathname === "/health/ready")) {
        const [dbOk, backendOk] = await Promise.all([
          deps.repo.checkReady(),
          deps.backendHealthCheck(),
        ]);
        const ready = dbOk && backendOk;
        sendJson(
          res,
          ready ? 200 : 503,
          {
            status: ready ? "ready" : "degraded",
            checks: {
              database: dbOk ? "ok" : "unavailable",
              rate_limiter: backendOk ? "ok" : "unavailable",
            },
          },
          requestId,
        );
        return;
      }

      // POST /api/v1/auth/patient/register
      if (method === "POST" && pathname === "/api/v1/auth/patient/register") {
        const rl = deps.rateLimiter.checkAndIncrement(
          `ip:${clientIp}:auth_register`,
          AUTH_REGISTER_RULES,
        );
        applyRateLimitHeaders(res, rl);
        if (!rl.allowed) {
          sendProblem(res, {
            status: rl.statusCode,
            code: rl.statusCode === 503 ? "RATE_LIMITER_UNAVAILABLE" : "RATE_LIMITED",
            title: rl.statusCode === 503 ? "Service temporarily unavailable" : "Too many requests",
            detail:
              rl.statusCode === 503
                ? "Security rate-limit protection is temporarily unavailable. Retry shortly."
                : "Rate limit exceeded. Wait for Retry-After seconds before retrying.",
            instance: pathname,
            requestId,
          });
          return;
        }

        const raw = await readJsonBody(req);
        const parsed = PatientRegisterSchema.safeParse(raw);
        if (!parsed.success) {
          sendProblem(res, {
            status: 422,
            code: "VALIDATION_ERROR",
            title: "Validation failed",
            detail: formatZodError(parsed.error),
            instance: pathname,
            requestId,
          });
          return;
        }

        const input = parsed.data;
        const signup = await deps.auth.signUpWithEmail({
          email: input.email,
          password: input.password,
          fullName: input.full_name,
        });

        let patient;
        try {
          patient = await deps.repo.createRegisteredPatient({
            userId: signup.user.id,
            email: signup.user.email,
            fullName: input.full_name,
            contactNumber: input.contact_number,
            permanentAddress: input.permanent_address,
            preferredLocale: input.preferred_locale,
            consentVersion: input.consent_version,
            requestId,
            clientIp,
          });
        } catch (err) {
          await deps.auth.deleteUserBestEffort(signup.user.id);
          if (err instanceof DuplicatePatientError) {
            sendProblem(res, {
              status: 409,
              code: "EMAIL_ALREADY_REGISTERED",
              title: "Account already exists",
              detail: "An account with this email address already exists. Sign in or reset password.",
              instance: pathname,
              requestId,
            });
            return;
          }
          if (err instanceof PatientIdAllocationError) {
            sendProblem(res, {
              status: 503,
              code: "PATIENT_ID_ALLOCATION_FAILED",
              title: "Registration temporarily unavailable",
              detail: "Unable to allocate a unique Namma Arogya Patient ID. Please retry.",
              instance: pathname,
              requestId,
            });
            return;
          }
          throw err;
        }

        if (signup.setCookieHeader) {
          res.setHeader("Set-Cookie", signup.setCookieHeader);
        }

        sendJson(
          res,
          201,
          {
            session_active: signup.sessionActive,
            email_verification_required: !signup.sessionActive,
            access_token: null,
            session_binding_token: null,
            token_type: "cookie",
            expires_in: null,
            aal: signup.sessionActive ? "aal1" : null,
            active_clinic_id: null,
            active_clinic_session_version: 0,
            patient,
            message: signup.sessionActive
              ? "Registration successful. Your Namma Arogya Patient ID has been generated."
              : "Registration complete. Check your email to verify your account, then sign in to open your Namma Arogya Patient Portal.",
          },
          requestId,
        );
        return;
      }

      // POST /api/v1/auth/owner/register (Track C Module 1: Clinic/Hospital Owner + first licensed facility)
      if (method === "POST" && pathname === "/api/v1/auth/owner/register") {
        const rl = deps.rateLimiter.checkAndIncrement(
          `ip:${clientIp}:auth_register`,
          AUTH_REGISTER_RULES,
        );
        applyRateLimitHeaders(res, rl);
        if (!rl.allowed) {
          sendProblem(res, {
            status: rl.statusCode,
            code: rl.statusCode === 503 ? "RATE_LIMITER_UNAVAILABLE" : "RATE_LIMITED",
            title: "Too many requests",
            detail: "Rate limit exceeded. Wait for Retry-After seconds before retrying.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const raw = await readJsonBody(req);
        const parsed = OwnerRegisterSchema.safeParse(raw);
        if (!parsed.success) {
          sendProblem(res, {
            status: 422,
            code: "VALIDATION_ERROR",
            title: "Validation failed",
            detail: formatZodError(parsed.error),
            instance: pathname,
            requestId,
          });
          return;
        }
        if (!deps.ownerRepo) {
          sendProblem(res, {
            status: 503,
            code: "OWNER_PORTAL_UNAVAILABLE",
            title: "Facility registration unavailable",
            detail: "Facility owner service is not configured.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const input = parsed.data;
        const signup = await deps.auth.signUpWithEmail({
          email: input.email,
          password: input.password,
          fullName: input.owner_full_name,
        });

        let registered;
        try {
          registered = await deps.ownerRepo.registerOwnerAndFirstFacility({
            ownerUserId: signup.user.id,
            ownerFullName: input.owner_full_name,
            ownerPhone: input.contact_phone,
            facilityName: input.facility_name,
            facilityType: input.facility_type,
            licenseNumber: input.license_number,
            city: input.city,
            state: input.state,
            addressLine: input.address_line,
            facilityPhone: input.facility_phone,
            requestId,
            clientIp,
          });
        } catch (err) {
          await deps.auth.deleteUserBestEffort(signup.user.id);
          throw err;
        }

        if (signup.setCookieHeader) {
          res.setHeader("Set-Cookie", signup.setCookieHeader);
        }
        sendJson(
          res,
          201,
          {
            session_active: signup.sessionActive,
            email_verification_required: !signup.sessionActive,
            portal_role: "owner",
            owner: registered.owner,
            facility: registered.facility,
            message: signup.sessionActive
              ? "Clinic / hospital registered successfully. Opening your Facility Owner Portal."
              : "Registration complete. Confirm your email before signing into the Owner Portal.",
          },
          requestId,
        );
        return;
      }

      // POST /api/v1/auth/insurer/register (Module F: Health Insurance Underwriter Portal — 10th Portal)
      if (method === "POST" && pathname === "/api/v1/auth/insurer/register") {
        const rl = deps.rateLimiter.checkAndIncrement(
          `ip:${clientIp}:auth_register`,
          AUTH_REGISTER_RULES,
        );
        applyRateLimitHeaders(res, rl);
        if (!rl.allowed) {
          sendProblem(res, {
            status: rl.statusCode,
            code: rl.statusCode === 503 ? "RATE_LIMITER_UNAVAILABLE" : "RATE_LIMITED",
            title: "Too many requests",
            detail: "Rate limit exceeded. Wait for Retry-After seconds before retrying.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const raw = await readJsonBody(req);
        const parsed = InsurerRegisterSchema.safeParse(raw);
        if (!parsed.success) {
          sendProblem(res, {
            status: 422,
            code: "VALIDATION_ERROR",
            title: "Validation failed",
            detail: formatZodError(parsed.error),
            instance: pathname,
            requestId,
          });
          return;
        }
        if (!deps.insuranceRepo) {
          sendProblem(res, {
            status: 503,
            code: "INSURANCE_PORTAL_UNAVAILABLE",
            title: "Health insurance registration unavailable",
            detail: "Health insurance service is not configured.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const input = parsed.data;
        const signup = await deps.auth.signUpWithEmail({
          email: input.email,
          password: input.password,
          fullName: input.underwriter_full_name,
        });

        let insurerProfile;
        try {
          insurerProfile = await deps.insuranceRepo.registerInsurer({
            userId: signup.user.id,
            companyName: input.company_name,
            underwriterFullName: input.underwriter_full_name,
            irdaiRegistrationNumber: input.irdai_registration_number,
            contactPhone: input.contact_phone,
            requestId,
            clientIp,
          });
        } catch (err) {
          await deps.auth.deleteUserBestEffort(signup.user.id);
          throw err;
        }

        if (signup.setCookieHeader) {
          res.setHeader("Set-Cookie", signup.setCookieHeader);
        }
        sendJson(
          res,
          201,
          {
            session_active: signup.sessionActive,
            email_verification_required: !signup.sessionActive,
            portal_role: "insurer",
            insurer: insurerProfile,
            message: signup.sessionActive
              ? "Health insurer account registered successfully."
              : "Registration complete. Confirm your email before signing into the Health Insurance Portal.",
          },
          requestId,
        );
        return;
      }

      // POST /api/v1/auth/pharmacy/register (Standalone Chemist / Pharmacy Store Self-Registration)
      if (method === "POST" && pathname === "/api/v1/auth/pharmacy/register") {
        const rl = deps.rateLimiter.checkAndIncrement(
          `ip:${clientIp}:auth_register`,
          AUTH_REGISTER_RULES,
        );
        applyRateLimitHeaders(res, rl);
        if (!rl.allowed) {
          sendProblem(res, {
            status: rl.statusCode,
            code: rl.statusCode === 503 ? "RATE_LIMITER_UNAVAILABLE" : "RATE_LIMITED",
            title: "Too many requests",
            detail: "Rate limit exceeded. Wait for Retry-After seconds before retrying.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const raw = await readShieldedJson(req);
        const parsed = ChemistRegisterSchema.safeParse(raw);
        if (!parsed.success) {
          sendProblem(res, {
            status: 422,
            code: "VALIDATION_ERROR",
            title: "Validation failed",
            detail: formatZodError(parsed.error),
            instance: pathname,
            requestId,
          });
          return;
        }
        if (!deps.pharmacyRepo) {
          sendProblem(res, {
            status: 503,
            code: "PHARMACY_PORTAL_UNAVAILABLE",
            title: "Pharmacy registration unavailable",
            detail: "Pharmacy service is not configured.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const input = parsed.data;
        const signup = await deps.auth.signUpWithEmail({
          email: input.email,
          password: input.password,
          fullName: input.full_name,
        });

        let registered;
        try {
          registered = await deps.pharmacyRepo.registerStandaloneChemist({
            userId: signup.user.id,
            fullName: input.full_name,
            contactPhone: input.contact_phone,
            storeName: input.store_name,
            storeAddress: input.store_address,
            city: input.city,
            state: input.state,
            licenseNumber: input.license_number,
            gstinNumber: input.gstin_number,
            requestId,
            clientIp,
          });
        } catch (err) {
          await deps.auth.deleteUserBestEffort(signup.user.id);
          throw err;
        }

        if (signup.setCookieHeader) {
          res.setHeader("Set-Cookie", signup.setCookieHeader);
        }
        sendJson(
          res,
          201,
          {
            session_active: signup.sessionActive,
            email_verification_required: !signup.sessionActive,
            portal_role: "pharmacist",
            pharmacist: registered.pharmacist,
            store: registered.store,
            message: signup.sessionActive
              ? "Pharmacy store registered successfully. Opening your Pharmacy Portal."
              : "Registration complete. Confirm your email before signing into the Pharmacy Portal.",
          },
          requestId,
        );
        return;
      }

      // POST /api/v1/auth/lab/register (Standalone / External Lab Technician Self-Registration)
      if (method === "POST" && pathname === "/api/v1/auth/lab/register") {
        const rl = deps.rateLimiter.checkAndIncrement(
          `ip:${clientIp}:auth_register`,
          AUTH_REGISTER_RULES,
        );
        applyRateLimitHeaders(res, rl);
        if (!rl.allowed) {
          sendProblem(res, {
            status: rl.statusCode,
            code: rl.statusCode === 503 ? "RATE_LIMITER_UNAVAILABLE" : "RATE_LIMITED",
            title: "Too many requests",
            detail: "Rate limit exceeded. Wait for Retry-After seconds before retrying.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const raw = await readShieldedJson(req);
        const parsed = LabTechRegisterSchema.safeParse(raw);
        if (!parsed.success) {
          sendProblem(res, {
            status: 422,
            code: "VALIDATION_ERROR",
            title: "Validation failed",
            detail: formatZodError(parsed.error),
            instance: pathname,
            requestId,
          });
          return;
        }
        if (!deps.labRepo) {
          sendProblem(res, {
            status: 503,
            code: "LAB_PORTAL_UNAVAILABLE",
            title: "Lab registration unavailable",
            detail: "Lab technician service is not configured.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const input = parsed.data;
        const signup = await deps.auth.signUpWithEmail({
          email: input.email,
          password: input.password,
          fullName: input.full_name,
        });

        let registered;
        try {
          registered = await deps.labRepo.registerExternalLabTechnician({
            userId: signup.user.id,
            fullName: input.full_name,
            contactPhone: input.contact_phone,
            labName: input.lab_name,
            licenseNumber: input.license_number,
            isExternalLab: input.is_external_lab,
            labAddress: input.lab_address,
            city: input.city,
            state: input.state,
            requestId,
            clientIp,
          });
        } catch (err) {
          await deps.auth.deleteUserBestEffort(signup.user.id);
          throw err;
        }

        if (signup.setCookieHeader) {
          res.setHeader("Set-Cookie", signup.setCookieHeader);
        }
        sendJson(
          res,
          201,
          {
            session_active: signup.sessionActive,
            email_verification_required: !signup.sessionActive,
            portal_role: "lab_technician",
            technician: registered.technician,
            lab: registered.lab,
            message: signup.sessionActive
              ? "Diagnostic lab technician registered successfully. Opening your Lab Portal."
              : "Registration complete. Confirm your email before signing into the Lab Portal.",
          },
          requestId,
        );
        return;
      }

      // POST /api/v1/auth/login
      if (method === "POST" && pathname === "/api/v1/auth/login") {
        const rl = deps.rateLimiter.checkAndIncrement(`ip:${clientIp}:auth_login`, AUTH_LOGIN_RULES);
        applyRateLimitHeaders(res, rl);
        if (!rl.allowed) {
          securityShield.recordBehavioralSignal({
            clientIp,
            eventType: "auth_login_rate_limited",
            severity: "high",
            weight: 25,
            path: pathname,
            requestId,
          });
          sendProblem(res, {
            status: rl.statusCode,
            code: rl.statusCode === 503 ? "RATE_LIMITER_UNAVAILABLE" : "RATE_LIMITED",
            title: rl.statusCode === 503 ? "Service temporarily unavailable" : "Too many requests",
            detail: "Rate limit exceeded. Wait for Retry-After seconds before retrying.",
            instance: pathname,
            requestId,
          });
          return;
        }

        const raw = await readShieldedJson(req);
        const parsed = LoginSchema.safeParse(raw);
        if (!parsed.success) {
          sendProblem(res, {
            status: 422,
            code: "VALIDATION_ERROR",
            title: "Validation failed",
            detail: formatZodError(parsed.error),
            instance: pathname,
            requestId,
          });
          return;
        }

        let result;
        try {
          result = await deps.auth.signInWithEmail({
            email: parsed.data.email,
            password: parsed.data.password,
          });
        } catch (authErr) {
          securityShield.recordBehavioralSignal({
            clientIp,
            eventType: "auth_login_failed",
            severity: "low",
            weight: 4,
            path: pathname,
            requestId,
          });
          throw authErr;
        }
        const doctorCtx = await deps.doctorRepo.getDoctorContext(result.user.id);
        const isVerifiedDoctor = doctorCtx.profile?.verification_status === "verified";
        const ownerProfile = deps.ownerRepo
          ? await deps.ownerRepo.getOwnerProfile(result.user.id)
          : null;
        const isActiveOwner = ownerProfile?.status === "active";
        const nurseCtx = deps.nurseRepo
          ? await deps.nurseRepo.getNurseContext(result.user.id)
          : { profile: null, clinics: [] };
        const isActiveNurse =
          nurseCtx.profile?.verification_status === "verified" && nurseCtx.clinics.length > 0;
        const pharmacistCtx = deps.pharmacyRepo
          ? await deps.pharmacyRepo.getPharmacistContext(result.user.id)
          : { profile: null, clinics: [] };
        const isActivePharmacist =
          pharmacistCtx.profile?.verification_status === "verified" &&
          pharmacistCtx.clinics.length > 0;
        const receptionCtx = deps.receptionRepo
          ? await deps.receptionRepo.getReceptionistContext(result.user.id)
          : { profile: null, clinics: [] };
        const isActiveReceptionist =
          receptionCtx.profile?.verification_status === "verified" &&
          receptionCtx.clinics.length > 0;
        const labCtx = deps.labRepo
          ? await deps.labRepo.getLabTechContext(result.user.id)
          : { profile: null, clinics: [] };
        const isActiveLabTech =
          labCtx.profile?.verification_status === "verified" && labCtx.clinics.length > 0;
        const managerCtx = deps.managerRepo
          ? await deps.managerRepo.getManagerContext(result.user.id)
          : { profile: null, clinics: [] };
        const isActiveManager =
          managerCtx.profile?.verification_status === "verified" &&
          managerCtx.clinics.length > 0;
        const platformAdmin = deps.platformRepo
          ? await deps.platformRepo.getPlatformAdminContext(result.user.id)
          : null;
        const isPlatformAdmin = platformAdmin?.status === "active";
        const insurerProfile = deps.insuranceRepo
          ? await deps.insuranceRepo.getInsurerContext(result.user.id)
          : null;
        const isActiveInsurer = insurerProfile?.verification_status === "verified";
        const requestedPortal = parsed.data.portal_role;
        const actualPortalLabel = isPlatformAdmin
          ? "platform_admin"
          : isVerifiedDoctor
            ? "doctor"
            : isActiveOwner
              ? "owner"
              : isActiveManager
                ? "manager"
                : isActiveNurse
                  ? "nurse"
                  : isActivePharmacist
                    ? "pharmacist"
                    : isActiveReceptionist
                      ? "receptionist"
                      : isActiveLabTech
                        ? "lab_technician"
                        : isActiveInsurer
                          ? "insurer"
                          : "patient";

        if (requestedPortal === "insurer" && !isActiveInsurer) {
          const issuedCookiePair = result.setCookieHeader.split(";")[0] ?? "";
          const clearCookies = await deps.auth.signOutSession(issuedCookiePair);
          res.setHeader("Set-Cookie", clearCookies);
          console.warn(
            JSON.stringify({
              level: "warn",
              event: "auth_portal_role_mismatch",
              request_id: requestId,
              requested_portal: "insurer",
              actual_portal: actualPortalLabel,
            }),
          );
          sendProblem(res, {
            status: 403,
            code: "PORTAL_ROLE_MISMATCH",
            title: "Health Insurance portal access denied",
            detail:
              "This account is not a verified Health Insurance underwriter. Select your assigned portal to sign in.",
            instance: pathname,
            requestId,
          });
          return;
        }

        if (requestedPortal === "platform_admin" && !isPlatformAdmin) {
          const issuedCookiePair = result.setCookieHeader.split(";")[0] ?? "";
          const clearCookies = await deps.auth.signOutSession(issuedCookiePair);
          res.setHeader("Set-Cookie", clearCookies);
          console.warn(
            JSON.stringify({
              level: "warn",
              event: "auth_portal_role_mismatch",
              request_id: requestId,
              requested_portal: "platform_admin",
              actual_portal: actualPortalLabel,
            }),
          );
          sendProblem(res, {
            status: 403,
            code: "PORTAL_ROLE_MISMATCH",
            title: "Platform governance access denied",
            detail:
              "This account does not have active Platform Admin governance privileges.",
            instance: pathname,
            requestId,
          });
          return;
        }

        if (requestedPortal === "manager" && !isActiveManager) {
          const issuedCookiePair = result.setCookieHeader.split(";")[0] ?? "";
          const clearCookies = await deps.auth.signOutSession(issuedCookiePair);
          res.setHeader("Set-Cookie", clearCookies);
          console.warn(
            JSON.stringify({
              level: "warn",
              event: "auth_portal_role_mismatch",
              request_id: requestId,
              requested_portal: "manager",
              actual_portal: actualPortalLabel,
            }),
          );
          sendProblem(res, {
            status: 403,
            code: "PORTAL_ROLE_MISMATCH",
            title: "Manager portal access denied",
            detail:
              "This account does not have an active Hospital / Clinic Manager assignment. Select your assigned portal to sign in.",
            instance: pathname,
            requestId,
          });
          return;
        }

        if (requestedPortal === "lab_technician" && !isActiveLabTech) {
          const issuedCookiePair = result.setCookieHeader.split(";")[0] ?? "";
          const clearCookies = await deps.auth.signOutSession(issuedCookiePair);
          res.setHeader("Set-Cookie", clearCookies);
          console.warn(
            JSON.stringify({
              level: "warn",
              event: "auth_portal_role_mismatch",
              request_id: requestId,
              requested_portal: "lab_technician",
              actual_portal: actualPortalLabel,
            }),
          );
          sendProblem(res, {
            status: 403,
            code: "PORTAL_ROLE_MISMATCH",
            title: "Lab portal access denied",
            detail:
              "This account does not have an active lab technician assignment. Select your assigned portal to sign in.",
            instance: pathname,
            requestId,
          });
          return;
        }

        if (requestedPortal === "receptionist" && !isActiveReceptionist) {
          const issuedCookiePair = result.setCookieHeader.split(";")[0] ?? "";
          const clearCookies = await deps.auth.signOutSession(issuedCookiePair);
          res.setHeader("Set-Cookie", clearCookies);
          console.warn(
            JSON.stringify({
              level: "warn",
              event: "auth_portal_role_mismatch",
              request_id: requestId,
              requested_portal: "receptionist",
              actual_portal: actualPortalLabel,
            }),
          );
          sendProblem(res, {
            status: 403,
            code: "PORTAL_ROLE_MISMATCH",
            title: "Reception portal access denied",
            detail:
              "This account does not have an active receptionist assignment. Select your assigned portal to sign in.",
            instance: pathname,
            requestId,
          });
          return;
        }

        if (requestedPortal === "pharmacist" && !isActivePharmacist) {
          const issuedCookiePair = result.setCookieHeader.split(";")[0] ?? "";
          const clearCookies = await deps.auth.signOutSession(issuedCookiePair);
          res.setHeader("Set-Cookie", clearCookies);
          console.warn(
            JSON.stringify({
              level: "warn",
              event: "auth_portal_role_mismatch",
              request_id: requestId,
              requested_portal: "pharmacist",
              actual_portal: actualPortalLabel,
            }),
          );
          sendProblem(res, {
            status: 403,
            code: "PORTAL_ROLE_MISMATCH",
            title: "Pharmacy portal access denied",
            detail:
              "This account does not have an active pharmacist assignment. Select your assigned portal to sign in.",
            instance: pathname,
            requestId,
          });
          return;
        }

        if (requestedPortal === "nurse" && !isActiveNurse) {
          const issuedCookiePair = result.setCookieHeader.split(";")[0] ?? "";
          const clearCookies = await deps.auth.signOutSession(issuedCookiePair);
          res.setHeader("Set-Cookie", clearCookies);
          console.warn(
            JSON.stringify({
              level: "warn",
              event: "auth_portal_role_mismatch",
              request_id: requestId,
              requested_portal: "nurse",
              actual_portal: actualPortalLabel,
            }),
          );
          sendProblem(res, {
            status: 403,
            code: "PORTAL_ROLE_MISMATCH",
            title: "Nurse portal access denied",
            detail:
              "This account does not have an active clinic nurse assignment. Select your assigned portal to sign in.",
            instance: pathname,
            requestId,
          });
          return;
        }

        if (requestedPortal === "owner" && !isActiveOwner) {
          const issuedCookiePair = result.setCookieHeader.split(";")[0] ?? "";
          const clearCookies = await deps.auth.signOutSession(issuedCookiePair);
          res.setHeader("Set-Cookie", clearCookies);
          console.warn(
            JSON.stringify({
              level: "warn",
              event: "auth_portal_role_mismatch",
              request_id: requestId,
              requested_portal: "owner",
              actual_portal: actualPortalLabel,
            }),
          );
          sendProblem(res, {
            status: 403,
            code: "PORTAL_ROLE_MISMATCH",
            title: "Clinic owner portal access denied",
            detail:
              "This account is not registered as a Clinic or Hospital Owner. Select your assigned portal to sign in.",
            instance: pathname,
            requestId,
          });
          return;
        }

        if (requestedPortal === "doctor" && !isVerifiedDoctor) {
          const issuedCookiePair = result.setCookieHeader.split(";")[0] ?? "";
          const clearCookies = await deps.auth.signOutSession(issuedCookiePair);
          res.setHeader("Set-Cookie", clearCookies);
          console.warn(
            JSON.stringify({
              level: "warn",
              event: "auth_portal_role_mismatch",
              request_id: requestId,
              requested_portal: "doctor",
              actual_portal: actualPortalLabel,
            }),
          );
          sendProblem(res, {
            status: 403,
            code: "PORTAL_ROLE_MISMATCH",
            title: "Doctor portal access denied",
            detail:
              "This account is not a verified Namma Arogya doctor. Please select your assigned portal to sign in.",
            instance: pathname,
            requestId,
          });
          return;
        }

        if (requestedPortal === "patient") {
          const patientProfile =
            isPlatformAdmin ||
            isVerifiedDoctor ||
            isActiveOwner ||
            isActiveManager ||
            isActiveNurse ||
            isActivePharmacist ||
            isActiveReceptionist ||
            isActiveLabTech ||
            isActiveInsurer
              ? null
              : await deps.repo.getPatientProfile({
                  userId: result.user.id,
                  email: result.user.email,
                  requestId,
                  clientIp,
                });
          if (
            isPlatformAdmin ||
            isVerifiedDoctor ||
            isActiveOwner ||
            isActiveManager ||
            isActiveNurse ||
            isActivePharmacist ||
            isActiveReceptionist ||
            isActiveLabTech ||
            isActiveInsurer ||
            !patientProfile
          ) {
            const issuedCookiePair = result.setCookieHeader.split(";")[0] ?? "";
            const clearCookies = await deps.auth.signOutSession(issuedCookiePair);
            res.setHeader("Set-Cookie", clearCookies);
            console.warn(
              JSON.stringify({
                level: "warn",
                event: "auth_portal_role_mismatch",
                request_id: requestId,
                requested_portal: "patient",
                actual_portal: actualPortalLabel,
              }),
            );
            sendProblem(res, {
              status: 403,
              code: "PORTAL_ROLE_MISMATCH",
              title: "Patient portal access denied",
              detail: isActiveInsurer
                ? "Health insurance underwriter accounts cannot sign in through the Patient Portal. Please select Health Insurance instead."
                : isPlatformAdmin
                  ? "Platform Admin accounts cannot sign in through the Patient Portal."
                  : isVerifiedDoctor
                    ? "Verified doctor accounts cannot sign in through the Patient Portal. Please select Doctor instead."
                    : isActiveOwner
                      ? "Clinic owner accounts cannot sign in through the Patient Portal. Please select Clinic / Hospital Owner instead."
                      : isActiveManager
                        ? "Hospital / Clinic Manager accounts cannot sign in through the Patient Portal. Please select Manager instead."
                        : isActiveNurse
                          ? "Clinic nurse accounts cannot sign in through the Patient Portal. Please select Nurse instead."
                          : isActivePharmacist
                            ? "Pharmacist accounts cannot sign in through the Patient Portal. Please select Pharmacist / Chemist instead."
                            : isActiveReceptionist
                              ? "Receptionist accounts cannot sign in through the Patient Portal. Please select Receptionist / Front Desk instead."
                              : isActiveLabTech
                                ? "Lab technician accounts cannot sign in through the Patient Portal. Please select Lab / Diagnostic Technician instead."
                                : "No Patient Portal profile exists for this account. Register as a patient to continue.",
              instance: pathname,
              requestId,
            });
            return;
          }
        }

        const issuedTokenHash = hashSessionCookieToken(result.setCookieHeader.split(";")[0] ?? "");
        const isPrivilegedAccount =
          isVerifiedDoctor ||
          isActiveOwner ||
          isActiveManager ||
          isPlatformAdmin ||
          isActiveInsurer ||
          isActiveNurse ||
          isActivePharmacist ||
          isActiveReceptionist ||
          isActiveLabTech;
        const mfaStatus = deps.mfaRepo
          ? await deps.mfaRepo.getStatus({
              userId: result.user.id,
              isVerifiedDoctor,
              isPrivilegedRole: isPrivilegedAccount,
              sessionTokenHash: issuedTokenHash,
              enforceDoctorMfa: Boolean(deps.enforceDoctorMfa),
              enforcePrivilegedMfa: Boolean(deps.enforcePrivilegedMfa),
            })
          : {
              aal: "aal1" as const,
              mfa_enforced_by_role: false,
              mfa_required: false,
              enrollment_required: false,
              factors: [],
              remaining_recovery_codes: 0,
            };

        res.setHeader("Set-Cookie", result.setCookieHeader);
        sendJson(
          res,
          200,
          {
            session_active: true,
            access_token: null,
            session_binding_token: null,
            token_type: "cookie",
            expires_in: 900,
            aal: mfaStatus.aal,
            mfa_required: mfaStatus.mfa_required,
            mfa_enrollment_required: mfaStatus.enrollment_required,
            portal_role: actualPortalLabel,
            active_clinic_id: doctorCtx.activeSession?.clinic_id ?? null,
            active_clinic_session_version: doctorCtx.activeSession?.session_version ?? 0,
          },
          requestId,
        );
        return;
      }

      // POST /api/v1/auth/logout (releases doctor's clinic session ONLY if this session holds it)
      if (method === "POST" && pathname === "/api/v1/auth/logout") {
        const cookieHeader = getHeader(req, "cookie");
        const user = await deps.auth.getAuthenticatedUser(cookieHeader);
        if (user) {
          const tokenHash = hashSessionCookieToken(cookieHeader);
          await deps.doctorRepo.endClinicSession({
            userId: user.id,
            onlyIfTokenHash: tokenHash,
            requestId,
            clientIp,
            reason: "logout",
          });
          await deps.mfaRepo?.revokeSessionElevation({
            userId: user.id,
            sessionTokenHash: tokenHash,
          });
        }
        const cookiesToClear = await deps.auth.signOutSession(cookieHeader);
        res.setHeader("Set-Cookie", cookiesToClear);
        sendJson(res, 200, { status: "ok", message: "Signed out." }, requestId);
        return;
      }

      // POST /api/v1/auth/logout-all (unconditionally releases any doctor clinic session + revokes all devices)
      if (method === "POST" && pathname === "/api/v1/auth/logout-all") {
        const cookieHeader = getHeader(req, "cookie");
        const user = await deps.auth.getAuthenticatedUser(cookieHeader);
        if (user) {
          await deps.doctorRepo.endClinicSession({
            userId: user.id,
            requestId,
            clientIp,
            reason: "logout_all",
          });
          await deps.mfaRepo?.revokeSessionElevation({ userId: user.id });
        }
        const cookiesToClear = user
          ? await deps.auth.revokeAllUserSessions(user.id)
          : await deps.auth.signOutSession(cookieHeader);
        res.setHeader("Set-Cookie", cookiesToClear);
        sendJson(
          res,
          200,
          { status: "ok", message: "All active sessions have been revoked." },
          requestId,
        );
        return;
      }

      // POST /api/v1/auth/password/forgot
      if (method === "POST" && pathname === "/api/v1/auth/password/forgot") {
        const rl = deps.rateLimiter.checkAndIncrement(
          `ip:${clientIp}:auth_forgot`,
          AUTH_FORGOT_RULES,
        );
        applyRateLimitHeaders(res, rl);
        if (!rl.allowed) {
          sendProblem(res, {
            status: rl.statusCode,
            code: rl.statusCode === 503 ? "RATE_LIMITER_UNAVAILABLE" : "RATE_LIMITED",
            title: "Too many requests",
            detail: "Rate limit exceeded. Retry later.",
            instance: pathname,
            requestId,
          });
          return;
        }

        const raw = await readJsonBody(req);
        const parsed = ForgotPasswordSchema.safeParse(raw);
        if (!parsed.success) {
          sendProblem(res, {
            status: 422,
            code: "VALIDATION_ERROR",
            title: "Validation failed",
            detail: formatZodError(parsed.error),
            instance: pathname,
            requestId,
          });
          return;
        }

        const redirectTo = `${deps.appUrl.replace(/\/+$/, "")}/auth/reset-callback`;
        await deps.auth.requestPasswordReset({ email: parsed.data.email, redirectTo });
        sendJson(
          res,
          202,
          {
            status: "accepted",
            message: "If an active account matches that email, a password reset link has been sent.",
          },
          requestId,
        );
        return;
      }

      // POST /api/v1/auth/password/reset
      if (method === "POST" && pathname === "/api/v1/auth/password/reset") {
        const raw = await readJsonBody(req);
        const parsed = ResetPasswordSchema.safeParse(raw);
        if (!parsed.success) {
          sendProblem(res, {
            status: 422,
            code: "VALIDATION_ERROR",
            title: "Validation failed",
            detail: formatZodError(parsed.error),
            instance: pathname,
            requestId,
          });
          return;
        }
        await deps.auth.resetPassword({
          token: parsed.data.token_hash,
          newPassword: parsed.data.new_password,
        });
        sendJson(
          res,
          200,
          { status: "ok", message: "Password updated. Sign in with your new password." },
          requestId,
        );
        return;
      }

      // Block /api/v1/auth/active-clinic bypass for doctors (DOC-01 guard!)
      if (method === "POST" && pathname === "/api/v1/auth/active-clinic") {
        const user = await deps.auth.getAuthenticatedUser(getHeader(req, "cookie"));
        if (!user) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Please sign in to continue.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const doctorCtx = await deps.doctorRepo.getDoctorContext(user.id);
        if (doctorCtx.profile) {
          sendProblem(res, {
            status: 409,
            code: "DOCTOR_DIRECT_SWITCH_FORBIDDEN",
            title: "Direct clinic switch disabled for doctors",
            detail:
              "Doctors must end their active clinic session via /api/v1/auth/doctor/clinic-session/end before starting a session in another clinic.",
            instance: pathname,
            requestId,
          });
          return;
        }
        sendProblem(res, {
          status: 403,
          code: "CLINIC_MEMBERSHIP_REQUIRED",
          title: "Clinic access denied",
          detail: "No clinic staff membership is configured for direct clinic switching.",
          instance: pathname,
          requestId,
        });
        return;
      }

      // GET /api/v1/auth/mfa/status
      if (method === "GET" && pathname === "/api/v1/auth/mfa/status") {
        const cookieHeader = getHeader(req, "cookie");
        const user = await deps.auth.getAuthenticatedUser(cookieHeader);
        if (!user) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Sign in to inspect MFA status.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const doctorCtx = await deps.doctorRepo.getDoctorContext(user.id);
        const isVerifiedDoctor = doctorCtx.profile?.verification_status === "verified";
        const ownerProfile = deps.ownerRepo ? await deps.ownerRepo.getOwnerProfile(user.id) : null;
        const isClinicOwner = ownerProfile?.status === "active";
        const nurseCtx = deps.nurseRepo
          ? await deps.nurseRepo.getNurseContext(user.id)
          : { profile: null, clinics: [] };
        const isActiveNurse =
          nurseCtx.profile?.verification_status === "verified" && nurseCtx.clinics.length > 0;
        const pharmacistCtx = deps.pharmacyRepo
          ? await deps.pharmacyRepo.getPharmacistContext(user.id)
          : { profile: null, clinics: [] };
        const isActivePharmacist =
          pharmacistCtx.profile?.verification_status === "verified" &&
          pharmacistCtx.clinics.length > 0;
        const receptionCtx = deps.receptionRepo
          ? await deps.receptionRepo.getReceptionistContext(user.id)
          : { profile: null, clinics: [] };
        const isActiveReceptionist =
          receptionCtx.profile?.verification_status === "verified" &&
          receptionCtx.clinics.length > 0;
        const labCtx = deps.labRepo
          ? await deps.labRepo.getLabTechContext(user.id)
          : { profile: null, clinics: [] };
        const isActiveLabTech =
          labCtx.profile?.verification_status === "verified" && labCtx.clinics.length > 0;
        const managerCtx = deps.managerRepo
          ? await deps.managerRepo.getManagerContext(user.id)
          : { profile: null, clinics: [] };
        const isActiveManager =
          managerCtx.profile?.verification_status === "verified" && managerCtx.clinics.length > 0;
        const platformAdmin = deps.platformRepo
          ? await deps.platformRepo.getPlatformAdminContext(user.id)
          : null;
        const isPlatformAdmin = platformAdmin?.status === "active";
        const insurerProfile = deps.insuranceRepo
          ? await deps.insuranceRepo.getInsurerContext(user.id)
          : null;
        const isActiveInsurer = insurerProfile?.verification_status === "verified";
        const isPrivilegedAccount =
          isVerifiedDoctor ||
          isClinicOwner ||
          isActiveManager ||
          isPlatformAdmin ||
          isActiveInsurer ||
          isActiveNurse ||
          isActivePharmacist ||
          isActiveReceptionist ||
          isActiveLabTech;
        const mfaStatus = deps.mfaRepo
          ? await deps.mfaRepo.getStatus({
              userId: user.id,
              isVerifiedDoctor,
              isPrivilegedRole: isPrivilegedAccount,
              sessionTokenHash: hashSessionCookieToken(cookieHeader),
              enforceDoctorMfa: Boolean(deps.enforceDoctorMfa),
              enforcePrivilegedMfa: Boolean(deps.enforcePrivilegedMfa),
            })
          : {
              aal: "aal1" as const,
              mfa_enforced_by_role: false,
              mfa_required: false,
              enrollment_required: false,
              factors: [],
              remaining_recovery_codes: 0,
            };
        sendJson(res, 200, mfaStatus, requestId);
        return;
      }

      // POST /api/v1/auth/mfa/enroll (Verified doctors enroll a TOTP authenticator app)
      if (method === "POST" && pathname === "/api/v1/auth/mfa/enroll") {
        const cookieHeader = getHeader(req, "cookie");
        const user = await deps.auth.getAuthenticatedUser(cookieHeader);
        if (!user) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Sign in as a verified doctor to enroll two-factor authentication.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const doctorCtx = await deps.doctorRepo.getDoctorContext(user.id);
        const isVerifiedDoctor = doctorCtx.profile?.verification_status === "verified";
        const allowPrivilegedEnroll = Boolean(deps.enforcePrivilegedMfa);
        let canPrivilegedEnroll = isVerifiedDoctor;
        if (!canPrivilegedEnroll && allowPrivilegedEnroll) {
          const [ownerProfile, managerCtx, platformAdmin, insurerProfile, nurseCtx, pharmCtx, recCtx, labCtx] =
            await Promise.all([
              deps.ownerRepo ? deps.ownerRepo.getOwnerProfile(user.id) : Promise.resolve(null),
              deps.managerRepo
                ? deps.managerRepo.getManagerContext(user.id)
                : Promise.resolve({ profile: null, clinics: [] }),
              deps.platformRepo
                ? deps.platformRepo.getPlatformAdminContext(user.id)
                : Promise.resolve(null),
              deps.insuranceRepo
                ? deps.insuranceRepo.getInsurerContext(user.id)
                : Promise.resolve(null),
              deps.nurseRepo
                ? deps.nurseRepo.getNurseContext(user.id)
                : Promise.resolve({ profile: null, clinics: [] }),
              deps.pharmacyRepo
                ? deps.pharmacyRepo.getPharmacistContext(user.id)
                : Promise.resolve({ profile: null, clinics: [] }),
              deps.receptionRepo
                ? deps.receptionRepo.getReceptionistContext(user.id)
                : Promise.resolve({ profile: null, clinics: [] }),
              deps.labRepo
                ? deps.labRepo.getLabTechContext(user.id)
                : Promise.resolve({ profile: null, clinics: [] }),
            ]);
          canPrivilegedEnroll =
            ownerProfile?.status === "active" ||
            (managerCtx.profile?.verification_status === "verified" &&
              managerCtx.clinics.length > 0) ||
            platformAdmin?.status === "active" ||
            insurerProfile?.verification_status === "verified" ||
            (nurseCtx.profile?.verification_status === "verified" &&
              nurseCtx.clinics.length > 0) ||
            (pharmCtx.profile?.verification_status === "verified" &&
              pharmCtx.clinics.length > 0) ||
            (recCtx.profile?.verification_status === "verified" && recCtx.clinics.length > 0) ||
            (labCtx.profile?.verification_status === "verified" && labCtx.clinics.length > 0);
        }
        if (!canPrivilegedEnroll) {
          sendProblem(res, {
            status: 403,
            code: "DOCTOR_NOT_VERIFIED",
            title: "Verified clinician or privileged role required",
            detail:
              "Two-factor authenticator enrollment is available for verified doctors and privileged portal accounts.",
            instance: pathname,
            requestId,
          });
          return;
        }
        if (!deps.mfaRepo) {
          sendProblem(res, {
            status: 503,
            code: "MFA_UNAVAILABLE",
            title: "MFA service unavailable",
            detail: "MFA repository is not configured.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const raw = await readShieldedJson(req);
        const parsed = MfaEnrollSchema.safeParse(raw);
        if (!parsed.success) {
          sendProblem(res, {
            status: 422,
            code: "VALIDATION_ERROR",
            title: "Validation failed",
            detail: formatZodError(parsed.error),
            instance: pathname,
            requestId,
          });
          return;
        }
        const enrolled = await deps.mfaRepo.startEnrollment({
          userId: user.id,
          email: user.email,
          friendlyName: parsed.data.friendly_name,
          roleScope: isVerifiedDoctor ? "doctor" : "privileged",
          requestId,
          clientIp,
        });
        sendJson(res, 201, enrolled, requestId);
        return;
      }

      // POST /api/v1/auth/mfa/challenge (stateless compatibility endpoint for TOTP verification)
      if (method === "POST" && pathname === "/api/v1/auth/mfa/challenge") {
        const user = await deps.auth.getAuthenticatedUser(getHeader(req, "cookie"));
        if (!user) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Sign in to request an MFA challenge.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const raw = await readJsonBody(req);
        const parsed = MfaChallengeSchema.safeParse(raw);
        if (!parsed.success) {
          sendProblem(res, {
            status: 422,
            code: "VALIDATION_ERROR",
            title: "Validation failed",
            detail: formatZodError(parsed.error),
            instance: pathname,
            requestId,
          });
          return;
        }
        sendJson(
          res,
          200,
          {
            challenge_id: randomUUID(),
            factor_id: parsed.data.factor_id,
            expires_at: Math.floor(Date.now() / 1000) + 300,
          },
          requestId,
        );
        return;
      }

      // POST /api/v1/auth/mfa/verify (rate-limited TOTP or one-time recovery code -> elevates to AAL2)
      if (method === "POST" && pathname === "/api/v1/auth/mfa/verify") {
        const cookieHeader = getHeader(req, "cookie");
        const user = await deps.auth.getAuthenticatedUser(cookieHeader);
        if (!user) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Sign in to verify two-factor authentication.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const rlUser = deps.rateLimiter.checkAndIncrement(`user:${user.id}:mfa_verify`, AUTH_MFA_RULES);
        applyRateLimitHeaders(res, rlUser);
        if (!rlUser.allowed) {
          sendProblem(res, {
            status: rlUser.statusCode,
            code: rlUser.statusCode === 503 ? "RATE_LIMITER_UNAVAILABLE" : "RATE_LIMITED",
            title: "Too many verification attempts",
            detail: "Wait before retrying two-factor verification.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const rlIp = deps.rateLimiter.checkAndIncrement(`ip:${clientIp}:mfa_verify`, AUTH_MFA_RULES);
        if (!rlIp.allowed) {
          applyRateLimitHeaders(res, rlIp);
          sendProblem(res, {
            status: rlIp.statusCode,
            code: rlIp.statusCode === 503 ? "RATE_LIMITER_UNAVAILABLE" : "RATE_LIMITED",
            title: "Too many verification attempts",
            detail: "Wait before retrying two-factor verification.",
            instance: pathname,
            requestId,
          });
          return;
        }
        if (!deps.mfaRepo) {
          sendProblem(res, {
            status: 503,
            code: "MFA_UNAVAILABLE",
            title: "MFA service unavailable",
            detail: "MFA repository is not configured.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const raw = await readJsonBody(req);
        const parsed = MfaVerifySchema.safeParse(raw);
        if (!parsed.success) {
          sendProblem(res, {
            status: 422,
            code: "VALIDATION_ERROR",
            title: "Validation failed",
            detail: formatZodError(parsed.error),
            instance: pathname,
            requestId,
          });
          return;
        }
        const verified = await deps.mfaRepo.verifyCode({
          userId: user.id,
          factorId: parsed.data.factor_id,
          code: parsed.data.code,
          sessionTokenHash: hashSessionCookieToken(cookieHeader),
          requestId,
          clientIp,
        });
        const doctorCtx = await deps.doctorRepo.getDoctorContext(user.id);
        sendJson(
          res,
          200,
          {
            session_active: true,
            access_token: null,
            session_binding_token: null,
            token_type: "cookie",
            expires_in: 900,
            aal: verified.aal,
            mfa_required: false,
            mfa_enrollment_required: false,
            newly_enrolled: verified.newly_enrolled,
            used_recovery_code: verified.used_recovery_code,
            ...(verified.recovery_codes ? { recovery_codes: verified.recovery_codes } : {}),
            remaining_recovery_codes: verified.remaining_recovery_codes,
            active_clinic_id: doctorCtx.activeSession?.clinic_id ?? null,
            active_clinic_session_version: doctorCtx.activeSession?.session_version ?? 0,
            active_clinic_slug: doctorCtx.activeSession?.clinic_slug ?? null,
          },
          requestId,
        );
        return;
      }

      // POST /api/v1/auth/doctor/clinic-session/start (DOC-01 atomic single-active-clinic lock!)
      if (method === "POST" && pathname === "/api/v1/auth/doctor/clinic-session/start") {
        const cookieHeader = getHeader(req, "cookie");
        const user = await deps.auth.getAuthenticatedUser(cookieHeader);
        if (!user) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Sign in as a verified doctor before starting a clinic session.",
            instance: pathname,
            requestId,
          });
          return;
        }
        if (deps.mfaRepo) {
          const doctorCtx = await deps.doctorRepo.getDoctorContext(user.id);
          if (doctorCtx.profile?.verification_status === "verified") {
            const mfaStatus = await deps.mfaRepo.getStatus({
              userId: user.id,
              isVerifiedDoctor: true,
              sessionTokenHash: hashSessionCookieToken(cookieHeader),
              enforceDoctorMfa: Boolean(deps.enforceDoctorMfa),
            });
            if (mfaStatus.mfa_required) {
              sendProblem(res, {
                status: 403,
                code: "MFA_REQUIRED",
                title: "Two-factor verification required",
                detail:
                  "Complete two-factor verification (AAL2) before starting a clinic session.",
                instance: pathname,
                requestId,
              });
              return;
            }
          }
        }

        const raw = await readJsonBody(req);
        const parsed = StartDoctorClinicSessionSchema.safeParse(raw);
        if (!parsed.success) {
          sendProblem(res, {
            status: 422,
            code: "VALIDATION_ERROR",
            title: "Validation failed",
            detail: formatZodError(parsed.error),
            instance: pathname,
            requestId,
          });
          return;
        }

        const activeSession = await deps.doctorRepo.startClinicSession({
          userId: user.id,
          targetClinicId: parsed.data.clinic_id,
          targetClinicSlug: parsed.data.clinic_slug,
          sessionTokenHash: hashSessionCookieToken(cookieHeader),
          requestId,
          clientIp,
        });
        sendJson(
          res,
          200,
          {
            status: "active",
            active_session: activeSession,
          },
          requestId,
        );
        return;
      }

      // POST /api/v1/auth/doctor/clinic-session/end (explicit release for shift handoff / crash recovery)
      if (method === "POST" && pathname === "/api/v1/auth/doctor/clinic-session/end") {
        const cookieHeader = getHeader(req, "cookie");
        const user = await deps.auth.getAuthenticatedUser(cookieHeader);
        if (!user) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Sign in to manage your active clinic session.",
            instance: pathname,
            requestId,
          });
          return;
        }

        const outcome = await deps.doctorRepo.endClinicSession({
          userId: user.id,
          requestId,
          clientIp,
          reason: "explicit_end_session",
        });
        sendJson(
          res,
          200,
          {
            status: "released",
            released: outcome.released,
            released_clinic_id: outcome.clinic_id,
            message: outcome.released
              ? "Active clinic session ended. You may now sign into another clinic."
              : "No active clinic session was open.",
          },
          requestId,
        );
        return;
      }

      // GET /api/v1/auth/me (patient + verified doctor portal context)
      const draftRequest = pathname === "/api/v1/profile/drafts" && method === "POST";
      if ((pathname === "/api/v1/auth/me" && method === "GET") || draftRequest) {
        const cookieHeader = getHeader(req, "cookie");
        const user = await deps.auth.getAuthenticatedUser(cookieHeader);
        if (!user) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Please sign in to continue.",
            instance: pathname,
            requestId,
          });
          return;
        }

        const doctorCtx = await deps.doctorRepo.getDoctorContext(user.id);
        const isVerifiedDoctor = doctorCtx.profile?.verification_status === "verified";
        const ownerProfile = deps.ownerRepo ? await deps.ownerRepo.getOwnerProfile(user.id) : null;
        const isClinicOwner = ownerProfile?.status === "active";
        const nurseCtx = deps.nurseRepo
          ? await deps.nurseRepo.getNurseContext(user.id)
          : { profile: null, clinics: [] };
        const isActiveNurse =
          nurseCtx.profile?.verification_status === "verified" && nurseCtx.clinics.length > 0;
        const pharmacistCtx = deps.pharmacyRepo
          ? await deps.pharmacyRepo.getPharmacistContext(user.id)
          : { profile: null, clinics: [] };
        const isActivePharmacist =
          pharmacistCtx.profile?.verification_status === "verified" &&
          pharmacistCtx.clinics.length > 0;
        const receptionCtx = deps.receptionRepo
          ? await deps.receptionRepo.getReceptionistContext(user.id)
          : { profile: null, clinics: [] };
        const isActiveReceptionist =
          receptionCtx.profile?.verification_status === "verified" &&
          receptionCtx.clinics.length > 0;
        const labCtx = deps.labRepo
          ? await deps.labRepo.getLabTechContext(user.id)
          : { profile: null, clinics: [] };
        const isActiveLabTech =
          labCtx.profile?.verification_status === "verified" && labCtx.clinics.length > 0;
        const managerCtx = deps.managerRepo
          ? await deps.managerRepo.getManagerContext(user.id)
          : { profile: null, clinics: [] };
        const isActiveManager =
          managerCtx.profile?.verification_status === "verified" &&
          managerCtx.clinics.length > 0;
        const platformAdmin = deps.platformRepo
          ? await deps.platformRepo.getPlatformAdminContext(user.id)
          : null;
        const isPlatformAdmin = platformAdmin?.status === "active";
        const insurerProfile = deps.insuranceRepo
          ? await deps.insuranceRepo.getInsurerContext(user.id)
          : null;
        const isActiveInsurer = insurerProfile?.verification_status === "verified";
        const isPrivilegedAccount =
          isVerifiedDoctor ||
          isClinicOwner ||
          isActiveManager ||
          isPlatformAdmin ||
          isActiveInsurer ||
          isActiveNurse ||
          isActivePharmacist ||
          isActiveReceptionist ||
          isActiveLabTech;
        const mfaStatus = deps.mfaRepo
          ? await deps.mfaRepo.getStatus({
              userId: user.id,
              isVerifiedDoctor,
              isPrivilegedRole: isPrivilegedAccount,
              sessionTokenHash: hashSessionCookieToken(cookieHeader),
              enforceDoctorMfa: Boolean(deps.enforceDoctorMfa),
              enforcePrivilegedMfa: Boolean(deps.enforcePrivilegedMfa),
            })
          : {
              aal: "aal1" as const,
              mfa_enforced_by_role: false,
              mfa_required: false,
              enrollment_required: false,
              factors: [],
              remaining_recovery_codes: 0,
            };
        if (draftRequest) {
          if (mfaStatus.mfa_required || getHeader(req, "x-draft-request") !== "1") {
            sendJson(res, 403, { code: "DRAFT_ACCESS_DENIED" }, requestId);
            return;
          }
          const parsed = draftSchema.safeParse(await readShieldedJson(req));
          if (!parsed.success) {
            sendJson(res, 400, { code: "INVALID_DRAFT" }, requestId);
            return;
          }
          const input = parsed.data;
          const member = (list: readonly { clinic_id: string }[]) =>
            list.some((entry) => entry.clinic_id === input.clinic);
          const profile = input.form === "account-profile";
          const allowed = {
            portal: !input.clinic,
            c: isVerifiedDoctor && (profile || (doctorCtx.activeSession != null &&
              [doctorCtx.activeSession.clinic_slug, doctorCtx.activeSession.clinic_id].includes(input.clinic))),
            nurse: isActiveNurse && (profile || member(nurseCtx.clinics)),
            manager: isActiveManager && (profile || member(managerCtx.clinics)),
            pharmacy: isActivePharmacist && (profile || member(pharmacistCtx.clinics)),
            reception: isActiveReceptionist && (profile || member(receptionCtx.clinics)),
            lab: isActiveLabTech && (profile || member(labCtx.clinics)),
            platform: isPlatformAdmin,
            insurance: isActiveInsurer,
            owner: isClinicOwner && (input.portal !== "owner" || profile ||
              input.form === "owner-facility" ||
              member(await deps.ownerRepo!.listOwnedFacilities(user.id))),
          };
          if (!allowed[input.portal] || (input.portal === "c" && !profile &&
              !(await hasDraftGrant(user.id, doctorCtx.activeSession!.clinic_id, input.context)))) {
            sendJson(res, 403, { code: "DRAFT_ACCESS_DENIED" }, requestId);
            return;
          }
          const draft = await accessDraft(user.id, input);
          sendJson(res, draft.status, draft.body, requestId);
          return;
        }
        sendJson(
          res,
          200,
          {
            user_id: user.id,
            email: user.email,
            status: "active",
            is_platform_admin: isPlatformAdmin,
            aal: mfaStatus.aal,
            mfa_enforced_by_role: mfaStatus.mfa_enforced_by_role,
            mfa_required: mfaStatus.mfa_required,
            mfa_enrollment_required: mfaStatus.enrollment_required,
            idle_timeout_minutes: 30,
            profile: {
              full_name:
                doctorCtx.profile?.full_name ??
                platformAdmin?.full_name ??
                managerCtx.profile?.full_name ??
                insurerProfile?.underwriter_full_name ??
                user.name ??
                "",
              preferred_locale: "en",
              timezone: "Asia/Kolkata",
              avatar_storage_path: null,
            },
            clinic_context: {
              active_clinic_id: doctorCtx.activeSession?.clinic_id ?? null,
              active_clinic_session_version: doctorCtx.activeSession?.session_version ?? 0,
              active_clinic_switched_at: doctorCtx.activeSession?.acquired_at ?? null,
            },
            memberships: doctorCtx.memberships.map((m) => ({
              membership_id: m.membership_id,
              clinic_id: m.clinic_id,
              clinic_slug: m.clinic_slug,
              clinic_code: m.clinic_code,
              clinic_name: m.clinic_name,
              clinic_status: m.clinic_status,
              membership_status: m.membership_status,
              auth_version: 1,
              roles: [m.role_code],
              permissions: [],
            })),
            is_verified_doctor: isVerifiedDoctor,
            is_clinic_owner: isClinicOwner,
            owner_profile: ownerProfile,
            insurer_profile: insurerProfile,
            portal_role: isPlatformAdmin
              ? "platform_admin"
              : isVerifiedDoctor
                ? "doctor"
                : isClinicOwner
                  ? "owner"
                  : isActiveManager
                    ? "manager"
                    : isActiveNurse
                      ? "nurse"
                      : isActivePharmacist
                        ? "pharmacist"
                        : isActiveReceptionist
                          ? "receptionist"
                          : isActiveLabTech
                            ? "lab_technician"
                            : isActiveInsurer
                              ? "insurer"
                              : "patient",
            doctor_profile: doctorCtx.profile,
            doctor_memberships: doctorCtx.memberships,
            doctor_active_session: doctorCtx.activeSession,
          },
          requestId,
        );
        return;
      }

      // Global Doctor Clinical Route AAL2 MFA Guard (applies to every /api/v1/clinics/:slug/doctor/* endpoint)
      if (deps.mfaRepo && /^\/api\/v1\/clinics\/[^/]+\/doctor(\/|$)/.test(pathname)) {
        const cookieHeader = getHeader(req, "cookie");
        const docUser = await deps.auth.getAuthenticatedUser(cookieHeader);
        if (docUser) {
          const doctorCtx = await deps.doctorRepo.getDoctorContext(docUser.id);
          if (doctorCtx.profile?.verification_status === "verified") {
            const mfaStatus = await deps.mfaRepo.getStatus({
              userId: docUser.id,
              isVerifiedDoctor: true,
              sessionTokenHash: hashSessionCookieToken(cookieHeader),
              enforceDoctorMfa: Boolean(deps.enforceDoctorMfa),
            });
            if (mfaStatus.mfa_required) {
              sendProblem(res, {
                status: 403,
                code: "MFA_REQUIRED",
                title: "Two-factor verification required",
                detail:
                  "Complete two-factor verification (AAL2) before accessing clinical records.",
                instance: pathname,
                requestId,
              });
              return;
            }
          }
        }
      }

      // Dispatch V3 Modules A–E routes (inherits global Doctor AAL2 MFA guard above)
      if (
        await handleV3Routes({
          req,
          res,
          method,
          pathname,
          urlObj,
          requestId,
          clientIp,
          deps,
          securityShield,
          cache,
          idempotencyStore,
          jobQueue,
          latencyHistogram,
          circuitBreakers,
          getHeader,
          readJsonBody: readShieldedJson,
          sendJson,
          sendProblem,
          formatZodError,
        })
      ) {
        return;
      }

      // GET /api/v1/clinics/:clinicIdOrSlug/doctor/workspace (protected by DOC-01 active clinic lease)
      const docWsMatch = method === "GET" ? pathname.match(DOCTOR_WORKSPACE_RE) : null;
      if (docWsMatch?.[1]) {
        const user = await deps.auth.getAuthenticatedUser(getHeader(req, "cookie"));
        if (!user) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Sign in as a verified doctor to access the Doctor Portal.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const clinicParam = decodeURIComponent(docWsMatch[1]);
        const ws = await deps.doctorRepo.requireActiveClinicWorkspace({
          userId: user.id,
          clinicIdOrSlug: clinicParam,
          requestId,
          clientIp,
        });
        sendJson(
          res,
          200,
          {
            doctor: ws.doctor,
            active_session: ws.activeSession,
            single_active_clinic_enforced: true,
          },
          requestId,
        );
        return;
      }

      // GET /api/v1/clinics/:clinicIdOrSlug/doctor/appointments (Track C V2: Doctor active-clinic appointment queue)
      const docQueueMatch = method === "GET" ? pathname.match(DOCTOR_CLINIC_QUEUE_RE) : null;
      if (docQueueMatch?.[1]) {
        const user = await deps.auth.getAuthenticatedUser(getHeader(req, "cookie"));
        if (!user) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Sign in as a verified doctor to view clinic appointments.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const clinicParam = decodeURIComponent(docQueueMatch[1]);
        const ws = await deps.doctorRepo.requireActiveClinicWorkspace({
          userId: user.id,
          clinicIdOrSlug: clinicParam,
          requestId,
          clientIp,
        });
        const items = deps.bookingRepo
          ? await deps.bookingRepo.listDoctorClinicQueue({
              doctorUserId: user.id,
              clinicId: ws.activeSession.clinic_id,
            })
          : [];
        sendJson(res, 200, { clinic_id: ws.activeSession.clinic_id, items }, requestId);
        return;
      }

      // PATCH /api/v1/clinics/:clinicIdOrSlug/doctor/appointments/:appointmentId (Mark completed/cancelled)
      const docApptStatusMatch =
        method === "PATCH" ? pathname.match(DOCTOR_CLINIC_APPT_STATUS_RE) : null;
      if (docApptStatusMatch?.[1] && docApptStatusMatch[2]) {
        const user = await deps.auth.getAuthenticatedUser(getHeader(req, "cookie"));
        if (!user) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Sign in as a verified doctor to update appointment status.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const clinicParam = decodeURIComponent(docApptStatusMatch[1]);
        const appointmentId = decodeURIComponent(docApptStatusMatch[2]);
        if (!UUID_RE.test(appointmentId)) {
          sendProblem(res, {
            status: 404,
            code: "APPOINTMENT_NOT_FOUND",
            title: "Appointment not found",
            detail: "Invalid appointment identifier.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const ws = await deps.doctorRepo.requireActiveClinicWorkspace({
          userId: user.id,
          clinicIdOrSlug: clinicParam,
          requestId,
          clientIp,
        });
        const raw = await readJsonBody(req);
        const parsed = UpdateDoctorAppointmentStatusSchema.safeParse(raw);
        if (!parsed.success) {
          sendProblem(res, {
            status: 422,
            code: "VALIDATION_ERROR",
            title: "Validation failed",
            detail: formatZodError(parsed.error),
            instance: pathname,
            requestId,
          });
          return;
        }
        if (!deps.bookingRepo) {
          sendProblem(res, {
            status: 503,
            code: "BOOKING_UNAVAILABLE",
            title: "Booking service unavailable",
            detail: "Appointment booking repository is not configured.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const updated = await deps.bookingRepo.updateDoctorAppointmentStatus({
          doctorUserId: user.id,
          clinicId: ws.activeSession.clinic_id,
          appointmentId,
          status: parsed.data.status,
          reason: parsed.data.reason,
          requestId,
          clientIp,
        });
        sendJson(res, 200, updated, requestId);
        return;
      }

      // POST /api/v1/clinics/:slug/doctor/patients/:patientId/nurse-tasks (Module 2: Doctor assigns clinic nurse care task)
      const docNurseTaskMatch = method === "POST" ? pathname.match(DOCTOR_NURSE_TASKS_RE) : null;
      if (docNurseTaskMatch?.[1] && docNurseTaskMatch[2]) {
        const user = await deps.auth.getAuthenticatedUser(getHeader(req, "cookie"));
        if (!user) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Sign in as a verified doctor to assign nurse care tasks.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const clinicParam = decodeURIComponent(docNurseTaskMatch[1]);
        const patientIdParam = decodeURIComponent(docNurseTaskMatch[2]);
        const ws = await deps.doctorRepo.requireActiveClinicWorkspace({
          userId: user.id,
          clinicIdOrSlug: clinicParam,
          requestId,
          clientIp,
        });
        if (!UUID_RE.test(patientIdParam)) {
          sendProblem(res, {
            status: 404,
            code: "PATIENT_NOT_FOUND",
            title: "Patient not found",
            detail: "Invalid patient identifier.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const raw = await readJsonBody(req);
        const parsed = AssignNurseTaskSchema.safeParse(raw);
        if (!parsed.success) {
          sendProblem(res, {
            status: 422,
            code: "VALIDATION_ERROR",
            title: "Validation failed",
            detail: formatZodError(parsed.error),
            instance: pathname,
            requestId,
          });
          return;
        }
        if (!deps.nurseRepo) {
          sendProblem(res, {
            status: 503,
            code: "NURSE_PORTAL_UNAVAILABLE",
            title: "Nurse portal unavailable",
            detail: "Nurse task repository is not configured.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const created = await deps.nurseRepo.assignCareTaskFromDoctor({
          doctorUserId: user.id,
          clinicId: ws.activeSession.clinic_id,
          patientId: patientIdParam,
          title: parsed.data.title,
          taskType: parsed.data.task_type,
          priority: parsed.data.priority,
          instructions: parsed.data.instructions,
          requestId,
          clientIp,
        });
        sendJson(res, 201, created, requestId);
        return;
      }

      // POST/GET /api/v1/clinics/:slug/doctor/patients/:patientId/lab-orders
      const docLabOrdersMatch =
        method === "POST" || method === "GET" ? pathname.match(DOCTOR_LAB_ORDERS_RE) : null;
      if (docLabOrdersMatch?.[1] && docLabOrdersMatch[2]) {
        const user = await deps.auth.getAuthenticatedUser(getHeader(req, "cookie"));
        if (!user) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Sign in as a verified doctor to manage lab orders.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const clinicParam = decodeURIComponent(docLabOrdersMatch[1]);
        const patientIdParam = decodeURIComponent(docLabOrdersMatch[2]);
        const ws = await deps.doctorRepo.requireActiveClinicWorkspace({
          userId: user.id,
          clinicIdOrSlug: clinicParam,
          requestId,
          clientIp,
        });
        if (!UUID_RE.test(patientIdParam)) {
          sendProblem(res, {
            status: 404,
            code: "PATIENT_NOT_FOUND",
            title: "Patient not found",
            detail: "Invalid patient identifier.",
            instance: pathname,
            requestId,
          });
          return;
        }
        if (!deps.labRepo) {
          sendProblem(res, {
            status: 503,
            code: "LAB_PORTAL_UNAVAILABLE",
            title: "Lab portal unavailable",
            detail: "Lab orders repository is not configured.",
            instance: pathname,
            requestId,
          });
          return;
        }
        if (method === "GET") {
          const items = await deps.labRepo.listPatientLabOrdersForDoctor({
            clinicId: ws.activeSession.clinic_id,
            patientId: patientIdParam,
          });
          sendJson(res, 200, { items }, requestId);
          return;
        }
        const raw = await readJsonBody(req);
        const parsed = CreateLabOrderSchema.safeParse(raw);
        if (!parsed.success) {
          sendProblem(res, {
            status: 422,
            code: "VALIDATION_ERROR",
            title: "Validation failed",
            detail: formatZodError(parsed.error),
            instance: pathname,
            requestId,
          });
          return;
        }
        const created = await deps.labRepo.createLabOrderFromDoctor({
          doctorUserId: user.id,
          clinicId: ws.activeSession.clinic_id,
          patientId: patientIdParam,
          encounterId: parsed.data.encounter_id,
          testName: parsed.data.test_name,
          orderCategory: parsed.data.order_category,
          priority: parsed.data.priority,
          specimenOrInstructions: parsed.data.specimen_or_instructions,
          requestId,
          clientIp,
        });
        sendJson(res, 201, created, requestId);
        return;
      }

      // GET /api/v1/clinics/:slug/doctor/patients/:patientId/nurse-observations (Doctor reads nurse vitals & tasks)
      const docNurseObsMatch = method === "GET" ? pathname.match(DOCTOR_NURSE_OBS_RE) : null;
      if (docNurseObsMatch?.[1] && docNurseObsMatch[2]) {
        const user = await deps.auth.getAuthenticatedUser(getHeader(req, "cookie"));
        if (!user) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Sign in as a verified doctor to view patient vitals and care tasks.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const clinicParam = decodeURIComponent(docNurseObsMatch[1]);
        const patientIdParam = decodeURIComponent(docNurseObsMatch[2]);
        const ws = await deps.doctorRepo.requireActiveClinicWorkspace({
          userId: user.id,
          clinicIdOrSlug: clinicParam,
          requestId,
          clientIp,
        });
        if (!UUID_RE.test(patientIdParam)) {
          sendProblem(res, {
            status: 404,
            code: "PATIENT_NOT_FOUND",
            title: "Patient not found",
            detail: "Invalid patient identifier.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const data = deps.nurseRepo
          ? await deps.nurseRepo.listPatientVitalsAndTasksForDoctor({
              clinicId: ws.activeSession.clinic_id,
              patientId: patientIdParam,
            })
          : { tasks: [], vitals: [] };
        sendJson(res, 200, data, requestId);
        return;
      }

      // POST /api/v1/clinics/:clinicIdOrSlug/doctor/patients/lookup (DOC-02: exact ID, audited, rate-limited, uniform 404)
      const docLookupMatch = method === "POST" ? pathname.match(DOCTOR_PATIENT_LOOKUP_RE) : null;
      if (docLookupMatch?.[1]) {
        const user = await deps.auth.getAuthenticatedUser(getHeader(req, "cookie"));
        if (!user) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Sign in as a verified doctor to look up a patient.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const clinicParam = decodeURIComponent(docLookupMatch[1]);
        const ws = await deps.doctorRepo.requireActiveClinicWorkspace({
          userId: user.id,
          clinicIdOrSlug: clinicParam,
          requestId,
          clientIp,
        });

        // Strict per-doctor AND per-IP lookup rate limits (10/min, 30/hr)
        const rlDoc = deps.rateLimiter.checkAndIncrement(
          `doctor:${user.id}:patient_lookup`,
          DOCTOR_PATIENT_LOOKUP_RULES,
        );
        applyRateLimitHeaders(res, rlDoc);
        if (!rlDoc.allowed) {
          sendProblem(res, {
            status: rlDoc.statusCode,
            code: rlDoc.statusCode === 503 ? "RATE_LIMITER_UNAVAILABLE" : "RATE_LIMITED",
            title: "Too many patient lookup attempts",
            detail: "Patient ID lookup rate limit exceeded. Wait before retrying.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const rlIp = deps.rateLimiter.checkAndIncrement(
          `ip:${clientIp}:patient_lookup`,
          DOCTOR_PATIENT_LOOKUP_RULES,
        );
        if (!rlIp.allowed) {
          applyRateLimitHeaders(res, rlIp);
          sendProblem(res, {
            status: rlIp.statusCode,
            code: rlIp.statusCode === 503 ? "RATE_LIMITER_UNAVAILABLE" : "RATE_LIMITED",
            title: "Too many patient lookup attempts",
            detail: "Patient ID lookup rate limit exceeded. Wait before retrying.",
            instance: pathname,
            requestId,
          });
          return;
        }

        const raw = await readJsonBody(req);
        const parsed = DoctorPatientLookupSchema.safeParse(raw);
        if (!parsed.success) {
          sendProblem(res, {
            status: 422,
            code: "VALIDATION_ERROR",
            title: "Validation failed",
            detail: formatZodError(parsed.error),
            instance: pathname,
            requestId,
          });
          return;
        }

        const patientHeader = await deps.longitudinalRepo.lookupPatientByNammaArogyaId({
          doctorUserId: user.id,
          clinicId: ws.activeSession.clinic_id,
          rawNammaArogyaId: parsed.data.namma_arogya_id,
          requestId,
          clientIp,
        });
        sendJson(res, 200, patientHeader, requestId);
        return;
      }

      // GET /api/v1/clinics/:clinicIdOrSlug/doctor/patients/:patientId/longitudinal-record (DOC-03 read boundary)
      const docLongMatch = method === "GET" ? pathname.match(DOCTOR_LONGITUDINAL_RE) : null;
      if (docLongMatch?.[1] && docLongMatch[2]) {
        const user = await deps.auth.getAuthenticatedUser(getHeader(req, "cookie"));
        if (!user) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Sign in as a verified doctor to view longitudinal patient records.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const clinicParam = decodeURIComponent(docLongMatch[1]);
        const patientIdParam = decodeURIComponent(docLongMatch[2]);
        const ws = await deps.doctorRepo.requireActiveClinicWorkspace({
          userId: user.id,
          clinicIdOrSlug: clinicParam,
          requestId,
          clientIp,
        });

        if (!UUID_RE.test(patientIdParam)) {
          sendProblem(res, {
            status: 404,
            code: "PATIENT_NOT_FOUND",
            title: "Patient not found",
            detail: "No active Namma Arogya patient matched the supplied identifier.",
            instance: pathname,
            requestId,
          });
          return;
        }

        const record = await deps.longitudinalRepo.getLongitudinalRecordForDoctor({
          doctorUserId: user.id,
          clinicId: ws.activeSession.clinic_id,
          patientId: patientIdParam,
          requestId,
          clientIp,
        });
        const [bundle, reports] = await Promise.all([
          deps.clinicalRepo.getBundleForDoctor({
            doctorUserId: user.id,
            clinicId: ws.activeSession.clinic_id,
            patientId: patientIdParam,
          }),
          deps.reportRepo.listReportsForDoctor({
            doctorUserId: user.id,
            clinicId: ws.activeSession.clinic_id,
            patientId: patientIdParam,
          }),
        ]);
        sendJson(
          res,
          200,
          {
            ...record,
            summary: bundle.summary,
            history_entries: bundle.history_entries,
            surgeries: bundle.surgeries,
            encounters: bundle.encounters,
            prescriptions: bundle.prescriptions,
            reports,
            appointments: bundle.appointments,
          },
          requestId,
        );
        return;
      }

      // POST /api/v1/clinics/:clinicIdOrSlug/doctor/patients/:patientId/encounters (DOC-04)
      const createEncMatch = method === "POST" ? pathname.match(DOCTOR_CREATE_ENCOUNTER_RE) : null;
      if (createEncMatch?.[1] && createEncMatch[2]) {
        const user = await deps.auth.getAuthenticatedUser(getHeader(req, "cookie"));
        if (!user) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Sign in as a verified doctor to author encounters.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const ws = await deps.doctorRepo.requireActiveClinicWorkspace({
          userId: user.id,
          clinicIdOrSlug: decodeURIComponent(createEncMatch[1]),
          requestId,
          clientIp,
        });
        const patientIdParam = decodeURIComponent(createEncMatch[2]);
        if (!UUID_RE.test(patientIdParam)) {
          sendProblem(res, {
            status: 404,
            code: "PATIENT_NOT_FOUND",
            title: "Patient not found",
            detail: "Invalid patient identifier.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const raw = await readJsonBody(req);
        const parsed = CreateEncounterSchema.safeParse(raw);
        if (!parsed.success) {
          sendProblem(res, {
            status: 422,
            code: "VALIDATION_ERROR",
            title: "Validation failed",
            detail: formatZodError(parsed.error),
            instance: pathname,
            requestId,
          });
          return;
        }
        if (deps.requireWriteConsentOtp && deps.consentFamilyRepo) {
          const consentOk = await deps.consentFamilyRepo.hasActiveWriteConsentSession({
            doctorUserId: user.id,
            clinicId: ws.activeSession.clinic_id,
            patientId: patientIdParam,
          });
          if (!consentOk) {
            sendProblem(res, {
              status: 403,
              code: "WRITE_CONSENT_OTP_REQUIRED",
              title: "Patient consent OTP required",
              detail:
                "Verify the patient's consultation consent OTP (or record an emergency override) before creating clinical encounters.",
              instance: pathname,
              requestId,
            });
            return;
          }
        }
        const created = await deps.clinicalRepo.createEncounter({
          doctorUserId: user.id,
          clinicId: ws.activeSession.clinic_id,
          patientId: patientIdParam,
          discipline: parsed.data.discipline,
          encounterDate: parsed.data.encounter_date,
          chiefComplaint: parsed.data.chief_complaint,
          examinationAnalysis: parsed.data.examination_analysis,
          privateClinicalNotes: parsed.data.private_clinical_notes,
          finalizeImmediately: parsed.data.finalize_immediately,
          requestId,
          clientIp,
        });
        sendJson(res, 201, created, requestId);
        return;
      }

      // PATCH /api/v1/clinics/:clinicIdOrSlug/doctor/encounters/:encounterId (draft edit by author only)
      const patchEncMatch = method === "PATCH" ? pathname.match(DOCTOR_ENCOUNTER_RE) : null;
      if (patchEncMatch?.[1] && patchEncMatch[2]) {
        const user = await deps.auth.getAuthenticatedUser(getHeader(req, "cookie"));
        if (!user) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Sign in as a verified doctor to edit draft encounters.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const ws = await deps.doctorRepo.requireActiveClinicWorkspace({
          userId: user.id,
          clinicIdOrSlug: decodeURIComponent(patchEncMatch[1]),
          requestId,
          clientIp,
        });
        const encounterId = decodeURIComponent(patchEncMatch[2]);
        if (!UUID_RE.test(encounterId)) {
          sendProblem(res, {
            status: 404,
            code: "ENCOUNTER_NOT_FOUND",
            title: "Not found",
            detail: "Encounter not found.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const raw = await readJsonBody(req);
        const parsed = UpdateDraftEncounterSchema.safeParse(raw);
        if (!parsed.success) {
          sendProblem(res, {
            status: 422,
            code: "VALIDATION_ERROR",
            title: "Validation failed",
            detail: formatZodError(parsed.error),
            instance: pathname,
            requestId,
          });
          return;
        }
        const updated = await deps.clinicalRepo.updateDraftEncounter({
          doctorUserId: user.id,
          clinicId: ws.activeSession.clinic_id,
          encounterId,
          chiefComplaint: parsed.data.chief_complaint,
          examinationAnalysis: parsed.data.examination_analysis,
          privateClinicalNotes: parsed.data.private_clinical_notes,
          requestId,
          clientIp,
        });
        sendJson(res, 200, updated, requestId);
        return;
      }

      // POST /api/v1/clinics/:clinicIdOrSlug/doctor/encounters/:encounterId/finalize (DOC-04 / NEG-12)
      const finEncMatch = method === "POST" ? pathname.match(DOCTOR_FINALIZE_ENCOUNTER_RE) : null;
      if (finEncMatch?.[1] && finEncMatch[2]) {
        const user = await deps.auth.getAuthenticatedUser(getHeader(req, "cookie"));
        if (!user) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Sign in as a verified doctor to finalize encounters.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const ws = await deps.doctorRepo.requireActiveClinicWorkspace({
          userId: user.id,
          clinicIdOrSlug: decodeURIComponent(finEncMatch[1]),
          requestId,
          clientIp,
        });
        const encounterId = decodeURIComponent(finEncMatch[2]);
        if (!UUID_RE.test(encounterId)) {
          sendProblem(res, {
            status: 404,
            code: "ENCOUNTER_NOT_FOUND",
            title: "Not found",
            detail: "Encounter not found.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const finalized = await deps.clinicalRepo.finalizeEncounter({
          doctorUserId: user.id,
          clinicId: ws.activeSession.clinic_id,
          encounterId,
          requestId,
          clientIp,
        });
        sendJson(res, 200, finalized, requestId);
        return;
      }

      // POST /api/v1/clinics/:clinicIdOrSlug/doctor/encounters/:encounterId/prescriptions (DOC-06)
      const createRxMatch = method === "POST" ? pathname.match(DOCTOR_ENCOUNTER_RX_RE) : null;
      if (createRxMatch?.[1] && createRxMatch[2]) {
        const user = await deps.auth.getAuthenticatedUser(getHeader(req, "cookie"));
        if (!user) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Sign in as a verified doctor to author prescriptions.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const ws = await deps.doctorRepo.requireActiveClinicWorkspace({
          userId: user.id,
          clinicIdOrSlug: decodeURIComponent(createRxMatch[1]),
          requestId,
          clientIp,
        });
        const encounterId = decodeURIComponent(createRxMatch[2]);
        if (!UUID_RE.test(encounterId)) {
          sendProblem(res, {
            status: 404,
            code: "ENCOUNTER_NOT_FOUND",
            title: "Not found",
            detail: "Encounter not found.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const raw = await readJsonBody(req);
        const parsed = CreatePrescriptionSchema.safeParse(raw);
        if (!parsed.success) {
          sendProblem(res, {
            status: 422,
            code: "VALIDATION_ERROR",
            title: "Validation failed",
            detail: formatZodError(parsed.error),
            instance: pathname,
            requestId,
          });
          return;
        }
        const rx = await deps.clinicalRepo.createPrescription({
          doctorUserId: user.id,
          clinicId: ws.activeSession.clinic_id,
          encounterId,
          notes: parsed.data.notes,
          items: parsed.data.items,
          requestId,
          clientIp,
        });
        sendJson(res, 201, rx, requestId);
        return;
      }

      // POST /api/v1/clinics/:clinicIdOrSlug/doctor/patients/:patientId/history-entries (medical/dental/allergy/surgery)
      const histMatch = method === "POST" ? pathname.match(DOCTOR_HISTORY_ENTRY_RE) : null;
      if (histMatch?.[1] && histMatch[2]) {
        const user = await deps.auth.getAuthenticatedUser(getHeader(req, "cookie"));
        if (!user) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Sign in as a verified doctor to record clinical history.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const ws = await deps.doctorRepo.requireActiveClinicWorkspace({
          userId: user.id,
          clinicIdOrSlug: decodeURIComponent(histMatch[1]),
          requestId,
          clientIp,
        });
        const patientIdParam = decodeURIComponent(histMatch[2]);
        if (!UUID_RE.test(patientIdParam)) {
          sendProblem(res, {
            status: 404,
            code: "PATIENT_NOT_FOUND",
            title: "Not found",
            detail: "Invalid patient identifier.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const raw = await readJsonBody(req);
        const parsed = CreateHistoryEntrySchema.safeParse(raw);
        if (!parsed.success) {
          sendProblem(res, {
            status: 422,
            code: "VALIDATION_ERROR",
            title: "Validation failed",
            detail: formatZodError(parsed.error),
            instance: pathname,
            requestId,
          });
          return;
        }
        if (deps.requireWriteConsentOtp && deps.consentFamilyRepo) {
          const consentOk = await deps.consentFamilyRepo.hasActiveWriteConsentSession({
            doctorUserId: user.id,
            clinicId: ws.activeSession.clinic_id,
            patientId: patientIdParam,
          });
          if (!consentOk) {
            sendProblem(res, {
              status: 403,
              code: "WRITE_CONSENT_OTP_REQUIRED",
              title: "Patient consent OTP required",
              detail:
                "Verify the patient's consultation consent OTP (or record an emergency override) before adding clinical history.",
              instance: pathname,
              requestId,
            });
            return;
          }
        }
        const entry = await deps.clinicalRepo.createHistoryEntry({
          doctorUserId: user.id,
          clinicId: ws.activeSession.clinic_id,
          patientId: patientIdParam,
          category: parsed.data.category,
          title: parsed.data.title,
          clinicalStatus: parsed.data.clinical_status,
          recordedDate: parsed.data.recorded_date,
          details: parsed.data.details,
          encounterId: parsed.data.encounter_id,
          requestId,
          clientIp,
        });
        sendJson(res, 201, entry, requestId);
        return;
      }

      // POST /api/v1/clinics/:clinicIdOrSlug/doctor/addenda (DOC-07 / OD-08 Option A append-only correction)
      const addendaMatch = method === "POST" ? pathname.match(DOCTOR_ADDENDA_RE) : null;
      if (addendaMatch?.[1]) {
        const user = await deps.auth.getAuthenticatedUser(getHeader(req, "cookie"));
        if (!user) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Sign in as a verified doctor to append clinical addenda.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const ws = await deps.doctorRepo.requireActiveClinicWorkspace({
          userId: user.id,
          clinicIdOrSlug: decodeURIComponent(addendaMatch[1]),
          requestId,
          clientIp,
        });
        const raw = await readJsonBody(req);
        const parsed = CreateAddendumSchema.safeParse(raw);
        if (!parsed.success) {
          sendProblem(res, {
            status: 422,
            code: "VALIDATION_ERROR",
            title: "Validation failed",
            detail: formatZodError(parsed.error),
            instance: pathname,
            requestId,
          });
          return;
        }
        const addendum = await deps.clinicalRepo.createAddendum({
          doctorUserId: user.id,
          clinicId: ws.activeSession.clinic_id,
          targetType: parsed.data.target_type,
          targetId: parsed.data.target_id,
          reason: parsed.data.reason,
          correctionText: parsed.data.correction_text,
          requestId,
          clientIp,
        });
        sendJson(res, 201, addendum, requestId);
        return;
      }

      // POST /api/v1/clinics/:clinicIdOrSlug/doctor/patients/:patientId/appointments (OD-05 Option A)
      const apptMatch = method === "POST" ? pathname.match(DOCTOR_APPOINTMENT_RE) : null;
      if (apptMatch?.[1] && apptMatch[2]) {
        const user = await deps.auth.getAuthenticatedUser(getHeader(req, "cookie"));
        if (!user) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Sign in as a verified doctor to schedule appointments.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const ws = await deps.doctorRepo.requireActiveClinicWorkspace({
          userId: user.id,
          clinicIdOrSlug: decodeURIComponent(apptMatch[1]),
          requestId,
          clientIp,
        });
        const patientIdParam = decodeURIComponent(apptMatch[2]);
        if (!UUID_RE.test(patientIdParam)) {
          sendProblem(res, {
            status: 404,
            code: "PATIENT_NOT_FOUND",
            title: "Not found",
            detail: "Invalid patient identifier.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const raw = await readJsonBody(req);
        const parsed = CreateAppointmentSchema.safeParse(raw);
        if (!parsed.success) {
          sendProblem(res, {
            status: 422,
            code: "VALIDATION_ERROR",
            title: "Validation failed",
            detail: formatZodError(parsed.error),
            instance: pathname,
            requestId,
          });
          return;
        }
        const appt = await deps.clinicalRepo.createAppointment({
          doctorUserId: user.id,
          clinicId: ws.activeSession.clinic_id,
          patientId: patientIdParam,
          scheduledStartAt: parsed.data.scheduled_start_at,
          scheduledEndAt: parsed.data.scheduled_end_at,
          visitType: parsed.data.visit_type,
          notes: parsed.data.notes,
          encounterId: parsed.data.encounter_id,
          requestId,
          clientIp,
        });
        sendJson(res, 201, appt, requestId);
        return;
      }

      // POST /api/v1/clinics/:clinicIdOrSlug/doctor/encounters/:encounterId/reports/upload-url (DOC-05 Phase 1)
      const repInitMatch = method === "POST" ? pathname.match(DOCTOR_REPORT_UPLOAD_INIT_RE) : null;
      if (repInitMatch?.[1] && repInitMatch[2]) {
        const user = await deps.auth.getAuthenticatedUser(getHeader(req, "cookie"));
        if (!user) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Sign in as a verified doctor to upload diagnostic reports.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const ws = await deps.doctorRepo.requireActiveClinicWorkspace({
          userId: user.id,
          clinicIdOrSlug: decodeURIComponent(repInitMatch[1]),
          requestId,
          clientIp,
        });
        const encounterId = decodeURIComponent(repInitMatch[2]);
        if (!UUID_RE.test(encounterId)) {
          sendProblem(res, {
            status: 404,
            code: "ENCOUNTER_NOT_FOUND",
            title: "Not found",
            detail: "Encounter not found.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const raw = await readJsonBody(req);
        const parsed = InitiateReportUploadSchema.safeParse(raw);
        if (!parsed.success) {
          sendProblem(res, {
            status: 422,
            code: "VALIDATION_ERROR",
            title: "Validation failed",
            detail: formatZodError(parsed.error),
            instance: pathname,
            requestId,
          });
          return;
        }
        const init = await deps.reportRepo.initiateUpload({
          doctorUserId: user.id,
          clinicId: ws.activeSession.clinic_id,
          encounterId,
          title: parsed.data.title,
          reportCategory: parsed.data.report_category,
          filename: parsed.data.filename,
          contentType: parsed.data.content_type,
          sizeBytes: parsed.data.size_bytes,
          requestId,
          clientIp,
        });
        sendJson(res, 201, init, requestId);
        return;
      }

      // POST /api/v1/clinics/:clinicIdOrSlug/doctor/reports/:reportId/confirm (DOC-05 Phase 2 magic-byte check)
      const repConfirmMatch = method === "POST" ? pathname.match(DOCTOR_REPORT_CONFIRM_RE) : null;
      if (repConfirmMatch?.[1] && repConfirmMatch[2]) {
        const user = await deps.auth.getAuthenticatedUser(getHeader(req, "cookie"));
        if (!user) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Sign in as a verified doctor to confirm diagnostic reports.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const ws = await deps.doctorRepo.requireActiveClinicWorkspace({
          userId: user.id,
          clinicIdOrSlug: decodeURIComponent(repConfirmMatch[1]),
          requestId,
          clientIp,
        });
        const reportId = decodeURIComponent(repConfirmMatch[2]);
        if (!UUID_RE.test(reportId)) {
          sendProblem(res, {
            status: 404,
            code: "REPORT_NOT_FOUND",
            title: "Not found",
            detail: "Report not found.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const verified = await deps.reportRepo.confirmUpload({
          doctorUserId: user.id,
          clinicId: ws.activeSession.clinic_id,
          reportId,
          requestId,
          clientIp,
        });
        sendJson(res, 200, verified, requestId);
        return;
      }

      // POST /api/v1/clinics/:clinicIdOrSlug/doctor/reports/:reportId/download-url (audited 60s signed URL)
      const repDocDlMatch = method === "POST" ? pathname.match(DOCTOR_REPORT_DOWNLOAD_RE) : null;
      if (repDocDlMatch?.[1] && repDocDlMatch[2]) {
        const user = await deps.auth.getAuthenticatedUser(getHeader(req, "cookie"));
        if (!user) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Sign in as a verified doctor to download diagnostic reports.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const ws = await deps.doctorRepo.requireActiveClinicWorkspace({
          userId: user.id,
          clinicIdOrSlug: decodeURIComponent(repDocDlMatch[1]),
          requestId,
          clientIp,
        });
        const reportId = decodeURIComponent(repDocDlMatch[2]);
        if (!UUID_RE.test(reportId)) {
          sendProblem(res, {
            status: 404,
            code: "REPORT_NOT_FOUND",
            title: "Not found",
            detail: "Report not found.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const dl = await deps.reportRepo.createDoctorDownloadUrl({
          doctorUserId: user.id,
          clinicId: ws.activeSession.clinic_id,
          reportId,
          requestId,
          clientIp,
        });
        sendJson(res, 200, dl, requestId);
        return;
      }

      // POST /api/v1/clinics/:clinicIdOrSlug/doctor/reports/:reportId/retract (OD-08 audited soft-retraction)
      const repRetractMatch = method === "POST" ? pathname.match(DOCTOR_REPORT_RETRACT_RE) : null;
      if (repRetractMatch?.[1] && repRetractMatch[2]) {
        const user = await deps.auth.getAuthenticatedUser(getHeader(req, "cookie"));
        if (!user) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Sign in as a verified doctor to retract diagnostic reports.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const ws = await deps.doctorRepo.requireActiveClinicWorkspace({
          userId: user.id,
          clinicIdOrSlug: decodeURIComponent(repRetractMatch[1]),
          requestId,
          clientIp,
        });
        const reportId = decodeURIComponent(repRetractMatch[2]);
        if (!UUID_RE.test(reportId)) {
          sendProblem(res, {
            status: 404,
            code: "REPORT_NOT_FOUND",
            title: "Not found",
            detail: "Report not found.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const raw = await readJsonBody(req);
        const parsed = RetractReportSchema.safeParse(raw);
        if (!parsed.success) {
          sendProblem(res, {
            status: 422,
            code: "VALIDATION_ERROR",
            title: "Validation failed",
            detail: formatZodError(parsed.error),
            instance: pathname,
            requestId,
          });
          return;
        }
        const retracted = await deps.reportRepo.retractReport({
          doctorUserId: user.id,
          clinicId: ws.activeSession.clinic_id,
          reportId,
          reason: parsed.data.reason,
          requestId,
          clientIp,
        });
        sendJson(res, 200, retracted, requestId);
        return;
      }

      // Strict Portal Isolation Guard: Clinic Owners & Verified Doctors can NEVER call /api/v1/portal/*
      if (pathname.startsWith("/api/v1/portal/")) {
        const portalUser = await deps.auth.getAuthenticatedUser(getHeader(req, "cookie"));
        if (!portalUser) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Sign in to your Patient Portal to continue.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const doctorCtx = await deps.doctorRepo.getDoctorContext(portalUser.id);
        const ownerProfile = deps.ownerRepo
          ? await deps.ownerRepo.getOwnerProfile(portalUser.id)
          : null;
        const nurseCtx = deps.nurseRepo
          ? await deps.nurseRepo.getNurseContext(portalUser.id)
          : { profile: null, clinics: [] };
        const pharmacistCtx = deps.pharmacyRepo
          ? await deps.pharmacyRepo.getPharmacistContext(portalUser.id)
          : { profile: null, clinics: [] };
        const receptionCtx = deps.receptionRepo
          ? await deps.receptionRepo.getReceptionistContext(portalUser.id)
          : { profile: null, clinics: [] };
        const labCtx = deps.labRepo
          ? await deps.labRepo.getLabTechContext(portalUser.id)
          : { profile: null, clinics: [] };
        if (
          doctorCtx.profile?.verification_status === "verified" ||
          ownerProfile?.status === "active" ||
          (nurseCtx.profile?.verification_status === "verified" && nurseCtx.clinics.length > 0) ||
          (pharmacistCtx.profile?.verification_status === "verified" &&
            pharmacistCtx.clinics.length > 0) ||
          (receptionCtx.profile?.verification_status === "verified" &&
            receptionCtx.clinics.length > 0) ||
          (labCtx.profile?.verification_status === "verified" && labCtx.clinics.length > 0)
        ) {
          sendProblem(res, {
            status: 403,
            code: "PORTAL_ROLE_MISMATCH",
            title: "Patient portal access denied",
            detail:
              "Non-patient accounts cannot access Patient Portal endpoints. Use your assigned portal instead.",
            instance: pathname,
            requestId,
          });
          return;
        }
      }

      // Strict Nurse Portal Guard & Endpoints (/api/v1/nurse/* — clinic-scoped vitals & care tasks only!)
      if (pathname.startsWith("/api/v1/nurse/")) {
        const nurseUser = await deps.auth.getAuthenticatedUser(getHeader(req, "cookie"));
        if (!nurseUser) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Sign in to your Nurse Portal to continue.",
            instance: pathname,
            requestId,
          });
          return;
        }
        if (!deps.nurseRepo) {
          sendProblem(res, {
            status: 503,
            code: "NURSE_PORTAL_UNAVAILABLE",
            title: "Nurse portal unavailable",
            detail: "Nurse portal service is not configured.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const nurseCtx = await deps.nurseRepo.getNurseContext(nurseUser.id);
        if (!nurseCtx.profile || nurseCtx.profile.verification_status !== "verified" || nurseCtx.clinics.length === 0) {
          sendProblem(res, {
            status: 403,
            code: "NURSE_ACCOUNT_REQUIRED",
            title: "Verified clinic nurse required",
            detail:
              "Only active clinic nurses provisioned by a facility owner can access the Nurse Portal.",
            instance: pathname,
            requestId,
          });
          return;
        }

        // GET /api/v1/nurse/workspace
        if (pathname === "/api/v1/nurse/workspace" && method === "GET") {
          const clinicIdParam = urlObj.searchParams.get("clinic_id") || undefined;
          const ws = await deps.nurseRepo.getNurseWorkspace(nurseUser.id, clinicIdParam);
          sendJson(res, 200, ws, requestId);
          return;
        }

        // PATCH /api/v1/nurse/tasks/:taskId
        const taskPatchMatch = method === "PATCH" ? pathname.match(NURSE_TASK_PATCH_RE) : null;
        if (taskPatchMatch?.[1]) {
          const taskId = decodeURIComponent(taskPatchMatch[1]);
          if (!UUID_RE.test(taskId)) {
            sendProblem(res, {
              status: 404,
              code: "TASK_NOT_FOUND",
              title: "Task not found",
              detail: "Invalid care task identifier.",
              instance: pathname,
              requestId,
            });
            return;
          }
          const raw = await readJsonBody(req);
          const parsed = UpdateNurseTaskStatusSchema.safeParse(raw);
          if (!parsed.success) {
            sendProblem(res, {
              status: 422,
              code: "VALIDATION_ERROR",
              title: "Validation failed",
              detail: formatZodError(parsed.error),
              instance: pathname,
              requestId,
            });
            return;
          }
          const updated = await deps.nurseRepo.updateTaskStatusByNurse({
            nurseUserId: nurseUser.id,
            taskId,
            status: parsed.data.status,
            completionNotes: parsed.data.completion_notes,
            requestId,
            clientIp,
          });
          sendJson(res, 200, updated, requestId);
          return;
        }

        // POST /api/v1/nurse/vitals
        if (pathname === "/api/v1/nurse/vitals" && method === "POST") {
          const raw = await readJsonBody(req);
          const parsed = RecordNurseVitalsSchema.safeParse(raw);
          if (!parsed.success) {
            sendProblem(res, {
              status: 422,
              code: "VALIDATION_ERROR",
              title: "Validation failed",
              detail: formatZodError(parsed.error),
              instance: pathname,
              requestId,
            });
            return;
          }
          const recorded = await deps.nurseRepo.recordVitalsByNurse({
            nurseUserId: nurseUser.id,
            clinicId: parsed.data.clinic_id,
            nammaArogyaId: parsed.data.namma_arogya_id,
            taskId: parsed.data.task_id,
            bpSystolic: parsed.data.bp_systolic,
            bpDiastolic: parsed.data.bp_diastolic,
            pulseBpm: parsed.data.pulse_bpm,
            temperatureC: parsed.data.temperature_c,
            spo2Percent: parsed.data.spo2_percent,
            weightKg: parsed.data.weight_kg,
            observationNote: parsed.data.observation_note,
            requestId,
            clientIp,
          });
          sendJson(res, 201, recorded, requestId);
          return;
        }

        sendProblem(res, {
          status: 404,
          code: "NOT_FOUND",
          title: "Not found",
          detail: "The requested Nurse Portal endpoint does not exist.",
          instance: pathname,
          requestId,
        });
        return;
      }

      // Strict Pharmacy Portal Guard & Endpoints (/api/v1/pharmacy/* — finalized Rx verification & dispensing ONLY!)
      if (pathname.startsWith("/api/v1/pharmacy/")) {
        const pharmacistUser = await deps.auth.getAuthenticatedUser(getHeader(req, "cookie"));
        if (!pharmacistUser) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Sign in to your Pharmacy Portal to continue.",
            instance: pathname,
            requestId,
          });
          return;
        }
        if (!deps.pharmacyRepo) {
          sendProblem(res, {
            status: 503,
            code: "PHARMACY_PORTAL_UNAVAILABLE",
            title: "Pharmacy portal unavailable",
            detail: "Pharmacy portal service is not configured.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const pharmacistCtx = await deps.pharmacyRepo.getPharmacistContext(pharmacistUser.id);
        if (
          !pharmacistCtx.profile ||
          pharmacistCtx.profile.verification_status !== "verified" ||
          pharmacistCtx.clinics.length === 0
        ) {
          sendProblem(res, {
            status: 403,
            code: "PHARMACIST_ACCOUNT_REQUIRED",
            title: "Verified pharmacist required",
            detail:
              "Only active pharmacists provisioned by a clinic or hospital owner can access the Pharmacy Portal.",
            instance: pathname,
            requestId,
          });
          return;
        }

        // GET /api/v1/pharmacy/workspace
        if (pathname === "/api/v1/pharmacy/workspace" && method === "GET") {
          const clinicIdParam = urlObj.searchParams.get("clinic_id") || undefined;
          const ws = await deps.pharmacyRepo.getPharmacyWorkspace(pharmacistUser.id, clinicIdParam);
          sendJson(res, 200, ws, requestId);
          return;
        }

        // POST /api/v1/pharmacy/lookup (rate-limited, audited, finalized prescriptions ONLY)
        if (pathname === "/api/v1/pharmacy/lookup" && method === "POST") {
          const rlUser = deps.rateLimiter.checkAndIncrement(
            `user:${pharmacistUser.id}:pharmacy_lookup`,
            DOCTOR_PATIENT_LOOKUP_RULES,
          );
          applyRateLimitHeaders(res, rlUser);
          if (!rlUser.allowed) {
            sendProblem(res, {
              status: rlUser.statusCode,
              code: rlUser.statusCode === 503 ? "RATE_LIMITER_UNAVAILABLE" : "RATE_LIMITED",
              title: "Too many prescription lookup requests",
              detail: "Rate limit exceeded for Patient ID lookup. Wait before retrying.",
              instance: pathname,
              requestId,
            });
            return;
          }
          const raw = await readJsonBody(req);
          const parsed = PharmacyPatientLookupSchema.safeParse(raw);
          if (!parsed.success) {
            sendProblem(res, {
              status: 422,
              code: "VALIDATION_ERROR",
              title: "Validation failed",
              detail: formatZodError(parsed.error),
              instance: pathname,
              requestId,
            });
            return;
          }
          const lookupResult = await deps.pharmacyRepo.lookupPatientPrescriptions({
            pharmacistUserId: pharmacistUser.id,
            clinicId: parsed.data.clinic_id,
            nammaArogyaId: parsed.data.namma_arogya_id,
            requestId,
            clientIp,
          });
          sendJson(res, 200, lookupResult, requestId);
          return;
        }

        // POST /api/v1/pharmacy/prescriptions/:prescriptionId/dispense
        const dispenseMatch = method === "POST" ? pathname.match(PHARMACY_DISPENSE_RE) : null;
        if (dispenseMatch?.[1]) {
          const prescriptionId = decodeURIComponent(dispenseMatch[1]);
          if (!UUID_RE.test(prescriptionId)) {
            sendProblem(res, {
              status: 404,
              code: "PRESCRIPTION_NOT_FOUND",
              title: "Prescription not found",
              detail: "Invalid prescription identifier.",
              instance: pathname,
              requestId,
            });
            return;
          }
          const raw = await readJsonBody(req);
          const parsed = RecordPrescriptionDispenseSchema.safeParse(raw);
          if (!parsed.success) {
            sendProblem(res, {
              status: 422,
              code: "VALIDATION_ERROR",
              title: "Validation failed",
              detail: formatZodError(parsed.error),
              instance: pathname,
              requestId,
            });
            return;
          }
          const outcome = await executeIdempotent({
            store: idempotencyStore,
            actorUserId: pharmacistUser.id,
            idempotencyKey: getHeader(req, "idempotency-key"),
            method,
            routePath: pathname,
            body: parsed.data,
            execute: async () => ({
              statusCode: 201,
              body: await deps.pharmacyRepo!.recordPrescriptionDispense({
                pharmacistUserId: pharmacistUser.id,
                clinicId: parsed.data.clinic_id,
                prescriptionId,
                dispenseStatus: parsed.data.dispense_status,
                dispensedItemsSummary: parsed.data.dispensed_items_summary,
                batchReference: parsed.data.batch_reference,
                pharmacistNotes: parsed.data.pharmacist_notes,
                requestId,
                clientIp,
              }),
            }),
          });
          if (outcome.replayed) res.setHeader("X-Idempotent-Replayed", "true");
          sendJson(res, outcome.statusCode, outcome.body, requestId);
          return;
        }

        sendProblem(res, {
          status: 404,
          code: "NOT_FOUND",
          title: "Not found",
          detail: "The requested Pharmacy Portal endpoint does not exist.",
          instance: pathname,
          requestId,
        });
        return;
      }

      // Strict Reception Portal Guard & Endpoints (/api/v1/reception/* — front-desk lookup, walk-in booking & queue check-in ONLY!)
      if (pathname.startsWith("/api/v1/reception/")) {
        const receptionUser = await deps.auth.getAuthenticatedUser(getHeader(req, "cookie"));
        if (!receptionUser) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Sign in to your Reception Portal to continue.",
            instance: pathname,
            requestId,
          });
          return;
        }
        if (!deps.receptionRepo) {
          sendProblem(res, {
            status: 503,
            code: "RECEPTION_PORTAL_UNAVAILABLE",
            title: "Reception portal unavailable",
            detail: "Reception portal service is not configured.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const receptionCtx = await deps.receptionRepo.getReceptionistContext(receptionUser.id);
        if (
          !receptionCtx.profile ||
          receptionCtx.profile.verification_status !== "verified" ||
          receptionCtx.clinics.length === 0
        ) {
          sendProblem(res, {
            status: 403,
            code: "RECEPTIONIST_ACCOUNT_REQUIRED",
            title: "Verified receptionist required",
            detail:
              "Only active receptionists provisioned by a clinic or hospital owner can access the Reception Portal.",
            instance: pathname,
            requestId,
          });
          return;
        }

        // GET /api/v1/reception/workspace
        if (pathname === "/api/v1/reception/workspace" && method === "GET") {
          const clinicIdParam = urlObj.searchParams.get("clinic_id") || undefined;
          const ws = await deps.receptionRepo.getReceptionWorkspace(
            receptionUser.id,
            clinicIdParam,
          );
          sendJson(res, 200, ws, requestId);
          return;
        }

        // POST /api/v1/reception/patients/lookup (rate-limited, audited, zero clinical PHI)
        if (pathname === "/api/v1/reception/patients/lookup" && method === "POST") {
          const rlUser = deps.rateLimiter.checkAndIncrement(
            `user:${receptionUser.id}:reception_lookup`,
            DOCTOR_PATIENT_LOOKUP_RULES,
          );
          applyRateLimitHeaders(res, rlUser);
          if (!rlUser.allowed) {
            sendProblem(res, {
              status: rlUser.statusCode,
              code: rlUser.statusCode === 503 ? "RATE_LIMITER_UNAVAILABLE" : "RATE_LIMITED",
              title: "Too many patient lookup requests",
              detail: "Rate limit exceeded for Patient ID lookup. Wait before retrying.",
              instance: pathname,
              requestId,
            });
            return;
          }
          const raw = await readJsonBody(req);
          const parsed = ReceptionPatientLookupSchema.safeParse(raw);
          if (!parsed.success) {
            sendProblem(res, {
              status: 422,
              code: "VALIDATION_ERROR",
              title: "Validation failed",
              detail: formatZodError(parsed.error),
              instance: pathname,
              requestId,
            });
            return;
          }
          const patient = await deps.receptionRepo.lookupPatientForDesk({
            receptionistUserId: receptionUser.id,
            clinicId: parsed.data.clinic_id,
            nammaArogyaId: parsed.data.namma_arogya_id,
            requestId,
            clientIp,
          });
          sendJson(res, 200, patient, requestId);
          return;
        }

        // POST /api/v1/reception/appointments (walk-in or scheduled front-desk booking)
        if (pathname === "/api/v1/reception/appointments" && method === "POST") {
          const raw = await readJsonBody(req);
          const parsed = ReceptionBookAppointmentSchema.safeParse(raw);
          if (!parsed.success) {
            sendProblem(res, {
              status: 422,
              code: "VALIDATION_ERROR",
              title: "Validation failed",
              detail: formatZodError(parsed.error),
              instance: pathname,
              requestId,
            });
            return;
          }
          const created = await deps.receptionRepo.bookAppointmentAtDesk({
            receptionistUserId: receptionUser.id,
            clinicId: parsed.data.clinic_id,
            nammaArogyaId: parsed.data.namma_arogya_id,
            doctorUserId: parsed.data.doctor_user_id,
            scheduledStartAt: parsed.data.scheduled_start_at,
            scheduledEndAt: parsed.data.scheduled_end_at,
            visitType: parsed.data.visit_type,
            notes: parsed.data.notes,
            checkInImmediately: parsed.data.check_in_immediately,
            requestId,
            clientIp,
          });
          sendJson(res, 201, created, requestId);
          return;
        }

        // POST /api/v1/reception/appointments/:appointmentId/check-in
        const checkinMatch = method === "POST" ? pathname.match(RECEPTION_APPT_CHECKIN_RE) : null;
        if (checkinMatch?.[1]) {
          const appointmentId = decodeURIComponent(checkinMatch[1]);
          if (!UUID_RE.test(appointmentId)) {
            sendProblem(res, {
              status: 404,
              code: "APPOINTMENT_NOT_FOUND",
              title: "Appointment not found",
              detail: "Invalid appointment identifier.",
              instance: pathname,
              requestId,
            });
            return;
          }
          const checkedIn = await deps.receptionRepo.checkInAppointment({
            receptionistUserId: receptionUser.id,
            appointmentId,
            requestId,
            clientIp,
          });
          sendJson(res, 200, checkedIn, requestId);
          return;
        }

        // PATCH /api/v1/reception/appointments/:appointmentId (cancelled / no_show)
        const apptStatusMatch = method === "PATCH" ? pathname.match(RECEPTION_APPT_STATUS_RE) : null;
        if (apptStatusMatch?.[1]) {
          const appointmentId = decodeURIComponent(apptStatusMatch[1]);
          if (!UUID_RE.test(appointmentId)) {
            sendProblem(res, {
              status: 404,
              code: "APPOINTMENT_NOT_FOUND",
              title: "Appointment not found",
              detail: "Invalid appointment identifier.",
              instance: pathname,
              requestId,
            });
            return;
          }
          const raw = await readJsonBody(req);
          const parsed = ReceptionUpdateAppointmentStatusSchema.safeParse(raw);
          if (!parsed.success) {
            sendProblem(res, {
              status: 422,
              code: "VALIDATION_ERROR",
              title: "Validation failed",
              detail: formatZodError(parsed.error),
              instance: pathname,
              requestId,
            });
            return;
          }
          const updated = await deps.receptionRepo.updateAppointmentStatusAtDesk({
            receptionistUserId: receptionUser.id,
            appointmentId,
            status: parsed.data.status,
            reason: parsed.data.reason,
            requestId,
            clientIp,
          });
          sendJson(res, 200, updated, requestId);
          return;
        }

        // GET /api/v1/reception/bills
        if (pathname === "/api/v1/reception/bills" && method === "GET") {
          if (!deps.billingRepo) {
            sendProblem(res, {
              status: 503,
              code: "BILLING_UNAVAILABLE",
              title: "Billing service unavailable",
              detail: "Clinic billing repository is not configured.",
              instance: pathname,
              requestId,
            });
            return;
          }
          const clinicIdParam = urlObj.searchParams.get("clinic_id") || undefined;
          const result = await deps.billingRepo.listClinicBillsForReceptionist(
            receptionUser.id,
            clinicIdParam,
          );
          const page = paginateArray(result.bills, parsePaginationParams(urlObj));
          sendJson(res, 200, { ...result, bills: page.items, pagination: page.pagination }, requestId);
          return;
        }

        // POST /api/v1/reception/bills
        if (pathname === "/api/v1/reception/bills" && method === "POST") {
          if (!deps.billingRepo) {
            sendProblem(res, {
              status: 503,
              code: "BILLING_UNAVAILABLE",
              title: "Billing service unavailable",
              detail: "Clinic billing repository is not configured.",
              instance: pathname,
              requestId,
            });
            return;
          }
          const raw = await readJsonBody(req);
          const parsed = CreateClinicBillSchema.safeParse(raw);
          if (!parsed.success) {
            sendProblem(res, {
              status: 422,
              code: "VALIDATION_ERROR",
              title: "Validation failed",
              detail: formatZodError(parsed.error),
              instance: pathname,
              requestId,
            });
            return;
          }
          const outcome = await executeIdempotent({
            store: idempotencyStore,
            actorUserId: receptionUser.id,
            idempotencyKey: getHeader(req, "idempotency-key"),
            method,
            routePath: pathname,
            body: parsed.data,
            execute: async () => ({
              statusCode: 201,
              body: await deps.billingRepo!.createClinicBillAtDesk({
                actorUserId: receptionUser.id,
                actorRole: "receptionist",
                clinicId: parsed.data.clinic_id,
                nammaArogyaId: parsed.data.namma_arogya_id,
                appointmentId: parsed.data.appointment_id,
                items: parsed.data.items,
                discountPaise: parsed.data.discount_paise,
                paymentMethod: parsed.data.payment_method,
                paymentReference: parsed.data.payment_reference,
                markPaidImmediately: parsed.data.mark_paid_immediately,
                notes: parsed.data.notes,
                requestId,
                clientIp,
              }),
            }),
          });
          if (outcome.replayed) res.setHeader("X-Idempotent-Replayed", "true");
          sendJson(res, outcome.statusCode, outcome.body, requestId);
          return;
        }

        // POST /api/v1/reception/bills/:billId/pay
        const billPayMatch = method === "POST" ? pathname.match(RECEPTION_BILL_PAY_RE) : null;
        if (billPayMatch?.[1]) {
          if (!deps.billingRepo) {
            sendProblem(res, {
              status: 503,
              code: "BILLING_UNAVAILABLE",
              title: "Billing service unavailable",
              detail: "Clinic billing repository is not configured.",
              instance: pathname,
              requestId,
            });
            return;
          }
          const billId = decodeURIComponent(billPayMatch[1]);
          if (!UUID_RE.test(billId)) {
            sendProblem(res, {
              status: 404,
              code: "BILL_NOT_FOUND",
              title: "Bill not found",
              detail: "Invalid clinic bill identifier.",
              instance: pathname,
              requestId,
            });
            return;
          }
          const raw = await readJsonBody(req);
          const parsed = RecordBillPaymentSchema.safeParse(raw);
          if (!parsed.success) {
            sendProblem(res, {
              status: 422,
              code: "VALIDATION_ERROR",
              title: "Validation failed",
              detail: formatZodError(parsed.error),
              instance: pathname,
              requestId,
            });
            return;
          }
          const outcome = await executeIdempotent({
            store: idempotencyStore,
            actorUserId: receptionUser.id,
            idempotencyKey: getHeader(req, "idempotency-key"),
            method,
            routePath: pathname,
            body: parsed.data,
            execute: async () => ({
              statusCode: 200,
              body: await deps.billingRepo!.recordBillPayment({
                actorUserId: receptionUser.id,
                actorRole: "receptionist",
                billId,
                paymentMethod: parsed.data.payment_method,
                paymentReference: parsed.data.payment_reference,
                requestId,
                clientIp,
              }),
            }),
          });
          if (outcome.replayed) res.setHeader("X-Idempotent-Replayed", "true");
          sendJson(res, outcome.statusCode, outcome.body, requestId);
          return;
        }

        // POST /api/v1/reception/bills/:billId/void
        const billVoidMatch = method === "POST" ? pathname.match(RECEPTION_BILL_VOID_RE) : null;
        if (billVoidMatch?.[1]) {
          if (!deps.billingRepo) {
            sendProblem(res, {
              status: 503,
              code: "BILLING_UNAVAILABLE",
              title: "Billing service unavailable",
              detail: "Clinic billing repository is not configured.",
              instance: pathname,
              requestId,
            });
            return;
          }
          const billId = decodeURIComponent(billVoidMatch[1]);
          if (!UUID_RE.test(billId)) {
            sendProblem(res, {
              status: 404,
              code: "BILL_NOT_FOUND",
              title: "Bill not found",
              detail: "Invalid clinic bill identifier.",
              instance: pathname,
              requestId,
            });
            return;
          }
          const raw = await readJsonBody(req);
          const parsed = VoidClinicBillSchema.safeParse(raw);
          if (!parsed.success) {
            sendProblem(res, {
              status: 422,
              code: "VALIDATION_ERROR",
              title: "Validation failed",
              detail: formatZodError(parsed.error),
              instance: pathname,
              requestId,
            });
            return;
          }
          const voided = await deps.billingRepo.voidClinicBill({
            actorUserId: receptionUser.id,
            actorRole: "receptionist",
            billId,
            reason: parsed.data.reason,
            requestId,
            clientIp,
          });
          sendJson(res, 200, voided, requestId);
          return;
        }

        sendProblem(res, {
          status: 404,
          code: "NOT_FOUND",
          title: "Not found",
          detail: "The requested Reception Portal endpoint does not exist.",
          instance: pathname,
          requestId,
        });
        return;
      }

      // Strict Lab / Diagnostic Technician Portal Guard & Endpoints (/api/v1/lab/*)
      if (pathname.startsWith("/api/v1/lab/")) {
        const labUser = await deps.auth.getAuthenticatedUser(getHeader(req, "cookie"));
        if (!labUser) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Sign in to your Lab Portal to continue.",
            instance: pathname,
            requestId,
          });
          return;
        }
        if (!deps.labRepo) {
          sendProblem(res, {
            status: 503,
            code: "LAB_PORTAL_UNAVAILABLE",
            title: "Lab portal unavailable",
            detail: "Lab portal service is not configured.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const labCtx = await deps.labRepo.getLabTechContext(labUser.id);
        if (
          !labCtx.profile ||
          labCtx.profile.verification_status !== "verified" ||
          labCtx.clinics.length === 0
        ) {
          sendProblem(res, {
            status: 403,
            code: "LAB_TECH_ACCOUNT_REQUIRED",
            title: "Verified lab technician required",
            detail:
              "Only active lab technicians provisioned by a clinic or hospital owner can access the Lab Portal.",
            instance: pathname,
            requestId,
          });
          return;
        }

        // GET /api/v1/lab/workspace
        if (pathname === "/api/v1/lab/workspace" && method === "GET") {
          const clinicIdParam = urlObj.searchParams.get("clinic_id") || undefined;
          const ws = await deps.labRepo.getLabWorkspace(labUser.id, clinicIdParam);
          sendJson(res, 200, ws, requestId);
          return;
        }

        // POST /api/v1/lab/orders/:orderId/report/upload-url
        const labInitMatch = method === "POST" ? pathname.match(LAB_ORDER_UPLOAD_INIT_RE) : null;
        if (labInitMatch?.[1]) {
          const orderId = decodeURIComponent(labInitMatch[1]);
          if (!UUID_RE.test(orderId)) {
            sendProblem(res, {
              status: 404,
              code: "LAB_ORDER_NOT_FOUND",
              title: "Lab order not found",
              detail: "Invalid diagnostic order identifier.",
              instance: pathname,
              requestId,
            });
            return;
          }
          const raw = await readJsonBody(req);
          const parsed = InitiateLabReportUploadSchema.safeParse(raw);
          if (!parsed.success) {
            sendProblem(res, {
              status: 422,
              code: "VALIDATION_ERROR",
              title: "Validation failed",
              detail: formatZodError(parsed.error),
              instance: pathname,
              requestId,
            });
            return;
          }
          const init = await deps.labRepo.initiateOrderReportUpload({
            labTechUserId: labUser.id,
            orderId,
            title: parsed.data.title,
            filename: parsed.data.filename,
            contentType: parsed.data.content_type,
            sizeBytes: parsed.data.size_bytes,
            requestId,
            clientIp,
          });
          sendJson(res, 201, init, requestId);
          return;
        }

        // POST /api/v1/lab/orders/:orderId/report/:reportId/confirm
        const labConfirmMatch =
          method === "POST" ? pathname.match(LAB_ORDER_UPLOAD_CONFIRM_RE) : null;
        if (labConfirmMatch?.[1] && labConfirmMatch[2]) {
          const orderId = decodeURIComponent(labConfirmMatch[1]);
          const reportId = decodeURIComponent(labConfirmMatch[2]);
          if (!UUID_RE.test(orderId) || !UUID_RE.test(reportId)) {
            sendProblem(res, {
              status: 404,
              code: "LAB_ORDER_NOT_FOUND",
              title: "Not found",
              detail: "Invalid order or report identifier.",
              instance: pathname,
              requestId,
            });
            return;
          }
          const raw = await readJsonBody(req);
          const parsed = ConfirmLabReportUploadSchema.safeParse(raw);
          if (!parsed.success) {
            sendProblem(res, {
              status: 422,
              code: "VALIDATION_ERROR",
              title: "Validation failed",
              detail: formatZodError(parsed.error),
              instance: pathname,
              requestId,
            });
            return;
          }
          const outcome = await deps.labRepo.confirmOrderReportUpload({
            labTechUserId: labUser.id,
            orderId,
            reportId,
            technicianNotes: parsed.data.technician_notes,
            requestId,
            clientIp,
          });
          sendJson(res, 200, outcome, requestId);
          return;
        }

        // PATCH /api/v1/lab/orders/:orderId
        const labPatchMatch = method === "PATCH" ? pathname.match(LAB_ORDER_STATUS_RE) : null;
        if (labPatchMatch?.[1]) {
          const orderId = decodeURIComponent(labPatchMatch[1]);
          if (!UUID_RE.test(orderId)) {
            sendProblem(res, {
              status: 404,
              code: "LAB_ORDER_NOT_FOUND",
              title: "Lab order not found",
              detail: "Invalid diagnostic order identifier.",
              instance: pathname,
              requestId,
            });
            return;
          }
          const raw = await readJsonBody(req);
          const parsed = UpdateLabOrderStatusSchema.safeParse(raw);
          if (!parsed.success) {
            sendProblem(res, {
              status: 422,
              code: "VALIDATION_ERROR",
              title: "Validation failed",
              detail: formatZodError(parsed.error),
              instance: pathname,
              requestId,
            });
            return;
          }
          const updated = await deps.labRepo.updateLabOrderStatusByTech({
            labTechUserId: labUser.id,
            orderId,
            status: parsed.data.status,
            technicianNotes: parsed.data.technician_notes,
            requestId,
            clientIp,
          });
          sendJson(res, 200, updated, requestId);
          return;
        }

        sendProblem(res, {
          status: 404,
          code: "NOT_FOUND",
          title: "Not found",
          detail: "The requested Lab Portal endpoint does not exist.",
          instance: pathname,
          requestId,
        });
        return;
      }

      // Strict Owner Portal Guard & Endpoints (/api/v1/owner/* — ZERO patient PHI access!)
      if (pathname.startsWith("/api/v1/owner/")) {
        const ownerUser = await deps.auth.getAuthenticatedUser(getHeader(req, "cookie"));
        if (!ownerUser) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Sign in to your Clinic / Hospital Owner Portal to continue.",
            instance: pathname,
            requestId,
          });
          return;
        }
        if (!deps.ownerRepo) {
          sendProblem(res, {
            status: 503,
            code: "OWNER_PORTAL_UNAVAILABLE",
            title: "Owner portal unavailable",
            detail: "Facility owner service is not configured.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const ownerProfile = await deps.ownerRepo.getOwnerProfile(ownerUser.id);
        if (!ownerProfile || ownerProfile.status !== "active") {
          sendProblem(res, {
            status: 403,
            code: "OWNER_ACCOUNT_REQUIRED",
            title: "Clinic owner account required",
            detail:
              "Only active Clinic or Hospital Owner accounts can access Facility Admin endpoints.",
            instance: pathname,
            requestId,
          });
          return;
        }

        // GET /api/v1/owner/facilities
        if (pathname === "/api/v1/owner/facilities" && method === "GET") {
          const items = await deps.ownerRepo.listOwnedFacilities(ownerUser.id);
          sendJson(res, 200, { owner: ownerProfile, items }, requestId);
          return;
        }

        // POST /api/v1/owner/facilities (register additional branch)
        if (pathname === "/api/v1/owner/facilities" && method === "POST") {
          const raw = await readJsonBody(req);
          const parsed = CreateFacilitySchema.safeParse(raw);
          if (!parsed.success) {
            sendProblem(res, {
              status: 422,
              code: "VALIDATION_ERROR",
              title: "Validation failed",
              detail: formatZodError(parsed.error),
              instance: pathname,
              requestId,
            });
            return;
          }
          const created = await deps.ownerRepo.createAdditionalFacility({
            ownerUserId: ownerUser.id,
            facilityName: parsed.data.facility_name,
            facilityType: parsed.data.facility_type,
            licenseNumber: parsed.data.license_number,
            city: parsed.data.city,
            state: parsed.data.state,
            addressLine: parsed.data.address_line,
            facilityPhone: parsed.data.facility_phone,
            requestId,
            clientIp,
          });
          await cache.invalidatePrefix("clinics:");
          sendJson(res, 201, created, requestId);
          return;
        }

        // GET /api/v1/owner/facilities/:clinicId/bills (facility revenue & bills ledger)
        const ownerBillsMatch = method === "GET" ? pathname.match(OWNER_FACILITY_BILLS_RE) : null;
        if (ownerBillsMatch?.[1]) {
          if (!deps.billingRepo) {
            sendProblem(res, {
              status: 503,
              code: "BILLING_UNAVAILABLE",
              title: "Billing service unavailable",
              detail: "Clinic billing repository is not configured.",
              instance: pathname,
              requestId,
            });
            return;
          }
          const clinicId = decodeURIComponent(ownerBillsMatch[1]);
          if (!UUID_RE.test(clinicId)) {
            sendProblem(res, {
              status: 404,
              code: "FACILITY_NOT_FOUND",
              title: "Facility not found",
              detail: "Invalid facility identifier.",
              instance: pathname,
              requestId,
            });
            return;
          }
          const result = await deps.billingRepo.listClinicBillsForOwner({
            ownerUserId: ownerUser.id,
            clinicId,
          });
          const page = paginateArray(result.bills, parsePaginationParams(urlObj));
          sendJson(res, 200, { ...result, bills: page.items, pagination: page.pagination }, requestId);
          return;
        }

        // GET /api/v1/owner/facilities/:clinicId/staff
        const staffListMatch = method === "GET" ? pathname.match(OWNER_FACILITY_STAFF_RE) : null;
        if (staffListMatch?.[1]) {
          const clinicId = decodeURIComponent(staffListMatch[1]);
          if (!UUID_RE.test(clinicId)) {
            sendProblem(res, {
              status: 404,
              code: "FACILITY_NOT_FOUND",
              title: "Facility not found",
              detail: "Invalid facility identifier.",
              instance: pathname,
              requestId,
            });
            return;
          }
          const items = await deps.ownerRepo.listFacilityRoster({
            ownerUserId: ownerUser.id,
            clinicId,
          });
          const page = paginateArray(items, parsePaginationParams(urlObj));
          sendJson(res, 200, { clinic_id: clinicId, items: page.items, pagination: page.pagination }, requestId);
          return;
        }

        // POST /api/v1/owner/facilities/:clinicId/doctors (onboard verified doctor)
        const docOnboardMatch =
          method === "POST" ? pathname.match(OWNER_FACILITY_DOCTORS_RE) : null;
        if (docOnboardMatch?.[1]) {
          const clinicId = decodeURIComponent(docOnboardMatch[1]);
          if (!UUID_RE.test(clinicId)) {
            sendProblem(res, {
              status: 404,
              code: "FACILITY_NOT_FOUND",
              title: "Facility not found",
              detail: "Invalid facility identifier.",
              instance: pathname,
              requestId,
            });
            return;
          }
          const raw = await readJsonBody(req);
          const parsed = OnboardDoctorSchema.safeParse(raw);
          if (!parsed.success) {
            sendProblem(res, {
              status: 422,
              code: "VALIDATION_ERROR",
              title: "Validation failed",
              detail: formatZodError(parsed.error),
              instance: pathname,
              requestId,
            });
            return;
          }
          const provisioned = await deps.auth.provisionVerifiedUser({
            email: parsed.data.email,
            password: parsed.data.initial_password,
            fullName: parsed.data.full_name,
          });
          try {
            const member = await deps.ownerRepo.onboardDoctorToFacility({
              ownerUserId: ownerUser.id,
              clinicId,
              doctorUserId: provisioned.user.id,
              fullName: parsed.data.full_name,
              registrationNumber: parsed.data.registration_number,
              discipline: parsed.data.discipline,
              specialty: parsed.data.specialty,
              requestId,
              clientIp,
            });
            await cache.invalidatePrefix("clinics:");
            sendJson(res, 201, member, requestId);
          } catch (err) {
            if (provisioned.created) {
              await deps.auth.deleteUserBestEffort(provisioned.user.id);
            }
            throw err;
          }
          return;
        }

        // POST /api/v1/owner/facilities/:clinicId/staff (onboard nurse, pharmacist, admin, receptionist)
        const staffOnboardMatch =
          method === "POST" ? pathname.match(OWNER_FACILITY_STAFF_RE) : null;
        if (staffOnboardMatch?.[1]) {
          const clinicId = decodeURIComponent(staffOnboardMatch[1]);
          if (!UUID_RE.test(clinicId)) {
            sendProblem(res, {
              status: 404,
              code: "FACILITY_NOT_FOUND",
              title: "Facility not found",
              detail: "Invalid facility identifier.",
              instance: pathname,
              requestId,
            });
            return;
          }
          const raw = await readJsonBody(req);
          const parsed = OnboardStaffSchema.safeParse(raw);
          if (!parsed.success) {
            sendProblem(res, {
              status: 422,
              code: "VALIDATION_ERROR",
              title: "Validation failed",
              detail: formatZodError(parsed.error),
              instance: pathname,
              requestId,
            });
            return;
          }
          const provisioned = await deps.auth.provisionVerifiedUser({
            email: parsed.data.email,
            password: parsed.data.initial_password,
            fullName: parsed.data.full_name,
          });
          try {
            const member = await deps.ownerRepo.onboardStaffToFacility({
              ownerUserId: ownerUser.id,
              clinicId,
              staffUserId: provisioned.user.id,
              fullName: parsed.data.full_name,
              staffRole: parsed.data.staff_role,
              licenseNumber: parsed.data.license_number || null,
              requestId,
              clientIp,
            });
            sendJson(res, 201, member, requestId);
          } catch (err) {
            if (provisioned.created) {
              await deps.auth.deleteUserBestEffort(provisioned.user.id);
            }
            throw err;
          }
          return;
        }

        // PATCH /api/v1/owner/facilities/:clinicId/members/:membershipId
        const memberPatchMatch =
          method === "PATCH" ? pathname.match(OWNER_FACILITY_MEMBER_RE) : null;
        if (memberPatchMatch?.[1] && memberPatchMatch[2]) {
          const clinicId = decodeURIComponent(memberPatchMatch[1]);
          const membershipId = decodeURIComponent(memberPatchMatch[2]);
          if (!UUID_RE.test(clinicId) || !UUID_RE.test(membershipId)) {
            sendProblem(res, {
              status: 404,
              code: "MEMBERSHIP_NOT_FOUND",
              title: "Not found",
              detail: "Invalid facility or membership identifier.",
              instance: pathname,
              requestId,
            });
            return;
          }
          const raw = await readJsonBody(req);
          const parsed = UpdateOwnerMemberStatusSchema.safeParse(raw);
          if (!parsed.success) {
            sendProblem(res, {
              status: 422,
              code: "VALIDATION_ERROR",
              title: "Validation failed",
              detail: formatZodError(parsed.error),
              instance: pathname,
              requestId,
            });
            return;
          }
          const updated = await deps.ownerRepo.updateFacilityMemberStatus({
            ownerUserId: ownerUser.id,
            clinicId,
            membershipId,
            status: parsed.data.status,
            requestId,
            clientIp,
          });
          sendJson(res, 200, updated, requestId);
          return;
        }

        sendProblem(res, {
          status: 404,
          code: "NOT_FOUND",
          title: "Not found",
          detail: "The requested Owner Portal endpoint does not exist.",
          instance: pathname,
          requestId,
        });
        return;
      }

      // GET /api/v1/portal/clinics (Track C V2: Participating clinics & verified doctors directory for patient booking)
      if (pathname === "/api/v1/portal/clinics" && method === "GET") {
        const cacheKey = "clinics:participating:v1";
        let clinics = await cache.getJson<unknown[]>(cacheKey);
        if (clinics) {
          res.setHeader("X-Cache", "HIT");
        } else {
          clinics = deps.bookingRepo ? await deps.bookingRepo.listParticipatingClinics() : [];
          await cache.setJson(cacheKey, clinics, 30);
          res.setHeader("X-Cache", "MISS");
        }
        const page = paginateArray(clinics, parsePaginationParams(urlObj));
        sendJson(res, 200, { items: page.items, pagination: page.pagination }, requestId);
        return;
      }

      // POST /api/v1/portal/appointments (Track C V2: Patient self-service appointment booking)
      if (pathname === "/api/v1/portal/appointments" && method === "POST") {
        const user = await deps.auth.getAuthenticatedUser(getHeader(req, "cookie"));
        if (!user) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Sign in to book an appointment.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const raw = await readJsonBody(req);
        const parsed = BookPatientAppointmentSchema.safeParse(raw);
        if (!parsed.success) {
          sendProblem(res, {
            status: 422,
            code: "VALIDATION_ERROR",
            title: "Validation failed",
            detail: formatZodError(parsed.error),
            instance: pathname,
            requestId,
          });
          return;
        }
        if (!deps.bookingRepo) {
          sendProblem(res, {
            status: 503,
            code: "BOOKING_UNAVAILABLE",
            title: "Booking service unavailable",
            detail: "Appointment booking is not configured.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const outcome = await executeIdempotent({
          store: idempotencyStore,
          actorUserId: user.id,
          idempotencyKey: getHeader(req, "idempotency-key"),
          method,
          routePath: pathname,
          body: parsed.data,
          execute: async () => ({
            statusCode: 201,
            body: await deps.bookingRepo!.bookPatientAppointment({
              patientUserId: user.id,
              clinicId: parsed.data.clinic_id,
              doctorUserId: parsed.data.doctor_user_id,
              scheduledStartAt: parsed.data.scheduled_start_at,
              scheduledEndAt: parsed.data.scheduled_end_at,
              visitType: parsed.data.visit_type,
              notes: parsed.data.notes,
              requestId,
              clientIp,
            }),
          }),
        });
        if (outcome.replayed) res.setHeader("X-Idempotent-Replayed", "true");
        sendJson(res, outcome.statusCode, outcome.body, requestId);
        return;
      }

      // POST /api/v1/portal/appointments/:appointmentId/cancel (Track C V2: Patient cancels own scheduled appointment)
      const patCancelApptMatch = method === "POST" ? pathname.match(PORTAL_CANCEL_APPT_RE) : null;
      if (patCancelApptMatch?.[1]) {
        const user = await deps.auth.getAuthenticatedUser(getHeader(req, "cookie"));
        if (!user) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Sign in to cancel your appointment.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const appointmentId = decodeURIComponent(patCancelApptMatch[1]);
        if (!UUID_RE.test(appointmentId)) {
          sendProblem(res, {
            status: 404,
            code: "APPOINTMENT_NOT_FOUND",
            title: "Appointment not found",
            detail: "Invalid appointment identifier.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const raw = await readJsonBody(req);
        const parsed = CancelPatientAppointmentSchema.safeParse(raw);
        if (!parsed.success) {
          sendProblem(res, {
            status: 422,
            code: "VALIDATION_ERROR",
            title: "Validation failed",
            detail: formatZodError(parsed.error),
            instance: pathname,
            requestId,
          });
          return;
        }
        if (!deps.bookingRepo) {
          sendProblem(res, {
            status: 503,
            code: "BOOKING_UNAVAILABLE",
            title: "Booking service unavailable",
            detail: "Appointment booking is not configured.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const cancelled = await deps.bookingRepo.cancelPatientAppointment({
          patientUserId: user.id,
          appointmentId,
          reason: parsed.data.reason,
          requestId,
          clientIp,
        });
        sendJson(res, 200, cancelled, requestId);
        return;
      }

      // POST /api/v1/portal/reports/:reportId/download-url (Patient audited 60s signed download URL)
      const patRepDlMatch = method === "POST" ? pathname.match(PORTAL_REPORT_DOWNLOAD_RE) : null;
      if (patRepDlMatch?.[1]) {
        const user = await deps.auth.getAuthenticatedUser(getHeader(req, "cookie"));
        if (!user) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Sign in to download your verified diagnostic reports.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const reportId = decodeURIComponent(patRepDlMatch[1]);
        if (!UUID_RE.test(reportId)) {
          sendProblem(res, {
            status: 404,
            code: "REPORT_NOT_FOUND",
            title: "Not found",
            detail: "Report not found.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const dl = await deps.reportRepo.createPatientDownloadUrl({
          patientUserId: user.id,
          reportId,
          requestId,
          clientIp,
        });
        sendJson(res, 200, dl, requestId);
        return;
      }

      // Patient Portal Read-Only Clinical Records & Explicit 403 Mutation Denial (PAT-04/05/06)
      const portalClinicalMatch = pathname.match(PORTAL_READONLY_CLINICAL_RE);
      if (portalClinicalMatch) {
        const user = await deps.auth.getAuthenticatedUser(getHeader(req, "cookie"));
        if (!user) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Sign in to view your Namma Arogya medical records.",
            instance: pathname,
            requestId,
          });
          return;
        }
        if (method !== "GET") {
          sendProblem(res, {
            status: 403,
            code: "PATIENT_CLINICAL_MUTATION_FORBIDDEN",
            title: "Clinician-authored records are read-only",
            detail:
              "Patients can read finalized clinician-authored records but can never create, edit, or delete them.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const portalRecords = await deps.clinicalRepo.getPortalRecordsForPatient({
          patientUserId: user.id,
          requestId,
          clientIp,
        });
        if (!portalRecords) {
          sendProblem(res, {
            status: 404,
            code: "PATIENT_PROFILE_NOT_FOUND",
            title: "Patient profile not found",
            detail: "No Namma Arogya patient profile exists for this account.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const [patientReports, patientDispenseLogs] = await Promise.all([
          deps.reportRepo.listReportsForPatient({
            patientId: portalRecords.patient_id,
          }),
          deps.pharmacyRepo
            ? deps.pharmacyRepo.listDispenseLogsForPatient(portalRecords.patient_id)
            : Promise.resolve([]),
        ]);
        const dispenseByRx = new Map<string, typeof patientDispenseLogs>();
        for (const dl of patientDispenseLogs) {
          const arr = dispenseByRx.get(dl.prescription_id) ?? [];
          arr.push(dl);
          dispenseByRx.set(dl.prescription_id, arr);
        }
        const prescriptionsWithDispense = portalRecords.prescriptions.map((rx) => ({
          ...rx,
          dispense_logs: dispenseByRx.get(rx.id) ?? [],
        }));
        const section = portalClinicalMatch[1];
        if (section === "summary") {
          sendJson(res, 200, { summary: portalRecords.summary, clinical_records_read_only: true }, requestId);
          return;
        }
        if (section === "encounters") {
          sendJson(res, 200, { items: portalRecords.encounters, clinical_records_read_only: true }, requestId);
          return;
        }
        if (section === "history") {
          sendJson(
            res,
            200,
            {
              history_entries: portalRecords.history_entries,
              surgeries: portalRecords.surgeries,
              clinical_records_read_only: true,
            },
            requestId,
          );
          return;
        }
        if (section === "prescriptions") {
          sendJson(
            res,
            200,
            { items: prescriptionsWithDispense, clinical_records_read_only: true },
            requestId,
          );
          return;
        }
        if (section === "reports") {
          sendJson(res, 200, { items: patientReports, clinical_records_read_only: true }, requestId);
          return;
        }
        if (section === "appointments") {
          sendJson(res, 200, { items: portalRecords.appointments, clinical_records_read_only: true }, requestId);
          return;
        }
        sendJson(
          res,
          200,
          { ...portalRecords, prescriptions: prescriptionsWithDispense, reports: patientReports },
          requestId,
        );
        return;
      }

      // GET /api/v1/portal/bills (Patient read-only GST bills & printable receipts)
      if (pathname === "/api/v1/portal/bills") {
        const user = await deps.auth.getAuthenticatedUser(getHeader(req, "cookie"));
        if (!user) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Sign in to view your clinic bills and receipts.",
            instance: pathname,
            requestId,
          });
          return;
        }
        if (method !== "GET") {
          sendProblem(res, {
            status: 403,
            code: "PATIENT_BILLING_READ_ONLY",
            title: "Clinic bills are read-only",
            detail: "Patients can view and print clinic receipts but cannot create or alter bills.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const items = deps.billingRepo ? await deps.billingRepo.listBillsForPatient(user.id) : [];
        sendJson(res, 200, { items, billing_read_only: true }, requestId);
        return;
      }

      // GET /api/v1/portal/access-logs (Patient access transparency + active clinic grants)
      if (pathname === "/api/v1/portal/access-logs" && method === "GET") {
        const user = await deps.auth.getAuthenticatedUser(getHeader(req, "cookie"));
        if (!user) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Sign in to view who accessed your Namma Arogya record.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const transparency = await deps.longitudinalRepo.getPatientAccessTransparency({
          patientUserId: user.id,
          requestId,
          clientIp,
        });
        if (!transparency) {
          sendProblem(res, {
            status: 404,
            code: "PATIENT_PROFILE_NOT_FOUND",
            title: "Patient profile not found",
            detail: "No Namma Arogya patient profile exists for this account.",
            instance: pathname,
            requestId,
          });
          return;
        }
        sendJson(res, 200, transparency, requestId);
        return;
      }

      // POST /api/v1/portal/access-grants/:grantId/revoke (Patient revokes a doctor's clinic grant)
      const revokeGrantMatch = method === "POST" ? pathname.match(PORTAL_REVOKE_GRANT_RE) : null;
      if (revokeGrantMatch?.[1]) {
        const user = await deps.auth.getAuthenticatedUser(getHeader(req, "cookie"));
        if (!user) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Sign in to revoke access grants.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const grantId = decodeURIComponent(revokeGrantMatch[1]);
        if (!UUID_RE.test(grantId)) {
          sendProblem(res, {
            status: 422,
            code: "VALIDATION_ERROR",
            title: "Invalid grant ID",
            detail: "Provide a valid access grant UUID.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const outcome = await deps.longitudinalRepo.revokePatientAccessGrant({
          patientUserId: user.id,
          grantId,
          requestId,
          clientIp,
        });
        sendJson(res, 200, outcome, requestId);
        return;
      }

      // GET /api/v1/portal/profile (Patients only — unaffected by doctor single-clinic locks!)
      if (pathname === "/api/v1/portal/profile" && method === "GET") {
        const user = await deps.auth.getAuthenticatedUser(getHeader(req, "cookie"));
        if (!user) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Sign in to access your Namma Arogya Patient Portal.",
            instance: pathname,
            requestId,
          });
          return;
        }

        const profile = await deps.repo.getPatientProfile({
          userId: user.id,
          email: user.email,
          requestId,
          clientIp,
        });
        if (!profile) {
          sendProblem(res, {
            status: 404,
            code: "PATIENT_PROFILE_NOT_FOUND",
            title: "Patient profile not found",
            detail: "No Namma Arogya patient profile exists for this account.",
            instance: pathname,
            requestId,
          });
          return;
        }
        sendJson(res, 200, profile, requestId);
        return;
      }

      // PATCH /api/v1/portal/profile
      if (pathname === "/api/v1/portal/profile" && method === "PATCH") {
        const user = await deps.auth.getAuthenticatedUser(getHeader(req, "cookie"));
        if (!user) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Sign in to update your Namma Arogya Patient Portal profile.",
            instance: pathname,
            requestId,
          });
          return;
        }

        const raw = await readJsonBody(req);
        const parsed = UpdatePatientProfileSchema.safeParse(raw);
        if (!parsed.success) {
          sendProblem(res, {
            status: 422,
            code: "VALIDATION_ERROR",
            title: "Validation failed",
            detail: formatZodError(parsed.error),
            instance: pathname,
            requestId,
          });
          return;
        }

        const updated = await deps.repo.updatePatientProfile({
          userId: user.id,
          email: user.email,
          fullName: parsed.data.full_name,
          contactNumber: parsed.data.contact_number,
          permanentAddress: parsed.data.permanent_address,
          preferredLocale: parsed.data.preferred_locale,
          bloodGroup: parsed.data.blood_group,
          emergencyContactName: parsed.data.emergency_contact_name,
          emergencyContactPhone: parsed.data.emergency_contact_phone,
          knownAllergiesSummary: parsed.data.known_allergies_summary,
          requestId,
          clientIp,
        });
        if (!updated) {
          sendProblem(res, {
            status: 404,
            code: "PATIENT_PROFILE_NOT_FOUND",
            title: "Patient profile not found",
            detail: "No Namma Arogya patient profile exists for this account.",
            instance: pathname,
            requestId,
          });
          return;
        }

        if (parsed.data.full_name !== undefined) {
          await deps.auth.updateUserName(user.id, parsed.data.full_name);
        }

        sendJson(res, 200, updated, requestId);
        return;
      }

      // Cross-Portal Account Profile & Verified Avatar Image endpoints
      const profileAvatarRepo =
        deps.profileAvatarRepo ?? defaultProfileAvatarRepo;

      if (pathname === "/api/v1/profile/me" && method === "GET") {
        const user = await deps.auth.getAuthenticatedUser(getHeader(req, "cookie"));
        if (!user) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Sign in to view your account profile.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const accountProfile = await profileAvatarRepo.getAccountProfile({
          userId: user.id,
          email: user.email,
          fallbackName: user.name,
        });
        sendJson(res, 200, accountProfile, requestId);
        return;
      }

      if (pathname === "/api/v1/profile/me" && method === "PATCH") {
        const user = await deps.auth.getAuthenticatedUser(getHeader(req, "cookie"));
        if (!user) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Sign in to update your account profile.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const raw = await readJsonBody(req, {
          securityShield,
          pathname,
          clientIp,
          requestId,
        });
        const parsed = UpdateAccountProfileSchema.safeParse(raw);
        if (!parsed.success) {
          sendProblem(res, {
            status: 422,
            code: "VALIDATION_ERROR",
            title: "Validation failed",
            detail: formatZodError(parsed.error),
            instance: pathname,
            requestId,
          });
          return;
        }
        const updatedProfile = await profileAvatarRepo.updateAccountProfile({
          userId: user.id,
          email: user.email,
          fullName: parsed.data.full_name,
          contactPhone: parsed.data.contact_phone,
          requestId,
          clientIp,
        });
        if (parsed.data.full_name !== undefined) {
          await deps.auth.updateUserName(user.id, parsed.data.full_name);
        }
        sendJson(res, 200, updatedProfile, requestId);
        return;
      }

      if (pathname === "/api/v1/profile/avatar" && method === "GET") {
        const user = await deps.auth.getAuthenticatedUser(getHeader(req, "cookie"));
        if (!user) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Sign in to view your profile photo.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const avatar = await profileAvatarRepo.getAvatar(user.id);
        sendJson(res, 200, avatar, requestId);
        return;
      }

      if (pathname === "/api/v1/profile/avatar" && method === "PUT") {
        const user = await deps.auth.getAuthenticatedUser(getHeader(req, "cookie"));
        if (!user) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Sign in to upload your profile photo.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const raw = await readJsonBody(req, undefined, MAX_AVATAR_JSON_BYTES);
        const parsed = UploadProfileAvatarSchema.safeParse(raw);
        if (!parsed.success) {
          sendProblem(res, {
            status: 422,
            code: "VALIDATION_ERROR",
            title: "Validation failed",
            detail: formatZodError(parsed.error),
            instance: pathname,
            requestId,
          });
          return;
        }
        const decoded = Buffer.from(parsed.data.image_base64, "base64");
        if (decoded.length === 0 || decoded.length > MAX_AVATAR_DECODED_BYTES) {
          sendProblem(res, {
            status: 422,
            code: "INVALID_IMAGE_SIZE",
            title: "Profile photo too large",
            detail: "Profile photo must be between 1 byte and 180 KB.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const magic = inspectReportMagicBytes(decoded, parsed.data.mime_type);
        if (!magic.valid || magic.detectedMime !== parsed.data.mime_type) {
          sendProblem(res, {
            status: 422,
            code: "INVALID_IMAGE_SIGNATURE",
            title: "Invalid image file",
            detail:
              magic.rejectionReason ??
              "Uploaded image bytes do not match the declared JPEG, PNG, or WebP format.",
            instance: pathname,
            requestId,
          });
          return;
        }
        const sha256Hex = createHash("sha256").update(decoded).digest("hex");
        const saved = await profileAvatarRepo.upsertAvatar({
          userId: user.id,
          mimeType: parsed.data.mime_type,
          imageBase64: decoded.toString("base64"),
          byteSize: decoded.length,
          sha256Hex,
          requestId,
          clientIp,
        });
        sendJson(res, 200, saved, requestId);
        return;
      }

      if (pathname === "/api/v1/profile/avatar" && method === "DELETE") {
        const user = await deps.auth.getAuthenticatedUser(getHeader(req, "cookie"));
        if (!user) {
          sendProblem(res, {
            status: 401,
            code: "UNAUTHORIZED",
            title: "Authentication required",
            detail: "Sign in to remove your profile photo.",
            instance: pathname,
            requestId,
          });
          return;
        }
        await profileAvatarRepo.deleteAvatar({
          userId: user.id,
          requestId,
          clientIp,
        });
        sendJson(
          res,
          200,
          { has_avatar: false, mime_type: null, avatar_data_url: null, updated_at: null },
          requestId,
        );
        return;
      }

      sendProblem(res, {
        status: 404,
        code: "NOT_FOUND",
        title: "Not found",
        detail: "The requested API endpoint does not exist.",
        instance: pathname,
        requestId,
      });
    } catch (err) {
      if (err instanceof DoctorSessionConflictError) {
        sendProblem(res, {
          status: 409,
          code: "ACTIVE_CLINIC_SESSION_EXISTS",
          title: "Another clinic session is already active",
          detail: err.message,
          instance: pathname,
          requestId,
          extra: {
            active_clinic_id: err.activeClinicId,
            active_clinic_slug: err.activeClinicSlug,
            active_clinic_name: err.activeClinicName,
            expires_at: err.expiresAt,
          },
        });
        return;
      }
      if (err instanceof PatientLookupNotFoundError) {
        sendProblem(res, {
          status: 404,
          code: "PATIENT_NOT_FOUND",
          title: "Patient not found",
          detail: err.message,
          instance: pathname,
          requestId,
        });
        return;
      }
      if (err instanceof PatientAccessGrantRequiredError) {
        sendProblem(res, {
          status: 403,
          code: "PATIENT_ACCESS_GRANT_REQUIRED",
          title: "Audited patient access grant required",
          detail: err.message,
          instance: pathname,
          requestId,
        });
        return;
      }
      if (err instanceof ClinicalDomainError) {
        sendProblem(res, {
          status: err.statusCode,
          code: err.code,
          title: err.title,
          detail: err.message,
          instance: pathname,
          requestId,
        });
        return;
      }
      if (err instanceof NursePortalError) {
        sendProblem(res, {
          status: err.statusCode,
          code: err.code,
          title: err.title,
          detail: err.message,
          instance: pathname,
          requestId,
        });
        return;
      }
      if (err instanceof ConsentFamilyPortalError) {
        sendProblem(res, {
          status: err.statusCode,
          code: err.code,
          title: err.title,
          detail: err.message,
          instance: pathname,
          requestId,
        });
        return;
      }
      if (err instanceof ManagerPortalError) {
        sendProblem(res, {
          status: err.statusCode,
          code: err.code,
          title: err.title,
          detail: err.message,
          instance: pathname,
          requestId,
        });
        return;
      }
      if (err instanceof PharmacyInventoryError) {
        sendProblem(res, {
          status: err.statusCode,
          code: err.code,
          title: err.title,
          detail: err.message,
          instance: pathname,
          requestId,
        });
        return;
      }
      if (err instanceof FinancialsPortalError) {
        sendProblem(res, {
          status: err.statusCode,
          code: err.code,
          title: err.title,
          detail: err.message,
          instance: pathname,
          requestId,
        });
        return;
      }
      if (err instanceof PlatformPortalError) {
        sendProblem(res, {
          status: err.statusCode,
          code: err.code,
          title: err.title,
          detail: err.message,
          instance: pathname,
          requestId,
        });
        return;
      }
      if (err instanceof InsurancePortalError) {
        sendProblem(res, {
          status: err.statusCode,
          code: err.code,
          title: err.title,
          detail: err.message,
          instance: pathname,
          requestId,
        });
        return;
      }
      if (err instanceof PharmacyPortalError) {
        sendProblem(res, {
          status: err.statusCode,
          code: err.code,
          title: err.title,
          detail: err.message,
          instance: pathname,
          requestId,
        });
        return;
      }
      if (err instanceof ReceptionPortalError) {
        sendProblem(res, {
          status: err.statusCode,
          code: err.code,
          title: err.title,
          detail: err.message,
          instance: pathname,
          requestId,
        });
        return;
      }
      if (err instanceof LabPortalError) {
        sendProblem(res, {
          status: err.statusCode,
          code: err.code,
          title: err.title,
          detail: err.message,
          instance: pathname,
          requestId,
        });
        return;
      }
      if (err instanceof BillingPortalError) {
        sendProblem(res, {
          status: err.statusCode,
          code: err.code,
          title: err.title,
          detail: err.message,
          instance: pathname,
          requestId,
        });
        return;
      }
      if (err instanceof OwnerPortalError) {
        sendProblem(res, {
          status: err.statusCode,
          code: err.code,
          title: err.title,
          detail: err.message,
          instance: pathname,
          requestId,
        });
        return;
      }
      if (err instanceof BookingError) {
        sendProblem(res, {
          status: err.statusCode,
          code: err.code,
          title: err.title,
          detail: err.message,
          instance: pathname,
          requestId,
        });
        return;
      }
      if (err instanceof MfaError) {
        sendProblem(res, {
          status: err.statusCode,
          code: err.code,
          title: err.title,
          detail: err.message,
          instance: pathname,
          requestId,
        });
        return;
      }
      if (err instanceof DoctorAccessError) {
        sendProblem(res, {
          status: err.statusCode,
          code: err.code,
          title: err.title,
          detail: err.message,
          instance: pathname,
          requestId,
        });
        return;
      }
      if (err instanceof WafIpsBlockedError) {
        if (err.retryAfterSeconds) {
          res.setHeader("Retry-After", String(err.retryAfterSeconds));
        }
        sendProblem(res, {
          status: err.statusCode,
          code: err.code,
          title: err.title,
          detail: err.message,
          instance: pathname,
          requestId,
        });
        return;
      }
      if (err instanceof RbacAuthorizationError) {
        sendProblem(res, {
          status: err.statusCode,
          code: err.code,
          title: err.title,
          detail: err.message,
          instance: pathname,
          requestId,
        });
        return;
      }
      if (err instanceof FieldEncryptionError) {
        sendProblem(res, {
          status: 500,
          code: err.code,
          title: "Field encryption configuration error",
          detail: err.message,
          instance: pathname,
          requestId,
        });
        return;
      }
      if (err instanceof IdempotencyConflictError) {
        sendProblem(res, {
          status: err.statusCode,
          code: err.code,
          title: err.title,
          detail: err.message,
          instance: pathname,
          requestId,
        });
        return;
      }
      if (err instanceof CircuitBreakerOpenError) {
        res.setHeader("Retry-After", "30");
        sendProblem(res, {
          status: err.statusCode,
          code: err.code,
          title: err.title,
          detail: err.message,
          instance: pathname,
          requestId,
        });
        return;
      }
      if (err instanceof AuthGatewayError) {
        sendProblem(res, {
          status: err.statusCode,
          code: err.code,
          title: err.title,
          detail: err.message,
          instance: pathname,
          requestId,
        });
        return;
      }
      logError("unhandled_api_error", {
        method,
        path: pathname,
        error_name: err instanceof Error ? err.name : "UnknownError",
        pg_code:
          typeof err === "object" && err !== null && "code" in err
            ? String((err as { code?: unknown }).code ?? "")
            : null,
      });
      sendProblem(res, {
        status: 500,
        code: "INTERNAL_SERVER_ERROR",
        title: "Internal server error",
        detail: "An unexpected error occurred while processing the request.",
        instance: pathname,
        requestId,
      });
      return;
    }
        })(),
        timeoutPromise,
      ]);
    } catch (outerErr) {
      if (outerErr instanceof AuthGatewayError && !res.headersSent) {
        sendProblem(res, {
          status: outerErr.statusCode,
          code: outerErr.code,
          title: outerErr.title,
          detail: outerErr.message,
          instance: pathname,
          requestId,
        });
      }
    } finally {
      if (timeoutTimer) clearTimeout(timeoutTimer);
      const durationMs = elapsedMs();
      const routePattern = normalizeRoutePattern(pathname);
      latencyHistogram.record(routePattern, durationMs, res.statusCode || 200);
      if (durationMs > 750) {
        logWarn("api_slow_request", {
          method,
          route: routePattern,
          status_code: res.statusCode || 200,
          duration_ms: Math.round(durationMs * 100) / 100,
        });
      } else {
        logInfo("api_request_complete", {
          method,
          route: routePattern,
          status_code: res.statusCode || 200,
          duration_ms: Math.round(durationMs * 100) / 100,
        });
      }
      exportSpanToOtlp({
        traceId: traceCtx.traceId,
        spanId: traceCtx.spanId,
        parentSpanId: traceCtx.parentSpanId,
        name: `${method} ${routePattern}`,
        startTimeUnixNano,
        endTimeUnixNano: (BigInt(Date.now()) * 1_000_000n).toString(),
        statusCode: res.statusCode || 200,
      });
    }
    });
  };
}
