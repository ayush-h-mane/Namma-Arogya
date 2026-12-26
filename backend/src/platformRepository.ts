/**
 * Namma Arogya V3 (Module E) — Platform Admin Governance (9th Portal),
 * Doctor Prescription Templates & Cross-Clinic Specialist Referrals Repository.
 *
 * Security invariants:
 * - Platform Admins (`platform_admins`) manage facility/clinician verification status and view
 *   zero-PHI security/override telemetry ONLY.
 * - Cross-clinic referrals allow treating doctors to refer patients safely across specialties.
 */

import { createDatabaseConnector } from "@aws-amplifygen3/db-js";
import pg from "pg";

import { sanitizeAuditMetadata } from "./schemas.js";

export type PlatformVerificationEntityType = "clinic" | "doctor" | "staff" | "insurer";
export type PlatformVerificationDecision = "verified" | "suspended";
export type ReferralUrgency = "routine" | "urgent" | "emergency";
export type ReferralStatus = "open" | "accepted" | "completed" | "cancelled";

export interface PlatformAdminProfileDTO {
  readonly user_id: string;
  readonly full_name: string;
  readonly status: "active" | "suspended";
  readonly created_at: string;
}

export interface PlatformWorkspaceDTO {
  readonly admin: PlatformAdminProfileDTO;
  readonly total_clinics: number;
  readonly active_clinics: number;
  readonly verified_doctors: number;
  readonly verified_staff: number;
  readonly open_security_events: number;
  readonly emergency_overrides_24h: number;
}

export interface VerificationQueueItemDTO {
  readonly entity_type: PlatformVerificationEntityType;
  readonly entity_id: string;
  readonly label: string;
  readonly sublabel: string;
  readonly license_or_registration: string | null;
  readonly status: string;
  readonly created_at: string;
}

export interface PlatformSecurityEventDTO {
  readonly id: string;
  readonly occurred_at: string;
  readonly event_type: string;
  readonly severity: string;
  readonly clinic_id: string | null;
  readonly resolved_at: string | null;
}

export interface RxTemplateItemDTO {
  readonly medicine_name: string;
  readonly dosage: string;
  readonly frequency: string;
  readonly duration: string;
  readonly instructions: string;
}

export interface DoctorRxTemplateDTO {
  readonly id: string;
  readonly clinic_id: string;
  readonly doctor_user_id: string;
  readonly template_name: string;
  readonly specialty: string;
  readonly notes: string;
  readonly items: RxTemplateItemDTO[];
  readonly created_at: string;
}

export interface PatientReferralDTO {
  readonly id: string;
  readonly patient_id: string;
  readonly patient_name: string;
  readonly patient_namma_arogya_id: string;
  readonly from_clinic_id: string;
  readonly from_clinic_name: string;
  readonly from_doctor_user_id: string;
  readonly from_doctor_name: string;
  readonly to_clinic_id: string | null;
  readonly to_clinic_name: string | null;
  readonly target_specialty: string;
  readonly urgency: ReferralUrgency;
  readonly reason: string;
  readonly status: ReferralStatus;
  readonly accepted_by_doctor_user_id: string | null;
  readonly created_at: string;
}

export class PlatformPortalError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly title: string,
    message: string,
  ) {
    super(message);
    this.name = "PlatformPortalError";
  }
}

