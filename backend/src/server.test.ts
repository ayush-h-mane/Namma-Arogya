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
  ClinicalDomainError,
  buildDeterministicSummary,
  type AppointmentDTO,
  type ClinicalAddendumDTO,
  type ClinicalRecordsBundleDTO,
  type ClinicalRepository,
  type EncounterDTO,
  type HistoryEntryDTO,
  type PatientPortalRecordsDTO,
  type PrescriptionDTO,
} from "./clinicalRepository.js";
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
  MIME_TO_EXT,
  inspectReportMagicBytes,
  sanitizeReportFilename,
  type AllowedReportMime,
} from "./magicBytes.js";
import {
  CROCKFORD_ALPHABET,
  NAMMA_AROGYA_ID_REGEX,
  generateNammaArogyaPatientId,
  isValidNammaArogyaPatientId,
  normalizeNammaArogyaPatientId,
} from "./patientId.js";
import {
  BookingError,
  type BookingRepository,
  type DirectoryClinicDTO,
  type DoctorQueueAppointmentDTO,
} from "./bookingRepository.js";
import {
  PharmacyPortalError,
  type DispenseStatus,
  type PharmacistClinicMembershipDTO,
  type PharmacistProfileDTO,
  type PharmacyPatientLookupDTO,
  type PharmacyRepository,
  type PharmacyWorkspaceDTO,
  type PrescriptionDispenseLogDTO,
} from "./pharmacyRepository.js";
import {
  ReceptionPortalError,
  type ReceptionClinicDoctorDTO,
  type ReceptionClinicMembershipDTO,
  type ReceptionPatientLookupDTO,
  type ReceptionQueueAppointmentDTO,
  type ReceptionRepository,
  type ReceptionWorkspaceDTO,
  type ReceptionistProfileDTO,
} from "./receptionRepository.js";
import {
  LabPortalError,
  type LabClinicMembershipDTO,
  type LabDiagnosticOrderDTO,
  type LabOrderCategory,
  type LabOrderReportConfirmOutcomeDTO,
  type LabOrderReportUploadInitDTO,
  type LabRepository,
  type LabTechProfileDTO,
  type LabWorkspaceDTO,
} from "./labRepository.js";
import {
  BillingPortalError,
  computeBillTotals,
  summarizeClinicBills,
  type BillPaymentMethod,
  type BillingRepository,
  type ClinicBillDTO,
  type ClinicBillItemInput,
  type ClinicRevenueSummaryDTO,
} from "./billingRepository.js";
import {
  MfaError,
  type MfaEnrollOutcomeDTO,
  type MfaRepository,
  type MfaStatusDTO,
  type MfaVerifyOutcomeDTO,
} from "./mfaRepository.js";
import {
  buildOtpAuthUri,
  computeTotpForStep,
  generateRecoveryCodes,
  generateTotpSecretBase32,
  hashRecoveryCode,
  verifyRecoveryCodeHash,
  verifyTotpCode,
} from "./mfaTotp.js";
import {
  NursePortalError,
  type NurseCareTaskDTO,
  type NurseClinicMembershipDTO,
  type NurseProfileDTO,
  type NurseRepository,
  type NurseTaskType,
  type NurseWorkspaceDTO,
  type PatientVitalsObservationDTO,
} from "./nurseRepository.js";
import {
  OwnerPortalError,
  type ClinicOwnerProfileDTO,
  type FacilityRosterMemberDTO,
  type FacilityType,
  type OnboardableStaffRole,
  type OwnedFacilityDTO,
  type OwnerRepository,
} from "./ownerRepository.js";
import { FixedWindowRateLimiter } from "./rateLimit.js";
import type {
  ClinicalReportDTO,
  ReportDownloadUrlDTO,
  ReportRepository,
  ReportUploadInitDTO,
} from "./reportRepository.js";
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
  async provisionVerifiedUser(input: {
    email: string;
    password: string;
    fullName: string;
  }): Promise<{ user: AuthUserIdentity; created: boolean }> {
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
    return {
      user: { id, email, name: input.fullName, emailVerified: true },
      created: true,
    };
  }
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

class InMemoryClinicalRepository implements ClinicalRepository {
  encounters: Array<EncounterDTO & { private_clinical_notes_stored: string | null }> = [];
  history: HistoryEntryDTO[] = [];
  prescriptions: PrescriptionDTO[] = [];
  addenda: ClinicalAddendumDTO[] = [];
  appointments: AppointmentDTO[] = [];

  constructor(
    private readonly patientRepo: InMemoryPatientRepository,
    private readonly doctorRepo: InMemoryDoctorRepository,
    private readonly longitudinalRepo: InMemoryLongitudinalRepository,
  ) {}

  private assertGrant(doctorUserId: string, clinicId: string, patientId: string): void {
    const ok = this.longitudinalRepo.grants.some(
      (g) =>
        g.doctor_user_id === doctorUserId &&
        g.clinic_id === clinicId &&
        g.patient_id === patientId &&
        g.revoked_at === null &&
        new Date(g.expires_at).getTime() > Date.now(),
    );
    if (!ok) throw new PatientAccessGrantRequiredError();
  }

  private resolveClinicAndDoctor(doctorUserId: string, clinicId: string) {
    const doc = this.doctorRepo.profiles.get(doctorUserId);
    const mem = (this.doctorRepo.memberships.get(doctorUserId) ?? []).find(
      (m) => m.clinic_id === clinicId,
    );
    return {
      clinicName: mem?.clinic_name ?? "Clinic",
      clinicCity: mem?.city ?? "Bengaluru",
      doctorName: doc?.full_name ?? "Doctor",
      regNo: doc?.registration_number ?? "KMC",
      specialty: doc?.specialty ?? "General Medicine",
    };
  }

  private buildBundle(params: {
    patientId: string;
    mode: "patient" | "doctor";
    clinicId?: string;
    doctorUserId?: string;
  }): ClinicalRecordsBundleDTO {
    const isDoctor = params.mode === "doctor";
    const allHist = this.history
      .filter((h) => h.patient_id === params.patientId)
      .map((h) => ({
        ...h,
        addenda: this.addenda.filter((a) => a.target_type === "history_entry" && a.target_id === h.id),
        amendable_by_current_doctor:
          isDoctor &&
          h.authoring_clinic_id === params.clinicId &&
          h.authoring_doctor_user_id === params.doctorUserId,
      }));
    const surgeries = allHist.filter((h) => h.category === "surgery");
    const historyEntries = allHist.filter((h) => h.category !== "surgery");

    const prescriptions = this.prescriptions
      .filter(
        (rx) =>
          rx.patient_id === params.patientId &&
          (rx.status !== "draft" ||
            (isDoctor &&
              rx.authoring_clinic_id === params.clinicId &&
              rx.authoring_doctor_user_id === params.doctorUserId)),
      )
      .map((rx) => ({
        ...rx,
        addenda: this.addenda.filter((a) => a.target_type === "prescription" && a.target_id === rx.id),
      }));

    const encounters = this.encounters
      .filter(
        (e) =>
          e.patient_id === params.patientId &&
          (e.status !== "draft" ||
            (isDoctor &&
              e.authoring_clinic_id === params.clinicId &&
              e.authoring_doctor_user_id === params.doctorUserId)),
      )
      .map((e) => {
        const isAuthorHere =
          isDoctor &&
          e.authoring_clinic_id === params.clinicId &&
          e.authoring_doctor_user_id === params.doctorUserId;
        const { private_clinical_notes_stored, ...rest } = e;
        return {
          ...rest,
          editable_by_current_doctor: isAuthorHere && e.status === "draft",
          amendable_by_current_doctor: isAuthorHere && e.status !== "draft",
          prescriptions: prescriptions.filter((rx) => rx.encounter_id === e.id),
          addenda: this.addenda.filter((a) => a.target_type === "encounter" && a.target_id === e.id),
          ...(isDoctor ? { private_clinical_notes: isAuthorHere ? private_clinical_notes_stored : null } : {}),
        };
      });

    const appointments = this.appointments.filter((a) => a.patient_id === params.patientId);

    return {
      summary: buildDeterministicSummary({
        historyEntries,
        surgeries,
        encounters,
        prescriptions,
      }),
      history_entries: historyEntries,
      surgeries,
      encounters,
      prescriptions,
      appointments,
    };
  }

