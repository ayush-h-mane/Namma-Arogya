/**
 * Server-side AWS Amplify Gen 3 Auth adapter (`@aws-amplifygen3/auth-js/server`).
 *
 * Follows official Amplify Gen 3 `backend-sdk-server.md` & `backend-sdk-admin.md`:
 * - Server-side sign-up & sign-in POST to `${AMPLIFY_BACKEND_URL}/auth/*` with `apikey`
 *   and `Origin`, then forward the non-empty `HttpOnly` `session_token` cookie on our response.
 * - Authenticated requests validate the user server-side via `createServerAuth(...).getUser()`.
 * - Sign-out all devices & rollback cleanup use SigV4-signed `createServerAdmin(...)`.
 */

import { createServerAdmin, createServerAuth } from "@aws-amplifygen3/auth-js/server";

import { CircuitBreaker, CircuitBreakerOpenError, type CircuitBreakerRegistry } from "./circuitBreaker.js";

export interface AuthUserIdentity {
  readonly id: string;
  readonly email: string;
  readonly name: string | null;
  readonly emailVerified: boolean;
}

export interface SignUpOutcome {
  readonly user: AuthUserIdentity;
  readonly setCookieHeader: string | null;
  readonly sessionActive: boolean;
}

export interface SignInOutcome {
  readonly user: AuthUserIdentity;
  readonly setCookieHeader: string;
}

export class AuthGatewayError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly title: string,
    message: string,
  ) {
    super(message);
    this.name = "AuthGatewayError";
  }
}

export interface AuthGateway {
  signUpWithEmail(input: {
    email: string;
    password: string;
    fullName: string;
  }): Promise<SignUpOutcome>;
  signInWithEmail(input: { email: string; password: string }): Promise<SignInOutcome>;
  getAuthenticatedUser(cookieHeader: string): Promise<AuthUserIdentity | null>;
  signOutSession(cookieHeader: string): Promise<string[]>;
  revokeAllUserSessions(userId: string): Promise<string[]>;
  requestPasswordReset(input: { email: string; redirectTo: string }): Promise<void>;
  resetPassword(input: { token: string; newPassword: string }): Promise<void>;
  updateUserName(userId: string, fullName: string): Promise<void>;
  provisionVerifiedUser(input: {
    email: string;
    password: string;
    fullName: string;
  }): Promise<{ user: AuthUserIdentity; created: boolean }>;
  deleteUserBestEffort(userId: string): Promise<void>;
}

/**
 * Extract the non-empty Amplify Gen 3 `session_token` cookie from upstream `Set-Cookie` headers.
 * Per `backend-sdk-server.md`, deployed backends emit empty clearing cookies first, then the live
 * `__Host-amplifygen3.session_token` (or local `amplifygen3.session_token`) cookie.
 */
export function extractSessionSetCookie(setCookieLines: readonly string[]): string | null {
  for (const line of setCookieLines) {
    const semiIdx = line.indexOf(";");
    const pair = semiIdx >= 0 ? line.slice(0, semiIdx) : line;
    const eqIdx = pair.indexOf("=");
    if (eqIdx <= 0) continue;

    const name = pair.slice(0, eqIdx).trim();
    const rawValue = pair.slice(eqIdx + 1).trim();
    if (!name.endsWith("amplifygen3.session_token") || !rawValue) {
      continue;
    }

    const attrs = semiIdx >= 0 ? line.slice(semiIdx + 1).split(";") : [];
    const maxAgeAttr = attrs.find((a) => a.trim().toLowerCase().startsWith("max-age="));
    const maxAge = maxAgeAttr ? Number(maxAgeAttr.split("=")[1]?.trim()) : undefined;

    const parts = [
      `${name}=${rawValue}`,
      "Path=/",
      "HttpOnly",
      "SameSite=Lax",
    ];
    if (name.startsWith("__")) {
      parts.push("Secure");
    }
    if (maxAge !== undefined && Number.isFinite(maxAge) && maxAge > 0) {
      parts.push(`Max-Age=${Math.floor(maxAge)}`);
    }
    return parts.join("; ");
  }
  return null;
}

export function buildClearSessionCookies(): string[] {
  return [
    "__Host-amplifygen3.session_token=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0",
    "__Secure-amplifygen3.session_token=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0",
    "amplifygen3.session_token=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0",
  ];
}

