import http from "node:http";
import type { AddressInfo } from "node:net";
import { randomInt, randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";

import type { AuthGateway, AuthUserIdentity } from "./amplifyAuth.js";
import { createApiRequestHandler } from "./app.js";
import type { ClinicalRepository } from "./clinicalRepository.js";
import {
  ConsentFamilyPortalError,
  type ConsentFamilyRepository,
  type DoctorConsentOtpRequestResultDTO,
  type EmergencyOverrideLogDTO,
  type EmergencyUrgency,
  type FamilyRelationship,
  type PatientConsentOtpPatientDTO,
  type PatientFamilyLinkDTO,
  type UserNotificationDTO,
} from "./consentFamilyRepository.js";
import type { DoctorRepository } from "./doctorRepository.js";
import {
  FinancialsPortalError,
  computePharmacyBillTotals,
  type ClinicExpenseDTO,
  type ExpenseCategory,
  type FinancialsRepository,
  type OwnerFinancialAnalyticsDTO,
  type PaymentMethod,
  type PharmacyBillDTO,
  type PharmacyBillItemInput,
  type StaffPayrollDTO,
} from "./financialsRepository.js";
import type { LongitudinalRepository } from "./longitudinalRepository.js";
import {
  ManagerPortalError,
  type BedStatus,
  type BedType,
  type ClinicBedDTO,
  type EscalationSeverity,
  type LiveClinicActivityDTO,
  type ManagerClinicMembershipDTO,
  type ManagerOperationalReportDTO,
  type ManagerProfileDTO,
  type ManagerRepository,
  type ManagerStaffSummaryDTO,
  type ManagerWorkspaceDTO,
  type NurseHandoverDTO,
  type NurseTaskEscalationDTO,
  type PatientAdmissionDTO,
  type ShiftLabel,
  type ShiftStatus,
  type StaffShiftDTO,
} from "./managerRepository.js";
import type { NurseRepository } from "./nurseRepository.js";
import type { OwnerRepository } from "./ownerRepository.js";
import { normalizeNammaArogyaPatientId, generateNammaArogyaPatientId } from "./patientId.js";
import {
  PharmacyInventoryError,
  type PharmacyInventoryItemDTO,
  type PharmacyInventoryRepository,
  type PrescriptionSubstitutionDTO,
} from "./pharmacyInventoryRepository.js";
import type { PharmacyRepository } from "./pharmacyRepository.js";
import {
  PlatformPortalError,
  type DoctorRxTemplateDTO,
  type PatientReferralDTO,
  type PlatformAdminProfileDTO,
  type PlatformRepository,
  type PlatformSecurityEventDTO,
  type PlatformVerificationDecision,
  type PlatformVerificationEntityType,
  type PlatformWorkspaceDTO,
  type ReferralStatus,
  type ReferralUrgency,
  type RxTemplateItemDTO,
  type VerificationQueueItemDTO,
} from "./platformRepository.js";
import { FixedWindowRateLimiter } from "./rateLimit.js";
import {
  InsurancePortalError,
  type ClearanceStatus,
  type ConditionResolutionDTO,
  type ConditionResolutionStatus,
  type DoctorPatientInsuranceStatusDTO,
  type InsuranceClearanceCertificateDTO,
  type InsurancePlanDTO,
  type InsuranceRepository,
  type InsurerProfileDTO,
  type InsurerWorkspaceDTO,
  type PatientInsurancePolicyDTO,
  type PatientInsuranceReadinessDTO,
  type UnderwritingDecision,
  type UnderwritingRequestDTO,
  type UnresolvedConditionDTO,
} from "./insuranceRepository.js";
import type { ReportRepository } from "./reportRepository.js";
import type { PatientProfileDTO, PatientRepository } from "./repository.js";

const servers: http.Server[] = [];

class FakeV3AuthGateway implements AuthGateway {
  users = new Map<string, AuthUserIdentity & { password: string }>();
  sessions = new Map<string, string>();

  seedUser(id: string, email: string, name: string, password = "StrongPassword#123") {
    this.users.set(email.toLowerCase(), { id, email: email.toLowerCase(), name, emailVerified: true, password });
  }

  async signUpWithEmail(input: { email: string; password: string; fullName: string }) {
    const id = randomUUID();
    const email = input.email.toLowerCase();
    this.users.set(email, { id, email, name: input.fullName, emailVerified: true, password: input.password });
    const tok = randomUUID();
    this.sessions.set(tok, email);
    return {
      user: { id, email, name: input.fullName, emailVerified: true },
      setCookieHeader: `amplifygen3.session_token=${tok}; Path=/; HttpOnly; SameSite=Lax`,
      sessionActive: true,
    };
  }

  async signInWithEmail(input: { email: string; password: string }) {
    const rec = this.users.get(input.email.toLowerCase());
    if (!rec || rec.password !== input.password) {
      throw new Error("Invalid credentials");
    }
    const tok = randomUUID();
    this.sessions.set(tok, rec.email);
    return {
      user: { id: rec.id, email: rec.email, name: rec.name, emailVerified: true },
      setCookieHeader: `amplifygen3.session_token=${tok}; Path=/; HttpOnly; SameSite=Lax`,
    };
  }

  async getAuthenticatedUser(cookieHeader: string) {
    const m = cookieHeader.match(/amplifygen3\.session_token=([^;\s]+)/);
    const email = m?.[1] ? this.sessions.get(m[1]) : undefined;
    if (!email) return null;
    const rec = this.users.get(email);
    return rec ? { id: rec.id, email: rec.email, name: rec.name, emailVerified: true } : null;
  }

  async signOutSession(cookieHeader: string) {
    const m = cookieHeader.match(/amplifygen3\.session_token=([^;\s]+)/);
    if (m?.[1]) this.sessions.delete(m[1]);
    return ["amplifygen3.session_token=; Path=/; Max-Age=0"];
  }

  async revokeAllUserSessions(userId: string) {
    for (const [tok, email] of this.sessions.entries()) {
      if (this.users.get(email)?.id === userId) this.sessions.delete(tok);
    }
    return ["amplifygen3.session_token=; Path=/; Max-Age=0"];
  }
  async deleteUserBestEffort() {}
  async requestPasswordReset() {}
  async resetPassword() {}
  async updateUserName() {}
  async provisionVerifiedUser(input: { email: string; password: string; fullName: string }) {
    const id = randomUUID();
    this.seedUser(id, input.email, input.fullName, input.password);
    return { user: { id, email: input.email.toLowerCase(), name: input.fullName, emailVerified: true }, created: true };
  }
}

class InMemoryV3PatientRepo implements PatientRepository {
  byUser = new Map<string, PatientProfileDTO>();
  byId = new Map<string, PatientProfileDTO>();

  seed(userId: string, email: string, fullName: string): PatientProfileDTO {
    const id = randomUUID();
    const naId = generateNammaArogyaPatientId();
    const dto: PatientProfileDTO = {
      patient_id: id,
      user_id: userId,
      namma_arogya_id: naId,
      full_name: fullName,
      email,
      contact_number: "+919876543210",
      permanent_address: "Indiranagar, Bengaluru",
      preferred_locale: "en",
      blood_group: null,
      emergency_contact_name: null,
      emergency_contact_phone: null,
      known_allergies_summary: null,
      status: "active",
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      clinical_records_read_only: true,
      consents: [],
    };
    this.byUser.set(userId, dto);
    this.byId.set(id, dto);
    return dto;
  }

  async createRegisteredPatient(p: Parameters<PatientRepository["createRegisteredPatient"]>[0]) {
    return this.seed(p.userId, p.email, p.fullName);
  }
  async getPatientProfile(p: { userId: string }) {
    return this.byUser.get(p.userId) ?? null;
  }
  async updatePatientProfile(p: Parameters<PatientRepository["updatePatientProfile"]>[0]) {
    const existing = this.byUser.get(p.userId);
    if (!existing) return null;
    const updated: PatientProfileDTO = {
      ...existing,
      full_name: p.fullName ?? existing.full_name,
      contact_number: p.contactNumber ?? existing.contact_number,
      permanent_address: p.permanentAddress ?? existing.permanent_address,
      preferred_locale: p.preferredLocale ?? existing.preferred_locale,
      blood_group: p.bloodGroup !== undefined ? p.bloodGroup : existing.blood_group,
      emergency_contact_name:
        p.emergencyContactName !== undefined ? p.emergencyContactName : existing.emergency_contact_name,
      emergency_contact_phone:
        p.emergencyContactPhone !== undefined ? p.emergencyContactPhone : existing.emergency_contact_phone,
      known_allergies_summary:
        p.knownAllergiesSummary !== undefined ? p.knownAllergiesSummary : existing.known_allergies_summary,
      updated_at: new Date().toISOString(),
    };
    this.byUser.set(p.userId, updated);
    this.byId.set(updated.patient_id, updated);
    return updated;
  }
  async checkReady() {
    return true;
  }
}

class InMemoryConsentFamilyRepo implements ConsentFamilyRepository {
  links: PatientFamilyLinkDTO[] = [];
  otps: Array<
    PatientConsentOtpPatientDTO & { patient_id: string }
  > = [];
  overrides: EmergencyOverrideLogDTO[] = [];
  notifications: UserNotificationDTO[] = [];
  securityEvents: PlatformSecurityEventDTO[] = [];

  constructor(private readonly patientRepo: InMemoryV3PatientRepo) {}

  async listFamilyLinks(userId: string) {
    const p = this.patientRepo.byUser.get(userId);
    if (!p) return [];
    return this.links.filter((l) => l.primary_patient_id === p.patient_id);
  }

  async createFamilyLink(params: Parameters<ConsentFamilyRepository["createFamilyLink"]>[0]) {
    const pri = this.patientRepo.byUser.get(params.userId);
    if (!pri) throw new ConsentFamilyPortalError(404, "PATIENT_NOT_FOUND", "Not found", "Missing primary patient.");
    const norm = normalizeNammaArogyaPatientId(params.dependentNammaArogyaId);
    const dep = [...this.patientRepo.byId.values()].find((x) => x.namma_arogya_id === norm);
    if (!dep) throw new ConsentFamilyPortalError(404, "PATIENT_NOT_FOUND", "Not found", "Dependent not found.");
    if (dep.patient_id === pri.patient_id) {
      throw new ConsentFamilyPortalError(422, "SELF_FAMILY_LINK_FORBIDDEN", "Invalid", "Cannot self-link.");
    }
    const link: PatientFamilyLinkDTO = {
      id: randomUUID(),
      primary_patient_id: pri.patient_id,
      dependent_patient_id: dep.patient_id,
      dependent_namma_arogya_id: dep.namma_arogya_id,
      dependent_full_name: dep.full_name,
      relationship: params.relationship as FamilyRelationship,
      can_view_records: params.canViewRecords,
      can_approve_emergency: params.canApproveEmergency,
      status: "active",
      created_at: new Date().toISOString(),
      revoked_at: null,
    };
    this.links.push(link);
    return link;
  }

  async revokeFamilyLink(params: { userId: string; linkId: string }) {
    const pri = this.patientRepo.byUser.get(params.userId);
    const idx = this.links.findIndex(
      (l) => l.id === params.linkId && l.primary_patient_id === pri?.patient_id && l.status === "active",
    );
    if (idx === -1) throw new ConsentFamilyPortalError(404, "FAMILY_LINK_NOT_FOUND", "Not found", "Link not found.");
    const updated: PatientFamilyLinkDTO = {
      ...this.links[idx]!,
      status: "revoked",
      revoked_at: new Date().toISOString(),
    };
    this.links[idx] = updated;
    return updated;
  }

  async requestWriteConsentOtp(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
    purpose: string;
  }): Promise<DoctorConsentOtpRequestResultDTO> {
    const pat = this.patientRepo.byId.get(params.patientId);
    if (!pat) throw new ConsentFamilyPortalError(404, "PATIENT_NOT_FOUND", "Not found", "Patient not found.");
    const code = String(randomInt(100000, 999999));
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    const id = randomUUID();
    this.otps.unshift({
      id,
      patient_id: pat.patient_id,
      clinic_id: params.clinicId,
      clinic_name: "Indiranagar Clinic",
      doctor_user_id: params.doctorUserId,
      doctor_name: "Dr. Meera Nair",
      otp_code_preview: code,
      purpose: params.purpose,
      status: "pending",
      expires_at: expiresAt,
      verified_at: null,
      session_expires_at: null,
      created_at: new Date().toISOString(),
    });
    this.notifications.unshift({
      id: randomUUID(),
      recipient_user_id: pat.user_id,
      category: "consent_otp",
      title: "Consultation Edit OTP Requested",
      message: "Doctor requested consultation OTP.",
      reference_type: "patient_write_consent_otp",
      reference_id: id,
      is_read: false,
      read_at: null,
      created_at: new Date().toISOString(),
    });
    return {
      otp_request_id: id,
      patient_id: pat.patient_id,
      clinic_id: params.clinicId,
      purpose: params.purpose,
      status: "pending",
      expires_at: expiresAt,
    };
  }

  async listPatientPendingOtps(userId: string) {
    const p = this.patientRepo.byUser.get(userId);
    if (!p) return [];
    return this.otps.filter((o) => o.patient_id === p.patient_id);
  }

  async verifyWriteConsentOtp(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
    otpCode: string;
  }) {
    const idx = this.otps.findIndex(
      (o) =>
        o.patient_id === params.patientId &&
        o.clinic_id === params.clinicId &&
        o.doctor_user_id === params.doctorUserId &&
        o.status === "pending",
    );
    const otp = idx >= 0 ? this.otps[idx]! : null;
    if (!otp || otp.otp_code_preview !== params.otpCode) {
      throw new ConsentFamilyPortalError(403, "INVALID_WRITE_CONSENT_OTP", "Invalid OTP", "OTP mismatch.");
    }
    const sessionExp = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    this.otps[idx] = {
      ...otp,
      status: "verified",
      verified_at: new Date().toISOString(),
      session_expires_at: sessionExp,
    };
    return { verified: true as const, session_expires_at: sessionExp };
  }

  async hasActiveWriteConsentSession(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
  }) {
    const now = Date.now();
    const hasOtp = this.otps.some(
      (o) =>
        o.patient_id === params.patientId &&
        o.clinic_id === params.clinicId &&
        o.doctor_user_id === params.doctorUserId &&
        o.status === "verified" &&
        o.session_expires_at &&
        new Date(o.session_expires_at).getTime() > now,
    );
    const hasOverride = this.overrides.some(
      (e) =>
        e.patient_id === params.patientId &&
        e.clinic_id === params.clinicId &&
        e.doctor_user_id === params.doctorUserId &&
        new Date(e.session_expires_at).getTime() > now,
    );
    return hasOtp || hasOverride;
  }

  async createEmergencyOverride(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
    clinicalUrgency: EmergencyUrgency;
    overrideReason: string;
  }) {
    const pat = this.patientRepo.byId.get(params.patientId);
    if (!pat) throw new ConsentFamilyPortalError(404, "PATIENT_NOT_FOUND", "Not found", "Patient not found.");
    const item: EmergencyOverrideLogDTO = {
      id: randomUUID(),
      patient_id: pat.patient_id,
      clinic_id: params.clinicId,
      clinic_name: "Indiranagar Clinic",
      doctor_user_id: params.doctorUserId,
      doctor_name: "Dr. Meera Nair",
      clinical_urgency: params.clinicalUrgency,
      override_reason: params.overrideReason,
      session_expires_at: new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString(),
      created_at: new Date().toISOString(),
    };
    this.overrides.unshift(item);
    this.securityEvents.unshift({
      id: randomUUID(),
      occurred_at: item.created_at,
      event_type: "emergency_override_invoked",
      severity: "high",
      clinic_id: params.clinicId,
      resolved_at: null,
    });
    this.notifications.unshift({
      id: randomUUID(),
      recipient_user_id: pat.user_id,
      category: "emergency_override",
      title: "Emergency Access Override Recorded",
      message: "Emergency override activated.",
      reference_type: "emergency_override_log",
      reference_id: item.id,
      is_read: false,
      read_at: null,
      created_at: item.created_at,
    });
    return item;
  }

  async listEmergencyOverridesForPatient(userId: string) {
    const p = this.patientRepo.byUser.get(userId);
    return p ? this.overrides.filter((o) => o.patient_id === p.patient_id) : [];
  }

  async listNotifications(userId: string) {
    return this.notifications.filter((n) => n.recipient_user_id === userId);
  }

  async markNotificationRead(params: { userId: string; notificationId: string }) {
    const idx = this.notifications.findIndex(
      (n) => n.id === params.notificationId && n.recipient_user_id === params.userId,
    );
    if (idx === -1) throw new ConsentFamilyPortalError(404, "NOTIFICATION_NOT_FOUND", "Not found", "Missing.");
    const upd: UserNotificationDTO = {
      ...this.notifications[idx]!,
      is_read: true,
      read_at: new Date().toISOString(),
    };
    this.notifications[idx] = upd;
    return upd;
  }
}

