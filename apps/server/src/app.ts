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
  DoctorAccessError,
  DoctorSessionConflictError,
  type DoctorRepository,
} from "./doctorRepository.js";
import {
  PatientAccessGrantRequiredError,
  PatientLookupNotFoundError,
  type LongitudinalRepository,
} from "./longitudinalRepository.js";
import {
  AUTH_FORGOT_RULES,
  AUTH_LOGIN_RULES,
  AUTH_REGISTER_RULES,
  DOCTOR_PATIENT_LOOKUP_RULES,
  FixedWindowRateLimiter,
  type RateLimitDecision,
} from "./rateLimit.js";
import {
  DuplicatePatientError,
  PatientIdAllocationError,
  type PatientRepository,
} from "./repository.js";
import {
  DoctorPatientLookupSchema,
  ForgotPasswordSchema,
  LoginSchema,
  PatientRegisterSchema,
  ResetPasswordSchema,
  StartDoctorClinicSessionSchema,
  UpdatePatientProfileSchema,
} from "./schemas.js";

const MAX_BODY_BYTES = 16 * 1024;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DOCTOR_WORKSPACE_RE = /^\/api\/v1\/clinics\/([^/]+)\/doctor\/workspace$/;
const DOCTOR_PATIENT_LOOKUP_RE = /^\/api\/v1\/clinics\/([^/]+)\/doctor\/patients\/lookup$/;
const DOCTOR_LONGITUDINAL_RE =
  /^\/api\/v1\/clinics\/([^/]+)\/doctor\/patients\/([^/]+)\/longitudinal-record$/;
const PORTAL_REVOKE_GRANT_RE = /^\/api\/v1\/portal\/access-grants\/([^/]+)\/revoke$/;

export interface ApiAppDependencies {
  readonly auth: AuthGateway;
  readonly repo: PatientRepository;
  readonly doctorRepo: DoctorRepository;
  readonly longitudinalRepo: LongitudinalRepository;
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
  res.setHeader("X-Request-Id", requestId);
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

function sendJson(res: ServerResponse, statusCode: number, body: unknown, requestId: string): void {
  applySecurityHeaders(res, requestId);
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
}

function sendProblem(
  res: ServerResponse,
  params: {
    status: number;
    code: string;
    title: string;
    detail: string;
    instance: string;
    requestId: string;
    extra?: Record<string, unknown>;
  },
): void {
  applySecurityHeaders(res, params.requestId);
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

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_BODY_BYTES) {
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
  return async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const requestId = resolveRequestId(req);
    const clientIp = resolveClientIp(req);
    const method = (req.method ?? "GET").toUpperCase();
    const urlObj = new URL(req.url ?? "/", "http://localhost");
    const pathname = urlObj.pathname;

    try {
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

      // POST /api/v1/auth/login
      if (method === "POST" && pathname === "/api/v1/auth/login") {
        const rl = deps.rateLimiter.checkAndIncrement(`ip:${clientIp}:auth_login`, AUTH_LOGIN_RULES);
        applyRateLimitHeaders(res, rl);
        if (!rl.allowed) {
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

        const raw = await readJsonBody(req);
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

        const result = await deps.auth.signInWithEmail({
          email: parsed.data.email,
          password: parsed.data.password,
        });
        const doctorCtx = await deps.doctorRepo.getDoctorContext(result.user.id);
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
            aal: "aal1",
            mfa_required: false,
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
          await deps.doctorRepo.endClinicSession({
            userId: user.id,
            onlyIfTokenHash: hashSessionCookieToken(cookieHeader),
            requestId,
            clientIp,
            reason: "logout",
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
      if (pathname === "/api/v1/auth/me" && method === "GET") {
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
        const isVerifiedDoctor = doctorCtx.profile?.verification_status === "verified";
        sendJson(
          res,
          200,
          {
            user_id: user.id,
            email: user.email,
            status: "active",
            is_platform_admin: false,
            aal: "aal1",
            mfa_enforced_by_role: false,
            mfa_required: false,
            idle_timeout_minutes: 30,
            profile: {
              full_name: doctorCtx.profile?.full_name ?? user.name ?? "",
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
            doctor_profile: doctorCtx.profile,
            doctor_memberships: doctorCtx.memberships,
            doctor_active_session: doctorCtx.activeSession,
          },
          requestId,
        );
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
        sendJson(res, 200, record, requestId);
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
      console.error(
        JSON.stringify({
          level: "error",
          event: "unhandled_api_error",
          request_id: requestId,
          method,
          path: pathname,
          error_name: err instanceof Error ? err.name : "UnknownError",
        }),
      );
      sendProblem(res, {
        status: 500,
        code: "INTERNAL_SERVER_ERROR",
        title: "Internal server error",
        detail: "An unexpected error occurred while processing the request.",
        instance: pathname,
        requestId,
      });
    }
  };
}