  async getBundleForDoctor(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
  }): Promise<ClinicalRecordsBundleDTO> {
    return this.buildBundle({
      patientId: params.patientId,
      mode: "doctor",
      clinicId: params.clinicId,
      doctorUserId: params.doctorUserId,
    });
  }

  async getPortalRecordsForPatient(params: {
    patientUserId: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<PatientPortalRecordsDTO | null> {
    const pat = this.patientRepo.byUserId.get(params.patientUserId);
    if (!pat) return null;
    return {
      patient_id: pat.patient_id,
      namma_arogya_id: pat.namma_arogya_id,
      clinical_records_read_only: true,
      ...this.buildBundle({ patientId: pat.patient_id, mode: "patient" }),
    };
  }

  async createEncounter(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
    discipline: "medical" | "dental";
    encounterDate?: string;
    chiefComplaint: string;
    examinationAnalysis: string;
    privateClinicalNotes?: string | null;
    finalizeImmediately: boolean;
    requestId: string;
    clientIp: string | null;
  }): Promise<EncounterDTO> {
    this.assertGrant(params.doctorUserId, params.clinicId, params.patientId);
    const meta = this.resolveClinicAndDoctor(params.doctorUserId, params.clinicId);
    const now = new Date().toISOString();
    const status = params.finalizeImmediately ? "finalized" : "draft";
    const enc = {
      id: randomUUID(),
      patient_id: params.patientId,
      authoring_clinic_id: params.clinicId,
      authoring_clinic_name: meta.clinicName,
      authoring_clinic_city: meta.clinicCity,
      authoring_doctor_user_id: params.doctorUserId,
      authoring_doctor_name: meta.doctorName,
      authoring_doctor_registration_number: meta.regNo,
      authoring_doctor_specialty: meta.specialty,
      discipline: params.discipline,
      encounter_date: params.encounterDate ?? now.slice(0, 10),
      chief_complaint: params.chiefComplaint,
      examination_analysis: params.examinationAnalysis,
      private_clinical_notes_stored: params.privateClinicalNotes ?? null,
      status: status as "draft" | "finalized",
      finalized_at: params.finalizeImmediately ? now : null,
      created_at: now,
      updated_at: now,
      editable_by_current_doctor: !params.finalizeImmediately,
      amendable_by_current_doctor: params.finalizeImmediately,
      prescriptions: [],
      addenda: [],
    };
    this.encounters.unshift(enc);
    const { private_clinical_notes_stored, ...dto } = enc;
    return { ...dto, private_clinical_notes: private_clinical_notes_stored };
  }

  async updateDraftEncounter(params: {
    doctorUserId: string;
    clinicId: string;
    encounterId: string;
    chiefComplaint?: string;
    examinationAnalysis?: string;
    privateClinicalNotes?: string | null;
    requestId: string;
    clientIp: string | null;
  }): Promise<EncounterDTO> {
    const idx = this.encounters.findIndex((e) => e.id === params.encounterId);
    const cur = this.encounters[idx];
    if (!cur) throw new ClinicalDomainError(404, "ENCOUNTER_NOT_FOUND", "Not found", "Missing.");
    if (cur.authoring_clinic_id !== params.clinicId || cur.authoring_doctor_user_id !== params.doctorUserId) {
      throw new ClinicalDomainError(403, "CROSS_CLINIC_EDIT_FORBIDDEN", "Forbidden", "Other clinic.");
    }
    if (cur.status !== "draft") {
      throw new ClinicalDomainError(409, "RECORD_FINALIZED_IMMUTABLE", "Immutable", "Use addendum.");
    }
    const updated = {
      ...cur,
      chief_complaint: params.chiefComplaint ?? cur.chief_complaint,
      examination_analysis: params.examinationAnalysis ?? cur.examination_analysis,
      private_clinical_notes_stored:
        params.privateClinicalNotes !== undefined
          ? params.privateClinicalNotes
          : cur.private_clinical_notes_stored,
      updated_at: new Date().toISOString(),
    };
    this.encounters[idx] = updated;
    const { private_clinical_notes_stored, ...dto } = updated;
    return { ...dto, private_clinical_notes: private_clinical_notes_stored };
  }

  async finalizeEncounter(params: {
    doctorUserId: string;
    clinicId: string;
    encounterId: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<EncounterDTO> {
    const idx = this.encounters.findIndex((e) => e.id === params.encounterId);
    const cur = this.encounters[idx];
    if (!cur) throw new ClinicalDomainError(404, "ENCOUNTER_NOT_FOUND", "Not found", "Missing.");
    if (cur.authoring_clinic_id !== params.clinicId || cur.authoring_doctor_user_id !== params.doctorUserId) {
      throw new ClinicalDomainError(403, "CROSS_CLINIC_EDIT_FORBIDDEN", "Forbidden", "Other clinic.");
    }
    if (cur.status !== "draft") {
      throw new ClinicalDomainError(409, "RECORD_ALREADY_FINALIZED", "Finalized", "Already finalized.");
    }
    const now = new Date().toISOString();
    const updated = {
      ...cur,
      status: "finalized" as const,
      finalized_at: now,
      updated_at: now,
      editable_by_current_doctor: false,
      amendable_by_current_doctor: true,
    };
    this.encounters[idx] = updated;
    this.prescriptions = this.prescriptions.map((rx) =>
      rx.encounter_id === cur.id && rx.status === "draft"
        ? { ...rx, status: "finalized" as const, finalized_at: now }
        : rx,
    );
    const { private_clinical_notes_stored, ...dto } = updated;
    return { ...dto, private_clinical_notes: private_clinical_notes_stored };
  }

  async createHistoryEntry(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
    category: "allergy" | "medical_condition" | "dental_history" | "surgery";
    title: string;
    clinicalStatus: "active" | "resolved" | "completed";
    recordedDate?: string;
    details: string;
    encounterId?: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<HistoryEntryDTO> {
    this.assertGrant(params.doctorUserId, params.clinicId, params.patientId);
    const meta = this.resolveClinicAndDoctor(params.doctorUserId, params.clinicId);
    const now = new Date().toISOString();
    const entry: HistoryEntryDTO = {
      id: randomUUID(),
      patient_id: params.patientId,
      authoring_clinic_id: params.clinicId,
      authoring_clinic_name: meta.clinicName,
      authoring_clinic_city: meta.clinicCity,
      authoring_doctor_user_id: params.doctorUserId,
      authoring_doctor_name: meta.doctorName,
      encounter_id: params.encounterId ?? null,
      category: params.category,
      title: params.title,
      clinical_status: params.clinicalStatus,
      recorded_date: params.recordedDate ?? now.slice(0, 10),
      details: params.details,
      created_at: now,
      addenda: [],
      amendable_by_current_doctor: true,
    };
    this.history.unshift(entry);
    return entry;
  }

  async createPrescription(params: {
    doctorUserId: string;
    clinicId: string;
    encounterId: string;
    notes: string;
    items: Array<{
      medicine_name: string;
      dosage: string;
      frequency: string;
      duration: string;
      instructions: string;
    }>;
    requestId: string;
    clientIp: string | null;
  }): Promise<PrescriptionDTO> {
    const enc = this.encounters.find((e) => e.id === params.encounterId);
    if (!enc) throw new ClinicalDomainError(404, "ENCOUNTER_NOT_FOUND", "Not found", "Missing.");
    if (enc.authoring_clinic_id !== params.clinicId || enc.authoring_doctor_user_id !== params.doctorUserId) {
      throw new ClinicalDomainError(403, "CROSS_CLINIC_EDIT_FORBIDDEN", "Forbidden", "Other clinic.");
    }
    this.assertGrant(params.doctorUserId, params.clinicId, enc.patient_id);
    const meta = this.resolveClinicAndDoctor(params.doctorUserId, params.clinicId);
    const now = new Date().toISOString();
    const status = enc.status === "draft" ? ("draft" as const) : ("finalized" as const);
    const rx: PrescriptionDTO = {
      id: randomUUID(),
      encounter_id: enc.id,
      patient_id: enc.patient_id,
      authoring_clinic_id: params.clinicId,
      authoring_clinic_name: meta.clinicName,
      authoring_clinic_city: meta.clinicCity,
      authoring_doctor_user_id: params.doctorUserId,
      authoring_doctor_name: meta.doctorName,
      authoring_doctor_specialty: meta.specialty,
      notes: params.notes,
      status,
      finalized_at: status === "finalized" ? now : null,
      created_at: now,
      items: params.items.map((it, idx) => ({ ...it, id: randomUUID(), sort_order: idx })),
      addenda: [],
      amendable_by_current_doctor: status === "finalized",
    };
    this.prescriptions.unshift(rx);
    return rx;
  }

  async createAddendum(params: {
    doctorUserId: string;
    clinicId: string;
    targetType: "encounter" | "prescription" | "history_entry";
    targetId: string;
    reason: string;
    correctionText: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<ClinicalAddendumDTO> {
    const enc =
      params.targetType === "encounter"
        ? this.encounters.find((e) => e.id === params.targetId)
        : undefined;
    if (!enc) throw new ClinicalDomainError(404, "TARGET_NOT_FOUND", "Not found", "Missing target.");
    if (enc.authoring_clinic_id !== params.clinicId || enc.authoring_doctor_user_id !== params.doctorUserId) {
      throw new ClinicalDomainError(
        403,
        "CROSS_CLINIC_AMENDMENT_FORBIDDEN",
        "Cross-clinic amendment forbidden",
        "Only the original authoring doctor in the original clinic may append an addendum.",
      );
    }
    if (enc.status === "draft") {
      throw new ClinicalDomainError(409, "DRAFT_USE_EDIT_INSTEAD", "Draft", "Edit draft directly.");
    }
    const meta = this.resolveClinicAndDoctor(params.doctorUserId, params.clinicId);
    const ad: ClinicalAddendumDTO = {
      id: randomUUID(),
      target_type: params.targetType,
      target_id: params.targetId,
      encounter_id: enc.id,
      patient_id: enc.patient_id,
      authoring_clinic_id: params.clinicId,
      authoring_clinic_name: meta.clinicName,
      authoring_doctor_user_id: params.doctorUserId,
      authoring_doctor_name: meta.doctorName,
      reason: params.reason,
      correction_text: params.correctionText,
      created_at: new Date().toISOString(),
    };
    this.addenda.push(ad);
    this.encounters = this.encounters.map((e) =>
      e.id === enc.id ? { ...e, status: "amended" as const } : e,
    );
    return ad;
  }

  async createAppointment(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
    scheduledStartAt: string;
    scheduledEndAt: string;
    visitType: "consultation" | "follow_up" | "dental_procedure" | "review";
    notes: string;
    encounterId?: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<AppointmentDTO> {
    this.assertGrant(params.doctorUserId, params.clinicId, params.patientId);
    const meta = this.resolveClinicAndDoctor(params.doctorUserId, params.clinicId);
    const appt: AppointmentDTO = {
      id: randomUUID(),
      patient_id: params.patientId,
      clinic_id: params.clinicId,
      clinic_name: meta.clinicName,
      clinic_city: meta.clinicCity,
      doctor_user_id: params.doctorUserId,
      doctor_name: meta.doctorName,
      doctor_specialty: meta.specialty,
      encounter_id: params.encounterId ?? null,
      scheduled_start_at: params.scheduledStartAt,
      scheduled_end_at: params.scheduledEndAt,
      visit_type: params.visitType,
      status: "scheduled",
      notes: params.notes,
      created_at: new Date().toISOString(),
    };
    this.appointments.unshift(appt);
    return appt;
  }
}

class InMemoryReportRepository implements ReportRepository {
  reports: Array<ClinicalReportDTO & { storage_key: string }> = [];
  objects = new Map<string, Uint8Array>();
  securityEvents: Array<{ eventType: string; reportId: string }> = [];

  constructor(
    private readonly patientRepo: InMemoryPatientRepository,
    private readonly doctorRepo: InMemoryDoctorRepository,
    private readonly longitudinalRepo: InMemoryLongitudinalRepository,
    private readonly clinicalRepo: InMemoryClinicalRepository,
  ) {}

  private assertGrant(doctorUserId: string, clinicId: string, patientId: string): void {
    const ok = this.longitudinalRepo.grants.some(
      (g) =>
        g.doctor_user_id === doctorUserId &&
        g.clinic_id === clinicId &&
        g.patient_id === patientId &&
        g.revoked_at === null &&
        new Date(g.expires_at).getTime() > Date.now(),
    );
    if (!ok) throw new PatientAccessGrantRequiredError();
  }

  async listReportsForDoctor(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
  }): Promise<ClinicalReportDTO[]> {
    return this.reports
      .filter((r) => {
        if (r.patient_id !== params.patientId) return false;
        const enc = this.clinicalRepo.encounters.find((e) => e.id === r.encounter_id);
        const isAuthor =
          r.authoring_clinic_id === params.clinicId &&
          r.authoring_doctor_user_id === params.doctorUserId;
        if (r.upload_status === "verified" && enc && enc.status !== "draft") return true;
        return isAuthor && r.upload_status !== "rejected";
      })
      .map(({ storage_key: _k, ...r }) => ({
        ...r,
        retractable_by_current_doctor:
          r.upload_status === "verified" &&
          r.authoring_clinic_id === params.clinicId &&
          r.authoring_doctor_user_id === params.doctorUserId,
      }));
  }

  async listReportsForPatient(params: { patientId: string }): Promise<ClinicalReportDTO[]> {
    return this.reports
      .filter((r) => {
        if (r.patient_id !== params.patientId || r.upload_status !== "verified") return false;
        const enc = this.clinicalRepo.encounters.find((e) => e.id === r.encounter_id);
        return Boolean(enc && enc.status !== "draft");
      })
      .map(({ storage_key: _k, ...r }) => ({ ...r, retractable_by_current_doctor: false }));
  }

  async initiateUpload(params: {
    doctorUserId: string;
    clinicId: string;
    encounterId: string;
    title: string;
    reportCategory: "lab" | "imaging" | "dental_xray" | "discharge_summary" | "other";
    filename: string;
    contentType: AllowedReportMime;
    sizeBytes: number;
    requestId: string;
    clientIp: string | null;
  }): Promise<ReportUploadInitDTO> {
    const enc = this.clinicalRepo.encounters.find((e) => e.id === params.encounterId);
    if (!enc) throw new ClinicalDomainError(404, "ENCOUNTER_NOT_FOUND", "Not found", "Missing.");
    if (enc.authoring_clinic_id !== params.clinicId || enc.authoring_doctor_user_id !== params.doctorUserId) {
      throw new ClinicalDomainError(403, "CROSS_CLINIC_EDIT_FORBIDDEN", "Forbidden", "Other clinic.");
    }
    this.assertGrant(params.doctorUserId, params.clinicId, enc.patient_id);
    const id = randomUUID();
    const storageKey = `reports/${enc.patient_id}/${id}.${MIME_TO_EXT[params.contentType]}`;
    const doc = this.doctorRepo.profiles.get(params.doctorUserId);
    const mem = (this.doctorRepo.memberships.get(params.doctorUserId) ?? []).find(
      (m) => m.clinic_id === params.clinicId,
    );
    const row = {
      id,
      encounter_id: enc.id,
      patient_id: enc.patient_id,
      authoring_clinic_id: params.clinicId,
      authoring_clinic_name: mem?.clinic_name ?? "Clinic",
      authoring_clinic_city: mem?.city ?? "Bengaluru",
      authoring_doctor_user_id: params.doctorUserId,
      authoring_doctor_name: doc?.full_name ?? "Doctor",
      title: params.title,
      report_category: params.reportCategory,
      original_filename: sanitizeReportFilename(params.filename),
      declared_mime: params.contentType,
      verified_mime: null,
      size_bytes: params.sizeBytes,
      sha256_hex: null,
      upload_status: "pending" as const,
      magic_bytes_verified: false,
      verified_at: null,
      retracted_at: null,
      retraction_reason: null,
      created_at: new Date().toISOString(),
      retractable_by_current_doctor: false,
      storage_key: storageKey,
    };
    this.reports.unshift(row);
    const { storage_key: _k, ...dto } = row;
    return {
      report: dto,
      upload_url: `https://s3.ap-south-1.amazonaws.com/mock-bucket/${storageKey}?X-Amz-Expires=120`,
      upload_method: "PUT",
      required_content_type: params.contentType,
      expires_in_seconds: 120,
    };
  }

  async confirmUpload(params: {
    doctorUserId: string;
    clinicId: string;
    reportId: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<ClinicalReportDTO> {
    const idx = this.reports.findIndex((r) => r.id === params.reportId);
    const cur = this.reports[idx];
    if (!cur) throw new ClinicalDomainError(404, "REPORT_NOT_FOUND", "Not found", "Missing.");
    if (cur.authoring_clinic_id !== params.clinicId || cur.authoring_doctor_user_id !== params.doctorUserId) {
      throw new ClinicalDomainError(403, "CROSS_CLINIC_EDIT_FORBIDDEN", "Forbidden", "Other clinic.");
    }
    const bytes = this.objects.get(cur.storage_key);
    if (!bytes) {
      throw new ClinicalDomainError(400, "REPORT_OBJECT_NOT_UPLOADED", "Not uploaded", "Upload first.");
    }
    const check = inspectReportMagicBytes(bytes, cur.declared_mime);
    if (!check.valid || !check.detectedMime) {
      this.objects.delete(cur.storage_key);
      this.reports[idx] = { ...cur, upload_status: "rejected" };
      this.securityEvents.push({
        eventType: "report_magic_byte_spoof_rejected",
        reportId: cur.id,
      });
      throw new ClinicalDomainError(
        422,
        "INVALID_FILE_SIGNATURE",
        "Invalid or disguised file rejected",
        check.rejectionReason ?? "Invalid magic bytes.",
      );
    }
    const updated = {
      ...cur,
      verified_mime: check.detectedMime,
      size_bytes: bytes.length,
      sha256_hex: "0".repeat(64),
      upload_status: "verified" as const,
      magic_bytes_verified: true,
      verified_at: new Date().toISOString(),
      retractable_by_current_doctor: true,
    };
    this.reports[idx] = updated;
    const { storage_key: _k, ...dto } = updated;
    return dto;
  }

  async createDoctorDownloadUrl(params: {
    doctorUserId: string;
    clinicId: string;
    reportId: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<ReportDownloadUrlDTO> {
    const cur = this.reports.find((r) => r.id === params.reportId);
    if (!cur || cur.upload_status !== "verified" || !cur.verified_mime) {
      throw new ClinicalDomainError(404, "REPORT_NOT_FOUND", "Not found", "Missing.");
    }
    this.assertGrant(params.doctorUserId, params.clinicId, cur.patient_id);
    return {
      report_id: cur.id,
      filename: cur.original_filename,
      content_type: cur.verified_mime,
      download_url: `https://s3.ap-south-1.amazonaws.com/mock-bucket/${cur.storage_key}?X-Amz-Expires=60`,
      expires_in_seconds: 60,
    };
  }

  async createPatientDownloadUrl(params: {
    patientUserId: string;
    reportId: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<ReportDownloadUrlDTO> {
    const pat = this.patientRepo.byUserId.get(params.patientUserId);
    const cur = this.reports.find((r) => r.id === params.reportId);
    const enc = cur ? this.clinicalRepo.encounters.find((e) => e.id === cur.encounter_id) : undefined;
    if (
      !pat ||
      !cur ||
      cur.patient_id !== pat.patient_id ||
      cur.upload_status !== "verified" ||
      !cur.verified_mime ||
      !enc ||
      enc.status === "draft"
    ) {
      throw new ClinicalDomainError(404, "REPORT_NOT_FOUND", "Not found", "Missing.");
    }
    return {
      report_id: cur.id,
      filename: cur.original_filename,
      content_type: cur.verified_mime,
      download_url: `https://s3.ap-south-1.amazonaws.com/mock-bucket/${cur.storage_key}?X-Amz-Expires=60`,
      expires_in_seconds: 60,
    };
  }

  async retractReport(params: {
    doctorUserId: string;
    clinicId: string;
    reportId: string;
    reason: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<ClinicalReportDTO> {
    const idx = this.reports.findIndex((r) => r.id === params.reportId);
    const cur = this.reports[idx];
    if (!cur) throw new ClinicalDomainError(404, "REPORT_NOT_FOUND", "Not found", "Missing.");
    if (cur.authoring_clinic_id !== params.clinicId || cur.authoring_doctor_user_id !== params.doctorUserId) {
      throw new ClinicalDomainError(403, "CROSS_CLINIC_EDIT_FORBIDDEN", "Forbidden", "Other clinic.");
    }
    const updated = {
      ...cur,
      upload_status: "retracted" as const,
      retracted_at: new Date().toISOString(),
      retraction_reason: params.reason,
      retractable_by_current_doctor: false,
    };
    this.reports[idx] = updated;
    this.securityEvents.push({ eventType: "clinical_report_retracted", reportId: cur.id });
    const { storage_key: _k, ...dto } = updated;
    return dto;
  }
}

class InMemoryMfaRepository implements MfaRepository {
  factors: Array<{
    id: string;
    user_id: string;
    friendly_name: string;
    secret_base32: string;
    status: "pending" | "verified" | "revoked";
    last_used_step: number | null;
    recovery_code_hashes: string[];
  }> = [];
  elevatedSessions: Array<{
    user_id: string;
    factor_id: string;
    session_token_hash: string;
    expires_at: string;
    revoked_at: string | null;
  }> = [];

  async getStatus(params: {
    userId: string;
    isVerifiedDoctor: boolean;
    sessionTokenHash: string;
    enforceDoctorMfa: boolean;
  }): Promise<MfaStatusDTO> {
    if (!params.isVerifiedDoctor) {
      return {
        aal: "aal1",
        mfa_enforced_by_role: false,
        mfa_required: false,
        enrollment_required: false,
        factors: [],
        remaining_recovery_codes: 0,
      };
    }
    const activeFactors = this.factors.filter(
      (f) => f.user_id === params.userId && (f.status === "pending" || f.status === "verified"),
    );
    const verified = activeFactors.find((f) => f.status === "verified");
    const isElevated = Boolean(
      verified &&
        this.elevatedSessions.some(
          (s) =>
            s.user_id === params.userId &&
            s.factor_id === verified.id &&
            s.session_token_hash === params.sessionTokenHash &&
            s.revoked_at === null &&
            new Date(s.expires_at).getTime() > Date.now(),
        ),
    );
    const mustComplete = Boolean(verified) || params.enforceDoctorMfa;
    return {
      aal: isElevated ? "aal2" : "aal1",
      mfa_enforced_by_role: mustComplete,
      mfa_required: mustComplete && !isElevated,
      enrollment_required: params.enforceDoctorMfa && !verified,
      factors: activeFactors.map((f) => ({
        id: f.id,
        factor_type: "totp",
        status: f.status,
        friendly_name: f.friendly_name,
      })),
      remaining_recovery_codes: verified?.recovery_code_hashes.length ?? 0,
    };
  }

  async startEnrollment(params: {
    userId: string;
    email: string;
    friendlyName?: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<MfaEnrollOutcomeDTO> {
    if (this.factors.some((f) => f.user_id === params.userId && f.status === "verified")) {
      throw new MfaError(409, "MFA_ALREADY_ENROLLED", "Already enrolled", "MFA already verified.");
    }
    for (const f of this.factors) {
      if (f.user_id === params.userId && f.status === "pending") f.status = "revoked";
    }
    const secret = generateTotpSecretBase32();
    const id = randomUUID();
    const friendlyName = params.friendlyName ?? "Authenticator App";
    this.factors.push({
      id,
      user_id: params.userId,
      friendly_name: friendlyName,
      secret_base32: secret,
      status: "pending",
      last_used_step: null,
      recovery_code_hashes: [],
    });
    return {
      factor_id: id,
      friendly_name: friendlyName,
      secret_base32: secret,
      otpauth_uri: buildOtpAuthUri({ accountEmail: params.email, secretBase32: secret }),
    };
  }

  async verifyCode(params: {
    userId: string;
    factorId?: string;
    code: string;
    sessionTokenHash: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<MfaVerifyOutcomeDTO> {
    const factor = this.factors.find(
      (f) =>
        f.user_id === params.userId &&
        (f.status === "verified" || f.status === "pending") &&
        (!params.factorId || f.id === params.factorId),
    );
    if (!factor) {
      throw new MfaError(404, "MFA_FACTOR_NOT_FOUND", "Not enrolled", "Enroll MFA first.");
    }
    const totp = verifyTotpCode({
      secretBase32: factor.secret_base32,
      code: params.code,
      lastUsedStep: factor.last_used_step,
    });
    let usedRecovery = false;
    if (!totp.valid && factor.status === "verified") {
      const idx = factor.recovery_code_hashes.findIndex((h) => verifyRecoveryCodeHash(params.code, h));
      if (idx >= 0) {
        usedRecovery = true;
        factor.recovery_code_hashes.splice(idx, 1);
      }
    }
    if (!totp.valid && !usedRecovery) {
      throw new MfaError(401, "INVALID_MFA_CODE", "Invalid code", "Invalid or replayed code.");
    }
    let newlyEnrolled = false;
    let recoveryCodes: string[] | undefined;
    if (factor.status === "pending") {
      newlyEnrolled = true;
      factor.status = "verified";
      factor.last_used_step = totp.matchedStep;
      recoveryCodes = generateRecoveryCodes(8);
      factor.recovery_code_hashes = recoveryCodes.map((c) => hashRecoveryCode(c));
    } else if (!usedRecovery) {
      factor.last_used_step = totp.matchedStep;
    }

    for (const s of this.elevatedSessions) {
      if (s.user_id === params.userId && s.session_token_hash === params.sessionTokenHash) {
        s.revoked_at = new Date().toISOString();
      }
    }
    const expiresAt = new Date(Date.now() + 8 * 3600_000).toISOString();
    this.elevatedSessions.push({
      user_id: params.userId,
      factor_id: factor.id,
      session_token_hash: params.sessionTokenHash,
      expires_at: expiresAt,
      revoked_at: null,
    });
    return {
      aal: "aal2",
      factor_id: factor.id,
      newly_enrolled: newlyEnrolled,
      used_recovery_code: usedRecovery,
      ...(recoveryCodes ? { recovery_codes: recoveryCodes } : {}),
      remaining_recovery_codes: factor.recovery_code_hashes.length,
      expires_at: expiresAt,
    };
  }

  async revokeSessionElevation(params: { userId: string; sessionTokenHash?: string }): Promise<void> {
    for (const s of this.elevatedSessions) {
      if (
        s.user_id === params.userId &&
        (!params.sessionTokenHash || s.session_token_hash === params.sessionTokenHash)
      ) {
        s.revoked_at = new Date().toISOString();
      }
    }
  }
}

class InMemoryBookingRepository implements BookingRepository {
  appointments: DoctorQueueAppointmentDTO[] = [];

  constructor(
    private readonly patientRepo: InMemoryPatientRepository,
    private readonly doctorRepo: InMemoryDoctorRepository,
  ) {}

  async listParticipatingClinics(): Promise<DirectoryClinicDTO[]> {
    const map = new Map<string, DirectoryClinicDTO>();
    for (const [docId, profile] of this.doctorRepo.profiles.entries()) {
      if (profile.verification_status !== "verified") continue;
      for (const m of this.doctorRepo.memberships.get(docId) ?? []) {
        if (m.clinic_status !== "active" || m.membership_status !== "active") continue;
        let entry = map.get(m.clinic_id);
        if (!entry) {
          entry = {
            clinic_id: m.clinic_id,
            clinic_slug: m.clinic_slug,
            clinic_code: m.clinic_code,
            clinic_name: m.clinic_name,
            city: m.city,
            state: m.state,
            doctors: [],
          };
          map.set(m.clinic_id, entry);
        }
        entry.doctors.push({
          doctor_user_id: docId,
          full_name: profile.full_name,
          registration_number: profile.registration_number,
          discipline: profile.discipline,
          specialty: profile.specialty,
        });
      }
    }
    return Array.from(map.values());
  }

  async bookPatientAppointment(params: {
    patientUserId: string;
    clinicId: string;
    doctorUserId: string;
    scheduledStartAt: string;
    scheduledEndAt: string;
    visitType: "consultation" | "follow_up" | "dental_procedure" | "review";
    notes: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<AppointmentDTO & { booked_by_role: "patient" }> {
    const patient = this.patientRepo.byUserId.get(params.patientUserId);
    if (!patient) {
      throw new BookingError(404, "PATIENT_PROFILE_NOT_FOUND", "Not found", "No patient profile.");
    }
    const startMs = new Date(params.scheduledStartAt).getTime();
    const endMs = new Date(params.scheduledEndAt).getTime();
    if (startMs < Date.now() - 60_000) {
      throw new BookingError(422, "APPOINTMENT_IN_PAST", "In past", "Must be in future.");
    }
    const doc = this.doctorRepo.profiles.get(params.doctorUserId);
    const mem = (this.doctorRepo.memberships.get(params.doctorUserId) ?? []).find(
      (m) => m.clinic_id === params.clinicId && m.membership_status === "active",
    );
    if (!doc || doc.verification_status !== "verified" || !mem) {
      throw new BookingError(404, "DOCTOR_OR_CLINIC_NOT_AVAILABLE", "Unavailable", "Not available.");
    }
    const conflict = this.appointments.some(
      (a) =>
        a.doctor_user_id === params.doctorUserId &&
        a.status === "scheduled" &&
        new Date(a.scheduled_start_at).getTime() < endMs &&
        new Date(a.scheduled_end_at).getTime() > startMs,
    );
    if (conflict) {
      throw new BookingError(409, "APPOINTMENT_SLOT_CONFLICT", "Slot conflict", "Slot already booked.");
    }
    const appt: DoctorQueueAppointmentDTO = {
      id: randomUUID(),
      patient_id: patient.patient_id,
      patient_name: patient.full_name,
      patient_namma_arogya_id: patient.namma_arogya_id,
      clinic_id: params.clinicId,
      clinic_name: mem.clinic_name,
      clinic_city: mem.city,
      doctor_user_id: params.doctorUserId,
      doctor_name: doc.full_name,
      doctor_specialty: doc.specialty,
      encounter_id: null,
      scheduled_start_at: params.scheduledStartAt,
      scheduled_end_at: params.scheduledEndAt,
      visit_type: params.visitType,
      status: "scheduled",
      notes: params.notes,
      booked_by_role: "patient",
      cancellation_reason: null,
      queue_token: null,
      checked_in_at: null,
      created_at: new Date().toISOString(),
    };
    this.appointments.push(appt);
    return { ...appt, booked_by_role: "patient" };
  }

  async cancelPatientAppointment(params: {
    patientUserId: string;
    appointmentId: string;
    reason?: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<AppointmentDTO> {
    const patient = this.patientRepo.byUserId.get(params.patientUserId);
    const idx = this.appointments.findIndex(
      (a) => a.id === params.appointmentId && a.patient_id === patient?.patient_id,
    );
    if (idx < 0) throw new BookingError(404, "APPOINTMENT_NOT_FOUND", "Not found", "Not found.");
    const cur = this.appointments[idx]!;
    if (cur.status !== "scheduled") {
      throw new BookingError(409, "APPOINTMENT_NOT_CANCELLABLE", "Conflict", "Cannot cancel.");
    }
    const updated: DoctorQueueAppointmentDTO = {
      ...cur,
      status: "cancelled",
      cancellation_reason: params.reason ?? "Cancelled by patient",
    };
    this.appointments[idx] = updated;
    return updated;
  }

  async listDoctorClinicQueue(params: {
    doctorUserId: string;
    clinicId: string;
  }): Promise<DoctorQueueAppointmentDTO[]> {
    return this.appointments.filter(
      (a) => a.doctor_user_id === params.doctorUserId && a.clinic_id === params.clinicId,
    );
  }

  async updateDoctorAppointmentStatus(params: {
    doctorUserId: string;
    clinicId: string;
    appointmentId: string;
    status: "completed" | "cancelled";
    reason?: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<DoctorQueueAppointmentDTO> {
    const idx = this.appointments.findIndex(
      (a) =>
        a.id === params.appointmentId &&
        a.doctor_user_id === params.doctorUserId &&
        a.clinic_id === params.clinicId,
    );
    if (idx < 0) throw new BookingError(404, "APPOINTMENT_NOT_FOUND", "Not found", "Not found.");
    const cur = this.appointments[idx]!;
    if (cur.status !== "scheduled" && cur.status !== "checked_in") {
      throw new BookingError(409, "APPOINTMENT_ALREADY_FINAL", "Conflict", "Already finalized.");
    }
    const updated: DoctorQueueAppointmentDTO = {
      ...cur,
      status: params.status,
      cancellation_reason: params.status === "cancelled" ? (params.reason ?? "Cancelled by doctor") : null,
    };
    this.appointments[idx] = updated;
    return updated;
  }
}

class InMemoryOwnerRepository implements OwnerRepository {
  owners = new Map<string, ClinicOwnerProfileDTO>();
  facilities: OwnedFacilityDTO[] = [];
  roster: FacilityRosterMemberDTO[] = [];

  constructor(private readonly doctorRepo: InMemoryDoctorRepository) {}

  async getOwnerProfile(userId: string): Promise<ClinicOwnerProfileDTO | null> {
    return this.owners.get(userId) ?? null;
  }

  private assertOwner(ownerUserId: string, clinicId: string) {
    const ok = this.roster.some(
      (r) =>
        r.clinic_id === clinicId &&
        r.user_id === ownerUserId &&
        r.role_code === "clinic_owner" &&
        r.status === "active",
    );
    if (!ok) {
      throw new OwnerPortalError(403, "FACILITY_OWNER_ACCESS_DENIED", "Denied", "Not owner.");
    }
  }

  async registerOwnerAndFirstFacility(params: {
    ownerUserId: string;
    ownerFullName: string;
    ownerPhone: string;
    facilityName: string;
    facilityType: FacilityType;
    licenseNumber: string;
    city: string;
    state: string;
    addressLine: string;
    facilityPhone: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<{ owner: ClinicOwnerProfileDTO; facility: OwnedFacilityDTO }> {
    if (
      this.facilities.some(
        (f) => f.license_number?.toLowerCase() === params.licenseNumber.toLowerCase(),
      )
    ) {
      throw new OwnerPortalError(
        409,
        "LICENSE_ALREADY_REGISTERED",
        "Duplicate license",
        "License already registered.",
      );
    }
    const owner: ClinicOwnerProfileDTO = {
      user_id: params.ownerUserId,
      full_name: params.ownerFullName,
      contact_phone: params.ownerPhone,
      status: "active",
    };
    this.owners.set(owner.user_id, owner);
    const clinicId = randomUUID();
    const facility: OwnedFacilityDTO = {
      clinic_id: clinicId,
      slug: `fac-${clinicId.slice(0, 8)}`,
      clinic_code: `NA-${clinicId.slice(0, 4).toUpperCase()}`,
      name: params.facilityName,
      facility_type: params.facilityType,
      license_number: params.licenseNumber,
      city: params.city,
      state: params.state,
      address_line: params.addressLine,
      contact_phone: params.facilityPhone,
      status: "active",
      active_doctors_count: 0,
      active_staff_count: 1,
      created_at: new Date().toISOString(),
    };
    this.facilities.push(facility);
    this.roster.push({
      membership_id: randomUUID(),
      clinic_id: clinicId,
      user_id: owner.user_id,
      full_name: owner.full_name,
      role_code: "clinic_owner",
      status: "active",
      registration_or_license: null,
      discipline: null,
      specialty: null,
      joined_at: new Date().toISOString(),
    });
    return { owner, facility };
  }

  async listOwnedFacilities(ownerUserId: string): Promise<OwnedFacilityDTO[]> {
    const ownedIds = new Set(
      this.roster
        .filter(
          (r) =>
            r.user_id === ownerUserId && r.role_code === "clinic_owner" && r.status === "active",
        )
        .map((r) => r.clinic_id),
    );
    return this.facilities.filter((f) => ownedIds.has(f.clinic_id));
  }

  async createAdditionalFacility(params: {
    ownerUserId: string;
    facilityName: string;
    facilityType: FacilityType;
    licenseNumber: string;
    city: string;
    state: string;
    addressLine: string;
    facilityPhone: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<OwnedFacilityDTO> {
    const owner = this.owners.get(params.ownerUserId);
    if (!owner) throw new OwnerPortalError(403, "OWNER_ACCOUNT_REQUIRED", "Denied", "Not owner.");
    const res = await this.registerOwnerAndFirstFacility({
      ...params,
      ownerFullName: owner.full_name,
      ownerPhone: owner.contact_phone,
    });
    return res.facility;
  }

  async listFacilityRoster(params: {
    ownerUserId: string;
    clinicId: string;
  }): Promise<FacilityRosterMemberDTO[]> {
    this.assertOwner(params.ownerUserId, params.clinicId);
    return this.roster.filter((r) => r.clinic_id === params.clinicId);
  }

  async onboardDoctorToFacility(params: {
    ownerUserId: string;
    clinicId: string;
    doctorUserId: string;
    fullName: string;
    registrationNumber: string;
    discipline: "medical" | "dental";
    specialty: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<FacilityRosterMemberDTO> {
    this.assertOwner(params.ownerUserId, params.clinicId);
    const fac = this.facilities.find((f) => f.clinic_id === params.clinicId)!;
    const membershipId = randomUUID();
    this.doctorRepo.seedDoctor(
      {
        user_id: params.doctorUserId,
        full_name: params.fullName,
        registration_number: params.registrationNumber,
        discipline: params.discipline,
        specialty: params.specialty,
        verification_status: "verified",
      },
      [
        {
          membership_id: membershipId,
          clinic_id: fac.clinic_id,
          clinic_slug: fac.slug,
          clinic_code: fac.clinic_code,
          clinic_name: fac.name,
          city: fac.city,
          state: fac.state,
          clinic_status: "active",
          membership_status: "active",
          role_code: "doctor",
        },
      ],
    );
    const member: FacilityRosterMemberDTO = {
      membership_id: membershipId,
      clinic_id: params.clinicId,
      user_id: params.doctorUserId,
      full_name: params.fullName,
      role_code: "doctor",
      status: "active",
      registration_or_license: params.registrationNumber,
      discipline: params.discipline,
      specialty: params.specialty,
      joined_at: new Date().toISOString(),
    };
    this.roster.push(member);
    return member;
  }

  async onboardStaffToFacility(params: {
    ownerUserId: string;
    clinicId: string;
    staffUserId: string;
    fullName: string;
    staffRole: OnboardableStaffRole;
    licenseNumber: string | null;
    requestId: string;
    clientIp: string | null;
  }): Promise<FacilityRosterMemberDTO> {
    this.assertOwner(params.ownerUserId, params.clinicId);
    const member: FacilityRosterMemberDTO = {
      membership_id: randomUUID(),
      clinic_id: params.clinicId,
      user_id: params.staffUserId,
      full_name: params.fullName,
      role_code: params.staffRole,
      status: "active",
      registration_or_license: params.licenseNumber,
      discipline: null,
      specialty: null,
      joined_at: new Date().toISOString(),
    };
    this.roster.push(member);
    return member;
  }

  async updateFacilityMemberStatus(params: {
    ownerUserId: string;
    clinicId: string;
    membershipId: string;
    status: "active" | "suspended" | "revoked";
    requestId: string;
    clientIp: string | null;
  }): Promise<FacilityRosterMemberDTO> {
    this.assertOwner(params.ownerUserId, params.clinicId);
    const idx = this.roster.findIndex(
      (r) => r.membership_id === params.membershipId && r.clinic_id === params.clinicId,
    );
    if (idx < 0) {
      throw new OwnerPortalError(404, "MEMBERSHIP_NOT_FOUND", "Not found", "Membership not found.");
    }
    const target = this.roster[idx]!;
    if (target.role_code === "clinic_owner" && params.status !== "active") {
      const activeOwners = this.roster.filter(
        (r) =>
          r.clinic_id === params.clinicId &&
          r.role_code === "clinic_owner" &&
          r.status === "active",
      );
      if (activeOwners.length <= 1) {
        throw new OwnerPortalError(
          409,
          "LAST_ACTIVE_OWNER_REQUIRED",
          "Cannot remove last active owner",
          "Facility must keep at least one active owner.",
        );
      }
    }
    const updated: FacilityRosterMemberDTO = { ...target, status: params.status };
    this.roster[idx] = updated;
    if (target.role_code === "doctor" && params.status !== "active") {
      await this.doctorRepo.endClinicSession({
        userId: target.user_id,
        requestId: params.requestId,
        clientIp: params.clientIp,
        reason: "owner_suspended",
      });
    }
    return updated;
  }
}

class InMemoryNurseRepository implements NurseRepository {
  tasks: NurseCareTaskDTO[] = [];
  vitals: PatientVitalsObservationDTO[] = [];

  constructor(
    private readonly patientRepo: InMemoryPatientRepository,
    private readonly doctorRepo: InMemoryDoctorRepository,
    private readonly ownerRepo: InMemoryOwnerRepository,
  ) {}

  async getNurseContext(userId: string): Promise<{
    profile: NurseProfileDTO | null;
    clinics: NurseClinicMembershipDTO[];
  }> {
    const memberships = this.ownerRepo.roster.filter(
      (r) => r.user_id === userId && r.role_code === "nurse" && r.status === "active",
    );
    if (memberships.length === 0) return { profile: null, clinics: [] };
    const first = memberships[0]!;
    return {
      profile: {
        user_id: userId,
        full_name: first.full_name,
        staff_role: "nurse",
        license_number: first.registration_or_license,
        verification_status: "verified",
      },
      clinics: memberships.map((m) => {
        const fac = this.ownerRepo.facilities.find((f) => f.clinic_id === m.clinic_id);
        return {
          membership_id: m.membership_id,
          clinic_id: m.clinic_id,
          clinic_name: fac?.name ?? "Clinic",
          clinic_slug: fac?.slug ?? "clinic",
          city: fac?.city ?? "Bengaluru",
        };
      }),
    };
  }

  async getNurseWorkspace(userId: string, clinicId?: string): Promise<NurseWorkspaceDTO> {
    const ctx = await this.getNurseContext(userId);
    if (!ctx.profile || ctx.clinics.length === 0) {
      throw new NursePortalError(403, "NURSE_ACCOUNT_REQUIRED", "Denied", "Nurse required.");
    }
    const allowed = new Set(ctx.clinics.map((c) => c.clinic_id));
    if (clinicId && !allowed.has(clinicId)) {
      throw new NursePortalError(403, "CLINIC_ACCESS_DENIED", "Denied", "Wrong clinic.");
    }
    const scoped = clinicId ? new Set([clinicId]) : allowed;
    return {
      nurse: ctx.profile,
      clinics: ctx.clinics,
      tasks: this.tasks.filter((t) => scoped.has(t.clinic_id)),
      recent_vitals: this.vitals.filter((v) => scoped.has(v.clinic_id)),
    };
  }

  async assignCareTaskFromDoctor(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
    title: string;
    taskType: NurseTaskType;
    priority: "routine" | "urgent";
    instructions: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<NurseCareTaskDTO> {
    const patient = Array.from(this.patientRepo.byUserId.values()).find(
      (p) => p.patient_id === params.patientId,
    );
    if (!patient) throw new NursePortalError(404, "PATIENT_NOT_FOUND", "Not found", "No patient.");
    const doc = this.doctorRepo.profiles.get(params.doctorUserId);
    const fac = this.ownerRepo.facilities.find((f) => f.clinic_id === params.clinicId);
    const task: NurseCareTaskDTO = {
      id: randomUUID(),
      clinic_id: params.clinicId,
      clinic_name: fac?.name ?? "Clinic",
      patient_id: patient.patient_id,
      patient_name: patient.full_name,
      patient_namma_arogya_id: patient.namma_arogya_id,
      assigned_by_doctor_user_id: params.doctorUserId,
      assigned_by_doctor_name: doc?.full_name ?? "Doctor",
      title: params.title,
      task_type: params.taskType,
      priority: params.priority,
      instructions: params.instructions,
      status: "pending",
      completed_by_nurse_name: null,
      completion_notes: "",
      completed_at: null,
      created_at: new Date().toISOString(),
    };
    this.tasks.push(task);
    return task;
  }

  async updateTaskStatusByNurse(params: {
    nurseUserId: string;
    taskId: string;
    status: "in_progress" | "completed" | "cancelled";
    completionNotes: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<NurseCareTaskDTO> {
    const ctx = await this.getNurseContext(params.nurseUserId);
    const allowed = new Set(ctx.clinics.map((c) => c.clinic_id));
    const idx = this.tasks.findIndex((t) => t.id === params.taskId && allowed.has(t.clinic_id));
    if (idx < 0) throw new NursePortalError(404, "TASK_NOT_FOUND", "Not found", "Task not found.");
    const cur = this.tasks[idx]!;
    const updated: NurseCareTaskDTO = {
      ...cur,
      status: params.status,
      completion_notes: params.completionNotes,
      completed_by_nurse_name: params.status === "completed" ? ctx.profile!.full_name : null,
      completed_at: params.status === "completed" ? new Date().toISOString() : null,
    };
    this.tasks[idx] = updated;
    return updated;
  }

  async recordVitalsByNurse(params: {
    nurseUserId: string;
    clinicId: string;
    nammaArogyaId: string;
    taskId?: string | null;
    bpSystolic?: number | null;
    bpDiastolic?: number | null;
    pulseBpm?: number | null;
    temperatureC?: number | null;
    spo2Percent?: number | null;
    weightKg?: number | null;
    observationNote: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<PatientVitalsObservationDTO> {
    const ctx = await this.getNurseContext(params.nurseUserId);
    const clinic = ctx.clinics.find((c) => c.clinic_id === params.clinicId);
    if (!ctx.profile || !clinic) {
      throw new NursePortalError(403, "CLINIC_ACCESS_DENIED", "Denied", "Not assigned.");
    }
    const normalized = normalizeNammaArogyaPatientId(params.nammaArogyaId);
    const patient = Array.from(this.patientRepo.byUserId.values()).find(
      (p) => p.namma_arogya_id === normalized,
    );
    if (!patient) throw new NursePortalError(404, "PATIENT_NOT_FOUND", "Not found", "No patient.");
    const obs: PatientVitalsObservationDTO = {
      id: randomUUID(),
      clinic_id: params.clinicId,
      clinic_name: clinic.clinic_name,
      patient_id: patient.patient_id,
      patient_name: patient.full_name,
      patient_namma_arogya_id: patient.namma_arogya_id,
      recorded_by_nurse_user_id: params.nurseUserId,
      recorded_by_nurse_name: ctx.profile.full_name,
      task_id: params.taskId ?? null,
      bp_systolic: params.bpSystolic ?? null,
      bp_diastolic: params.bpDiastolic ?? null,
      pulse_bpm: params.pulseBpm ?? null,
      temperature_c: params.temperatureC ?? null,
      spo2_percent: params.spo2Percent ?? null,
      weight_kg: params.weightKg ?? null,
      observation_note: params.observationNote,
      recorded_at: new Date().toISOString(),
    };
    this.vitals.push(obs);
    return obs;
  }

  async listPatientVitalsAndTasksForDoctor(params: {
    clinicId: string;
    patientId: string;
  }): Promise<{ tasks: NurseCareTaskDTO[]; vitals: PatientVitalsObservationDTO[] }> {
    return {
      tasks: this.tasks.filter((t) => t.clinic_id === params.clinicId && t.patient_id === params.patientId),
      vitals: this.vitals.filter((v) => v.patient_id === params.patientId),
    };
  }
}

class InMemoryPharmacyRepository implements PharmacyRepository {
  dispenseLogs: PrescriptionDispenseLogDTO[] = [];
  private readonly storeMeta = new Map<
    string,
    { address_line: string; license_number: string; gstin_number: string; contact_phone: string }
  >();

  constructor(
    private readonly patientRepo: InMemoryPatientRepository,
    private readonly clinicalRepo: InMemoryClinicalRepository,
    private readonly ownerRepo: InMemoryOwnerRepository,
  ) {}

  async registerStandaloneChemist(params: {
    userId: string;
    fullName: string;
    contactPhone: string;
    storeName: string;
    storeAddress: string;
    city: string;
    state: string;
    licenseNumber: string;
    gstinNumber: string;
    requestId: string;
    clientIp: string | null;
  }) {
    if (
      this.ownerRepo.facilities.some(
        (f) => f.license_number?.toLowerCase() === params.licenseNumber.toLowerCase(),
      )
    ) {
      throw new PharmacyPortalError(
        409,
        "LICENSE_ALREADY_REGISTERED",
        "License already registered",
        "License conflict.",
      );
    }
    for (const meta of this.storeMeta.values()) {
      if (meta.gstin_number.toUpperCase() === params.gstinNumber.toUpperCase()) {
        throw new PharmacyPortalError(
          409,
          "GSTIN_ALREADY_REGISTERED",
          "GSTIN already registered",
          "GSTIN conflict.",
        );
      }
    }
    const clinicId = randomUUID();
    const slug = `pharm-${clinicId.slice(0, 8)}`;
    const membershipId = randomUUID();
    this.ownerRepo.facilities.push({
      clinic_id: clinicId,
      slug,
      clinic_code: "NA-BLR-PHM1",
      name: params.storeName,
      facility_type: "pharmacy" as FacilityType,
      license_number: params.licenseNumber,
      city: params.city,
      state: params.state,
      address_line: params.storeAddress,
      contact_phone: params.contactPhone,
      status: "active",
      active_doctors_count: 0,
      active_staff_count: 1,
      created_at: new Date().toISOString(),
    });
    this.ownerRepo.roster.push({
      membership_id: membershipId,
      clinic_id: clinicId,
      user_id: params.userId,
      full_name: params.fullName,
      role_code: "pharmacist",
      registration_or_license: params.licenseNumber,
      specialty: null,
      status: "active",
      created_at: new Date().toISOString(),
    });
    this.storeMeta.set(clinicId, {
      address_line: params.storeAddress,
      license_number: params.licenseNumber,
      gstin_number: params.gstinNumber.toUpperCase(),
      contact_phone: params.contactPhone,
    });
    return {
      pharmacist: {
        user_id: params.userId,
        full_name: params.fullName,
        staff_role: "pharmacist" as const,
        license_number: params.licenseNumber,
        verification_status: "verified",
        contact_phone: params.contactPhone,
        store_or_lab_address: params.storeAddress,
        gstin_number: params.gstinNumber.toUpperCase(),
        is_external: true,
      },
      store: {
        membership_id: membershipId,
        clinic_id: clinicId,
        clinic_name: params.storeName,
        clinic_slug: slug,
        city: params.city,
        address_line: params.storeAddress,
        license_number: params.licenseNumber,
        gstin_number: params.gstinNumber.toUpperCase(),
        is_external_facility: true,
      },
    };
  }

  async getPharmacistContext(userId: string): Promise<{
    profile: PharmacistProfileDTO | null;
    clinics: PharmacistClinicMembershipDTO[];
  }> {
    const memberships = this.ownerRepo.roster.filter(
      (r) => r.user_id === userId && r.role_code === "pharmacist" && r.status === "active",
    );
    if (memberships.length === 0) return { profile: null, clinics: [] };
    const first = memberships[0]!;
    const firstMeta = this.storeMeta.get(first.clinic_id);
    return {
      profile: {
        user_id: userId,
        full_name: first.full_name,
        staff_role: "pharmacist",
        license_number: first.registration_or_license,
        verification_status: "verified",
        ...(firstMeta
          ? {
              contact_phone: firstMeta.contact_phone,
              store_or_lab_address: firstMeta.address_line,
              gstin_number: firstMeta.gstin_number,
              is_external: true,
            }
          : {}),
      },
      clinics: memberships.map((m) => {
        const fac = this.ownerRepo.facilities.find((f) => f.clinic_id === m.clinic_id);
        const meta = this.storeMeta.get(m.clinic_id);
        return {
          membership_id: m.membership_id,
          clinic_id: m.clinic_id,
          clinic_name: fac?.name ?? "Clinic",
          clinic_slug: fac?.slug ?? "clinic",
          city: fac?.city ?? "Bengaluru",
          ...(meta
            ? {
                address_line: meta.address_line,
                license_number: meta.license_number,
                gstin_number: meta.gstin_number,
                is_external_facility: true,
              }
            : {}),
        };
      }),
    };
  }

  async getPharmacyWorkspace(userId: string, clinicId?: string): Promise<PharmacyWorkspaceDTO> {
    const ctx = await this.getPharmacistContext(userId);
    if (!ctx.profile || ctx.clinics.length === 0) {
      throw new PharmacyPortalError(403, "PHARMACIST_ACCOUNT_REQUIRED", "Denied", "Pharmacist required.");
    }
    const allowed = new Set(ctx.clinics.map((c) => c.clinic_id));
    if (clinicId && !allowed.has(clinicId)) {
      throw new PharmacyPortalError(403, "CLINIC_ACCESS_DENIED", "Denied", "Wrong facility.");
    }
    const scoped = clinicId ? new Set([clinicId]) : allowed;
    return {
      pharmacist: ctx.profile,
      clinics: ctx.clinics,
      recent_dispenses: this.dispenseLogs.filter((d) => scoped.has(d.clinic_id)),
    };
  }

  async lookupPatientPrescriptions(params: {
    pharmacistUserId: string;
    clinicId: string;
    nammaArogyaId: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<PharmacyPatientLookupDTO> {
    const ctx = await this.getPharmacistContext(params.pharmacistUserId);
    const assigned = ctx.clinics.find((c) => c.clinic_id === params.clinicId);
    if (!ctx.profile || !assigned) {
      throw new PharmacyPortalError(403, "CLINIC_ACCESS_DENIED", "Denied", "Not assigned.");
    }
    const normalized = normalizeNammaArogyaPatientId(params.nammaArogyaId);
    if (!isValidNammaArogyaPatientId(normalized)) {
      throw new PharmacyPortalError(422, "INVALID_PATIENT_ID_FORMAT", "Invalid ID", "Bad format.");
    }
    const patient = Array.from(this.patientRepo.byUserId.values()).find(
      (p) => p.namma_arogya_id === normalized,
    );
    if (!patient) {
      throw new PharmacyPortalError(404, "PATIENT_NOT_FOUND", "Not found", "No patient.");
    }
    const finalizedRxs = this.clinicalRepo.prescriptions.filter(
      (rx) =>
        rx.patient_id === patient.patient_id &&
        (rx.status === "finalized" || rx.status === "amended"),
    );
    return {
      patient: {
        patient_id: patient.patient_id,
        namma_arogya_id: patient.namma_arogya_id,
        full_name: patient.full_name,
      },
      prescriptions: finalizedRxs.map((rx) => ({
        id: rx.id,
        status: rx.status === "amended" ? "amended" : "finalized",
        issued_at: rx.finalized_at ?? rx.created_at,
        authoring_clinic_name: rx.authoring_clinic_name,
        authoring_clinic_city: rx.authoring_clinic_city,
        authoring_doctor_name: rx.authoring_doctor_name,
        authoring_doctor_specialty: rx.authoring_doctor_specialty,
        notes: rx.notes,
        items: rx.items,
        dispense_logs: this.dispenseLogs.filter((d) => d.prescription_id === rx.id),
      })),
    };
  }

  async recordPrescriptionDispense(params: {
    pharmacistUserId: string;
    clinicId: string;
    prescriptionId: string;
    dispenseStatus: DispenseStatus;
    dispensedItemsSummary: string;
    batchReference: string;
    pharmacistNotes: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<PrescriptionDispenseLogDTO> {
    const ctx = await this.getPharmacistContext(params.pharmacistUserId);
    const assigned = ctx.clinics.find((c) => c.clinic_id === params.clinicId);
    if (!ctx.profile || !assigned) {
      throw new PharmacyPortalError(403, "CLINIC_ACCESS_DENIED", "Denied", "Not assigned.");
    }
    const rx = this.clinicalRepo.prescriptions.find((r) => r.id === params.prescriptionId);
    if (!rx) {
      throw new PharmacyPortalError(404, "PRESCRIPTION_NOT_FOUND", "Not found", "No Rx.");
    }
    if (rx.status !== "finalized" && rx.status !== "amended") {
      throw new PharmacyPortalError(
        409,
        "PRESCRIPTION_NOT_FINALIZED",
        "Not finalized",
        "Draft prescriptions cannot be dispensed.",
      );
    }
    const patient = Array.from(this.patientRepo.byUserId.values()).find(
      (p) => p.patient_id === rx.patient_id,
    )!;
    const log: PrescriptionDispenseLogDTO = {
      id: randomUUID(),
      clinic_id: params.clinicId,
      clinic_name: assigned.clinic_name,
      prescription_id: rx.id,
      patient_id: rx.patient_id,
      patient_name: patient.full_name,
      patient_namma_arogya_id: patient.namma_arogya_id,
      dispensed_by_user_id: params.pharmacistUserId,
      dispensed_by_name: ctx.profile.full_name,
      dispense_status: params.dispenseStatus,
      dispensed_items_summary: params.dispensedItemsSummary,
      batch_reference: params.batchReference,
      pharmacist_notes: params.pharmacistNotes,
      dispensed_at: new Date().toISOString(),
    };
    this.dispenseLogs.unshift(log);
    return log;
  }

  async listDispenseLogsForPatient(patientId: string): Promise<PrescriptionDispenseLogDTO[]> {
    return this.dispenseLogs.filter((d) => d.patient_id === patientId);
  }
}

class InMemoryReceptionRepository implements ReceptionRepository {
  private dailySeq = new Map<string, number>();

  constructor(
    private readonly patientRepo: InMemoryPatientRepository,
    private readonly doctorRepo: InMemoryDoctorRepository,
    private readonly ownerRepo: InMemoryOwnerRepository,
    private readonly bookingRepo: InMemoryBookingRepository,
  ) {}

  async getReceptionistContext(userId: string): Promise<{
    profile: ReceptionistProfileDTO | null;
    clinics: ReceptionClinicMembershipDTO[];
  }> {
    const memberships = this.ownerRepo.roster.filter(
      (r) => r.user_id === userId && r.role_code === "receptionist" && r.status === "active",
    );
    if (memberships.length === 0) return { profile: null, clinics: [] };
    const first = memberships[0]!;
    return {
      profile: {
        user_id: userId,
        full_name: first.full_name,
        staff_role: "receptionist",
        license_number: first.registration_or_license,
        verification_status: "verified",
      },
      clinics: memberships.map((m) => {
        const fac = this.ownerRepo.facilities.find((f) => f.clinic_id === m.clinic_id);
        return {
          membership_id: m.membership_id,
          clinic_id: m.clinic_id,
          clinic_name: fac?.name ?? "Clinic",
          clinic_slug: fac?.slug ?? "clinic",
          city: fac?.city ?? "Bengaluru",
        };
      }),
    };
  }

  async getReceptionWorkspace(userId: string, clinicId?: string): Promise<ReceptionWorkspaceDTO> {
    const ctx = await this.getReceptionistContext(userId);
    if (!ctx.profile || ctx.clinics.length === 0) {
      throw new ReceptionPortalError(403, "RECEPTIONIST_ACCOUNT_REQUIRED", "Denied", "Receptionist required.");
    }
    const allowed = new Set(ctx.clinics.map((c) => c.clinic_id));
    if (clinicId && !allowed.has(clinicId)) {
      throw new ReceptionPortalError(403, "CLINIC_ACCESS_DENIED", "Denied", "Wrong facility.");
    }
    const scoped = clinicId ? new Set([clinicId]) : allowed;
    const doctors: ReceptionClinicDoctorDTO[] = [];
    for (const r of this.ownerRepo.roster) {
      if (!scoped.has(r.clinic_id) || r.role_code !== "doctor" || r.status !== "active") continue;
      doctors.push({
        clinic_id: r.clinic_id,
        doctor_user_id: r.user_id,
        full_name: r.full_name,
        registration_number: r.registration_or_license ?? "KMC-000",
        discipline: r.discipline === "dental" ? "dental" : "medical",
        specialty: r.specialty ?? "General Medicine",
      });
    }
    const queue: ReceptionQueueAppointmentDTO[] = this.bookingRepo.appointments
      .filter((a) => scoped.has(a.clinic_id))
      .map((a) => ({
        ...a,
        checked_in_by_name: a.checked_in_at ? ctx.profile!.full_name : null,
      }));
    return { receptionist: ctx.profile, clinics: ctx.clinics, doctors, queue };
  }

  async lookupPatientForDesk(params: {
    receptionistUserId: string;
    clinicId: string;
    nammaArogyaId: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<ReceptionPatientLookupDTO> {
    const ctx = await this.getReceptionistContext(params.receptionistUserId);
    if (!ctx.profile || !ctx.clinics.some((c) => c.clinic_id === params.clinicId)) {
      throw new ReceptionPortalError(403, "CLINIC_ACCESS_DENIED", "Denied", "Not assigned.");
    }
    const normalized = normalizeNammaArogyaPatientId(params.nammaArogyaId);
    if (!normalized || !isValidNammaArogyaPatientId(normalized)) {
      throw new ReceptionPortalError(422, "INVALID_PATIENT_ID_FORMAT", "Invalid ID", "Bad format.");
    }
    const patient = Array.from(this.patientRepo.byUserId.values()).find(
      (p) => p.namma_arogya_id === normalized,
    );
    if (!patient) {
      throw new ReceptionPortalError(404, "PATIENT_NOT_FOUND", "Not found", "No patient.");
    }
    return {
      patient_id: patient.patient_id,
      namma_arogya_id: patient.namma_arogya_id,
      full_name: patient.full_name,
      preferred_locale: patient.preferred_locale,
    };
  }

  private nextToken(clinicId: string): string {
    const next = (this.dailySeq.get(clinicId) ?? 0) + 1;
    this.dailySeq.set(clinicId, next);
    return `Q-${String(next).padStart(3, "0")}`;
  }

  async bookAppointmentAtDesk(params: {
    receptionistUserId: string;
    clinicId: string;
    nammaArogyaId: string;
    doctorUserId: string;
    scheduledStartAt: string;
    scheduledEndAt: string;
    visitType: "consultation" | "follow_up" | "dental_procedure" | "review";
    notes: string;
    checkInImmediately: boolean;
    requestId: string;
    clientIp: string | null;
  }): Promise<ReceptionQueueAppointmentDTO> {
    const ctx = await this.getReceptionistContext(params.receptionistUserId);
    const assigned = ctx.clinics.find((c) => c.clinic_id === params.clinicId);
    if (!ctx.profile || !assigned) {
      throw new ReceptionPortalError(403, "CLINIC_ACCESS_DENIED", "Denied", "Not assigned.");
    }
    const normalized = normalizeNammaArogyaPatientId(params.nammaArogyaId);
    if (!normalized || !isValidNammaArogyaPatientId(normalized)) {
      throw new ReceptionPortalError(422, "INVALID_PATIENT_ID_FORMAT", "Invalid ID", "Bad format.");
    }
    const patient = Array.from(this.patientRepo.byUserId.values()).find(
      (p) => p.namma_arogya_id === normalized,
    );
    if (!patient) {
      throw new ReceptionPortalError(404, "PATIENT_NOT_FOUND", "Not found", "No patient.");
    }
    const doc = this.doctorRepo.profiles.get(params.doctorUserId);
    const docMem = (this.doctorRepo.memberships.get(params.doctorUserId) ?? []).find(
      (m) => m.clinic_id === params.clinicId && m.membership_status === "active",
    );
    if (!doc || !docMem) {
      throw new ReceptionPortalError(404, "DOCTOR_OR_CLINIC_NOT_AVAILABLE", "Unavailable", "No doc.");
    }
    const startMs = new Date(params.scheduledStartAt).getTime();
    const endMs = new Date(params.scheduledEndAt).getTime();
    if (startMs < Date.now() - 15 * 60_000) {
      throw new ReceptionPortalError(422, "APPOINTMENT_IN_PAST", "Past", "Too old.");
    }
    const conflict = this.bookingRepo.appointments.some(
      (a) =>
        a.doctor_user_id === params.doctorUserId &&
        (a.status === "scheduled" || a.status === "checked_in") &&
        new Date(a.scheduled_start_at).getTime() < endMs &&
        new Date(a.scheduled_end_at).getTime() > startMs,
    );
    if (conflict) {
      throw new ReceptionPortalError(409, "APPOINTMENT_SLOT_CONFLICT", "Conflict", "Slot taken.");
    }
    const nowIso = new Date().toISOString();
    const token = params.checkInImmediately ? this.nextToken(params.clinicId) : null;
    const appt: DoctorQueueAppointmentDTO = {
      id: randomUUID(),
      patient_id: patient.patient_id,
      patient_name: patient.full_name,
      patient_namma_arogya_id: patient.namma_arogya_id,
      clinic_id: params.clinicId,
      clinic_name: assigned.clinic_name,
      clinic_city: assigned.city,
      doctor_user_id: params.doctorUserId,
      doctor_name: doc.full_name,
      doctor_specialty: doc.specialty,
      encounter_id: null,
      scheduled_start_at: params.scheduledStartAt,
      scheduled_end_at: params.scheduledEndAt,
      visit_type: params.visitType,
      status: params.checkInImmediately ? "checked_in" : "scheduled",
      notes: params.notes,
      booked_by_role: "receptionist",
      cancellation_reason: null,
      queue_token: token,
      checked_in_at: params.checkInImmediately ? nowIso : null,
      created_at: nowIso,
    };
    this.bookingRepo.appointments.push(appt);
    return { ...appt, checked_in_by_name: params.checkInImmediately ? ctx.profile.full_name : null };
  }

  async checkInAppointment(params: {
    receptionistUserId: string;
    appointmentId: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<ReceptionQueueAppointmentDTO> {
    const ctx = await this.getReceptionistContext(params.receptionistUserId);
    const idx = this.bookingRepo.appointments.findIndex((a) => a.id === params.appointmentId);
    if (idx < 0) throw new ReceptionPortalError(404, "APPOINTMENT_NOT_FOUND", "Not found", "Missing.");
    const cur = this.bookingRepo.appointments[idx]!;
    if (!ctx.clinics.some((c) => c.clinic_id === cur.clinic_id)) {
      throw new ReceptionPortalError(403, "CLINIC_ACCESS_DENIED", "Denied", "Wrong clinic.");
    }
    if (cur.status !== "scheduled") {
      throw new ReceptionPortalError(409, "APPOINTMENT_NOT_CHECKIN_ELIGIBLE", "Conflict", "Not scheduled.");
    }
    const token = this.nextToken(cur.clinic_id);
    const checkedInAt = new Date().toISOString();
    const updated: DoctorQueueAppointmentDTO = {
      ...cur,
      status: "checked_in",
      queue_token: token,
      checked_in_at: checkedInAt,
    };
    this.bookingRepo.appointments[idx] = updated;
    return { ...updated, checked_in_by_name: ctx.profile!.full_name };
  }

  async updateAppointmentStatusAtDesk(params: {
    receptionistUserId: string;
    appointmentId: string;
    status: "cancelled" | "no_show";
    reason?: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<ReceptionQueueAppointmentDTO> {
    const ctx = await this.getReceptionistContext(params.receptionistUserId);
    const idx = this.bookingRepo.appointments.findIndex((a) => a.id === params.appointmentId);
    if (idx < 0) throw new ReceptionPortalError(404, "APPOINTMENT_NOT_FOUND", "Not found", "Missing.");
    const cur = this.bookingRepo.appointments[idx]!;
    if (!ctx.clinics.some((c) => c.clinic_id === cur.clinic_id)) {
      throw new ReceptionPortalError(403, "CLINIC_ACCESS_DENIED", "Denied", "Wrong clinic.");
    }
    if (cur.status !== "scheduled" && cur.status !== "checked_in") {
      throw new ReceptionPortalError(409, "APPOINTMENT_ALREADY_FINAL", "Conflict", "Already final.");
    }
    const updated: DoctorQueueAppointmentDTO = {
      ...cur,
      status: params.status,
      cancellation_reason:
        params.reason?.trim() ||
        (params.status === "no_show" ? "Marked no-show at front desk" : "Cancelled at front desk"),
    };
    this.bookingRepo.appointments[idx] = updated;
    return { ...updated, checked_in_by_name: updated.checked_in_at ? ctx.profile!.full_name : null };
  }
}

class InMemoryLabRepository implements LabRepository {
  orders: LabDiagnosticOrderDTO[] = [];
  private readonly labMeta = new Map<
    string,
    { address_line: string; license_number: string; is_external: boolean; contact_phone: string }
  >();

  constructor(
    private readonly patientRepo: InMemoryPatientRepository,
    private readonly doctorRepo: InMemoryDoctorRepository,
    private readonly clinicalRepo: InMemoryClinicalRepository,
    private readonly longitudinalRepo: InMemoryLongitudinalRepository,
    private readonly ownerRepo: InMemoryOwnerRepository,
    private readonly reportRepo: InMemoryReportRepository,
  ) {}

  async registerExternalLabTechnician(params: {
    userId: string;
    fullName: string;
    contactPhone: string;
    labName: string;
    licenseNumber: string;
    isExternalLab: boolean;
    labAddress: string;
    city: string;
    state: string;
    requestId: string;
    clientIp: string | null;
  }) {
    if (
      this.ownerRepo.facilities.some(
        (f) => f.license_number?.toLowerCase() === params.licenseNumber.toLowerCase(),
      )
    ) {
      throw new LabPortalError(
        409,
        "LICENSE_ALREADY_REGISTERED",
        "Lab license already registered",
        "Lab license conflict.",
      );
    }
    const clinicId = randomUUID();
    const slug = `lab-${clinicId.slice(0, 8)}`;
    const membershipId = randomUUID();
    this.ownerRepo.facilities.push({
      clinic_id: clinicId,
      slug,
      clinic_code: "NA-BLR-LAB1",
      name: params.labName,
      facility_type: "diagnostic_center",
      license_number: params.licenseNumber,
      city: params.city,
      state: params.state,
      address_line: params.labAddress,
      contact_phone: params.contactPhone,
      status: "active",
      active_doctors_count: 0,
      active_staff_count: 1,
      created_at: new Date().toISOString(),
    });
    this.ownerRepo.roster.push({
      membership_id: membershipId,
      clinic_id: clinicId,
      user_id: params.userId,
      full_name: params.fullName,
      role_code: "lab_technician",
      registration_or_license: params.licenseNumber,
      specialty: null,
      status: "active",
      created_at: new Date().toISOString(),
    });
    this.labMeta.set(clinicId, {
      address_line: params.labAddress,
      license_number: params.licenseNumber,
      is_external: params.isExternalLab,
      contact_phone: params.contactPhone,
    });
    return {
      technician: {
        user_id: params.userId,
        full_name: params.fullName,
        staff_role: "lab_technician" as const,
        license_number: params.licenseNumber,
        verification_status: "verified",
        contact_phone: params.contactPhone,
        store_or_lab_address: params.labAddress,
        is_external: params.isExternalLab,
      },
      lab: {
        membership_id: membershipId,
        clinic_id: clinicId,
        clinic_name: params.labName,
        clinic_slug: slug,
        city: params.city,
        address_line: params.labAddress,
        license_number: params.licenseNumber,
        is_external_facility: params.isExternalLab,
      },
    };
  }

  async getLabTechContext(userId: string): Promise<{
    profile: LabTechProfileDTO | null;
    clinics: LabClinicMembershipDTO[];
  }> {
    const memberships = this.ownerRepo.roster.filter(
      (r) => r.user_id === userId && r.role_code === "lab_technician" && r.status === "active",
    );
    if (memberships.length === 0) return { profile: null, clinics: [] };
    const first = memberships[0]!;
    const firstMeta = this.labMeta.get(first.clinic_id);
    return {
      profile: {
        user_id: userId,
        full_name: first.full_name,
        staff_role: "lab_technician",
        license_number: first.registration_or_license,
        verification_status: "verified",
        ...(firstMeta
          ? {
              contact_phone: firstMeta.contact_phone,
              store_or_lab_address: firstMeta.address_line,
              is_external: firstMeta.is_external,
            }
          : {}),
      },
      clinics: memberships.map((m) => {
        const fac = this.ownerRepo.facilities.find((f) => f.clinic_id === m.clinic_id);
        const meta = this.labMeta.get(m.clinic_id);
        return {
          membership_id: m.membership_id,
          clinic_id: m.clinic_id,
          clinic_name: fac?.name ?? "Clinic",
          clinic_slug: fac?.slug ?? "clinic",
          city: fac?.city ?? "Bengaluru",
          ...(meta
            ? {
                address_line: meta.address_line,
                license_number: meta.license_number,
                is_external_facility: meta.is_external,
              }
            : {}),
        };
      }),
    };
  }

  async getLabWorkspace(userId: string, clinicId?: string): Promise<LabWorkspaceDTO> {
    const ctx = await this.getLabTechContext(userId);
    if (!ctx.profile || ctx.clinics.length === 0) {
      throw new LabPortalError(403, "LAB_TECH_ACCOUNT_REQUIRED", "Denied", "Lab tech required.");
    }
    const allowed = new Set(ctx.clinics.map((c) => c.clinic_id));
    if (clinicId && !allowed.has(clinicId)) {
      throw new LabPortalError(403, "CLINIC_ACCESS_DENIED", "Denied", "Wrong clinic.");
    }
    const scoped = clinicId ? new Set([clinicId]) : allowed;
    return {
      technician: ctx.profile,
      clinics: ctx.clinics,
      orders: this.orders.filter((o) => scoped.has(o.clinic_id)),
    };
  }

  async createLabOrderFromDoctor(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
    encounterId: string;
    testName: string;
    orderCategory: LabOrderCategory;
    priority: "routine" | "urgent";
    specimenOrInstructions: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<LabDiagnosticOrderDTO> {
    const hasGrant = this.longitudinalRepo.grants.some(
      (g) =>
        g.doctor_user_id === params.doctorUserId &&
        g.clinic_id === params.clinicId &&
        g.patient_id === params.patientId &&
        !g.revoked_at &&
        new Date(g.expires_at).getTime() > Date.now(),
    );
    if (!hasGrant) throw new PatientAccessGrantRequiredError();
    const enc = this.clinicalRepo.encounters.find(
      (e) =>
        e.id === params.encounterId &&
        e.patient_id === params.patientId &&
        e.authoring_clinic_id === params.clinicId,
    );
    if (!enc) throw new LabPortalError(404, "ENCOUNTER_NOT_FOUND", "Not found", "No encounter.");
    const patient = Array.from(this.patientRepo.byUserId.values()).find(
      (p) => p.patient_id === params.patientId,
    )!;
    const doc = this.doctorRepo.profiles.get(params.doctorUserId);
    const fac = this.ownerRepo.facilities.find((f) => f.clinic_id === params.clinicId);
    const now = new Date().toISOString();
    const order: LabDiagnosticOrderDTO = {
      id: randomUUID(),
      clinic_id: params.clinicId,
      clinic_name: fac?.name ?? "Clinic",
      patient_id: patient.patient_id,
      patient_name: patient.full_name,
      patient_namma_arogya_id: patient.namma_arogya_id,
      encounter_id: enc.id,
      ordered_by_doctor_user_id: params.doctorUserId,
      ordered_by_doctor_name: doc?.full_name ?? "Doctor",
      test_name: params.testName,
      order_category: params.orderCategory,
      priority: params.priority,
      specimen_or_instructions: params.specimenOrInstructions,
      status: "ordered",
      report_id: null,
      processed_by_user_id: null,
      processed_by_name: null,
      technician_notes: "",
      sample_collected_at: null,
      completed_at: null,
      created_at: now,
      updated_at: now,
    };
    this.orders.unshift(order);
    return order;
  }

  async listPatientLabOrdersForDoctor(params: {
    clinicId: string;
    patientId: string;
  }): Promise<LabDiagnosticOrderDTO[]> {
    return this.orders.filter(
      (o) => o.clinic_id === params.clinicId && o.patient_id === params.patientId,
    );
  }

  async updateLabOrderStatusByTech(params: {
    labTechUserId: string;
    orderId: string;
    status: "sample_collected" | "cancelled";
    technicianNotes: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<LabDiagnosticOrderDTO> {
    const ctx = await this.getLabTechContext(params.labTechUserId);
    const idx = this.orders.findIndex((o) => o.id === params.orderId);
    if (idx < 0) throw new LabPortalError(404, "LAB_ORDER_NOT_FOUND", "Not found", "Missing.");
    const cur = this.orders[idx]!;
    if (!ctx.clinics.some((c) => c.clinic_id === cur.clinic_id)) {
      throw new LabPortalError(403, "CLINIC_ACCESS_DENIED", "Denied", "Wrong clinic.");
    }
    if (cur.status === "completed" || cur.status === "cancelled") {
      throw new LabPortalError(409, "LAB_ORDER_ALREADY_FINAL", "Final", "Already final.");
    }
    const now = new Date().toISOString();
    const updated: LabDiagnosticOrderDTO = {
      ...cur,
      status: params.status,
      processed_by_user_id: params.labTechUserId,
      processed_by_name: ctx.profile!.full_name,
      technician_notes: params.technicianNotes,
      sample_collected_at:
        params.status === "sample_collected" ? (cur.sample_collected_at ?? now) : cur.sample_collected_at,
      updated_at: now,
    };
    this.orders[idx] = updated;
    return updated;
  }

  async initiateOrderReportUpload(params: {
    labTechUserId: string;
    orderId: string;
    title: string;
    filename: string;
    contentType: AllowedReportMime;
    sizeBytes: number;
    requestId: string;
    clientIp: string | null;
  }): Promise<LabOrderReportUploadInitDTO> {
    const ctx = await this.getLabTechContext(params.labTechUserId);
    const order = this.orders.find((o) => o.id === params.orderId);
    if (!order) throw new LabPortalError(404, "LAB_ORDER_NOT_FOUND", "Not found", "Missing.");
    if (!ctx.clinics.some((c) => c.clinic_id === order.clinic_id)) {
      throw new LabPortalError(403, "CLINIC_ACCESS_DENIED", "Denied", "Wrong clinic.");
    }
    if (order.status !== "ordered" && order.status !== "sample_collected") {
      throw new LabPortalError(409, "LAB_ORDER_NOT_UPLOADABLE", "Not uploadable", "Cannot upload.");
    }
    const reportId = randomUUID();
    const storageKey = `reports/${order.clinic_id}/${order.patient_id}/${reportId}.${MIME_TO_EXT[params.contentType]}`;
    const fac = this.ownerRepo.facilities.find((f) => f.clinic_id === order.clinic_id);
    const row = {
      id: reportId,
      encounter_id: order.encounter_id,
      patient_id: order.patient_id,
      authoring_clinic_id: order.clinic_id,
      authoring_clinic_name: order.clinic_name,
      authoring_clinic_city: fac?.city ?? "Bengaluru",
      authoring_doctor_user_id: order.ordered_by_doctor_user_id,
      authoring_doctor_name: order.ordered_by_doctor_name,
      title: params.title,
      report_category: order.order_category,
      original_filename: sanitizeReportFilename(params.filename),
      declared_mime: params.contentType,
      verified_mime: null,
      size_bytes: params.sizeBytes,
      sha256_hex: null,
      upload_status: "pending" as const,
      magic_bytes_verified: false,
      verified_at: null,
      retracted_at: null,
      retraction_reason: null,
      created_at: new Date().toISOString(),
      retractable_by_current_doctor: false,
      storage_key: storageKey,
    };
    this.reportRepo.reports.unshift(row);
    return {
      order_id: order.id,
      report_id: reportId,
      upload_url: `https://s3.ap-south-1.amazonaws.com/mock-bucket/${storageKey}?X-Amz-Expires=120`,
      upload_method: "PUT",
      required_content_type: params.contentType,
      expires_in_seconds: 120,
    };
  }

  async confirmOrderReportUpload(params: {
    labTechUserId: string;
    orderId: string;
    reportId: string;
    technicianNotes: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<LabOrderReportConfirmOutcomeDTO> {
    const ctx = await this.getLabTechContext(params.labTechUserId);
    const ordIdx = this.orders.findIndex((o) => o.id === params.orderId);
    if (ordIdx < 0) throw new LabPortalError(404, "LAB_ORDER_NOT_FOUND", "Not found", "Missing.");
    const order = this.orders[ordIdx]!;
    if (!ctx.clinics.some((c) => c.clinic_id === order.clinic_id)) {
      throw new LabPortalError(403, "CLINIC_ACCESS_DENIED", "Denied", "Wrong clinic.");
    }
    const repIdx = this.reportRepo.reports.findIndex(
      (r) => r.id === params.reportId && r.encounter_id === order.encounter_id,
    );
    const rep = this.reportRepo.reports[repIdx];
    if (!rep) throw new LabPortalError(404, "REPORT_NOT_FOUND", "Not found", "Missing report.");
    const bytes = this.reportRepo.objects.get(rep.storage_key);
    if (!bytes) {
      throw new LabPortalError(400, "REPORT_OBJECT_NOT_UPLOADED", "Not uploaded", "Upload first.");
    }
    const magic = inspectReportMagicBytes(bytes, rep.declared_mime);
    if (!magic.valid || !magic.detectedMime) {
      this.reportRepo.objects.delete(rep.storage_key);
      this.reportRepo.reports[repIdx] = { ...rep, upload_status: "rejected" };
      this.reportRepo.securityEvents.push({
        eventType: "malicious_file_upload_blocked",
        reportId: rep.id,
      });
      throw new LabPortalError(
        422,
        "INVALID_FILE_SIGNATURE",
        "Invalid or disguised file rejected",
        magic.rejectionReason ?? "Invalid magic bytes.",
      );
    }
    const now = new Date().toISOString();
    const updatedRep = {
      ...rep,
      verified_mime: magic.detectedMime,
      size_bytes: bytes.length,
      sha256_hex: "0".repeat(64),
      upload_status: "verified" as const,
      magic_bytes_verified: true,
      verified_at: now,
      retractable_by_current_doctor: false,
    };
    this.reportRepo.reports[repIdx] = updatedRep;
    const updatedOrder: LabDiagnosticOrderDTO = {
      ...order,
      status: "completed",
      report_id: rep.id,
      processed_by_user_id: params.labTechUserId,
      processed_by_name: ctx.profile!.full_name,
      technician_notes: params.technicianNotes,
      sample_collected_at: order.sample_collected_at ?? now,
      completed_at: now,
      updated_at: now,
    };
    this.orders[ordIdx] = updatedOrder;
    const { storage_key: _k, ...repDto } = updatedRep;
    return { order: updatedOrder, report: repDto };
  }
}

class InMemoryBillingRepository implements BillingRepository {
  bills: ClinicBillDTO[] = [];
  private seq = 0;

  constructor(
    private readonly patientRepo: InMemoryPatientRepository,
    private readonly ownerRepo: InMemoryOwnerRepository,
  ) {}

  private allowedClinicIds(userId: string, role: "receptionist" | "clinic_owner"): string[] {
    return this.ownerRepo.roster
      .filter((r) => r.user_id === userId && r.role_code === role && r.status === "active")
      .map((r) => r.clinic_id);
  }

  async listClinicBillsForReceptionist(
    userId: string,
    clinicId?: string,
  ): Promise<{ bills: ClinicBillDTO[]; summary: ClinicRevenueSummaryDTO }> {
    const allowed = this.allowedClinicIds(userId, "receptionist");
    if (allowed.length === 0) {
      throw new BillingPortalError(403, "RECEPTIONIST_ACCOUNT_REQUIRED", "Denied", "Not receptionist.");
    }
    if (clinicId && !allowed.includes(clinicId)) {
      throw new BillingPortalError(403, "CLINIC_ACCESS_DENIED", "Denied", "Wrong clinic.");
    }
    const scoped = new Set(clinicId ? [clinicId] : allowed);
    const bills = this.bills.filter((b) => scoped.has(b.clinic_id));
    return { bills, summary: summarizeClinicBills(bills) };
  }

  async listClinicBillsForOwner(params: {
    ownerUserId: string;
    clinicId: string;
  }): Promise<{ bills: ClinicBillDTO[]; summary: ClinicRevenueSummaryDTO }> {
    const allowed = this.allowedClinicIds(params.ownerUserId, "clinic_owner");
    if (!allowed.includes(params.clinicId)) {
      throw new BillingPortalError(403, "FACILITY_OWNER_ACCESS_DENIED", "Denied", "Not owner.");
    }
    const bills = this.bills.filter((b) => b.clinic_id === params.clinicId);
    return { bills, summary: summarizeClinicBills(bills) };
  }

  async listBillsForPatient(patientUserId: string): Promise<ClinicBillDTO[]> {
    const pat = this.patientRepo.byUserId.get(patientUserId);
    if (!pat) return [];
    return this.bills.filter((b) => b.patient_id === pat.patient_id);
  }

  async createClinicBillAtDesk(params: {
    actorUserId: string;
    actorRole: "receptionist" | "clinic_owner";
    clinicId: string;
    nammaArogyaId: string;
    appointmentId?: string | null;
    items: ClinicBillItemInput[];
    discountPaise: number;
    paymentMethod?: BillPaymentMethod | null;
    paymentReference: string;
    markPaidImmediately: boolean;
    notes: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<ClinicBillDTO> {
    if (!this.allowedClinicIds(params.actorUserId, params.actorRole).includes(params.clinicId)) {
      throw new BillingPortalError(403, "CLINIC_ACCESS_DENIED", "Denied", "Wrong clinic.");
    }
    const normalized = normalizeNammaArogyaPatientId(params.nammaArogyaId);
    const pat = Array.from(this.patientRepo.byUserId.values()).find(
      (p) => p.namma_arogya_id === normalized,
    );
    if (!pat) throw new BillingPortalError(404, "PATIENT_NOT_FOUND", "Not found", "Missing.");
    const fac = this.ownerRepo.facilities.find((f) => f.clinic_id === params.clinicId)!;
    const totals = computeBillTotals(params.items, params.discountPaise);
    this.seq += 1;
    const billId = randomUUID();
    const now = new Date().toISOString();
    const bill: ClinicBillDTO = {
      id: billId,
      bill_number: `INV-DEMO-2026-${String(this.seq).padStart(4, "0")}`,
      clinic_id: fac.clinic_id,
      clinic_name: fac.name,
      clinic_city: fac.city,
      clinic_address_line: fac.address_line,
      clinic_license_number: fac.license_number,
      clinic_contact_phone: fac.contact_phone,
      patient_id: pat.patient_id,
      patient_name: pat.full_name,
      patient_namma_arogya_id: pat.namma_arogya_id,
      appointment_id: params.appointmentId ?? null,
      created_by_user_id: params.actorUserId,
      created_by_role: params.actorRole,
      currency_code: "INR",
      subtotal_paise: totals.subtotal_paise,
      tax_paise: totals.tax_paise,
      discount_paise: totals.discount_paise,
      total_paise: totals.total_paise,
      payment_status: params.markPaidImmediately ? "paid" : "unpaid",
      payment_method: params.markPaidImmediately ? (params.paymentMethod ?? "upi") : null,
      payment_reference: params.paymentReference,
      paid_at: params.markPaidImmediately ? now : null,
      voided_at: null,
      void_reason: null,
      notes: params.notes,
      created_at: now,
      updated_at: now,
      items: totals.computedItems.map((it) => ({ ...it, id: randomUUID(), bill_id: billId })),
    };
    this.bills.unshift(bill);
    return bill;
  }

  async recordBillPayment(params: {
    actorUserId: string;
    actorRole: "receptionist" | "clinic_owner";
    billId: string;
    paymentMethod: BillPaymentMethod;
    paymentReference: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<ClinicBillDTO> {
    const idx = this.bills.findIndex((b) => b.id === params.billId);
    if (idx < 0) throw new BillingPortalError(404, "BILL_NOT_FOUND", "Not found", "Missing.");
    const cur = this.bills[idx]!;
    if (!this.allowedClinicIds(params.actorUserId, params.actorRole).includes(cur.clinic_id)) {
      throw new BillingPortalError(403, "CLINIC_ACCESS_DENIED", "Denied", "Wrong clinic.");
    }
    if (cur.payment_status !== "unpaid") {
      throw new BillingPortalError(409, "BILL_NOT_PAYABLE", "Conflict", "Already paid or void.");
    }
    const updated: ClinicBillDTO = {
      ...cur,
      payment_status: "paid",
      payment_method: params.paymentMethod,
      payment_reference: params.paymentReference,
      paid_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    this.bills[idx] = updated;
    return updated;
  }

  async voidClinicBill(params: {
    actorUserId: string;
    actorRole: "receptionist" | "clinic_owner";
    billId: string;
    reason: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<ClinicBillDTO> {
    const idx = this.bills.findIndex((b) => b.id === params.billId);
    if (idx < 0) throw new BillingPortalError(404, "BILL_NOT_FOUND", "Not found", "Missing.");
    const cur = this.bills[idx]!;
    if (!this.allowedClinicIds(params.actorUserId, params.actorRole).includes(cur.clinic_id)) {
      throw new BillingPortalError(403, "CLINIC_ACCESS_DENIED", "Denied", "Wrong clinic.");
    }
    if (cur.payment_status === "void") {
      throw new BillingPortalError(409, "BILL_ALREADY_VOID", "Conflict", "Already void.");
    }
    const updated: ClinicBillDTO = {
      ...cur,
      payment_status: "void",
      void_reason: params.reason,
      voided_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    this.bills[idx] = updated;
    return updated;
  }
}

async function startTestServer(options?: {
  requireEmailVerification?: boolean;
  enforceDoctorMfa?: boolean;
}) {
  const auth = new FakeAuthGateway();
  auth.requireEmailVerification = options?.requireEmailVerification ?? false;
  const repo = new InMemoryPatientRepository();
  const doctorRepo = new InMemoryDoctorRepository();
  const longitudinalRepo = new InMemoryLongitudinalRepository(repo, doctorRepo);
  const clinicalRepo = new InMemoryClinicalRepository(repo, doctorRepo, longitudinalRepo);
  const reportRepo = new InMemoryReportRepository(repo, doctorRepo, longitudinalRepo, clinicalRepo);
  const bookingRepo = new InMemoryBookingRepository(repo, doctorRepo);
  const ownerRepo = new InMemoryOwnerRepository(doctorRepo);
  const nurseRepo = new InMemoryNurseRepository(repo, doctorRepo, ownerRepo);
  const pharmacyRepo = new InMemoryPharmacyRepository(repo, clinicalRepo, ownerRepo);
  const receptionRepo = new InMemoryReceptionRepository(repo, doctorRepo, ownerRepo, bookingRepo);
  const labRepo = new InMemoryLabRepository(
    repo,
    doctorRepo,
    clinicalRepo,
    longitudinalRepo,
    ownerRepo,
    reportRepo,
  );
  const billingRepo = new InMemoryBillingRepository(repo, ownerRepo);
  const mfaRepo = new InMemoryMfaRepository();
  const rateLimiter = new FixedWindowRateLimiter();
  const handler = createApiRequestHandler({
    auth,
    repo,
    doctorRepo,
    longitudinalRepo,
    clinicalRepo,
    reportRepo,
    bookingRepo,
    ownerRepo,
    nurseRepo,
    pharmacyRepo,
    receptionRepo,
    labRepo,
    billingRepo,
    mfaRepo,
    enforceDoctorMfa: options?.enforceDoctorMfa ?? false,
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
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    auth,
    repo,
    doctorRepo,
    longitudinalRepo,
    clinicalRepo,
    reportRepo,
    bookingRepo,
    ownerRepo,
    nurseRepo,
    pharmacyRepo,
    receptionRepo,
    labRepo,
    billingRepo,
    mfaRepo,
  };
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

describe("Namma Arogya Slice 4 — Longitudinal Clinical Records, Cross-Clinic Isolation, Read-Only Patient Portal & Addenda", () => {
  it("keeps drafts private, exposes finalized records read-only to patient (without private notes) and cross-clinic to Clinic B, blocks patient edits (403) and cross-clinic addenda (403)", async () => {
    const { baseUrl, auth, doctorRepo } = await startTestServer();

    // 1. Register patient
    const reg = await fetch(`${baseUrl}/api/v1/auth/patient/register`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.88" },
      body: JSON.stringify({
        full_name: "Rohan Synthetic",
        email: "rohan.slice4@nammaarogya.example.com",
        contact_number: "+91 98450 99001",
        permanent_address: "12 Synthetic Park, Bengaluru 560001",
        password: "SyntheticStrongPass!2026",
        dpdp_consent_accepted: true,
      }),
    });
    const patCookie = (reg.headers.get("set-cookie") ?? "").split(";")[0]!;
    const pat = ((await reg.json()) as { patient: PatientProfileDTO }).patient;

    // 2. Provision verified doctor belonging to Clinic A and Clinic B
    const clinicAId = randomUUID();
    const clinicBId = randomUUID();
    const docId = `doc_${randomUUID()}`;
    auth.usersByEmail.set("dr.slice4@nammaarogya.example.com", {
      id: docId,
      email: "dr.slice4@nammaarogya.example.com",
      password: "SyntheticDoctorPass!2026",
      name: "Dr. Vikram Rao",
    });
    doctorRepo.seedDoctor(
      {
        user_id: docId,
        full_name: "Dr. Vikram Rao",
        registration_number: "KMC-SYNTH-2026-004",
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

    const docLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "dr.slice4@nammaarogya.example.com",
        password: "SyntheticDoctorPass!2026",
      }),
    });
    const docCookie = (docLogin.headers.get("set-cookie") ?? "").split(";")[0]!;

    // Start Clinic A shift & lookup patient
    await fetch(`${baseUrl}/api/v1/auth/doctor/clinic-session/start`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: docCookie },
      body: JSON.stringify({ clinic_slug: "indiranagar-general" }),
    });
    await fetch(`${baseUrl}/api/v1/clinics/indiranagar-general/doctor/patients/lookup`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: docCookie },
      body: JSON.stringify({ namma_arogya_id: pat.namma_arogya_id }),
    });

    // Author DRAFT encounter with private notes + DRAFT prescription + allergy + surgery + appointment
    const encResp = await fetch(
      `${baseUrl}/api/v1/clinics/indiranagar-general/doctor/patients/${pat.patient_id}/encounters`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: docCookie },
        body: JSON.stringify({
          discipline: "medical",
          chief_complaint: "Persistent seasonal cough",
          examination_analysis: "Clear lungs on auscultation; mild upper airway irritation.",
          private_clinical_notes: "DOCTOR_ONLY_WORKING_NOTE_DO_NOT_EXPOSE",
          finalize_immediately: false,
        }),
      },
    );
    expect(encResp.status).toBe(201);
    const draftEnc = (await encResp.json()) as EncounterDTO;

    const rxResp = await fetch(
      `${baseUrl}/api/v1/clinics/indiranagar-general/doctor/encounters/${draftEnc.id}/prescriptions`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: docCookie },
        body: JSON.stringify({
          notes: "Take warm fluids",
          items: [
            {
              medicine_name: "Cetirizine 10mg",
              dosage: "1 tablet",
              frequency: "Once nightly",
              duration: "5 days",
              instructions: "After dinner",
            },
          ],
        }),
      },
    );
    expect(rxResp.status).toBe(201);

    await fetch(
      `${baseUrl}/api/v1/clinics/indiranagar-general/doctor/patients/${pat.patient_id}/history-entries`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: docCookie },
        body: JSON.stringify({
          category: "allergy",
          title: "Penicillin",
          clinical_status: "active",
          details: "Mild skin rash reported previously",
        }),
      },
    );
    await fetch(
      `${baseUrl}/api/v1/clinics/indiranagar-general/doctor/patients/${pat.patient_id}/history-entries`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: docCookie },
        body: JSON.stringify({
          category: "surgery",
          title: "Appendectomy",
          clinical_status: "completed",
          recorded_date: "2023-06-15",
          details: "Laparoscopic procedure; uncomplicated recovery",
        }),
      },
    );
    await fetch(
      `${baseUrl}/api/v1/clinics/indiranagar-general/doctor/patients/${pat.patient_id}/appointments`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: docCookie },
        body: JSON.stringify({
          scheduled_start_at: "2026-12-30T10:00:00Z",
          scheduled_end_at: "2026-12-30T10:30:00Z",
          visit_type: "follow_up",
          notes: "Follow-up airway review",
        }),
      },
    );

    // Patient Portal MUST NOT see draft encounter or draft prescription yet!
    const patPreFin = (await (
      await fetch(`${baseUrl}/api/v1/portal/records`, { headers: { cookie: patCookie } })
    ).json()) as PatientPortalRecordsDTO;
    expect(patPreFin.encounters.length).toBe(0);
    expect(patPreFin.prescriptions.length).toBe(0);
    expect(patPreFin.summary.active_allergies).toEqual(["Penicillin"]);
    expect(patPreFin.summary.recent_surgeries_count).toBe(1);
    expect(patPreFin.appointments.length).toBe(1);

    // Patient attempting ANY mutation on clinical endpoints is denied with 403!
    const patEditAttempt = await fetch(`${baseUrl}/api/v1/portal/encounters`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: patCookie },
      body: JSON.stringify({ chief_complaint: "Tampered" }),
    });
    expect(patEditAttempt.status).toBe(403);
    expect(((await patEditAttempt.json()) as { code: string }).code).toBe(
      "PATIENT_CLINICAL_MUTATION_FORBIDDEN",
    );

    // Finalize encounter at Clinic A -> encounter + prescription immediately visible read-only to Patient!
    const finResp = await fetch(
      `${baseUrl}/api/v1/clinics/indiranagar-general/doctor/encounters/${draftEnc.id}/finalize`,
      { method: "POST", headers: { cookie: docCookie } },
    );
    expect(finResp.status).toBe(200);

    // Editing finalized encounter in place is blocked with 409 RECORD_FINALIZED_IMMUTABLE!
    const editFin = await fetch(
      `${baseUrl}/api/v1/clinics/indiranagar-general/doctor/encounters/${draftEnc.id}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: docCookie },
        body: JSON.stringify({ chief_complaint: "Attempted overwrite" }),
      },
    );
    expect(editFin.status).toBe(409);

    // Patient sees finalized encounter + analysis + prescription, but NEVER private_clinical_notes!
    const patPostFin = (await (
      await fetch(`${baseUrl}/api/v1/portal/records`, { headers: { cookie: patCookie } })
    ).json()) as PatientPortalRecordsDTO;
    expect(patPostFin.encounters.length).toBe(1);
    expect(patPostFin.encounters[0]?.examination_analysis).toContain("Clear lungs");
    expect(JSON.stringify(patPostFin)).not.toContain("DOCTOR_ONLY_WORKING_NOTE_DO_NOT_EXPOSE");
    expect(patPostFin.prescriptions.length).toBe(1);
    expect(patPostFin.summary.total_finalized_encounters).toBe(1);

    // Switch doctor safely (end Clinic A -> start Clinic B) & lookup patient at Clinic B:
    // Clinic B CAN READ Clinic A's finalized encounter, but CANNOT append addendum to Clinic A's record (403)!
    await fetch(`${baseUrl}/api/v1/auth/doctor/clinic-session/end`, {
      method: "POST",
      headers: { cookie: docCookie },
    });
    await fetch(`${baseUrl}/api/v1/auth/doctor/clinic-session/start`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: docCookie },
      body: JSON.stringify({ clinic_slug: "jayanagar-dental" }),
    });
    await fetch(`${baseUrl}/api/v1/clinics/jayanagar-dental/doctor/patients/lookup`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: docCookie },
      body: JSON.stringify({ namma_arogya_id: pat.namma_arogya_id }),
    });

    const clinicBRead = (await (
      await fetch(
        `${baseUrl}/api/v1/clinics/jayanagar-dental/doctor/patients/${pat.patient_id}/longitudinal-record`,
        { headers: { cookie: docCookie } },
      )
    ).json()) as DoctorLongitudinalRecordDTO & { encounters: EncounterDTO[] };
    expect(clinicBRead.encounters.length).toBe(1);
    expect(clinicBRead.encounters[0]?.authoring_clinic_name).toBe("Indiranagar General Clinic");
    expect(clinicBRead.encounters[0]?.amendable_by_current_doctor).toBe(false);
    expect(JSON.stringify(clinicBRead)).not.toContain("DOCTOR_ONLY_WORKING_NOTE_DO_NOT_EXPOSE");

    const crossClinicAddendum = await fetch(
      `${baseUrl}/api/v1/clinics/jayanagar-dental/doctor/addenda`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: docCookie },
        body: JSON.stringify({
          target_type: "encounter",
          target_id: draftEnc.id,
          reason: "Cross-clinic attempt",
          correction_text: "Should be denied under OD-08 Option A",
        }),
      },
    );
    expect(crossClinicAddendum.status).toBe(403);
    expect(((await crossClinicAddendum.json()) as { code: string }).code).toBe(
      "CROSS_CLINIC_AMENDMENT_FORBIDDEN",
    );

    // Back in Clinic A, original authoring doctor appends immutable addendum -> status becomes 'amended'
    await fetch(`${baseUrl}/api/v1/auth/doctor/clinic-session/end`, {
      method: "POST",
      headers: { cookie: docCookie },
    });
    await fetch(`${baseUrl}/api/v1/auth/doctor/clinic-session/start`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: docCookie },
      body: JSON.stringify({ clinic_slug: "indiranagar-general" }),
    });
    const addendumResp = await fetch(
      `${baseUrl}/api/v1/clinics/indiranagar-general/doctor/addenda`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: docCookie },
        body: JSON.stringify({
          target_type: "encounter",
          target_id: draftEnc.id,
          reason: "Clarified duration",
          correction_text: "Cough duration corrected from 3 days to 5 days.",
        }),
      },
    );
    expect(addendumResp.status).toBe(201);

    const patAmended = (await (
      await fetch(`${baseUrl}/api/v1/portal/records`, { headers: { cookie: patCookie } })
    ).json()) as PatientPortalRecordsDTO;
    expect(patAmended.encounters[0]?.status).toBe("amended");
    expect(patAmended.encounters[0]?.addenda[0]?.correction_text).toContain("5 days");
  });
});

describe("Namma Arogya Slice 5 — Private S3 Diagnostic Reports, Magic-Byte Security & Soft-Retraction (DOC-05)", () => {
  it("inspects magic bytes strictly (accepts real PDF/JPEG/PNG/WebP; rejects spoofed SVG/HTML/EXE/MIME mismatch)", () => {
    expect(inspectReportMagicBytes(Buffer.from("%PDF-1.7\n1 0 obj"), "application/pdf").valid).toBe(
      true,
    );
    expect(
      inspectReportMagicBytes(
        Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]),
        "image/png",
      ).valid,
    ).toBe(true);
    expect(
      inspectReportMagicBytes(
        Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]),
        "image/jpeg",
      ).valid,
    ).toBe(true);
    expect(
      inspectReportMagicBytes(Buffer.from("RIFF\x24\x00\x00\x00WEBPVP8 "), "image/webp").valid,
    ).toBe(true);

    // Spoofed SVG disguised as PNG
    expect(
      inspectReportMagicBytes(Buffer.from("<svg onload=alert(1)></svg>"), "image/png").valid,
    ).toBe(false);
    // Spoofed HTML disguised as PDF
    expect(
      inspectReportMagicBytes(Buffer.from("<!DOCTYPE html><script>x</script>"), "application/pdf")
        .valid,
    ).toBe(false);
    // Windows PE EXE disguised as JPEG
    expect(
      inspectReportMagicBytes(
        Uint8Array.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]),
        "image/jpeg",
      ).valid,
    ).toBe(false);
    // Real PNG disguised as declared PDF -> MIME mismatch rejected
    expect(
      inspectReportMagicBytes(
        Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        "application/pdf",
      ).valid,
    ).toBe(false);
  });

  it("rejects spoofed SVG upload with 422 + deletes S3 object + alerts security_events, verifies real PDF for patient 60s download, and enforces soft-retraction", async () => {
    const { baseUrl, auth, doctorRepo, reportRepo } = await startTestServer();

    // Register synthetic patient
    const reg = await fetch(`${baseUrl}/api/v1/auth/patient/register`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.77" },
      body: JSON.stringify({
        full_name: "Priya Slice5",
        email: "priya.slice5@nammaarogya.example.com",
        contact_number: "+91 98450 55443",
        permanent_address: "55 Synthetic Avenue, Bengaluru 560001",
        password: "SyntheticStrongPass!2026",
        dpdp_consent_accepted: true,
      }),
    });
    const patCookie = (reg.headers.get("set-cookie") ?? "").split(";")[0]!;
    const pat = ((await reg.json()) as { patient: PatientProfileDTO }).patient;

    // Seed verified doctor
    const clinicAId = randomUUID();
    const docId = `doc_${randomUUID()}`;
    auth.usersByEmail.set("dr.slice5@nammaarogya.example.com", {
      id: docId,
      email: "dr.slice5@nammaarogya.example.com",
      password: "SyntheticDoctorPass!2026",
      name: "Dr. Vikram Rao",
    });
    doctorRepo.seedDoctor(
      {
        user_id: docId,
        full_name: "Dr. Vikram Rao",
        registration_number: "KMC-SYNTH-2026-005",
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
      ],
    );

    const docLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "dr.slice5@nammaarogya.example.com",
        password: "SyntheticDoctorPass!2026",
      }),
    });
    const docCookie = (docLogin.headers.get("set-cookie") ?? "").split(";")[0]!;

    await fetch(`${baseUrl}/api/v1/auth/doctor/clinic-session/start`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: docCookie },
      body: JSON.stringify({ clinic_slug: "indiranagar-general" }),
    });
    await fetch(`${baseUrl}/api/v1/clinics/indiranagar-general/doctor/patients/lookup`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: docCookie },
      body: JSON.stringify({ namma_arogya_id: pat.namma_arogya_id }),
    });

    const enc = (await (
      await fetch(
        `${baseUrl}/api/v1/clinics/indiranagar-general/doctor/patients/${pat.patient_id}/encounters`,
        {
          method: "POST",
          headers: { "content-type": "application/json", cookie: docCookie },
          body: JSON.stringify({
            discipline: "medical",
            chief_complaint: "CBC Lab Review",
            examination_analysis: "Routine hematology panel ordered.",
            finalize_immediately: true,
          }),
        },
      )
    ).json()) as EncounterDTO;

    // 1. Spoofed SVG uploaded with declared application/pdf -> 422 INVALID_FILE_SIGNATURE + object purged!
    const badInit = (await (
      await fetch(
        `${baseUrl}/api/v1/clinics/indiranagar-general/doctor/encounters/${enc.id}/reports/upload-url`,
        {
          method: "POST",
          headers: { "content-type": "application/json", cookie: docCookie },
          body: JSON.stringify({
            title: "Disguised Payload",
            report_category: "lab",
            filename: "fake.pdf",
            content_type: "application/pdf",
            size_bytes: 42,
          }),
        },
      )
    ).json()) as ReportUploadInitDTO;

    const badStored = reportRepo.reports.find((r) => r.id === badInit.report.id)!;
    reportRepo.objects.set(badStored.storage_key, Buffer.from("<svg onload=alert(1)></svg>"));

    const badConfirm = await fetch(
      `${baseUrl}/api/v1/clinics/indiranagar-general/doctor/reports/${badInit.report.id}/confirm`,
      { method: "POST", headers: { cookie: docCookie } },
    );
    expect(badConfirm.status).toBe(422);
    expect(((await badConfirm.json()) as { code: string }).code).toBe("INVALID_FILE_SIGNATURE");
    expect(reportRepo.objects.has(badStored.storage_key)).toBe(false);
    expect(
      reportRepo.securityEvents.some((e) => e.eventType === "report_magic_byte_spoof_rejected"),
    ).toBe(true);

    // 2. Valid PDF upload -> confirmed & visible read-only to patient with 60s signed download!
    const goodInit = (await (
      await fetch(
        `${baseUrl}/api/v1/clinics/indiranagar-general/doctor/encounters/${enc.id}/reports/upload-url`,
        {
          method: "POST",
          headers: { "content-type": "application/json", cookie: docCookie },
          body: JSON.stringify({
            title: "Complete Blood Count",
            report_category: "lab",
            filename: "cbc-report.pdf",
            content_type: "application/pdf",
            size_bytes: 128,
          }),
        },
      )
    ).json()) as ReportUploadInitDTO;

    const goodStored = reportRepo.reports.find((r) => r.id === goodInit.report.id)!;
    reportRepo.objects.set(goodStored.storage_key, Buffer.from("%PDF-1.7\n%Synthetic CBC PDF\n"));

    const goodConfirm = await fetch(
      `${baseUrl}/api/v1/clinics/indiranagar-general/doctor/reports/${goodInit.report.id}/confirm`,
      { method: "POST", headers: { cookie: docCookie } },
    );
    expect(goodConfirm.status).toBe(200);

    // Patient Portal lists verified report & downloads via 60s signed URL
    const patReports = (await (
      await fetch(`${baseUrl}/api/v1/portal/reports`, { headers: { cookie: patCookie } })
    ).json()) as { items: ClinicalReportDTO[] };
    expect(patReports.items.length).toBe(1);

    const patDl = await fetch(
      `${baseUrl}/api/v1/portal/reports/${goodInit.report.id}/download-url`,
      { method: "POST", headers: { cookie: patCookie } },
    );
    expect(patDl.status).toBe(200);
    expect(((await patDl.json()) as ReportDownloadUrlDTO).expires_in_seconds).toBe(60);

    // Patient attempting to upload/mutate reports is denied (403)
    const patUpload = await fetch(`${baseUrl}/api/v1/portal/reports`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: patCookie },
      body: JSON.stringify({ title: "Illegal patient upload" }),
    });
    expect(patUpload.status).toBe(403);

    // 3. Doctor soft-retracts report -> immediately hidden from patient & download returns 404!
    const retractResp = await fetch(
      `${baseUrl}/api/v1/clinics/indiranagar-general/doctor/reports/${goodInit.report.id}/retract`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: docCookie },
        body: JSON.stringify({ reason: "Uploaded wrong test file; corrected report pending." }),
      },
    );
    expect(retractResp.status).toBe(200);

    const patAfterRetract = (await (
      await fetch(`${baseUrl}/api/v1/portal/reports`, { headers: { cookie: patCookie } })
    ).json()) as { items: ClinicalReportDTO[] };
    expect(patAfterRetract.items.length).toBe(0);

    const dlAfterRetract = await fetch(
      `${baseUrl}/api/v1/portal/reports/${goodInit.report.id}/download-url`,
      { method: "POST", headers: { cookie: patCookie } },
    );
    expect(dlAfterRetract.status).toBe(404);
  });

  it("enforces strict Patient vs Doctor portal role isolation on login and portal APIs", async () => {
    const { baseUrl, auth, doctorRepo } = await startTestServer();

    // Register synthetic patient
    const patReg = await fetch(`${baseUrl}/api/v1/auth/patient/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        full_name: "Strict Portal Patient",
        email: "strict.patient@nammaarogya.example.com",
        contact_number: "+919876540001",
        permanent_address: "100 Calm Street, Bengaluru 560001",
        password: "SyntheticPassword!2026",
        preferred_locale: "en",
        dpdp_consent_accepted: true,
      }),
    });
    expect(patReg.status).toBe(201);
    const patCookie = (patReg.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

    // Seed verified doctor
    const docSignup = await auth.signUpWithEmail({
      email: "strict.doctor@nammaarogya.example.com",
      password: "DoctorPassword!2026",
      fullName: "Dr. Strict Portal",
    });
    const clinicId = randomUUID();
    doctorRepo.seedDoctor(
      {
        user_id: docSignup.user.id,
        full_name: "Dr. Strict Portal",
        registration_number: "KMC-STRICT-001",
        discipline: "medical",
        specialty: "General Medicine",
        verification_status: "verified",
      },
      [
        {
          membership_id: randomUUID(),
          clinic_id: clinicId,
          clinic_slug: "calm-clinic",
          clinic_code: "NA-CALM-01",
          clinic_name: "Calm Care Clinic",
          city: "Bengaluru",
          state: "Karnataka",
          clinic_status: "active",
          membership_status: "active",
          role_code: "doctor",
        },
      ],
    );

    // 1. Patient trying to log into Doctor portal -> 403 PORTAL_ROLE_MISMATCH + session revoked
    const patAsDoc = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "strict.patient@nammaarogya.example.com",
        password: "SyntheticPassword!2026",
        portal_role: "doctor",
      }),
    });
    expect(patAsDoc.status).toBe(403);
    const patAsDocBody = (await patAsDoc.json()) as { code: string };
    expect(patAsDocBody.code).toBe("PORTAL_ROLE_MISMATCH");
    expect(patAsDoc.headers.get("set-cookie") ?? "").toContain("Max-Age=0");

    // 2. Doctor trying to log into Patient portal -> 403 PORTAL_ROLE_MISMATCH + session revoked
    const docAsPat = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "strict.doctor@nammaarogya.example.com",
        password: "DoctorPassword!2026",
        portal_role: "patient",
      }),
    });
    expect(docAsPat.status).toBe(403);
    const docAsPatBody = (await docAsPat.json()) as { code: string };
    expect(docAsPatBody.code).toBe("PORTAL_ROLE_MISMATCH");
    expect(docAsPat.headers.get("set-cookie") ?? "").toContain("Max-Age=0");

    // 3. Matching portal logins succeed cleanly with explicit portal_role
    const patLoginOk = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "strict.patient@nammaarogya.example.com",
        password: "SyntheticPassword!2026",
        portal_role: "patient",
      }),
    });
    expect(patLoginOk.status).toBe(200);
    expect(((await patLoginOk.json()) as { portal_role: string }).portal_role).toBe("patient");

    const docLoginOk = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "strict.doctor@nammaarogya.example.com",
        password: "DoctorPassword!2026",
        portal_role: "doctor",
      }),
    });
    expect(docLoginOk.status).toBe(200);
    const docCookie = (docLoginOk.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    expect(((await docLoginOk.json()) as { portal_role: string }).portal_role).toBe("doctor");

    // 4. Authenticated doctor calling /api/v1/portal/* is rejected with 403 PORTAL_ROLE_MISMATCH
    const docHitPortal = await fetch(`${baseUrl}/api/v1/portal/profile`, {
      headers: { cookie: docCookie },
    });
    expect(docHitPortal.status).toBe(403);
    expect(((await docHitPortal.json()) as { code: string }).code).toBe("PORTAL_ROLE_MISMATCH");

    // 5. Authenticated patient calling doctor endpoints is rejected with 403 DOCTOR_NOT_VERIFIED
    const patHitDoctor = await fetch(`${baseUrl}/api/v1/auth/doctor/clinic-session/start`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: patCookie },
      body: JSON.stringify({ clinic_id: clinicId }),
    });
    expect(patHitDoctor.status).toBe(403);
    expect(((await patHitDoctor.json()) as { code: string }).code).toBe("DOCTOR_NOT_VERIFIED");
  });

  it("enforces Slice 6 Pre-PHI gates: HTTP security headers, B-AUTH-01 rate limits, and mandatory Doctor AAL2 MFA + recovery codes", async () => {
    const { baseUrl, auth, doctorRepo } = await startTestServer({ enforceDoctorMfa: true });

    // 1. Verify strict HTTP security headers on API responses
    const ready = await fetch(`${baseUrl}/api/v1/health/ready`);
    expect(ready.status).toBe(200);
    expect(ready.headers.get("strict-transport-security")).toContain("max-age=63072000");
    expect(ready.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(ready.headers.get("permissions-policy")).toContain("camera=()");
    expect(ready.headers.get("cross-origin-opener-policy")).toBe("same-origin");
    expect(ready.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(ready.headers.get("x-frame-options")).toBe("DENY");
    expect(ready.headers.get("cache-control")).toContain("no-store");

    // 2. Seed verified doctor & confirm login flags mfa_required=true and blocks clinical routes until AAL2
    const docSignup = await auth.signUpWithEmail({
      email: "dr.mfa.gate@nammaarogya.example.com",
      password: "DoctorMfaPassword!2026",
      fullName: "Dr. MFA Enforced",
    });
    const clinicId = randomUUID();
    doctorRepo.seedDoctor(
      {
        user_id: docSignup.user.id,
        full_name: "Dr. MFA Enforced",
        registration_number: "KMC-MFA-2026",
        discipline: "medical",
        specialty: "Internal Medicine",
        verification_status: "verified",
      },
      [
        {
          membership_id: randomUUID(),
          clinic_id: clinicId,
          clinic_slug: "mfa-clinic",
          clinic_code: "NA-MFA-01",
          clinic_name: "MFA Verified Clinic",
          city: "Bengaluru",
          state: "Karnataka",
          clinic_status: "active",
          membership_status: "active",
          role_code: "doctor",
        },
      ],
    );

    const loginResp = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "dr.mfa.gate@nammaarogya.example.com",
        password: "DoctorMfaPassword!2026",
        portal_role: "doctor",
      }),
    });
    expect(loginResp.status).toBe(200);
    const docCookie = (loginResp.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const loginBody = (await loginResp.json()) as {
      aal: string;
      mfa_required: boolean;
      mfa_enrollment_required: boolean;
    };
    expect(loginBody.aal).toBe("aal1");
    expect(loginBody.mfa_required).toBe(true);
    expect(loginBody.mfa_enrollment_required).toBe(true);

    // Un-elevated doctor cannot start a clinic session or access clinical routes -> 403 MFA_REQUIRED
    const blockedStart = await fetch(`${baseUrl}/api/v1/auth/doctor/clinic-session/start`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: docCookie },
      body: JSON.stringify({ clinic_id: clinicId }),
    });
    expect(blockedStart.status).toBe(403);
    expect(((await blockedStart.json()) as { code: string }).code).toBe("MFA_REQUIRED");

    const blockedWs = await fetch(`${baseUrl}/api/v1/clinics/mfa-clinic/doctor/workspace`, {
      headers: { cookie: docCookie },
    });
    expect(blockedWs.status).toBe(403);
    expect(((await blockedWs.json()) as { code: string }).code).toBe("MFA_REQUIRED");

    // 3. Doctor enrolls TOTP authenticator and verifies with live RFC 6238 code
    const enrollResp = await fetch(`${baseUrl}/api/v1/auth/mfa/enroll`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: docCookie },
      body: JSON.stringify({ friendly_name: "Doctor Phone" }),
    });
    expect(enrollResp.status).toBe(201);
    const enrolled = (await enrollResp.json()) as { factor_id: string; secret_base32: string };
    const step = Math.floor(Date.now() / 1000 / 30);
    const liveCode = computeTotpForStep(enrolled.secret_base32, step);

    const verifyResp = await fetch(`${baseUrl}/api/v1/auth/mfa/verify`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: docCookie },
      body: JSON.stringify({ factor_id: enrolled.factor_id, code: liveCode }),
    });
    expect(verifyResp.status).toBe(200);
    const verifiedBody = (await verifyResp.json()) as {
      aal: string;
      newly_enrolled: boolean;
      recovery_codes: string[];
    };
    expect(verifiedBody.aal).toBe("aal2");
    expect(verifiedBody.newly_enrolled).toBe(true);
    expect(verifiedBody.recovery_codes).toHaveLength(8);

    // Replaying the same TOTP code must be rejected with 401
    const replayResp = await fetch(`${baseUrl}/api/v1/auth/mfa/verify`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: docCookie },
      body: JSON.stringify({ factor_id: enrolled.factor_id, code: liveCode }),
    });
    expect(replayResp.status).toBe(401);

    // Now AAL2-elevated doctor can start clinic session cleanly!
    const allowedStart = await fetch(`${baseUrl}/api/v1/auth/doctor/clinic-session/start`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: docCookie },
      body: JSON.stringify({ clinic_id: clinicId }),
    });
    expect(allowedStart.status).toBe(200);

    // 4. New login session starts at AAL1 again; recovery code elevates once and burns on reuse
    const login2 = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "dr.mfa.gate@nammaarogya.example.com",
        password: "DoctorMfaPassword!2026",
        portal_role: "doctor",
      }),
    });
    const docCookie2 = (login2.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    expect(((await login2.json()) as { mfa_required: boolean }).mfa_required).toBe(true);

    const oneTimeCode = verifiedBody.recovery_codes[0]!;
    const recOk = await fetch(`${baseUrl}/api/v1/auth/mfa/verify`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: docCookie2 },
      body: JSON.stringify({ code: oneTimeCode }),
    });
    expect(recOk.status).toBe(200);
    expect(((await recOk.json()) as { remaining_recovery_codes: number }).remaining_recovery_codes).toBe(7);

    // Reusing burned recovery code fails with 401
    const recReuse = await fetch(`${baseUrl}/api/v1/auth/mfa/verify`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: docCookie2 },
      body: JSON.stringify({ code: oneTimeCode }),
    });
    expect(recReuse.status).toBe(401);

    // 5. B-AUTH-01 login brute-force rate limit returns HTTP 429 + Retry-After after 20/min
    let saw429 = false;
    for (let i = 0; i < 22; i += 1) {
      const attempt = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": "203.0.113.77",
        },
        body: JSON.stringify({
          email: "brute.force.test@nammaarogya.example.com",
          password: "WrongPassword123!",
          portal_role: "doctor",
        }),
      });
      if (attempt.status === 429) {
        expect(Number(attempt.headers.get("retry-after"))).toBeGreaterThan(0);
        saw429 = true;
        break;
      }
    }
    expect(saw429).toBe(true);
  });

  it("supports Track C (V2 Phase 1): participating clinic directory, patient self-booking with conflict protection, cancellation & doctor clinic queue", async () => {
    const { baseUrl, auth, doctorRepo } = await startTestServer();

    const pat1Reg = await fetch(`${baseUrl}/api/v1/auth/patient/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        full_name: "Booking Patient One",
        email: "book1@nammaarogya.example.com",
        contact_number: "+919876541111",
        permanent_address: "101 MG Road, Bengaluru",
        password: "SyntheticPassword!2026",
        preferred_locale: "en",
        dpdp_consent_accepted: true,
      }),
    });
    const pat1Cookie = (pat1Reg.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

    const pat2Reg = await fetch(`${baseUrl}/api/v1/auth/patient/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        full_name: "Booking Patient Two",
        email: "book2@nammaarogya.example.com",
        contact_number: "+919876542222",
        permanent_address: "102 MG Road, Bengaluru",
        password: "SyntheticPassword!2026",
        preferred_locale: "en",
        dpdp_consent_accepted: true,
      }),
    });
    const pat2Cookie = (pat2Reg.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

    const docSignup = await auth.signUpWithEmail({
      email: "dr.booking@nammaarogya.example.com",
      password: "DoctorPassword!2026",
      fullName: "Dr. Booking Queue",
    });
    const clinicId = randomUUID();
    doctorRepo.seedDoctor(
      {
        user_id: docSignup.user.id,
        full_name: "Dr. Booking Queue",
        registration_number: "KMC-BOOK-01",
        discipline: "medical",
        specialty: "Family Medicine",
        verification_status: "verified",
      },
      [
        {
          membership_id: randomUUID(),
          clinic_id: clinicId,
          clinic_slug: "malleshwaram-clinic",
          clinic_code: "NA-MAL-01",
          clinic_name: "Malleshwaram Family Clinic",
          city: "Bengaluru",
          state: "Karnataka",
          clinic_status: "active",
          membership_status: "active",
          role_code: "doctor",
        },
      ],
    );

    // 1. Patient browses participating clinics directory
    const dirResp = await fetch(`${baseUrl}/api/v1/portal/clinics`, {
      headers: { cookie: pat1Cookie },
    });
    expect(dirResp.status).toBe(200);
    const dirBody = (await dirResp.json()) as { items: DirectoryClinicDTO[] };
    expect(dirBody.items).toHaveLength(1);
    expect(dirBody.items[0]!.doctors[0]!.full_name).toBe("Dr. Booking Queue");

    // 2. Patient 1 books a future 30-min slot -> 201
    const startIso = new Date(Date.now() + 2 * 3600_000).toISOString();
    const endIso = new Date(Date.now() + 2.5 * 3600_000).toISOString();
    const book1 = await fetch(`${baseUrl}/api/v1/portal/appointments`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: pat1Cookie },
      body: JSON.stringify({
        clinic_id: clinicId,
        doctor_user_id: docSignup.user.id,
        scheduled_start_at: startIso,
        scheduled_end_at: endIso,
        visit_type: "consultation",
        notes: "Annual health check",
      }),
    });
    expect(book1.status).toBe(201);
    const appt1 = (await book1.json()) as AppointmentDTO;

    // 3. Patient 2 tries overlapping slot with same doctor -> 409 APPOINTMENT_SLOT_CONFLICT
    const conflictResp = await fetch(`${baseUrl}/api/v1/portal/appointments`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: pat2Cookie },
      body: JSON.stringify({
        clinic_id: clinicId,
        doctor_user_id: docSignup.user.id,
        scheduled_start_at: startIso,
        scheduled_end_at: endIso,
        visit_type: "consultation",
        notes: "Overlapping attempt",
      }),
    });
    expect(conflictResp.status).toBe(409);
    expect(((await conflictResp.json()) as { code: string }).code).toBe("APPOINTMENT_SLOT_CONFLICT");

    // 4. Doctor signs in, starts shift, sees patient-booked appointment in clinic queue, and marks completed
    const docLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "dr.booking@nammaarogya.example.com",
        password: "DoctorPassword!2026",
        portal_role: "doctor",
      }),
    });
    const docCookie = (docLogin.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    await fetch(`${baseUrl}/api/v1/auth/doctor/clinic-session/start`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: docCookie },
      body: JSON.stringify({ clinic_id: clinicId }),
    });

    // Doctor cannot call patient booking API -> 403 PORTAL_ROLE_MISMATCH
    const docHitBooking = await fetch(`${baseUrl}/api/v1/portal/appointments`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: docCookie },
      body: JSON.stringify({
        clinic_id: clinicId,
        doctor_user_id: docSignup.user.id,
        scheduled_start_at: startIso,
        scheduled_end_at: endIso,
        visit_type: "consultation",
        notes: "Forbidden",
      }),
    });
    expect(docHitBooking.status).toBe(403);

    const queueResp = await fetch(`${baseUrl}/api/v1/clinics/malleshwaram-clinic/doctor/appointments`, {
      headers: { cookie: docCookie },
    });
    expect(queueResp.status).toBe(200);
    const queue = (await queueResp.json()) as { items: DoctorQueueAppointmentDTO[] };
    expect(queue.items).toHaveLength(1);
    expect(queue.items[0]!.booked_by_role).toBe("patient");

    const completeResp = await fetch(
      `${baseUrl}/api/v1/clinics/malleshwaram-clinic/doctor/appointments/${appt1.id}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: docCookie },
        body: JSON.stringify({ status: "completed" }),
      },
    );
    expect(completeResp.status).toBe(200);
    expect(((await completeResp.json()) as { status: string }).status).toBe("completed");

    // 5. Patient 2 books a later slot and cancels it cleanly -> 200
    const start2 = new Date(Date.now() + 4 * 3600_000).toISOString();
    const end2 = new Date(Date.now() + 4.5 * 3600_000).toISOString();
    const book2 = await fetch(`${baseUrl}/api/v1/portal/appointments`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: pat2Cookie },
      body: JSON.stringify({
        clinic_id: clinicId,
        doctor_user_id: docSignup.user.id,
        scheduled_start_at: start2,
        scheduled_end_at: end2,
        visit_type: "follow_up",
        notes: "Follow-up",
      }),
    });
    expect(book2.status).toBe(201);
    const appt2 = (await book2.json()) as AppointmentDTO;

    const cancel2 = await fetch(`${baseUrl}/api/v1/portal/appointments/${appt2.id}/cancel`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: pat2Cookie },
      body: JSON.stringify({ reason: "Rescheduling for next week" }),
    });
    expect(cancel2.status).toBe(200);
    expect(((await cancel2.json()) as { status: string }).status).toBe("cancelled");

    // 6. Clinician-authored clinical records remain strictly read-only for patients (403)
    const patMutateRx = await fetch(`${baseUrl}/api/v1/portal/prescriptions`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: pat1Cookie },
      body: JSON.stringify({ notes: "Illegal" }),
    });
    expect(patMutateRx.status).toBe(403);
  });

  it("supports Track C Module 1: Clinic/Hospital Owner registration, license uniqueness, doctor/staff onboarding, last-owner protection & 3-way portal isolation", async () => {
    const { baseUrl } = await startTestServer();

    // 1. Register Facility Owner + licensed clinic
    const regResp = await fetch(`${baseUrl}/api/v1/auth/owner/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        owner_full_name: "Ramesh Shetty",
        email: "owner@shanticlinic.example.com",
        contact_phone: "+919845011111",
        password: "OwnerStrongPassword!2026",
        facility_name: "Shanti Care Hospital",
        facility_type: "hospital",
        license_number: "KPME-BLR-2026-9901",
        city: "Bengaluru",
        state: "Karnataka",
        address_line: "22 4th Block, Koramangala, Bengaluru",
        facility_phone: "+918025551234",
      }),
    });
    expect(regResp.status).toBe(201);
    const ownerCookie = (regResp.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const regBody = (await regResp.json()) as { facility: OwnedFacilityDTO };
    const clinicId = regBody.facility.clinic_id;

    // 2. Duplicate clinical establishment license number is rejected (409)
    const dupLicResp = await fetch(`${baseUrl}/api/v1/auth/owner/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        owner_full_name: "Another Owner",
        email: "owner2@shanticlinic.example.com",
        contact_phone: "+919845022222",
        password: "OwnerStrongPassword!2026",
        facility_name: "Duplicate License Clinic",
        facility_type: "clinic",
        license_number: "kpme-blr-2026-9901",
        city: "Bengaluru",
        state: "Karnataka",
        address_line: "45 Main Road, Bengaluru",
        facility_phone: "+918025550000",
      }),
    });
    expect(dupLicResp.status).toBe(409);
    expect(((await dupLicResp.json()) as { code: string }).code).toBe("LICENSE_ALREADY_REGISTERED");

    // 3. Owner onboards a verified doctor & a nurse cleanly from UI API
    const docOnboard = await fetch(`${baseUrl}/api/v1/owner/facilities/${clinicId}/doctors`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({
        full_name: "Dr. Kavitha Nair",
        email: "dr.kavitha@shanticlinic.example.com",
        initial_password: "DoctorStrongPassword!2026",
        registration_number: "KMC-2026-7711",
        discipline: "medical",
        specialty: "Pediatrics",
      }),
    });
    expect(docOnboard.status).toBe(201);
    const docMember = (await docOnboard.json()) as FacilityRosterMemberDTO;

    const nurseOnboard = await fetch(`${baseUrl}/api/v1/owner/facilities/${clinicId}/staff`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({
        full_name: "Suma Gowda",
        email: "nurse.suma@shanticlinic.example.com",
        initial_password: "NurseStrongPassword!2026",
        staff_role: "nurse",
        license_number: "KNC-2026-3301",
      }),
    });
    expect(nurseOnboard.status).toBe(201);

    // 4. Strict 3-way portal isolation:
    // Owner cannot access Patient Portal (/api/v1/portal/* -> 403 PORTAL_ROLE_MISMATCH)
    const ownerHitPortal = await fetch(`${baseUrl}/api/v1/portal/profile`, {
      headers: { cookie: ownerCookie },
    });
    expect(ownerHitPortal.status).toBe(403);
    expect(((await ownerHitPortal.json()) as { code: string }).code).toBe("PORTAL_ROLE_MISMATCH");

    // Owner cannot sign in through Doctor or Patient portal_role
    const ownerAsDoc = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "owner@shanticlinic.example.com",
        password: "OwnerStrongPassword!2026",
        portal_role: "doctor",
      }),
    });
    expect(ownerAsDoc.status).toBe(403);

    // Onboarded doctor signs in through Doctor portal -> 200, but CANNOT access Owner Portal!
    const docLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "dr.kavitha@shanticlinic.example.com",
        password: "DoctorStrongPassword!2026",
        portal_role: "doctor",
      }),
    });
    expect(docLogin.status).toBe(200);
    const docCookie = (docLogin.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

    const docHitOwner = await fetch(`${baseUrl}/api/v1/owner/facilities`, {
      headers: { cookie: docCookie },
    });
    expect(docHitOwner.status).toBe(403);
    expect(((await docHitOwner.json()) as { code: string }).code).toBe("OWNER_ACCOUNT_REQUIRED");

    // 5. Last-active-owner protection prevents self-suspension (409), while suspending doctor succeeds (200)
    const rosterRes = (await (
      await fetch(`${baseUrl}/api/v1/owner/facilities/${clinicId}/staff`, {
        headers: { cookie: ownerCookie },
      })
    ).json()) as { items: FacilityRosterMemberDTO[] };
    const ownerMem = rosterRes.items.find((m) => m.role_code === "clinic_owner")!;

    const selfSuspend = await fetch(
      `${baseUrl}/api/v1/owner/facilities/${clinicId}/members/${ownerMem.membership_id}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({ status: "suspended" }),
      },
    );
    expect(selfSuspend.status).toBe(409);
    expect(((await selfSuspend.json()) as { code: string }).code).toBe("LAST_ACTIVE_OWNER_REQUIRED");

    const suspendDoc = await fetch(
      `${baseUrl}/api/v1/owner/facilities/${clinicId}/members/${docMember.membership_id}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({ status: "suspended" }),
      },
    );
    expect(suspendDoc.status).toBe(200);
    expect(((await suspendDoc.json()) as { status: string }).status).toBe("suspended");
  });

  it("supports Track C Module 2: Nurse Portal care task queue, append-only vitals & strict 4-way portal isolation", async () => {
    const { baseUrl } = await startTestServer();

    // 1. Register patient, facility owner, doctor, and nurse
    const patReg = await fetch(`${baseUrl}/api/v1/auth/patient/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        full_name: "Vitals Patient",
        email: "vitals.pat@nammaarogya.example.com",
        contact_number: "+919845099991",
        permanent_address: "10 Jayanagar, Bengaluru",
        password: "SyntheticPassword!2026",
        preferred_locale: "en",
        dpdp_consent_accepted: true,
      }),
    });
    const patCookie = (patReg.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const patProfile = ((await patReg.json()) as { patient: PatientProfileDTO }).patient;

    const ownerReg = await fetch(`${baseUrl}/api/v1/auth/owner/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        owner_full_name: "Lakshmi Rao",
        email: "owner.nurse@nammaarogya.example.com",
        contact_phone: "+919845099992",
        password: "OwnerStrongPassword!2026",
        facility_name: "Jayanagar Care Center",
        facility_type: "clinic",
        license_number: "KPME-BLR-2026-4402",
        city: "Bengaluru",
        state: "Karnataka",
        address_line: "12 4th Block, Jayanagar",
        facility_phone: "+918026661111",
      }),
    });
    const ownerCookie = (ownerReg.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const facility = ((await ownerReg.json()) as { facility: OwnedFacilityDTO }).facility;

    await fetch(`${baseUrl}/api/v1/owner/facilities/${facility.clinic_id}/doctors`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({
        full_name: "Dr. Mahesh Hegde",
        email: "dr.mahesh@nammaarogya.example.com",
        initial_password: "DoctorStrongPassword!2026",
        registration_number: "KMC-2026-8802",
        discipline: "medical",
        specialty: "General Medicine",
      }),
    });
    await fetch(`${baseUrl}/api/v1/owner/facilities/${facility.clinic_id}/staff`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({
        full_name: "Priya Nursing",
        email: "nurse.priya@nammaarogya.example.com",
        initial_password: "NurseStrongPassword!2026",
        staff_role: "nurse",
        license_number: "KNC-2026-5501",
      }),
    });

    // 2. Doctor signs in, starts shift, and assigns urgent vitals care task
    const docLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "dr.mahesh@nammaarogya.example.com",
        password: "DoctorStrongPassword!2026",
        portal_role: "doctor",
      }),
    });
    const docCookie = (docLogin.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    await fetch(`${baseUrl}/api/v1/auth/doctor/clinic-session/start`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: docCookie },
      body: JSON.stringify({ clinic_id: facility.clinic_id }),
    });

    const assignResp = await fetch(
      `${baseUrl}/api/v1/clinics/${facility.slug}/doctor/patients/${patProfile.patient_id}/nurse-tasks`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: docCookie },
        body: JSON.stringify({
          title: "Pre-consult BP & SpO2 check",
          task_type: "vitals",
          priority: "urgent",
          instructions: "Record seated BP and pulse oximetry",
        }),
      },
    );
    expect(assignResp.status).toBe(201);
    const task = (await assignResp.json()) as NurseCareTaskDTO;

    // 3. Nurse signs in through Nurse portal -> 200, sees task, records vitals & completes task
    const nurseLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "nurse.priya@nammaarogya.example.com",
        password: "NurseStrongPassword!2026",
        portal_role: "nurse",
      }),
    });
    expect(nurseLogin.status).toBe(200);
    const nurseCookie = (nurseLogin.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

    const wsResp = await fetch(`${baseUrl}/api/v1/nurse/workspace`, {
      headers: { cookie: nurseCookie },
    });
    expect(wsResp.status).toBe(200);
    const ws = (await wsResp.json()) as NurseWorkspaceDTO;
    expect(ws.tasks).toHaveLength(1);
    expect(ws.tasks[0]!.priority).toBe("urgent");

    const vitalsResp = await fetch(`${baseUrl}/api/v1/nurse/vitals`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: nurseCookie },
      body: JSON.stringify({
        clinic_id: facility.clinic_id,
        namma_arogya_id: patProfile.namma_arogya_id,
        task_id: task.id,
        bp_systolic: 122,
        bp_diastolic: 78,
        pulse_bpm: 74,
        temperature_c: 36.8,
        spo2_percent: 99,
        weight_kg: 63.5,
        observation_note: "Patient seated and comfortable.",
      }),
    });
    expect(vitalsResp.status).toBe(201);

    const completeResp = await fetch(`${baseUrl}/api/v1/nurse/tasks/${task.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: nurseCookie },
      body: JSON.stringify({
        status: "completed",
        completion_notes: "Vitals logged prior to doctor consult.",
      }),
    });
    expect(completeResp.status).toBe(200);
    expect(((await completeResp.json()) as NurseCareTaskDTO).status).toBe("completed");

    // 4. Doctor reads nurse-recorded vitals & completed task on patient chart
    const docObs = (await (
      await fetch(
        `${baseUrl}/api/v1/clinics/${facility.slug}/doctor/patients/${patProfile.patient_id}/nurse-observations`,
        { headers: { cookie: docCookie } },
      )
    ).json()) as { tasks: NurseCareTaskDTO[]; vitals: PatientVitalsObservationDTO[] };
    expect(docObs.vitals).toHaveLength(1);
    expect(docObs.vitals[0]!.bp_systolic).toBe(122);
    expect(docObs.tasks[0]!.status).toBe("completed");

    // 5. Strict 4-way isolation: Nurse blocked from Patient, Doctor, and Owner portals; Patient blocked from Nurse portal
    expect((await fetch(`${baseUrl}/api/v1/portal/profile`, { headers: { cookie: nurseCookie } })).status).toBe(403);
    expect((await fetch(`${baseUrl}/api/v1/owner/facilities`, { headers: { cookie: nurseCookie } })).status).toBe(403);
    expect((await fetch(`${baseUrl}/api/v1/clinics/${facility.slug}/doctor/workspace`, { headers: { cookie: nurseCookie } })).status).toBe(403);
    expect((await fetch(`${baseUrl}/api/v1/nurse/workspace`, { headers: { cookie: patCookie } })).status).toBe(403);
    expect((await fetch(`${baseUrl}/api/v1/nurse/workspace`, { headers: { cookie: docCookie } })).status).toBe(403);
  });

  it("supports Track C Module 3: Pharmacy Portal finalized-Rx verification, private-note exclusion, audited dispensing & strict 5-way isolation", async () => {
    const { baseUrl } = await startTestServer();

    // 1. Register patient, owner, doctor, nurse, and pharmacist
    const patReg = await fetch(`${baseUrl}/api/v1/auth/patient/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        full_name: "Pharmacy Patient",
        email: "pharm.pat@nammaarogya.example.com",
        contact_number: "+919845077771",
        permanent_address: "42 Indiranagar 100ft Rd, Bengaluru",
        password: "SyntheticPassword!2026",
        preferred_locale: "en",
        dpdp_consent_accepted: true,
      }),
    });
    const patCookie = (patReg.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const patProfile = ((await patReg.json()) as { patient: PatientProfileDTO }).patient;

    const ownerReg = await fetch(`${baseUrl}/api/v1/auth/owner/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        owner_full_name: "Suresh Bhat",
        email: "owner.pharm@nammaarogya.example.com",
        contact_phone: "+919845077772",
        password: "OwnerStrongPassword!2026",
        facility_name: "Indiranagar Health & Pharmacy",
        facility_type: "clinic",
        license_number: "KPME-BLR-2026-9903",
        city: "Bengaluru",
        state: "Karnataka",
        address_line: "88 CMH Road, Indiranagar",
        facility_phone: "+918025251234",
      }),
    });
    const ownerCookie = (ownerReg.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const facility = ((await ownerReg.json()) as { facility: OwnedFacilityDTO }).facility;

    await fetch(`${baseUrl}/api/v1/owner/facilities/${facility.clinic_id}/doctors`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({
        full_name: "Dr. Kavya Menon",
        email: "dr.kavya@nammaarogya.example.com",
        initial_password: "DoctorStrongPassword!2026",
        registration_number: "KMC-2026-9903",
        discipline: "medical",
        specialty: "Internal Medicine",
      }),
    });
    await fetch(`${baseUrl}/api/v1/owner/facilities/${facility.clinic_id}/staff`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({
        full_name: "Ramesh Pharmacist",
        email: "pharm.ramesh@nammaarogya.example.com",
        initial_password: "PharmStrongPassword!2026",
        staff_role: "pharmacist",
        license_number: "KSPC-2026-7712",
      }),
    });

    // 2. Doctor logs in, starts shift, creates 1 finalized Rx (with sensitive private note) + 1 draft Rx
    const docLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "dr.kavya@nammaarogya.example.com",
        password: "DoctorStrongPassword!2026",
        portal_role: "doctor",
      }),
    });
    const docCookie = (docLogin.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    await fetch(`${baseUrl}/api/v1/auth/doctor/clinic-session/start`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: docCookie },
      body: JSON.stringify({ clinic_id: facility.clinic_id }),
    });
    await fetch(`${baseUrl}/api/v1/clinics/${facility.slug}/doctor/patients/lookup`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: docCookie },
      body: JSON.stringify({ namma_arogya_id: patProfile.namma_arogya_id }),
    });

    const encFinalResp = await fetch(
      `${baseUrl}/api/v1/clinics/${facility.slug}/doctor/patients/${patProfile.patient_id}/encounters`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: docCookie },
        body: JSON.stringify({
          discipline: "medical",
          chief_complaint: "Persistent fever — confidential clinical context",
          examination_analysis: "Sensitive differential diagnosis details",
          private_clinical_notes: "STRICTLY_PRIVATE_DOCTOR_NOTE_NEVER_EXPOSE_TO_PHARMACY",
          finalize_immediately: false,
        }),
      },
    );
    const encFinal = (await encFinalResp.json()) as EncounterDTO;
    const rxFinalResp = await fetch(
      `${baseUrl}/api/v1/clinics/${facility.slug}/doctor/encounters/${encFinal.id}/prescriptions`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: docCookie },
        body: JSON.stringify({
          notes: "Take after food with water.",
          items: [
            {
              medicine_name: "Paracetamol 500mg",
              dosage: "1 tablet",
              frequency: "Twice daily",
              duration: "3 days",
              instructions: "After meals",
            },
          ],
        }),
      },
    );
    const rxFinal = (await rxFinalResp.json()) as PrescriptionDTO;
    await fetch(`${baseUrl}/api/v1/clinics/${facility.slug}/doctor/encounters/${encFinal.id}/finalize`, {
      method: "POST",
      headers: { cookie: docCookie },
    });

    const encDraftResp = await fetch(
      `${baseUrl}/api/v1/clinics/${facility.slug}/doctor/patients/${patProfile.patient_id}/encounters`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: docCookie },
        body: JSON.stringify({
          discipline: "medical",
          chief_complaint: "Unfinished draft visit",
          examination_analysis: "",
          finalize_immediately: false,
        }),
      },
    );
    const encDraft = (await encDraftResp.json()) as EncounterDTO;
    const rxDraftResp = await fetch(
      `${baseUrl}/api/v1/clinics/${facility.slug}/doctor/encounters/${encDraft.id}/prescriptions`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: docCookie },
        body: JSON.stringify({
          notes: "Draft only",
          items: [
            {
              medicine_name: "Amoxicillin 250mg",
              dosage: "1 capsule",
              frequency: "TID",
              duration: "5 days",
              instructions: "",
            },
          ],
        }),
      },
    );
    const rxDraft = (await rxDraftResp.json()) as PrescriptionDTO;

    // 3. Pharmacist signs in via pharmacist portal -> 200
    const pharmLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "pharm.ramesh@nammaarogya.example.com",
        password: "PharmStrongPassword!2026",
        portal_role: "pharmacist",
      }),
    });
    expect(pharmLogin.status).toBe(200);
    const pharmCookie = (pharmLogin.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

    // 4. Pharmacist looks up finalized prescriptions -> sees ONLY finalized Rx, ZERO private notes/history/PII
    const lookupResp = await fetch(`${baseUrl}/api/v1/pharmacy/lookup`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: pharmCookie },
      body: JSON.stringify({
        clinic_id: facility.clinic_id,
        namma_arogya_id: patProfile.namma_arogya_id,
      }),
    });
    expect(lookupResp.status).toBe(200);
    const lookupRaw = await lookupResp.text();
    expect(lookupRaw).not.toContain("STRICTLY_PRIVATE_DOCTOR_NOTE_NEVER_EXPOSE_TO_PHARMACY");
    expect(lookupRaw).not.toContain("Sensitive differential diagnosis details");
    expect(lookupRaw).not.toContain("42 Indiranagar 100ft Rd");
    expect(lookupRaw).not.toContain("+919845077771");
    expect(lookupRaw).not.toContain("Amoxicillin 250mg");

    const lookupData = JSON.parse(lookupRaw) as PharmacyPatientLookupDTO;
    expect(lookupData.prescriptions).toHaveLength(1);
    expect(lookupData.prescriptions[0]!.id).toBe(rxFinal.id);

    // 5. Draft prescription CANNOT be dispensed -> 409 PRESCRIPTION_NOT_FINALIZED
    const draftDispense = await fetch(
      `${baseUrl}/api/v1/pharmacy/prescriptions/${rxDraft.id}/dispense`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: pharmCookie },
        body: JSON.stringify({
          clinic_id: facility.clinic_id,
          dispense_status: "dispensed",
          dispensed_items_summary: "Attempted draft dispense",
          batch_reference: "",
          pharmacist_notes: "",
        }),
      },
    );
    expect(draftDispense.status).toBe(409);

    // 6. Finalized prescription dispense succeeds -> 201 and appears on both Pharmacy workspace & Patient Portal!
    const dispenseResp = await fetch(
      `${baseUrl}/api/v1/pharmacy/prescriptions/${rxFinal.id}/dispense`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: pharmCookie },
        body: JSON.stringify({
          clinic_id: facility.clinic_id,
          dispense_status: "dispensed",
          dispensed_items_summary: "Paracetamol 500mg — 6 tablets dispensed",
          batch_reference: "BTH-2026-PCM01",
          pharmacist_notes: "Counseled to take after meals.",
        }),
      },
    );
    expect(dispenseResp.status).toBe(201);
    const dispenseLog = (await dispenseResp.json()) as PrescriptionDispenseLogDTO;
    expect(dispenseLog.dispense_status).toBe("dispensed");
    expect(dispenseLog.batch_reference).toBe("BTH-2026-PCM01");

    const pharmWs = (await (
      await fetch(`${baseUrl}/api/v1/pharmacy/workspace`, { headers: { cookie: pharmCookie } })
    ).json()) as PharmacyWorkspaceDTO;
    expect(pharmWs.recent_dispenses).toHaveLength(1);

    const patRecords = (await (
      await fetch(`${baseUrl}/api/v1/portal/records`, { headers: { cookie: patCookie } })
    ).json()) as { prescriptions: Array<PrescriptionDTO & { dispense_logs?: PrescriptionDispenseLogDTO[] }> };
    expect(patRecords.prescriptions[0]!.dispense_logs).toHaveLength(1);
    expect(patRecords.prescriptions[0]!.dispense_logs![0]!.batch_reference).toBe("BTH-2026-PCM01");

    // 7. Strict 5-way portal isolation
    expect((await fetch(`${baseUrl}/api/v1/portal/profile`, { headers: { cookie: pharmCookie } })).status).toBe(403);
    expect((await fetch(`${baseUrl}/api/v1/owner/facilities`, { headers: { cookie: pharmCookie } })).status).toBe(403);
    expect((await fetch(`${baseUrl}/api/v1/nurse/workspace`, { headers: { cookie: pharmCookie } })).status).toBe(403);
    expect((await fetch(`${baseUrl}/api/v1/clinics/${facility.slug}/doctor/workspace`, { headers: { cookie: pharmCookie } })).status).toBe(403);
    expect((await fetch(`${baseUrl}/api/v1/pharmacy/workspace`, { headers: { cookie: patCookie } })).status).toBe(403);
    expect((await fetch(`${baseUrl}/api/v1/pharmacy/workspace`, { headers: { cookie: docCookie } })).status).toBe(403);
    expect((await fetch(`${baseUrl}/api/v1/pharmacy/workspace`, { headers: { cookie: ownerCookie } })).status).toBe(403);

    // Cross-portal login rejection: pharmacist attempting patient login -> 403 PORTAL_ROLE_MISMATCH
    const crossLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "pharm.ramesh@nammaarogya.example.com",
        password: "PharmStrongPassword!2026",
        portal_role: "patient",
      }),
    });
    expect(crossLogin.status).toBe(403);
  });

  it("supports Track C Module 4: Reception Portal zero-PHI lookup, walk-in tokens, scheduled check-in, no-show & strict 6-way isolation", async () => {
    const { baseUrl } = await startTestServer();

    // 1. Register patient, Clinic A owner, doctor, receptionist A, and Clinic B owner + appointment
    const patReg = await fetch(`${baseUrl}/api/v1/auth/patient/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        full_name: "Reception Patient",
        email: "rec.pat@nammaarogya.example.com",
        contact_number: "+919845088881",
        permanent_address: "19 Jayanagar 4th Block, Bengaluru",
        password: "SyntheticPassword!2026",
        preferred_locale: "en",
        dpdp_consent_accepted: true,
      }),
    });
    const patCookie = (patReg.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const patProfile = ((await patReg.json()) as { patient: PatientProfileDTO }).patient;

    const ownerAReg = await fetch(`${baseUrl}/api/v1/auth/owner/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        owner_full_name: "Clinic A Owner",
        email: "ownerA.rec@nammaarogya.example.com",
        contact_phone: "+919845088882",
        password: "OwnerStrongPassword!2026",
        facility_name: "Jayanagar Multi Clinic",
        facility_type: "clinic",
        license_number: "KPME-BLR-2026-9904",
        city: "Bengaluru",
        state: "Karnataka",
        address_line: "100 11th Main, Jayanagar",
        facility_phone: "+918026641234",
      }),
    });
    const ownerACookie = (ownerAReg.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const clinicA = ((await ownerAReg.json()) as { facility: OwnedFacilityDTO }).facility;

    const docResp = await fetch(`${baseUrl}/api/v1/owner/facilities/${clinicA.clinic_id}/doctors`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerACookie },
      body: JSON.stringify({
        full_name: "Dr. Arvind Kulkarni",
        email: "dr.arvind@nammaarogya.example.com",
        initial_password: "DoctorStrongPassword!2026",
        registration_number: "KMC-2026-9904",
        discipline: "medical",
        specialty: "General Medicine",
      }),
    });
    const docMember = (await docResp.json()) as { user_id: string };

    await fetch(`${baseUrl}/api/v1/owner/facilities/${clinicA.clinic_id}/staff`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerACookie },
      body: JSON.stringify({
        full_name: "Neha Reception",
        email: "rec.neha@nammaarogya.example.com",
        initial_password: "ReceptionStrongPassword!2026",
        staff_role: "receptionist",
        license_number: "DESK-BLR-04",
      }),
    });

    const ownerBReg = await fetch(`${baseUrl}/api/v1/auth/owner/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        owner_full_name: "Clinic B Owner",
        email: "ownerB.rec@nammaarogya.example.com",
        contact_phone: "+919845088883",
        password: "OwnerStrongPassword!2026",
        facility_name: "Malleshwaram Dental Care",
        facility_type: "dental_clinic",
        license_number: "KPME-BLR-2026-9905",
        city: "Bengaluru",
        state: "Karnataka",
        address_line: "8th Cross, Malleshwaram",
        facility_phone: "+918023341234",
      }),
    });
    const ownerBCookie = (ownerBReg.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const clinicB = ((await ownerBReg.json()) as { facility: OwnedFacilityDTO }).facility;
    const docBResp = await fetch(`${baseUrl}/api/v1/owner/facilities/${clinicB.clinic_id}/doctors`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerBCookie },
      body: JSON.stringify({
        full_name: "Dr. B Clinic",
        email: "dr.clinicb@nammaarogya.example.com",
        initial_password: "DoctorStrongPassword!2026",
        registration_number: "KSDC-2026-9905",
        discipline: "dental",
        specialty: "Endodontics",
      }),
    });
    const docBMember = (await docBResp.json()) as { user_id: string };

    // 2. Receptionist signs in via receptionist portal -> 200
    const recLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "rec.neha@nammaarogya.example.com",
        password: "ReceptionStrongPassword!2026",
        portal_role: "receptionist",
      }),
    });
    expect(recLogin.status).toBe(200);
    const recCookie = (recLogin.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

    // 3. Zero-PHI Patient lookup returns only desk identity (no contact_number, address, email, or clinical info)
    const lookupResp = await fetch(`${baseUrl}/api/v1/reception/patients/lookup`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: recCookie },
      body: JSON.stringify({
        clinic_id: clinicA.clinic_id,
        namma_arogya_id: patProfile.namma_arogya_id,
      }),
    });
    expect(lookupResp.status).toBe(200);
    const lookupRaw = await lookupResp.text();
    expect(lookupRaw).not.toContain("+919845088881");
    expect(lookupRaw).not.toContain("19 Jayanagar 4th Block");
    expect(lookupRaw).not.toContain("rec.pat@nammaarogya.example.com");
    const lookupObj = JSON.parse(lookupRaw) as ReceptionPatientLookupDTO;
    expect(lookupObj.full_name).toBe("Reception Patient");

    // 4. Walk-in immediate check-in issues Q-001; double-booking exact overlapping slot returns 409
    const walkInStart = new Date(Date.now() + 60_000).toISOString();
    const walkInEnd = new Date(Date.now() + 31 * 60_000).toISOString();
    const walkInResp = await fetch(`${baseUrl}/api/v1/reception/appointments`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: recCookie },
      body: JSON.stringify({
        clinic_id: clinicA.clinic_id,
        namma_arogya_id: patProfile.namma_arogya_id,
        doctor_user_id: docMember.user_id,
        scheduled_start_at: walkInStart,
        scheduled_end_at: walkInEnd,
        visit_type: "consultation",
        notes: "Walk-in patient",
        check_in_immediately: true,
      }),
    });
    expect(walkInResp.status).toBe(201);
    const walkIn = (await walkInResp.json()) as ReceptionQueueAppointmentDTO;
    expect(walkIn.status).toBe("checked_in");
    expect(walkIn.queue_token).toBe("Q-001");

    const conflictResp = await fetch(`${baseUrl}/api/v1/reception/appointments`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: recCookie },
      body: JSON.stringify({
        clinic_id: clinicA.clinic_id,
        namma_arogya_id: patProfile.namma_arogya_id,
        doctor_user_id: docMember.user_id,
        scheduled_start_at: walkInStart,
        scheduled_end_at: walkInEnd,
        visit_type: "consultation",
        notes: "Duplicate slot",
        check_in_immediately: false,
      }),
    });
    expect(conflictResp.status).toBe(409);

    // 5. Patient books Clinic A future slot -> Receptionist checks in -> Q-002; third slot -> marked no_show -> cannot re-check-in (409)
    const futureStart1 = new Date(Date.now() + 2 * 3600_000).toISOString();
    const futureEnd1 = new Date(Date.now() + 2.5 * 3600_000).toISOString();
    const patBook1 = (await (
      await fetch(`${baseUrl}/api/v1/portal/appointments`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: patCookie },
        body: JSON.stringify({
          clinic_id: clinicA.clinic_id,
          doctor_user_id: docMember.user_id,
          scheduled_start_at: futureStart1,
          scheduled_end_at: futureEnd1,
          visit_type: "follow_up",
          notes: "Follow up visit",
        }),
      })
    ).json()) as AppointmentDTO;

    const checkinResp = await fetch(
      `${baseUrl}/api/v1/reception/appointments/${patBook1.id}/check-in`,
      { method: "POST", headers: { cookie: recCookie } },
    );
    expect(checkinResp.status).toBe(200);
    const checkedInAppt = (await checkinResp.json()) as ReceptionQueueAppointmentDTO;
    expect(checkedInAppt.status).toBe("checked_in");
    expect(checkedInAppt.queue_token).toBe("Q-002");

    const futureStart2 = new Date(Date.now() + 4 * 3600_000).toISOString();
    const futureEnd2 = new Date(Date.now() + 4.5 * 3600_000).toISOString();
    const patBook2 = (await (
      await fetch(`${baseUrl}/api/v1/portal/appointments`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: patCookie },
        body: JSON.stringify({
          clinic_id: clinicA.clinic_id,
          doctor_user_id: docMember.user_id,
          scheduled_start_at: futureStart2,
          scheduled_end_at: futureEnd2,
          visit_type: "review",
          notes: "",
        }),
      })
    ).json()) as AppointmentDTO;

    const noShowResp = await fetch(`${baseUrl}/api/v1/reception/appointments/${patBook2.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: recCookie },
      body: JSON.stringify({ status: "no_show", reason: "Did not arrive within window" }),
    });
    expect(noShowResp.status).toBe(200);
    expect(((await noShowResp.json()) as ReceptionQueueAppointmentDTO).status).toBe("no_show");

    const reCheckinResp = await fetch(
      `${baseUrl}/api/v1/reception/appointments/${patBook2.id}/check-in`,
      { method: "POST", headers: { cookie: recCookie } },
    );
    expect(reCheckinResp.status).toBe(409);

    // 6. Cross-clinic isolation: Clinic B appointment cannot be checked in by Clinic A receptionist -> 403
    const clinicBBook = (await (
      await fetch(`${baseUrl}/api/v1/portal/appointments`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: patCookie },
        body: JSON.stringify({
          clinic_id: clinicB.clinic_id,
          doctor_user_id: docBMember.user_id,
          scheduled_start_at: futureStart2,
          scheduled_end_at: futureEnd2,
          visit_type: "dental_procedure",
          notes: "",
        }),
      })
    ).json()) as AppointmentDTO;
    expect(
      (
        await fetch(`${baseUrl}/api/v1/reception/appointments/${clinicBBook.id}/check-in`, {
          method: "POST",
          headers: { cookie: recCookie },
        })
      ).status,
    ).toBe(403);

    // 7. Strict 6-way portal isolation & cross-portal login denial
    expect((await fetch(`${baseUrl}/api/v1/portal/profile`, { headers: { cookie: recCookie } })).status).toBe(403);
    expect((await fetch(`${baseUrl}/api/v1/owner/facilities`, { headers: { cookie: recCookie } })).status).toBe(403);
    expect((await fetch(`${baseUrl}/api/v1/nurse/workspace`, { headers: { cookie: recCookie } })).status).toBe(403);
    expect((await fetch(`${baseUrl}/api/v1/pharmacy/workspace`, { headers: { cookie: recCookie } })).status).toBe(403);
    expect((await fetch(`${baseUrl}/api/v1/clinics/${clinicA.slug}/doctor/workspace`, { headers: { cookie: recCookie } })).status).toBe(403);
    expect((await fetch(`${baseUrl}/api/v1/reception/workspace`, { headers: { cookie: patCookie } })).status).toBe(403);

    const crossLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "rec.neha@nammaarogya.example.com",
        password: "ReceptionStrongPassword!2026",
        portal_role: "patient",
      }),
    });
    expect(crossLogin.status).toBe(403);
  });

  it("supports Track C Module 5: Lab Portal diagnostic orders, sample collection, magic-byte S3 verification, cross-clinic block & strict 7-way isolation", async () => {
    const { baseUrl, reportRepo } = await startTestServer();

    // 1. Register Patient, Clinic A Owner + Doctor + Lab Tech, and Clinic B Owner + Lab Tech
    const patReg = await fetch(`${baseUrl}/api/v1/auth/patient/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        full_name: "Lab Test Patient",
        email: "lab.pat@nammaarogya.example.com",
        contact_number: "+919845099991",
        permanent_address: "55 Koramangala 4th Block, Bengaluru",
        password: "SyntheticPassword!2026",
        preferred_locale: "en",
        dpdp_consent_accepted: true,
      }),
    });
    const patCookie = (patReg.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const patProfile = ((await patReg.json()) as { patient: PatientProfileDTO }).patient;

    const ownerAReg = await fetch(`${baseUrl}/api/v1/auth/owner/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        owner_full_name: "Clinic A Lab Owner",
        email: "ownerA.lab@nammaarogya.example.com",
        contact_phone: "+919845099992",
        password: "OwnerStrongPassword!2026",
        facility_name: "Koramangala Diagnostics Clinic",
        facility_type: "clinic",
        license_number: "KPME-BLR-2026-9906",
        city: "Bengaluru",
        state: "Karnataka",
        address_line: "80 Feet Rd, Koramangala",
        facility_phone: "+918025531234",
      }),
    });
    const ownerACookie = (ownerAReg.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const clinicA = ((await ownerAReg.json()) as { facility: OwnedFacilityDTO }).facility;

    await fetch(`${baseUrl}/api/v1/owner/facilities/${clinicA.clinic_id}/doctors`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerACookie },
      body: JSON.stringify({
        full_name: "Dr. Sneha Rao",
        email: "dr.sneha@nammaarogya.example.com",
        initial_password: "DoctorStrongPassword!2026",
        registration_number: "KMC-2026-9906",
        discipline: "medical",
        specialty: "Internal Medicine",
      }),
    });

    await fetch(`${baseUrl}/api/v1/owner/facilities/${clinicA.clinic_id}/staff`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerACookie },
      body: JSON.stringify({
        full_name: "Kiran Lab Tech",
        email: "lab.kiran@nammaarogya.example.com",
        initial_password: "LabStrongPassword!2026",
        staff_role: "lab_technician",
        license_number: "MLT-KA-2026-101",
      }),
    });

    const ownerBReg = await fetch(`${baseUrl}/api/v1/auth/owner/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        owner_full_name: "Clinic B Lab Owner",
        email: "ownerB.lab@nammaarogya.example.com",
        contact_phone: "+919845099993",
        password: "OwnerStrongPassword!2026",
        facility_name: "HSR Other Lab",
        facility_type: "diagnostic_center",
        license_number: "KPME-BLR-2026-9907",
        city: "Bengaluru",
        state: "Karnataka",
        address_line: "27th Main, HSR",
        facility_phone: "+918025591234",
      }),
    });
    const ownerBCookie = (ownerBReg.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const clinicB = ((await ownerBReg.json()) as { facility: OwnedFacilityDTO }).facility;
    await fetch(`${baseUrl}/api/v1/owner/facilities/${clinicB.clinic_id}/staff`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerBCookie },
      body: JSON.stringify({
        full_name: "Other Clinic Tech",
        email: "lab.other@nammaarogya.example.com",
        initial_password: "LabStrongPassword!2026",
        staff_role: "lab_technician",
        license_number: "MLT-KA-2026-202",
      }),
    });

    // 2. Doctor logs in, creates finalized encounter, and orders urgent CBC panel
    const docLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "dr.sneha@nammaarogya.example.com",
        password: "DoctorStrongPassword!2026",
        portal_role: "doctor",
      }),
    });
    const docCookie = (docLogin.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    await fetch(`${baseUrl}/api/v1/auth/doctor/clinic-session/start`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: docCookie },
      body: JSON.stringify({ clinic_id: clinicA.clinic_id }),
    });
    await fetch(`${baseUrl}/api/v1/clinics/${clinicA.slug}/doctor/patients/lookup`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: docCookie },
      body: JSON.stringify({ namma_arogya_id: patProfile.namma_arogya_id }),
    });
    const encResp = await fetch(
      `${baseUrl}/api/v1/clinics/${clinicA.slug}/doctor/patients/${patProfile.patient_id}/encounters`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: docCookie },
        body: JSON.stringify({
          discipline: "medical",
          chief_complaint: "Persistent fatigue",
          examination_analysis: "Order CBC & Ferritin",
          private_clinical_notes: "SECRET_DOCTOR_LAB_NOTE",
          finalize_immediately: true,
        }),
      },
    );
    const enc = (await encResp.json()) as EncounterDTO;

    const orderResp = await fetch(
      `${baseUrl}/api/v1/clinics/${clinicA.slug}/doctor/patients/${patProfile.patient_id}/lab-orders`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: docCookie },
        body: JSON.stringify({
          encounter_id: enc.id,
          test_name: "Complete Blood Count (CBC)",
          order_category: "lab",
          priority: "urgent",
          specimen_or_instructions: "EDTA whole blood",
        }),
      },
    );
    expect(orderResp.status).toBe(201);
    const order = (await orderResp.json()) as LabDiagnosticOrderDTO;
    expect(order.status).toBe("ordered");

    // 3. Lab Tech logs in via lab_technician portal -> 200, sees Clinic A order ONLY (zero private doctor notes)
    const labLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "lab.kiran@nammaarogya.example.com",
        password: "LabStrongPassword!2026",
        portal_role: "lab_technician",
      }),
    });
    expect(labLogin.status).toBe(200);
    const labCookie = (labLogin.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

    const wsRaw = await (
      await fetch(`${baseUrl}/api/v1/lab/workspace`, { headers: { cookie: labCookie } })
    ).text();
    expect(wsRaw).not.toContain("SECRET_DOCTOR_LAB_NOTE");
    expect(wsRaw).not.toContain("55 Koramangala 4th Block");
    expect(wsRaw).not.toContain("+919845099991");
    const ws = JSON.parse(wsRaw) as LabWorkspaceDTO;
    expect(ws.orders).toHaveLength(1);

    // Clinic B lab tech cannot update Clinic A order -> 403 CLINIC_ACCESS_DENIED
    const otherLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "lab.other@nammaarogya.example.com",
        password: "LabStrongPassword!2026",
        portal_role: "lab_technician",
      }),
    });
    const otherCookie = (otherLogin.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    expect(
      (
        await fetch(`${baseUrl}/api/v1/lab/orders/${order.id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json", cookie: otherCookie },
          body: JSON.stringify({ status: "sample_collected", technician_notes: "" }),
        })
      ).status,
    ).toBe(403);

    // 4. Lab Tech marks sample_collected -> 200
    const collectResp = await fetch(`${baseUrl}/api/v1/lab/orders/${order.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: labCookie },
      body: JSON.stringify({
        status: "sample_collected",
        technician_notes: "EDTA tube collected cleanly",
      }),
    });
    expect(collectResp.status).toBe(200);
    expect(((await collectResp.json()) as LabDiagnosticOrderDTO).status).toBe("sample_collected");

    // 5. Spoofed SVG disguised as PDF rejected with 422 INVALID_FILE_SIGNATURE & deleted
    const spoofInit = (await (
      await fetch(`${baseUrl}/api/v1/lab/orders/${order.id}/report/upload-url`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: labCookie },
        body: JSON.stringify({
          title: "Spoofed CBC",
          filename: "cbc.pdf",
          content_type: "application/pdf",
          size_bytes: 32,
        }),
      })
    ).json()) as LabOrderReportUploadInitDTO;
    const spoofRepRow = reportRepo.reports.find((r) => r.id === spoofInit.report_id)!;
    reportRepo.objects.set(spoofRepRow.storage_key, Buffer.from("<svg onload=alert(1)/>"));

    const spoofConfirm = await fetch(
      `${baseUrl}/api/v1/lab/orders/${order.id}/report/${spoofInit.report_id}/confirm`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: labCookie },
        body: JSON.stringify({ technician_notes: "Attempted spoof" }),
      },
    );
    expect(spoofConfirm.status).toBe(422);
    expect(reportRepo.objects.has(spoofRepRow.storage_key)).toBe(false);

    // 6. Valid %PDF-1.4 report verifies cleanly, completes order, and appears on Patient Portal!
    const validInit = (await (
      await fetch(`${baseUrl}/api/v1/lab/orders/${order.id}/report/upload-url`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: labCookie },
        body: JSON.stringify({
          title: "CBC & Ferritin Lab Report",
          filename: "cbc-report.pdf",
          content_type: "application/pdf",
          size_bytes: 24,
        }),
      })
    ).json()) as LabOrderReportUploadInitDTO;
    const validRepRow = reportRepo.reports.find((r) => r.id === validInit.report_id)!;
    reportRepo.objects.set(validRepRow.storage_key, Buffer.from("%PDF-1.4\n%ValidLabPDF\n"));

    const validConfirm = await fetch(
      `${baseUrl}/api/v1/lab/orders/${order.id}/report/${validInit.report_id}/confirm`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: labCookie },
        body: JSON.stringify({ technician_notes: "Verified CBC values uploaded" }),
      },
    );
    expect(validConfirm.status).toBe(200);
    const outcome = (await validConfirm.json()) as LabOrderReportConfirmOutcomeDTO;
    expect(outcome.order.status).toBe("completed");
    expect(outcome.order.report_id).toBe(validInit.report_id);
    expect(outcome.report.magic_bytes_verified).toBe(true);

    const patRecords = (await (
      await fetch(`${baseUrl}/api/v1/portal/records`, { headers: { cookie: patCookie } })
    ).json()) as { reports?: Array<{ id: string; title: string }> };
    expect(patRecords.reports?.some((r) => r.id === validInit.report_id)).toBe(true);

    // 7. Strict 7-way portal isolation & cross-portal login denial
    expect((await fetch(`${baseUrl}/api/v1/portal/profile`, { headers: { cookie: labCookie } })).status).toBe(403);
    expect((await fetch(`${baseUrl}/api/v1/owner/facilities`, { headers: { cookie: labCookie } })).status).toBe(403);
    expect((await fetch(`${baseUrl}/api/v1/nurse/workspace`, { headers: { cookie: labCookie } })).status).toBe(403);
    expect((await fetch(`${baseUrl}/api/v1/pharmacy/workspace`, { headers: { cookie: labCookie } })).status).toBe(403);
    expect((await fetch(`${baseUrl}/api/v1/reception/workspace`, { headers: { cookie: labCookie } })).status).toBe(403);
    expect((await fetch(`${baseUrl}/api/v1/clinics/${clinicA.slug}/doctor/workspace`, { headers: { cookie: labCookie } })).status).toBe(403);
    expect((await fetch(`${baseUrl}/api/v1/lab/workspace`, { headers: { cookie: patCookie } })).status).toBe(403);

    const crossLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "lab.kiran@nammaarogya.example.com",
        password: "LabStrongPassword!2026",
        portal_role: "patient",
      }),
    });
    expect(crossLogin.status).toBe(403);
  });

  it("supports Track C Module 6: Clinic Billing GST integer-paise totals, UPI settlement, Owner revenue ledger, audited voiding & patient read-only receipts", async () => {
    const { baseUrl } = await startTestServer();

    // 1. Register patient, Clinic A owner + receptionist, Clinic B owner + receptionist
    const patReg = await fetch(`${baseUrl}/api/v1/auth/patient/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        full_name: "Billing Patient",
        email: "bill.pat@nammaarogya.example.com",
        contact_number: "+919845012345",
        permanent_address: "12 MG Road, Bengaluru",
        password: "SyntheticPassword!2026",
        preferred_locale: "en",
        dpdp_consent_accepted: true,
      }),
    });
    const patCookie = (patReg.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const patProfile = ((await patReg.json()) as { patient: PatientProfileDTO }).patient;

    const ownerAReg = await fetch(`${baseUrl}/api/v1/auth/owner/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        owner_full_name: "Billing Clinic Owner",
        email: "ownerA.bill@nammaarogya.example.com",
        contact_phone: "+919845012346",
        password: "OwnerStrongPassword!2026",
        facility_name: "Whitefield Clinic & Labs",
        facility_type: "clinic",
        license_number: "KPME-BLR-2026-9910",
        city: "Bengaluru",
        state: "Karnataka",
        address_line: "ITPL Main Road, Whitefield",
        facility_phone: "+918028451234",
      }),
    });
    const ownerACookie = (ownerAReg.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const clinicA = ((await ownerAReg.json()) as { facility: OwnedFacilityDTO }).facility;

    await fetch(`${baseUrl}/api/v1/owner/facilities/${clinicA.clinic_id}/staff`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerACookie },
      body: JSON.stringify({
        full_name: "Asha Billing Desk",
        email: "recA.bill@nammaarogya.example.com",
        initial_password: "ReceptionStrongPassword!2026",
        staff_role: "receptionist",
      }),
    });

    const ownerBReg = await fetch(`${baseUrl}/api/v1/auth/owner/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        owner_full_name: "Other Clinic Owner",
        email: "ownerB.bill@nammaarogya.example.com",
        contact_phone: "+919845012347",
        password: "OwnerStrongPassword!2026",
        facility_name: "Other Billing Clinic",
        facility_type: "clinic",
        license_number: "KPME-BLR-2026-9911",
        city: "Bengaluru",
        state: "Karnataka",
        address_line: "Sarjapur Road",
        facility_phone: "+918028459999",
      }),
    });
    const ownerBCookie = (ownerBReg.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const clinicB = ((await ownerBReg.json()) as { facility: OwnedFacilityDTO }).facility;
    await fetch(`${baseUrl}/api/v1/owner/facilities/${clinicB.clinic_id}/staff`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerBCookie },
      body: JSON.stringify({
        full_name: "Other Desk",
        email: "recB.bill@nammaarogya.example.com",
        initial_password: "ReceptionStrongPassword!2026",
        staff_role: "receptionist",
      }),
    });

    const recALogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "recA.bill@nammaarogya.example.com",
        password: "ReceptionStrongPassword!2026",
        portal_role: "receptionist",
      }),
    });
    const recACookie = (recALogin.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

    const recBLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "recB.bill@nammaarogya.example.com",
        password: "ReceptionStrongPassword!2026",
        portal_role: "receptionist",
      }),
    });
    const recBCookie = (recBLogin.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

    // 2. Issue unpaid itemized bill: Consultation 500 INR (0% GST) + Lab 1000 INR (18% GST = 180 INR) - 80 INR discount => 1600 INR (160000 paise)
    const billResp = await fetch(`${baseUrl}/api/v1/reception/bills`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: recACookie },
      body: JSON.stringify({
        clinic_id: clinicA.clinic_id,
        namma_arogya_id: patProfile.namma_arogya_id,
        items: [
          {
            description: "Specialist Consultation",
            category: "consultation",
            quantity: 1,
            unit_price_paise: 50000,
            gst_rate_bps: 0,
          },
          {
            description: "Thyroid Panel Blood Test",
            category: "lab",
            quantity: 1,
            unit_price_paise: 100000,
            gst_rate_bps: 1800,
          },
        ],
        discount_paise: 8000,
        mark_paid_immediately: false,
        payment_reference: "",
        notes: "Collect at discharge desk",
      }),
    });
    expect(billResp.status).toBe(201);
    const createdBill = (await billResp.json()) as ClinicBillDTO;
    expect(createdBill.subtotal_paise).toBe(150000);
    expect(createdBill.tax_paise).toBe(18000);
    expect(createdBill.discount_paise).toBe(8000);
    expect(createdBill.total_paise).toBe(160000);
    expect(createdBill.payment_status).toBe("unpaid");

    // 3. Patient views read-only receipt -> 200; Patient mutation -> 403 PATIENT_BILLING_READ_ONLY
    const patBillsResp = await fetch(`${baseUrl}/api/v1/portal/bills`, {
      headers: { cookie: patCookie },
    });
    expect(patBillsResp.status).toBe(200);
    const patBills = (await patBillsResp.json()) as { items: ClinicBillDTO[]; billing_read_only: boolean };
    expect(patBills.billing_read_only).toBe(true);
    expect(patBills.items).toHaveLength(1);
    expect(
      (
        await fetch(`${baseUrl}/api/v1/portal/bills`, {
          method: "POST",
          headers: { "content-type": "application/json", cookie: patCookie },
          body: JSON.stringify({}),
        })
      ).status,
    ).toBe(403);

    // 4. Cross-clinic isolation: Clinic B receptionist cannot pay Clinic A bill -> 403
    expect(
      (
        await fetch(`${baseUrl}/api/v1/reception/bills/${createdBill.id}/pay`, {
          method: "POST",
          headers: { "content-type": "application/json", cookie: recBCookie },
          body: JSON.stringify({ payment_method: "cash", payment_reference: "" }),
        })
      ).status,
    ).toBe(403);

    // 5. Clinic A receptionist settles bill via UPI -> 200 paid, Owner sees exact collected revenue & GST
    const payResp = await fetch(`${baseUrl}/api/v1/reception/bills/${createdBill.id}/pay`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: recACookie },
      body: JSON.stringify({ payment_method: "upi", payment_reference: "UPI-2026-8812" }),
    });
    expect(payResp.status).toBe(200);
    expect(((await payResp.json()) as ClinicBillDTO).payment_status).toBe("paid");

    const ownerRevResp = await fetch(
      `${baseUrl}/api/v1/owner/facilities/${clinicA.clinic_id}/bills`,
      { headers: { cookie: ownerACookie } },
    );
    expect(ownerRevResp.status).toBe(200);
    const ownerRev = (await ownerRevResp.json()) as {
      bills: ClinicBillDTO[];
      summary: ClinicRevenueSummaryDTO;
    };
    expect(ownerRev.summary.collected_paise).toBe(160000);
    expect(ownerRev.summary.tax_collected_paise).toBe(18000);

    // 6. Voiding bill requires reason and blocks any further settlement (409 BILL_NOT_PAYABLE)
    const voidResp = await fetch(`${baseUrl}/api/v1/reception/bills/${createdBill.id}/void`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: recACookie },
      body: JSON.stringify({ reason: "Duplicate invoice issued in error" }),
    });
    expect(voidResp.status).toBe(200);
    expect(((await voidResp.json()) as ClinicBillDTO).payment_status).toBe("void");

    const repayResp = await fetch(`${baseUrl}/api/v1/reception/bills/${createdBill.id}/pay`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: recACookie },
      body: JSON.stringify({ payment_method: "cash", payment_reference: "" }),
    });
    expect(repayResp.status).toBe(409);

    // 7. Clinic B owner cannot read Clinic A billing ledger -> 403
    expect(
      (
        await fetch(`${baseUrl}/api/v1/owner/facilities/${clinicA.clinic_id}/bills`, {
          headers: { cookie: ownerBCookie },
        })
      ).status,
    ).toBe(403);
  });

  it("supports standalone Chemist registration (Store Address, License, GSTIN) and External Lab Technician registration", async () => {
    const { baseUrl } = await startTestServer();

    // 1. Chemist invalid GSTIN -> 422 VALIDATION_ERROR
    const badChemist = await fetch(`${baseUrl}/api/v1/auth/pharmacy/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        full_name: "Kiran Chemist",
        email: "bad.chemist@example.org",
        contact_phone: "+919845011111",
        password: "ChemistPass#2026",
        store_name: "Namma Medicals",
        store_address: "42 12th Main Indiranagar Bengaluru 560038",
        license_number: "KA-DL-2026-901",
        gstin_number: "INVALID-GSTIN",
      }),
    });
    expect(badChemist.status).toBe(422);

    // 2. Chemist valid self-registration -> 201 + workspace shows store GSTIN, address & license
    const regChemist = await fetch(`${baseUrl}/api/v1/auth/pharmacy/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        full_name: "Kiran Chemist",
        email: "kiran.chemist@example.org",
        contact_phone: "+919845011111",
        password: "ChemistPass#2026",
        store_name: "Namma Janatha Medicals",
        store_address: "42 12th Main Indiranagar Bengaluru 560038",
        license_number: "KA-DL-2026-901",
        gstin_number: "29abcde1234f1z5",
      }),
    });
    expect(regChemist.status).toBe(201);
    const chemistBody = (await regChemist.json()) as {
      portal_role: string;
      store: { gstin_number: string; address_line: string; license_number: string };
    };
    expect(chemistBody.portal_role).toBe("pharmacist");
    expect(chemistBody.store.gstin_number).toBe("29ABCDE1234F1Z5");
    expect(chemistBody.store.address_line).toContain("Indiranagar");

    const chemistCookie = (regChemist.headers.get("set-cookie") ?? "").split(";")[0]!;
    const pharmWs = await fetch(`${baseUrl}/api/v1/pharmacy/workspace`, {
      headers: { cookie: chemistCookie },
    });
    expect(pharmWs.status).toBe(200);
    const pharmWsBody = (await pharmWs.json()) as PharmacyWorkspaceDTO;
    expect(pharmWsBody.clinics[0]?.gstin_number).toBe("29ABCDE1234F1Z5");

    // 3. Duplicate GSTIN rejected -> 409
    const dupGstin = await fetch(`${baseUrl}/api/v1/auth/pharmacy/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        full_name: "Other Chemist",
        email: "other.chemist@example.org",
        contact_phone: "+919845022222",
        password: "ChemistPass#2026",
        store_name: "Second Store",
        store_address: "100 Feet Road Bengaluru 560038",
        license_number: "KA-DL-2026-902",
        gstin_number: "29ABCDE1234F1Z5",
      }),
    });
    expect(dupGstin.status).toBe(409);

    // 4. External Lab Technician without lab_address when is_external_lab=true -> 422
    const badLab = await fetch(`${baseUrl}/api/v1/auth/lab/register`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": "198.51.100.44",
      },
      body: JSON.stringify({
        full_name: "Meera Lab Tech",
        email: "bad.lab@example.org",
        contact_phone: "+919845033333",
        password: "LabTechPass#2026",
        lab_name: "Namma Precision Diagnostics",
        license_number: "NABL-MC-2026-4410",
        is_external_lab: true,
        lab_address: "",
      }),
    });
    expect(badLab.status).toBe(422);

    // 5. External Lab Technician valid registration -> 201 + workspace accessible
    const regLab = await fetch(`${baseUrl}/api/v1/auth/lab/register`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": "198.51.100.45",
      },
      body: JSON.stringify({
        full_name: "Meera Lab Tech",
        email: "meera.lab@example.org",
        contact_phone: "+919845033333",
        password: "LabTechPass#2026",
        lab_name: "Namma Precision Diagnostics",
        license_number: "NABL-MC-2026-4410",
        is_external_lab: true,
        lab_address: "88 MG Road 2nd Floor Bengaluru 560001",
      }),
    });
    expect(regLab.status).toBe(201);
    const labBody = (await regLab.json()) as {
      portal_role: string;
      lab: { is_external_facility: boolean; address_line: string; license_number: string };
    };
    expect(labBody.portal_role).toBe("lab_technician");
    expect(labBody.lab.is_external_facility).toBe(true);
    expect(labBody.lab.license_number).toBe("NABL-MC-2026-4410");

    const labCookie = (regLab.headers.get("set-cookie") ?? "").split(";")[0]!;
    const labWs = await fetch(`${baseUrl}/api/v1/lab/workspace`, {
      headers: { cookie: labCookie },
    });
    expect(labWs.status).toBe(200);
    const labWsBody = (await labWs.json()) as LabWorkspaceDTO;
    expect(labWsBody.clinics[0]?.address_line).toContain("MG Road");

    // 6. Duplicate Lab license -> 409
    const dupLab = await fetch(`${baseUrl}/api/v1/auth/lab/register`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": "198.51.100.46",
      },
      body: JSON.stringify({
        full_name: "Another Tech",
        email: "another.lab@example.org",
        contact_phone: "+919845044444",
        password: "LabTechPass#2026",
        lab_name: "Duplicate License Lab",
        license_number: "NABL-MC-2026-4410",
        is_external_lab: true,
        lab_address: "10 Church Street Bengaluru 560001",
      }),
    });
    expect(dupLab.status).toBe(409);
  });

  it("supports authenticated account profile updates and magic-byte verified avatar upload/fetch/delete", async () => {
    const { baseUrl } = await startTestServer();

    // 1. Unauthenticated requests rejected with 401
    expect((await fetch(`${baseUrl}/api/v1/profile/me`)).status).toBe(401);
    expect((await fetch(`${baseUrl}/api/v1/profile/avatar`)).status).toBe(401);

    // Register a Chemist so we have an authenticated cookie session
    const reg = await fetch(`${baseUrl}/api/v1/auth/pharmacy/register`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": "198.51.100.71",
      },
      body: JSON.stringify({
        full_name: "Asha Chemist",
        email: "asha.avatar@example.org",
        contact_phone: "+919845099999",
        password: "ChemistPass#2026",
        store_name: "Asha Medicals",
        store_address: "12 Residency Road Bengaluru 560025",
        license_number: "KA-DL-2026-777",
        gstin_number: "29ASHAE1234F1Z9",
      }),
    });
    expect(reg.status).toBe(201);
    const cookie = (reg.headers.get("set-cookie") ?? "").split(";")[0]!;

    // 2. Spoofed SVG disguised as image/png rejected with 422 INVALID_IMAGE_SIGNATURE
    const svgSpoofBase64 = Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>").toString("base64");
    const spoofResp = await fetch(`${baseUrl}/api/v1/profile/avatar`, {
      method: "PUT",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ mime_type: "image/png", image_base64: svgSpoofBase64 }),
    });
    expect(spoofResp.status).toBe(422);

    // 3. Valid PNG magic-byte image accepted (200) & persisted
    const validPngBase64 = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    ]).toString("base64");
    const putAvatar = await fetch(`${baseUrl}/api/v1/profile/avatar`, {
      method: "PUT",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ mime_type: "image/png", image_base64: validPngBase64 }),
    });
    expect(putAvatar.status).toBe(200);
    const avatarBody = (await putAvatar.json()) as { has_avatar: boolean; mime_type: string; avatar_data_url: string };
    expect(avatarBody.has_avatar).toBe(true);
    expect(avatarBody.mime_type).toBe("image/png");
    expect(avatarBody.avatar_data_url.startsWith("data:image/png;base64,")).toBe(true);

    // 4. PATCH /api/v1/profile/me updates display name & phone and reflects avatar
    const patchMe = await fetch(`${baseUrl}/api/v1/profile/me`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ full_name: "Asha R. Chemist", contact_phone: "+919845088888" }),
    });
    expect(patchMe.status).toBe(200);
    const meBody = (await patchMe.json()) as { full_name: string; contact_phone: string; avatar_data_url: string };
    expect(meBody.full_name).toBe("Asha R. Chemist");
    expect(meBody.contact_phone).toBe("+919845088888");
    expect(meBody.avatar_data_url).toBe(avatarBody.avatar_data_url);

    // 5. DELETE /api/v1/profile/avatar clears photo cleanly
    const delAvatar = await fetch(`${baseUrl}/api/v1/profile/avatar`, {
      method: "DELETE",
      headers: { cookie },
    });
    expect(delAvatar.status).toBe(200);
    const delBody = (await delAvatar.json()) as { has_avatar: boolean; avatar_data_url: string | null };
    expect(delBody.has_avatar).toBe(false);
    expect(delBody.avatar_data_url).toBeNull();
  });
});