class InMemoryManagerRepo implements ManagerRepository {
  managers = new Map<string, ManagerProfileDTO>();
  managerClinics = new Map<string, ManagerClinicMembershipDTO[]>();
  staffRoster = new Map<string, ManagerStaffSummaryDTO[]>();
  shifts: StaffShiftDTO[] = [];
  beds: ClinicBedDTO[] = [];
  admissions: PatientAdmissionDTO[] = [];
  handovers: NurseHandoverDTO[] = [];
  escalations: NurseTaskEscalationDTO[] = [];
  nurseTaskIds = new Set<string>();

  constructor(private readonly patientRepo: InMemoryV3PatientRepo) {}

  async getManagerContext(userId: string) {
    return {
      profile: this.managers.get(userId) ?? null,
      clinics: this.managerClinics.get(userId) ?? [],
    };
  }

  async getManagerWorkspace(userId: string, clinicId?: string): Promise<ManagerWorkspaceDTO> {
    const ctx = await this.getManagerContext(userId);
    if (!ctx.profile || ctx.clinics.length === 0) {
      throw new ManagerPortalError(403, "MANAGER_FORBIDDEN", "Forbidden", "Manager access denied.");
    }
    const selected = clinicId ?? ctx.clinics[0]!.clinic_id;
    return {
      manager: ctx.profile,
      clinics: ctx.clinics,
      selected_clinic_id: selected,
      live_activity: await this.getLiveClinicActivity({ managerUserId: userId, clinicId: selected }),
    };
  }

  async listClinicStaff(params: { managerUserId: string; clinicId: string }) {
    await this.getManagerWorkspace(params.managerUserId, params.clinicId);
    return this.staffRoster.get(params.clinicId) ?? [];
  }

  async listStaffShifts(params: { managerUserId: string; clinicId: string }) {
    await this.getManagerWorkspace(params.managerUserId, params.clinicId);
    return this.shifts.filter((s) => s.clinic_id === params.clinicId);
  }

  async upsertStaffShift(params: {
    managerUserId: string;
    clinicId: string;
    staffUserId: string;
    wardOrDepartment: string;
    shiftLabel: ShiftLabel;
    shiftDate: string;
    status: ShiftStatus;
    notes: string;
  }) {
    await this.getManagerWorkspace(params.managerUserId, params.clinicId);
    const staff = (this.staffRoster.get(params.clinicId) ?? []).find(
      (s) => s.user_id === params.staffUserId,
    );
    if (!staff) throw new ManagerPortalError(404, "STAFF_MEMBER_NOT_FOUND", "Not found", "Staff missing.");
    const item: StaffShiftDTO = {
      id: randomUUID(),
      clinic_id: params.clinicId,
      staff_user_id: params.staffUserId,
      staff_name: staff.full_name,
      role_code: staff.role_code,
      ward_or_department: params.wardOrDepartment,
      shift_label: params.shiftLabel,
      shift_date: params.shiftDate,
      status: params.status,
      notes: params.notes,
      created_at: new Date().toISOString(),
    };
    this.shifts.unshift(item);
    return item;
  }

  async updateShiftStatus(params: {
    managerUserId: string;
    clinicId: string;
    shiftId: string;
    status: ShiftStatus;
  }) {
    await this.getManagerWorkspace(params.managerUserId, params.clinicId);
    const idx = this.shifts.findIndex((s) => s.id === params.shiftId && s.clinic_id === params.clinicId);
    if (idx === -1) throw new ManagerPortalError(404, "SHIFT_NOT_FOUND", "Not found", "Shift missing.");
    const upd = { ...this.shifts[idx]!, status: params.status };
    this.shifts[idx] = upd;
    return upd;
  }

  async listClinicBeds(params: { actorUserId: string; clinicId: string }) {
    return this.beds.filter((b) => b.clinic_id === params.clinicId);
  }

  async createClinicBed(params: {
    managerUserId: string;
    clinicId: string;
    wardName: string;
    bedCode: string;
    bedType: BedType;
    dailyRatePaise: number;
  }) {
    await this.getManagerWorkspace(params.managerUserId, params.clinicId);
    const item: ClinicBedDTO = {
      id: randomUUID(),
      clinic_id: params.clinicId,
      ward_name: params.wardName,
      bed_code: params.bedCode,
      bed_type: params.bedType,
      status: "available",
      daily_rate_paise: params.dailyRatePaise,
      updated_at: new Date().toISOString(),
    };
    this.beds.push(item);
    return item;
  }

  async updateBedStatus(params: {
    managerUserId: string;
    clinicId: string;
    bedId: string;
    status: BedStatus;
  }) {
    await this.getManagerWorkspace(params.managerUserId, params.clinicId);
    const idx = this.beds.findIndex((b) => b.id === params.bedId && b.clinic_id === params.clinicId);
    if (idx === -1) throw new ManagerPortalError(404, "BED_NOT_FOUND", "Not found", "Bed missing.");
    const upd = { ...this.beds[idx]!, status: params.status, updated_at: new Date().toISOString() };
    this.beds[idx] = upd;
    return upd;
  }

  async getLiveClinicActivity(params: { clinicId: string }): Promise<LiveClinicActivityDTO> {
    return {
      clinic_id: params.clinicId,
      active_doctors_count: 1,
      on_duty_staff_count: this.shifts.filter((s) => s.clinic_id === params.clinicId && s.status === "on_duty").length,
      pending_nurse_tasks_count: 0,
      overdue_nurse_tasks_count: 0,
      open_escalations_count: this.escalations.filter((e) => e.clinic_id === params.clinicId).length,
      today_appointments_count: 0,
      waiting_queue_count: 0,
      occupied_beds_count: this.beds.filter((b) => b.clinic_id === params.clinicId && b.status === "occupied").length,
      available_beds_count: this.beds.filter((b) => b.clinic_id === params.clinicId && b.status === "available").length,
      active_admissions_count: this.admissions.filter((a) => a.clinic_id === params.clinicId && a.status === "admitted").length,
    };
  }

  async getOperationalReport(params: { clinicId: string }): Promise<ManagerOperationalReportDTO> {
    return {
      clinic_id: params.clinicId,
      total_appointments_30d: 4,
      completed_appointments_30d: 3,
      walk_ins_30d: 1,
      encounters_finalized_30d: 2,
      lab_orders_completed_30d: 1,
      admissions_30d: this.admissions.filter((a) => a.clinic_id === params.clinicId).length,
    };
  }

  async listNurseHandovers(params: { clinicId: string }) {
    return this.handovers.filter((h) => h.clinic_id === params.clinicId);
  }

  async createNurseHandover(params: Parameters<ManagerRepository["createNurseHandover"]>[0]) {
    const item: NurseHandoverDTO = {
      id: randomUUID(),
      clinic_id: params.clinicId,
      ward_name: params.wardName,
      shift_label: params.shiftLabel,
      outgoing_nurse_user_id: params.nurseUserId,
      outgoing_nurse_name: "Nurse Kavya",
      incoming_nurse_user_id: null,
      pending_task_count: params.pendingTaskCount,
      handover_notes: params.handoverNotes,
      acknowledged_at: null,
      created_at: new Date().toISOString(),
    };
    this.handovers.unshift(item);
    return item;
  }

