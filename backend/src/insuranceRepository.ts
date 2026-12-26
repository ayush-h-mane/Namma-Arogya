/**
 * Namma Arogya V3 (Module F) — Health Insurance Loop (10th Portal: `insurer`) Repository.
 *
 * Security & clinical-loop invariants:
 * - Doctors CANNOT issue `cleared_no_active_conditions` while any unresolved active condition
 *   (fracture/disease) or active inpatient admission exists (`409 ACTIVE_HEALTH_CONDITIONS_PRESENT`).
 * - Insurers CANNOT approve `eligible` on plans requiring zero active conditions without a valid
 *   doctor-issued `cleared_no_active_conditions` certificate (`409 DOCTOR_CLEARANCE_REQUIRED`).
 * - Insurers see ONLY patient-consented underwriting requests (`patient_consent_granted = true` and
 *   not revoked) and NEVER see `private_clinical_notes` or raw prescription contents.
 * - Every resolution, clearance, consent grant/revocation, and decision emits immutable `audit_logs`.
 */

import { createDatabaseConnector } from "@aws-amplifygen3/db-js";
import pg from "pg";

import { sanitizeAuditMetadata } from "./schemas.js";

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
  readonly user_id: string;
  readonly company_name: string;
  readonly underwriter_full_name: string;
  readonly irdai_registration_number: string;
  readonly contact_phone: string;
  readonly verification_status: "pending" | "verified" | "suspended";
  readonly created_at: string;
}

export interface UnresolvedConditionDTO {
  readonly history_entry_id: string;
  readonly category: string;
  readonly title: string;
  readonly clinical_status: string;
  readonly recorded_date: string;
  readonly authoring_clinic_name: string;
  readonly authoring_doctor_name: string;
}

export interface ConditionResolutionDTO {
  readonly id: string;
  readonly history_entry_id: string;
  readonly history_title: string;
  readonly patient_id: string;
  readonly resolved_by_clinic_id: string;
  readonly resolved_by_clinic_name: string;
  readonly resolved_by_doctor_user_id: string;
  readonly resolved_by_doctor_name: string;
  readonly resolution_status: ConditionResolutionStatus;
  readonly clinical_verification_notes: string;
  readonly resolved_at: string;
}

export interface InsuranceClearanceCertificateDTO {
  readonly id: string;
  readonly certificate_number: string;
  readonly patient_id: string;
  readonly clinic_id: string;
  readonly clinic_name: string;
  readonly doctor_user_id: string;
  readonly doctor_name: string;
  readonly doctor_registration_number: string;
  readonly clearance_status: ClearanceStatus;
  readonly unresolved_conditions_count: number;
  readonly clinical_remarks: string;
  readonly valid_until: string;
  readonly issued_at: string;
}

export interface InsurancePlanDTO {
  readonly id: string;
  readonly insurer_user_id: string;
  readonly company_name: string;
  readonly plan_code: string;
  readonly plan_name: string;
  readonly sum_insured_paise: number;
  readonly base_annual_premium_paise: number;
  readonly waiting_period_days: number;
  readonly requires_zero_active_conditions: boolean;
  readonly status: "active" | "archived";
  readonly created_at: string;
}

export interface UnderwritingRequestDTO {
  readonly id: string;
  readonly patient_id: string;
  readonly patient_name: string;
  readonly patient_namma_arogya_id: string;
  readonly insurer_user_id: string;
  readonly company_name: string;
  readonly plan_id: string | null;
  readonly plan_name: string | null;
  readonly clearance_certificate_id: string | null;
  readonly certificate_number: string | null;
  readonly clearance_status: ClearanceStatus | null;
  readonly unresolved_conditions_count: number | null;
  readonly doctor_name: string | null;
  readonly clinic_name: string | null;
  readonly certificate_valid_until: string | null;
  readonly patient_consent_granted: boolean;
  readonly status: UnderwritingStatus;
  readonly underwriter_notes: string;
  readonly quoted_annual_premium_paise: number | null;
  readonly decided_at: string | null;
  readonly created_at: string;
}

export interface PatientInsurancePolicyDTO {
  readonly id: string;
  readonly policy_number: string;
  readonly patient_id: string;
  readonly insurer_user_id: string;
  readonly company_name: string;
  readonly plan_id: string;
  readonly plan_name: string;
  readonly underwriting_request_id: string;
  readonly clearance_certificate_id: string;
  readonly annual_premium_paise: number;
  readonly sum_insured_paise: number;
  readonly status: "quoted" | "active" | "lapsed" | "cancelled";
  readonly effective_from: string | null;
  readonly effective_until: string | null;
  readonly created_at: string;
}

export interface PatientInsuranceReadinessDTO {
  readonly patient_id: string;
  readonly is_clear_for_standard_underwriting: boolean;
  readonly active_admissions_count: number;
  readonly unresolved_conditions: UnresolvedConditionDTO[];
  readonly resolved_certifications: ConditionResolutionDTO[];
  readonly clearance_certificates: InsuranceClearanceCertificateDTO[];
  readonly available_plans: InsurancePlanDTO[];
  readonly underwriting_requests: UnderwritingRequestDTO[];
  readonly policies: PatientInsurancePolicyDTO[];
}

export interface DoctorPatientInsuranceStatusDTO {
  readonly patient_id: string;
  readonly is_clear_for_standard_underwriting: boolean;
  readonly active_admissions_count: number;
  readonly unresolved_conditions: UnresolvedConditionDTO[];
  readonly resolved_certifications: ConditionResolutionDTO[];
  readonly clearance_certificates: InsuranceClearanceCertificateDTO[];
}

export interface InsurerWorkspaceDTO {
  readonly insurer: InsurerProfileDTO;
  readonly plans: InsurancePlanDTO[];
  readonly underwriting_requests: UnderwritingRequestDTO[];
}

export class InsurancePortalError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly title: string,
    message: string,
  ) {
    super(message);
    this.name = "InsurancePortalError";
  }
}

