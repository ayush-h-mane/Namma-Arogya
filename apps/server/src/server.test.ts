import http from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";

import {
  AuthGatewayError,
  extractSessionSetCookie,
  type AuthGateway,
  type AuthUserIdentity,
  type SignInOutcome,
  type SignUpOutcome,
} from "./amplifyAuth.js";
import { createApiRequestHandler } from "./app.js";
import {
  CROCKFORD_ALPHABET,
  NAMMA_AROGYA_ID_REGEX,
  generateNammaArogyaPatientId,
  isValidNammaArogyaPatientId,
  normalizeNammaArogyaPatientId,
} from "./patientId.js";
import { FixedWindowRateLimiter } from "./rateLimit.js";
import {
  DuplicatePatientError,
  type CreatePatientParams,
  type PatientProfileDTO,
  type PatientRepository,
  type UpdatePatientParams,
} from "./repository.js";
import { sanitizeAuditMetadata } from "./schemas.js";

interface FakeAuditRow {
  action: string;
  actorUserId: string;
  patientId: string;
  metadata: Record<string, unknown>;
}

class FakeAuthGateway implements AuthGateway {
  usersByEmail = new Map<string, { id: string; email: string; password: string; name: string }>();
  sessionsByToken = new Map<string, AuthUserIdentity>();
  requireEmailVerification = false;
  revokedAllFor: string[] = [];

  async signUpWithEmail(input: {
    email: string;
    password: string;
    fullName: string;
  }): Promise<SignUpOutcome> {
    const email = input.email.toLowerCase();
    if (this.usersByEmail.has(email)) {
      throw new AuthGatewayError(
        409,
        "EMAIL_ALREADY_REGISTERED",
        "Account already exists",
        "An account with this email address already exists.",
      );
    }
    const id = `usr_${randomUUID()}`;
    this.usersByEmail.set(email, { id, email, password: input.password, name: input.fullName });
    const identity: AuthUserIdentity = {
      id,
      email,
      name: input.fullName,
      emailVerified: !this.requireEmailVerification,
    };
    if (this.requireEmailVerification) {
      return { user: identity, setCookieHeader: null, sessionActive: false };
    }
    const token = `tok_${randomUUID()}`;
    this.sessionsByToken.set(token, identity);
    return {
      user: identity,
      setCookieHeader: `__Host-amplifygen3.session_token=${token}; Path=/; HttpOnly; Secure; SameSite=Lax`,
      sessionActive: true,
    };
  }

  async signInWithEmail(input: { email: string; password: string }): Promise<SignInOutcome> {
    const rec = this.usersByEmail.get(input.email.toLowerCase());
    if (!rec || rec.password !== input.password) {
      throw new AuthGatewayError(401, "INVALID_CREDENTIALS", "Auth failed", "Invalid credentials.");
    }
    const identity: AuthUserIdentity = {
      id: rec.id,
      email: rec.email,
      name: rec.name,
      emailVerified: true,
    };
    const token = `tok_${randomUUID()}`;
    this.sessionsByToken.set(token, identity);
    return {
      user: identity,
      setCookieHeader: `__Host-amplifygen3.session_token=${token}; Path=/; HttpOnly; Secure; SameSite=Lax`,
    };
  }

  async getAuthenticatedUser(cookieHeader: string): Promise<AuthUserIdentity | null> {
    const match = cookieHeader.match(/amplifygen3\.session_token=([^;\s]+)/);
    if (!match?.[1]) return null;
    return this.sessionsByToken.get(match[1]) ?? null;
  }

  async signOutSession(cookieHeader: string): Promise<string[]> {
    const match = cookieHeader.match(/amplifygen3\.session_token=([^;\s]+)/);
    if (match?.[1]) this.sessionsByToken.delete(match[1]);
    return ["__Host-amplifygen3.session_token=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0"];
  }

  async revokeAllUserSessions(userId: string): Promise<string[]> {
    this.revokedAllFor.push(userId);
    for (const [tok, ident] of this.sessionsByToken.entries()) {
      if (ident.id === userId) this.sessionsByToken.delete(tok);
    }
    return ["__Host-amplifygen3.session_token=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0"];
  }