export interface PlatformRepository {
  getPlatformAdminContext(userId: string): Promise<PlatformAdminProfileDTO | null>;
  getPlatformWorkspace(adminUserId: string): Promise<PlatformWorkspaceDTO>;
  listVerificationQueue(adminUserId: string): Promise<VerificationQueueItemDTO[]>;
  reviewEntityVerification(params: {
    adminUserId: string;
    entityType: PlatformVerificationEntityType;
    entityId: string;
    decision: PlatformVerificationDecision;
    requestId: string;
    clientIp: string | null;
  }): Promise<VerificationQueueItemDTO>;
  listSecurityEvents(adminUserId: string): Promise<PlatformSecurityEventDTO[]>;
  recordSecurityEvent?(params: {
    eventType: string;
    severity: "low" | "medium" | "high" | "critical";
    actorUserId?: string | null;
    clinicId?: string | null;
    clientIp: string | null;
    requestId: string;
    details?: Record<string, unknown>;
  }): Promise<void>;
  resolveSecurityEvent?(params: {
    adminUserId: string;
    eventId: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<PlatformSecurityEventDTO>;

  listDoctorTemplates(params: {
    clinicId: string;
    doctorUserId: string;
  }): Promise<DoctorRxTemplateDTO[]>;
  createDoctorTemplate(params: {
    clinicId: string;
    doctorUserId: string;
    templateName: string;
    specialty: string;
    notes: string;
    items: RxTemplateItemDTO[];
    requestId: string;
    clientIp: string | null;
  }): Promise<DoctorRxTemplateDTO>;
  deleteDoctorTemplate(params: {
    clinicId: string;
    doctorUserId: string;
    templateId: string;
  }): Promise<void>;

  createPatientReferral(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
    toClinicId: string | null;
    targetSpecialty: string;
    urgency: ReferralUrgency;
    reason: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<PatientReferralDTO>;
  listDoctorReferrals(params: { clinicId: string }): Promise<PatientReferralDTO[]>;
  updateReferralStatus(params: {
    doctorUserId: string;
    clinicId: string;
    referralId: string;
    status: ReferralStatus;
    requestId: string;
    clientIp: string | null;
  }): Promise<PatientReferralDTO>;
  listPatientReferrals(userId: string): Promise<PatientReferralDTO[]>;
}

function toIso(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : new Date(v).toISOString();
}

export class PostgresPlatformRepository implements PlatformRepository {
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
      contour: "platform_admin" | "tenant_staff";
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

  async getPlatformAdminContext(userId: string): Promise<PlatformAdminProfileDTO | null> {
    const pool = await this.getPool();
    const res = await pool.query(
      `SELECT user_id, full_name, status, created_at FROM public.platform_admins WHERE user_id = $1 LIMIT 1`,
      [userId],
    );
    const r = res.rows[0];
    if (!r) return null;
    return {
      user_id: r.user_id,
      full_name: r.full_name,
      status: r.status,
      created_at: toIso(r.created_at),
    };
  }

  private async requireActiveAdmin(userId: string): Promise<PlatformAdminProfileDTO> {
    const admin = await this.getPlatformAdminContext(userId);
    if (!admin || admin.status !== "active") {
      throw new PlatformPortalError(
        403,
        "PLATFORM_ADMIN_FORBIDDEN",
        "Platform Admin access denied",
        "Active Platform Admin privileges are required.",
      );
    }
    return admin;
  }

  async getPlatformWorkspace(adminUserId: string): Promise<PlatformWorkspaceDTO> {
    const admin = await this.requireActiveAdmin(adminUserId);
    const pool = await this.getPool();
    const res = await pool.query(`
      SELECT
        (SELECT COUNT(*)::int FROM public.clinics) AS total_clinics,
        (SELECT COUNT(*)::int FROM public.clinics WHERE status = 'active') AS active_clinics,
        (SELECT COUNT(*)::int FROM public.doctor_profiles WHERE verification_status = 'verified') AS verified_doctors,
        (SELECT COUNT(*)::int FROM public.staff_profiles WHERE verification_status = 'verified') AS verified_staff,
        (SELECT COUNT(*)::int FROM public.security_events WHERE resolved_at IS NULL) AS open_security_events,
        (SELECT COUNT(*)::int FROM public.emergency_override_logs WHERE created_at >= now() - interval '24 hours') AS emergency_overrides_24h
    `);
    const r = res.rows[0]!;
    return {
      admin,
      total_clinics: Number(r.total_clinics ?? 0),
      active_clinics: Number(r.active_clinics ?? 0),
      verified_doctors: Number(r.verified_doctors ?? 0),
      verified_staff: Number(r.verified_staff ?? 0),
      open_security_events: Number(r.open_security_events ?? 0),
      emergency_overrides_24h: Number(r.emergency_overrides_24h ?? 0),
    };
  }

  async listVerificationQueue(adminUserId: string): Promise<VerificationQueueItemDTO[]> {
    await this.requireActiveAdmin(adminUserId);
    const pool = await this.getPool();
    const res = await pool.query(`
      SELECT 'clinic' AS entity_type, id::text AS entity_id, name AS label,
             city || ' (' || facility_type || ')' AS sublabel,
             license_number AS license_or_registration, status, created_at
      FROM public.clinics
      UNION ALL
      SELECT 'doctor' AS entity_type, user_id AS entity_id, full_name AS label,
             discipline || ' / ' || specialty AS sublabel,
             registration_number AS license_or_registration, verification_status AS status, created_at
      FROM public.doctor_profiles
      UNION ALL
      SELECT 'staff' AS entity_type, user_id AS entity_id, full_name AS label,
             staff_role AS sublabel,
             license_number AS license_or_registration, verification_status AS status, created_at
      FROM public.staff_profiles
      UNION ALL
      SELECT 'insurer' AS entity_type, user_id AS entity_id, company_name AS label,
             'Health Insurer (' || underwriter_full_name || ')' AS sublabel,
             irdai_registration_number AS license_or_registration, verification_status AS status, created_at
      FROM public.insurer_profiles
      ORDER BY created_at DESC
      LIMIT 150
    `);
    return res.rows.map((r) => ({
      entity_type: r.entity_type,
      entity_id: r.entity_id,
      label: r.label,
      sublabel: r.sublabel,
      license_or_registration: r.license_or_registration ?? null,
      status: r.status,
      created_at: toIso(r.created_at),
    }));
  }

  async reviewEntityVerification(params: {
    adminUserId: string;
    entityType: PlatformVerificationEntityType;
    entityId: string;
    decision: PlatformVerificationDecision;
    requestId: string;
    clientIp: string | null;
  }): Promise<VerificationQueueItemDTO> {
    await this.requireActiveAdmin(params.adminUserId);
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      let item: VerificationQueueItemDTO | null = null;
      if (params.entityType === "clinic") {
        const nextStatus = params.decision === "verified" ? "active" : "suspended";
        const res = await client.query(
          `
          UPDATE public.clinics
          SET status = $1, updated_at = now()
          WHERE id = $2::uuid
          RETURNING id::text AS entity_id, name AS label, city AS sublabel, license_number, status, created_at
          `,
          [nextStatus, params.entityId],
        );
        const r = res.rows[0];
        if (r) {
          item = {
            entity_type: "clinic",
            entity_id: r.entity_id,
            label: r.label,
            sublabel: r.sublabel,
            license_or_registration: r.license_number ?? null,
            status: r.status,
            created_at: toIso(r.created_at),
          };
        }
      } else if (params.entityType === "doctor") {
        const res = await client.query(
          `
          UPDATE public.doctor_profiles
          SET verification_status = $1,
              verified_at = CASE WHEN $1::text = 'verified' THEN COALESCE(verified_at, now()) ELSE verified_at END,
              updated_at = now()
          WHERE user_id = $2
          RETURNING user_id AS entity_id, full_name AS label, specialty AS sublabel,
                    registration_number, verification_status AS status, created_at
          `,
          [params.decision, params.entityId],
        );
        const r = res.rows[0];
        if (r) {
          item = {
            entity_type: "doctor",
            entity_id: r.entity_id,
            label: r.label,
            sublabel: r.sublabel,
            license_or_registration: r.registration_number ?? null,
            status: r.status,
            created_at: toIso(r.created_at),
          };
        }
      } else if (params.entityType === "insurer") {
        const res = await client.query(
          `
          UPDATE public.insurer_profiles
          SET verification_status = $1, updated_at = now()
          WHERE user_id = $2
          RETURNING user_id AS entity_id, company_name AS label, underwriter_full_name AS sublabel,
                    irdai_registration_number, verification_status AS status, created_at
          `,
          [params.decision, params.entityId],
        );
        const r = res.rows[0];
        if (r) {
          item = {
            entity_type: "insurer",
            entity_id: r.entity_id,
            label: r.label,
            sublabel: r.sublabel,
            license_or_registration: r.irdai_registration_number ?? null,
            status: r.status,
            created_at: toIso(r.created_at),
          };
        }
      } else {
        const res = await client.query(
          `
          UPDATE public.staff_profiles
          SET verification_status = $1, updated_at = now()
          WHERE user_id = $2
          RETURNING user_id AS entity_id, full_name AS label, staff_role AS sublabel,
                    license_number, verification_status AS status, created_at
          `,
          [params.decision, params.entityId],
        );
        const r = res.rows[0];
        if (r) {
          item = {
            entity_type: "staff",
            entity_id: r.entity_id,
            label: r.label,
            sublabel: r.sublabel,
            license_or_registration: r.license_number ?? null,
            status: r.status,
            created_at: toIso(r.created_at),
          };
        }
      }
      if (!item) {
        throw new PlatformPortalError(
          404,
          "ENTITY_NOT_FOUND",
          "Target entity not found",
          "No matching clinic, doctor, or staff entity was found.",
        );
      }

      await this.insertAudit(client, {
        contour: "platform_admin",
        actorUserId: params.adminUserId,
        clinicId: params.entityType === "clinic" ? params.entityId : null,
        action: "platform.verification.review",
        resourceType: params.entityType,
        resourceId: params.entityType === "clinic" ? params.entityId : null,
        requestId: params.requestId,
        clientIp: params.clientIp,
        metadata: { decision: params.decision, entity_type: params.entityType },
      });
      await client.query("COMMIT");
      return item;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async listSecurityEvents(adminUserId: string): Promise<PlatformSecurityEventDTO[]> {
    await this.requireActiveAdmin(adminUserId);
    const pool = await this.getPool();
    const res = await pool.query(
      `
      SELECT id, occurred_at, event_type, severity, clinic_id, resolved_at
      FROM public.security_events
      ORDER BY occurred_at DESC
      LIMIT 100
      `,
    );
    return res.rows.map((r) => ({
      id: r.id,
      occurred_at: toIso(r.occurred_at),
      event_type: r.event_type,
      severity: r.severity,
      clinic_id: r.clinic_id ?? null,
      resolved_at: r.resolved_at ? toIso(r.resolved_at) : null,
    }));
  }

  async recordSecurityEvent(params: {
    eventType: string;
    severity: "low" | "medium" | "high" | "critical";
    actorUserId?: string | null;
    clinicId?: string | null;
    clientIp: string | null;
    requestId: string;
    details?: Record<string, unknown>;
  }): Promise<void> {
    const pool = await this.getPool();
    await pool.query(
      `
      insert into public.security_events
        (event_type, severity, actor_user_id, clinic_id, client_ip, request_id, details_json)
      values ($1, $2, $3, $4, $5, $6, $7::jsonb)
      `,
      [
        params.eventType.slice(0, 64),
        params.severity,
        params.actorUserId ?? null,
        params.clinicId ?? null,
        params.clientIp ? params.clientIp.slice(0, 64) : null,
        params.requestId.slice(0, 64),
        JSON.stringify(sanitizeAuditMetadata(params.details)),
      ],
    );
  }

  async resolveSecurityEvent(params: {
    adminUserId: string;
    eventId: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<PlatformSecurityEventDTO> {
    await this.requireActiveAdmin(params.adminUserId);
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const upd = await client.query(
        `
        UPDATE public.security_events
        SET resolved_at = COALESCE(resolved_at, now()),
            resolved_by = COALESCE(resolved_by, $2)
        WHERE id = $1::uuid
        RETURNING id, occurred_at, event_type, severity, clinic_id, resolved_at
        `,
        [params.eventId, params.adminUserId],
      );
      const r = upd.rows[0];
      if (!r) {
        throw new PlatformPortalError(
          404,
          "SECURITY_EVENT_NOT_FOUND",
          "Security event not found",
          "The requested security event does not exist.",
        );
      }
      await this.insertAudit(client, {
        contour: "platform_admin",
        actorUserId: params.adminUserId,
        action: "platform.security_event.resolve",
        resourceType: "security_event",
        resourceId: r.id,
        requestId: params.requestId,
        clientIp: params.clientIp,
      });
      await client.query("COMMIT");
      return {
        id: r.id,
        occurred_at: toIso(r.occurred_at),
        event_type: r.event_type,
        severity: r.severity,
        clinic_id: r.clinic_id ?? null,
        resolved_at: r.resolved_at ? toIso(r.resolved_at) : null,
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async listDoctorTemplates(params: {
    clinicId: string;
    doctorUserId: string;
  }): Promise<DoctorRxTemplateDTO[]> {
    const pool = await this.getPool();
    const res = await pool.query(
      `
      SELECT id, clinic_id, doctor_user_id, template_name, specialty, notes, items_json, created_at
      FROM public.doctor_prescription_templates
      WHERE clinic_id = $1 AND doctor_user_id = $2
      ORDER BY template_name ASC
      `,
      [params.clinicId, params.doctorUserId],
    );
    return res.rows.map((r) => ({
      id: r.id,
      clinic_id: r.clinic_id,
      doctor_user_id: r.doctor_user_id,
      template_name: r.template_name,
      specialty: r.specialty,
      notes: r.notes,
      items: Array.isArray(r.items_json) ? (r.items_json as RxTemplateItemDTO[]) : [],
      created_at: toIso(r.created_at),
    }));
  }

  async createDoctorTemplate(params: {
    clinicId: string;
    doctorUserId: string;
    templateName: string;
    specialty: string;
    notes: string;
    items: RxTemplateItemDTO[];
    requestId: string;
    clientIp: string | null;
  }): Promise<DoctorRxTemplateDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const ins = await client.query(
        `
        INSERT INTO public.doctor_prescription_templates (
          clinic_id, doctor_user_id, template_name, specialty, notes, items_json
        ) VALUES ($1, $2, $3, $4, $5, $6::jsonb)
        ON CONFLICT (clinic_id, doctor_user_id, template_name)
        DO UPDATE SET specialty = EXCLUDED.specialty, notes = EXCLUDED.notes,
                      items_json = EXCLUDED.items_json, updated_at = now()
        RETURNING id, clinic_id, doctor_user_id, template_name, specialty, notes, items_json, created_at
        `,
        [
          params.clinicId,
          params.doctorUserId,
          params.templateName,
          params.specialty,
          params.notes,
          JSON.stringify(params.items),
        ],
      );
      const r = ins.rows[0]!;
      await this.insertAudit(client, {
        contour: "tenant_staff",
        actorUserId: params.doctorUserId,
        clinicId: params.clinicId,
        action: "doctor.rx_template.save",
        resourceType: "doctor_rx_template",
        resourceId: r.id,
        requestId: params.requestId,
        clientIp: params.clientIp,
      });
      await client.query("COMMIT");
      return {
        id: r.id,
        clinic_id: r.clinic_id,
        doctor_user_id: r.doctor_user_id,
        template_name: r.template_name,
        specialty: r.specialty,
        notes: r.notes,
        items: Array.isArray(r.items_json) ? (r.items_json as RxTemplateItemDTO[]) : [],
        created_at: toIso(r.created_at),
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async deleteDoctorTemplate(params: {
    clinicId: string;
    doctorUserId: string;
    templateId: string;
  }): Promise<void> {
    const pool = await this.getPool();
    const res = await pool.query(
      `DELETE FROM public.doctor_prescription_templates WHERE id = $1 AND clinic_id = $2 AND doctor_user_id = $3`,
      [params.templateId, params.clinicId, params.doctorUserId],
    );
    if ((res.rowCount ?? 0) === 0) {
      throw new PlatformPortalError(
        404,
        "TEMPLATE_NOT_FOUND",
        "Template not found",
        "Prescription template not found.",
      );
    }
  }

  async createPatientReferral(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
    toClinicId: string | null;
    targetSpecialty: string;
    urgency: ReferralUrgency;
    reason: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<PatientReferralDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const patRes = await client.query<{ user_id: string; full_name: string; namma_arogya_id: string }>(
        `SELECT user_id, full_name, namma_arogya_id FROM public.patients WHERE id = $1 LIMIT 1`,
        [params.patientId],
      );
      const pat = patRes.rows[0];
      if (!pat) {
        throw new PlatformPortalError(404, "PATIENT_NOT_FOUND", "Patient not found", "Patient not found.");
      }
      const fromCl = await client.query<{ name: string }>(
        `SELECT name FROM public.clinics WHERE id = $1 LIMIT 1`,
        [params.clinicId],
      );
      const doc = await client.query<{ full_name: string }>(
        `SELECT full_name FROM public.doctor_profiles WHERE user_id = $1 LIMIT 1`,
        [params.doctorUserId],
      );
      let toClinicName: string | null = null;
      if (params.toClinicId) {
        const tc = await client.query<{ name: string }>(
          `SELECT name FROM public.clinics WHERE id = $1 LIMIT 1`,
          [params.toClinicId],
        );
        if (!tc.rows[0]) {
          throw new PlatformPortalError(
            404,
            "TARGET_CLINIC_NOT_FOUND",
            "Target clinic not found",
            "Destination clinic not found.",
          );
        }
        toClinicName = tc.rows[0].name;
      }

      const ins = await client.query(
        `
        INSERT INTO public.patient_referrals (
          patient_id, from_clinic_id, from_doctor_user_id, to_clinic_id,
          target_specialty, urgency, reason, status
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'open')
        RETURNING id, patient_id, from_clinic_id, from_doctor_user_id, to_clinic_id,
                  target_specialty, urgency, reason, status, accepted_by_doctor_user_id, created_at
        `,
        [
          params.patientId,
          params.clinicId,
          params.doctorUserId,
          params.toClinicId,
          params.targetSpecialty,
          params.urgency,
          params.reason,
        ],
      );
      const r = ins.rows[0]!;
      await client.query(
        `
        INSERT INTO public.user_notifications (
          recipient_user_id, category, title, message, reference_type, reference_id
        ) VALUES ($1, 'referral', $2, $3, 'patient_referral', $4)
        `,
        [
          pat.user_id,
          `Specialist Referral (${params.targetSpecialty})`,
          `Dr. ${doc.rows[0]?.full_name ?? "Doctor"} issued a ${params.urgency} referral to ${params.targetSpecialty}.`,
          r.id,
        ],
      );
      await this.insertAudit(client, {
        contour: "tenant_staff",
        actorUserId: params.doctorUserId,
        clinicId: params.clinicId,
        patientId: params.patientId,
        action: "doctor.referral.create",
        resourceType: "patient_referral",
        resourceId: r.id,
        requestId: params.requestId,
        clientIp: params.clientIp,
        metadata: { urgency: params.urgency },
      });
      await client.query("COMMIT");
      return {
        id: r.id,
        patient_id: r.patient_id,
        patient_name: pat.full_name,
        patient_namma_arogya_id: pat.namma_arogya_id,
        from_clinic_id: r.from_clinic_id,
        from_clinic_name: fromCl.rows[0]?.name ?? "Clinic",
        from_doctor_user_id: r.from_doctor_user_id,
        from_doctor_name: doc.rows[0]?.full_name ?? "Doctor",
        to_clinic_id: r.to_clinic_id ?? null,
        to_clinic_name: toClinicName,
        target_specialty: r.target_specialty,
        urgency: r.urgency,
        reason: r.reason,
        status: r.status,
        accepted_by_doctor_user_id: null,
        created_at: toIso(r.created_at),
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async listDoctorReferrals(params: { clinicId: string }): Promise<PatientReferralDTO[]> {
    const pool = await this.getPool();
    const res = await pool.query(
      `
      SELECT pr.id, pr.patient_id, p.full_name AS patient_name,
             p.namma_arogya_id AS patient_namma_arogya_id,
             pr.from_clinic_id, fc.name AS from_clinic_name,
             pr.from_doctor_user_id, dp.full_name AS from_doctor_name,
             pr.to_clinic_id, tc.name AS to_clinic_name,
             pr.target_specialty, pr.urgency, pr.reason, pr.status,
             pr.accepted_by_doctor_user_id, pr.created_at
      FROM public.patient_referrals pr
      JOIN public.patients p ON p.id = pr.patient_id
      JOIN public.clinics fc ON fc.id = pr.from_clinic_id
      JOIN public.doctor_profiles dp ON dp.user_id = pr.from_doctor_user_id
      LEFT JOIN public.clinics tc ON tc.id = pr.to_clinic_id
      WHERE pr.from_clinic_id = $1 OR pr.to_clinic_id = $1
      ORDER BY pr.created_at DESC
      LIMIT 100
      `,
      [params.clinicId],
    );
    return res.rows.map((r) => ({
      id: r.id,
      patient_id: r.patient_id,
      patient_name: r.patient_name,
      patient_namma_arogya_id: r.patient_namma_arogya_id,
      from_clinic_id: r.from_clinic_id,
      from_clinic_name: r.from_clinic_name,
      from_doctor_user_id: r.from_doctor_user_id,
      from_doctor_name: r.from_doctor_name,
      to_clinic_id: r.to_clinic_id ?? null,
      to_clinic_name: r.to_clinic_name ?? null,
      target_specialty: r.target_specialty,
      urgency: r.urgency,
      reason: r.reason,
      status: r.status,
      accepted_by_doctor_user_id: r.accepted_by_doctor_user_id ?? null,
      created_at: toIso(r.created_at),
    }));
  }

  async updateReferralStatus(params: {
    doctorUserId: string;
    clinicId: string;
    referralId: string;
    status: ReferralStatus;
    requestId: string;
    clientIp: string | null;
  }): Promise<PatientReferralDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const upd = await client.query(
        `
        UPDATE public.patient_referrals pr
        SET status = $1,
            accepted_by_doctor_user_id = CASE WHEN $1::text = 'accepted' THEN $2 ELSE accepted_by_doctor_user_id END,
            updated_at = now()
        FROM public.patients p, public.clinics fc, public.doctor_profiles dp
        WHERE pr.id = $3
          AND (pr.from_clinic_id = $4 OR pr.to_clinic_id = $4)
          AND p.id = pr.patient_id
          AND fc.id = pr.from_clinic_id
          AND dp.user_id = pr.from_doctor_user_id
        RETURNING pr.id, pr.patient_id, p.full_name AS patient_name,
                  p.namma_arogya_id AS patient_namma_arogya_id,
                  pr.from_clinic_id, fc.name AS from_clinic_name,
                  pr.from_doctor_user_id, dp.full_name AS from_doctor_name,
                  pr.to_clinic_id, pr.target_specialty, pr.urgency, pr.reason,
                  pr.status, pr.accepted_by_doctor_user_id, pr.created_at
        `,
        [params.status, params.doctorUserId, params.referralId, params.clinicId],
      );
      const r = upd.rows[0];
      if (!r) {
        throw new PlatformPortalError(
          404,
          "REFERRAL_NOT_FOUND",
          "Referral not found",
          "Referral not found for this clinic.",
        );
      }
      await this.insertAudit(client, {
        contour: "tenant_staff",
        actorUserId: params.doctorUserId,
        clinicId: params.clinicId,
        patientId: r.patient_id,
        action: "doctor.referral.status_update",
        resourceType: "patient_referral",
        resourceId: r.id,
        requestId: params.requestId,
        clientIp: params.clientIp,
        metadata: { status: params.status },
      });
      await client.query("COMMIT");
      return {
        id: r.id,
        patient_id: r.patient_id,
        patient_name: r.patient_name,
        patient_namma_arogya_id: r.patient_namma_arogya_id,
        from_clinic_id: r.from_clinic_id,
        from_clinic_name: r.from_clinic_name,
        from_doctor_user_id: r.from_doctor_user_id,
        from_doctor_name: r.from_doctor_name,
        to_clinic_id: r.to_clinic_id ?? null,
        to_clinic_name: null,
        target_specialty: r.target_specialty,
        urgency: r.urgency,
        reason: r.reason,
        status: r.status,
        accepted_by_doctor_user_id: r.accepted_by_doctor_user_id ?? null,
        created_at: toIso(r.created_at),
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async listPatientReferrals(userId: string): Promise<PatientReferralDTO[]> {
    const pool = await this.getPool();
    const res = await pool.query(
      `
      SELECT pr.id, pr.patient_id, p.full_name AS patient_name,
             p.namma_arogya_id AS patient_namma_arogya_id,
             pr.from_clinic_id, fc.name AS from_clinic_name,
             pr.from_doctor_user_id, dp.full_name AS from_doctor_name,
             pr.to_clinic_id, tc.name AS to_clinic_name,
             pr.target_specialty, pr.urgency, pr.reason, pr.status,
             pr.accepted_by_doctor_user_id, pr.created_at
      FROM public.patient_referrals pr
      JOIN public.patients p ON p.id = pr.patient_id
      JOIN public.clinics fc ON fc.id = pr.from_clinic_id
      JOIN public.doctor_profiles dp ON dp.user_id = pr.from_doctor_user_id
      LEFT JOIN public.clinics tc ON tc.id = pr.to_clinic_id
      WHERE p.user_id = $1
      ORDER BY pr.created_at DESC
      LIMIT 50
      `,
      [userId],
    );
    return res.rows.map((r) => ({
      id: r.id,
      patient_id: r.patient_id,
      patient_name: r.patient_name,
      patient_namma_arogya_id: r.patient_namma_arogya_id,
      from_clinic_id: r.from_clinic_id,
      from_clinic_name: r.from_clinic_name,
      from_doctor_user_id: r.from_doctor_user_id,
      from_doctor_name: r.from_doctor_name,
      to_clinic_id: r.to_clinic_id ?? null,
      to_clinic_name: r.to_clinic_name ?? null,
      target_specialty: r.target_specialty,
      urgency: r.urgency,
      reason: r.reason,
      status: r.status,
      accepted_by_doctor_user_id: r.accepted_by_doctor_user_id ?? null,
      created_at: toIso(r.created_at),
    }));
  }
}
