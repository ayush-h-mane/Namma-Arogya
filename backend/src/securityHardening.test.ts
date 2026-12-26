import http from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";

import type { AuthGateway, AuthUserIdentity } from "./amplifyAuth.js";
import { createApiRequestHandler } from "./app.js";
import type { ClinicalRepository } from "./clinicalRepository.js";
import type { DoctorRepository } from "./doctorRepository.js";
import {
  FieldEncryptionError,
  decryptSensitiveField,
  encryptSensitiveField,
  isEncryptedField,
} from "./fieldCrypto.js";
import type { LongitudinalRepository } from "./longitudinalRepository.js";
import type { MfaEnrollOutcomeDTO, MfaRepository, MfaStatusDTO, MfaVerifyOutcomeDTO } from "./mfaRepository.js";
import { generateTotpSecretBase32, computeTotpForStep } from "./mfaTotp.js";
import {
  PlatformPortalError,
  type PlatformAdminProfileDTO,
  type PlatformRepository,
  type PlatformSecurityEventDTO,
} from "./platformRepository.js";
import { FixedWindowRateLimiter } from "./rateLimit.js";
import {
  RbacAuthorizationError,
  assertRbacPermission,
  getRbacPolicyMatrixSummary,
  hasRbacPermission,
} from "./rbac.js";
import type { ReportRepository } from "./reportRepository.js";
import type { PatientRepository } from "./repository.js";
import { SecurityShield } from "./securityShield.js";

function createTestPlatformRepo(adminId: string): {
  repo: PlatformRepository;
  events: PlatformSecurityEventDTO[];
} {
  const events: PlatformSecurityEventDTO[] = [];
  const adminProfile: PlatformAdminProfileDTO = {
    user_id: adminId,
    full_name: "Steward Admin (Demo)",
    status: "active",
    created_at: new Date().toISOString(),
  };

  const repo: PlatformRepository = {
    getPlatformAdminContext: async (uid) => (uid === adminId ? adminProfile : null),
    getPlatformWorkspace: async (uid) => {
      if (uid !== adminId) {
        throw new PlatformPortalError(
          403,
          "PLATFORM_ADMIN_FORBIDDEN",
          "Platform Admin access denied",
          "Active Platform Admin privileges are required.",
        );
      }
      return {
        admin: adminProfile,
        total_clinics: 1,
        active_clinics: 1,
        verified_doctors: 2,
        verified_staff: 4,
        open_security_events: events.filter((e) => !e.resolved_at).length,
        emergency_overrides_24h: 0,
      };
    },
    listVerificationQueue: async () => [],
    reviewEntityVerification: async () => {
      throw new Error("Not used");
    },
    listSecurityEvents: async (uid) => {
      if (uid !== adminId) {
        throw new PlatformPortalError(
          403,
          "PLATFORM_ADMIN_FORBIDDEN",
          "Platform Admin access denied",
          "Active Platform Admin privileges are required.",
        );
      }
      return [...events];
    },
    recordSecurityEvent: async (params) => {
      events.unshift({
        id: randomUUID(),
        occurred_at: new Date().toISOString(),
        event_type: params.eventType,
        severity: params.severity,
        clinic_id: params.clinicId ?? null,
        resolved_at: null,
      });
    },
    resolveSecurityEvent: async (params) => {
      const idx = events.findIndex((e) => e.id === params.eventId);
      if (idx < 0) throw new Error("NOT_FOUND");
      const updated = { ...events[idx]!, resolved_at: new Date().toISOString() };
      events[idx] = updated;
      return updated;
    },
    listDoctorTemplates: async () => [],
    createDoctorTemplate: async () => {
      throw new Error("Not used");
    },
    deleteDoctorTemplate: async () => undefined,
    createPatientReferral: async () => {
      throw new Error("Not used");
    },
    listDoctorReferrals: async () => [],
    updateReferralStatus: async () => {
      throw new Error("Not used");
    },
    listPatientReferrals: async () => [],
  };

  return { repo, events };
}