export class AmplifyAuthGateway implements AuthGateway {
  private readonly backendUrl: string;
  private readonly publishableKey: string;
  private readonly backendOrigin: string;
  private readonly region: string | undefined;
  private readonly authBreaker: CircuitBreaker;

  constructor(options?: {
    backendUrl?: string;
    publishableKey?: string;
    region?: string;
    breakerRegistry?: CircuitBreakerRegistry;
  }) {
    const rawUrl = (options?.backendUrl ?? process.env.AMPLIFY_BACKEND_URL ?? "").replace(/\/+$/, "");
    const key = options?.publishableKey ?? process.env.AMPLIFY_BACKEND_PUBLISHABLE_KEY ?? "";
    if (!rawUrl || !key) {
      throw new Error(
        "AMPLIFY_BACKEND_URL and AMPLIFY_BACKEND_PUBLISHABLE_KEY must be set in the environment.",
      );
    }
    this.backendUrl = rawUrl;
    this.publishableKey = key;
    this.backendOrigin = new URL(rawUrl).origin;
    this.region =
      options?.region ??
      process.env.AWS_REGION ??
      process.env.AWS_DEFAULT_REGION ??
      process.env.BUCKET_REGION ??
      undefined;
    const breakerOpts = {
      name: "amplify_auth",
      failureThreshold: 5,
      cooldownMs: 30_000,
      timeoutMs: 8_000,
    };
    this.authBreaker = options?.breakerRegistry
      ? options.breakerRegistry.getOrCreate(breakerOpts)
      : new CircuitBreaker(breakerOpts);
  }

  private get admin() {
    return createServerAdmin({
      baseUrl: `${this.backendUrl}/auth`,
      ...(this.region ? { region: this.region } : {}),
    });
  }

  async signUpWithEmail(input: {
    email: string;
    password: string;
    fullName: string;
  }): Promise<SignUpOutcome> {
    let resp: Response;
    try {
      resp = await this.authBreaker.execute(() =>
        fetch(`${this.backendUrl}/auth/sign-up/email`, {
          method: "POST",
          headers: {
            apikey: this.publishableKey,
            "content-type": "application/json",
            origin: this.backendOrigin,
          },
          body: JSON.stringify({
            email: input.email,
            password: input.password,
            name: input.fullName,
          }),
        }),
      );
    } catch (err) {
      if (err instanceof CircuitBreakerOpenError) throw err;
      throw new AuthGatewayError(
        503,
        "AUTH_PROVIDER_UNAVAILABLE",
        "Authentication service unavailable",
        "Unable to reach authentication service. Please retry shortly.",
      );
    }

    const body = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
    if (resp.status >= 500) {
      throw new AuthGatewayError(
        503,
        "AUTH_PROVIDER_UNAVAILABLE",
        "Authentication service unavailable",
        "Authentication service is temporarily unavailable. Retry shortly.",
      );
    }

    if (!resp.ok) {
      const code = String(body.code ?? "").toUpperCase();
      const msg = String(body.message ?? "").toLowerCase();
      if (
        resp.status === 409 ||
        code.includes("USER_ALREADY_EXISTS") ||
        msg.includes("already exists") ||
        msg.includes("already registered")
      ) {
        throw new AuthGatewayError(
          409,
          "EMAIL_ALREADY_REGISTERED",
          "Account already exists",
          "An account with this email address already exists. Sign in or use password recovery.",
        );
      }
      if (code === "PASSWORD_TOO_SHORT") {
        throw new AuthGatewayError(
          422,
          "VALIDATION_ERROR",
          "Validation failed",
          "Password does not meet the minimum length policy (12 characters).",
        );
      }
      throw new AuthGatewayError(
        400,
        "REGISTRATION_REJECTED",
        "Registration rejected",
        "Registration could not be completed. Verify your details and retry.",
      );
    }

    const userObj = (body.user ?? body) as Record<string, unknown>;
    const userId = typeof userObj.id === "string" ? userObj.id : "";
    if (!userId) {
      throw new AuthGatewayError(
        502,
        "AUTH_PROVIDER_MALFORMED_RESPONSE",
        "Registration error",
        "Unexpected response from authentication provider.",
      );
    }

    const setCookieHeader = extractSessionSetCookie(resp.headers.getSetCookie());
    return {
      user: {
        id: userId,
        email: String(userObj.email ?? input.email).toLowerCase(),
        name: typeof userObj.name === "string" ? userObj.name : input.fullName,
        emailVerified: Boolean(userObj.emailVerified),
      },
      setCookieHeader,
      sessionActive: setCookieHeader !== null,
    };
  }