  async acknowledgeNurseHandover(params: { nurseUserId: string; clinicId: string; handoverId: string }) {
    const idx = this.handovers.findIndex(
      (h) => h.id === params.handoverId && h.clinic_id === params.clinicId && !h.acknowledged_at,
    );
    if (idx === -1) throw new ManagerPortalError(404, "HANDOVER_NOT_FOUND", "Not found", "No unacknowledged handover.");
    const upd: NurseHandoverDTO = {
      ...this.handovers[idx]!,
      incoming_nurse_user_id: params.nurseUserId,
      acknowledged_at: new Date().toISOString(),
    };
    this.handovers[idx] = upd;
    return upd;
  }

  async escalateNurseTask(params: Parameters<ManagerRepository["escalateNurseTask"]>[0]) {
    if (!this.nurseTaskIds.has(params.taskId)) {
      throw new ManagerPortalError(404, "NURSE_TASK_NOT_FOUND", "Not found", "Nurse task missing.");
    }
    const item: NurseTaskEscalationDTO = {
      id: randomUUID(),
      clinic_id: params.clinicId,
      task_id: params.taskId,
      escalated_by_user_id: params.actorUserId,
      severity: params.severity as EscalationSeverity,
      reason: params.reason,
      created_at: new Date().toISOString(),
    };
    this.escalations.unshift(item);
    return item;
  }

  async listClinicEscalations(params: { clinicId: string }) {
    return this.escalations.filter((e) => e.clinic_id === params.clinicId);
  }

  async createPatientAdmission(params: Parameters<ManagerRepository["createPatientAdmission"]>[0]) {
    const pat = this.patientRepo.byId.get(params.patientId);
    if (!pat) throw new ManagerPortalError(404, "PATIENT_NOT_FOUND", "Not found", "Patient missing.");
    let bedCode: string | null = null;
    if (params.bedId) {
      const bIdx = this.beds.findIndex(
        (b) => b.id === params.bedId && b.clinic_id === params.clinicId && b.status === "available",
      );
      if (bIdx === -1) throw new ManagerPortalError(409, "BED_UNAVAILABLE", "Bed unavailable", "Bed busy.");
      this.beds[bIdx] = { ...this.beds[bIdx]!, status: "occupied" };
      bedCode = this.beds[bIdx]!.bed_code;
    }
    const adm: PatientAdmissionDTO = {
      id: randomUUID(),
      clinic_id: params.clinicId,
      patient_id: pat.patient_id,
      patient_name: pat.full_name,
      patient_namma_arogya_id: pat.namma_arogya_id,
      bed_id: params.bedId,
      bed_code: bedCode,
      admitting_doctor_user_id: params.doctorUserId,
      ward_name: params.wardName,
      admission_reason: params.admissionReason,
      status: "admitted",
      admitted_at: new Date().toISOString(),
      discharged_at: null,
      discharge_notes: "",
    };
    this.admissions.unshift(adm);
    return adm;
  }

  async listClinicAdmissions(params: { clinicId: string }) {
    return this.admissions.filter((a) => a.clinic_id === params.clinicId);
  }

  async dischargePatientAdmission(params: Parameters<ManagerRepository["dischargePatientAdmission"]>[0]) {
    const idx = this.admissions.findIndex(
      (a) => a.id === params.admissionId && a.clinic_id === params.clinicId && a.status === "admitted",
    );
    if (idx === -1) throw new ManagerPortalError(404, "ADMISSION_NOT_FOUND", "Not found", "Admission missing.");
    const adm = this.admissions[idx]!;
    if (adm.bed_id) {
      const bIdx = this.beds.findIndex((b) => b.id === adm.bed_id);
      if (bIdx >= 0) this.beds[bIdx] = { ...this.beds[bIdx]!, status: "available" };
    }
    const upd: PatientAdmissionDTO = {
      ...adm,
      status: "discharged",
      discharged_at: new Date().toISOString(),
      discharge_notes: params.dischargeNotes,
    };
    this.admissions[idx] = upd;
    return upd;
  }
}

class InMemoryPharmacyInventoryRepo implements PharmacyInventoryRepository {
  items: PharmacyInventoryItemDTO[] = [];
  subs: PrescriptionSubstitutionDTO[] = [];
  prescriptions = new Map<string, { id: string; patient_id: string }>();

  async listInventory(params: { clinicId: string }) {
    return this.items.filter((i) => i.clinic_id === params.clinicId);
  }

  async upsertInventoryItem(params: Parameters<PharmacyInventoryRepository["upsertInventoryItem"]>[0]) {
    const msLeft = new Date(`${params.expiryDate}T00:00:00Z`).getTime() - Date.now();
    const dto: PharmacyInventoryItemDTO = {
      id: randomUUID(),
      clinic_id: params.clinicId,
      medicine_name: params.medicineName,
      generic_name: params.genericName,
      batch_number: params.batchNumber,
      expiry_date: params.expiryDate,
      quantity_in_stock: params.quantityInStock,
      reorder_level: params.reorderLevel,
      unit_price_paise: params.unitPricePaise,
      is_low_stock: params.quantityInStock <= params.reorderLevel,
      expiring_within_30_days: msLeft <= 30 * 24 * 60 * 60 * 1000,
      updated_at: new Date().toISOString(),
    };
    this.items.push(dto);
    return dto;
  }

  async adjustInventoryStock(params: Parameters<PharmacyInventoryRepository["adjustInventoryStock"]>[0]) {
    const idx = this.items.findIndex((i) => i.id === params.itemId && i.clinic_id === params.clinicId);
    if (idx === -1) throw new PharmacyInventoryError(404, "INVENTORY_ITEM_NOT_FOUND", "Not found", "Missing.");
    const cur = this.items[idx]!;
    const nextQty = cur.quantity_in_stock + params.quantityDelta;
    if (nextQty < 0) {
      throw new PharmacyInventoryError(422, "INSUFFICIENT_STOCK", "Insufficient stock", "Cannot go below zero.");
    }
    const upd: PharmacyInventoryItemDTO = {
      ...cur,
      quantity_in_stock: nextQty,
      is_low_stock: nextQty <= cur.reorder_level,
      updated_at: new Date().toISOString(),
    };
    this.items[idx] = upd;
    return upd;
  }

  async createSubstitutionRequest(params: Parameters<PharmacyInventoryRepository["createSubstitutionRequest"]>[0]) {
    const rx = this.prescriptions.get(params.prescriptionId);
    if (!rx) throw new PharmacyInventoryError(404, "PRESCRIPTION_NOT_FOUND", "Not found", "Prescription missing.");
    const dto: PrescriptionSubstitutionDTO = {
      id: randomUUID(),
      clinic_id: params.clinicId,
      prescription_id: rx.id,
      patient_id: rx.patient_id,
      requested_by_user_id: params.pharmacistUserId,
      original_medicine: params.originalMedicine,
      proposed_medicine: params.proposedMedicine,
      reason: params.reason,
      status: "pending",
      reviewed_by_doctor_user_id: null,
      reviewer_notes: "",
      reviewed_at: null,
      created_at: new Date().toISOString(),
    };
    this.subs.unshift(dto);
    return dto;
  }

  async listPharmacySubstitutions(params: { clinicId: string }) {
    return this.subs.filter((s) => s.clinic_id === params.clinicId);
  }
  async listDoctorSubstitutions(params: { clinicId: string }) {
    return this.subs.filter((s) => s.clinic_id === params.clinicId);
  }
  async reviewSubstitutionRequest(params: Parameters<PharmacyInventoryRepository["reviewSubstitutionRequest"]>[0]) {
    const idx = this.subs.findIndex((s) => s.id === params.substitutionId && s.status === "pending");
    if (idx === -1) throw new PharmacyInventoryError(404, "SUBSTITUTION_NOT_FOUND", "Not found", "Missing.");
    const upd: PrescriptionSubstitutionDTO = {
      ...this.subs[idx]!,
      status: params.decision,
      reviewed_by_doctor_user_id: params.doctorUserId,
      reviewer_notes: params.reviewerNotes,
      reviewed_at: new Date().toISOString(),
    };
    this.subs[idx] = upd;
    return upd;
  }
}

class InMemoryFinancialsRepo implements FinancialsRepository {
  bills: PharmacyBillDTO[] = [];
  payrolls: StaffPayrollDTO[] = [];
  expenses: ClinicExpenseDTO[] = [];
  ownedClinics = new Map<string, Array<{ id: string; name: string }>>();

  constructor(private readonly patientRepo: InMemoryV3PatientRepo) {}

  async listPharmacyBills(params: { clinicId: string }) {
    return this.bills.filter((b) => b.clinic_id === params.clinicId);
  }

  async createPharmacyBill(params: {
    pharmacistUserId: string;
    clinicId: string;
    nammaArogyaId: string;
    prescriptionId: string | null;
    items: PharmacyBillItemInput[];
    markPaidImmediately: boolean;
    paymentMethod: PaymentMethod | null;
    paymentReference: string;
  }) {
    const norm = normalizeNammaArogyaPatientId(params.nammaArogyaId);
    const pat = [...this.patientRepo.byId.values()].find((p) => p.namma_arogya_id === norm);
    if (!pat) throw new FinancialsPortalError(404, "PATIENT_NOT_FOUND", "Not found", "Patient missing.");
    const totals = computePharmacyBillTotals(params.items);
    const billId = randomUUID();
    const seq = String(this.bills.length + 1).padStart(4, "0");
    const dto: PharmacyBillDTO = {
      id: billId,
      invoice_number: `PHM-BLR-${new Date().getUTCFullYear()}-${seq}`,
      clinic_id: params.clinicId,
      clinic_name: "Indiranagar Clinic",
      patient_id: pat.patient_id,
      patient_name: pat.full_name,
      patient_namma_arogya_id: pat.namma_arogya_id,
      prescription_id: params.prescriptionId,
      status: params.markPaidImmediately ? "paid" : "unpaid",
      subtotal_paise: totals.subtotal_paise,
      gst_total_paise: totals.gst_total_paise,
      total_paise: totals.total_paise,
      payment_method: params.markPaidImmediately ? params.paymentMethod : null,
      payment_reference: params.markPaidImmediately ? params.paymentReference : null,
      paid_at: params.markPaidImmediately ? new Date().toISOString() : null,
      void_reason: null,
      created_by_user_id: params.pharmacistUserId,
      created_at: new Date().toISOString(),
      items: totals.computedItems.map((it) => ({ ...it, id: randomUUID(), bill_id: billId })),
    };
    this.bills.unshift(dto);
    return dto;
  }

  async recordPharmacyBillPayment(params: Parameters<FinancialsRepository["recordPharmacyBillPayment"]>[0]) {
    const idx = this.bills.findIndex((b) => b.id === params.billId && b.clinic_id === params.clinicId);
    if (idx === -1) throw new FinancialsPortalError(404, "PHARMACY_BILL_NOT_FOUND", "Not found", "Missing.");
    if (this.bills[idx]!.status !== "unpaid") {
      throw new FinancialsPortalError(409, "PHARMACY_BILL_IMMUTABLE", "Immutable", "Already finalized.");
    }
    const upd: PharmacyBillDTO = {
      ...this.bills[idx]!,
      status: "paid",
      payment_method: params.paymentMethod,
      payment_reference: params.paymentReference,
      paid_at: new Date().toISOString(),
    };
    this.bills[idx] = upd;
    return upd;
  }

  async voidPharmacyBill(params: Parameters<FinancialsRepository["voidPharmacyBill"]>[0]) {
    const idx = this.bills.findIndex((b) => b.id === params.billId && b.clinic_id === params.clinicId);
    if (idx === -1) throw new FinancialsPortalError(404, "PHARMACY_BILL_NOT_FOUND", "Not found", "Missing.");
    if (this.bills[idx]!.status !== "unpaid") {
      throw new FinancialsPortalError(409, "PHARMACY_BILL_IMMUTABLE", "Immutable", "Already finalized.");
    }
    const upd: PharmacyBillDTO = { ...this.bills[idx]!, status: "void", void_reason: params.reason };
    this.bills[idx] = upd;
    return upd;
  }

  async listPatientPharmacyBills(userId: string) {
    const p = this.patientRepo.byUser.get(userId);
    return p ? this.bills.filter((b) => b.patient_id === p.patient_id) : [];
  }

  async listPayrollRecords(params: { clinicId: string }) {
    return this.payrolls.filter((p) => p.clinic_id === params.clinicId);
  }

