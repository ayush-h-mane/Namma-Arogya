/**
 * Modular HTTP route dispatcher for Namma Arogya V3 Modules A–E:
 * - Module A: Patient family links, Write-Consent OTPs, Emergency Overrides, Notifications
 * - Module B: Manager Portal (8th portal), Staff Shifts, Wards/Beds, Admissions, Nurse Handovers & Escalations
 * - Module C: Pharmacy Inventory, Batch/Expiry & Doctor Substitution Approvals
 * - Module D: Phase 2 Financials (Pharmacy Bills, Payroll, Hospital Expenses, Owner P&L Analytics)
 * - Module E: Platform Admin Governance (9th portal), Doctor Rx Templates & Cross-Clinic Referrals
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import type { ZodError } from "zod";

import type { ApiAppDependencies } from "./app.js";
import type { CircuitBreakerRegistry } from "./circuitBreaker.js";
import { isFieldEncryptionConfigured } from "./fieldCrypto.js";
import { executeIdempotent, type IdempotencyStore } from "./idempotency.js";
import type { BackgroundJobQueue } from "./jobQueue.js";
import { OwnerPortalError } from "./ownerRepository.js";
import { paginateArray, parsePaginationParams } from "./pagination.js";
import { getRbacPolicyMatrixSummary } from "./rbac.js";
import type { StatelessCache } from "./redisCache.js";
import type { SecurityShield } from "./securityShield.js";
import type { LatencyHistogram } from "./telemetry.js";
import {
  AdjustPharmacyStockSchema,
  CreateClinicBedSchema,
  CreateClinicExpenseSchema,
  CreateDoctorRxTemplateSchema,
  CreateEmergencyOverrideSchema,
  CreateFamilyLinkSchema,
  CreateInsurancePlanSchema,
  CreateNurseHandoverSchema,
  CreatePatientAdmissionSchema,
  CreatePatientReferralSchema,
  CreatePayrollRecordSchema,
  CreatePharmacyBillSchema,
  CreateSubstitutionRequestSchema,
  CreateUnderwritingRequestSchema,
  DischargeAdmissionSchema,
  EscalateNurseTaskSchema,
  IssueInsuranceClearanceSchema,
  MarkPayrollPaidSchema,
  RecordBillPaymentSchema,
  RecordUnderwritingDecisionSchema,
  RequestWriteConsentOtpSchema,
  ResolvePatientConditionSchema,
  ReviewClinicExpenseSchema,
  ReviewPlatformVerificationSchema,
  ReviewSubstitutionRequestSchema,
  UnblockIpsSchema,
  UpdateBedStatusSchema,
  UpdateReferralStatusSchema,
  UpdateShiftStatusSchema,
  UpsertPharmacyInventorySchema,
  UpsertStaffShiftSchema,
  VerifyWriteConsentOtpSchema,
  VoidPharmacyBillSchema,
} from "./schemas.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PORTAL_FAMILY_REVOKE_RE = /^\/api\/v1\/portal\/family\/([^/]+)\/revoke$/;
const PORTAL_NOTIF_READ_RE = /^\/api\/v1\/portal\/notifications\/([^/]+)\/read$/;
const PORTAL_INSURANCE_REQ_REVOKE_RE =
  /^\/api\/v1\/portal\/insurance\/requests\/([^/]+)\/revoke$/;

const DOC_INSURANCE_STATUS_RE =
  /^\/api\/v1\/clinics\/([^/]+)\/doctor\/patients\/([^/]+)\/insurance-status$/;
const DOC_HISTORY_RESOLVE_RE =
  /^\/api\/v1\/clinics\/([^/]+)\/doctor\/patients\/([^/]+)\/history-entries\/([^/]+)\/resolve$/;
const DOC_INSURANCE_CLEARANCE_RE =
  /^\/api\/v1\/clinics\/([^/]+)\/doctor\/patients\/([^/]+)\/insurance-clearance$/;
const INSURANCE_DECISION_RE =
  /^\/api\/v1\/insurance\/requests\/([^/]+)\/decision$/;

const DOC_CONSENT_OTP_REQ_RE =
  /^\/api\/v1\/clinics\/([^/]+)\/doctor\/patients\/([^/]+)\/consent-otp\/request$/;
const DOC_CONSENT_OTP_VER_RE =
  /^\/api\/v1\/clinics\/([^/]+)\/doctor\/patients\/([^/]+)\/consent-otp\/verify$/;
const DOC_EMERGENCY_OVERRIDE_RE =
  /^\/api\/v1\/clinics\/([^/]+)\/doctor\/patients\/([^/]+)\/emergency-override$/;
const DOC_ADMISSIONS_LIST_RE = /^\/api\/v1\/clinics\/([^/]+)\/doctor\/admissions$/;
const DOC_ADMISSION_CREATE_RE =
  /^\/api\/v1\/clinics\/([^/]+)\/doctor\/patients\/([^/]+)\/admissions$/;
const DOC_ADMISSION_DISCHARGE_RE =
  /^\/api\/v1\/clinics\/([^/]+)\/doctor\/admissions\/([^/]+)\/discharge$/;
const DOC_BEDS_RE = /^\/api\/v1\/clinics\/([^/]+)\/doctor\/beds$/;
const DOC_ESCALATIONS_RE = /^\/api\/v1\/clinics\/([^/]+)\/doctor\/escalations$/;
const DOC_SUBSTITUTIONS_RE = /^\/api\/v1\/clinics\/([^/]+)\/doctor\/substitutions$/;
const DOC_SUBSTITUTION_REVIEW_RE =
  /^\/api\/v1\/clinics\/([^/]+)\/doctor\/substitutions\/([^/]+)\/review$/;
const DOC_TEMPLATES_RE = /^\/api\/v1\/clinics\/([^/]+)\/doctor\/templates$/;
const DOC_TEMPLATE_DELETE_RE = /^\/api\/v1\/clinics\/([^/]+)\/doctor\/templates\/([^/]+)$/;
const DOC_REFERRALS_RE = /^\/api\/v1\/clinics\/([^/]+)\/doctor\/referrals$/;
const DOC_REFERRAL_CREATE_RE =
  /^\/api\/v1\/clinics\/([^/]+)\/doctor\/patients\/([^/]+)\/referrals$/;
const DOC_REFERRAL_PATCH_RE = /^\/api\/v1\/clinics\/([^/]+)\/doctor\/referrals\/([^/]+)$/;

const MANAGER_SHIFT_PATCH_RE = /^\/api\/v1\/manager\/shifts\/([^/]+)$/;
const MANAGER_BED_PATCH_RE = /^\/api\/v1\/manager\/beds\/([^/]+)$/;
const MANAGER_PAYROLL_PAY_RE = /^\/api\/v1\/manager\/payroll\/([^/]+)\/pay$/;
const MANAGER_EXPENSE_REVIEW_RE = /^\/api\/v1\/manager\/expenses\/([^/]+)\/review$/;

const NURSE_HANDOVER_ACK_RE = /^\/api\/v1\/nurse\/handovers\/([^/]+)\/acknowledge$/;
const NURSE_TASK_ESCALATE_RE = /^\/api\/v1\/nurse\/tasks\/([^/]+)\/escalate$/;

const PHARMACY_INV_ADJUST_RE = /^\/api\/v1\/pharmacy\/inventory\/([^/]+)\/adjust$/;
const PHARMACY_SUB_CREATE_RE =
  /^\/api\/v1\/pharmacy\/prescriptions\/([^/]+)\/substitutions$/;
const PHARMACY_BILL_PAY_RE = /^\/api\/v1\/pharmacy\/bills\/([^/]+)\/pay$/;
const PHARMACY_BILL_VOID_RE = /^\/api\/v1\/pharmacy\/bills\/([^/]+)\/void$/;

const OWNER_FACILITY_PAYROLL_RE = /^\/api\/v1\/owner\/facilities\/([^/]+)\/payroll$/;
const OWNER_FACILITY_PAYROLL_PAY_RE =
  /^\/api\/v1\/owner\/facilities\/([^/]+)\/payroll\/([^/]+)\/pay$/;
const OWNER_FACILITY_EXPENSES_RE = /^\/api\/v1\/owner\/facilities\/([^/]+)\/expenses$/;
const OWNER_FACILITY_EXPENSE_REVIEW_RE =
  /^\/api\/v1\/owner\/facilities\/([^/]+)\/expenses\/([^/]+)\/review$/;
const PLATFORM_SECURITY_EVENT_RESOLVE_RE =
  /^\/api\/v1\/platform\/security-events\/([^/]+)\/resolve$/;

export interface V3RouteHelpers {
  readonly req: IncomingMessage;
  readonly res: ServerResponse;
  readonly method: string;
  readonly pathname: string;
  readonly urlObj: URL;
  readonly requestId: string;
  readonly clientIp: string;
  readonly deps: ApiAppDependencies;
  readonly securityShield?: SecurityShield;
  readonly cache?: StatelessCache;
  readonly idempotencyStore?: IdempotencyStore;
  readonly jobQueue?: BackgroundJobQueue;
  readonly latencyHistogram?: LatencyHistogram;
  readonly circuitBreakers?: CircuitBreakerRegistry;
  readonly getHeader: (req: IncomingMessage, name: string) => string;
  readonly readJsonBody: (req: IncomingMessage) => Promise<unknown>;
  readonly sendJson: (res: ServerResponse, status: number, body: unknown, requestId: string) => void;
  readonly sendProblem: (
    res: ServerResponse,
    params: {
      status: number;
      code: string;
      title: string;
      detail: string;
      instance: string;
      requestId: string;
    },
  ) => void;
  readonly formatZodError: (err: ZodError) => string;
}

export async function handleV3Routes(ctx: V3RouteHelpers): Promise<boolean> {
  const {
    req,
    res,
    method,
    pathname,
    urlObj,
    requestId,
    clientIp,
    deps,
    getHeader,
    readJsonBody,
    sendJson,
    sendProblem,
    formatZodError,
  } = ctx;

  const requireAuth = async (detail: string) => {
    const user = await deps.auth.getAuthenticatedUser(getHeader(req, "cookie"));
    if (!user) {
      sendProblem(res, {
        status: 401,
        code: "UNAUTHORIZED",
        title: "Authentication required",
        detail,
        instance: pathname,
        requestId,
      });
      return null;
    }
    return user;
  };

  const failUnavailable = (code: string, title: string, detail: string) => {
    sendProblem(res, { status: 503, code, title, detail, instance: pathname, requestId });
  };

  const failValidation = (err: ZodError) => {
    sendProblem(res, {
      status: 422,
      code: "VALIDATION_ERROR",
      title: "Validation failed",
      detail: formatZodError(err),
      instance: pathname,
      requestId,
    });
  };

  const assertOwnedFacility = async (ownerUserId: string, clinicId: string): Promise<void> => {
    const owned = await deps.ownerRepo!.listOwnedFacilities(ownerUserId);
    if (!owned.some((f) => f.clinic_id === clinicId)) {
      throw new OwnerPortalError(
        403,
        "OWNER_FACILITY_FORBIDDEN",
        "Facility access denied",
        "You do not own this clinic / hospital.",
      );
    }
  };

  // =========================================================================
  // MODULE A: PATIENT PORTAL FAMILY, OTPs, OVERRIDES, NOTIFICATIONS & V3 READS
  // =========================================================================
  if (pathname === "/api/v1/portal/family" && (method === "GET" || method === "POST")) {
    const user = await requireAuth("Sign in to manage linked family members.");
    if (!user) return true;
    if (!deps.consentFamilyRepo) {
      failUnavailable("CONSENT_FAMILY_UNAVAILABLE", "Service unavailable", "Module A not configured.");
      return true;
    }
    if (method === "GET") {
      const items = await deps.consentFamilyRepo.listFamilyLinks(user.id);
      sendJson(res, 200, { items }, requestId);
      return true;
    }
    const parsed = CreateFamilyLinkSchema.safeParse(await readJsonBody(req));
    if (!parsed.success) {
      failValidation(parsed.error);
      return true;
    }
    const created = await deps.consentFamilyRepo.createFamilyLink({
      userId: user.id,
      dependentNammaArogyaId: parsed.data.dependent_namma_arogya_id,
      relationship: parsed.data.relationship,
      canViewRecords: parsed.data.can_view_records,
      canApproveEmergency: parsed.data.can_approve_emergency,
      requestId,
      clientIp,
    });
    sendJson(res, 201, created, requestId);
    return true;
  }

  const famRevokeMatch = method === "POST" ? pathname.match(PORTAL_FAMILY_REVOKE_RE) : null;
  if (famRevokeMatch?.[1]) {
    const user = await requireAuth("Sign in to revoke family links.");
    if (!user) return true;
    if (!deps.consentFamilyRepo) {
      failUnavailable("CONSENT_FAMILY_UNAVAILABLE", "Service unavailable", "Module A not configured.");
      return true;
    }
    const linkId = decodeURIComponent(famRevokeMatch[1]);
    if (!UUID_RE.test(linkId)) {
      sendProblem(res, {
        status: 404,
        code: "FAMILY_LINK_NOT_FOUND",
        title: "Not found",
        detail: "Invalid family link ID.",
        instance: pathname,
        requestId,
      });
      return true;
    }
    const updated = await deps.consentFamilyRepo.revokeFamilyLink({
      userId: user.id,
      linkId,
      requestId,
      clientIp,
    });
    sendJson(res, 200, updated, requestId);
    return true;
  }

  if (pathname === "/api/v1/portal/consent-otps" && method === "GET") {
    const user = await requireAuth("Sign in to view consultation consent OTPs.");
    if (!user) return true;
    if (!deps.consentFamilyRepo) {
      failUnavailable("CONSENT_FAMILY_UNAVAILABLE", "Service unavailable", "Module A not configured.");
      return true;
    }
    const items = await deps.consentFamilyRepo.listPatientPendingOtps(user.id);
    sendJson(res, 200, { items }, requestId);
    return true;
  }

  if (pathname === "/api/v1/portal/emergency-overrides" && method === "GET") {
    const user = await requireAuth("Sign in to view emergency override logs.");
    if (!user) return true;
    if (!deps.consentFamilyRepo) {
      failUnavailable("CONSENT_FAMILY_UNAVAILABLE", "Service unavailable", "Module A not configured.");
      return true;
    }
    const items = await deps.consentFamilyRepo.listEmergencyOverridesForPatient(user.id);
    sendJson(res, 200, { items }, requestId);
    return true;
  }

  if (pathname === "/api/v1/portal/notifications" && method === "GET") {
    const user = await requireAuth("Sign in to view notifications.");
    if (!user) return true;
    if (!deps.consentFamilyRepo) {
      failUnavailable("CONSENT_FAMILY_UNAVAILABLE", "Service unavailable", "Module A not configured.");
      return true;
    }
    const items = await deps.consentFamilyRepo.listNotifications(user.id);
    sendJson(res, 200, { items }, requestId);
    return true;
  }

  const notifReadMatch = method === "POST" ? pathname.match(PORTAL_NOTIF_READ_RE) : null;
  if (notifReadMatch?.[1]) {
    const user = await requireAuth("Sign in to update notifications.");
    if (!user) return true;
    if (!deps.consentFamilyRepo) {
      failUnavailable("CONSENT_FAMILY_UNAVAILABLE", "Service unavailable", "Module A not configured.");
      return true;
    }
    const notificationId = decodeURIComponent(notifReadMatch[1]);
    if (!UUID_RE.test(notificationId)) {
      sendProblem(res, {
        status: 404,
        code: "NOTIFICATION_NOT_FOUND",
        title: "Not found",
        detail: "Invalid notification ID.",
        instance: pathname,
        requestId,
      });
      return true;
    }
    const updated = await deps.consentFamilyRepo.markNotificationRead({
      userId: user.id,
      notificationId,
    });
    sendJson(res, 200, updated, requestId);
    return true;
  }

  if (pathname === "/api/v1/portal/pharmacy-bills") {
    const user = await requireAuth("Sign in to view pharmacy receipts.");
    if (!user) return true;
    if (method !== "GET") {
      sendProblem(res, {
        status: 403,
        code: "PATIENT_BILLING_READ_ONLY",
        title: "Read-only billing access",
        detail: "Patients cannot create, pay, edit, or void pharmacy bills directly.",
        instance: pathname,
        requestId,
      });
      return true;
    }
    if (!deps.financialsRepo) {
      failUnavailable("FINANCIALS_UNAVAILABLE", "Service unavailable", "Financials module not configured.");
      return true;
    }
    const items = await deps.financialsRepo.listPatientPharmacyBills(user.id);
    sendJson(res, 200, { items }, requestId);
    return true;
  }

  if (pathname === "/api/v1/portal/referrals") {
    const user = await requireAuth("Sign in to view specialist referrals.");
    if (!user) return true;
    if (method !== "GET") {
      sendProblem(res, {
        status: 403,
        code: "PATIENT_CLINICAL_READ_ONLY",
        title: "Read-only clinical record",
        detail: "Patients cannot modify referrals.",
        instance: pathname,
        requestId,
      });
      return true;
    }
    if (!deps.platformRepo) {
      failUnavailable("PLATFORM_UNAVAILABLE", "Service unavailable", "Referrals module not configured.");
      return true;
    }
    const items = await deps.platformRepo.listPatientReferrals(user.id);
    sendJson(res, 200, { items }, requestId);
    return true;
  }

  // =========================================================================
  // DOCTOR V3 ROUTES (CONSENT OTP, OVERRIDE, ADMISSIONS, BEDS, SUBSTITUTIONS, TEMPLATES, REFERRALS)
  // =========================================================================
  const docOtpReq = method === "POST" ? pathname.match(DOC_CONSENT_OTP_REQ_RE) : null;
  if (docOtpReq?.[1] && docOtpReq[2]) {
    const user = await requireAuth("Sign in as a verified doctor.");
    if (!user) return true;
    const ws = await deps.doctorRepo.requireActiveClinicWorkspace({
      userId: user.id,
      clinicIdOrSlug: decodeURIComponent(docOtpReq[1]),
      requestId,
      clientIp,
    });
    const patientId = decodeURIComponent(docOtpReq[2]);
    if (!UUID_RE.test(patientId)) {
      sendProblem(res, {
        status: 404,
        code: "PATIENT_NOT_FOUND",
        title: "Not found",
        detail: "Invalid patient ID.",
        instance: pathname,
        requestId,
      });
      return true;
    }
    if (!deps.consentFamilyRepo) {
      failUnavailable("CONSENT_FAMILY_UNAVAILABLE", "Service unavailable", "Module A not configured.");
      return true;
    }
    const parsed = RequestWriteConsentOtpSchema.safeParse(await readJsonBody(req));
    if (!parsed.success) {
      failValidation(parsed.error);
      return true;
    }
    const result = await deps.consentFamilyRepo.requestWriteConsentOtp({
      doctorUserId: user.id,
      clinicId: ws.activeSession.clinic_id,
      patientId,
      purpose: parsed.data.purpose,
      requestId,
      clientIp,
    });
    sendJson(res, 201, result, requestId);
    return true;
  }

  const docOtpVer = method === "POST" ? pathname.match(DOC_CONSENT_OTP_VER_RE) : null;
  if (docOtpVer?.[1] && docOtpVer[2]) {
    const user = await requireAuth("Sign in as a verified doctor.");
    if (!user) return true;
    const ws = await deps.doctorRepo.requireActiveClinicWorkspace({
      userId: user.id,
      clinicIdOrSlug: decodeURIComponent(docOtpVer[1]),
      requestId,
      clientIp,
    });
    const patientId = decodeURIComponent(docOtpVer[2]);
    if (!UUID_RE.test(patientId)) {
      sendProblem(res, {
        status: 404,
        code: "PATIENT_NOT_FOUND",
        title: "Not found",
        detail: "Invalid patient ID.",
        instance: pathname,
        requestId,
      });
      return true;
    }
    if (!deps.consentFamilyRepo) {
      failUnavailable("CONSENT_FAMILY_UNAVAILABLE", "Service unavailable", "Module A not configured.");
      return true;
    }
    const parsed = VerifyWriteConsentOtpSchema.safeParse(await readJsonBody(req));
    if (!parsed.success) {
      failValidation(parsed.error);
      return true;
    }
    const result = await deps.consentFamilyRepo.verifyWriteConsentOtp({
      doctorUserId: user.id,
      clinicId: ws.activeSession.clinic_id,
      patientId,
      otpCode: parsed.data.otp_code,
      requestId,
      clientIp,
    });
    sendJson(res, 200, result, requestId);
    return true;
  }

  const docOverride = method === "POST" ? pathname.match(DOC_EMERGENCY_OVERRIDE_RE) : null;
  if (docOverride?.[1] && docOverride[2]) {
    const user = await requireAuth("Sign in as a verified doctor.");
    if (!user) return true;
    const ws = await deps.doctorRepo.requireActiveClinicWorkspace({
      userId: user.id,
      clinicIdOrSlug: decodeURIComponent(docOverride[1]),
      requestId,
      clientIp,
    });
    const patientId = decodeURIComponent(docOverride[2]);
    if (!UUID_RE.test(patientId)) {
      sendProblem(res, {
        status: 404,
        code: "PATIENT_NOT_FOUND",
        title: "Not found",
        detail: "Invalid patient ID.",
        instance: pathname,
        requestId,
      });
      return true;
    }
    if (!deps.consentFamilyRepo) {
      failUnavailable("CONSENT_FAMILY_UNAVAILABLE", "Service unavailable", "Module A not configured.");
      return true;
    }
    const parsed = CreateEmergencyOverrideSchema.safeParse(await readJsonBody(req));
    if (!parsed.success) {
      failValidation(parsed.error);
      return true;
    }
    const created = await deps.consentFamilyRepo.createEmergencyOverride({
      doctorUserId: user.id,
      clinicId: ws.activeSession.clinic_id,
      patientId,
      clinicalUrgency: parsed.data.clinical_urgency,
      overrideReason: parsed.data.override_reason,
      requestId,
      clientIp,
    });
    sendJson(res, 201, created, requestId);
    return true;
  }

  const docAdmissionsList = method === "GET" ? pathname.match(DOC_ADMISSIONS_LIST_RE) : null;
  if (docAdmissionsList?.[1]) {
    const user = await requireAuth("Sign in as a verified doctor.");
    if (!user) return true;
    const ws = await deps.doctorRepo.requireActiveClinicWorkspace({
      userId: user.id,
      clinicIdOrSlug: decodeURIComponent(docAdmissionsList[1]),
      requestId,
      clientIp,
    });
    if (!deps.managerRepo) {
      failUnavailable("MANAGER_PORTAL_UNAVAILABLE", "Service unavailable", "Admissions module not configured.");
      return true;
    }
    const items = await deps.managerRepo.listClinicAdmissions({
      clinicId: ws.activeSession.clinic_id,
    });
    sendJson(res, 200, { items }, requestId);
    return true;
  }

  const docAdmissionCreate = method === "POST" ? pathname.match(DOC_ADMISSION_CREATE_RE) : null;
  if (docAdmissionCreate?.[1] && docAdmissionCreate[2]) {
    const user = await requireAuth("Sign in as a verified doctor.");
    if (!user) return true;
    const ws = await deps.doctorRepo.requireActiveClinicWorkspace({
      userId: user.id,
      clinicIdOrSlug: decodeURIComponent(docAdmissionCreate[1]),
      requestId,
      clientIp,
    });
    const patientId = decodeURIComponent(docAdmissionCreate[2]);
    if (!UUID_RE.test(patientId)) {
      sendProblem(res, {
        status: 404,
        code: "PATIENT_NOT_FOUND",
        title: "Not found",
        detail: "Invalid patient ID.",
        instance: pathname,
        requestId,
      });
      return true;
    }
    if (!deps.managerRepo) {
      failUnavailable("MANAGER_PORTAL_UNAVAILABLE", "Service unavailable", "Admissions module not configured.");
      return true;
    }
    const parsed = CreatePatientAdmissionSchema.safeParse(await readJsonBody(req));
    if (!parsed.success) {
      failValidation(parsed.error);
      return true;
    }
    const created = await deps.managerRepo.createPatientAdmission({
      doctorUserId: user.id,
      clinicId: ws.activeSession.clinic_id,
      patientId,
      bedId: parsed.data.bed_id,
      wardName: parsed.data.ward_name,
      admissionReason: parsed.data.admission_reason,
      requestId,
      clientIp,
    });
    sendJson(res, 201, created, requestId);
    return true;
  }

  const docAdmissionDischarge =
    method === "POST" ? pathname.match(DOC_ADMISSION_DISCHARGE_RE) : null;
  if (docAdmissionDischarge?.[1] && docAdmissionDischarge[2]) {
    const user = await requireAuth("Sign in as a verified doctor.");
    if (!user) return true;
    const ws = await deps.doctorRepo.requireActiveClinicWorkspace({
      userId: user.id,
      clinicIdOrSlug: decodeURIComponent(docAdmissionDischarge[1]),
      requestId,
      clientIp,
    });
    const admissionId = decodeURIComponent(docAdmissionDischarge[2]);
    if (!UUID_RE.test(admissionId)) {
      sendProblem(res, {
        status: 404,
        code: "ADMISSION_NOT_FOUND",
        title: "Not found",
        detail: "Invalid admission ID.",
        instance: pathname,
        requestId,
      });
      return true;
    }
    if (!deps.managerRepo) {
      failUnavailable("MANAGER_PORTAL_UNAVAILABLE", "Service unavailable", "Admissions module not configured.");
      return true;
    }
    const parsed = DischargeAdmissionSchema.safeParse(await readJsonBody(req));
    if (!parsed.success) {
      failValidation(parsed.error);
      return true;
    }
    const updated = await deps.managerRepo.dischargePatientAdmission({
      doctorUserId: user.id,
      clinicId: ws.activeSession.clinic_id,
      admissionId,
      dischargeNotes: parsed.data.discharge_notes,
      requestId,
      clientIp,
    });
    sendJson(res, 200, updated, requestId);
    return true;
  }

  const docBeds = method === "GET" ? pathname.match(DOC_BEDS_RE) : null;
  if (docBeds?.[1]) {
    const user = await requireAuth("Sign in as a verified doctor.");
    if (!user) return true;
    const ws = await deps.doctorRepo.requireActiveClinicWorkspace({
      userId: user.id,
      clinicIdOrSlug: decodeURIComponent(docBeds[1]),
      requestId,
      clientIp,
    });
    if (!deps.managerRepo) {
      failUnavailable("MANAGER_PORTAL_UNAVAILABLE", "Service unavailable", "Beds module not configured.");
      return true;
    }
    const items = await deps.managerRepo.listClinicBeds({
      actorUserId: user.id,
      clinicId: ws.activeSession.clinic_id,
    });
    sendJson(res, 200, { items }, requestId);
    return true;
  }

  const docEsc = method === "GET" ? pathname.match(DOC_ESCALATIONS_RE) : null;
  if (docEsc?.[1]) {
    const user = await requireAuth("Sign in as a verified doctor.");
    if (!user) return true;
    const ws = await deps.doctorRepo.requireActiveClinicWorkspace({
      userId: user.id,
      clinicIdOrSlug: decodeURIComponent(docEsc[1]),
      requestId,
      clientIp,
    });
    if (!deps.managerRepo) {
      failUnavailable("MANAGER_PORTAL_UNAVAILABLE", "Service unavailable", "Escalations module not configured.");
      return true;
    }
    const items = await deps.managerRepo.listClinicEscalations({
      clinicId: ws.activeSession.clinic_id,
    });
    sendJson(res, 200, { items }, requestId);
    return true;
  }

  const docSubs = method === "GET" ? pathname.match(DOC_SUBSTITUTIONS_RE) : null;
  if (docSubs?.[1]) {
    const user = await requireAuth("Sign in as a verified doctor.");
    if (!user) return true;
    const ws = await deps.doctorRepo.requireActiveClinicWorkspace({
      userId: user.id,
      clinicIdOrSlug: decodeURIComponent(docSubs[1]),
      requestId,
      clientIp,
    });
    if (!deps.pharmacyInventoryRepo) {
      failUnavailable("PHARMACY_INV_UNAVAILABLE", "Service unavailable", "Substitutions module not configured.");
      return true;
    }
    const items = await deps.pharmacyInventoryRepo.listDoctorSubstitutions({
      clinicId: ws.activeSession.clinic_id,
    });
    sendJson(res, 200, { items }, requestId);
    return true;
  }

  const docSubReview = method === "POST" ? pathname.match(DOC_SUBSTITUTION_REVIEW_RE) : null;
  if (docSubReview?.[1] && docSubReview[2]) {
    const user = await requireAuth("Sign in as a verified doctor.");
    if (!user) return true;
    const ws = await deps.doctorRepo.requireActiveClinicWorkspace({
      userId: user.id,
      clinicIdOrSlug: decodeURIComponent(docSubReview[1]),
      requestId,
      clientIp,
    });
    const subId = decodeURIComponent(docSubReview[2]);
    if (!UUID_RE.test(subId)) {
      sendProblem(res, {
        status: 404,
        code: "SUBSTITUTION_NOT_FOUND",
        title: "Not found",
        detail: "Invalid substitution ID.",
        instance: pathname,
        requestId,
      });
      return true;
    }
    if (!deps.pharmacyInventoryRepo) {
      failUnavailable("PHARMACY_INV_UNAVAILABLE", "Service unavailable", "Substitutions module not configured.");
      return true;
    }
    const parsed = ReviewSubstitutionRequestSchema.safeParse(await readJsonBody(req));
    if (!parsed.success) {
      failValidation(parsed.error);
      return true;
    }
    const updated = await deps.pharmacyInventoryRepo.reviewSubstitutionRequest({
      doctorUserId: user.id,
      clinicId: ws.activeSession.clinic_id,
      substitutionId: subId,
      decision: parsed.data.decision,
      reviewerNotes: parsed.data.reviewer_notes,
      requestId,
      clientIp,
    });
    sendJson(res, 200, updated, requestId);
    return true;
  }

  const docTemplates = (method === "GET" || method === "POST") ? pathname.match(DOC_TEMPLATES_RE) : null;
  if (docTemplates?.[1]) {
    const user = await requireAuth("Sign in as a verified doctor.");
    if (!user) return true;
    const ws = await deps.doctorRepo.requireActiveClinicWorkspace({
      userId: user.id,
      clinicIdOrSlug: decodeURIComponent(docTemplates[1]),
      requestId,
      clientIp,
    });
    if (!deps.platformRepo) {
      failUnavailable("PLATFORM_UNAVAILABLE", "Service unavailable", "Templates module not configured.");
      return true;
    }
    if (method === "GET") {
      const items = await deps.platformRepo.listDoctorTemplates({
        clinicId: ws.activeSession.clinic_id,
        doctorUserId: user.id,
      });
      sendJson(res, 200, { items }, requestId);
      return true;
    }
    const parsed = CreateDoctorRxTemplateSchema.safeParse(await readJsonBody(req));
    if (!parsed.success) {
      failValidation(parsed.error);
      return true;
    }
    const saved = await deps.platformRepo.createDoctorTemplate({
      clinicId: ws.activeSession.clinic_id,
      doctorUserId: user.id,
      templateName: parsed.data.template_name,
      specialty: parsed.data.specialty,
      notes: parsed.data.notes,
      items: parsed.data.items,
      requestId,
      clientIp,
    });
    sendJson(res, 201, saved, requestId);
    return true;
  }

  const docTemplateDel = method === "DELETE" ? pathname.match(DOC_TEMPLATE_DELETE_RE) : null;
  if (docTemplateDel?.[1] && docTemplateDel[2]) {
    const user = await requireAuth("Sign in as a verified doctor.");
    if (!user) return true;
    const ws = await deps.doctorRepo.requireActiveClinicWorkspace({
      userId: user.id,
      clinicIdOrSlug: decodeURIComponent(docTemplateDel[1]),
      requestId,
      clientIp,
    });
    const templateId = decodeURIComponent(docTemplateDel[2]);
    if (!UUID_RE.test(templateId)) {
      sendProblem(res, {
        status: 404,
        code: "TEMPLATE_NOT_FOUND",
        title: "Not found",
        detail: "Invalid template ID.",
        instance: pathname,
        requestId,
      });
      return true;
    }
    if (!deps.platformRepo) {
      failUnavailable("PLATFORM_UNAVAILABLE", "Service unavailable", "Templates module not configured.");
      return true;
    }
    await deps.platformRepo.deleteDoctorTemplate({
      clinicId: ws.activeSession.clinic_id,
      doctorUserId: user.id,
      templateId,
    });
    sendJson(res, 200, { deleted: true }, requestId);
    return true;
  }

  const docReferralsList = method === "GET" ? pathname.match(DOC_REFERRALS_RE) : null;
  if (docReferralsList?.[1]) {
    const user = await requireAuth("Sign in as a verified doctor.");
    if (!user) return true;
    const ws = await deps.doctorRepo.requireActiveClinicWorkspace({
      userId: user.id,
      clinicIdOrSlug: decodeURIComponent(docReferralsList[1]),
      requestId,
      clientIp,
    });
    if (!deps.platformRepo) {
      failUnavailable("PLATFORM_UNAVAILABLE", "Service unavailable", "Referrals module not configured.");
      return true;
    }
    const items = await deps.platformRepo.listDoctorReferrals({
      clinicId: ws.activeSession.clinic_id,
    });
    sendJson(res, 200, { items }, requestId);
    return true;
  }

  const docRefCreate = method === "POST" ? pathname.match(DOC_REFERRAL_CREATE_RE) : null;
  if (docRefCreate?.[1] && docRefCreate[2]) {
    const user = await requireAuth("Sign in as a verified doctor.");
    if (!user) return true;
    const ws = await deps.doctorRepo.requireActiveClinicWorkspace({
      userId: user.id,
      clinicIdOrSlug: decodeURIComponent(docRefCreate[1]),
      requestId,
      clientIp,
    });
    const patientId = decodeURIComponent(docRefCreate[2]);
    if (!UUID_RE.test(patientId)) {
      sendProblem(res, {
        status: 404,
        code: "PATIENT_NOT_FOUND",
        title: "Not found",
        detail: "Invalid patient ID.",
        instance: pathname,
        requestId,
      });
      return true;
    }
    if (!deps.platformRepo) {
      failUnavailable("PLATFORM_UNAVAILABLE", "Service unavailable", "Referrals module not configured.");
      return true;
    }
    const parsed = CreatePatientReferralSchema.safeParse(await readJsonBody(req));
    if (!parsed.success) {
      failValidation(parsed.error);
      return true;
    }
    const created = await deps.platformRepo.createPatientReferral({
      doctorUserId: user.id,
      clinicId: ws.activeSession.clinic_id,
      patientId,
      toClinicId: parsed.data.to_clinic_id,
      targetSpecialty: parsed.data.target_specialty,
      urgency: parsed.data.urgency,
      reason: parsed.data.reason,
      requestId,
      clientIp,
    });
    sendJson(res, 201, created, requestId);
    return true;
  }

  const docRefPatch = method === "PATCH" ? pathname.match(DOC_REFERRAL_PATCH_RE) : null;
  if (docRefPatch?.[1] && docRefPatch[2]) {
    const user = await requireAuth("Sign in as a verified doctor.");
    if (!user) return true;
    const ws = await deps.doctorRepo.requireActiveClinicWorkspace({
      userId: user.id,
      clinicIdOrSlug: decodeURIComponent(docRefPatch[1]),
      requestId,
      clientIp,
    });
    const referralId = decodeURIComponent(docRefPatch[2]);
    if (!UUID_RE.test(referralId)) {
      sendProblem(res, {
        status: 404,
        code: "REFERRAL_NOT_FOUND",
        title: "Not found",
        detail: "Invalid referral ID.",
        instance: pathname,
        requestId,
      });
      return true;
    }
    if (!deps.platformRepo) {
      failUnavailable("PLATFORM_UNAVAILABLE", "Service unavailable", "Referrals module not configured.");
      return true;
    }
    const parsed = UpdateReferralStatusSchema.safeParse(await readJsonBody(req));
    if (!parsed.success) {
      failValidation(parsed.error);
      return true;
    }
    const updated = await deps.platformRepo.updateReferralStatus({
      doctorUserId: user.id,
      clinicId: ws.activeSession.clinic_id,
      referralId,
      status: parsed.data.status,
      requestId,
      clientIp,
    });
    sendJson(res, 200, updated, requestId);
    return true;
  }

  // =========================================================================
  // MODULE B: MANAGER PORTAL (8TH PORTAL) + NURSE HANDOVERS / ESCALATIONS
  // =========================================================================
  const resolveManagerClinic = async (userId: string, bodyClinicId?: string) => {
    const requested = bodyClinicId ?? urlObj.searchParams.get("clinic_id") ?? undefined;
    return deps.managerRepo!.getManagerWorkspace(userId, requested);
  };

  if (pathname === "/api/v1/manager/workspace" && method === "GET") {
    const user = await requireAuth("Sign in as a verified Hospital / Clinic Manager.");
    if (!user) return true;
    if (!deps.managerRepo) {
      failUnavailable("MANAGER_PORTAL_UNAVAILABLE", "Service unavailable", "Manager module not configured.");
      return true;
    }
    const ws = await resolveManagerClinic(user.id);
    sendJson(res, 200, ws, requestId);
    return true;
  }

  if (pathname === "/api/v1/manager/staff" && method === "GET") {
    const user = await requireAuth("Sign in as a verified Hospital / Clinic Manager.");
    if (!user) return true;
    if (!deps.managerRepo) {
      failUnavailable("MANAGER_PORTAL_UNAVAILABLE", "Service unavailable", "Manager module not configured.");
      return true;
    }
    const ws = await resolveManagerClinic(user.id);
    const items = ws.selected_clinic_id
      ? await deps.managerRepo.listClinicStaff({
          managerUserId: user.id,
          clinicId: ws.selected_clinic_id,
        })
      : [];
    sendJson(res, 200, { clinic_id: ws.selected_clinic_id, items }, requestId);
    return true;
  }

  if (pathname === "/api/v1/manager/live-activity" && method === "GET") {
    const user = await requireAuth("Sign in as a verified Hospital / Clinic Manager.");
    if (!user) return true;
    if (!deps.managerRepo) {
      failUnavailable("MANAGER_PORTAL_UNAVAILABLE", "Service unavailable", "Manager module not configured.");
      return true;
    }
    const ws = await resolveManagerClinic(user.id);
    if (!ws.selected_clinic_id) {
      sendJson(res, 200, { live_activity: null }, requestId);
      return true;
    }
    const live = await deps.managerRepo.getLiveClinicActivity({
      managerUserId: user.id,
      clinicId: ws.selected_clinic_id,
    });
    sendJson(res, 200, live, requestId);
    return true;
  }

  if (pathname === "/api/v1/manager/reports" && method === "GET") {
    const user = await requireAuth("Sign in as a verified Hospital / Clinic Manager.");
    if (!user) return true;
    if (!deps.managerRepo) {
      failUnavailable("MANAGER_PORTAL_UNAVAILABLE", "Service unavailable", "Manager module not configured.");
      return true;
    }
    const ws = await resolveManagerClinic(user.id);
    if (!ws.selected_clinic_id) {
      sendJson(res, 200, { report: null }, requestId);
      return true;
    }
    const report = await deps.managerRepo.getOperationalReport({
      managerUserId: user.id,
      clinicId: ws.selected_clinic_id,
    });
    sendJson(res, 200, report, requestId);
    return true;
  }

  if (pathname === "/api/v1/manager/shifts" && (method === "GET" || method === "POST")) {
    const user = await requireAuth("Sign in as a verified Hospital / Clinic Manager.");
    if (!user) return true;
    if (!deps.managerRepo) {
      failUnavailable("MANAGER_PORTAL_UNAVAILABLE", "Service unavailable", "Manager module not configured.");
      return true;
    }
    if (method === "GET") {
      const ws = await resolveManagerClinic(user.id);
      const items = ws.selected_clinic_id
        ? await deps.managerRepo.listStaffShifts({
            managerUserId: user.id,
            clinicId: ws.selected_clinic_id,
          })
        : [];
      sendJson(res, 200, { clinic_id: ws.selected_clinic_id, items }, requestId);
      return true;
    }
    const parsed = UpsertStaffShiftSchema.safeParse(await readJsonBody(req));
    if (!parsed.success) {
      failValidation(parsed.error);
      return true;
    }
    const ws = await resolveManagerClinic(user.id, parsed.data.clinic_id);
    const created = await deps.managerRepo.upsertStaffShift({
      managerUserId: user.id,
      clinicId: ws.selected_clinic_id!,
      staffUserId: parsed.data.staff_user_id,
      wardOrDepartment: parsed.data.ward_or_department,
      shiftLabel: parsed.data.shift_label,
      shiftDate: parsed.data.shift_date,
      status: parsed.data.status,
      notes: parsed.data.notes,
      requestId,
      clientIp,
    });
    sendJson(res, 201, created, requestId);
    return true;
  }

  const mgrShiftPatch = method === "PATCH" ? pathname.match(MANAGER_SHIFT_PATCH_RE) : null;
  if (mgrShiftPatch?.[1]) {
    const user = await requireAuth("Sign in as a verified Hospital / Clinic Manager.");
    if (!user) return true;
    if (!deps.managerRepo) {
      failUnavailable("MANAGER_PORTAL_UNAVAILABLE", "Service unavailable", "Manager module not configured.");
      return true;
    }
    const shiftId = decodeURIComponent(mgrShiftPatch[1]);
    if (!UUID_RE.test(shiftId)) {
      sendProblem(res, {
        status: 404,
        code: "SHIFT_NOT_FOUND",
        title: "Not found",
        detail: "Invalid shift ID.",
        instance: pathname,
        requestId,
      });
      return true;
    }
    const parsed = UpdateShiftStatusSchema.safeParse(await readJsonBody(req));
    if (!parsed.success) {
      failValidation(parsed.error);
      return true;
    }
    const ws = await resolveManagerClinic(user.id, parsed.data.clinic_id);
    const updated = await deps.managerRepo.updateShiftStatus({
      managerUserId: user.id,
      clinicId: ws.selected_clinic_id!,
      shiftId,
      status: parsed.data.status,
      requestId,
      clientIp,
    });
    sendJson(res, 200, updated, requestId);
    return true;
  }

  if (pathname === "/api/v1/manager/beds" && (method === "GET" || method === "POST")) {
    const user = await requireAuth("Sign in as a verified Hospital / Clinic Manager.");
    if (!user) return true;
    if (!deps.managerRepo) {
      failUnavailable("MANAGER_PORTAL_UNAVAILABLE", "Service unavailable", "Manager module not configured.");
      return true;
    }
    if (method === "GET") {
      const ws = await resolveManagerClinic(user.id);
      const items = ws.selected_clinic_id
        ? await deps.managerRepo.listClinicBeds({
            actorUserId: user.id,
            clinicId: ws.selected_clinic_id,
          })
        : [];
      sendJson(res, 200, { clinic_id: ws.selected_clinic_id, items }, requestId);
      return true;
    }
    const parsed = CreateClinicBedSchema.safeParse(await readJsonBody(req));
    if (!parsed.success) {
      failValidation(parsed.error);
      return true;
    }
    const ws = await resolveManagerClinic(user.id, parsed.data.clinic_id);
    const created = await deps.managerRepo.createClinicBed({
      managerUserId: user.id,
      clinicId: ws.selected_clinic_id!,
      wardName: parsed.data.ward_name,
      bedCode: parsed.data.bed_code,
      bedType: parsed.data.bed_type,
      dailyRatePaise: parsed.data.daily_rate_paise,
      requestId,
      clientIp,
    });
    sendJson(res, 201, created, requestId);
    return true;
  }

  const mgrBedPatch = method === "PATCH" ? pathname.match(MANAGER_BED_PATCH_RE) : null;
  if (mgrBedPatch?.[1]) {
    const user = await requireAuth("Sign in as a verified Hospital / Clinic Manager.");
    if (!user) return true;
    if (!deps.managerRepo) {
      failUnavailable("MANAGER_PORTAL_UNAVAILABLE", "Service unavailable", "Manager module not configured.");
      return true;
    }
    const bedId = decodeURIComponent(mgrBedPatch[1]);
    if (!UUID_RE.test(bedId)) {
      sendProblem(res, {
        status: 404,
        code: "BED_NOT_FOUND",
        title: "Not found",
        detail: "Invalid bed ID.",
        instance: pathname,
        requestId,
      });
      return true;
    }
    const parsed = UpdateBedStatusSchema.safeParse(await readJsonBody(req));
    if (!parsed.success) {
      failValidation(parsed.error);
      return true;
    }
    const ws = await resolveManagerClinic(user.id, parsed.data.clinic_id);
    const updated = await deps.managerRepo.updateBedStatus({
      managerUserId: user.id,
      clinicId: ws.selected_clinic_id!,
      bedId,
      status: parsed.data.status,
      requestId,
      clientIp,
    });
    sendJson(res, 200, updated, requestId);
    return true;
  }

  if (pathname === "/api/v1/nurse/handovers" && (method === "GET" || method === "POST")) {
    const user = await requireAuth("Sign in as a verified nurse.");
    if (!user) return true;
    if (!deps.nurseRepo || !deps.managerRepo) {
      failUnavailable("NURSE_PORTAL_UNAVAILABLE", "Service unavailable", "Nurse module not configured.");
      return true;
    }
    if (method === "GET") {
      const ws = await deps.nurseRepo.getNurseWorkspace(
        user.id,
        urlObj.searchParams.get("clinic_id") ?? undefined,
      );
      const clinicId = ws.clinics[0]?.clinic_id;
      const items = clinicId
        ? await deps.managerRepo.listNurseHandovers({ clinicId })
        : [];
      sendJson(res, 200, { items }, requestId);
      return true;
    }
    const parsed = CreateNurseHandoverSchema.safeParse(await readJsonBody(req));
    if (!parsed.success) {
      failValidation(parsed.error);
      return true;
    }
    const ws = await deps.nurseRepo.getNurseWorkspace(user.id, parsed.data.clinic_id);
    const clinicId = parsed.data.clinic_id ?? ws.clinics[0]?.clinic_id;
    const created = await deps.managerRepo.createNurseHandover({
      nurseUserId: user.id,
      clinicId: clinicId!,
      wardName: parsed.data.ward_name,
      shiftLabel: parsed.data.shift_label,
      pendingTaskCount: parsed.data.pending_task_count,
      handoverNotes: parsed.data.handover_notes,
      requestId,
      clientIp,
    });
    sendJson(res, 201, created, requestId);
    return true;
  }

  const nurseHandAck = method === "POST" ? pathname.match(NURSE_HANDOVER_ACK_RE) : null;
  if (nurseHandAck?.[1]) {
    const user = await requireAuth("Sign in as a verified nurse.");
    if (!user) return true;
    if (!deps.nurseRepo || !deps.managerRepo) {
      failUnavailable("NURSE_PORTAL_UNAVAILABLE", "Service unavailable", "Nurse module not configured.");
      return true;
    }
    const handoverId = decodeURIComponent(nurseHandAck[1]);
    if (!UUID_RE.test(handoverId)) {
      sendProblem(res, {
        status: 404,
        code: "HANDOVER_NOT_FOUND",
        title: "Not found",
        detail: "Invalid handover ID.",
        instance: pathname,
        requestId,
      });
      return true;
    }
    const ws = await deps.nurseRepo.getNurseWorkspace(
      user.id,
      urlObj.searchParams.get("clinic_id") ?? undefined,
    );
    const updated = await deps.managerRepo.acknowledgeNurseHandover({
      nurseUserId: user.id,
      clinicId: ws.clinics[0]!.clinic_id,
      handoverId,
      requestId,
      clientIp,
    });
    sendJson(res, 200, updated, requestId);
    return true;
  }

  const nurseEsc = method === "POST" ? pathname.match(NURSE_TASK_ESCALATE_RE) : null;
  if (nurseEsc?.[1]) {
    const user = await requireAuth("Sign in as a verified nurse.");
    if (!user) return true;
    if (!deps.nurseRepo || !deps.managerRepo) {
      failUnavailable("NURSE_PORTAL_UNAVAILABLE", "Service unavailable", "Nurse module not configured.");
      return true;
    }
    const taskId = decodeURIComponent(nurseEsc[1]);
    if (!UUID_RE.test(taskId)) {
      sendProblem(res, {
        status: 404,
        code: "NURSE_TASK_NOT_FOUND",
        title: "Not found",
        detail: "Invalid nurse task ID.",
        instance: pathname,
        requestId,
      });
      return true;
    }
    const parsed = EscalateNurseTaskSchema.safeParse(await readJsonBody(req));
    if (!parsed.success) {
      failValidation(parsed.error);
      return true;
    }
    const ws = await deps.nurseRepo.getNurseWorkspace(user.id, parsed.data.clinic_id);
    const created = await deps.managerRepo.escalateNurseTask({
      actorUserId: user.id,
      clinicId: parsed.data.clinic_id ?? ws.clinics[0]!.clinic_id,
      taskId,
      severity: parsed.data.severity,
      reason: parsed.data.reason,
      requestId,
      clientIp,
    });
    sendJson(res, 201, created, requestId);
    return true;
  }

  if (pathname === "/api/v1/nurse/escalations" && method === "GET") {
    const user = await requireAuth("Sign in as a verified nurse.");
    if (!user) return true;
    if (!deps.nurseRepo || !deps.managerRepo) {
      failUnavailable("NURSE_PORTAL_UNAVAILABLE", "Service unavailable", "Nurse module not configured.");
      return true;
    }
    const ws = await deps.nurseRepo.getNurseWorkspace(
      user.id,
      urlObj.searchParams.get("clinic_id") ?? undefined,
    );
    const items = await deps.managerRepo.listClinicEscalations({
      clinicId: ws.clinics[0]!.clinic_id,
    });
    sendJson(res, 200, { items }, requestId);
    return true;
  }

  // =========================================================================
  // MODULE C: PHARMACY INVENTORY & SUBSTITUTION REQUESTS
  // =========================================================================
  const resolvePharmacyClinicId = async (userId: string, explicitClinicId?: string) => {
    const ws = await deps.pharmacyRepo!.getPharmacyWorkspace(userId, explicitClinicId);
    return explicitClinicId ?? ws.clinics[0]!.clinic_id;
  };

  if (pathname === "/api/v1/pharmacy/inventory" && (method === "GET" || method === "POST")) {
    const user = await requireAuth("Sign in as a verified pharmacist.");
    if (!user) return true;
    if (!deps.pharmacyRepo || !deps.pharmacyInventoryRepo) {
      failUnavailable("PHARMACY_INV_UNAVAILABLE", "Service unavailable", "Pharmacy inventory not configured.");
      return true;
    }
    if (method === "GET") {
      const clinicId = await resolvePharmacyClinicId(
        user.id,
        urlObj.searchParams.get("clinic_id") ?? undefined,
      );
      const items = await deps.pharmacyInventoryRepo.listInventory({ clinicId });
      sendJson(res, 200, { clinic_id: clinicId, items }, requestId);
      return true;
    }
    const parsed = UpsertPharmacyInventorySchema.safeParse(await readJsonBody(req));
    if (!parsed.success) {
      failValidation(parsed.error);
      return true;
    }
    const clinicId = await resolvePharmacyClinicId(user.id, parsed.data.clinic_id);
    const item = await deps.pharmacyInventoryRepo.upsertInventoryItem({
      pharmacistUserId: user.id,
      clinicId,
      medicineName: parsed.data.medicine_name,
      genericName: parsed.data.generic_name,
      batchNumber: parsed.data.batch_number,
      expiryDate: parsed.data.expiry_date,
      quantityInStock: parsed.data.quantity_in_stock,
      reorderLevel: parsed.data.reorder_level,
      unitPricePaise: parsed.data.unit_price_paise,
      requestId,
      clientIp,
    });
    sendJson(res, 201, item, requestId);
    return true;
  }

  const pharmInvAdj = method === "POST" ? pathname.match(PHARMACY_INV_ADJUST_RE) : null;
  if (pharmInvAdj?.[1]) {
    const user = await requireAuth("Sign in as a verified pharmacist.");
    if (!user) return true;
    if (!deps.pharmacyRepo || !deps.pharmacyInventoryRepo) {
      failUnavailable("PHARMACY_INV_UNAVAILABLE", "Service unavailable", "Pharmacy inventory not configured.");
      return true;
    }
    const itemId = decodeURIComponent(pharmInvAdj[1]);
    if (!UUID_RE.test(itemId)) {
      sendProblem(res, {
        status: 404,
        code: "INVENTORY_ITEM_NOT_FOUND",
        title: "Not found",
        detail: "Invalid inventory item ID.",
        instance: pathname,
        requestId,
      });
      return true;
    }
    const parsed = AdjustPharmacyStockSchema.safeParse(await readJsonBody(req));
    if (!parsed.success) {
      failValidation(parsed.error);
      return true;
    }
    const clinicId = await resolvePharmacyClinicId(user.id, parsed.data.clinic_id);
    const updated = await deps.pharmacyInventoryRepo.adjustInventoryStock({
      pharmacistUserId: user.id,
      clinicId,
      itemId,
      quantityDelta: parsed.data.quantity_delta,
      reason: parsed.data.reason,
      requestId,
      clientIp,
    });
    sendJson(res, 200, updated, requestId);
    return true;
  }

  if (pathname === "/api/v1/pharmacy/substitutions" && method === "GET") {
    const user = await requireAuth("Sign in as a verified pharmacist.");
    if (!user) return true;
    if (!deps.pharmacyRepo || !deps.pharmacyInventoryRepo) {
      failUnavailable("PHARMACY_INV_UNAVAILABLE", "Service unavailable", "Substitutions not configured.");
      return true;
    }
    const clinicId = await resolvePharmacyClinicId(
      user.id,
      urlObj.searchParams.get("clinic_id") ?? undefined,
    );
    const items = await deps.pharmacyInventoryRepo.listPharmacySubstitutions({ clinicId });
    sendJson(res, 200, { clinic_id: clinicId, items }, requestId);
    return true;
  }

  const pharmSubCreate = method === "POST" ? pathname.match(PHARMACY_SUB_CREATE_RE) : null;
  if (pharmSubCreate?.[1]) {
    const user = await requireAuth("Sign in as a verified pharmacist.");
    if (!user) return true;
    if (!deps.pharmacyRepo || !deps.pharmacyInventoryRepo) {
      failUnavailable("PHARMACY_INV_UNAVAILABLE", "Service unavailable", "Substitutions not configured.");
      return true;
    }
    const prescriptionId = decodeURIComponent(pharmSubCreate[1]);
    if (!UUID_RE.test(prescriptionId)) {
      sendProblem(res, {
        status: 404,
        code: "PRESCRIPTION_NOT_FOUND",
        title: "Not found",
        detail: "Invalid prescription ID.",
        instance: pathname,
        requestId,
      });
      return true;
    }
    const parsed = CreateSubstitutionRequestSchema.safeParse(await readJsonBody(req));
    if (!parsed.success) {
      failValidation(parsed.error);
      return true;
    }
    const clinicId = await resolvePharmacyClinicId(user.id, parsed.data.clinic_id);
    const created = await deps.pharmacyInventoryRepo.createSubstitutionRequest({
      pharmacistUserId: user.id,
      clinicId,
      prescriptionId,
      originalMedicine: parsed.data.original_medicine,
      proposedMedicine: parsed.data.proposed_medicine,
      reason: parsed.data.reason,
      requestId,
      clientIp,
    });
    sendJson(res, 201, created, requestId);
    return true;
  }

  // =========================================================================
  // MODULE D: FINANCIALS (PHARMACY BILLS, PAYROLL, EXPENSES & OWNER P&L)
  // =========================================================================
  if (pathname === "/api/v1/pharmacy/bills" && (method === "GET" || method === "POST")) {
    const user = await requireAuth("Sign in as a verified pharmacist.");
    if (!user) return true;
    if (!deps.pharmacyRepo || !deps.financialsRepo) {
      failUnavailable("FINANCIALS_UNAVAILABLE", "Service unavailable", "Financials module not configured.");
      return true;
    }
    if (method === "GET") {
      const clinicId = await resolvePharmacyClinicId(
        user.id,
        urlObj.searchParams.get("clinic_id") ?? undefined,
      );
      const items = await deps.financialsRepo.listPharmacyBills({ clinicId });
      const page = paginateArray(items, parsePaginationParams(urlObj));
      sendJson(
        res,
        200,
        { clinic_id: clinicId, items: page.items, pagination: page.pagination },
        requestId,
      );
      return true;
    }
    const parsed = CreatePharmacyBillSchema.safeParse(await readJsonBody(req));
    if (!parsed.success) {
      failValidation(parsed.error);
      return true;
    }
    const clinicId = await resolvePharmacyClinicId(user.id, parsed.data.clinic_id);
    const outcome = await executeIdempotent({
      store: ctx.idempotencyStore,
      actorUserId: user.id,
      idempotencyKey: getHeader(req, "idempotency-key"),
      method,
      routePath: pathname,
      body: parsed.data,
      execute: async () => ({
        statusCode: 201,
        body: await deps.financialsRepo!.createPharmacyBill({
          pharmacistUserId: user.id,
          clinicId,
          nammaArogyaId: parsed.data.namma_arogya_id,
          prescriptionId: parsed.data.prescription_id,
          items: parsed.data.items,
          markPaidImmediately: parsed.data.mark_paid_immediately,
          paymentMethod: parsed.data.payment_method,
          paymentReference: parsed.data.payment_reference,
          requestId,
          clientIp,
        }),
      }),
    });
    if (outcome.replayed) res.setHeader("X-Idempotent-Replayed", "true");
    sendJson(res, outcome.statusCode, outcome.body, requestId);
    return true;
  }

  const pharmBillPay = method === "POST" ? pathname.match(PHARMACY_BILL_PAY_RE) : null;
  if (pharmBillPay?.[1]) {
    const user = await requireAuth("Sign in as a verified pharmacist.");
    if (!user) return true;
    if (!deps.pharmacyRepo || !deps.financialsRepo) {
      failUnavailable("FINANCIALS_UNAVAILABLE", "Service unavailable", "Financials module not configured.");
      return true;
    }
    const billId = decodeURIComponent(pharmBillPay[1]);
    if (!UUID_RE.test(billId)) {
      sendProblem(res, {
        status: 404,
        code: "PHARMACY_BILL_NOT_FOUND",
        title: "Not found",
        detail: "Invalid pharmacy bill ID.",
        instance: pathname,
        requestId,
      });
      return true;
    }
    const parsed = RecordBillPaymentSchema.safeParse(await readJsonBody(req));
    if (!parsed.success) {
      failValidation(parsed.error);
      return true;
    }
    const clinicId = await resolvePharmacyClinicId(
      user.id,
      urlObj.searchParams.get("clinic_id") ?? undefined,
    );
    const outcome = await executeIdempotent({
      store: ctx.idempotencyStore,
      actorUserId: user.id,
      idempotencyKey: getHeader(req, "idempotency-key"),
      method,
      routePath: pathname,
      body: parsed.data,
      execute: async () => ({
        statusCode: 200,
        body: await deps.financialsRepo!.recordPharmacyBillPayment({
          pharmacistUserId: user.id,
          clinicId,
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
    return true;
  }

  const pharmBillVoid = method === "POST" ? pathname.match(PHARMACY_BILL_VOID_RE) : null;
  if (pharmBillVoid?.[1]) {
    const user = await requireAuth("Sign in as a verified pharmacist.");
    if (!user) return true;
    if (!deps.pharmacyRepo || !deps.financialsRepo) {
      failUnavailable("FINANCIALS_UNAVAILABLE", "Service unavailable", "Financials module not configured.");
      return true;
    }
    const billId = decodeURIComponent(pharmBillVoid[1]);
    if (!UUID_RE.test(billId)) {
      sendProblem(res, {
        status: 404,
        code: "PHARMACY_BILL_NOT_FOUND",
        title: "Not found",
        detail: "Invalid pharmacy bill ID.",
        instance: pathname,
        requestId,
      });
      return true;
    }
    const parsed = VoidPharmacyBillSchema.safeParse(await readJsonBody(req));
    if (!parsed.success) {
      failValidation(parsed.error);
      return true;
    }
    const clinicId = await resolvePharmacyClinicId(
      user.id,
      urlObj.searchParams.get("clinic_id") ?? undefined,
    );
    const updated = await deps.financialsRepo.voidPharmacyBill({
      pharmacistUserId: user.id,
      clinicId,
      billId,
      reason: parsed.data.reason,
      requestId,
      clientIp,
    });
    sendJson(res, 200, updated, requestId);
    return true;
  }

  // Manager Payroll & Expenses
  if (pathname === "/api/v1/manager/payroll" && (method === "GET" || method === "POST")) {
    const user = await requireAuth("Sign in as a verified Hospital / Clinic Manager.");
    if (!user) return true;
    if (!deps.managerRepo || !deps.financialsRepo) {
      failUnavailable("FINANCIALS_UNAVAILABLE", "Service unavailable", "Payroll module not configured.");
      return true;
    }
    if (method === "GET") {
      const ws = await resolveManagerClinic(user.id);
      const items = await deps.financialsRepo.listPayrollRecords({ clinicId: ws.selected_clinic_id! });
      sendJson(res, 200, { clinic_id: ws.selected_clinic_id, items }, requestId);
      return true;
    }
    const parsed = CreatePayrollRecordSchema.safeParse(await readJsonBody(req));
    if (!parsed.success) {
      failValidation(parsed.error);
      return true;
    }
    const ws = await resolveManagerClinic(user.id, parsed.data.clinic_id);
    const outcome = await executeIdempotent({
      store: ctx.idempotencyStore,
      actorUserId: user.id,
      idempotencyKey: getHeader(req, "idempotency-key"),
      method,
      routePath: pathname,
      body: parsed.data,
      execute: async () => ({
        statusCode: 201,
        body: await deps.financialsRepo!.createPayrollRecord({
          actorUserId: user.id,
          clinicId: ws.selected_clinic_id!,
          staffUserId: parsed.data.staff_user_id,
          payPeriod: parsed.data.pay_period,
          baseSalaryPaise: parsed.data.base_salary_paise,
          allowancesPaise: parsed.data.allowances_paise,
          deductionsPaise: parsed.data.deductions_paise,
          requestId,
          clientIp,
        }),
      }),
    });
    if (outcome.replayed) res.setHeader("X-Idempotent-Replayed", "true");
    sendJson(res, outcome.statusCode, outcome.body, requestId);
    return true;
  }

  const mgrPayPay = method === "POST" ? pathname.match(MANAGER_PAYROLL_PAY_RE) : null;
  if (mgrPayPay?.[1]) {
    const user = await requireAuth("Sign in as a verified Hospital / Clinic Manager.");
    if (!user) return true;
    if (!deps.managerRepo || !deps.financialsRepo) {
      failUnavailable("FINANCIALS_UNAVAILABLE", "Service unavailable", "Payroll module not configured.");
      return true;
    }
    const payrollId = decodeURIComponent(mgrPayPay[1]);
    if (!UUID_RE.test(payrollId)) {
      sendProblem(res, { status: 404, code: "PAYROLL_NOT_FOUND", title: "Not found", detail: "Invalid payroll ID.", instance: pathname, requestId });
      return true;
    }
    const parsed = MarkPayrollPaidSchema.safeParse(await readJsonBody(req));
    if (!parsed.success) {
      failValidation(parsed.error);
      return true;
    }
    const ws = await resolveManagerClinic(user.id, parsed.data.clinic_id);
    const updated = await deps.financialsRepo.markPayrollPaid({
      actorUserId: user.id,
      clinicId: ws.selected_clinic_id!,
      payrollId,
      paymentReference: parsed.data.payment_reference,
      requestId,
      clientIp,
    });
    sendJson(res, 200, updated, requestId);
    return true;
  }

  if (pathname === "/api/v1/manager/expenses" && (method === "GET" || method === "POST")) {
    const user = await requireAuth("Sign in as a verified Hospital / Clinic Manager.");
    if (!user) return true;
    if (!deps.managerRepo || !deps.financialsRepo) {
      failUnavailable("FINANCIALS_UNAVAILABLE", "Service unavailable", "Expenses module not configured.");
      return true;
    }
    if (method === "GET") {
      const ws = await resolveManagerClinic(user.id);
      const items = await deps.financialsRepo.listExpenseRecords({ clinicId: ws.selected_clinic_id! });
      sendJson(res, 200, { clinic_id: ws.selected_clinic_id, items }, requestId);
      return true;
    }
    const parsed = CreateClinicExpenseSchema.safeParse(await readJsonBody(req));
    if (!parsed.success) {
      failValidation(parsed.error);
      return true;
    }
    const ws = await resolveManagerClinic(user.id, parsed.data.clinic_id);
    const outcome = await executeIdempotent({
      store: ctx.idempotencyStore,
      actorUserId: user.id,
      idempotencyKey: getHeader(req, "idempotency-key"),
      method,
      routePath: pathname,
      body: parsed.data,
      execute: async () => ({
        statusCode: 201,
        body: await deps.financialsRepo!.createExpenseRecord({
          actorUserId: user.id,
          clinicId: ws.selected_clinic_id!,
          category: parsed.data.category,
          vendorName: parsed.data.vendor_name,
          description: parsed.data.description,
          amountPaise: parsed.data.amount_paise,
          expenseDate: parsed.data.expense_date,
          receiptReference: parsed.data.receipt_reference,
          requestId,
          clientIp,
        }),
      }),
    });
    if (outcome.replayed) res.setHeader("X-Idempotent-Replayed", "true");
    sendJson(res, outcome.statusCode, outcome.body, requestId);
    return true;
  }

  const mgrExpRev = method === "POST" ? pathname.match(MANAGER_EXPENSE_REVIEW_RE) : null;
  if (mgrExpRev?.[1]) {
    const user = await requireAuth("Sign in as a verified Hospital / Clinic Manager.");
    if (!user) return true;
    if (!deps.managerRepo || !deps.financialsRepo) {
      failUnavailable("FINANCIALS_UNAVAILABLE", "Service unavailable", "Expenses module not configured.");
      return true;
    }
    const expenseId = decodeURIComponent(mgrExpRev[1]);
    if (!UUID_RE.test(expenseId)) {
      sendProblem(res, { status: 404, code: "EXPENSE_NOT_FOUND", title: "Not found", detail: "Invalid expense ID.", instance: pathname, requestId });
      return true;
    }
    const parsed = ReviewClinicExpenseSchema.safeParse(await readJsonBody(req));
    if (!parsed.success) {
      failValidation(parsed.error);
      return true;
    }
    const ws = await resolveManagerClinic(user.id, parsed.data.clinic_id);
    const updated = await deps.financialsRepo.reviewExpenseRecord({
      actorUserId: user.id,
      clinicId: ws.selected_clinic_id!,
      expenseId,
      decision: parsed.data.decision,
      requestId,
      clientIp,
    });
    sendJson(res, 200, updated, requestId);
    return true;
  }

  // Owner Facility Payroll, Expenses & Multi-Hospital P&L Analytics
  const ownPayroll = (method === "GET" || method === "POST") ? pathname.match(OWNER_FACILITY_PAYROLL_RE) : null;
  if (ownPayroll?.[1]) {
    const user = await requireAuth("Sign in as a verified Clinic / Hospital Owner.");
    if (!user) return true;
    if (!deps.ownerRepo || !deps.financialsRepo) {
      failUnavailable("FINANCIALS_UNAVAILABLE", "Service unavailable", "Financials module not configured.");
      return true;
    }
    const clinicId = decodeURIComponent(ownPayroll[1]);
    if (!UUID_RE.test(clinicId)) {
      sendProblem(res, { status: 404, code: "FACILITY_NOT_FOUND", title: "Not found", detail: "Invalid facility ID.", instance: pathname, requestId });
      return true;
    }
    await assertOwnedFacility(user.id, clinicId);
    if (method === "GET") {
      const items = await deps.financialsRepo.listPayrollRecords({ clinicId });
      sendJson(res, 200, { clinic_id: clinicId, items }, requestId);
      return true;
    }
    const parsed = CreatePayrollRecordSchema.safeParse(await readJsonBody(req));
    if (!parsed.success) {
      failValidation(parsed.error);
      return true;
    }
    const created = await deps.financialsRepo.createPayrollRecord({
      actorUserId: user.id,
      clinicId,
      staffUserId: parsed.data.staff_user_id,
      payPeriod: parsed.data.pay_period,
      baseSalaryPaise: parsed.data.base_salary_paise,
      allowancesPaise: parsed.data.allowances_paise,
      deductionsPaise: parsed.data.deductions_paise,
      requestId,
      clientIp,
    });
    sendJson(res, 201, created, requestId);
    return true;
  }

  const ownPayPay = method === "POST" ? pathname.match(OWNER_FACILITY_PAYROLL_PAY_RE) : null;
  if (ownPayPay?.[1] && ownPayPay[2]) {
    const user = await requireAuth("Sign in as a verified Clinic / Hospital Owner.");
    if (!user) return true;
    if (!deps.ownerRepo || !deps.financialsRepo) {
      failUnavailable("FINANCIALS_UNAVAILABLE", "Service unavailable", "Financials module not configured.");
      return true;
    }
    const clinicId = decodeURIComponent(ownPayPay[1]);
    const payrollId = decodeURIComponent(ownPayPay[2]);
    if (!UUID_RE.test(clinicId) || !UUID_RE.test(payrollId)) {
      sendProblem(res, { status: 404, code: "PAYROLL_NOT_FOUND", title: "Not found", detail: "Invalid ID.", instance: pathname, requestId });
      return true;
    }
    await assertOwnedFacility(user.id, clinicId);
    const parsed = MarkPayrollPaidSchema.safeParse(await readJsonBody(req));
    if (!parsed.success) {
      failValidation(parsed.error);
      return true;
    }
    const updated = await deps.financialsRepo.markPayrollPaid({
      actorUserId: user.id,
      clinicId,
      payrollId,
      paymentReference: parsed.data.payment_reference,
      requestId,
      clientIp,
    });
    sendJson(res, 200, updated, requestId);
    return true;
  }

  const ownExpenses = (method === "GET" || method === "POST") ? pathname.match(OWNER_FACILITY_EXPENSES_RE) : null;
  if (ownExpenses?.[1]) {
    const user = await requireAuth("Sign in as a verified Clinic / Hospital Owner.");
    if (!user) return true;
    if (!deps.ownerRepo || !deps.financialsRepo) {
      failUnavailable("FINANCIALS_UNAVAILABLE", "Service unavailable", "Financials module not configured.");
      return true;
    }
    const clinicId = decodeURIComponent(ownExpenses[1]);
    if (!UUID_RE.test(clinicId)) {
      sendProblem(res, { status: 404, code: "FACILITY_NOT_FOUND", title: "Not found", detail: "Invalid facility ID.", instance: pathname, requestId });
      return true;
    }
    await assertOwnedFacility(user.id, clinicId);
    if (method === "GET") {
      const items = await deps.financialsRepo.listExpenseRecords({ clinicId });
      sendJson(res, 200, { clinic_id: clinicId, items }, requestId);
      return true;
    }
    const parsed = CreateClinicExpenseSchema.safeParse(await readJsonBody(req));
    if (!parsed.success) {
      failValidation(parsed.error);
      return true;
    }
    const created = await deps.financialsRepo.createExpenseRecord({
      actorUserId: user.id,
      clinicId,
      category: parsed.data.category,
      vendorName: parsed.data.vendor_name,
      description: parsed.data.description,
      amountPaise: parsed.data.amount_paise,
      expenseDate: parsed.data.expense_date,
      receiptReference: parsed.data.receipt_reference,
      requestId,
      clientIp,
    });
    sendJson(res, 201, created, requestId);
    return true;
  }

  const ownExpRev = method === "POST" ? pathname.match(OWNER_FACILITY_EXPENSE_REVIEW_RE) : null;
  if (ownExpRev?.[1] && ownExpRev[2]) {
    const user = await requireAuth("Sign in as a verified Clinic / Hospital Owner.");
    if (!user) return true;
    if (!deps.ownerRepo || !deps.financialsRepo) {
      failUnavailable("FINANCIALS_UNAVAILABLE", "Service unavailable", "Financials module not configured.");
      return true;
    }
    const clinicId = decodeURIComponent(ownExpRev[1]);
    const expenseId = decodeURIComponent(ownExpRev[2]);
    if (!UUID_RE.test(clinicId) || !UUID_RE.test(expenseId)) {
      sendProblem(res, { status: 404, code: "EXPENSE_NOT_FOUND", title: "Not found", detail: "Invalid ID.", instance: pathname, requestId });
      return true;
    }
    await assertOwnedFacility(user.id, clinicId);
    const parsed = ReviewClinicExpenseSchema.safeParse(await readJsonBody(req));
    if (!parsed.success) {
      failValidation(parsed.error);
      return true;
    }
    const updated = await deps.financialsRepo.reviewExpenseRecord({
      actorUserId: user.id,
      clinicId,
      expenseId,
      decision: parsed.data.decision,
      requestId,
      clientIp,
    });
    sendJson(res, 200, updated, requestId);
    return true;
  }

  if (pathname === "/api/v1/owner/analytics/financials" && method === "GET") {
    const user = await requireAuth("Sign in as a verified Clinic / Hospital Owner.");
    if (!user) return true;
    if (!deps.ownerRepo || !deps.financialsRepo) {
      failUnavailable("FINANCIALS_UNAVAILABLE", "Service unavailable", "Financials analytics not configured.");
      return true;
    }
    const ownerProfile = await deps.ownerRepo.getOwnerProfile(user.id);
    if (!ownerProfile || ownerProfile.status !== "active") {
      sendProblem(res, {
        status: 403,
        code: "OWNER_FORBIDDEN",
        title: "Owner access denied",
        detail: "Verified Clinic / Hospital Owner access is required.",
        instance: pathname,
        requestId,
      });
      return true;
    }
    const analytics = await deps.financialsRepo.getOwnerFinancialAnalytics(user.id);
    sendJson(res, 200, analytics, requestId);
    return true;
  }

  // =========================================================================
  // MODULE E: PLATFORM ADMIN PORTAL (9TH PORTAL)
  // =========================================================================
  if (pathname === "/api/v1/platform/workspace" && method === "GET") {
    const user = await requireAuth("Sign in as a Platform Admin.");
    if (!user) return true;
    if (!deps.platformRepo) {
      failUnavailable("PLATFORM_UNAVAILABLE", "Service unavailable", "Platform admin module not configured.");
      return true;
    }
    const ws = await deps.platformRepo.getPlatformWorkspace(user.id);
    sendJson(res, 200, ws, requestId);
    return true;
  }

  if (pathname === "/api/v1/platform/verifications" && method === "GET") {
    const user = await requireAuth("Sign in as a Platform Admin.");
    if (!user) return true;
    if (!deps.platformRepo) {
      failUnavailable("PLATFORM_UNAVAILABLE", "Service unavailable", "Platform admin module not configured.");
      return true;
    }
    const items = await deps.platformRepo.listVerificationQueue(user.id);
    const page = paginateArray(items, parsePaginationParams(urlObj));
    sendJson(res, 200, { items: page.items, pagination: page.pagination }, requestId);
    return true;
  }

  if (pathname === "/api/v1/platform/verifications/review" && method === "POST") {
    const user = await requireAuth("Sign in as a Platform Admin.");
    if (!user) return true;
    if (!deps.platformRepo) {
      failUnavailable("PLATFORM_UNAVAILABLE", "Service unavailable", "Platform admin module not configured.");
      return true;
    }
    const parsed = ReviewPlatformVerificationSchema.safeParse(await readJsonBody(req));
    if (!parsed.success) {
      failValidation(parsed.error);
      return true;
    }
    const updated = await deps.platformRepo.reviewEntityVerification({
      adminUserId: user.id,
      entityType: parsed.data.entity_type,
      entityId: parsed.data.entity_id,
      decision: parsed.data.decision,
      requestId,
      clientIp,
    });
    sendJson(res, 200, updated, requestId);
    return true;
  }

  if (pathname === "/api/v1/platform/security-events" && method === "GET") {
    const user = await requireAuth("Sign in as a Platform Admin.");
    if (!user) return true;
    if (!deps.platformRepo) {
      failUnavailable("PLATFORM_UNAVAILABLE", "Service unavailable", "Platform admin module not configured.");
      return true;
    }
    const items = await deps.platformRepo.listSecurityEvents(user.id);
    const page = paginateArray(items, parsePaginationParams(urlObj));
    sendJson(res, 200, { items: page.items, pagination: page.pagination }, requestId);
    return true;
  }

  if (pathname === "/api/v1/platform/siem/summary" && method === "GET") {
    const user = await requireAuth("Sign in as a Platform Admin.");
    if (!user) return true;
    if (!deps.platformRepo) {
      failUnavailable("PLATFORM_UNAVAILABLE", "Service unavailable", "Platform admin module not configured.");
      return true;
    }
    const [ws, events] = await Promise.all([
      deps.platformRepo.getPlatformWorkspace(user.id),
      deps.platformRepo.listSecurityEvents(user.id),
    ]);
    const severityCounts = { low: 0, medium: 0, high: 0, critical: 0 };
    for (const ev of events) {
      if (ev.severity in severityCounts) {
        severityCounts[ev.severity as keyof typeof severityCounts] += 1;
      }
    }
    const shieldSnapshot = ctx.securityShield
      ? ctx.securityShield.getMetricsSnapshot()
      : {
          total_inspected: 0,
          waf_blocked_count: 0,
          ids_alerts_count: 0,
          ips_quarantined_blocks_count: 0,
          active_quarantined_ips: [],
        };
    sendJson(
      res,
      200,
      {
        posture: {
          waf_managed: true,
          ids_ips_active: Boolean(ctx.securityShield),
          field_encryption_active: isFieldEncryptionConfigured(),
          doctor_mfa_enforced: Boolean(deps.enforceDoctorMfa),
          privileged_mfa_enforced: Boolean(deps.enforcePrivilegedMfa),
        },
        open_security_events: ws.open_security_events,
        emergency_overrides_24h: ws.emergency_overrides_24h,
        severity_breakdown: severityCounts,
        shield: shieldSnapshot,
        latency_p95_ms: ctx.latencyHistogram?.getSummary().global.p95_ms ?? 0,
        cache_mode: ctx.cache?.getStats().mode ?? "memory_fallback",
      },
      requestId,
    );
    return true;
  }

  if (pathname === "/api/v1/platform/observability" && method === "GET") {
    const user = await requireAuth("Sign in as a Platform Admin.");
    if (!user) return true;
    if (!deps.platformRepo) {
      failUnavailable("PLATFORM_UNAVAILABLE", "Service unavailable", "Platform admin module not configured.");
      return true;
    }
    await deps.platformRepo.getPlatformWorkspace(user.id);
    sendJson(
      res,
      200,
      {
        latency: ctx.latencyHistogram?.getSummary() ?? null,
        cache: ctx.cache?.getStats() ?? null,
        circuit_breakers: ctx.circuitBreakers?.getSnapshot() ?? [],
        job_queue: ctx.jobQueue?.getStats() ?? null,
      },
      requestId,
    );
    return true;
  }

  const platEventResolve =
    method === "POST" ? pathname.match(PLATFORM_SECURITY_EVENT_RESOLVE_RE) : null;
  if (platEventResolve?.[1]) {
    const user = await requireAuth("Sign in as a Platform Admin.");
    if (!user) return true;
    if (!deps.platformRepo?.resolveSecurityEvent) {
      failUnavailable("PLATFORM_UNAVAILABLE", "Service unavailable", "SIEM event resolution unavailable.");
      return true;
    }
    const eventId = decodeURIComponent(platEventResolve[1]);
    if (!UUID_RE.test(eventId)) {
      sendProblem(res, {
        status: 404,
        code: "SECURITY_EVENT_NOT_FOUND",
        title: "Not found",
        detail: "Invalid security event ID.",
        instance: pathname,
        requestId,
      });
      return true;
    }
    const resolved = await deps.platformRepo.resolveSecurityEvent({
      adminUserId: user.id,
      eventId,
      requestId,
      clientIp,
    });
    sendJson(res, 200, resolved, requestId);
    return true;
  }

  if (pathname === "/api/v1/platform/ips/unblock" && method === "POST") {
    const user = await requireAuth("Sign in as a Platform Admin.");
    if (!user) return true;
    if (!deps.platformRepo) {
      failUnavailable("PLATFORM_UNAVAILABLE", "Service unavailable", "Platform admin module not configured.");
      return true;
    }
    await deps.platformRepo.getPlatformWorkspace(user.id);
    const parsed = UnblockIpsSchema.safeParse(await readJsonBody(req));
    if (!parsed.success) {
      failValidation(parsed.error);
      return true;
    }
    const unblocked = ctx.securityShield?.unblockIp(parsed.data.ip_address) ?? false;
    sendJson(res, 200, { ip_address: parsed.data.ip_address, unblocked }, requestId);
    return true;
  }

  if (pathname === "/api/v1/platform/rbac-matrix" && method === "GET") {
    const user = await requireAuth("Sign in as a Platform Admin.");
    if (!user) return true;
    if (!deps.platformRepo) {
      failUnavailable("PLATFORM_UNAVAILABLE", "Service unavailable", "Platform admin module not configured.");
      return true;
    }
    await deps.platformRepo.getPlatformWorkspace(user.id);
    const cacheKey = "rbac:matrix:v1";
    const cached = ctx.cache ? await ctx.cache.getJson<ReturnType<typeof getRbacPolicyMatrixSummary>>(cacheKey) : null;
    if (cached) {
      res.setHeader("X-Cache", "HIT");
      sendJson(res, 200, cached, requestId);
      return true;
    }
    const summary = getRbacPolicyMatrixSummary();
    if (ctx.cache) {
      await ctx.cache.setJson(cacheKey, summary, 300);
      res.setHeader("X-Cache", "MISS");
    }
    sendJson(res, 200, summary, requestId);
    return true;
  }

  // =========================================================================
  // MODULE F: HEALTH INSURANCE LOOP (10TH PORTAL + PATIENT + DOCTOR)
  // =========================================================================
  if (pathname === "/api/v1/portal/insurance/readiness" && method === "GET") {
    const user = await requireAuth("Sign in to check your health insurance readiness.");
    if (!user) return true;
    if (!deps.insuranceRepo) {
      failUnavailable("INSURANCE_PORTAL_UNAVAILABLE", "Service unavailable", "Health insurance module not configured.");
      return true;
    }
    const readiness = await deps.insuranceRepo.getPatientInsuranceReadiness(user.id);
    sendJson(res, 200, readiness, requestId);
    return true;
  }

  if (pathname === "/api/v1/portal/insurance/requests" && method === "POST") {
    const user = await requireAuth("Sign in to submit an insurance underwriting request.");
    if (!user) return true;
    if (!deps.insuranceRepo) {
      failUnavailable("INSURANCE_PORTAL_UNAVAILABLE", "Service unavailable", "Health insurance module not configured.");
      return true;
    }
    const parsed = CreateUnderwritingRequestSchema.safeParse(await readJsonBody(req));
    if (!parsed.success) {
      failValidation(parsed.error);
      return true;
    }
    const created = await deps.insuranceRepo.createUnderwritingRequest({
      userId: user.id,
      insurerUserId: parsed.data.insurer_user_id,
      planId: parsed.data.plan_id,
      requestId,
      clientIp,
    });
    sendJson(res, 201, created, requestId);
    return true;
  }

  const insReqRevoke = method === "POST" ? pathname.match(PORTAL_INSURANCE_REQ_REVOKE_RE) : null;
  if (insReqRevoke?.[1]) {
    const user = await requireAuth("Sign in to revoke insurance consent.");
    if (!user) return true;
    if (!deps.insuranceRepo) {
      failUnavailable("INSURANCE_PORTAL_UNAVAILABLE", "Service unavailable", "Health insurance module not configured.");
      return true;
    }
    const reqId = decodeURIComponent(insReqRevoke[1]);
    if (!UUID_RE.test(reqId)) {
      sendProblem(res, {
        status: 404,
        code: "UNDERWRITING_REQUEST_NOT_FOUND",
        title: "Not found",
        detail: "Invalid underwriting request ID.",
        instance: pathname,
        requestId,
      });
      return true;
    }
    const updated = await deps.insuranceRepo.revokeUnderwritingConsent({
      userId: user.id,
      underwritingRequestId: reqId,
      requestId,
      clientIp,
    });
    sendJson(res, 200, updated, requestId);
    return true;
  }

  const docInsStatus = method === "GET" ? pathname.match(DOC_INSURANCE_STATUS_RE) : null;
  if (docInsStatus?.[1] && docInsStatus[2]) {
    const user = await requireAuth("Sign in as a verified doctor.");
    if (!user) return true;
    await deps.doctorRepo.requireActiveClinicWorkspace({
      userId: user.id,
      clinicIdOrSlug: decodeURIComponent(docInsStatus[1]),
      requestId,
      clientIp,
    });
    const patientId = decodeURIComponent(docInsStatus[2]);
    if (!UUID_RE.test(patientId)) {
      sendProblem(res, {
        status: 404,
        code: "PATIENT_NOT_FOUND",
        title: "Not found",
        detail: "Invalid patient ID.",
        instance: pathname,
        requestId,
      });
      return true;
    }
    if (!deps.insuranceRepo) {
      failUnavailable("INSURANCE_PORTAL_UNAVAILABLE", "Service unavailable", "Health insurance module not configured.");
      return true;
    }
    const status = await deps.insuranceRepo.getDoctorPatientInsuranceStatus({ patientId });
    sendJson(res, 200, status, requestId);
    return true;
  }

  const docHistResolve = method === "POST" ? pathname.match(DOC_HISTORY_RESOLVE_RE) : null;
  if (docHistResolve?.[1] && docHistResolve[2] && docHistResolve[3]) {
    const user = await requireAuth("Sign in as a verified doctor.");
    if (!user) return true;
    const ws = await deps.doctorRepo.requireActiveClinicWorkspace({
      userId: user.id,
      clinicIdOrSlug: decodeURIComponent(docHistResolve[1]),
      requestId,
      clientIp,
    });
    const patientId = decodeURIComponent(docHistResolve[2]);
    const entryId = decodeURIComponent(docHistResolve[3]);
    if (!UUID_RE.test(patientId) || !UUID_RE.test(entryId)) {
      sendProblem(res, {
        status: 404,
        code: "HISTORY_ENTRY_NOT_FOUND",
        title: "Not found",
        detail: "Invalid patient or clinical history ID.",
        instance: pathname,
        requestId,
      });
      return true;
    }
    if (!deps.insuranceRepo) {
      failUnavailable("INSURANCE_PORTAL_UNAVAILABLE", "Service unavailable", "Health insurance module not configured.");
      return true;
    }
    const parsed = ResolvePatientConditionSchema.safeParse(await readJsonBody(req));
    if (!parsed.success) {
      failValidation(parsed.error);
      return true;
    }
    const resolved = await deps.insuranceRepo.resolvePatientConditionByDoctor({
      doctorUserId: user.id,
      clinicId: ws.activeSession.clinic_id,
      patientId,
      historyEntryId: entryId,
      resolutionStatus: parsed.data.resolution_status,
      clinicalVerificationNotes: parsed.data.clinical_verification_notes,
      requestId,
      clientIp,
    });
    sendJson(res, 201, resolved, requestId);
    return true;
  }

  const docClearance = method === "POST" ? pathname.match(DOC_INSURANCE_CLEARANCE_RE) : null;
  if (docClearance?.[1] && docClearance[2]) {
    const user = await requireAuth("Sign in as a verified doctor.");
    if (!user) return true;
    const ws = await deps.doctorRepo.requireActiveClinicWorkspace({
      userId: user.id,
      clinicIdOrSlug: decodeURIComponent(docClearance[1]),
      requestId,
      clientIp,
    });
    const patientId = decodeURIComponent(docClearance[2]);
    if (!UUID_RE.test(patientId)) {
      sendProblem(res, {
        status: 404,
        code: "PATIENT_NOT_FOUND",
        title: "Not found",
        detail: "Invalid patient ID.",
        instance: pathname,
        requestId,
      });
      return true;
    }
    if (!deps.insuranceRepo) {
      failUnavailable("INSURANCE_PORTAL_UNAVAILABLE", "Service unavailable", "Health insurance module not configured.");
      return true;
    }
    const parsed = IssueInsuranceClearanceSchema.safeParse(await readJsonBody(req));
    if (!parsed.success) {
      failValidation(parsed.error);
      return true;
    }
    const cert = await deps.insuranceRepo.issueDoctorClearanceCertificate({
      doctorUserId: user.id,
      clinicId: ws.activeSession.clinic_id,
      patientId,
      clearanceStatus: parsed.data.clearance_status,
      clinicalRemarks: parsed.data.clinical_remarks,
      validDays: parsed.data.valid_days,
      requestId,
      clientIp,
    });
    sendJson(res, 201, cert, requestId);
    return true;
  }

  if (pathname === "/api/v1/insurance/workspace" && method === "GET") {
    const user = await requireAuth("Sign in as a verified Health Insurer.");
    if (!user) return true;
    if (!deps.insuranceRepo) {
      failUnavailable("INSURANCE_PORTAL_UNAVAILABLE", "Service unavailable", "Health insurance module not configured.");
      return true;
    }
    const ws = await deps.insuranceRepo.getInsurerWorkspace(user.id);
    sendJson(res, 200, ws, requestId);
    return true;
  }

  if (pathname === "/api/v1/insurance/plans" && (method === "GET" || method === "POST")) {
    const user = await requireAuth("Sign in as a verified Health Insurer.");
    if (!user) return true;
    if (!deps.insuranceRepo) {
      failUnavailable("INSURANCE_PORTAL_UNAVAILABLE", "Service unavailable", "Health insurance module not configured.");
      return true;
    }
    if (method === "GET") {
      const items = await deps.insuranceRepo.listInsurerPlans(user.id);
      sendJson(res, 200, { items }, requestId);
      return true;
    }
    const parsed = CreateInsurancePlanSchema.safeParse(await readJsonBody(req));
    if (!parsed.success) {
      failValidation(parsed.error);
      return true;
    }
    const plan = await deps.insuranceRepo.createInsurerPlan({
      insurerUserId: user.id,
      planCode: parsed.data.plan_code,
      planName: parsed.data.plan_name,
      sumInsuredPaise: parsed.data.sum_insured_paise,
      baseAnnualPremiumPaise: parsed.data.base_annual_premium_paise,
      waitingPeriodDays: parsed.data.waiting_period_days,
      requiresZeroActiveConditions: parsed.data.requires_zero_active_conditions,
      requestId,
      clientIp,
    });
    sendJson(res, 201, plan, requestId);
    return true;
  }

  const insDecision = method === "POST" ? pathname.match(INSURANCE_DECISION_RE) : null;
  if (insDecision?.[1]) {
    const user = await requireAuth("Sign in as a verified Health Insurer.");
    if (!user) return true;
    if (!deps.insuranceRepo) {
      failUnavailable("INSURANCE_PORTAL_UNAVAILABLE", "Service unavailable", "Health insurance module not configured.");
      return true;
    }
    const uwId = decodeURIComponent(insDecision[1]);
    if (!UUID_RE.test(uwId)) {
      sendProblem(res, {
        status: 404,
        code: "UNDERWRITING_REQUEST_NOT_FOUND",
        title: "Not found",
        detail: "Invalid underwriting request ID.",
        instance: pathname,
        requestId,
      });
      return true;
    }
    const parsed = RecordUnderwritingDecisionSchema.safeParse(await readJsonBody(req));
    if (!parsed.success) {
      failValidation(parsed.error);
      return true;
    }
    const updated = await deps.insuranceRepo.recordUnderwritingDecision({
      insurerUserId: user.id,
      underwritingRequestId: uwId,
      decision: parsed.data.decision,
      underwriterNotes: parsed.data.underwriter_notes,
      quotedAnnualPremiumPaise: parsed.data.quoted_annual_premium_paise,
      requestId,
      clientIp,
    });
    sendJson(res, 200, updated, requestId);
    return true;
  }

  return false;
}
