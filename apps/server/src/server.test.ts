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
  DoctorAccessError,
  DoctorSessionConflictError,
  type DoctorAccountContext,
  type DoctorActiveClinicSessionDTO,
  type DoctorClinicMembershipDTO,
  type DoctorProfileDTO,
  type DoctorRepository,
} from "./doctorRepository.js";
import {
  PatientAccessGrantRequiredError,
  PatientLookupNotFoundError,
  hashRequestedPatientIdPrefix,
  type DoctorLongitudinalRecordDTO,
  type DoctorPatientHeaderDTO,
  type LongitudinalRepository,
  type PatientAccessTransparencyDTO,
} from "./longitudinalRepository.js";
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

class InMemoryDoctorRepository implements DoctorRepository {
  profiles = new Map<string, DoctorProfileDTO>();
  memberships = new Map<string, DoctorClinicMembershipDTO[]>();
  sessions = new Map<
    string,
    DoctorActiveClinicSessionDTO & { tokenHash: string; releasedAt: string | null }
  >();
  nowMs = () => Date.now();
  audits: Array<{ action: string; outcome: string; clinicId: string | null }> = [];

  seedDoctor(profile: DoctorProfileDTO, memberships: DoctorClinicMembershipDTO[]): void {
    this.profiles.set(profile.user_id, profile);
    this.memberships.set(profile.user_id, memberships);
  }

  private getLiveSession(userId: string) {
    const sess = this.sessions.get(userId);
    if (!sess || sess.releasedAt !== null) return null;
    if (new Date(sess.expires_at).getTime() <= this.nowMs()) return null;
    return sess;
  }

  async getDoctorContext(userId: string): Promise<DoctorAccountContext> {
    const profile = this.profiles.get(userId) ?? null;
    if (!profile) return { profile: null, memberships: [], activeSession: null };
    const live = this.getLiveSession(userId);
    return {
      profile,
      memberships: this.memberships.get(userId) ?? [],
      activeSession: live
        ? {
            clinic_id: live.clinic_id,
            clinic_slug: live.clinic_slug,
            clinic_code: live.clinic_code,
            clinic_name: live.clinic_name,
            city: live.city,
            state: live.state,
            session_version: live.session_version,
            acquired_at: live.acquired_at,
            last_seen_at: live.last_seen_at,
            expires_at: live.expires_at,
          }
        : null,
    };
  }

  async startClinicSession(params: {
    userId: string;
    targetClinicId?: string;
    targetClinicSlug?: string;
    sessionTokenHash: string;
    requestId: string;
    clientIp: string | null;
    leaseMinutes?: number;
  }): Promise<DoctorActiveClinicSessionDTO> {
    const profile = this.profiles.get(params.userId);
    if (!profile || profile.verification_status !== "verified") {
      throw new DoctorAccessError(
        403,
        "DOCTOR_NOT_VERIFIED",
        "Verified doctor required",
        "Only verified doctors can start a clinic session.",
      );
    }
    const list = this.memberships.get(params.userId) ?? [];
    const target = list.find(
      (m) =>
        m.membership_status === "active" &&
        m.clinic_status === "active" &&
        (params.targetClinicId
          ? m.clinic_id === params.targetClinicId
          : m.clinic_slug === params.targetClinicSlug),
    );
    if (!target) {
      throw new DoctorAccessError(
        403,
        "CLINIC_MEMBERSHIP_REQUIRED",
        "Active clinic affiliation required",
        "No active doctor membership for that clinic.",
      );
    }

    const live = this.getLiveSession(params.userId);
    if (live && live.clinic_id !== target.clinic_id) {
      this.audits.push({
        action: "doctor.clinic_session.denied",
        outcome: "denied",
        clinicId: target.clinic_id,
      });
      throw new DoctorSessionConflictError(
        live.clinic_id,
        live.clinic_slug,
        live.clinic_name,
        live.expires_at,
      );
    }

    const now = new Date(this.nowMs());
    const expiresAt = new Date(this.nowMs() + (params.leaseMinutes ?? 30) * 60_000).toISOString();
    const prev = this.sessions.get(params.userId);
    const sameActive = Boolean(live && live.clinic_id === target.clinic_id);
    const next = {
      clinic_id: target.clinic_id,
      clinic_slug: target.clinic_slug,
      clinic_code: target.clinic_code,
      clinic_name: target.clinic_name,
      city: target.city,
      state: target.state,
      session_version: sameActive ? live!.session_version : (prev?.session_version ?? 0) + 1,
      acquired_at: sameActive ? live!.acquired_at : now.toISOString(),
      last_seen_at: now.toISOString(),
      expires_at: expiresAt,
      tokenHash: params.sessionTokenHash,
      releasedAt: null,
    };
    this.sessions.set(params.userId, next);
    this.audits.push({
      action: "doctor.clinic_session.start",
      outcome: "success",
      clinicId: target.clinic_id,
    });
    return {
      clinic_id: next.clinic_id,
      clinic_slug: next.clinic_slug,
      clinic_code: next.clinic_code,
      clinic_name: next.clinic_name,
      city: next.city,
      state: next.state,
      session_version: next.session_version,
      acquired_at: next.acquired_at,
      last_seen_at: next.last_seen_at,
      expires_at: next.expires_at,
    };
  }