  async createPayrollRecord(params: Parameters<FinancialsRepository["createPayrollRecord"]>[0]) {
    const net = params.baseSalaryPaise + params.allowancesPaise - params.deductionsPaise;
    const item: StaffPayrollDTO = {
      id: randomUUID(),
      clinic_id: params.clinicId,
      staff_user_id: params.staffUserId,
      staff_name: "Nurse Kavya",
      role_code: "nurse",
      pay_period: params.payPeriod,
      base_salary_paise: params.baseSalaryPaise,
      allowances_paise: params.allowancesPaise,
      deductions_paise: params.deductionsPaise,
      net_pay_paise: net,
      status: "pending",
      payment_reference: null,
      paid_at: null,
      created_at: new Date().toISOString(),
    };
    this.payrolls.unshift(item);
    return item;
  }

  async markPayrollPaid(params: Parameters<FinancialsRepository["markPayrollPaid"]>[0]) {
    const idx = this.payrolls.findIndex((p) => p.id === params.payrollId && p.clinic_id === params.clinicId && p.status === "pending");
    if (idx === -1) throw new FinancialsPortalError(409, "PAYROLL_NOT_PENDING", "Immutable", "Cannot pay.");
    const upd: StaffPayrollDTO = {
      ...this.payrolls[idx]!,
      status: "paid",
      payment_reference: params.paymentReference,
      paid_at: new Date().toISOString(),
    };
    this.payrolls[idx] = upd;
    return upd;
  }

  async listExpenseRecords(params: { clinicId: string }) {
    return this.expenses.filter((e) => e.clinic_id === params.clinicId);
  }

  async createExpenseRecord(params: Parameters<FinancialsRepository["createExpenseRecord"]>[0]) {
    const item: ClinicExpenseDTO = {
      id: randomUUID(),
      clinic_id: params.clinicId,
      category: params.category as ExpenseCategory,
      vendor_name: params.vendorName,
      description: params.description,
      amount_paise: params.amountPaise,
      expense_date: params.expenseDate,
      receipt_reference: params.receiptReference,
      status: "recorded",
      recorded_by_user_id: params.actorUserId,
      approved_by_user_id: null,
      approved_at: null,
      created_at: new Date().toISOString(),
    };
    this.expenses.unshift(item);
    return item;
  }

  async reviewExpenseRecord(params: Parameters<FinancialsRepository["reviewExpenseRecord"]>[0]) {
    const idx = this.expenses.findIndex((e) => e.id === params.expenseId && e.clinic_id === params.clinicId && e.status === "recorded");
    if (idx === -1) throw new FinancialsPortalError(409, "EXPENSE_NOT_REVIEWABLE", "Immutable", "Already reviewed.");
    const upd: ClinicExpenseDTO = {
      ...this.expenses[idx]!,
      status: params.decision,
      approved_by_user_id: params.actorUserId,
      approved_at: new Date().toISOString(),
    };
    this.expenses[idx] = upd;
    return upd;
  }

  async getOwnerFinancialAnalytics(ownerUserId: string): Promise<OwnerFinancialAnalyticsDTO> {
    const clinics = (this.ownedClinics.get(ownerUserId) ?? []).map((c) => {
      const pharmRev = this.bills
        .filter((b) => b.clinic_id === c.id && b.status === "paid")
        .reduce((a, b) => a + b.total_paise, 0);
      const payPaid = this.payrolls
        .filter((p) => p.clinic_id === c.id && p.status === "paid")
        .reduce((a, p) => a + p.net_pay_paise, 0);
      const expApp = this.expenses
        .filter((e) => e.clinic_id === c.id && e.status === "approved")
        .reduce((a, e) => a + e.amount_paise, 0);
      return {
        clinic_id: c.id,
        clinic_name: c.name,
        clinic_revenue_paise: 0,
        pharmacy_revenue_paise: pharmRev,
        total_revenue_paise: pharmRev,
        payroll_paid_paise: payPaid,
        expenses_approved_paise: expApp,
        net_operating_paise: pharmRev - payPaid - expApp,
      };
    });
    const totalPharm = clinics.reduce((a, c) => a + c.pharmacy_revenue_paise, 0);
    const totalPay = clinics.reduce((a, c) => a + c.payroll_paid_paise, 0);
    const totalExp = clinics.reduce((a, c) => a + c.expenses_approved_paise, 0);
    return {
      total_clinic_revenue_paise: 0,
      total_pharmacy_revenue_paise: totalPharm,
      total_revenue_paise: totalPharm,
      total_payroll_paid_paise: totalPay,
      total_expenses_approved_paise: totalExp,
      net_operating_paise: totalPharm - totalPay - totalExp,
      clinics,
    };
  }
}

class InMemoryPlatformRepo implements PlatformRepository {
  admins = new Map<string, PlatformAdminProfileDTO>();
  queue: VerificationQueueItemDTO[] = [];
  templates: DoctorRxTemplateDTO[] = [];
  referrals: PatientReferralDTO[] = [];

  constructor(
    private readonly patientRepo: InMemoryV3PatientRepo,
    private readonly consentRepo: InMemoryConsentFamilyRepo,
  ) {}

  async getPlatformAdminContext(userId: string) {
    return this.admins.get(userId) ?? null;
  }

  private async requireAdmin(userId: string) {
    const a = this.admins.get(userId);
    if (!a || a.status !== "active") {
      throw new PlatformPortalError(403, "PLATFORM_ADMIN_FORBIDDEN", "Forbidden", "Platform admin required.");
    }
    return a;
  }

  async getPlatformWorkspace(adminUserId: string): Promise<PlatformWorkspaceDTO> {
    const admin = await this.requireAdmin(adminUserId);
    return {
      admin,
      total_clinics: this.queue.filter((q) => q.entity_type === "clinic").length,
      active_clinics: this.queue.filter((q) => q.entity_type === "clinic" && q.status === "active").length,
      verified_doctors: this.queue.filter((q) => q.entity_type === "doctor" && q.status === "verified").length,
      verified_staff: this.queue.filter((q) => q.entity_type === "staff" && q.status === "verified").length,
      open_security_events: this.consentRepo.securityEvents.length,
      emergency_overrides_24h: this.consentRepo.overrides.length,
    };
  }

  async listVerificationQueue(adminUserId: string) {
    await this.requireAdmin(adminUserId);
    return this.queue;
  }

  async reviewEntityVerification(params: {
    adminUserId: string;
    entityType: PlatformVerificationEntityType;
    entityId: string;
    decision: PlatformVerificationDecision;
  }) {
    await this.requireAdmin(params.adminUserId);
    const idx = this.queue.findIndex(
      (q) => q.entity_type === params.entityType && q.entity_id === params.entityId,
    );
    if (idx === -1) throw new PlatformPortalError(404, "ENTITY_NOT_FOUND", "Not found", "Missing.");
    const nextStatus =
      params.entityType === "clinic"
        ? params.decision === "verified"
          ? "active"
          : "suspended"
        : params.decision;
    const upd = { ...this.queue[idx]!, status: nextStatus };
    this.queue[idx] = upd;
    return upd;
  }

  async listSecurityEvents(adminUserId: string) {
    await this.requireAdmin(adminUserId);
    return this.consentRepo.securityEvents;
  }

  async listDoctorTemplates(params: { clinicId: string; doctorUserId: string }) {
    return this.templates.filter(
      (t) => t.clinic_id === params.clinicId && t.doctor_user_id === params.doctorUserId,
    );
  }

  async createDoctorTemplate(params: {
    clinicId: string;
    doctorUserId: string;
    templateName: string;
    specialty: string;
    notes: string;
    items: RxTemplateItemDTO[];
  }) {
    const dto: DoctorRxTemplateDTO = {
      id: randomUUID(),
      clinic_id: params.clinicId,
      doctor_user_id: params.doctorUserId,
      template_name: params.templateName,
      specialty: params.specialty,
      notes: params.notes,
      items: params.items,
      created_at: new Date().toISOString(),
    };
    this.templates.push(dto);
    return dto;
  }

  async deleteDoctorTemplate(params: { clinicId: string; doctorUserId: string; templateId: string }) {
    const idx = this.templates.findIndex(
      (t) => t.id === params.templateId && t.clinic_id === params.clinicId && t.doctor_user_id === params.doctorUserId,
    );
    if (idx === -1) throw new PlatformPortalError(404, "TEMPLATE_NOT_FOUND", "Not found", "Missing.");
    this.templates.splice(idx, 1);
  }

  async createPatientReferral(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
    toClinicId: string | null;
    targetSpecialty: string;
    urgency: ReferralUrgency;
    reason: string;
  }) {
    const pat = this.patientRepo.byId.get(params.patientId);
    if (!pat) throw new PlatformPortalError(404, "PATIENT_NOT_FOUND", "Not found", "Missing.");
    const dto: PatientReferralDTO = {
      id: randomUUID(),
      patient_id: pat.patient_id,
      patient_name: pat.full_name,
      patient_namma_arogya_id: pat.namma_arogya_id,
      from_clinic_id: params.clinicId,
      from_clinic_name: "Indiranagar Clinic",
      from_doctor_user_id: params.doctorUserId,
      from_doctor_name: "Dr. Meera Nair",
      to_clinic_id: params.toClinicId,
      to_clinic_name: params.toClinicId ? "Jayanagar Specialty" : null,
      target_specialty: params.targetSpecialty,
      urgency: params.urgency,
      reason: params.reason,
      status: "open",
      accepted_by_doctor_user_id: null,
      created_at: new Date().toISOString(),
    };
    this.referrals.unshift(dto);
    return dto;
  }

  async listDoctorReferrals(params: { clinicId: string }) {
    return this.referrals.filter((r) => r.from_clinic_id === params.clinicId || r.to_clinic_id === params.clinicId);
  }

  async updateReferralStatus(params: {
    doctorUserId: string;
    clinicId: string;
    referralId: string;
    status: ReferralStatus;
  }) {
    const idx = this.referrals.findIndex((r) => r.id === params.referralId);
    if (idx === -1) throw new PlatformPortalError(404, "REFERRAL_NOT_FOUND", "Not found", "Missing.");
    const upd: PatientReferralDTO = {
      ...this.referrals[idx]!,
      status: params.status,
      accepted_by_doctor_user_id:
        params.status === "accepted" ? params.doctorUserId : this.referrals[idx]!.accepted_by_doctor_user_id,
    };
    this.referrals[idx] = upd;
    return upd;
  }

  async listPatientReferrals(userId: string) {
    const p = this.patientRepo.byUser.get(userId);
    return p ? this.referrals.filter((r) => r.patient_id === p.patient_id) : [];
  }
}

class InMemoryInsuranceRepo implements InsuranceRepository {
  insurers = new Map<string, InsurerProfileDTO>();
  unresolved = new Map<string, UnresolvedConditionDTO[]>();
  resolutions: ConditionResolutionDTO[] = [];
  certificates: InsuranceClearanceCertificateDTO[] = [];
  plans: InsurancePlanDTO[] = [];
  requests: UnderwritingRequestDTO[] = [];
  policies: PatientInsurancePolicyDTO[] = [];

  constructor(private readonly patientRepo: InMemoryV3PatientRepo) {}

  async getInsurerContext(userId: string) {
    return this.insurers.get(userId) ?? null;
  }

  async registerInsurer(params: Parameters<InsuranceRepository["registerInsurer"]>[0]) {
    const dup = [...this.insurers.values()].some(
      (i) => i.irdai_registration_number.toLowerCase() === params.irdaiRegistrationNumber.toLowerCase(),
    );
    if (dup) {
      throw new InsurancePortalError(409, "IRDAI_ALREADY_REGISTERED", "Duplicate IRDAI", "Already registered.");
    }
    const prof: InsurerProfileDTO = {
      user_id: params.userId,
      company_name: params.companyName,
      underwriter_full_name: params.underwriterFullName,
      irdai_registration_number: params.irdaiRegistrationNumber,
      contact_phone: params.contactPhone,
      verification_status: "verified",
      created_at: new Date().toISOString(),
    };
    this.insurers.set(params.userId, prof);
    return prof;
  }

