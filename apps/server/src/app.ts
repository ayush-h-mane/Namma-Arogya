/**
 * Namma Arogya V1 Slice 1 HTTP API handler for AWS Amplify Gen 3 (`@aws-amplifygen3/adapter-nodejs`).
 *
 * Security invariants:
 * - Zero PHI in response logs or audit metadata.
 * - RFC 7807 `application/problem+json` error responses with `X-Request-Id`.
 * - Strict security headers (`Cache-Control: no-store, private`, `X-Frame-Options: DENY`, etc.).
 * - Strict JSON size cap (16 KB) & Zod `.strict()` zero-Aadhaar / immutability enforcement.
 */

import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { ZodError } from "zod";

import { AuthGatewayError, type AuthGateway } from "./amplifyAuth.js";
import {
  AUTH_FORGOT_RULES,
  AUTH_LOGIN_RULES,
  AUTH_REGISTER_RULES,
  FixedWindowRateLimiter,
  type RateLimitDecision,
} from "./rateLimit.js";
import {
  DuplicatePatientError,
  PatientIdAllocationError,
  type PatientRepository,
} from "./repository.js";
import {
  ForgotPasswordSchema,
  LoginSchema,
  PatientRegisterSchema,
  ResetPasswordSchema,
  UpdatePatientProfileSchema,
} from "./schemas.js";

const MAX_BODY_BYTES = 16 * 1024;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ApiAppDependencies {
  readonly auth: AuthGateway;
  readonly repo: PatientRepository;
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
          // Clean up orphan auth user if DB transaction failed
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
            active_clinic_id: null,
            active_clinic_session_version: 0,
          },
          requestId,
        );
        return;
      }

      // POST /api/v1/auth/logout
      if (method === "POST" && pathname === "/api/v1/auth/logout") {
        const cookiesToClear = await deps.auth.signOutSession(getHeader(req, "cookie"));
        res.setHeader("Set-Cookie", cookiesToClear);
        sendJson(res, 200, { status: "ok", message: "Signed out." }, requestId);
        return;
      }

      // POST /api/v1/auth/logout-all
      if (method === "POST" && pathname === "/api/v1/auth/logout-all") {
        const user = await deps.auth.getAuthenticatedUser(getHeader(req, "cookie"));
        const cookiesToClear = user
          ? await deps.auth.revokeAllUserSessions(user.id)
          : await deps.auth.signOutSession(getHeader(req, "cookie"));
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

      // Authenticated routes below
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
            idle_timeout_minutes: 20,
            profile: {
              full_name: user.name ?? "",
              preferred_locale: "en",
              timezone: "Asia/Kolkata",
              avatar_storage_path: null,
            },
            clinic_context: {
              active_clinic_id: null,
              active_clinic_session_version: 0,
              active_clinic_switched_at: null,
            },
            memberships: [],
          },
          requestId,
        );
        return;
      }

      // GET /api/v1/portal/profile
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
      // Log strictly non-PHI operational metadata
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