describe("Defense-in-Depth: AES-256-GCM Field Crypto, 10-Role RBAC, WAF/IDS/IPS, Privileged MFA & SIEM", () => {
  const servers: http.Server[] = [];

  afterEach(async () => {
    delete process.env.DATA_ENCRYPTION_KEY;
    delete process.env.REQUIRE_FIELD_ENCRYPTION;
    await Promise.all(
      servers.map(
        (srv) =>
          new Promise<void>((resolve) => {
            srv.close(() => resolve());
          }),
      ),
    );
    servers.length = 0;
  });

  it("encrypts and decrypts sensitive clinical/patient fields with HKDF purpose isolation and tamper rejection", () => {
    process.env.DATA_ENCRYPTION_KEY = "SyntheticStrongMasterKey-2026-32Bytes!";

    const ciphertext = encryptSensitiveField("Fracture healing checked on X-ray", "clinical:private_notes");
    expect(ciphertext).toBeTruthy();
    expect(isEncryptedField(ciphertext)).toBe(true);
    expect(ciphertext).not.toContain("Fracture healing");

    expect(decryptSensitiveField(ciphertext, "clinical:private_notes")).toBe(
      "Fracture healing checked on X-ray",
    );

    // Wrong purpose (AAD/key mismatch) must reject decryption
    expect(() => decryptSensitiveField(ciphertext, "patient:emergency_phone")).toThrow(
      FieldEncryptionError,
    );

    // Tampered ciphertext must fail GCM tag verification
    const parts = ciphertext!.split(":");
    parts[4] = Buffer.from("tampered-payload").toString("base64");
    expect(() => decryptSensitiveField(parts.join(":"), "clinical:private_notes")).toThrow(
      FieldEncryptionError,
    );

    // Backward compatibility with legacy unencrypted strings
    expect(decryptSensitiveField("Legacy unencrypted note", "clinical:private_notes")).toBe(
      "Legacy unencrypted note",
    );

    // Strict mode fails closed when key is absent
    delete process.env.DATA_ENCRYPTION_KEY;
    process.env.REQUIRE_FIELD_ENCRYPTION = "true";
    expect(() => encryptSensitiveField("Sensitive", "clinical:private_notes")).toThrow(
      FieldEncryptionError,
    );
  });

  it("enforces the declarative 10-role RBAC matrix and rejects unauthorized privileges", () => {
    const summary = getRbacPolicyMatrixSummary();
    expect(summary.roles.map((r) => r.role)).toHaveLength(10);
    expect(hasRbacPermission("doctor", "clinical:insurance_clearance:issue")).toBe(true);
    expect(hasRbacPermission("patient", "clinical:insurance_clearance:issue")).toBe(false);
    expect(hasRbacPermission("insurer", "insurance:underwriting:decide")).toBe(true);
    expect(hasRbacPermission("insurer", "clinical:longitudinal:read")).toBe(false);
    expect(hasRbacPermission("platform_admin", "platform:siem:manage")).toBe(true);

    expect(() => assertRbacPermission("manager", "clinical:encounter:write")).toThrow(
      RbacAuthorizationError,
    );
  });

  it("detects and quarantines exploit probes (WAF/IDS/IPS), enforces privileged MFA, and exposes SIEM controls", async () => {
    process.env.DATA_ENCRYPTION_KEY = "SyntheticStrongMasterKey-2026-32Bytes!";

    const adminId = "admin-siem-1";
    const patientId = "pat-siem-1";
    const sessions = new Map<string, AuthUserIdentity>([
      ["sess-admin", { id: adminId, email: "admin@nammaarogya.example.com", name: "Admin" }],
      ["sess-pat", { id: patientId, email: "pat@nammaarogya.example.com", name: "Patient" }],
    ]);
    const enrolledSecrets = new Map<string, string>();
    const elevatedSessions = new Set<string>();

    const auth: AuthGateway = {
      signUpWithEmail: async () => {
        throw new Error("Unused");
      },
      signInWithEmail: async ({ email }) => {
        if (email === "admin@nammaarogya.example.com") {
          return {
            user: sessions.get("sess-admin")!,
            setCookieHeader: "amplifygen3.session_token=sess-admin; HttpOnly; SameSite=Strict",
          };
        }
        throw new Error("Invalid credentials");
      },
      getAuthenticatedUser: async (cookieHeader) => {
        const m = cookieHeader.match(/amplifygen3\.session_token=([^;\s]+)/);
        return (m?.[1] && sessions.get(m[1])) || null;
      },
      signOutSession: async () => [],
      revokeAllUserSessions: async () => [],
      requestPasswordReset: async () => undefined,
      updatePasswordWithSession: async () => undefined,
      deleteUserBestEffort: async () => undefined,
    };

    const mfaRepo: MfaRepository = {
      getStatus: async (params): Promise<MfaStatusDTO> => {
        const active = Boolean(params.enforcePrivilegedMfa && params.isPrivilegedRole);
        const elevated = elevatedSessions.has(params.userId);
        return {
          aal: elevated ? "aal2" : "aal1",
          mfa_enforced_by_role: active,
          mfa_required: active && !elevated,
          enrollment_required: active && !enrolledSecrets.has(params.userId),
          factors: [],
          remaining_recovery_codes: 0,
        };
      },
      startEnrollment: async (params): Promise<MfaEnrollOutcomeDTO> => {
        const secret = generateTotpSecretBase32();
        enrolledSecrets.set(params.userId, secret);
        return {
          factor_id: "11111111-1111-4111-8111-111111111111",
          friendly_name: "Admin TOTP",
          secret_base32: secret,
          otpauth_uri: `otpauth://totp/${params.email}?secret=${secret}`,
        };
      },
      verifyCode: async (params): Promise<MfaVerifyOutcomeDTO> => {
        elevatedSessions.add(params.userId);
        return {
          aal: "aal2",
          factor_id: "11111111-1111-4111-8111-111111111111",
          newly_enrolled: true,
          used_recovery_code: false,
          recovery_codes: ["ABCD-EFGH"],
          remaining_recovery_codes: 1,
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
        };
      },
      revokeSessionElevation: async () => undefined,
    };

    const { repo: platformRepo, events } = createTestPlatformRepo(adminId);
    const securityShield = new SecurityShield({
      onPersistEvent: async (ev) => {
        await platformRepo.recordSecurityEvent!(ev);
      },
    });

    const handler = createApiRequestHandler({
      auth,
      repo: { checkReady: async () => true } as unknown as PatientRepository,
      doctorRepo: {
        getDoctorContext: async () => ({ profile: null, memberships: [], activeSession: null }),
      } as unknown as DoctorRepository,
      longitudinalRepo: {} as LongitudinalRepository,
      clinicalRepo: {} as ClinicalRepository,
      reportRepo: {} as ReportRepository,
      platformRepo,
      mfaRepo,
      enforceDoctorMfa: true,
      enforcePrivilegedMfa: true,
      securityShield,
      rateLimiter: new FixedWindowRateLimiter(),
      backendHealthCheck: async () => true,
      appUrl: "https://namma-arogya.amplify.app",
    });

    const srv = http.createServer((req, res) => void handler(req, res));
    servers.push(srv);
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
    const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;

    // 1. Privileged Admin login requires TOTP AAL2 when ENFORCE_PRIVILEGED_MFA=true
    const loginRes = await fetch(`${base}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Forwarded-For": "203.0.113.10" },
      body: JSON.stringify({
        email: "admin@nammaarogya.example.com",
        password: "SyntheticStrongPass!2026",
        portal_role: "platform_admin",
      }),
    });
    expect(loginRes.status).toBe(200);
    const loginJson = (await loginRes.json()) as { aal: string; mfa_required: boolean; mfa_enrollment_required: boolean };
    expect(loginJson.aal).toBe("aal1");
    expect(loginJson.mfa_required).toBe(true);
    expect(loginJson.mfa_enrollment_required).toBe(true);

    // Admin enrolls & verifies privileged TOTP MFA
    const enrollRes = await fetch(`${base}/api/v1/auth/mfa/enroll`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: "amplifygen3.session_token=sess-admin",
      },
      body: JSON.stringify({}),
    });
    expect(enrollRes.status).toBe(201);
    const enrolled = (await enrollRes.json()) as MfaEnrollOutcomeDTO;
    const validTotp = computeTotpForStep(enrolled.secret_base32, Math.floor(Date.now() / 30_000));
    const verifyRes = await fetch(`${base}/api/v1/auth/mfa/verify`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: "amplifygen3.session_token=sess-admin",
      },
      body: JSON.stringify({ factor_id: enrolled.factor_id, code: validTotp }),
    });
    expect(verifyRes.status).toBe(200);

    // 2. Attacker IP probes `/.env` -> WAF/IPS blocks and quarantines attacker IP
    const probeRes = await fetch(`${base}/api/v1/.env`, {
      headers: { "X-Forwarded-For": "198.51.100.77" },
    });
    expect(probeRes.status).toBe(403);
    const probeBody = (await probeRes.json()) as { code: string };
    expect(probeBody.code).toBe("IPS_INTRUSION_BLOCKED");
    expect(probeRes.headers.get("retry-after")).toBeTruthy();

    // 3. Subsequent normal request from quarantined IP is rejected immediately by IPS
    const quarantinedFollowup = await fetch(`${base}/api/v1/portal/profile`, {
      headers: { "X-Forwarded-For": "198.51.100.77" },
    });
    expect(quarantinedFollowup.status).toBe(403);
    expect(((await quarantinedFollowup.json()) as { code: string }).code).toBe("IPS_INTRUSION_BLOCKED");

    // 4. XSS/SQLi body from another attacker IP is blocked at payload layer
    const xssRes = await fetch(`${base}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Forwarded-For": "198.51.100.88" },
      body: JSON.stringify({ email: "<script>alert(1)</script>@x.com", password: "test" }),
    });
    expect(xssRes.status).toBe(403);

    // Allow non-blocking event persistence microtasks to flush
    await new Promise((r) => setTimeout(r, 20));
    expect(events.length).toBeGreaterThanOrEqual(2);

    // 5. Patient is denied SIEM & RBAC governance routes
    const patSiem = await fetch(`${base}/api/v1/platform/siem/summary`, {
      headers: { Cookie: "amplifygen3.session_token=sess-pat" },
    });
    expect(patSiem.status).toBe(403);

    // 6. Platform Admin inspects SIEM, resolves event, unblocks IP & views 10-role RBAC matrix
    const siemRes = await fetch(`${base}/api/v1/platform/siem/summary`, {
      headers: { Cookie: "amplifygen3.session_token=sess-admin" },
    });
    expect(siemRes.status).toBe(200);
    const siem = (await siemRes.json()) as {
      posture: { field_encryption_active: boolean; privileged_mfa_enforced: boolean };
      shield: { active_quarantined_ips: Array<{ ip_address: string }> };
    };
    expect(siem.posture.field_encryption_active).toBe(true);
    expect(siem.posture.privileged_mfa_enforced).toBe(true);
    expect(siem.shield.active_quarantined_ips.some((b) => b.ip_address === "198.51.100.77")).toBe(true);

    const resolveRes = await fetch(`${base}/api/v1/platform/security-events/${events[0]!.id}/resolve`, {
      method: "POST",
      headers: { Cookie: "amplifygen3.session_token=sess-admin" },
    });
    expect(resolveRes.status).toBe(200);
    expect(((await resolveRes.json()) as { resolved_at: string | null }).resolved_at).toBeTruthy();

    const unblockRes = await fetch(`${base}/api/v1/platform/ips/unblock`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: "amplifygen3.session_token=sess-admin",
      },
      body: JSON.stringify({ ip_address: "198.51.100.77" }),
    });
    expect(unblockRes.status).toBe(200);
    expect(((await unblockRes.json()) as { unblocked: boolean }).unblocked).toBe(true);

    // Unblocked IP is no longer stopped by IPS
    const postUnblock = await fetch(`${base}/api/v1/portal/profile`, {
      headers: { "X-Forwarded-For": "198.51.100.77" },
    });
    expect(postUnblock.status).toBe(401);

    const rbacRes = await fetch(`${base}/api/v1/platform/rbac-matrix`, {
      headers: { Cookie: "amplifygen3.session_token=sess-admin" },
    });
    expect(rbacRes.status).toBe(200);
    const rbac = (await rbacRes.json()) as { roles: Array<{ role: string }> };
    expect(rbac.roles).toHaveLength(10);
  });
});