  async getDoctorPatientInsuranceStatus(params: { patientId: string }): Promise<DoctorPatientInsuranceStatusDTO> {
    const resolvedIds = new Set(this.resolutions.map((r) => r.history_entry_id));
    const unresolved = (this.unresolved.get(params.patientId) ?? []).filter(
      (c) => !resolvedIds.has(c.history_entry_id),
    );
    return {
      patient_id: params.patientId,
      is_clear_for_standard_underwriting: unresolved.length === 0,
      active_admissions_count: 0,
      unresolved_conditions: unresolved,
      resolved_certifications: this.resolutions.filter((r) => r.patient_id === params.patientId),
      clearance_certificates: this.certificates.filter((c) => c.patient_id === params.patientId),
    };
  }

  async getPatientInsuranceReadiness(userId: string): Promise<PatientInsuranceReadinessDTO> {
    const pat = this.patientRepo.byUser.get(userId);
    if (!pat) throw new InsurancePortalError(404, "PATIENT_NOT_FOUND", "Not found", "Missing.");
    const snap = await this.getDoctorPatientInsuranceStatus({ patientId: pat.patient_id });
    return {
      ...snap,
      available_plans: this.plans.filter((p) => p.status === "active"),
      underwriting_requests: this.requests.filter((r) => r.patient_id === pat.patient_id),
      policies: this.policies.filter((p) => p.patient_id === pat.patient_id),
    };
  }

  async createUnderwritingRequest(params: Parameters<InsuranceRepository["createUnderwritingRequest"]>[0]) {
    const pat = this.patientRepo.byUser.get(params.userId);
    if (!pat) throw new InsurancePortalError(404, "PATIENT_NOT_FOUND", "Not found", "Missing.");
    const ins = this.insurers.get(params.insurerUserId);
    if (!ins) throw new InsurancePortalError(404, "INSURER_NOT_FOUND", "Not found", "Missing insurer.");
    const plan = params.planId ? this.plans.find((p) => p.id === params.planId) ?? null : null;
    const cert = this.certificates.find((c) => c.patient_id === pat.patient_id) ?? null;
    const reqDto: UnderwritingRequestDTO = {
      id: randomUUID(),
      patient_id: pat.patient_id,
      patient_name: pat.full_name,
      patient_namma_arogya_id: pat.namma_arogya_id,
      insurer_user_id: ins.user_id,
      company_name: ins.company_name,
      plan_id: plan?.id ?? null,
      plan_name: plan?.plan_name ?? null,
      clearance_certificate_id: cert?.id ?? null,
      certificate_number: cert?.certificate_number ?? null,
      clearance_status: cert?.clearance_status ?? null,
      unresolved_conditions_count: cert?.unresolved_conditions_count ?? null,
      doctor_name: cert?.doctor_name ?? null,
      clinic_name: cert?.clinic_name ?? null,
      certificate_valid_until: cert?.valid_until ?? null,
      patient_consent_granted: true,
      status: cert ? "pending_insurer_review" : "pending_doctor_clearance",
      underwriter_notes: "",
      quoted_annual_premium_paise: null,
      decided_at: null,
      created_at: new Date().toISOString(),
    };
    this.requests.unshift(reqDto);
    return reqDto;
  }

  async revokeUnderwritingConsent(params: Parameters<InsuranceRepository["revokeUnderwritingConsent"]>[0]) {
    const pat = this.patientRepo.byUser.get(params.userId);
    const idx = this.requests.findIndex(
      (r) => r.id === params.underwritingRequestId && r.patient_id === pat?.patient_id,
    );
    if (idx === -1) throw new InsurancePortalError(404, "UNDERWRITING_REQUEST_NOT_FOUND", "Not found", "Missing.");
    const upd: UnderwritingRequestDTO = {
      ...this.requests[idx]!,
      patient_consent_granted: false,
      status: "consent_revoked",
    };
    this.requests[idx] = upd;
    return upd;
  }

  async resolvePatientConditionByDoctor(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
    historyEntryId: string;
    resolutionStatus: ConditionResolutionStatus;
    clinicalVerificationNotes: string;
  }) {
    const cond = (this.unresolved.get(params.patientId) ?? []).find(
      (c) => c.history_entry_id === params.historyEntryId,
    );
    if (!cond) throw new InsurancePortalError(404, "HISTORY_ENTRY_NOT_FOUND", "Not found", "Missing entry.");
    if (this.resolutions.some((r) => r.history_entry_id === params.historyEntryId)) {
      throw new InsurancePortalError(409, "CONDITION_ALREADY_RESOLVED", "Already resolved", "Already certified.");
    }
    const res: ConditionResolutionDTO = {
      id: randomUUID(),
      history_entry_id: params.historyEntryId,
      history_title: cond.title,
      patient_id: params.patientId,
      resolved_by_clinic_id: params.clinicId,
      resolved_by_clinic_name: "Indiranagar Clinic",
      resolved_by_doctor_user_id: params.doctorUserId,
      resolved_by_doctor_name: "Dr. Meera Nair",
      resolution_status: params.resolutionStatus,
      clinical_verification_notes: params.clinicalVerificationNotes,
      resolved_at: new Date().toISOString(),
    };
    this.resolutions.unshift(res);
    return res;
  }

  async issueDoctorClearanceCertificate(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
    clearanceStatus: ClearanceStatus;
    clinicalRemarks: string;
    validDays: number;
  }) {
    const snap = await this.getDoctorPatientInsuranceStatus({ patientId: params.patientId });
    const count = snap.unresolved_conditions.length + snap.active_admissions_count;
    if (params.clearanceStatus === "cleared_no_active_conditions" && count > 0) {
      throw new InsurancePortalError(
        409,
        "ACTIVE_HEALTH_CONDITIONS_PRESENT",
        "Active conditions unresolved",
        "Resolve all active fractures/diseases before issuing no-active-conditions clearance.",
      );
    }
    const cert: InsuranceClearanceCertificateDTO = {
      id: randomUUID(),
      certificate_number: `CLRN-2026-${String(this.certificates.length + 1).padStart(4, "0")}`,
      patient_id: params.patientId,
      clinic_id: params.clinicId,
      clinic_name: "Indiranagar Clinic",
      doctor_user_id: params.doctorUserId,
      doctor_name: "Dr. Meera Nair",
      doctor_registration_number: "KMC-99881",
      clearance_status: params.clearanceStatus,
      unresolved_conditions_count: count,
      clinical_remarks: params.clinicalRemarks,
      valid_until: new Date(Date.now() + params.validDays * 86400 * 1000).toISOString(),
      issued_at: new Date().toISOString(),
    };
    this.certificates.unshift(cert);
    this.requests = this.requests.map((r) =>
      r.patient_id === params.patientId &&
      r.status === "pending_doctor_clearance" &&
      r.patient_consent_granted
        ? {
            ...r,
            clearance_certificate_id: cert.id,
            certificate_number: cert.certificate_number,
            clearance_status: cert.clearance_status,
            unresolved_conditions_count: cert.unresolved_conditions_count,
            doctor_name: cert.doctor_name,
            clinic_name: cert.clinic_name,
            certificate_valid_until: cert.valid_until,
            status: "pending_insurer_review",
          }
        : r,
    );
    return cert;
  }

  async listInsurerPlans(insurerUserId: string) {
    return this.plans.filter((p) => p.insurer_user_id === insurerUserId);
  }

  async getInsurerWorkspace(insurerUserId: string): Promise<InsurerWorkspaceDTO> {
    const ins = this.insurers.get(insurerUserId);
    if (!ins || ins.verification_status !== "verified") {
      throw new InsurancePortalError(403, "INSURER_FORBIDDEN", "Forbidden", "Insurer required.");
    }
    return {
      insurer: ins,
      plans: await this.listInsurerPlans(insurerUserId),
      underwriting_requests: this.requests.filter(
        (r) => r.insurer_user_id === insurerUserId && r.patient_consent_granted && r.status !== "consent_revoked",
      ),
    };
  }

  async createInsurerPlan(params: Parameters<InsuranceRepository["createInsurerPlan"]>[0]) {
    const ins = this.insurers.get(params.insurerUserId);
    if (!ins) throw new InsurancePortalError(403, "INSURER_FORBIDDEN", "Forbidden", "Insurer required.");
    const plan: InsurancePlanDTO = {
      id: randomUUID(),
      insurer_user_id: params.insurerUserId,
      company_name: ins.company_name,
      plan_code: params.planCode,
      plan_name: params.planName,
      sum_insured_paise: params.sumInsuredPaise,
      base_annual_premium_paise: params.baseAnnualPremiumPaise,
      waiting_period_days: params.waitingPeriodDays,
      requires_zero_active_conditions: params.requiresZeroActiveConditions,
      status: "active",
      created_at: new Date().toISOString(),
    };
    this.plans.unshift(plan);
    return plan;
  }

  async recordUnderwritingDecision(params: {
    insurerUserId: string;
    underwritingRequestId: string;
    decision: UnderwritingDecision;
    underwriterNotes: string;
    quotedAnnualPremiumPaise: number | null;
  }) {
    const idx = this.requests.findIndex(
      (r) =>
        r.id === params.underwritingRequestId &&
        r.insurer_user_id === params.insurerUserId &&
        r.patient_consent_granted &&
        r.status !== "consent_revoked",
    );
    if (idx === -1) throw new InsurancePortalError(404, "UNDERWRITING_REQUEST_NOT_FOUND", "Not found", "Missing.");
    const reqItem = this.requests[idx]!;
    const plan = reqItem.plan_id ? this.plans.find((p) => p.id === reqItem.plan_id) ?? null : null;
    const requiresZero = plan?.requires_zero_active_conditions ?? true;
    if (
      params.decision === "eligible" &&
      requiresZero &&
      reqItem.clearance_status !== "cleared_no_active_conditions"
    ) {
      throw new InsurancePortalError(
        409,
        "DOCTOR_CLEARANCE_REQUIRED",
        "Doctor clearance required",
        "No-active-conditions doctor clearance required.",
      );
    }
    const upd: UnderwritingRequestDTO = {
      ...reqItem,
      status: params.decision,
      underwriter_notes: params.underwriterNotes,
      quoted_annual_premium_paise: params.quotedAnnualPremiumPaise,
      decided_at: new Date().toISOString(),
    };
    this.requests[idx] = upd;
    if (
      (params.decision === "eligible" || params.decision === "eligible_with_waiting_period") &&
      plan &&
      reqItem.clearance_certificate_id
    ) {
      this.policies.unshift({
        id: randomUUID(),
        policy_number: `POL-2026-${String(this.policies.length + 1).padStart(4, "0")}`,
        patient_id: reqItem.patient_id,
        insurer_user_id: params.insurerUserId,
        company_name: reqItem.company_name,
        plan_id: plan.id,
        plan_name: plan.plan_name,
        underwriting_request_id: reqItem.id,
        clearance_certificate_id: reqItem.clearance_certificate_id,
        annual_premium_paise: params.quotedAnnualPremiumPaise ?? plan.base_annual_premium_paise,
        sum_insured_paise: plan.sum_insured_paise,
        status: "quoted",
        effective_from: null,
        effective_until: null,
        created_at: new Date().toISOString(),
      });
    }
    return upd;
  }
}