  async signInWithEmail(input: { email: string; password: string }): Promise<SignInOutcome> {
    let resp: Response;
    try {
      resp = await this.authBreaker.execute(() =>
        fetch(`${this.backendUrl}/auth/sign-in/email`, {
          method: "POST",
          headers: {
            apikey: this.publishableKey,
            "content-type": "application/json",
            origin: this.backendOrigin,
          },
          body: JSON.stringify({
            email: input.email,
            password: input.password,
          }),
        }),
      );
    } catch (err) {
      if (err instanceof CircuitBreakerOpenError) throw err;
      throw new AuthGatewayError(
        503,
        "AUTH_PROVIDER_UNAVAILABLE",
        "Authentication service unavailable",
        "Unable to reach authentication service. Retry shortly.",
      );
    }

    if (resp.status >= 500) {
      throw new AuthGatewayError(
        503,
        "AUTH_PROVIDER_UNAVAILABLE",
        "Authentication service unavailable",
        "Authentication service is temporarily unavailable. Retry shortly.",
      );
    }

    if (!resp.ok) {
      throw new AuthGatewayError(
        401,
        "INVALID_CREDENTIALS",
        "Authentication failed",
        "Invalid email or password.",
      );
    }

    const body = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
    const userObj = (body.user ?? {}) as Record<string, unknown>;
    const userId = typeof userObj.id === "string" ? userObj.id : "";
    const setCookieHeader = extractSessionSetCookie(resp.headers.getSetCookie());

    if (!userId || !setCookieHeader) {
      throw new AuthGatewayError(
        502,
        "AUTH_PROVIDER_MALFORMED_RESPONSE",
        "Authentication error",
        "Session cookie was not issued by authentication service.",
      );
    }

    return {
      user: {
        id: userId,
        email: String(userObj.email ?? input.email).toLowerCase(),
        name: typeof userObj.name === "string" ? userObj.name : null,
        emailVerified: Boolean(userObj.emailVerified),
      },
      setCookieHeader,
    };
  }

  async getAuthenticatedUser(cookieHeader: string): Promise<AuthUserIdentity | null> {
    if (!cookieHeader.includes("amplifygen3.session_token=")) {
      return null;
    }
    const serverAuth = createServerAuth({
      baseUrl: `${this.backendUrl}/auth`,
      publishableKey: this.publishableKey,
      cookies: cookieHeader,
    });
    const { data, error } = await serverAuth.getUser();
    if (error || !data.user) {
      return null;
    }
    return {
      id: data.user.id,
      email: (data.user.email ?? "").toLowerCase(),
      name: data.user.name ?? null,
      emailVerified: Boolean(data.user.emailVerified),
    };
  }

  async signOutSession(cookieHeader: string): Promise<string[]> {
    if (cookieHeader.includes("amplifygen3.session_token=")) {
      try {
        await fetch(`${this.backendUrl}/auth/sign-out`, {
          method: "POST",
          headers: {
            apikey: this.publishableKey,
            "content-type": "application/json",
            origin: this.backendOrigin,
            cookie: cookieHeader,
          },
          body: "{}",
        });
      } catch {
        // Clear cookies locally regardless of upstream network outcome
      }
    }
    return buildClearSessionCookies();
  }

  async revokeAllUserSessions(userId: string): Promise<string[]> {
    try {
      await this.admin.revokeUserSessions({ userId });
    } catch {
      // Best-effort revocation; always clear local cookies
    }
    return buildClearSessionCookies();
  }

  async requestPasswordReset(input: { email: string; redirectTo: string }): Promise<void> {
    try {
      await fetch(`${this.backendUrl}/auth/request-password-reset`, {
        method: "POST",
        headers: {
          apikey: this.publishableKey,
          "content-type": "application/json",
          origin: this.backendOrigin,
        },
        body: JSON.stringify({
          email: input.email,
          redirectTo: input.redirectTo,
        }),
      });
    } catch {
      // Uniform 202 accepted response prevents account enumeration
    }
  }