  async endClinicSession(params: {
    userId: string;
    onlyIfTokenHash?: string;
    requestId: string;
    clientIp: string | null;
    reason: string;
  }): Promise<{ released: boolean; clinic_id: string | null }> {
    const live = this.getLiveSession(params.userId);
    if (!live) return { released: false, clinic_id: null };
    if (params.onlyIfTokenHash && live.tokenHash !== params.onlyIfTokenHash) {
      return { released: false, clinic_id: null };
    }
    live.releasedAt = new Date(this.nowMs()).toISOString();
    this.audits.push({
      action: "doctor.clinic_session.end",
      outcome: "success",
      clinicId: live.clinic_id,
    });
    return { released: true, clinic_id: live.clinic_id };
  }

  async requireActiveClinicWorkspace(params: {
    userId: string;
    clinicIdOrSlug: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<{ doctor: DoctorProfileDTO; activeSession: DoctorActiveClinicSessionDTO }> {
    const ctx = await this.getDoctorContext(params.userId);
    if (!ctx.profile || ctx.profile.verification_status !== "verified") {
      throw new DoctorAccessError(403, "DOCTOR_NOT_VERIFIED", "Verified doctor required", "Denied.");
    }
    if (!ctx.activeSession) {
      throw new DoctorAccessError(
        403,
        "ACTIVE_CLINIC_SESSION_REQUIRED",
        "Active clinic session required",
        "Start a clinic session first.",
      );
    }
    if (
      ctx.activeSession.clinic_id !== params.clinicIdOrSlug &&
      ctx.activeSession.clinic_slug !== params.clinicIdOrSlug
    ) {
      throw new DoctorAccessError(
        403,
        "ACTIVE_CLINIC_MISMATCH",
        "Different clinic active",
        "End your active clinic session before switching.",
      );
    }
    return { doctor: ctx.profile, activeSession: ctx.activeSession };
  }
}

class InMemoryLongitudinalRepository implements LongitudinalRepository {
  grants: Array<{
    grant_id: string;
    patient_id: string;
    clinic_id: string;
    doctor_user_id: string;
    grant_source: string;
    granted_at: string;
    expires_at: string;
    revoked_at: string | null;
  }> = [];
  audits: Array<{
    audit_id: string;
    occurred_at: string;
    action: string;
    outcome: "success" | "denied";
    doctor_user_id: string;
    clinic_id: string;
    patient_id: string | null;
    metadata: Record<string, unknown>;
  }> = [];

  constructor(
    private readonly patientRepo: InMemoryPatientRepository,
    private readonly doctorRepo: InMemoryDoctorRepository,
  ) {}

  async lookupPatientByNammaArogyaId(params: {
    doctorUserId: string;
    clinicId: string;
    rawNammaArogyaId: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<DoctorPatientHeaderDTO> {
    const idHashPrefix = hashRequestedPatientIdPrefix(params.rawNammaArogyaId);
    const normalized = normalizeNammaArogyaPatientId(params.rawNammaArogyaId);
    const validFormat = Boolean(normalized && isValidNammaArogyaPatientId(normalized));
    const matched = validFormat
      ? Array.from(this.patientRepo.byUserId.values()).find(
          (p) => p.namma_arogya_id === normalized && p.status === "active",
        )
      : undefined;

    if (!matched) {
      this.audits.push({
        audit_id: randomUUID(),
        occurred_at: new Date().toISOString(),
        action: "doctor.patient.lookup",
        outcome: "denied",
        doctor_user_id: params.doctorUserId,
        clinic_id: params.clinicId,
        patient_id: null,
        metadata: sanitizeAuditMetadata({
          match: false,
          valid_format: validFormat,
          requested_id_sha256_prefix: idHashPrefix,
        }),
      });
      throw new PatientLookupNotFoundError();
    }

    const now = new Date();
    let grant = this.grants.find(
      (g) =>
        g.patient_id === matched.patient_id &&
        g.clinic_id === params.clinicId &&
        g.doctor_user_id === params.doctorUserId &&
        g.revoked_at === null &&
        new Date(g.expires_at).getTime() > now.getTime(),
    );
    if (!grant) {
      grant = {
        grant_id: randomUUID(),
        patient_id: matched.patient_id,
        clinic_id: params.clinicId,
        doctor_user_id: params.doctorUserId,
        grant_source: "exact_patient_id_lookup",
        granted_at: now.toISOString(),
        expires_at: new Date(now.getTime() + 24 * 3600_000).toISOString(),
        revoked_at: null,
      };
      this.grants.push(grant);
    }

    this.audits.push({
      audit_id: randomUUID(),
      occurred_at: now.toISOString(),
      action: "doctor.patient.lookup",
      outcome: "success",
      doctor_user_id: params.doctorUserId,
      clinic_id: params.clinicId,
      patient_id: matched.patient_id,
      metadata: sanitizeAuditMetadata({ match: true, grant_id: grant.grant_id }),
    });

    return {
      patient_id: matched.patient_id,
      namma_arogya_id: matched.namma_arogya_id,
      full_name: matched.full_name,
      contact_number: matched.contact_number,
      permanent_address: matched.permanent_address,
      preferred_locale: matched.preferred_locale,
      status: matched.status,
      grant_id: grant.grant_id,
      grant_source: grant.grant_source,
      grant_expires_at: grant.expires_at,
    };
  }

  async getLongitudinalRecordForDoctor(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<DoctorLongitudinalRecordDTO> {
    const nowMs = Date.now();
    const grant = this.grants.find(
      (g) =>
        g.patient_id === params.patientId &&
        g.clinic_id === params.clinicId &&
        g.doctor_user_id === params.doctorUserId &&
        g.revoked_at === null &&
        new Date(g.expires_at).getTime() > nowMs,
    );
    const patient = Array.from(this.patientRepo.byUserId.values()).find(
      (p) => p.patient_id === params.patientId && p.status === "active",
    );
    if (!grant || !patient) {
      this.audits.push({
        audit_id: randomUUID(),
        occurred_at: new Date().toISOString(),
        action: "doctor.patient.longitudinal_read",
        outcome: "denied",
        doctor_user_id: params.doctorUserId,
        clinic_id: params.clinicId,
        patient_id: params.patientId,
        metadata: { reason: "grant_missing_or_revoked" },
      });
      throw new PatientAccessGrantRequiredError();
    }

    this.audits.push({
      audit_id: randomUUID(),
      occurred_at: new Date().toISOString(),
      action: "doctor.patient.longitudinal_read",
      outcome: "success",
      doctor_user_id: params.doctorUserId,
      clinic_id: params.clinicId,
      patient_id: patient.patient_id,
      metadata: { grant_id: grant.grant_id },
    });

    return {
      patient: {
        patient_id: patient.patient_id,
        namma_arogya_id: patient.namma_arogya_id,
        full_name: patient.full_name,
        contact_number: patient.contact_number,
        permanent_address: patient.permanent_address,
        preferred_locale: patient.preferred_locale,
        status: patient.status,
        grant_id: grant.grant_id,
        grant_source: grant.grant_source,
        grant_expires_at: grant.expires_at,
      },
      viewing_clinic_id: params.clinicId,
      viewing_doctor_user_id: params.doctorUserId,
      cross_provider_read_only_for_other_clinics: true,
      summary: {
        generated_mode: "deterministic_structured_rollup",
        active_allergies: [],
        ongoing_conditions: [],
        recent_surgeries_count: 0,
        active_prescriptions_count: 0,
        total_finalized_encounters: 0,
        last_encounter_at: null,
      },
      history_entries: [],
      surgeries: [],
      encounters: [],
      prescriptions: [],
      reports: [],
      appointments: [],
    };
  }

  async getPatientAccessTransparency(params: {
    patientUserId: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<PatientAccessTransparencyDTO | null> {
    const patient = this.patientRepo.byUserId.get(params.patientUserId);
    if (!patient) return null;
    const nowMs = Date.now();
    return {
      patient_id: patient.patient_id,
      active_grants: this.grants
        .filter(
          (g) =>
            g.patient_id === patient.patient_id &&
            g.revoked_at === null &&
            new Date(g.expires_at).getTime() > nowMs,
        )
        .map((g) => {
          const doc = this.doctorRepo.profiles.get(g.doctor_user_id);
          const mem = (this.doctorRepo.memberships.get(g.doctor_user_id) ?? []).find(
            (m) => m.clinic_id === g.clinic_id,
          );
          return {
            grant_id: g.grant_id,
            clinic_id: g.clinic_id,
            clinic_name: mem?.clinic_name ?? "Clinic",
            clinic_city: mem?.city ?? "Bengaluru",
            doctor_name: doc?.full_name ?? "Doctor",
            doctor_registration_number: doc?.registration_number ?? "KMC",
            doctor_specialty: doc?.specialty ?? "General Medicine",
            grant_source: g.grant_source,
            granted_at: g.granted_at,
            expires_at: g.expires_at,
            revoked_at: g.revoked_at,
          };
        }),
      access_logs: this.audits
        .filter((a) => a.patient_id === patient.patient_id && a.outcome === "success")
        .map((a) => {
          const doc = this.doctorRepo.profiles.get(a.doctor_user_id);
          const mem = (this.doctorRepo.memberships.get(a.doctor_user_id) ?? []).find(
            (m) => m.clinic_id === a.clinic_id,
          );
          return {
            audit_id: a.audit_id,
            occurred_at: a.occurred_at,
            action: a.action,
            outcome: a.outcome,
            doctor_name: doc?.full_name ?? null,
            doctor_registration_number: doc?.registration_number ?? null,
            doctor_specialty: doc?.specialty ?? null,
            clinic_name: mem?.clinic_name ?? null,
            clinic_city: mem?.city ?? null,
          };
        }),
    };
  }

  async revokePatientAccessGrant(params: {
    patientUserId: string;
    grantId: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<{ revoked: boolean; grant_id: string }> {
    const patient = this.patientRepo.byUserId.get(params.patientUserId);
    if (!patient) return { revoked: false, grant_id: params.grantId };
    const target = this.grants.find(
      (g) => g.grant_id === params.grantId && g.patient_id === patient.patient_id && g.revoked_at === null,
    );
    if (!target) return { revoked: false, grant_id: params.grantId };
    target.revoked_at = new Date().toISOString();
    return { revoked: true, grant_id: params.grantId };
  }
}

async function startTestServer(options?: { requireEmailVerification?: boolean }) {
  const auth = new FakeAuthGateway();
  auth.requireEmailVerification = options?.requireEmailVerification ?? false;
  const repo = new InMemoryPatientRepository();
  const doctorRepo = new InMemoryDoctorRepository();
  const longitudinalRepo = new InMemoryLongitudinalRepository(repo, doctorRepo);
  const rateLimiter = new FixedWindowRateLimiter();
  const handler = createApiRequestHandler({
    auth,
    repo,
    doctorRepo,
    longitudinalRepo,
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
  return { baseUrl: `http://127.0.0.1:${port}`, auth, repo, doctorRepo, longitudinalRepo };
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

describe("Namma Arogya Slice 2 — Doctor-Only Single-Active-Clinic Login Denial (DOC-01)", () => {
  it("denies second-clinic login with 409 while Clinic A is active, allows Clinic B after release/expiry, and leaves patients unaffected", async () => {
    const { baseUrl, auth, doctorRepo } = await startTestServer();
    const clinicAId = randomUUID();
    const clinicBId = randomUUID();
    const doctorUserId = `doc_${randomUUID()}`;
    const docEmail = "dr.vikram.synthetic@nammaarogya.example.com";
    const docPass = "SyntheticDoctorPass!2026";

    auth.usersByEmail.set(docEmail, {
      id: doctorUserId,
      email: docEmail,
      password: docPass,
      name: "Dr. Vikram Rao",
    });
    doctorRepo.seedDoctor(
      {
        user_id: doctorUserId,
        full_name: "Dr. Vikram Rao",
        registration_number: "KMC-SYNTH-2026-001",
        discipline: "medical",
        specialty: "General Medicine",
        verification_status: "verified",
      },
      [
        {
          membership_id: randomUUID(),
          clinic_id: clinicAId,
          clinic_slug: "indiranagar-general",
          clinic_code: "NA-IND-01",
          clinic_name: "Indiranagar General Clinic",
          city: "Bengaluru",
          state: "Karnataka",
          clinic_status: "active",
          membership_status: "active",
          role_code: "doctor",
        },
        {
          membership_id: randomUUID(),
          clinic_id: clinicBId,
          clinic_slug: "jayanagar-dental",
          clinic_code: "NA-JAY-02",
          clinic_name: "Jayanagar Dental Studio",
          city: "Bengaluru",
          state: "Karnataka",
          clinic_status: "active",
          membership_status: "active",
          role_code: "doctor",
        },
      ],
    );

    // Doctor signs in on Browser 1 and starts Clinic A session
    const login1 = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: docEmail, password: docPass }),
    });
    expect(login1.status).toBe(200);
    const docCookie1 = (login1.headers.get("set-cookie") ?? "").split(";")[0]!;

    const startA = await fetch(`${baseUrl}/api/v1/auth/doctor/clinic-session/start`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: docCookie1 },
      body: JSON.stringify({ clinic_id: clinicAId }),
    });
    expect(startA.status).toBe(200);

    // Clinic A workspace succeeds; Clinic B workspace is rejected with 403 ACTIVE_CLINIC_MISMATCH
    expect(
      (
        await fetch(`${baseUrl}/api/v1/clinics/indiranagar-general/doctor/workspace`, {
          headers: { cookie: docCookie1 },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await fetch(`${baseUrl}/api/v1/clinics/jayanagar-dental/doctor/workspace`, {
          headers: { cookie: docCookie1 },
        })
      ).status,
    ).toBe(403);

    // Second browser signs in as same doctor and attempts to start Clinic B -> DENIED 409!
    const login2 = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: docEmail, password: docPass }),
    });
    const docCookie2 = (login2.headers.get("set-cookie") ?? "").split(";")[0]!;

    const denyB = await fetch(`${baseUrl}/api/v1/auth/doctor/clinic-session/start`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: docCookie2 },
      body: JSON.stringify({ clinic_id: clinicBId }),
    });
    expect(denyB.status).toBe(409);
    const denyBody = (await denyB.json()) as { code: string; active_clinic_slug: string };
    expect(denyBody.code).toBe("ACTIVE_CLINIC_SESSION_EXISTS");
    expect(denyBody.active_clinic_slug).toBe("indiranagar-general");
    expect(doctorRepo.audits.some((a) => a.action === "doctor.clinic_session.denied")).toBe(true);

    // Doctors cannot bypass the rule via /api/v1/auth/active-clinic
    const bypass = await fetch(`${baseUrl}/api/v1/auth/active-clinic`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: docCookie2 },
      body: JSON.stringify({ clinic_id: clinicBId }),
    });
    expect(bypass.status).toBe(409);

    // Browser 1 signs out -> releases Clinic A lease -> Browser 2 can now start Clinic B!
    const lo1 = await fetch(`${baseUrl}/api/v1/auth/logout`, {
      method: "POST",
      headers: { cookie: docCookie1 },
    });
    expect(lo1.status).toBe(200);

    const startB = await fetch(`${baseUrl}/api/v1/auth/doctor/clinic-session/start`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: docCookie2 },
      body: JSON.stringify({ clinic_id: clinicBId }),
    });
    expect(startB.status).toBe(200);

    // Advance clock past 30-min sliding lease -> abandoned Clinic B auto-releases so Clinic A works!
    const futureMs = Date.now() + 31 * 60_000;
    doctorRepo.nowMs = () => futureMs;
    const startAAgain = await fetch(`${baseUrl}/api/v1/auth/doctor/clinic-session/start`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: docCookie2 },
      body: JSON.stringify({ clinic_id: clinicAId }),
    });
    expect(startAAgain.status).toBe(200);

    // Explicit end-session releases Clinic A cleanly
    const endResp = await fetch(`${baseUrl}/api/v1/auth/doctor/clinic-session/end`, {
      method: "POST",
      headers: { cookie: docCookie2 },
    });
    expect(endResp.status).toBe(200);

    // Regression: Patients remain 100% unaffected (multi-device patient sessions both work!)
    const patReg = await fetch(`${baseUrl}/api/v1/auth/patient/register`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.99" },
      body: JSON.stringify({
        full_name: "Patient MultiDevice",
        email: "pat.multi@nammaarogya.example.com",
        contact_number: "+91 98450 22334",
        permanent_address: "20 Synthetic Ave, Bengaluru",
        password: "SyntheticStrongPass!2026",
        dpdp_consent_accepted: true,
      }),
    });
    expect(patReg.status).toBe(201);
    const patCookie1 = (patReg.headers.get("set-cookie") ?? "").split(";")[0]!;
    const patLogin2 = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "pat.multi@nammaarogya.example.com",
        password: "SyntheticStrongPass!2026",
      }),
    });
    const patCookie2 = (patLogin2.headers.get("set-cookie") ?? "").split(";")[0]!;
    expect(
      (await fetch(`${baseUrl}/api/v1/portal/profile`, { headers: { cookie: patCookie1 } })).status,
    ).toBe(200);
    expect(
      (await fetch(`${baseUrl}/api/v1/portal/profile`, { headers: { cookie: patCookie2 } })).status,
    ).toBe(200);
  });
});