async function startV3TestServer(options?: { requireWriteConsentOtp?: boolean }) {
  const auth = new FakeV3AuthGateway();
  const repo = new InMemoryV3PatientRepo();
  const clinicId = randomUUID();
  const clinicSlug = "indiranagar-general";
  const doctorUserId = randomUUID();
  const ownerUserId = randomUUID();
  const managerUserId = randomUUID();
  const nurseUserId = randomUUID();
  const pharmacistUserId = randomUUID();
  const adminUserId = randomUUID();

  auth.seedUser(doctorUserId, "doctor@nammaarogya.test", "Dr. Meera Nair");
  auth.seedUser(ownerUserId, "owner@nammaarogya.test", "Owner Rajesh");
  auth.seedUser(managerUserId, "manager@nammaarogya.test", "Manager Priya");
  auth.seedUser(nurseUserId, "nurse@nammaarogya.test", "Nurse Kavya");
  auth.seedUser(pharmacistUserId, "chemist@nammaarogya.test", "Chemist Arjun");
  auth.seedUser(adminUserId, "admin@nammaarogya.test", "Platform Admin");

  const doctorRepo: DoctorRepository = {
    async getDoctorContext(userId: string) {
      if (userId !== doctorUserId) {
        return { profile: null, memberships: [], activeSession: null };
      }
      return {
        profile: {
          user_id: doctorUserId,
          full_name: "Dr. Meera Nair",
          registration_number: "KMC-99881",
          discipline: "medical",
          specialty: "General Medicine",
          verification_status: "verified",
          verified_at: new Date().toISOString(),
        },
        memberships: [
          {
            membership_id: randomUUID(),
            clinic_id: clinicId,
            clinic_slug: clinicSlug,
            clinic_code: "BLR01",
            clinic_name: "Indiranagar Clinic",
            clinic_status: "active",
            city: "Bengaluru",
            role_code: "doctor",
            membership_status: "active",
            joined_at: new Date().toISOString(),
          },
        ],
        activeSession: {
          clinic_id: clinicId,
          clinic_slug: clinicSlug,
          clinic_code: "BLR01",
          clinic_name: "Indiranagar Clinic",
          session_version: 1,
          acquired_at: new Date().toISOString(),
          expires_at: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
        },
      };
    },
    async startClinicSession() {
      throw new Error("Unused");
    },
    async endClinicSession() {
      return { released: false, clinic_id: null };
    },
    async requireActiveClinicWorkspace() {
      return {
        doctor: (await this.getDoctorContext(doctorUserId)).profile!,
        activeSession: (await this.getDoctorContext(doctorUserId)).activeSession!,
      };
    },
  };

  const encountersCreated: string[] = [];
  const clinicalRepo = {
    async createEncounter(p: { patientId: string }) {
      const id = randomUUID();
      encountersCreated.push(id);
      return {
        id,
        patient_id: p.patientId,
        authoring_clinic_id: clinicId,
        authoring_clinic_name: "Indiranagar Clinic",
        authoring_clinic_city: "Bengaluru",
        authoring_doctor_user_id: doctorUserId,
        authoring_doctor_name: "Dr. Meera Nair",
        authoring_doctor_specialty: "General Medicine",
        discipline: "medical" as const,
        encounter_date: "2026-12-26",
        chief_complaint: "Fever",
        examination_analysis: "Viral fever",
        private_clinical_notes: null,
        status: "finalized" as const,
        finalized_at: new Date().toISOString(),
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        addenda: [],
        amendable_by_current_doctor: true,
      };
    },
  } as unknown as ClinicalRepository;

  const longitudinalRepo = {} as LongitudinalRepository;
  const reportRepo = {} as ReportRepository;

  const ownerRepo = {
    async getOwnerProfile(uid: string) {
      if (uid !== ownerUserId) return null;
      return {
        user_id: ownerUserId,
        full_name: "Owner Rajesh",
        contact_phone: "+919800000001",
        status: "active",
      };
    },
    async listOwnedFacilities() {
      return [
        {
          clinic_id: clinicId,
          slug: clinicSlug,
          clinic_code: "BLR01",
          name: "Indiranagar Clinic",
          facility_type: "hospital" as const,
          license_number: "KPME-BLR-1",
          city: "Bengaluru",
          state: "Karnataka",
          address_line: "Indiranagar",
          contact_phone: "+919800000001",
          status: "active",
          active_doctors_count: 1,
          active_staff_count: 3,
          created_at: new Date().toISOString(),
        },
      ];
    },
  } as unknown as OwnerRepository;

  const nurseRepo = {
    async getNurseContext(uid: string) {
      if (uid !== nurseUserId) return { profile: null, clinics: [] };
      return {
        profile: {
          user_id: nurseUserId,
          full_name: "Nurse Kavya",
          staff_role: "nurse" as const,
          license_number: "KNC-1122",
          verification_status: "verified",
        },
        clinics: [
          {
            membership_id: randomUUID(),
            clinic_id: clinicId,
            clinic_name: "Indiranagar Clinic",
            clinic_slug: clinicSlug,
            city: "Bengaluru",
          },
        ],
      };
    },
    async getNurseWorkspace(uid: string) {
      const ctx = await this.getNurseContext(uid);
      return { nurse: ctx.profile!, clinics: ctx.clinics, tasks: [], recent_vitals: [] };
    },
  } as unknown as NurseRepository;

  const pharmacyRepo = {
    async getPharmacistContext(uid: string) {
      if (uid !== pharmacistUserId) return { profile: null, clinics: [] };
      return {
        profile: {
          user_id: pharmacistUserId,
          full_name: "Chemist Arjun",
          staff_role: "pharmacist" as const,
          license_number: "DL-KA-55",
          verification_status: "verified",
        },
        clinics: [
          {
            membership_id: randomUUID(),
            clinic_id: clinicId,
            clinic_name: "Indiranagar Clinic",
            clinic_slug: clinicSlug,
            city: "Bengaluru",
          },
        ],
      };
    },
    async getPharmacyWorkspace(uid: string) {
      const ctx = await this.getPharmacistContext(uid);
      return { pharmacist: ctx.profile!, clinics: ctx.clinics, recent_dispenses: [] };
    },
  } as unknown as PharmacyRepository;

  const consentFamilyRepo = new InMemoryConsentFamilyRepo(repo);
  const managerRepo = new InMemoryManagerRepo(repo);
  managerRepo.managers.set(managerUserId, {
    user_id: managerUserId,
    full_name: "Manager Priya",
    staff_role: "clinic_admin",
    license_number: "MGR-101",
    verification_status: "verified",
  });
  managerRepo.managerClinics.set(managerUserId, [
    {
      membership_id: randomUUID(),
      clinic_id: clinicId,
      clinic_name: "Indiranagar Clinic",
      clinic_slug: clinicSlug,
      city: "Bengaluru",
      facility_type: "hospital",
    },
  ]);
  managerRepo.staffRoster.set(clinicId, [
    {
      membership_id: randomUUID(),
      user_id: nurseUserId,
      full_name: "Nurse Kavya",
      role_code: "nurse",
      verification_status: "verified",
      status: "active",
    },
  ]);

  const pharmacyInventoryRepo = new InMemoryPharmacyInventoryRepo();
  const financialsRepo = new InMemoryFinancialsRepo(repo);
  financialsRepo.ownedClinics.set(ownerUserId, [{ id: clinicId, name: "Indiranagar Clinic" }]);

  const platformRepo = new InMemoryPlatformRepo(repo, consentFamilyRepo);
  const insuranceRepo = new InMemoryInsuranceRepo(repo);
  platformRepo.admins.set(adminUserId, {
    user_id: adminUserId,
    full_name: "Platform Admin",
    status: "active",
    created_at: new Date().toISOString(),
  });
  platformRepo.queue.push({
    entity_type: "clinic",
    entity_id: clinicId,
    label: "Indiranagar Clinic",
    sublabel: "Bengaluru (hospital)",
    license_or_registration: "KPME-BLR-1",
    status: "pending",
    created_at: new Date().toISOString(),
  });

  const handler = createApiRequestHandler({
    auth,
    repo,
    doctorRepo,
    longitudinalRepo,
    clinicalRepo,
    reportRepo,
    ownerRepo,
    nurseRepo,
    pharmacyRepo,
    consentFamilyRepo,
    managerRepo,
    pharmacyInventoryRepo,
    financialsRepo,
    platformRepo,
    insuranceRepo,
    requireWriteConsentOtp: options?.requireWriteConsentOtp ?? false,
    rateLimiter: new FixedWindowRateLimiter(),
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
    clinicId,
    clinicSlug,
    doctorUserId,
    ownerUserId,
    managerUserId,
    nurseUserId,
    pharmacistUserId,
    adminUserId,
    consentFamilyRepo,
    managerRepo,
    pharmacyInventoryRepo,
    financialsRepo,
    platformRepo,
    insuranceRepo,
    encountersCreated,
  };
}

async function loginCookie(baseUrl: string, email: string, portal_role?: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "StrongPassword#123", portal_role }),
  });
  expect(res.status).toBe(200);
  const sc = res.headers.get("set-cookie") ?? "";
  return sc.split(";")[0]!;
}