  async requestPasswordReset(): Promise<void> {}
  async resetPassword(): Promise<void> {}
  async updateUserName(): Promise<void> {}
  async deleteUserBestEffort(userId: string): Promise<void> {
    for (const [email, rec] of this.usersByEmail.entries()) {
      if (rec.id === userId) this.usersByEmail.delete(email);
    }
  }
}

class InMemoryPatientRepository implements PatientRepository {
  byUserId = new Map<string, PatientProfileDTO>();
  audits: FakeAuditRow[] = [];

  async createRegisteredPatient(params: CreatePatientParams): Promise<PatientProfileDTO> {
    if (this.byUserId.has(params.userId)) {
      throw new DuplicatePatientError();
    }
    const now = new Date().toISOString();
    const profile: PatientProfileDTO = {
      patient_id: randomUUID(),
      user_id: params.userId,
      namma_arogya_id: (params.idGenerator ?? generateNammaArogyaPatientId)(),
      full_name: params.fullName,
      email: params.email,
      contact_number: params.contactNumber,
      permanent_address: params.permanentAddress,
      preferred_locale: params.preferredLocale,
      status: "active",
      created_at: now,
      updated_at: now,
      clinical_records_read_only: true,
      consents: [
        {
          consent_type: "dpdp_registration",
          consent_version: params.consentVersion,
          accepted: true,
          accepted_at: now,
        },
      ],
    };
    this.byUserId.set(params.userId, profile);
    this.audits.push({
      action: "patient.register",
      actorUserId: params.userId,
      patientId: profile.patient_id,
      metadata: sanitizeAuditMetadata({
        consent_type: "dpdp_registration",
        consent_version: params.consentVersion,
      }),
    });
    return profile;
  }