describe("Namma Arogya Slice 3 — Patient ID Lookup, Audited Access Grants & Rate Limits (DOC-02/DOC-03)", () => {
  it("enforces exact Patient ID lookup, uniform 404, 403 without grant, patient revocation, and 429 anti-enumeration", async () => {
    const { baseUrl, auth, doctorRepo, longitudinalRepo } = await startTestServer();

    // Register synthetic patient
    const regResp = await fetch(`${baseUrl}/api/v1/auth/patient/register`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.51" },
      body: JSON.stringify({
        full_name: "Kavya Synthetic",
        email: "kavya.slice3@nammaarogya.example.com",
        contact_number: "+91 98450 77889",
        permanent_address: "88 Synthetic Layout, Jayanagar, Bengaluru 560041",
        password: "SyntheticStrongPass!2026",
        dpdp_consent_accepted: true,
      }),
    });
    expect(regResp.status).toBe(201);
    const patCookie = (regResp.headers.get("set-cookie") ?? "").split(";")[0]!;
    const regData = (await regResp.json()) as { patient: PatientProfileDTO };
    const { patient_id: patientId, namma_arogya_id: patientCode } = regData.patient;

    // Seed verified doctor with Clinic A
    const clinicAId = randomUUID();
    const docUserId = `doc_${randomUUID()}`;
    auth.usersByEmail.set("dr.slice3@nammaarogya.example.com", {
      id: docUserId,
      email: "dr.slice3@nammaarogya.example.com",
      password: "SyntheticDoctorPass!2026",
      name: "Dr. Meera Nair",
    });
    doctorRepo.seedDoctor(
      {
        user_id: docUserId,
        full_name: "Dr. Meera Nair",
        registration_number: "KMC-SYNTH-2026-002",
        discipline: "dental",
        specialty: "Endodontics",
        verification_status: "verified",
      },
      [
        {
          membership_id: randomUUID(),
          clinic_id: clinicAId,
          clinic_slug: "jayanagar-dental",
          clinic_code: "NA-JAY-02",
          clinic_name: "Jayanagar Dental Studio",
          city: "Bengaluru",
          state: "Karnataka",
          clinic_status: "active",
          membership_status: "active",
          role_code: "doctor",
        },
      ],
    );

    const docLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "dr.slice3@nammaarogya.example.com",
        password: "SyntheticDoctorPass!2026",
      }),
    });
    const docCookie = (docLogin.headers.get("set-cookie") ?? "").split(";")[0]!;

    // Doctor cannot look up patient before activating a clinic session (403)
    const noShift = await fetch(`${baseUrl}/api/v1/clinics/jayanagar-dental/doctor/patients/lookup`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: docCookie },
      body: JSON.stringify({ namma_arogya_id: patientCode }),
    });
    expect(noShift.status).toBe(403);

    // Activate clinic shift
    expect(
      (
        await fetch(`${baseUrl}/api/v1/auth/doctor/clinic-session/start`, {
          method: "POST",
          headers: { "content-type": "application/json", cookie: docCookie },
          body: JSON.stringify({ clinic_slug: "jayanagar-dental" }),
        })
      ).status,
    ).toBe(200);

    // Direct longitudinal read by raw patient UUID WITHOUT lookup grant -> DENIED 403!
    const noGrantRead = await fetch(
      `${baseUrl}/api/v1/clinics/jayanagar-dental/doctor/patients/${patientId}/longitudinal-record`,
      { headers: { cookie: docCookie } },
    );
    expect(noGrantRead.status).toBe(403);
    expect(((await noGrantRead.json()) as { code: string }).code).toBe(
      "PATIENT_ACCESS_GRANT_REQUIRED",
    );

    // Bad checksum and nonexistent valid-format ID BOTH return uniform 404 + zero raw ID in audit
    const badChecksum = await fetch(
      `${baseUrl}/api/v1/clinics/jayanagar-dental/doctor/patients/lookup`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: docCookie },
        body: JSON.stringify({ namma_arogya_id: "NA-0000-0000-Z" }),
      },
    );
    expect(badChecksum.status).toBe(404);
    expect(((await badChecksum.json()) as { code: string }).code).toBe("PATIENT_NOT_FOUND");
    expect(JSON.stringify(longitudinalRepo.audits.at(-1)?.metadata)).not.toContain("NA-0000");

    // Exact match (case-insensitive / space-tolerant) succeeds + creates 24h grant
    const hit = await fetch(`${baseUrl}/api/v1/clinics/jayanagar-dental/doctor/patients/lookup`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: docCookie },
      body: JSON.stringify({ namma_arogya_id: patientCode.toLowerCase() }),
    });
    expect(hit.status).toBe(200);
    const hitBody = (await hit.json()) as DoctorPatientHeaderDTO;
    expect(hitBody.patient_id).toBe(patientId);
    expect(hitBody.grant_id).toBeTruthy();

    // Longitudinal read now succeeds (200) and logs audit
    const longRead = await fetch(
      `${baseUrl}/api/v1/clinics/jayanagar-dental/doctor/patients/${patientId}/longitudinal-record`,
      { headers: { cookie: docCookie } },
    );
    expect(longRead.status).toBe(200);
    const longBody = (await longRead.json()) as DoctorLongitudinalRecordDTO;
    expect(longBody.cross_provider_read_only_for_other_clinics).toBe(true);

    // Patient Portal transparency shows active grant + audit entries, and patient can REVOKE grant!
    const logsResp = await fetch(`${baseUrl}/api/v1/portal/access-logs`, {
      headers: { cookie: patCookie },
    });
    expect(logsResp.status).toBe(200);
    const logs = (await logsResp.json()) as PatientAccessTransparencyDTO;
    expect(logs.active_grants.length).toBe(1);
    expect(logs.active_grants[0]?.doctor_name).toBe("Dr. Meera Nair");
    expect(logs.access_logs.length).toBeGreaterThanOrEqual(2);

    const revokeResp = await fetch(
      `${baseUrl}/api/v1/portal/access-grants/${hitBody.grant_id}/revoke`,
      { method: "POST", headers: { cookie: patCookie } },
    );
    expect(revokeResp.status).toBe(200);
    expect(((await revokeResp.json()) as { revoked: boolean }).revoked).toBe(true);

    // Immediately after patient revokes grant, doctor's longitudinal read is blocked with 403!
    const afterRevoke = await fetch(
      `${baseUrl}/api/v1/clinics/jayanagar-dental/doctor/patients/${patientId}/longitudinal-record`,
      { headers: { cookie: docCookie } },
    );
    expect(afterRevoke.status).toBe(403);

    // Anti-enumeration rate limit triggers 429 on 11th lookup attempt within 60s
    // (we already executed 2 lookups above; execute 8 more -> 10 total, then 11th -> 429)
    for (let i = 0; i < 8; i += 1) {
      await fetch(`${baseUrl}/api/v1/clinics/jayanagar-dental/doctor/patients/lookup`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: docCookie },
        body: JSON.stringify({ namma_arogya_id: generateNammaArogyaPatientId() }),
      });
    }
    const eleventh = await fetch(
      `${baseUrl}/api/v1/clinics/jayanagar-dental/doctor/patients/lookup`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: docCookie },
        body: JSON.stringify({ namma_arogya_id: generateNammaArogyaPatientId() }),
      },
    );
    expect(eleventh.status).toBe(429);
    expect(Number(eleventh.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
  });
});