afterEach(async () => {
  while (servers.length > 0) {
    const s = servers.pop()!;
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
});

describe("Namma Arogya V3 Complete Backend & Database Modules A–E", () => {
  it("Module A: supports extended patient emergency profile, family linking, write-consent OTP gating & immutable emergency overrides", async () => {
    const srv = await startV3TestServer({ requireWriteConsentOtp: true });
    const priUid = randomUUID();
    const depUid = randomUUID();
    srv.auth.seedUser(priUid, "asha@nammaarogya.test", "Asha Rao");
    srv.auth.seedUser(depUid, "kiran@nammaarogya.test", "Kiran Rao");
    const priPat = srv.repo.seed(priUid, "asha@nammaarogya.test", "Asha Rao");
    const depPat = srv.repo.seed(depUid, "kiran@nammaarogya.test", "Kiran Rao");

    const patCookie = await loginCookie(srv.baseUrl, "asha@nammaarogya.test", "patient");
    const docCookie = await loginCookie(srv.baseUrl, "doctor@nammaarogya.test", "doctor");

    // 1. Update patient extended profile (blood_group, emergency contact, known allergies)
    const profRes = await fetch(`${srv.baseUrl}/api/v1/portal/profile`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: patCookie },
      body: JSON.stringify({
        blood_group: "O+",
        emergency_contact_name: "Kiran Rao",
        emergency_contact_phone: "+919900112233",
        known_allergies_summary: "Penicillin",
      }),
    });
    expect(profRes.status).toBe(200);
    const profJson = (await profRes.json()) as PatientProfileDTO;
    expect(profJson.blood_group).toBe("O+");
    expect(profJson.emergency_contact_name).toBe("Kiran Rao");
    expect(profJson.emergency_contact_phone).toBe("+919900112233");

    // 2. Family linking & revocation
    const famRes = await fetch(`${srv.baseUrl}/api/v1/portal/family`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: patCookie },
      body: JSON.stringify({
        dependent_namma_arogya_id: depPat.namma_arogya_id,
        relationship: "child",
      }),
    });
    expect(famRes.status).toBe(201);
    const famLink = (await famRes.json()) as PatientFamilyLinkDTO;

    const revRes = await fetch(`${srv.baseUrl}/api/v1/portal/family/${famLink.id}/revoke`, {
      method: "POST",
      headers: { cookie: patCookie },
    });
    expect(revRes.status).toBe(200);
    expect(((await revRes.json()) as PatientFamilyLinkDTO).status).toBe("revoked");

    // 3. Strictly gated encounter write fails without patient OTP or emergency override
    const blockedEnc = await fetch(
      `${srv.baseUrl}/api/v1/clinics/${srv.clinicSlug}/doctor/patients/${priPat.patient_id}/encounters`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: docCookie },
        body: JSON.stringify({
          discipline: "medical",
          chief_complaint: "Acute fever",
          examination_analysis: "Temp 102F",
          finalize_immediately: true,
        }),
      },
    );
    expect(blockedEnc.status).toBe(403);
    expect(((await blockedEnc.json()) as { code: string }).code).toBe("WRITE_CONSENT_OTP_REQUIRED");

    // 4. Doctor requests OTP -> Patient reads pending OTP & notification -> Doctor verifies OTP -> Write succeeds
    const otpReq = await fetch(
      `${srv.baseUrl}/api/v1/clinics/${srv.clinicSlug}/doctor/patients/${priPat.patient_id}/consent-otp/request`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: docCookie },
        body: JSON.stringify({ purpose: "OPD Consultation" }),
      },
    );
    expect(otpReq.status).toBe(201);

    const patOtpsRes = await fetch(`${srv.baseUrl}/api/v1/portal/consent-otps`, {
      headers: { cookie: patCookie },
    });
    const patOtps = (await patOtpsRes.json()) as { items: PatientConsentOtpPatientDTO[] };
    expect(patOtps.items[0]!.otp_code_preview).toMatch(/^\d{6}$/);

    const verRes = await fetch(
      `${srv.baseUrl}/api/v1/clinics/${srv.clinicSlug}/doctor/patients/${priPat.patient_id}/consent-otp/verify`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: docCookie },
        body: JSON.stringify({ otp_code: patOtps.items[0]!.otp_code_preview }),
      },
    );
    expect(verRes.status).toBe(200);

    const allowedEnc = await fetch(
      `${srv.baseUrl}/api/v1/clinics/${srv.clinicSlug}/doctor/patients/${priPat.patient_id}/encounters`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: docCookie },
        body: JSON.stringify({
          discipline: "medical",
          chief_complaint: "Acute fever",
          examination_analysis: "Temp 102F",
          finalize_immediately: true,
        }),
      },
    );
    expect(allowedEnc.status).toBe(201);

    // 5. Emergency override on dependent patient also unlocks write & emits patient alert
    const overrideRes = await fetch(
      `${srv.baseUrl}/api/v1/clinics/${srv.clinicSlug}/doctor/patients/${depPat.patient_id}/emergency-override`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: docCookie },
        body: JSON.stringify({
          clinical_urgency: "unconscious",
          override_reason: "Brought to ER unconscious after trauma; family unreachable.",
        }),
      },
    );
    expect(overrideRes.status).toBe(201);

    const depCookie = await loginCookie(srv.baseUrl, "kiran@nammaarogya.test", "patient");
    const notifRes = await fetch(`${srv.baseUrl}/api/v1/portal/notifications`, {
      headers: { cookie: depCookie },
    });
    const notifs = (await notifRes.json()) as { items: UserNotificationDTO[] };
    expect(notifs.items.some((n) => n.category === "emergency_override")).toBe(true);
  });

  it("Module B: enforces 9-way portal isolation and supports Manager shifts, beds, admissions, nurse handovers & escalations", async () => {
    const srv = await startV3TestServer();
    const patUid = randomUUID();
    srv.auth.seedUser(patUid, "patientB@nammaarogya.test", "Patient B");
    const pat = srv.repo.seed(patUid, "patientB@nammaarogya.test", "Patient B");

    // 9-way isolation check: Manager cannot log into patient portal
    const badMgrLogin = await fetch(`${srv.baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "manager@nammaarogya.test",
        password: "StrongPassword#123",
        portal_role: "patient",
      }),
    });
    expect(badMgrLogin.status).toBe(403);

    const mgrCookie = await loginCookie(srv.baseUrl, "manager@nammaarogya.test", "manager");
    const docCookie = await loginCookie(srv.baseUrl, "doctor@nammaarogya.test", "doctor");
    const nurseCookie = await loginCookie(srv.baseUrl, "nurse@nammaarogya.test", "nurse");
    const patCookie = await loginCookie(srv.baseUrl, "patientB@nammaarogya.test", "patient");

    // Patient blocked from manager portal endpoints
    const patMgrTry = await fetch(`${srv.baseUrl}/api/v1/manager/workspace`, {
      headers: { cookie: patCookie },
    });
    expect(patMgrTry.status).toBe(403);

    // Manager creates shift and ICU bed
    const shiftRes = await fetch(`${srv.baseUrl}/api/v1/manager/shifts`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: mgrCookie },
      body: JSON.stringify({
        staff_user_id: srv.nurseUserId,
        ward_or_department: "ICU",
        shift_label: "morning",
        shift_date: "2026-12-27",
        status: "on_duty",
      }),
    });
    expect(shiftRes.status).toBe(201);

    const bedRes = await fetch(`${srv.baseUrl}/api/v1/manager/beds`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: mgrCookie },
      body: JSON.stringify({
        ward_name: "ICU",
        bed_code: "ICU-01",
        bed_type: "icu",
        daily_rate_paise: 450000,
      }),
    });
    expect(bedRes.status).toBe(201);
    const bed = (await bedRes.json()) as ClinicBedDTO;

    // Doctor admits patient into ICU-01, then discharges
    const admRes = await fetch(
      `${srv.baseUrl}/api/v1/clinics/${srv.clinicSlug}/doctor/patients/${pat.patient_id}/admissions`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: docCookie },
        body: JSON.stringify({
          bed_id: bed.id,
          ward_name: "ICU",
          admission_reason: "Post-operative cardiac monitoring",
        }),
      },
    );
    expect(admRes.status).toBe(201);
    const adm = (await admRes.json()) as PatientAdmissionDTO;

    const liveRes = await fetch(`${srv.baseUrl}/api/v1/manager/live-activity`, {
      headers: { cookie: mgrCookie },
    });
    const live = (await liveRes.json()) as LiveClinicActivityDTO;
    expect(live.occupied_beds_count).toBe(1);
    expect(live.active_admissions_count).toBe(1);

    const disRes = await fetch(
      `${srv.baseUrl}/api/v1/clinics/${srv.clinicSlug}/doctor/admissions/${adm.id}/discharge`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: docCookie },
        body: JSON.stringify({ discharge_notes: "Vitals stable." }),
      },
    );
    expect(disRes.status).toBe(200);

    // Nurse creates handover & acknowledges; escalates overdue task
    const handRes = await fetch(`${srv.baseUrl}/api/v1/nurse/handovers`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: nurseCookie },
      body: JSON.stringify({
        ward_name: "ICU",
        shift_label: "morning",
        pending_task_count: 1,
        handover_notes: "Monitor SpO2 every 2 hours.",
      }),
    });
    expect(handRes.status).toBe(201);
    const handover = (await handRes.json()) as NurseHandoverDTO;

    const ackRes = await fetch(`${srv.baseUrl}/api/v1/nurse/handovers/${handover.id}/acknowledge`, {
      method: "POST",
      headers: { cookie: nurseCookie },
    });
    expect(ackRes.status).toBe(200);
    expect(((await ackRes.json()) as NurseHandoverDTO).acknowledged_at).toBeTruthy();

    const taskId = randomUUID();
    srv.managerRepo.nurseTaskIds.add(taskId);
    const escRes = await fetch(`${srv.baseUrl}/api/v1/nurse/tasks/${taskId}/escalate`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: nurseCookie },
      body: JSON.stringify({ severity: "critical", reason: "BP dropped below 85/55; doctor alerted." }),
    });
    expect(escRes.status).toBe(201);
  });

  it("Modules C & D: supports Pharmacy inventory, substitution approval, GST pharmacy bills, payroll, expenses & Owner P&L", async () => {
    const srv = await startV3TestServer();
    const patUid = randomUUID();
    srv.auth.seedUser(patUid, "patientCD@nammaarogya.test", "Patient CD");
    const pat = srv.repo.seed(patUid, "patientCD@nammaarogya.test", "Patient CD");

    const rxId = randomUUID();
    srv.pharmacyInventoryRepo.prescriptions.set(rxId, { id: rxId, patient_id: pat.patient_id });

    const pharmCookie = await loginCookie(srv.baseUrl, "chemist@nammaarogya.test", "pharmacist");
    const docCookie = await loginCookie(srv.baseUrl, "doctor@nammaarogya.test", "doctor");
    const mgrCookie = await loginCookie(srv.baseUrl, "manager@nammaarogya.test", "manager");
    const ownerCookie = await loginCookie(srv.baseUrl, "owner@nammaarogya.test", "owner");
    const patCookie = await loginCookie(srv.baseUrl, "patientCD@nammaarogya.test", "patient");

    // Module C: Inventory + Stock adjustment + Substitution approval
    const invRes = await fetch(`${srv.baseUrl}/api/v1/pharmacy/inventory`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: pharmCookie },
      body: JSON.stringify({
        medicine_name: "Amoxicillin 500mg",
        generic_name: "Amoxicillin",
        batch_number: "BATCH-26A",
        expiry_date: "2027-06-30",
        quantity_in_stock: 50,
        reorder_level: 15,
        unit_price_paise: 1200,
      }),
    });
    expect(invRes.status).toBe(201);
    const item = (await invRes.json()) as PharmacyInventoryItemDTO;

    const badAdj = await fetch(`${srv.baseUrl}/api/v1/pharmacy/inventory/${item.id}/adjust`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: pharmCookie },
      body: JSON.stringify({ quantity_delta: -60, reason: "Invalid dispense count" }),
    });
    expect(badAdj.status).toBe(422);

    const subReq = await fetch(`${srv.baseUrl}/api/v1/pharmacy/prescriptions/${rxId}/substitutions`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: pharmCookie },
      body: JSON.stringify({
        original_medicine: "Augmentin 625",
        proposed_medicine: "Moxikind-CV 625",
        reason: "Primary brand out of stock in clinic pharmacy.",
      }),
    });
    expect(subReq.status).toBe(201);
    const sub = (await subReq.json()) as PrescriptionSubstitutionDTO;

    const subRev = await fetch(
      `${srv.baseUrl}/api/v1/clinics/${srv.clinicSlug}/doctor/substitutions/${sub.id}/review`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: docCookie },
        body: JSON.stringify({ decision: "approved", reviewer_notes: "Bioequivalent approved." }),
      },
    );
    expect(subRev.status).toBe(200);
    expect(((await subRev.json()) as PrescriptionSubstitutionDTO).status).toBe("approved");

    // Module D: Pharmacy GST Bill -> Pay -> Immutable Lock + Patient Read-Only
    const billRes = await fetch(`${srv.baseUrl}/api/v1/pharmacy/bills`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: pharmCookie },
      body: JSON.stringify({
        namma_arogya_id: pat.namma_arogya_id,
        prescription_id: rxId,
        items: [
          {
            medicine_name: "Moxikind-CV 625",
            batch_number: "BATCH-26A",
            quantity: 2,
            unit_price_paise: 15000,
            gst_rate_bps: 1200,
          },
        ],
        mark_paid_immediately: false,
      }),
    });
    expect(billRes.status).toBe(201);
    const bill = (await billRes.json()) as PharmacyBillDTO;
    expect(bill.invoice_number).toMatch(/^PHM-/);
    expect(bill.subtotal_paise).toBe(30000);
    expect(bill.gst_total_paise).toBe(3600);
    expect(bill.total_paise).toBe(33600);

    const payRes = await fetch(`${srv.baseUrl}/api/v1/pharmacy/bills/${bill.id}/pay`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: pharmCookie },
      body: JSON.stringify({ payment_method: "upi", payment_reference: "UPI-PHM-901" }),
    });
    expect(payRes.status).toBe(200);

    const voidLocked = await fetch(`${srv.baseUrl}/api/v1/pharmacy/bills/${bill.id}/void`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: pharmCookie },
      body: JSON.stringify({ reason: "Attempt post-payment void" }),
    });
    expect(voidLocked.status).toBe(409);

    const patBills = await fetch(`${srv.baseUrl}/api/v1/portal/pharmacy-bills`, {
      headers: { cookie: patCookie },
    });
    expect(patBills.status).toBe(200);
    expect(((await patBills.json()) as { items: PharmacyBillDTO[] }).items).toHaveLength(1);

    const patPostBill = await fetch(`${srv.baseUrl}/api/v1/portal/pharmacy-bills`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: patCookie },
      body: JSON.stringify({}),
    });
    expect(patPostBill.status).toBe(403);

    // Module D: Payroll & Expenses + Owner Financial Analytics P&L
    const prRes = await fetch(`${srv.baseUrl}/api/v1/manager/payroll`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: mgrCookie },
      body: JSON.stringify({
        staff_user_id: srv.nurseUserId,
        pay_period: "2026-12",
        base_salary_paise: 3000000,
        allowances_paise: 200000,
        deductions_paise: 100000,
      }),
    });
    expect(prRes.status).toBe(201);
    const pr = (await prRes.json()) as StaffPayrollDTO;
    expect(pr.net_pay_paise).toBe(3100000);

    await fetch(`${srv.baseUrl}/api/v1/manager/payroll/${pr.id}/pay`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: mgrCookie },
      body: JSON.stringify({ payment_reference: "NEFT-DEC26-01" }),
    });

    const expRes = await fetch(`${srv.baseUrl}/api/v1/owner/facilities/${srv.clinicId}/expenses`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({
        category: "supplies",
        vendor_name: "MedSupply Bengaluru",
        description: "Sterile surgical gloves",
        amount_paise: 500000,
        expense_date: "2026-12-26",
      }),
    });
    expect(expRes.status).toBe(201);
    const exp = (await expRes.json()) as ClinicExpenseDTO;

    await fetch(
      `${srv.baseUrl}/api/v1/owner/facilities/${srv.clinicId}/expenses/${exp.id}/review`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({ decision: "approved" }),
      },
    );

    const pnlRes = await fetch(`${srv.baseUrl}/api/v1/owner/analytics/financials`, {
      headers: { cookie: ownerCookie },
    });
    expect(pnlRes.status).toBe(200);
    const pnl = (await pnlRes.json()) as OwnerFinancialAnalyticsDTO;
    expect(pnl.total_pharmacy_revenue_paise).toBe(33600);
    expect(pnl.total_payroll_paid_paise).toBe(3100000);
    expect(pnl.total_expenses_approved_paise).toBe(500000);
  });

  it("Module E: supports Platform Admin governance, doctor Rx templates & read-only patient referrals", async () => {
    const srv = await startV3TestServer();
    const patUid = randomUUID();
    srv.auth.seedUser(patUid, "patientE@nammaarogya.test", "Patient E");
    const pat = srv.repo.seed(patUid, "patientE@nammaarogya.test", "Patient E");

    const adminCookie = await loginCookie(srv.baseUrl, "admin@nammaarogya.test", "platform_admin");
    const docCookie = await loginCookie(srv.baseUrl, "doctor@nammaarogya.test", "doctor");
    const patCookie = await loginCookie(srv.baseUrl, "patientE@nammaarogya.test", "patient");

    // Non-admin blocked from /api/v1/platform/*
    const docTryAdmin = await fetch(`${srv.baseUrl}/api/v1/platform/workspace`, {
      headers: { cookie: docCookie },
    });
    expect(docTryAdmin.status).toBe(403);

    // Platform Admin approves pending clinic verification
    const wsRes = await fetch(`${srv.baseUrl}/api/v1/platform/workspace`, {
      headers: { cookie: adminCookie },
    });
    expect(wsRes.status).toBe(200);

    const revRes = await fetch(`${srv.baseUrl}/api/v1/platform/verifications/review`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: adminCookie },
      body: JSON.stringify({
        entity_type: "clinic",
        entity_id: srv.clinicId,
        decision: "verified",
      }),
    });
    expect(revRes.status).toBe(200);
    expect(((await revRes.json()) as VerificationQueueItemDTO).status).toBe("active");

    // Doctor Rx Template create -> list -> delete
    const tplRes = await fetch(
      `${srv.baseUrl}/api/v1/clinics/${srv.clinicSlug}/doctor/templates`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: docCookie },
        body: JSON.stringify({
          template_name: "Viral URI Protocol",
          specialty: "General Medicine",
          notes: "Hydration + rest",
          items: [
            {
              medicine_name: "Paracetamol 650mg",
              dosage: "1 tab",
              frequency: "SOS",
              duration: "3 days",
              instructions: "After meals",
            },
          ],
        }),
      },
    );
    expect(tplRes.status).toBe(201);
    const tpl = (await tplRes.json()) as DoctorRxTemplateDTO;

    const tplDel = await fetch(
      `${srv.baseUrl}/api/v1/clinics/${srv.clinicSlug}/doctor/templates/${tpl.id}`,
      { method: "DELETE", headers: { cookie: docCookie } },
    );
    expect(tplDel.status).toBe(200);

    // Doctor creates specialist referral -> patient sees read-only -> patient POST blocked
    const refRes = await fetch(
      `${srv.baseUrl}/api/v1/clinics/${srv.clinicSlug}/doctor/patients/${pat.patient_id}/referrals`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: docCookie },
        body: JSON.stringify({
          target_specialty: "Cardiology",
          urgency: "urgent",
          reason: "Persistent ECG abnormality requires cardiology evaluation.",
        }),
      },
    );
    expect(refRes.status).toBe(201);

    const patRefGet = await fetch(`${srv.baseUrl}/api/v1/portal/referrals`, {
      headers: { cookie: patCookie },
    });
    expect(patRefGet.status).toBe(200);
    expect(((await patRefGet.json()) as { items: PatientReferralDTO[] }).items).toHaveLength(1);

    const patRefPost = await fetch(`${srv.baseUrl}/api/v1/portal/referrals`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: patCookie },
      body: JSON.stringify({}),
    });
    expect(patRefPost.status).toBe(403);
  });

  it("Module F: Health Insurance Loop links Patient, Doctor fracture/disease clearance, and IRDAI Insurer with 10-way isolation", async () => {
    const srv = await startV3TestServer();
    const patUid = randomUUID();
    srv.auth.seedUser(patUid, "patientF@nammaarogya.test", "Patient F");
    const pat = srv.repo.seed(patUid, "patientF@nammaarogya.test", "Patient F");
    const fractureEntryId = randomUUID();
    srv.insuranceRepo.unresolved.set(pat.patient_id, [
      {
        history_entry_id: fractureEntryId,
        category: "medical_condition",
        title: "Left Radius Distal Fracture",
        clinical_status: "active",
        recorded_date: "2026-10-15",
        authoring_clinic_name: "Indiranagar Clinic",
        authoring_doctor_name: "Dr. Meera Nair",
      },
    ]);

    // 1. Insurer self-registration + 10-way portal isolation
    const regInsRes = await fetch(`${srv.baseUrl}/api/v1/auth/insurer/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        company_name: "Namma Suraksha Health Insurance Ltd",
        underwriter_full_name: "Vikram Shetty",
        email: "underwriter@nammasuraksha.test",
        contact_phone: "+918040001234",
        irdai_registration_number: "IRDAI-KA-2026-09",
        password: "StrongPassword#123",
      }),
    });
    expect(regInsRes.status).toBe(201);
    const regInsJson = (await regInsRes.json()) as {
      portal_role: string;
      insurer: InsurerProfileDTO;
    };
    expect(regInsJson.portal_role).toBe("insurer");

    // Insurer cannot sign into Patient Portal
    const badInsLogin = await fetch(`${srv.baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "underwriter@nammasuraksha.test",
        password: "StrongPassword#123",
        portal_role: "patient",
      }),
    });
    expect(badInsLogin.status).toBe(403);

    const insCookie = await loginCookie(srv.baseUrl, "underwriter@nammasuraksha.test", "insurer");
    const docCookie = await loginCookie(srv.baseUrl, "doctor@nammaarogya.test", "doctor");
    const patCookie = await loginCookie(srv.baseUrl, "patientF@nammaarogya.test", "patient");

    // Patient blocked from insurer portal
    const patInsTry = await fetch(`${srv.baseUrl}/api/v1/insurance/workspace`, {
      headers: { cookie: patCookie },
    });
    expect(patInsTry.status).toBe(403);

    // 2. Insurer creates a health insurance plan requiring zero active conditions
    const planRes = await fetch(`${srv.baseUrl}/api/v1/insurance/plans`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: insCookie },
      body: JSON.stringify({
        plan_code: "AROGYA-SHIELD-5L",
        plan_name: "Arogya Shield 5 Lakh Cover",
        sum_insured_paise: 50_000_000,
        base_annual_premium_paise: 950_000,
        waiting_period_days: 30,
        requires_zero_active_conditions: true,
      }),
    });
    expect(planRes.status).toBe(201);
    const plan = (await planRes.json()) as InsurancePlanDTO;

    // 3. Patient checks insurance readiness -> NOT clear because fracture is still active
    const readyBeforeRes = await fetch(`${srv.baseUrl}/api/v1/portal/insurance/readiness`, {
      headers: { cookie: patCookie },
    });
    const readyBefore = (await readyBeforeRes.json()) as PatientInsuranceReadinessDTO;
    expect(readyBefore.is_clear_for_standard_underwriting).toBe(false);
    expect(readyBefore.unresolved_conditions).toHaveLength(1);

    // 4. Patient initiates consented underwriting request -> awaiting doctor clearance
    const uwReqRes = await fetch(`${srv.baseUrl}/api/v1/portal/insurance/requests`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: patCookie },
      body: JSON.stringify({
        insurer_user_id: regInsJson.insurer.user_id,
        plan_id: plan.id,
        patient_consent_accepted: true,
      }),
    });
    expect(uwReqRes.status).toBe(201);
    const uwReq = (await uwReqRes.json()) as UnderwritingRequestDTO;
    expect(uwReq.status).toBe("pending_doctor_clearance");

    // 5. Doctor CANNOT issue 'cleared_no_active_conditions' while fracture remains unresolved
    const premClrn = await fetch(
      `${srv.baseUrl}/api/v1/clinics/${srv.clinicSlug}/doctor/patients/${pat.patient_id}/insurance-clearance`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: docCookie },
        body: JSON.stringify({
          clearance_status: "cleared_no_active_conditions",
          clinical_remarks: "Attempting premature clearance.",
        }),
      },
    );
    expect(premClrn.status).toBe(409);

    // 6. Insurer CANNOT mark 'eligible' without doctor clearance certificate
    const premDec = await fetch(`${srv.baseUrl}/api/v1/insurance/requests/${uwReq.id}/decision`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: insCookie },
      body: JSON.stringify({
        decision: "eligible",
        underwriter_notes: "Trying to skip doctor verification",
      }),
    });
    expect(premDec.status).toBe(409);

    // 7. Doctor certifies fracture healed -> issues immutable Clearance Certificate -> request auto-advances
    const resCond = await fetch(
      `${srv.baseUrl}/api/v1/clinics/${srv.clinicSlug}/doctor/patients/${pat.patient_id}/history-entries/${fractureEntryId}/resolve`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: docCookie },
        body: JSON.stringify({
          resolution_status: "healed",
          clinical_verification_notes: "Follow-up X-ray confirms full bone union and normal range of motion.",
        }),
      },
    );
    expect(resCond.status).toBe(201);

    const clrnRes = await fetch(
      `${srv.baseUrl}/api/v1/clinics/${srv.clinicSlug}/doctor/patients/${pat.patient_id}/insurance-clearance`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: docCookie },
        body: JSON.stringify({
          clearance_status: "cleared_no_active_conditions",
          clinical_remarks: "All fractures fully healed; no active acute or chronic conditions.",
          valid_days: 90,
        }),
      },
    );
    expect(clrnRes.status).toBe(201);
    const cert = (await clrnRes.json()) as InsuranceClearanceCertificateDTO;
    expect(cert.certificate_number).toMatch(/^CLRN-/);

    // 8. Insurer sees clearance certificate -> approves 'eligible' -> purchase-ready quoted policy created
    const wsRes = await fetch(`${srv.baseUrl}/api/v1/insurance/workspace`, {
      headers: { cookie: insCookie },
    });
    const ws = (await wsRes.json()) as InsurerWorkspaceDTO;
    expect(ws.underwriting_requests[0]!.status).toBe("pending_insurer_review");
    expect(ws.underwriting_requests[0]!.certificate_number).toBe(cert.certificate_number);

    const decRes = await fetch(`${srv.baseUrl}/api/v1/insurance/requests/${uwReq.id}/decision`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: insCookie },
      body: JSON.stringify({
        decision: "eligible",
        underwriter_notes: "Verified zero active conditions per CLRN certificate.",
        quoted_annual_premium_paise: 950_000,
      }),
    });
    expect(decRes.status).toBe(200);

    const readyAfterRes = await fetch(`${srv.baseUrl}/api/v1/portal/insurance/readiness`, {
      headers: { cookie: patCookie },
    });
    const readyAfter = (await readyAfterRes.json()) as PatientInsuranceReadinessDTO;
    expect(readyAfter.is_clear_for_standard_underwriting).toBe(true);
    expect(readyAfter.policies).toHaveLength(1);
    expect(readyAfter.policies[0]!.policy_number).toMatch(/^POL-/);
    expect(readyAfter.policies[0]!.status).toBe("quoted");

    // 9. Consent revocation removes request from insurer workspace immediately
    const revRes = await fetch(
      `${srv.baseUrl}/api/v1/portal/insurance/requests/${uwReq.id}/revoke`,
      { method: "POST", headers: { cookie: patCookie } },
    );
    expect(revRes.status).toBe(200);
    const wsAfterRev = (await (
      await fetch(`${srv.baseUrl}/api/v1/insurance/workspace`, { headers: { cookie: insCookie } })
    ).json()) as InsurerWorkspaceDTO;
    expect(wsAfterRev.underwriting_requests).toHaveLength(0);
  });
});
