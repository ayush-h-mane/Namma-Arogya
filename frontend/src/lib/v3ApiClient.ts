import { apiRequest, createIdempotencyKey, type BillPaymentMethod } from "./apiClient";

export function formatInrPaise(paise: number): string {
  return `₹${(paise / 100).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function rupeesToPaise(rupees: string | number): number {
  const num = typeof rupees === "number" ? rupees : Number(rupees);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.round(num * 100);
}

// =========================================================================
// Module F — Health Insurance Loop (10th Portal: `insurer`)
// =========================================================================
export type ConditionResolutionStatus = "resolved" | "healed" | "in_remission";
export type ClearanceStatus =
  | "cleared_no_active_conditions"
  | "active_conditions_disclosed"
  | "conditional_review_required";
export type UnderwritingStatus =
  | "pending_doctor_clearance"
  | "pending_insurer_review"
  | "eligible"
  | "eligible_with_waiting_period"
  | "deferred_active_condition"
  | "declined"
  | "consent_revoked";
export type UnderwritingDecision =
  | "eligible"
  | "eligible_with_waiting_period"
  | "deferred_active_condition"
  | "declined";

export interface InsurerProfileDTO {
  user_id: string;
  company_name: string;
  underwriter_full_name: string;
  irdai_registration_number: string;
  contact_phone: string;
  verification_status: "pending" | "verified" | "suspended";
  created_at: string;
}

export interface UnresolvedConditionDTO {
  history_entry_id: string;
  category: string;
  title: string;
  clinical_status: string;
  recorded_date: string;
  authoring_clinic_name: string;
  authoring_doctor_name: string;
}

export interface ConditionResolutionDTO {
  id: string;
  history_entry_id: string;
  history_title: string;
  patient_id: string;
  resolved_by_clinic_id: string;
  resolved_by_clinic_name: string;
  resolved_by_doctor_user_id: string;
  resolved_by_doctor_name: string;
  resolution_status: ConditionResolutionStatus;
  clinical_verification_notes: string;
  resolved_at: string;
}

export interface InsuranceClearanceCertificateDTO {
  id: string;
  certificate_number: string;
  patient_id: string;
  clinic_id: string;
  clinic_name: string;
  doctor_user_id: string;
  doctor_name: string;
  doctor_registration_number: string;
  clearance_status: ClearanceStatus;
  unresolved_conditions_count: number;
  clinical_remarks: string;
  valid_until: string;
  issued_at: string;
}

export interface InsurancePlanDTO {
  id: string;
  insurer_user_id: string;
  company_name: string;
  plan_code: string;
  plan_name: string;
  sum_insured_paise: number;
  base_annual_premium_paise: number;
  waiting_period_days: number;
  requires_zero_active_conditions: boolean;
  status: "active" | "archived";
  created_at: string;
}

export interface UnderwritingRequestDTO {
  id: string;
  patient_id: string;
  patient_name: string;
  patient_namma_arogya_id: string;
  insurer_user_id: string;
  company_name: string;
  plan_id: string | null;
  plan_name: string | null;
  clearance_certificate_id: string | null;
  certificate_number: string | null;
  clearance_status: ClearanceStatus | null;
  unresolved_conditions_count: number | null;
  doctor_name: string | null;
  clinic_name: string | null;
  certificate_valid_until: string | null;
  patient_consent_granted: boolean;
  status: UnderwritingStatus;
  underwriter_notes: string;
  quoted_annual_premium_paise: number | null;
  decided_at: string | null;
  created_at: string;
}

export interface PatientInsurancePolicyDTO {
  id: string;
  policy_number: string;
  patient_id: string;
  insurer_user_id: string;
  company_name: string;
  plan_id: string;
  plan_name: string;
  underwriting_request_id: string;
  clearance_certificate_id: string;
  annual_premium_paise: number;
  sum_insured_paise: number;
  status: "quoted" | "active" | "lapsed" | "cancelled";
  effective_from: string | null;
  effective_until: string | null;
  created_at: string;
}

export interface PatientInsuranceReadinessDTO {
  patient_id: string;
  is_clear_for_standard_underwriting: boolean;
  active_admissions_count: number;
  unresolved_conditions: UnresolvedConditionDTO[];
  resolved_certifications: ConditionResolutionDTO[];
  clearance_certificates: InsuranceClearanceCertificateDTO[];
  available_plans: InsurancePlanDTO[];
  underwriting_requests: UnderwritingRequestDTO[];
  policies: PatientInsurancePolicyDTO[];
}

export interface DoctorPatientInsuranceStatusDTO {
  patient_id: string;
  is_clear_for_standard_underwriting: boolean;
  active_admissions_count: number;
  unresolved_conditions: UnresolvedConditionDTO[];
  resolved_certifications: ConditionResolutionDTO[];
  clearance_certificates: InsuranceClearanceCertificateDTO[];
}

export interface InsurerWorkspaceDTO {
  insurer: InsurerProfileDTO;
  plans: InsurancePlanDTO[];
  underwriting_requests: UnderwritingRequestDTO[];
}

export const insuranceApi = {
  register: (payload: {
    company_name: string;
    underwriter_full_name: string;
    email: string;
    contact_phone: string;
    irdai_registration_number: string;
    password: string;
  }) =>
    apiRequest<{
      session_active: boolean;
      email_verification_required: boolean;
      portal_role: "insurer";
      insurer: InsurerProfileDTO;
      message: string;
    }>("/api/v1/auth/insurer/register", {
      method: "POST",
      body: payload,
      skipAuthHeader: true,
    }),

  getWorkspace: (signal?: AbortSignal) =>
    apiRequest<InsurerWorkspaceDTO>("/api/v1/insurance/workspace", { signal }),

  listPlans: (signal?: AbortSignal) =>
    apiRequest<{ items: InsurancePlanDTO[] }>("/api/v1/insurance/plans", { signal }),

  createPlan: (payload: {
    plan_code: string;
    plan_name: string;
    sum_insured_paise: number;
    base_annual_premium_paise: number;
    waiting_period_days: number;
    requires_zero_active_conditions: boolean;
  }) =>
    apiRequest<InsurancePlanDTO>("/api/v1/insurance/plans", {
      method: "POST",
      body: payload,
    }),

  recordDecision: (
    requestId: string,
    payload: {
      decision: UnderwritingDecision;
      underwriter_notes: string;
      quoted_annual_premium_paise: number | null;
    },
  ) =>
    apiRequest<UnderwritingRequestDTO>(
      `/api/v1/insurance/requests/${encodeURIComponent(requestId)}/decision`,
      { method: "POST", body: payload },
    ),
};

// =========================================================================
// Module A — Family, Consent OTPs, Overrides, Notifications & V3 Patient
// =========================================================================
export type FamilyRelationship = "child" | "parent" | "spouse" | "guardian" | "other";
export type EmergencyUrgency =
  | "unconscious"
  | "life_threatening"
  | "trauma"
  | "other_emergency";

export interface PatientFamilyLinkDTO {
  id: string;
  primary_patient_id: string;
  dependent_patient_id: string;
  dependent_namma_arogya_id: string;
  dependent_full_name: string;
  relationship: FamilyRelationship;
  can_view_records: boolean;
  can_approve_emergency: boolean;
  status: "active" | "revoked";
  created_at: string;
  revoked_at: string | null;
}

export interface PatientConsentOtpPatientDTO {
  id: string;
  clinic_id: string;
  clinic_name: string;
  doctor_user_id: string;
  doctor_name: string;
  otp_code_preview: string;
  purpose: string;
  status: "pending" | "verified" | "expired" | "revoked";
  expires_at: string;
  verified_at: string | null;
  session_expires_at: string | null;
  created_at: string;
}

export interface EmergencyOverrideLogDTO {
  id: string;
  patient_id: string;
  clinic_id: string;
  clinic_name: string;
  doctor_user_id: string;
  doctor_name: string;
  clinical_urgency: EmergencyUrgency;
  override_reason: string;
  session_expires_at: string;
  created_at: string;
}

export interface UserNotificationDTO {
  id: string;
  recipient_user_id: string;
  category: string;
  title: string;
  message: string;
  reference_type: string | null;
  reference_id: string | null;
  is_read: boolean;
  read_at: string | null;
  created_at: string;
}

export interface PharmacyBillItemDTO {
  id: string;
  bill_id: string;
  medicine_name: string;
  batch_number: string;
  quantity: number;
  unit_price_paise: number;
  gst_rate_bps: number;
  line_subtotal_paise: number;
  line_gst_paise: number;
  line_total_paise: number;
  sort_order: number;
}

export interface PharmacyBillDTO {
  id: string;
  invoice_number: string;
  clinic_id: string;
  clinic_name: string;
  patient_id: string;
  patient_name: string;
  patient_namma_arogya_id: string;
  prescription_id: string | null;
  status: "unpaid" | "paid" | "void";
  subtotal_paise: number;
  gst_total_paise: number;
  total_paise: number;
  payment_method: BillPaymentMethod | null;
  payment_reference: string | null;
  paid_at: string | null;
  void_reason: string | null;
  created_by_user_id: string;
  created_at: string;
  items: PharmacyBillItemDTO[];
}

export interface PatientReferralDTO {
  id: string;
  patient_id: string;
  patient_name: string;
  patient_namma_arogya_id: string;
  from_clinic_id: string;
  from_clinic_name: string;
  from_doctor_user_id: string;
  from_doctor_name: string;
  to_clinic_id: string | null;
  to_clinic_name: string | null;
  target_specialty: string;
  urgency: "routine" | "urgent" | "emergency";
  reason: string;
  status: "open" | "accepted" | "completed" | "cancelled";
  accepted_by_doctor_user_id: string | null;
  created_at: string;
}

export const patientV3Api = {
  getInsuranceReadiness: (signal?: AbortSignal) =>
    apiRequest<PatientInsuranceReadinessDTO>("/api/v1/portal/insurance/readiness", { signal }),

  createUnderwritingRequest: (payload: {
    insurer_user_id: string;
    plan_id: string | null;
    patient_consent_accepted: true;
  }) =>
    apiRequest<UnderwritingRequestDTO>("/api/v1/portal/insurance/requests", {
      method: "POST",
      body: payload,
    }),

  revokeUnderwritingRequest: (requestId: string) =>
    apiRequest<UnderwritingRequestDTO>(
      `/api/v1/portal/insurance/requests/${encodeURIComponent(requestId)}/revoke`,
      { method: "POST" },
    ),

  listFamily: (signal?: AbortSignal) =>
    apiRequest<{ items: PatientFamilyLinkDTO[] }>("/api/v1/portal/family", { signal }),

  createFamilyLink: (payload: {
    dependent_namma_arogya_id: string;
    relationship: FamilyRelationship;
    can_view_records: boolean;
    can_approve_emergency: boolean;
  }) =>
    apiRequest<PatientFamilyLinkDTO>("/api/v1/portal/family", {
      method: "POST",
      body: payload,
    }),

  revokeFamilyLink: (linkId: string) =>
    apiRequest<PatientFamilyLinkDTO>(
      `/api/v1/portal/family/${encodeURIComponent(linkId)}/revoke`,
      { method: "POST" },
    ),

  listConsentOtps: (signal?: AbortSignal) =>
    apiRequest<{ items: PatientConsentOtpPatientDTO[] }>("/api/v1/portal/consent-otps", {
      signal,
    }),

  listEmergencyOverrides: (signal?: AbortSignal) =>
    apiRequest<{ items: EmergencyOverrideLogDTO[] }>("/api/v1/portal/emergency-overrides", {
      signal,
    }),

  listNotifications: (signal?: AbortSignal) =>
    apiRequest<{ items: UserNotificationDTO[] }>("/api/v1/portal/notifications", { signal }),

  markNotificationRead: (notificationId: string) =>
    apiRequest<UserNotificationDTO>(
      `/api/v1/portal/notifications/${encodeURIComponent(notificationId)}/read`,
      { method: "POST" },
    ),

  listPharmacyBills: (signal?: AbortSignal) =>
    apiRequest<{ items: PharmacyBillDTO[] }>("/api/v1/portal/pharmacy-bills", { signal }),

  listReferrals: (signal?: AbortSignal) =>
    apiRequest<{ items: PatientReferralDTO[] }>("/api/v1/portal/referrals", { signal }),
};

// =========================================================================
// Module B — Manager Portal (8th Portal), Beds, Shifts, Admissions, Handovers
// =========================================================================
export type ShiftLabel = "morning" | "evening" | "night" | "general";
export type ShiftStatus = "scheduled" | "on_duty" | "completed" | "on_leave" | "cancelled";
export type BedType =
  | "general"
  | "semi_private"
  | "private"
  | "icu"
  | "emergency"
  | "maternity"
  | "pediatric";
export type BedStatus = "available" | "occupied" | "maintenance" | "reserved";
export type EscalationSeverity = "medium" | "high" | "critical";

export interface ManagerProfileDTO {
  user_id: string;
  full_name: string;
  staff_role: "clinic_admin";
  license_number: string | null;
  verification_status: string;
}

export interface ManagerClinicMembershipDTO {
  membership_id: string;
  clinic_id: string;
  clinic_name: string;
  clinic_slug: string;
  city: string;
  facility_type: string;
}

export interface LiveClinicActivityDTO {
  clinic_id: string;
  active_doctors_count: number;
  on_duty_staff_count: number;
  pending_nurse_tasks_count: number;
  overdue_nurse_tasks_count: number;
  open_escalations_count: number;
  today_appointments_count: number;
  waiting_queue_count: number;
  occupied_beds_count: number;
  available_beds_count: number;
  active_admissions_count: number;
}

export interface ManagerWorkspaceDTO {
  manager: ManagerProfileDTO;
  clinics: ManagerClinicMembershipDTO[];
  selected_clinic_id: string | null;
  live_activity: LiveClinicActivityDTO | null;
}

export interface ManagerStaffSummaryDTO {
  membership_id: string;
  user_id: string;
  full_name: string;
  role_code: string;
  verification_status: string;
  status: string;
}

export interface ManagerOperationalReportDTO {
  clinic_id: string;
  total_appointments_30d: number;
  completed_appointments_30d: number;
  walk_ins_30d: number;
  encounters_finalized_30d: number;
  lab_orders_completed_30d: number;
  admissions_30d: number;
}

export interface StaffShiftDTO {
  id: string;
  clinic_id: string;
  staff_user_id: string;
  staff_name: string;
  role_code: string;
  ward_or_department: string;
  shift_label: ShiftLabel;
  shift_date: string;
  status: ShiftStatus;
  notes: string;
  created_at: string;
}

export interface ClinicBedDTO {
  id: string;
  clinic_id: string;
  ward_name: string;
  bed_code: string;
  bed_type: BedType;
  status: BedStatus;
  daily_rate_paise: number;
  updated_at: string;
}

export interface PatientAdmissionDTO {
  id: string;
  clinic_id: string;
  patient_id: string;
  patient_name: string;
  patient_namma_arogya_id: string;
  bed_id: string | null;
  bed_code: string | null;
  admitting_doctor_user_id: string;
  ward_name: string;
  admission_reason: string;
  status: "admitted" | "discharged" | "transferred";
  admitted_at: string;
  discharged_at: string | null;
  discharge_notes: string;
}

export interface NurseHandoverDTO {
  id: string;
  clinic_id: string;
  ward_name: string;
  shift_label: ShiftLabel;
  outgoing_nurse_user_id: string;
  outgoing_nurse_name: string;
  incoming_nurse_user_id: string | null;
  pending_task_count: number;
  handover_notes: string;
  acknowledged_at: string | null;
  created_at: string;
}

export interface NurseTaskEscalationDTO {
  id: string;
  clinic_id: string;
  task_id: string;
  escalated_by_user_id: string;
  severity: EscalationSeverity;
  reason: string;
  created_at: string;
}

export type ExpenseCategory =
  | "supplies"
  | "utilities"
  | "equipment"
  | "rent"
  | "maintenance"
  | "other";

export interface StaffPayrollDTO {
  id: string;
  clinic_id: string;
  staff_user_id: string;
  staff_name: string;
  role_code: string;
  pay_period: string;
  base_salary_paise: number;
  allowances_paise: number;
  deductions_paise: number;
  net_pay_paise: number;
  status: "pending" | "paid" | "cancelled";
  payment_reference: string | null;
  paid_at: string | null;
  created_at: string;
}

export interface ClinicExpenseDTO {
  id: string;
  clinic_id: string;
  category: ExpenseCategory;
  vendor_name: string;
  description: string;
  amount_paise: number;
  expense_date: string;
  receipt_reference: string;
  status: "recorded" | "approved" | "rejected";
  recorded_by_user_id: string;
  approved_by_user_id: string | null;
  approved_at: string | null;
  created_at: string;
}

export interface ClinicFinancialSummaryDTO {
  clinic_id: string;
  clinic_name: string;
  clinic_revenue_paise: number;
  pharmacy_revenue_paise: number;
  total_revenue_paise: number;
  payroll_paid_paise: number;
  expenses_approved_paise: number;
  net_operating_paise: number;
}

export interface OwnerFinancialAnalyticsDTO {
  total_clinic_revenue_paise: number;
  total_pharmacy_revenue_paise: number;
  total_revenue_paise: number;
  total_payroll_paid_paise: number;
  total_expenses_approved_paise: number;
  net_operating_paise: number;
  clinics: ClinicFinancialSummaryDTO[];
}

function clinicParam(clinicId?: string): string {
  return clinicId ? `?clinic_id=${encodeURIComponent(clinicId)}` : "";
}

export const managerApi = {
  getWorkspace: (clinicId?: string, signal?: AbortSignal) =>
    apiRequest<ManagerWorkspaceDTO>(`/api/v1/manager/workspace${clinicParam(clinicId)}`, {
      signal,
    }),

  listStaff: (clinicId?: string, signal?: AbortSignal) =>
    apiRequest<{ clinic_id: string | null; items: ManagerStaffSummaryDTO[] }>(
      `/api/v1/manager/staff${clinicParam(clinicId)}`,
      { signal },
    ),

  getLiveActivity: (clinicId?: string, signal?: AbortSignal) =>
    apiRequest<LiveClinicActivityDTO | { live_activity: null }>(
      `/api/v1/manager/live-activity${clinicParam(clinicId)}`,
      { signal },
    ),

  getReports: (clinicId?: string, signal?: AbortSignal) =>
    apiRequest<ManagerOperationalReportDTO | { report: null }>(
      `/api/v1/manager/reports${clinicParam(clinicId)}`,
      { signal },
    ),

  listShifts: (clinicId?: string, signal?: AbortSignal) =>
    apiRequest<{ clinic_id: string | null; items: StaffShiftDTO[] }>(
      `/api/v1/manager/shifts${clinicParam(clinicId)}`,
      { signal },
    ),

  upsertShift: (payload: {
    clinic_id?: string;
    staff_user_id: string;
    ward_or_department: string;
    shift_label: ShiftLabel;
    shift_date: string;
    status: ShiftStatus;
    notes: string;
  }) =>
    apiRequest<StaffShiftDTO>("/api/v1/manager/shifts", {
      method: "POST",
      body: payload,
    }),

  updateShiftStatus: (shiftId: string, payload: { clinic_id?: string; status: ShiftStatus }) =>
    apiRequest<StaffShiftDTO>(`/api/v1/manager/shifts/${encodeURIComponent(shiftId)}`, {
      method: "PATCH",
      body: payload,
    }),

  listBeds: (clinicId?: string, signal?: AbortSignal) =>
    apiRequest<{ clinic_id: string | null; items: ClinicBedDTO[] }>(
      `/api/v1/manager/beds${clinicParam(clinicId)}`,
      { signal },
    ),

  createBed: (payload: {
    clinic_id?: string;
    ward_name: string;
    bed_code: string;
    bed_type: BedType;
    daily_rate_paise: number;
  }) =>
    apiRequest<ClinicBedDTO>("/api/v1/manager/beds", {
      method: "POST",
      body: payload,
    }),

  updateBedStatus: (bedId: string, payload: { clinic_id?: string; status: BedStatus }) =>
    apiRequest<ClinicBedDTO>(`/api/v1/manager/beds/${encodeURIComponent(bedId)}`, {
      method: "PATCH",
      body: payload,
    }),

  listPayroll: (clinicId?: string, signal?: AbortSignal) =>
    apiRequest<{ clinic_id: string | null; items: StaffPayrollDTO[] }>(
      `/api/v1/manager/payroll${clinicParam(clinicId)}`,
      { signal },
    ),

  createPayroll: (payload: {
    clinic_id?: string;
    staff_user_id: string;
    pay_period: string;
    base_salary_paise: number;
    allowances_paise: number;
    deductions_paise: number;
  }) =>
    apiRequest<StaffPayrollDTO>("/api/v1/manager/payroll", {
      method: "POST",
      body: payload,
      headers: { "Idempotency-Key": createIdempotencyKey() },
    }),

  markPayrollPaid: (payrollId: string, payload: { clinic_id?: string; payment_reference: string }) =>
    apiRequest<StaffPayrollDTO>(`/api/v1/manager/payroll/${encodeURIComponent(payrollId)}/pay`, {
      method: "POST",
      body: payload,
    }),

  listExpenses: (clinicId?: string, signal?: AbortSignal) =>
    apiRequest<{ clinic_id: string | null; items: ClinicExpenseDTO[] }>(
      `/api/v1/manager/expenses${clinicParam(clinicId)}`,
      { signal },
    ),

  createExpense: (payload: {
    clinic_id?: string;
    category: ExpenseCategory;
    vendor_name: string;
    description: string;
    amount_paise: number;
    expense_date: string;
    receipt_reference: string;
  }) =>
    apiRequest<ClinicExpenseDTO>("/api/v1/manager/expenses", {
      method: "POST",
      body: payload,
      headers: { "Idempotency-Key": createIdempotencyKey() },
    }),

  reviewExpense: (
    expenseId: string,
    payload: { clinic_id?: string; decision: "approved" | "rejected" },
  ) =>
    apiRequest<ClinicExpenseDTO>(
      `/api/v1/manager/expenses/${encodeURIComponent(expenseId)}/review`,
      { method: "POST", body: payload },
    ),
};

// =========================================================================
// Module E — Platform Admin Portal (9th Portal) & Templates / Referrals
// =========================================================================
export type PlatformVerificationEntityType = "clinic" | "doctor" | "staff" | "insurer";

export interface PlatformAdminProfileDTO {
  user_id: string;
  full_name: string;
  status: "active" | "suspended";
  created_at: string;
}

export interface PlatformWorkspaceDTO {
  admin: PlatformAdminProfileDTO;
  total_clinics: number;
  active_clinics: number;
  verified_doctors: number;
  verified_staff: number;
  open_security_events: number;
  emergency_overrides_24h: number;
}

export interface VerificationQueueItemDTO {
  entity_type: PlatformVerificationEntityType;
  entity_id: string;
  label: string;
  sublabel: string;
  license_or_registration: string | null;
  status: string;
  created_at: string;
}

export interface PlatformSecurityEventDTO {
  id: string;
  occurred_at: string;
  event_type: string;
  severity: string;
  clinic_id: string | null;
  resolved_at: string | null;
}

export interface RxTemplateItemDTO {
  medicine_name: string;
  dosage: string;
  frequency: string;
  duration: string;
  instructions: string;
}

export interface DoctorRxTemplateDTO {
  id: string;
  clinic_id: string;
  doctor_user_id: string;
  template_name: string;
  specialty: string;
  notes: string;
  items: RxTemplateItemDTO[];
  created_at: string;
}

export interface PlatformSiemSummaryDTO {
  posture: {
    waf_managed: boolean;
    ids_ips_active: boolean;
    field_encryption_active: boolean;
    doctor_mfa_enforced: boolean;
    privileged_mfa_enforced: boolean;
  };
  open_security_events: number;
  emergency_overrides_24h: number;
  severity_breakdown: {
    low: number;
    medium: number;
    high: number;
    critical: number;
  };
  shield: {
    total_inspected: number;
    waf_blocked_count: number;
    ids_alerts_count: number;
    ips_quarantined_blocks_count: number;
    active_quarantined_ips: Array<{
      ip_address: string;
      reason: string;
      blocked_at: string;
      blocked_until: string;
      offense_count: number;
    }>;
  };
}

export interface PlatformRbacMatrixDTO {
  roles: Array<{
    role: string;
    permissions: string[];
    zero_phi_boundary: boolean;
  }>;
  total_permissions: number;
}

export const platformApi = {
  getWorkspace: (signal?: AbortSignal) =>
    apiRequest<PlatformWorkspaceDTO>("/api/v1/platform/workspace", { signal }),

  listVerifications: (signal?: AbortSignal) =>
    apiRequest<{ items: VerificationQueueItemDTO[] }>("/api/v1/platform/verifications", { signal }),

  reviewVerification: (payload: {
    entity_type: PlatformVerificationEntityType;
    entity_id: string;
    decision: "verified" | "suspended";
  }) =>
    apiRequest<VerificationQueueItemDTO>("/api/v1/platform/verifications/review", {
      method: "POST",
      body: payload,
    }),

  listSecurityEvents: (signal?: AbortSignal) =>
    apiRequest<{ items: PlatformSecurityEventDTO[] }>("/api/v1/platform/security-events", {
      signal,
    }),

  getSiemSummary: (signal?: AbortSignal) =>
    apiRequest<PlatformSiemSummaryDTO>("/api/v1/platform/siem/summary", { signal }),

  resolveSecurityEvent: (eventId: string) =>
    apiRequest<PlatformSecurityEventDTO>(
      `/api/v1/platform/security-events/${encodeURIComponent(eventId)}/resolve`,
      { method: "POST" },
    ),

  unblockIpsIp: (ipAddress: string) =>
    apiRequest<{ ip_address: string; unblocked: boolean }>("/api/v1/platform/ips/unblock", {
      method: "POST",
      body: { ip_address: ipAddress },
    }),

  getRbacMatrix: (signal?: AbortSignal) =>
    apiRequest<PlatformRbacMatrixDTO>("/api/v1/platform/rbac-matrix", { signal }),
};

// =========================================================================
// Doctor V3 Extensions
// =========================================================================
export interface PharmacyInventoryItemDTO {
  id: string;
  clinic_id: string;
  medicine_name: string;
  generic_name: string;
  batch_number: string;
  expiry_date: string;
  quantity_in_stock: number;
  reorder_level: number;
  unit_price_paise: number;
  is_low_stock: boolean;
  expiring_within_30_days: boolean;
  updated_at: string;
}

export interface PrescriptionSubstitutionDTO {
  id: string;
  clinic_id: string;
  prescription_id: string;
  patient_id: string;
  requested_by_user_id: string;
  original_medicine: string;
  proposed_medicine: string;
  reason: string;
  status: "pending" | "approved" | "rejected";
  reviewed_by_doctor_user_id: string | null;
  reviewer_notes: string;
  reviewed_at: string | null;
  created_at: string;
}

export const doctorV3Api = {
  getPatientInsuranceStatus: (clinicSlugOrId: string, patientId: string, signal?: AbortSignal) =>
    apiRequest<DoctorPatientInsuranceStatusDTO>(
      `/api/v1/clinics/${encodeURIComponent(clinicSlugOrId)}/doctor/patients/${encodeURIComponent(patientId)}/insurance-status`,
      { signal },
    ),

  resolvePatientCondition: (
    clinicSlugOrId: string,
    patientId: string,
    historyEntryId: string,
    payload: {
      resolution_status: ConditionResolutionStatus;
      clinical_verification_notes: string;
    },
  ) =>
    apiRequest<ConditionResolutionDTO>(
      `/api/v1/clinics/${encodeURIComponent(clinicSlugOrId)}/doctor/patients/${encodeURIComponent(patientId)}/history-entries/${encodeURIComponent(historyEntryId)}/resolve`,
      { method: "POST", body: payload },
    ),

  issueInsuranceClearance: (
    clinicSlugOrId: string,
    patientId: string,
    payload: {
      clearance_status: ClearanceStatus;
      clinical_remarks: string;
      valid_days: number;
    },
  ) =>
    apiRequest<InsuranceClearanceCertificateDTO>(
      `/api/v1/clinics/${encodeURIComponent(clinicSlugOrId)}/doctor/patients/${encodeURIComponent(patientId)}/insurance-clearance`,
      { method: "POST", body: payload },
    ),

  requestConsentOtp: (clinicSlugOrId: string, patientId: string, purpose = "consultation_write") =>
    apiRequest<{
      otp_request_id: string;
      patient_id: string;
      clinic_id: string;
      purpose: string;
      status: "pending";
      expires_at: string;
    }>(
      `/api/v1/clinics/${encodeURIComponent(clinicSlugOrId)}/doctor/patients/${encodeURIComponent(patientId)}/consent-otp/request`,
      { method: "POST", body: { purpose } },
    ),

  verifyConsentOtp: (clinicSlugOrId: string, patientId: string, otpCode: string) =>
    apiRequest<{
      verified: boolean;
      otp_request_id: string;
      session_expires_at: string;
    }>(
      `/api/v1/clinics/${encodeURIComponent(clinicSlugOrId)}/doctor/patients/${encodeURIComponent(patientId)}/consent-otp/verify`,
      { method: "POST", body: { otp_code: otpCode } },
    ),

  createEmergencyOverride: (
    clinicSlugOrId: string,
    patientId: string,
    payload: { clinical_urgency: EmergencyUrgency; override_reason: string },
  ) =>
    apiRequest<EmergencyOverrideLogDTO>(
      `/api/v1/clinics/${encodeURIComponent(clinicSlugOrId)}/doctor/patients/${encodeURIComponent(patientId)}/emergency-override`,
      { method: "POST", body: payload },
    ),

  listAdmissions: (clinicSlugOrId: string, signal?: AbortSignal) =>
    apiRequest<{ items: PatientAdmissionDTO[] }>(
      `/api/v1/clinics/${encodeURIComponent(clinicSlugOrId)}/doctor/admissions`,
      { signal },
    ),

  createAdmission: (
    clinicSlugOrId: string,
    patientId: string,
    payload: { bed_id: string | null; ward_name: string; admission_reason: string },
  ) =>
    apiRequest<PatientAdmissionDTO>(
      `/api/v1/clinics/${encodeURIComponent(clinicSlugOrId)}/doctor/patients/${encodeURIComponent(patientId)}/admissions`,
      { method: "POST", body: payload },
    ),

  dischargeAdmission: (clinicSlugOrId: string, admissionId: string, dischargeNotes: string) =>
    apiRequest<PatientAdmissionDTO>(
      `/api/v1/clinics/${encodeURIComponent(clinicSlugOrId)}/doctor/admissions/${encodeURIComponent(admissionId)}/discharge`,
      { method: "POST", body: { discharge_notes: dischargeNotes } },
    ),

  listBeds: (clinicSlugOrId: string, signal?: AbortSignal) =>
    apiRequest<{ items: ClinicBedDTO[] }>(
      `/api/v1/clinics/${encodeURIComponent(clinicSlugOrId)}/doctor/beds`,
      { signal },
    ),

  listEscalations: (clinicSlugOrId: string, signal?: AbortSignal) =>
    apiRequest<{ items: NurseTaskEscalationDTO[] }>(
      `/api/v1/clinics/${encodeURIComponent(clinicSlugOrId)}/doctor/escalations`,
      { signal },
    ),

  listSubstitutions: (clinicSlugOrId: string, signal?: AbortSignal) =>
    apiRequest<{ items: PrescriptionSubstitutionDTO[] }>(
      `/api/v1/clinics/${encodeURIComponent(clinicSlugOrId)}/doctor/substitutions`,
      { signal },
    ),

  reviewSubstitution: (
    clinicSlugOrId: string,
    substitutionId: string,
    payload: { decision: "approved" | "rejected"; reviewer_notes: string },
  ) =>
    apiRequest<PrescriptionSubstitutionDTO>(
      `/api/v1/clinics/${encodeURIComponent(clinicSlugOrId)}/doctor/substitutions/${encodeURIComponent(substitutionId)}/review`,
      { method: "POST", body: payload },
    ),

  listTemplates: (clinicSlugOrId: string, signal?: AbortSignal) =>
    apiRequest<{ items: DoctorRxTemplateDTO[] }>(
      `/api/v1/clinics/${encodeURIComponent(clinicSlugOrId)}/doctor/templates`,
      { signal },
    ),

  createTemplate: (
    clinicSlugOrId: string,
    payload: {
      template_name: string;
      specialty: string;
      notes: string;
      items: RxTemplateItemDTO[];
    },
  ) =>
    apiRequest<DoctorRxTemplateDTO>(
      `/api/v1/clinics/${encodeURIComponent(clinicSlugOrId)}/doctor/templates`,
      { method: "POST", body: payload },
    ),

  deleteTemplate: (clinicSlugOrId: string, templateId: string) =>
    apiRequest<{ deleted: boolean }>(
      `/api/v1/clinics/${encodeURIComponent(clinicSlugOrId)}/doctor/templates/${encodeURIComponent(templateId)}`,
      { method: "DELETE" },
    ),

  listReferrals: (clinicSlugOrId: string, signal?: AbortSignal) =>
    apiRequest<{ items: PatientReferralDTO[] }>(
      `/api/v1/clinics/${encodeURIComponent(clinicSlugOrId)}/doctor/referrals`,
      { signal },
    ),

  createReferral: (
    clinicSlugOrId: string,
    patientId: string,
    payload: {
      to_clinic_id: string | null;
      target_specialty: string;
      urgency: "routine" | "urgent" | "emergency";
      reason: string;
    },
  ) =>
    apiRequest<PatientReferralDTO>(
      `/api/v1/clinics/${encodeURIComponent(clinicSlugOrId)}/doctor/patients/${encodeURIComponent(patientId)}/referrals`,
      { method: "POST", body: payload },
    ),

  updateReferralStatus: (
    clinicSlugOrId: string,
    referralId: string,
    status: "accepted" | "completed" | "cancelled",
  ) =>
    apiRequest<PatientReferralDTO>(
      `/api/v1/clinics/${encodeURIComponent(clinicSlugOrId)}/doctor/referrals/${encodeURIComponent(referralId)}`,
      { method: "PATCH", body: { status } },
    ),
};

// =========================================================================
// Owner, Nurse & Pharmacy V3 Extensions
// =========================================================================
export const ownerV3Api = {
  getFinancialAnalytics: (signal?: AbortSignal) =>
    apiRequest<OwnerFinancialAnalyticsDTO>("/api/v1/owner/analytics/financials", { signal }),

  listFacilityPayroll: (clinicId: string, signal?: AbortSignal) =>
    apiRequest<{ clinic_id: string; items: StaffPayrollDTO[] }>(
      `/api/v1/owner/facilities/${encodeURIComponent(clinicId)}/payroll`,
      { signal },
    ),

  createFacilityPayroll: (
    clinicId: string,
    payload: {
      staff_user_id: string;
      pay_period: string;
      base_salary_paise: number;
      allowances_paise: number;
      deductions_paise: number;
    },
  ) =>
    apiRequest<StaffPayrollDTO>(
      `/api/v1/owner/facilities/${encodeURIComponent(clinicId)}/payroll`,
      { method: "POST", body: payload },
    ),

  markFacilityPayrollPaid: (clinicId: string, payrollId: string, paymentReference: string) =>
    apiRequest<StaffPayrollDTO>(
      `/api/v1/owner/facilities/${encodeURIComponent(clinicId)}/payroll/${encodeURIComponent(payrollId)}/pay`,
      { method: "POST", body: { payment_reference: paymentReference } },
    ),

  listFacilityExpenses: (clinicId: string, signal?: AbortSignal) =>
    apiRequest<{ clinic_id: string; items: ClinicExpenseDTO[] }>(
      `/api/v1/owner/facilities/${encodeURIComponent(clinicId)}/expenses`,
      { signal },
    ),

  createFacilityExpense: (
    clinicId: string,
    payload: {
      category: ExpenseCategory;
      vendor_name: string;
      description: string;
      amount_paise: number;
      expense_date: string;
      receipt_reference: string;
    },
  ) =>
    apiRequest<ClinicExpenseDTO>(
      `/api/v1/owner/facilities/${encodeURIComponent(clinicId)}/expenses`,
      { method: "POST", body: payload },
    ),

  reviewFacilityExpense: (
    clinicId: string,
    expenseId: string,
    decision: "approved" | "rejected",
  ) =>
    apiRequest<ClinicExpenseDTO>(
      `/api/v1/owner/facilities/${encodeURIComponent(clinicId)}/expenses/${encodeURIComponent(expenseId)}/review`,
      { method: "POST", body: { decision } },
    ),
};

export const nurseV3Api = {
  listHandovers: (clinicId?: string, signal?: AbortSignal) =>
    apiRequest<{ items: NurseHandoverDTO[] }>(
      `/api/v1/nurse/handovers${clinicParam(clinicId)}`,
      { signal },
    ),

  createHandover: (payload: {
    clinic_id?: string;
    ward_name: string;
    shift_label: ShiftLabel;
    pending_task_count: number;
    handover_notes: string;
  }) =>
    apiRequest<NurseHandoverDTO>("/api/v1/nurse/handovers", {
      method: "POST",
      body: payload,
    }),

  acknowledgeHandover: (handoverId: string, clinicId?: string) =>
    apiRequest<NurseHandoverDTO>(
      `/api/v1/nurse/handovers/${encodeURIComponent(handoverId)}/acknowledge${clinicParam(clinicId)}`,
      { method: "POST" },
    ),

  listEscalations: (clinicId?: string, signal?: AbortSignal) =>
    apiRequest<{ items: NurseTaskEscalationDTO[] }>(
      `/api/v1/nurse/escalations${clinicParam(clinicId)}`,
      { signal },
    ),

  escalateTask: (
    taskId: string,
    payload: { clinic_id?: string; severity: EscalationSeverity; reason: string },
  ) =>
    apiRequest<NurseTaskEscalationDTO>(
      `/api/v1/nurse/tasks/${encodeURIComponent(taskId)}/escalate`,
      { method: "POST", body: payload },
    ),
};

export const pharmacyV3Api = {
  listInventory: (clinicId?: string, signal?: AbortSignal) =>
    apiRequest<{ clinic_id: string; items: PharmacyInventoryItemDTO[] }>(
      `/api/v1/pharmacy/inventory${clinicParam(clinicId)}`,
      { signal },
    ),

  upsertInventory: (payload: {
    clinic_id?: string;
    medicine_name: string;
    generic_name: string;
    batch_number: string;
    expiry_date: string;
    quantity_in_stock: number;
    reorder_level: number;
    unit_price_paise: number;
  }) =>
    apiRequest<PharmacyInventoryItemDTO>("/api/v1/pharmacy/inventory", {
      method: "POST",
      body: payload,
    }),

  adjustStock: (
    itemId: string,
    payload: { clinic_id?: string; quantity_delta: number; reason: string },
  ) =>
    apiRequest<PharmacyInventoryItemDTO>(
      `/api/v1/pharmacy/inventory/${encodeURIComponent(itemId)}/adjust`,
      { method: "POST", body: payload },
    ),

  listSubstitutions: (clinicId?: string, signal?: AbortSignal) =>
    apiRequest<{ clinic_id: string; items: PrescriptionSubstitutionDTO[] }>(
      `/api/v1/pharmacy/substitutions${clinicParam(clinicId)}`,
      { signal },
    ),

  createSubstitution: (
    prescriptionId: string,
    payload: {
      clinic_id?: string;
      original_medicine: string;
      proposed_medicine: string;
      reason: string;
    },
  ) =>
    apiRequest<PrescriptionSubstitutionDTO>(
      `/api/v1/pharmacy/prescriptions/${encodeURIComponent(prescriptionId)}/substitutions`,
      { method: "POST", body: payload },
    ),

  listBills: (clinicId?: string, signal?: AbortSignal) =>
    apiRequest<{ clinic_id: string; items: PharmacyBillDTO[] }>(
      `/api/v1/pharmacy/bills${clinicParam(clinicId)}`,
      { signal },
    ),

  createBill: (payload: {
    clinic_id?: string;
    namma_arogya_id: string;
    prescription_id: string | null;
    items: Array<{
      medicine_name: string;
      batch_number: string;
      quantity: number;
      unit_price_paise: number;
      gst_rate_bps: number;
    }>;
    mark_paid_immediately: boolean;
    payment_method: BillPaymentMethod | null;
    payment_reference: string;
  }) =>
    apiRequest<PharmacyBillDTO>("/api/v1/pharmacy/bills", {
      method: "POST",
      body: payload,
      headers: { "Idempotency-Key": createIdempotencyKey() },
    }),

  payBill: (
    billId: string,
    payload: { payment_method: BillPaymentMethod; payment_reference: string },
    clinicId?: string,
  ) =>
    apiRequest<PharmacyBillDTO>(
      `/api/v1/pharmacy/bills/${encodeURIComponent(billId)}/pay${clinicParam(clinicId)}`,
      {
        method: "POST",
        body: payload,
        headers: { "Idempotency-Key": createIdempotencyKey() },
      },
    ),

  voidBill: (billId: string, reason: string, clinicId?: string) =>
    apiRequest<PharmacyBillDTO>(
      `/api/v1/pharmacy/bills/${encodeURIComponent(billId)}/void${clinicParam(clinicId)}`,
      { method: "POST", body: { reason } },
    ),
};