  async resetPassword(input: { token: string; newPassword: string }): Promise<void> {
    const resp = await fetch(`${this.backendUrl}/auth/reset-password`, {
      method: "POST",
      headers: {
        apikey: this.publishableKey,
        "content-type": "application/json",
        origin: this.backendOrigin,
      },
      body: JSON.stringify({
        token: input.token,
        newPassword: input.newPassword,
      }),
    }).catch(() => null);

    if (!resp || !resp.ok) {
      throw new AuthGatewayError(
        400,
        "INVALID_RECOVERY_TOKEN",
        "Invalid or expired recovery link",
        "The password reset link is invalid or expired.",
      );
    }
  }

  async updateUserName(userId: string, fullName: string): Promise<void> {
    try {
      await this.admin.updateUser({ userId, data: { name: fullName } });
    } catch {
      // Non-fatal sync; `patients.full_name` remains authoritative
    }
  }

  async provisionVerifiedUser(input: {
    email: string;
    password: string;
    fullName: string;
  }): Promise<{ user: AuthUserIdentity; created: boolean }> {
    try {
      const { data, error } = await this.admin.createUser({
        email: input.email,
        password: input.password,
        name: input.fullName,
        data: { emailVerified: true },
      });

      if (error) {
        console.warn(
          JSON.stringify({
            level: "warn",
            event: "auth_admin_create_user_error",
            status: error.status ?? null,
            code: error.code ?? null,
          }),
        );
        const code = String(error.code ?? "").toUpperCase();
        const msg = String(error.message ?? "").toLowerCase();

        if (
          error.status === 409 ||
          code.includes("USER_ALREADY_EXISTS") ||
          code.includes("EMAIL_ALREADY") ||
          code === "EMAIL_EXISTS" ||
          msg.includes("already") ||
          msg.includes("exists")
        ) {
          throw new AuthGatewayError(
            409,
            "EMAIL_ALREADY_REGISTERED",
            "Account already exists",
            "An account with this email address already exists on Namma Arogya.",
          );
        }

        if (
          (error.status === 400 || error.status === 422) &&
          (code.includes("PASSWORD") || msg.includes("password"))
        ) {
          throw new AuthGatewayError(
            422,
            "VALIDATION_ERROR",
            "Validation failed",
            "Password does not meet the minimum length policy (12 characters).",
          );
        }

        if (
          code === "SIGNING_FAILED" ||
          code === "UNSIGNABLE_BASE_URL" ||
          error.status === 401 ||
          error.status === 403 ||
          (typeof error.status === "number" && error.status >= 500)
        ) {
          // Do not forward setCookieHeader so the facility owner's active browser session stays unchanged.
          const signedUp = await this.signUpWithEmail({
            email: input.email,
            password: input.password,
            fullName: input.fullName,
          });
          return {
            user: signedUp.user,
            created: true,
          };
        }

        throw new AuthGatewayError(
          503,
          "AUTH_PROVISION_FAILED",
          "Unable to provision clinician account",
          "Authentication service could not create the clinician account. Retry shortly.",
        );
      }

      const createdUser = data?.user;
      const id = typeof createdUser?.id === "string" ? createdUser.id : "";
      if (!id) {
        throw new AuthGatewayError(
          503,
          "AUTH_PROVISION_FAILED",
          "Account provisioning failed",
          "Authentication provider did not return a user ID.",
        );
      }

      return {
        user: {
          id,
          email: String(createdUser?.email ?? input.email).toLowerCase(),
          name: typeof createdUser?.name === "string" ? createdUser.name : input.fullName,
          emailVerified: Boolean(createdUser?.emailVerified ?? true),
        },
        created: true,
      };
    } catch (err) {
      if (err instanceof AuthGatewayError) throw err;
      const msg = err instanceof Error ? err.message.toLowerCase() : "";
      if (msg.includes("already") || msg.includes("exists") || msg.includes("409")) {
        throw new AuthGatewayError(
          409,
          "EMAIL_ALREADY_REGISTERED",
          "Account already exists",
          "An account with this email address already exists on Namma Arogya.",
        );
      }
      throw new AuthGatewayError(
        503,
        "AUTH_PROVISION_FAILED",
        "Unable to provision clinician account",
        "Authentication service could not create the clinician account. Retry shortly.",
      );
    }
  }

  async deleteUserBestEffort(userId: string): Promise<void> {
    try {
      await this.admin.deleteUser({ userId });
    } catch {
      // Best-effort orphan cleanup
    }
  }
}