export interface InsuranceRepository {
  getInsurerContext(userId: string): Promise<InsurerProfileDTO | null>;
  registerInsurer(params: {
    userId: string;
    companyName: string;
    underwriterFullName: string;
    irdaiRegistrationNumber: string;
    contactPhone: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<InsurerProfileDTO>;

  getPatientInsuranceReadiness(userId: string): Promise<PatientInsuranceReadinessDTO>;
  createUnderwritingRequest(params: {
    userId: string;
    insurerUserId: string;
    planId: string | null;
    requestId: string;
    clientIp: string | null;
  }): Promise<UnderwritingRequestDTO>;
  revokeUnderwritingConsent(params: {
    userId: string;
    underwritingRequestId: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<UnderwritingRequestDTO>;

  getDoctorPatientInsuranceStatus(params: {
    patientId: string;
  }): Promise<DoctorPatientInsuranceStatusDTO>;
  resolvePatientConditionByDoctor(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
    historyEntryId: string;
    resolutionStatus: ConditionResolutionStatus;
    clinicalVerificationNotes: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<ConditionResolutionDTO>;
  issueDoctorClearanceCertificate(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
    clearanceStatus: ClearanceStatus;
    clinicalRemarks: string;
    validDays: number;
    requestId: string;
    clientIp: string | null;
  }): Promise<InsuranceClearanceCertificateDTO>;

  getInsurerWorkspace(insurerUserId: string): Promise<InsurerWorkspaceDTO>;
  listInsurerPlans(insurerUserId: string): Promise<InsurancePlanDTO[]>;
  createInsurerPlan(params: {
    insurerUserId: string;
    planCode: string;
    planName: string;
    sumInsuredPaise: number;
    baseAnnualPremiumPaise: number;
    waitingPeriodDays: number;
    requiresZeroActiveConditions: boolean;
    requestId: string;
    clientIp: string | null;
  }): Promise<InsurancePlanDTO>;
  recordUnderwritingDecision(params: {
    insurerUserId: string;
    underwritingRequestId: string;
    decision: UnderwritingDecision;
    underwriterNotes: string;
    quotedAnnualPremiumPaise: number | null;
    requestId: string;
    clientIp: string | null;
  }): Promise<UnderwritingRequestDTO>;
}

function toIso(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : new Date(v).toISOString();
}

function toDateStr(v: Date | string): string {
  return v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
}

export class PostgresInsuranceRepository implements InsuranceRepository {
  private poolPromise: Promise<pg.Pool> | null = null;

  private getPool(): Promise<pg.Pool> {
    if (!this.poolPromise) {
      this.poolPromise = (async () => {
        const connector = createDatabaseConnector();
        const cfg = await connector.pgConfig();
        return new pg.Pool(cfg);
      })().catch((err) => {
        this.poolPromise = null;
        throw err;
      });
    }
    return this.poolPromise;
  }

  private async insertAudit(
    client: pg.PoolClient,
    params: {
      contour: "auth_discovery" | "patient_portal" | "tenant_staff";
      actorUserId: string;
      clinicId?: string | null;
      patientId?: string | null;
      action: string;
      resourceType: string;
      resourceId?: string | null;
      requestId: string;
      clientIp: string | null;
      metadata?: Record<string, unknown>;
    },
  ): Promise<void> {
    await client.query(
      `
      INSERT INTO public.audit_logs (
        request_contour, actor_user_id, clinic_id, patient_id, action,
        resource_type, resource_id, outcome, request_id, client_ip, metadata_json
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'success', $8, $9, $10::jsonb)
      `,
      [
        params.contour,
        params.actorUserId,
        params.clinicId ?? null,
        params.patientId ?? null,
        params.action,
        params.resourceType,
        params.resourceId ?? null,
        params.requestId,
        params.clientIp,
        JSON.stringify(sanitizeAuditMetadata(params.metadata)),
      ],
    );
  }

  async getInsurerContext(userId: string): Promise<InsurerProfileDTO | null> {
    const pool = await this.getPool();
    const res = await pool.query(
      `
      SELECT user_id, company_name, underwriter_full_name, irdai_registration_number,
             contact_phone, verification_status, created_at
      FROM public.insurer_profiles
      WHERE user_id = $1
      LIMIT 1
      `,
      [userId],
    );
    const r = res.rows[0];
    if (!r) return null;
    return {
      user_id: r.user_id,
      company_name: r.company_name,
      underwriter_full_name: r.underwriter_full_name,
      irdai_registration_number: r.irdai_registration_number,
      contact_phone: r.contact_phone,
      verification_status: r.verification_status,
      created_at: toIso(r.created_at),
    };
  }

  private async requireVerifiedInsurer(userId: string): Promise<InsurerProfileDTO> {
    const prof = await this.getInsurerContext(userId);
    if (!prof || prof.verification_status !== "verified") {
      throw new InsurancePortalError(
        403,
        "INSURER_FORBIDDEN",
        "Health Insurance portal access denied",
        "A verified Health Insurance underwriter profile is required.",
      );
    }
    return prof;
  }

  async registerInsurer(params: {
    userId: string;
    companyName: string;
    underwriterFullName: string;
    irdaiRegistrationNumber: string;
    contactPhone: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<InsurerProfileDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const ins = await client.query(
        `
        INSERT INTO public.insurer_profiles (
          user_id, company_name, underwriter_full_name, irdai_registration_number,
          contact_phone, verification_status
        ) VALUES ($1, $2, $3, $4, $5, 'verified')
        RETURNING user_id, company_name, underwriter_full_name, irdai_registration_number,
                  contact_phone, verification_status, created_at
        `,
        [
          params.userId,
          params.companyName,
          params.underwriterFullName,
          params.irdaiRegistrationNumber,
          params.contactPhone,
        ],
      );
      const r = ins.rows[0]!;
      await this.insertAudit(client, {
        contour: "auth_discovery",
        actorUserId: params.userId,
        action: "insurer.register",
        resourceType: "insurer_profile",
        requestId: params.requestId,
        clientIp: params.clientIp,
      });
      await client.query("COMMIT");
      return {
        user_id: r.user_id,
        company_name: r.company_name,
        underwriter_full_name: r.underwriter_full_name,
        irdai_registration_number: r.irdai_registration_number,
        contact_phone: r.contact_phone,
        verification_status: r.verification_status,
        created_at: toIso(r.created_at),
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      const pgErr = err as { code?: string };
      if (pgErr.code === "23505") {
        throw new InsurancePortalError(
          409,
          "IRDAI_ALREADY_REGISTERED",
          "IRDAI registration already exists",
          "An insurer with that IRDAI registration number or account already exists.",
        );
      }
      throw err;
    } finally {
      client.release();
    }
  }

  private async loadClinicalConditionSnapshot(
    client: pg.Pool | pg.PoolClient,
    patientId: string,
  ): Promise<DoctorPatientInsuranceStatusDTO> {
    const unresRes = await client.query(
      `
      SELECT h.id AS history_entry_id, h.category, h.title, h.clinical_status,
             h.recorded_date, c.name AS authoring_clinic_name, dp.full_name AS authoring_doctor_name
      FROM public.medical_dental_history_entries h
      JOIN public.clinics c ON c.id = h.authoring_clinic_id
      JOIN public.doctor_profiles dp ON dp.user_id = h.authoring_doctor_user_id
      WHERE h.patient_id = $1
        AND h.clinical_status = 'active'
        AND NOT EXISTS (
          SELECT 1 FROM public.patient_condition_resolutions r
          WHERE r.history_entry_id = h.id
        )
      ORDER BY h.recorded_date DESC, h.created_at DESC
      `,
      [patientId],
    );
    const admRes = await client.query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt FROM public.patient_admissions WHERE patient_id = $1 AND status = 'admitted'`,
      [patientId],
    );
    const resCerts = await client.query(
      `
      SELECT r.id, r.history_entry_id, h.title AS history_title, r.patient_id,
             r.resolved_by_clinic_id, c.name AS resolved_by_clinic_name,
             r.resolved_by_doctor_user_id, dp.full_name AS resolved_by_doctor_name,
             r.resolution_status, r.clinical_verification_notes, r.resolved_at
      FROM public.patient_condition_resolutions r
      JOIN public.medical_dental_history_entries h ON h.id = r.history_entry_id
      JOIN public.clinics c ON c.id = r.resolved_by_clinic_id
      JOIN public.doctor_profiles dp ON dp.user_id = r.resolved_by_doctor_user_id
      WHERE r.patient_id = $1
      ORDER BY r.resolved_at DESC
      `,
      [patientId],
    );
    const clrnRes = await client.query(
      `
      SELECT ic.id, ic.certificate_number, ic.patient_id, ic.clinic_id, c.name AS clinic_name,
             ic.doctor_user_id, dp.full_name AS doctor_name, dp.registration_number AS doctor_registration_number,
             ic.clearance_status, ic.unresolved_conditions_count, ic.clinical_remarks,
             ic.valid_until, ic.issued_at
      FROM public.insurance_clearance_certificates ic
      JOIN public.clinics c ON c.id = ic.clinic_id
      JOIN public.doctor_profiles dp ON dp.user_id = ic.doctor_user_id
      WHERE ic.patient_id = $1
      ORDER BY ic.issued_at DESC
      LIMIT 20
      `,
      [patientId],
    );
    const unresolved: UnresolvedConditionDTO[] = unresRes.rows.map((r) => ({
      history_entry_id: r.history_entry_id,
      category: r.category,
      title: r.title,
      clinical_status: r.clinical_status,
      recorded_date: toDateStr(r.recorded_date),
      authoring_clinic_name: r.authoring_clinic_name,
      authoring_doctor_name: r.authoring_doctor_name,
    }));
    const activeAdmissionsCount = Number(admRes.rows[0]?.cnt ?? 0);
    return {
      patient_id: patientId,
      is_clear_for_standard_underwriting: unresolved.length === 0 && activeAdmissionsCount === 0,
      active_admissions_count: activeAdmissionsCount,
      unresolved_conditions: unresolved,
      resolved_certifications: resCerts.rows.map((r) => ({
        id: r.id,
        history_entry_id: r.history_entry_id,
        history_title: r.history_title,
        patient_id: r.patient_id,
        resolved_by_clinic_id: r.resolved_by_clinic_id,
        resolved_by_clinic_name: r.resolved_by_clinic_name,
        resolved_by_doctor_user_id: r.resolved_by_doctor_user_id,
        resolved_by_doctor_name: r.resolved_by_doctor_name,
        resolution_status: r.resolution_status,
        clinical_verification_notes: r.clinical_verification_notes,
        resolved_at: toIso(r.resolved_at),
      })),
      clearance_certificates: clrnRes.rows.map((r) => ({
        id: r.id,
        certificate_number: r.certificate_number,
        patient_id: r.patient_id,
        clinic_id: r.clinic_id,
        clinic_name: r.clinic_name,
        doctor_user_id: r.doctor_user_id,
        doctor_name: r.doctor_name,
        doctor_registration_number: r.doctor_registration_number,
        clearance_status: r.clearance_status,
        unresolved_conditions_count: Number(r.unresolved_conditions_count),
        clinical_remarks: r.clinical_remarks,
        valid_until: toIso(r.valid_until),
        issued_at: toIso(r.issued_at),
      })),
    };
  }

  private mapUnderwritingRow(r: Record<string, unknown>): UnderwritingRequestDTO {
    return {
      id: String(r.id),
      patient_id: String(r.patient_id),
      patient_name: String(r.patient_name),
      patient_namma_arogya_id: String(r.patient_namma_arogya_id),
      insurer_user_id: String(r.insurer_user_id),
      company_name: String(r.company_name),
      plan_id: r.plan_id ? String(r.plan_id) : null,
      plan_name: r.plan_name ? String(r.plan_name) : null,
      clearance_certificate_id: r.clearance_certificate_id
        ? String(r.clearance_certificate_id)
        : null,
      certificate_number: r.certificate_number ? String(r.certificate_number) : null,
      clearance_status: (r.clearance_status as ClearanceStatus | null) ?? null,
      unresolved_conditions_count:
        r.unresolved_conditions_count !== null && r.unresolved_conditions_count !== undefined
          ? Number(r.unresolved_conditions_count)
          : null,
      doctor_name: r.doctor_name ? String(r.doctor_name) : null,
      clinic_name: r.clinic_name ? String(r.clinic_name) : null,
      certificate_valid_until: r.certificate_valid_until
        ? toIso(r.certificate_valid_until as Date | string)
        : null,
      patient_consent_granted: Boolean(r.patient_consent_granted),
      status: r.status as UnderwritingStatus,
      underwriter_notes: String(r.underwriter_notes ?? ""),
      quoted_annual_premium_paise:
        r.quoted_annual_premium_paise !== null && r.quoted_annual_premium_paise !== undefined
          ? Number(r.quoted_annual_premium_paise)
          : null,
      decided_at: r.decided_at ? toIso(r.decided_at as Date | string) : null,
      created_at: toIso(r.created_at as Date | string),
    };
  }

  async getPatientInsuranceReadiness(userId: string): Promise<PatientInsuranceReadinessDTO> {
    const pool = await this.getPool();
    const patRes = await pool.query<{ id: string }>(
      `SELECT id FROM public.patients WHERE user_id = $1 LIMIT 1`,
      [userId],
    );
    const pat = patRes.rows[0];
    if (!pat) {
      throw new InsurancePortalError(404, "PATIENT_NOT_FOUND", "Not found", "Patient profile missing.");
    }

    const snap = await this.loadClinicalConditionSnapshot(pool, pat.id);
    const plansRes = await pool.query(
      `
      SELECT cat.id, cat.insurer_user_id, ip.company_name, cat.plan_code, cat.plan_name,
             cat.sum_insured_paise, cat.base_annual_premium_paise, cat.waiting_period_days,
             cat.requires_zero_active_conditions, cat.status, cat.created_at
      FROM public.insurance_policy_catalog cat
      JOIN public.insurer_profiles ip ON ip.user_id = cat.insurer_user_id
      WHERE cat.status = 'active' AND ip.verification_status = 'verified'
      ORDER BY cat.created_at DESC
      `,
    );
    const reqRes = await pool.query(
      `
      SELECT ur.id, ur.patient_id, p.full_name AS patient_name, p.namma_arogya_id AS patient_namma_arogya_id,
             ur.insurer_user_id, ip.company_name, ur.plan_id, cat.plan_name,
             ur.clearance_certificate_id, ic.certificate_number, ic.clearance_status,
             ic.unresolved_conditions_count, dp.full_name AS doctor_name, c.name AS clinic_name,
             ic.valid_until AS certificate_valid_until, ur.patient_consent_granted,
             ur.status, ur.underwriter_notes, ur.quoted_annual_premium_paise, ur.decided_at, ur.created_at
      FROM public.insurance_underwriting_requests ur
      JOIN public.patients p ON p.id = ur.patient_id
      JOIN public.insurer_profiles ip ON ip.user_id = ur.insurer_user_id
      LEFT JOIN public.insurance_policy_catalog cat ON cat.id = ur.plan_id
      LEFT JOIN public.insurance_clearance_certificates ic ON ic.id = ur.clearance_certificate_id
      LEFT JOIN public.doctor_profiles dp ON dp.user_id = ic.doctor_user_id
      LEFT JOIN public.clinics c ON c.id = ic.clinic_id
      WHERE ur.patient_id = $1
      ORDER BY ur.created_at DESC
      `,
      [pat.id],
    );
    const polRes = await pool.query(
      `
      SELECT pol.id, pol.policy_number, pol.patient_id, pol.insurer_user_id, ip.company_name,
             pol.plan_id, cat.plan_name, pol.underwriting_request_id, pol.clearance_certificate_id,
             pol.annual_premium_paise, pol.sum_insured_paise, pol.status,
             pol.effective_from, pol.effective_until, pol.created_at
      FROM public.patient_insurance_policies pol
      JOIN public.insurer_profiles ip ON ip.user_id = pol.insurer_user_id
      JOIN public.insurance_policy_catalog cat ON cat.id = pol.plan_id
      WHERE pol.patient_id = $1
      ORDER BY pol.created_at DESC
      `,
      [pat.id],
    );

    return {
      ...snap,
      available_plans: plansRes.rows.map((r) => ({
        id: r.id,
        insurer_user_id: r.insurer_user_id,
        company_name: r.company_name,
        plan_code: r.plan_code,
        plan_name: r.plan_name,
        sum_insured_paise: Number(r.sum_insured_paise),
        base_annual_premium_paise: Number(r.base_annual_premium_paise),
        waiting_period_days: Number(r.waiting_period_days),
        requires_zero_active_conditions: Boolean(r.requires_zero_active_conditions),
        status: r.status,
        created_at: toIso(r.created_at),
      })),
      underwriting_requests: reqRes.rows.map((r) => this.mapUnderwritingRow(r)),
      policies: polRes.rows.map((r) => ({
        id: r.id,
        policy_number: r.policy_number,
        patient_id: r.patient_id,
        insurer_user_id: r.insurer_user_id,
        company_name: r.company_name,
        plan_id: r.plan_id,
        plan_name: r.plan_name,
        underwriting_request_id: r.underwriting_request_id,
        clearance_certificate_id: r.clearance_certificate_id,
        annual_premium_paise: Number(r.annual_premium_paise),
        sum_insured_paise: Number(r.sum_insured_paise),
        status: r.status,
        effective_from: r.effective_from ? toDateStr(r.effective_from) : null,
        effective_until: r.effective_until ? toDateStr(r.effective_until) : null,
        created_at: toIso(r.created_at),
      })),
    };
  }

  async createUnderwritingRequest(params: {
    userId: string;
    insurerUserId: string;
    planId: string | null;
    requestId: string;
    clientIp: string | null;
  }): Promise<UnderwritingRequestDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const patRes = await client.query<{
        id: string;
        full_name: string;
        namma_arogya_id: string;
      }>(`SELECT id, full_name, namma_arogya_id FROM public.patients WHERE user_id = $1 LIMIT 1`, [
        params.userId,
      ]);
      const pat = patRes.rows[0];
      if (!pat) {
        throw new InsurancePortalError(404, "PATIENT_NOT_FOUND", "Not found", "Patient missing.");
      }

      const insProfRes = await client.query<{ company_name: string }>(
        `SELECT company_name FROM public.insurer_profiles WHERE user_id = $1 AND verification_status = 'verified' LIMIT 1`,
        [params.insurerUserId],
      );
      const insProf = insProfRes.rows[0];
      if (!insProf) {
        throw new InsurancePortalError(
          404,
          "INSURER_NOT_FOUND",
          "Insurer not found",
          "No verified insurer matched that identifier.",
        );
      }

      if (params.planId) {
        const planRes = await client.query<{ id: string }>(
          `SELECT id FROM public.insurance_policy_catalog WHERE id = $1 AND insurer_user_id = $2 AND status = 'active' LIMIT 1`,
          [params.planId, params.insurerUserId],
        );
        if (!planRes.rows[0]) {
          throw new InsurancePortalError(
            404,
            "INSURANCE_PLAN_NOT_FOUND",
            "Plan not found",
            "Selected insurance plan is not active for this insurer.",
          );
        }
      }

      const certRes = await client.query<{ id: string }>(
        `
        SELECT id FROM public.insurance_clearance_certificates
        WHERE patient_id = $1 AND valid_until > now()
        ORDER BY issued_at DESC
        LIMIT 1
        `,
        [pat.id],
      );
      const latestCertId = certRes.rows[0]?.id ?? null;
      const initialStatus: UnderwritingStatus = latestCertId
        ? "pending_insurer_review"
        : "pending_doctor_clearance";

      const created = await client.query<{ id: string }>(
        `
        INSERT INTO public.insurance_underwriting_requests (
          patient_id, insurer_user_id, plan_id, clearance_certificate_id,
          patient_consent_granted, status
        ) VALUES ($1, $2, $3, $4, true, $5)
        RETURNING id
        `,
        [pat.id, params.insurerUserId, params.planId, latestCertId, initialStatus],
      );

      if (latestCertId) {
        await client.query(
          `
          INSERT INTO public.user_notifications (
            recipient_user_id, category, title, message, reference_type, reference_id
          ) VALUES ($1, 'insurance', 'New Consented Underwriting Request', $2, 'insurance_underwriting_request', $3)
          `,
          [
            params.insurerUserId,
            "A patient submitted a consented health insurance underwriting request with a doctor clearance certificate.",
            created.rows[0]!.id,
          ],
        );
      }

      await this.insertAudit(client, {
        contour: "patient_portal",
        actorUserId: params.userId,
        patientId: pat.id,
        action: "patient.insurance_request.create",
        resourceType: "insurance_underwriting_request",
        resourceId: created.rows[0]!.id,
        requestId: params.requestId,
        clientIp: params.clientIp,
        metadata: { status: initialStatus },
      });

      const full = await client.query(
        `
        SELECT ur.id, ur.patient_id, p.full_name AS patient_name, p.namma_arogya_id AS patient_namma_arogya_id,
               ur.insurer_user_id, ip.company_name, ur.plan_id, cat.plan_name,
               ur.clearance_certificate_id, ic.certificate_number, ic.clearance_status,
               ic.unresolved_conditions_count, dp.full_name AS doctor_name, c.name AS clinic_name,
               ic.valid_until AS certificate_valid_until, ur.patient_consent_granted,
               ur.status, ur.underwriter_notes, ur.quoted_annual_premium_paise, ur.decided_at, ur.created_at
        FROM public.insurance_underwriting_requests ur
        JOIN public.patients p ON p.id = ur.patient_id
        JOIN public.insurer_profiles ip ON ip.user_id = ur.insurer_user_id
        LEFT JOIN public.insurance_policy_catalog cat ON cat.id = ur.plan_id
        LEFT JOIN public.insurance_clearance_certificates ic ON ic.id = ur.clearance_certificate_id
        LEFT JOIN public.doctor_profiles dp ON dp.user_id = ic.doctor_user_id
        LEFT JOIN public.clinics c ON c.id = ic.clinic_id
        WHERE ur.id = $1
        `,
        [created.rows[0]!.id],
      );
      await client.query("COMMIT");
      return this.mapUnderwritingRow(full.rows[0]!);
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async revokeUnderwritingConsent(params: {
    userId: string;
    underwritingRequestId: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<UnderwritingRequestDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const upd = await client.query(
        `
        UPDATE public.insurance_underwriting_requests ur
        SET patient_consent_granted = false, consent_revoked_at = now(),
            status = 'consent_revoked', updated_at = now()
        FROM public.patients p
        WHERE ur.id = $1 AND ur.patient_id = p.id AND p.user_id = $2
        RETURNING ur.id
        `,
        [params.underwritingRequestId, params.userId],
      );
      if (!upd.rows[0]) {
        throw new InsurancePortalError(
          404,
          "UNDERWRITING_REQUEST_NOT_FOUND",
          "Request not found",
          "Underwriting request not found for this patient.",
        );
      }
      const full = await client.query(
        `
        SELECT ur.id, ur.patient_id, p.full_name AS patient_name, p.namma_arogya_id AS patient_namma_arogya_id,
               ur.insurer_user_id, ip.company_name, ur.plan_id, cat.plan_name,
               ur.clearance_certificate_id, ic.certificate_number, ic.clearance_status,
               ic.unresolved_conditions_count, dp.full_name AS doctor_name, c.name AS clinic_name,
               ic.valid_until AS certificate_valid_until, ur.patient_consent_granted,
               ur.status, ur.underwriter_notes, ur.quoted_annual_premium_paise, ur.decided_at, ur.created_at
        FROM public.insurance_underwriting_requests ur
        JOIN public.patients p ON p.id = ur.patient_id
        JOIN public.insurer_profiles ip ON ip.user_id = ur.insurer_user_id
        LEFT JOIN public.insurance_policy_catalog cat ON cat.id = ur.plan_id
        LEFT JOIN public.insurance_clearance_certificates ic ON ic.id = ur.clearance_certificate_id
        LEFT JOIN public.doctor_profiles dp ON dp.user_id = ic.doctor_user_id
        LEFT JOIN public.clinics c ON c.id = ic.clinic_id
        WHERE ur.id = $1
        `,
        [params.underwritingRequestId],
      );
      await this.insertAudit(client, {
        contour: "patient_portal",
        actorUserId: params.userId,
        patientId: String(full.rows[0]!.patient_id),
        action: "patient.insurance_request.revoke_consent",
        resourceType: "insurance_underwriting_request",
        resourceId: params.underwritingRequestId,
        requestId: params.requestId,
        clientIp: params.clientIp,
      });
      await client.query("COMMIT");
      return this.mapUnderwritingRow(full.rows[0]!);
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async getDoctorPatientInsuranceStatus(params: {
    patientId: string;
  }): Promise<DoctorPatientInsuranceStatusDTO> {
    const pool = await this.getPool();
    return this.loadClinicalConditionSnapshot(pool, params.patientId);
  }

  async resolvePatientConditionByDoctor(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
    historyEntryId: string;
    resolutionStatus: ConditionResolutionStatus;
    clinicalVerificationNotes: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<ConditionResolutionDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const entryRes = await client.query<{ id: string; title: string; clinical_status: string }>(
        `
        SELECT id, title, clinical_status
        FROM public.medical_dental_history_entries
        WHERE id = $1 AND patient_id = $2
        LIMIT 1
        `,
        [params.historyEntryId, params.patientId],
      );
      const entry = entryRes.rows[0];
      if (!entry) {
        throw new InsurancePortalError(
          404,
          "HISTORY_ENTRY_NOT_FOUND",
          "Clinical history entry not found",
          "No matching history entry found for this patient.",
        );
      }
      if (entry.clinical_status !== "active") {
        throw new InsurancePortalError(
          409,
          "CONDITION_NOT_ACTIVE",
          "Condition is not active",
          "Only active health conditions or fractures require doctor resolution.",
        );
      }

      const ins = await client.query<{ id: string; resolved_at: Date | string }>(
        `
        INSERT INTO public.patient_condition_resolutions (
          history_entry_id, patient_id, resolved_by_clinic_id, resolved_by_doctor_user_id,
          resolution_status, clinical_verification_notes
        ) VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING id, resolved_at
        `,
        [
          params.historyEntryId,
          params.patientId,
          params.clinicId,
          params.doctorUserId,
          params.resolutionStatus,
          params.clinicalVerificationNotes,
        ],
      );

      const patRes = await client.query<{ user_id: string }>(
        `SELECT user_id FROM public.patients WHERE id = $1 LIMIT 1`,
        [params.patientId],
      );
      const clinicRes = await client.query<{ name: string }>(
        `SELECT name FROM public.clinics WHERE id = $1 LIMIT 1`,
        [params.clinicId],
      );
      const docRes = await client.query<{ full_name: string }>(
        `SELECT full_name FROM public.doctor_profiles WHERE user_id = $1 LIMIT 1`,
        [params.doctorUserId],
      );
      const docName = docRes.rows[0]?.full_name ?? "Doctor";
      const clinicName = clinicRes.rows[0]?.name ?? "Clinic";

      if (patRes.rows[0]?.user_id) {
        await client.query(
          `
          INSERT INTO public.user_notifications (
            recipient_user_id, category, title, message, reference_type, reference_id
          ) VALUES ($1, 'insurance', 'Condition Marked Resolved by Doctor', $2, 'patient_condition_resolution', $3)
          `,
          [
            patRes.rows[0].user_id,
            `Dr. ${docName} verified '${entry.title}' as ${params.resolutionStatus} for health insurance readiness.`,
            ins.rows[0]!.id,
          ],
        );
      }

      await this.insertAudit(client, {
        contour: "tenant_staff",
        actorUserId: params.doctorUserId,
        clinicId: params.clinicId,
        patientId: params.patientId,
        action: "doctor.condition.resolve",
        resourceType: "patient_condition_resolution",
        resourceId: ins.rows[0]!.id,
        requestId: params.requestId,
        clientIp: params.clientIp,
        metadata: { resolution_status: params.resolutionStatus },
      });

      await client.query("COMMIT");
      return {
        id: ins.rows[0]!.id,
        history_entry_id: params.historyEntryId,
        history_title: entry.title,
        patient_id: params.patientId,
        resolved_by_clinic_id: params.clinicId,
        resolved_by_clinic_name: clinicName,
        resolved_by_doctor_user_id: params.doctorUserId,
        resolved_by_doctor_name: docName,
        resolution_status: params.resolutionStatus,
        clinical_verification_notes: params.clinicalVerificationNotes,
        resolved_at: toIso(ins.rows[0]!.resolved_at),
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      const pgErr = err as { code?: string };
      if (pgErr.code === "23505") {
        throw new InsurancePortalError(
          409,
          "CONDITION_ALREADY_RESOLVED",
          "Condition already resolved",
          "This condition or fracture has already been certified resolved.",
        );
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async issueDoctorClearanceCertificate(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
    clearanceStatus: ClearanceStatus;
    clinicalRemarks: string;
    validDays: number;
    requestId: string;
    clientIp: string | null;
  }): Promise<InsuranceClearanceCertificateDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const snap = await this.loadClinicalConditionSnapshot(client, params.patientId);
      const unresolvedCount = snap.unresolved_conditions.length + snap.active_admissions_count;
      if (params.clearanceStatus === "cleared_no_active_conditions" && unresolvedCount > 0) {
        throw new InsurancePortalError(
          409,
          "ACTIVE_HEALTH_CONDITIONS_PRESENT",
          "Active health conditions or admissions unresolved",
          `Patient still has ${snap.unresolved_conditions.length} unresolved active condition(s) and ${snap.active_admissions_count} active admission(s). Certify recovery on all active items before issuing a No Active Conditions clearance.`,
        );
      }

      const year = new Date().getUTCFullYear();
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`clrn:${year}`]);
      const seqRes = await client.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM public.insurance_clearance_certificates WHERE EXTRACT(YEAR FROM issued_at) = $1`,
        [year],
      );
      const certNum = `CLRN-${year}-${String((seqRes.rows[0]?.cnt ?? 0) + 1).padStart(4, "0")}`;

      const ins = await client.query<{ id: string; valid_until: Date | string; issued_at: Date | string }>(
        `
        INSERT INTO public.insurance_clearance_certificates (
          certificate_number, patient_id, clinic_id, doctor_user_id,
          clearance_status, unresolved_conditions_count, clinical_remarks, valid_until
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, now() + ($8 || ' days')::interval)
        RETURNING id, valid_until, issued_at
        `,
        [
          certNum,
          params.patientId,
          params.clinicId,
          params.doctorUserId,
          params.clearanceStatus,
          unresolvedCount,
          params.clinicalRemarks,
          String(params.validDays),
        ],
      );
      const certId = ins.rows[0]!.id;

      // Auto-attach certificate to open underwriting requests awaiting doctor clearance
      const attached = await client.query<{ id: string; insurer_user_id: string }>(
        `
        UPDATE public.insurance_underwriting_requests
        SET clearance_certificate_id = $1, status = 'pending_insurer_review', updated_at = now()
        WHERE patient_id = $2 AND status = 'pending_doctor_clearance' AND patient_consent_granted = true
        RETURNING id, insurer_user_id
        `,
        [certId, params.patientId],
      );

      if (attached.rows.length > 0) {
        await client.query(
          `
          INSERT INTO public.user_notifications (
            recipient_user_id, category, title, message, reference_type, reference_id
          )
          SELECT t.recipient_user_id, 'insurance', 'Doctor Clearance Certificate Ready', $2, 'insurance_underwriting_request', t.reference_id
          FROM unnest($1::text[], $3::uuid[]) AS t(recipient_user_id, reference_id)
          `,
          [
            attached.rows.map((row) => row.insurer_user_id),
            `Doctor issued clearance certificate ${certNum} (${params.clearanceStatus}) for an open underwriting request.`,
            attached.rows.map((row) => row.id),
          ],
        );
      }

      const patRes = await client.query<{ user_id: string }>(
        `SELECT user_id FROM public.patients WHERE id = $1 LIMIT 1`,
        [params.patientId],
      );
      const clinicRes = await client.query<{ name: string }>(
        `SELECT name FROM public.clinics WHERE id = $1 LIMIT 1`,
        [params.clinicId],
      );
      const docRes = await client.query<{ full_name: string; registration_number: string }>(
        `SELECT full_name, registration_number FROM public.doctor_profiles WHERE user_id = $1 LIMIT 1`,
        [params.doctorUserId],
      );

      if (patRes.rows[0]?.user_id) {
        await client.query(
          `
          INSERT INTO public.user_notifications (
            recipient_user_id, category, title, message, reference_type, reference_id
          ) VALUES ($1, 'insurance', 'Insurance Clearance Certificate Issued', $2, 'insurance_clearance_certificate', $3)
          `,
          [
            patRes.rows[0].user_id,
            `Certificate ${certNum} issued (${params.clearanceStatus}).`,
            certId,
          ],
        );
      }

      await this.insertAudit(client, {
        contour: "tenant_staff",
        actorUserId: params.doctorUserId,
        clinicId: params.clinicId,
        patientId: params.patientId,
        action: "doctor.insurance_clearance.issue",
        resourceType: "insurance_clearance_certificate",
        resourceId: certId,
        requestId: params.requestId,
        clientIp: params.clientIp,
        metadata: { clearance_status: params.clearanceStatus, unresolved_count: unresolvedCount },
      });

      await client.query("COMMIT");
      return {
        id: certId,
        certificate_number: certNum,
        patient_id: params.patientId,
        clinic_id: params.clinicId,
        clinic_name: clinicRes.rows[0]?.name ?? "Clinic",
        doctor_user_id: params.doctorUserId,
        doctor_name: docRes.rows[0]?.full_name ?? "Doctor",
        doctor_registration_number: docRes.rows[0]?.registration_number ?? "",
        clearance_status: params.clearanceStatus,
        unresolved_conditions_count: unresolvedCount,
        clinical_remarks: params.clinicalRemarks,
        valid_until: toIso(ins.rows[0]!.valid_until),
        issued_at: toIso(ins.rows[0]!.issued_at),
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async listInsurerPlans(insurerUserId: string): Promise<InsurancePlanDTO[]> {
    const prof = await this.requireVerifiedInsurer(insurerUserId);
    const pool = await this.getPool();
    const res = await pool.query(
      `
      SELECT id, insurer_user_id, plan_code, plan_name, sum_insured_paise,
             base_annual_premium_paise, waiting_period_days,
             requires_zero_active_conditions, status, created_at
      FROM public.insurance_policy_catalog
      WHERE insurer_user_id = $1
      ORDER BY created_at DESC
      `,
      [insurerUserId],
    );
    return res.rows.map((r) => ({
      id: r.id,
      insurer_user_id: r.insurer_user_id,
      company_name: prof.company_name,
      plan_code: r.plan_code,
      plan_name: r.plan_name,
      sum_insured_paise: Number(r.sum_insured_paise),
      base_annual_premium_paise: Number(r.base_annual_premium_paise),
      waiting_period_days: Number(r.waiting_period_days),
      requires_zero_active_conditions: Boolean(r.requires_zero_active_conditions),
      status: r.status,
      created_at: toIso(r.created_at),
    }));
  }

  async getInsurerWorkspace(insurerUserId: string): Promise<InsurerWorkspaceDTO> {
    const insurer = await this.requireVerifiedInsurer(insurerUserId);
    const plans = await this.listInsurerPlans(insurerUserId);
    const pool = await this.getPool();
    const reqRes = await pool.query(
      `
      SELECT ur.id, ur.patient_id, p.full_name AS patient_name, p.namma_arogya_id AS patient_namma_arogya_id,
             ur.insurer_user_id, ip.company_name, ur.plan_id, cat.plan_name,
             ur.clearance_certificate_id, ic.certificate_number, ic.clearance_status,
             ic.unresolved_conditions_count, dp.full_name AS doctor_name, c.name AS clinic_name,
             ic.valid_until AS certificate_valid_until, ur.patient_consent_granted,
             ur.status, ur.underwriter_notes, ur.quoted_annual_premium_paise, ur.decided_at, ur.created_at
      FROM public.insurance_underwriting_requests ur
      JOIN public.patients p ON p.id = ur.patient_id
      JOIN public.insurer_profiles ip ON ip.user_id = ur.insurer_user_id
      LEFT JOIN public.insurance_policy_catalog cat ON cat.id = ur.plan_id
      LEFT JOIN public.insurance_clearance_certificates ic ON ic.id = ur.clearance_certificate_id
      LEFT JOIN public.doctor_profiles dp ON dp.user_id = ic.doctor_user_id
      LEFT JOIN public.clinics c ON c.id = ic.clinic_id
      WHERE ur.insurer_user_id = $1
        AND ur.patient_consent_granted = true
        AND ur.status <> 'consent_revoked'
      ORDER BY ur.created_at DESC
      LIMIT 100
      `,
      [insurerUserId],
    );
    return {
      insurer,
      plans,
      underwriting_requests: reqRes.rows.map((r) => this.mapUnderwritingRow(r)),
    };
  }

  async createInsurerPlan(params: {
    insurerUserId: string;
    planCode: string;
    planName: string;
    sumInsuredPaise: number;
    baseAnnualPremiumPaise: number;
    waitingPeriodDays: number;
    requiresZeroActiveConditions: boolean;
    requestId: string;
    clientIp: string | null;
  }): Promise<InsurancePlanDTO> {
    const prof = await this.requireVerifiedInsurer(params.insurerUserId);
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const ins = await client.query(
        `
        INSERT INTO public.insurance_policy_catalog (
          insurer_user_id, plan_code, plan_name, sum_insured_paise,
          base_annual_premium_paise, waiting_period_days, requires_zero_active_conditions, status
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'active')
        RETURNING id, insurer_user_id, plan_code, plan_name, sum_insured_paise,
                  base_annual_premium_paise, waiting_period_days,
                  requires_zero_active_conditions, status, created_at
        `,
        [
          params.insurerUserId,
          params.planCode,
          params.planName,
          params.sumInsuredPaise,
          params.baseAnnualPremiumPaise,
          params.waitingPeriodDays,
          params.requiresZeroActiveConditions,
        ],
      );
      const r = ins.rows[0]!;
      await this.insertAudit(client, {
        contour: "tenant_staff",
        actorUserId: params.insurerUserId,
        action: "insurer.plan.create",
        resourceType: "insurance_policy_catalog",
        resourceId: r.id,
        requestId: params.requestId,
        clientIp: params.clientIp,
      });
      await client.query("COMMIT");
      return {
        id: r.id,
        insurer_user_id: r.insurer_user_id,
        company_name: prof.company_name,
        plan_code: r.plan_code,
        plan_name: r.plan_name,
        sum_insured_paise: Number(r.sum_insured_paise),
        base_annual_premium_paise: Number(r.base_annual_premium_paise),
        waiting_period_days: Number(r.waiting_period_days),
        requires_zero_active_conditions: Boolean(r.requires_zero_active_conditions),
        status: r.status,
        created_at: toIso(r.created_at),
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      const pgErr = err as { code?: string };
      if (pgErr.code === "23505") {
        throw new InsurancePortalError(409, "PLAN_CODE_EXISTS", "Duplicate plan code", "Plan code already exists.");
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async recordUnderwritingDecision(params: {
    insurerUserId: string;
    underwritingRequestId: string;
    decision: UnderwritingDecision;
    underwriterNotes: string;
    quotedAnnualPremiumPaise: number | null;
    requestId: string;
    clientIp: string | null;
  }): Promise<UnderwritingRequestDTO> {
    await this.requireVerifiedInsurer(params.insurerUserId);
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const reqRes = await client.query<{
        id: string;
        patient_id: string;
        patient_user_id: string;
        plan_id: string | null;
        requires_zero_active_conditions: boolean | null;
        sum_insured_paise: number | null;
        base_annual_premium_paise: number | null;
        clearance_certificate_id: string | null;
        clearance_status: ClearanceStatus | null;
        valid_until: Date | string | null;
      }>(
        `
        SELECT ur.id, ur.patient_id, p.user_id AS patient_user_id, ur.plan_id,
               cat.requires_zero_active_conditions, cat.sum_insured_paise, cat.base_annual_premium_paise,
               ur.clearance_certificate_id, ic.clearance_status, ic.valid_until
        FROM public.insurance_underwriting_requests ur
        JOIN public.patients p ON p.id = ur.patient_id
        LEFT JOIN public.insurance_policy_catalog cat ON cat.id = ur.plan_id
        LEFT JOIN public.insurance_clearance_certificates ic ON ic.id = ur.clearance_certificate_id
        WHERE ur.id = $1
          AND ur.insurer_user_id = $2
          AND ur.patient_consent_granted = true
          AND ur.status <> 'consent_revoked'
        FOR UPDATE OF ur
        `,
        [params.underwritingRequestId, params.insurerUserId],
      );
      const ur = reqRes.rows[0];
      if (!ur) {
        throw new InsurancePortalError(
          404,
          "UNDERWRITING_REQUEST_NOT_FOUND",
          "Request not found",
          "No active consented underwriting request matched that ID.",
        );
      }

      const requiresZero = ur.requires_zero_active_conditions ?? true;
      const certValid =
        ur.clearance_certificate_id &&
        ur.valid_until &&
        new Date(ur.valid_until).getTime() > Date.now();
      if (
        params.decision === "eligible" &&
        requiresZero &&
        (!certValid || ur.clearance_status !== "cleared_no_active_conditions")
      ) {
        throw new InsurancePortalError(
          409,
          "DOCTOR_CLEARANCE_REQUIRED",
          "Doctor no-active-conditions clearance required",
          "Standard eligibility cannot be granted until the concerned doctor certifies zero active conditions or healed fractures via an active clearance certificate.",
        );
      }

      await client.query(
        `
        UPDATE public.insurance_underwriting_requests
        SET status = $1, underwriter_notes = $2,
            quoted_annual_premium_paise = $3, decided_at = now(), updated_at = now()
        WHERE id = $4
        `,
        [
          params.decision,
          params.underwriterNotes,
          params.quotedAnnualPremiumPaise,
          params.underwritingRequestId,
        ],
      );

      if (
        (params.decision === "eligible" || params.decision === "eligible_with_waiting_period") &&
        ur.plan_id &&
        ur.clearance_certificate_id
      ) {
        const year = new Date().getUTCFullYear();
        await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`pol:${year}`]);
        const cntRes = await client.query<{ cnt: number }>(
          `SELECT COUNT(*)::int AS cnt FROM public.patient_insurance_policies WHERE EXTRACT(YEAR FROM created_at) = $1`,
          [year],
        );
        const polNum = `POL-${year}-${String((cntRes.rows[0]?.cnt ?? 0) + 1).padStart(4, "0")}`;
        const premium = params.quotedAnnualPremiumPaise ?? Number(ur.base_annual_premium_paise ?? 100000);
        const sumInsured = Number(ur.sum_insured_paise ?? 50000000);

        await client.query(
          `
          INSERT INTO public.patient_insurance_policies (
            policy_number, patient_id, insurer_user_id, plan_id,
            underwriting_request_id, clearance_certificate_id,
            annual_premium_paise, sum_insured_paise, status
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'quoted')
          `,
          [
            polNum,
            ur.patient_id,
            params.insurerUserId,
            ur.plan_id,
            ur.id,
            ur.clearance_certificate_id,
            premium,
            sumInsured,
          ],
        );
      }

      await client.query(
        `
        INSERT INTO public.user_notifications (
          recipient_user_id, category, title, message, reference_type, reference_id
        ) VALUES ($1, 'insurance', 'Health Insurance Decision Updated', $2, 'insurance_underwriting_request', $3)
        `,
        [
          ur.patient_user_id,
          `Underwriter updated your insurance request to: ${params.decision}.`,
          ur.id,
        ],
      );

      await this.insertAudit(client, {
        contour: "tenant_staff",
        actorUserId: params.insurerUserId,
        patientId: ur.patient_id,
        action: "insurer.underwriting.decide",
        resourceType: "insurance_underwriting_request",
        resourceId: ur.id,
        requestId: params.requestId,
        clientIp: params.clientIp,
        metadata: { decision: params.decision },
      });

      const full = await client.query(
        `
        SELECT ur.id, ur.patient_id, p.full_name AS patient_name, p.namma_arogya_id AS patient_namma_arogya_id,
               ur.insurer_user_id, ip.company_name, ur.plan_id, cat.plan_name,
               ur.clearance_certificate_id, ic.certificate_number, ic.clearance_status,
               ic.unresolved_conditions_count, dp.full_name AS doctor_name, c.name AS clinic_name,
               ic.valid_until AS certificate_valid_until, ur.patient_consent_granted,
               ur.status, ur.underwriter_notes, ur.quoted_annual_premium_paise, ur.decided_at, ur.created_at
        FROM public.insurance_underwriting_requests ur
        JOIN public.patients p ON p.id = ur.patient_id
        JOIN public.insurer_profiles ip ON ip.user_id = ur.insurer_user_id
        LEFT JOIN public.insurance_policy_catalog cat ON cat.id = ur.plan_id
        LEFT JOIN public.insurance_clearance_certificates ic ON ic.id = ur.clearance_certificate_id
        LEFT JOIN public.doctor_profiles dp ON dp.user_id = ic.doctor_user_id
        LEFT JOIN public.clinics c ON c.id = ic.clinic_id
        WHERE ur.id = $1
        `,
        [params.underwritingRequestId],
      );
      await client.query("COMMIT");
      return this.mapUnderwritingRow(full.rows[0]!);
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
}