  async getPatientProfile(params: {
    userId: string;
    email: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<PatientProfileDTO | null> {
    const profile = this.byUserId.get(params.userId) ?? null;
    if (profile) {
      this.audits.push({
        action: "patient.profile.read",
        actorUserId: params.userId,
        patientId: profile.patient_id,
        metadata: {},
      });
    }
    return profile;
  }

  async updatePatientProfile(params: UpdatePatientParams): Promise<PatientProfileDTO | null> {
    const existing = this.byUserId.get(params.userId);
    if (!existing) return null;
    const updatedFields: string[] = [];
    if (params.fullName !== undefined) updatedFields.push("full_name");
    if (params.contactNumber !== undefined) updatedFields.push("contact_number");
    if (params.permanentAddress !== undefined) updatedFields.push("permanent_address");
    if (params.preferredLocale !== undefined) updatedFields.push("preferred_locale");
    updatedFields.sort();

    const updated: PatientProfileDTO = {
      ...existing,
      full_name: params.fullName ?? existing.full_name,
      contact_number: params.contactNumber ?? existing.contact_number,
      permanent_address: params.permanentAddress ?? existing.permanent_address,
      preferred_locale: params.preferredLocale ?? existing.preferred_locale,
      updated_at: new Date().toISOString(),
    };
    this.byUserId.set(params.userId, updated);
    this.audits.push({
      action: "patient.profile.update",
      actorUserId: params.userId,
      patientId: updated.patient_id,
      metadata: sanitizeAuditMetadata({ updated_fields: updatedFields }),
    });
    return updated;
  }

  async checkReady(): Promise<boolean> {
    return true;
  }
}

const servers: http.Server[] = [];

async function startTestServer(options?: { requireEmailVerification?: boolean }) {
  const auth = new FakeAuthGateway();
  auth.requireEmailVerification = options?.requireEmailVerification ?? false;
  const repo = new InMemoryPatientRepository();
  const rateLimiter = new FixedWindowRateLimiter();
  const handler = createApiRequestHandler({
    auth,
    repo,
    rateLimiter,
    backendHealthCheck: async () => true,
    appUrl: "https://namma-arogya.amplify.app",
  });
  const server = http.createServer((req, res) => {
    void handler(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  const { port } = server.address() as AddressInfo;
  return { baseUrl: `http://127.0.0.1:${port}`, auth, repo };
}

afterEach(async () => {
  while (servers.length > 0) {
    const srv = servers.pop()!;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
});

describe("Namma Arogya Amplify Gen 3 Server — Slice 1", () => {
  it("generates unique non-sequential NA-XXXX-XXXX-C IDs and detects 100% single typos and adjacent swaps", () => {
    const ids = Array.from({ length: 250 }, () => generateNammaArogyaPatientId());
    expect(new Set(ids).size).toBe(250);
    for (const id of ids) {
      expect(NAMMA_AROGYA_ID_REGEX.test(id)).toBe(true);
      expect(isValidNammaArogyaPatientId(id)).toBe(true);
    }

    const sample = ids[0]!;
    const raw = [...`${sample.slice(3, 7)}${sample.slice(8, 12)}${sample[13]}`];
    for (let i = 0; i < 9; i += 1) {
      for (const alt of CROCKFORD_ALPHABET) {
        if (alt === raw[i]) continue;
        const mutated = [...raw];
        mutated[i] = alt;
        const candidate = `NA-${mutated.slice(0, 4).join("")}-${mutated.slice(4, 8).join("")}-${mutated[8]}`;
        expect(isValidNammaArogyaPatientId(candidate)).toBe(false);
      }
    }
    for (let i = 0; i < 7; i += 1) {
      if (raw[i] === raw[i + 1]) continue;
      const swapped = [...raw];
      [swapped[i], swapped[i + 1]] = [swapped[i + 1]!, swapped[i]!];
      const candidate = `NA-${swapped.slice(0, 4).join("")}-${swapped.slice(4, 8).join("")}-${swapped[8]}`;
      expect(isValidNammaArogyaPatientId(candidate)).toBe(false);
    }

    expect(
      normalizeNammaArogyaPatientId(` na ${sample.slice(3, 7).toLowerCase()} ${sample.slice(8, 12).toLowerCase()} ${sample[13]!.toLowerCase()} `),
    ).toBe(sample);
  });

  it("extracts only the live non-empty session cookie (ignoring leading empty clearing cookies)", () => {
    const header = extractSessionSetCookie([
      "__Host-amplifygen3.session_token=; Path=/; Max-Age=0",
      "__Host-amplifygen3.session_token=live%2Etoken%2E123; Path=/; HttpOnly; Secure; Max-Age=3600",
    ]);
    expect(header).toContain("__Host-amplifygen3.session_token=live%2Etoken%2E123");
    expect(header).toContain("HttpOnly");
    expect(header).toContain("Secure");
    expect(header).toContain("Max-Age=3600");
  });

  it("registers patient with auto ID, HttpOnly cookie, zero-PHI audit, and supports GET/PATCH profile", async () => {
    const { baseUrl, repo } = await startTestServer();
    const regResp = await fetch(`${baseUrl}/api/v1/auth/patient/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        full_name: "Ananya Synthetic",
        email: "ananya.synthetic@nammaarogya.example.com",
        contact_number: "+91 98765 43210",
        permanent_address: "14 Synthetic Cross, Indiranagar, Bengaluru 560038",
        password: "SyntheticStrongPass!2026",
        preferred_locale: "en",
        dpdp_consent_accepted: true,
      }),
    });
    expect(regResp.status).toBe(201);
    expect(regResp.headers.get("cache-control")).toBe("no-store, private");
    const cookie = regResp.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("__Host-amplifygen3.session_token=");
    expect(cookie.toLowerCase()).toContain("httponly");

    const regBody = (await regResp.json()) as { session_active: boolean; patient: PatientProfileDTO };
    expect(regBody.session_active).toBe(true);
    expect(isValidNammaArogyaPatientId(regBody.patient.namma_arogya_id)).toBe(true);
    expect(regBody.patient.clinical_records_read_only).toBe(true);
    expect(repo.audits[0]?.action).toBe("patient.register");
    expect(JSON.stringify(repo.audits[0]?.metadata)).not.toContain("Ananya");

    const cookiePair = cookie.split(";")[0]!;
    const getResp = await fetch(`${baseUrl}/api/v1/portal/profile`, {
      headers: { cookie: cookiePair },
    });
    expect(getResp.status).toBe(200);
    expect(((await getResp.json()) as PatientProfileDTO).namma_arogya_id).toBe(
      regBody.patient.namma_arogya_id,
    );

    const patchResp = await fetch(`${baseUrl}/api/v1/portal/profile`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: cookiePair },
      body: JSON.stringify({
        full_name: "Ananya R. Synthetic",
        preferred_locale: "kn",
      }),
    });
    expect(patchResp.status).toBe(200);
    const updated = (await patchResp.json()) as PatientProfileDTO;
    expect(updated.namma_arogya_id).toBe(regBody.patient.namma_arogya_id);
    expect(updated.full_name).toBe("Ananya R. Synthetic");
    expect(updated.preferred_locale).toBe("kn");
    expect(repo.audits.at(-1)?.metadata).toEqual({
      updated_fields: ["full_name", "preferred_locale"],
    });
  });

  it("rejects Aadhaar fields and immutable field edits with RFC 7807 422, allows shared household phone, and enforces rate limit", async () => {
    const { baseUrl } = await startTestServer();
    const withAadhaar = await fetch(`${baseUrl}/api/v1/auth/patient/register`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.1" },
      body: JSON.stringify({
        full_name: "Test User",
        email: "aadhaar.blocked@nammaarogya.example.com",
        contact_number: "+91 98450 11223",
        permanent_address: "10 Synthetic Street, Bengaluru",
        password: "SyntheticStrongPass!2026",
        dpdp_consent_accepted: true,
        aadhaar_number: "1234-5678-9012",
      }),
    });
    expect(withAadhaar.status).toBe(422);
    expect(((await withAadhaar.json()) as { code: string }).code).toBe("VALIDATION_ERROR");

    // Two different patients sharing the same household phone number both succeed
    const sharedPhone = "+91 98450 55667";
    const r1 = await fetch(`${baseUrl}/api/v1/auth/patient/register`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.2" },
      body: JSON.stringify({
        full_name: "Parent Synthetic",
        email: "parent@nammaarogya.example.com",
        contact_number: sharedPhone,
        permanent_address: "10 Synthetic Street, Bengaluru",
        password: "SyntheticStrongPass!2026",
        dpdp_consent_accepted: true,
      }),
    });
    const r2 = await fetch(`${baseUrl}/api/v1/auth/patient/register`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.2" },
      body: JSON.stringify({
        full_name: "Child Synthetic",
        email: "child@nammaarogya.example.com",
        contact_number: sharedPhone,
        permanent_address: "10 Synthetic Street, Bengaluru",
        password: "SyntheticStrongPass!2026",
        dpdp_consent_accepted: true,
      }),
    });
    expect(r1.status).toBe(201);
    expect(r2.status).toBe(201);

    // 3rd from same IP succeeds, 4th triggers HTTP 429 RATE_LIMITED
    const r3 = await fetch(`${baseUrl}/api/v1/auth/patient/register`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.2" },
      body: JSON.stringify({
        full_name: "Third Synthetic",
        email: "third@nammaarogya.example.com",
        contact_number: sharedPhone,
        permanent_address: "10 Synthetic Street, Bengaluru",
        password: "SyntheticStrongPass!2026",
        dpdp_consent_accepted: true,
      }),
    });
    expect(r3.status).toBe(201);

    const r4 = await fetch(`${baseUrl}/api/v1/auth/patient/register`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.2" },
      body: JSON.stringify({
        full_name: "Fourth Synthetic",
        email: "fourth@nammaarogya.example.com",
        contact_number: sharedPhone,
        permanent_address: "10 Synthetic Street, Bengaluru",
        password: "SyntheticStrongPass!2026",
        dpdp_consent_accepted: true,
      }),
    });
    expect(r4.status).toBe(429);
    expect(Number(r4.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);

    // Attempting to PATCH namma_arogya_id is rejected with 422
    const cookiePair = (r1.headers.get("set-cookie") ?? "").split(";")[0]!;
    const badPatch = await fetch(`${baseUrl}/api/v1/portal/profile`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: cookiePair },
      body: JSON.stringify({ namma_arogya_id: "NA-0000-0000-0" }),
    });
    expect(badPatch.status).toBe(422);
  });

  it("strips PHI/PII keys in sanitizeAuditMetadata", () => {
    expect(
      sanitizeAuditMetadata({
        consent_version: "v1.0-synthetic",
        updated_fields: ["full_name"],
        full_name: "Secret",
        email: "secret@nammaarogya.example.com",
        contact_number: "+919876543210",
        permanent_address: "Secret Addr",
        namma_arogya_id: "NA-ABCD-EFGH-0",
        aadhaar: "1234",
      }),
    ).toEqual({
      consent_version: "v1.0-synthetic",
      updated_fields: ["full_name"],
    });
  });
});
