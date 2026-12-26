/**
 * Namma Arogya V3 (Module A) — Family Linking, Consultation Write-Consent OTP,
 * Immutable Emergency Override Logs & User Notifications Repository.
 */

import { randomBytes, randomInt, scryptSync, timingSafeEqual } from "node:crypto";
import { createDatabaseConnector } from "@aws-amplifygen3/db-js";
import pg from "pg";

import { isValidNammaArogyaPatientId, normalizeNammaArogyaPatientId } from "./patientId.js";
import { sanitizeAuditMetadata } from "./schemas.js";

export type FamilyRelationship = "child" | "parent" | "spouse" | "guardian" | "other";
export type EmergencyUrgency =
  | "unconscious"
  | "life_threatening"
  | "trauma"
  | "other_emergency";
export type NotificationCategory =
  | "consent_otp"
  | "emergency_override"
  | "lab_report"
  | "referral"
  | "nurse_escalation"
  | "appointment"
  | "billing"
  | "system";

export interface PatientFamilyLinkDTO {
  readonly id: string;
  readonly primary_patient_id: string;
  readonly dependent_patient_id: string;
  readonly dependent_namma_arogya_id: string;
  readonly dependent_full_name: string;
  readonly relationship: FamilyRelationship;
  readonly can_view_records: boolean;
  readonly can_approve_emergency: boolean;
  readonly status: "active" | "revoked";
  readonly created_at: string;
  readonly revoked_at: string | null;
}

export interface PatientConsentOtpPatientDTO {
  readonly id: string;
  readonly clinic_id: string;
  readonly clinic_name: string;
  readonly doctor_user_id: string;
  readonly doctor_name: string;
  readonly otp_code_preview: string;
  readonly purpose: string;
  readonly status: "pending" | "verified" | "expired" | "revoked";
  readonly expires_at: string;
  readonly verified_at: string | null;
  readonly session_expires_at: string | null;
  readonly created_at: string;
}

export interface DoctorConsentOtpRequestResultDTO {
  readonly otp_request_id: string;
  readonly patient_id: string;
  readonly clinic_id: string;
  readonly purpose: string;
  readonly status: "pending";
  readonly expires_at: string;
}

export interface EmergencyOverrideLogDTO {
  readonly id: string;
  readonly patient_id: string;
  readonly clinic_id: string;
  readonly clinic_name: string;
  readonly doctor_user_id: string;
  readonly doctor_name: string;
  readonly clinical_urgency: EmergencyUrgency;
  readonly override_reason: string;
  readonly session_expires_at: string;
  readonly created_at: string;
}

export interface UserNotificationDTO {
  readonly id: string;
  readonly recipient_user_id: string;
  readonly category: NotificationCategory;
  readonly title: string;
  readonly message: string;
  readonly reference_type: string | null;
  readonly reference_id: string | null;
  readonly is_read: boolean;
  readonly read_at: string | null;
  readonly created_at: string;
}

export class ConsentFamilyPortalError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly title: string,
    message: string,
  ) {
    super(message);
    this.name = "ConsentFamilyPortalError";
  }
}

export interface ConsentFamilyRepository {
  listFamilyLinks(userId: string): Promise<PatientFamilyLinkDTO[]>;
  createFamilyLink(params: {
    userId: string;
    dependentNammaArogyaId: string;
    relationship: FamilyRelationship;
    canViewRecords: boolean;
    canApproveEmergency: boolean;
    requestId: string;
    clientIp: string | null;
  }): Promise<PatientFamilyLinkDTO>;
  revokeFamilyLink(params: {
    userId: string;
    linkId: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<PatientFamilyLinkDTO>;

  requestWriteConsentOtp(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
    purpose: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<DoctorConsentOtpRequestResultDTO>;
  listPatientPendingOtps(userId: string): Promise<PatientConsentOtpPatientDTO[]>;
  verifyWriteConsentOtp(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
    otpCode: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<{ verified: true; session_expires_at: string }>;
  hasActiveWriteConsentSession(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
  }): Promise<boolean>;

  createEmergencyOverride(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
    clinicalUrgency: EmergencyUrgency;
    overrideReason: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<EmergencyOverrideLogDTO>;
  listEmergencyOverridesForPatient(userId: string): Promise<EmergencyOverrideLogDTO[]>;

  listNotifications(userId: string): Promise<UserNotificationDTO[]>;
  markNotificationRead(params: {
    userId: string;
    notificationId: string;
  }): Promise<UserNotificationDTO>;
}

function toIso(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : new Date(v).toISOString();
}

function hashOtp(otp: string): string {
  const salt = randomBytes(16).toString("hex");
  const digest = scryptSync(otp, salt, 32).toString("hex");
  return `${salt}:${digest}`;
}

function verifyOtpHash(otp: string, stored: string): boolean {
  const [salt, hex] = stored.split(":");
  if (!salt || !hex) return false;
  const candidate = scryptSync(otp, salt, 32);
  const expected = Buffer.from(hex, "hex");
  return candidate.length === expected.length && timingSafeEqual(candidate, expected);
}

export class PostgresConsentFamilyRepository implements ConsentFamilyRepository {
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
      contour: "tenant_staff" | "patient_portal" | "break_glass";
      actorUserId: string;
      clinicId?: string | null;
      patientId?: string | null;
      action: string;
      resourceType: string;
      resourceId?: string | null;
      outcome: "success" | "denied" | "failure";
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
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)
      `,
      [
        params.contour,
        params.actorUserId,
        params.clinicId ?? null,
        params.patientId ?? null,
        params.action,
        params.resourceType,
        params.resourceId ?? null,
        params.outcome,
        params.requestId,
        params.clientIp,
        JSON.stringify(sanitizeAuditMetadata(params.metadata)),
      ],
    );
  }

  async listFamilyLinks(userId: string): Promise<PatientFamilyLinkDTO[]> {
    const pool = await this.getPool();
    const res = await pool.query(
      `
      SELECT pfl.id, pfl.primary_patient_id, pfl.dependent_patient_id,
             dep.namma_arogya_id AS dependent_namma_arogya_id,
             dep.full_name AS dependent_full_name,
             pfl.relationship, pfl.can_view_records, pfl.can_approve_emergency,
             pfl.status, pfl.created_at, pfl.revoked_at
      FROM public.patient_family_links pfl
      JOIN public.patients pri ON pri.id = pfl.primary_patient_id
      JOIN public.patients dep ON dep.id = pfl.dependent_patient_id
      WHERE pri.user_id = $1
      ORDER BY pfl.created_at DESC
      `,
      [userId],
    );
    return res.rows.map((r) => ({
      id: r.id,
      primary_patient_id: r.primary_patient_id,
      dependent_patient_id: r.dependent_patient_id,
      dependent_namma_arogya_id: r.dependent_namma_arogya_id,
      dependent_full_name: r.dependent_full_name,
      relationship: r.relationship,
      can_view_records: Boolean(r.can_view_records),
      can_approve_emergency: Boolean(r.can_approve_emergency),
      status: r.status,
      created_at: toIso(r.created_at),
      revoked_at: r.revoked_at ? toIso(r.revoked_at) : null,
    }));
  }

  async createFamilyLink(params: {
    userId: string;
    dependentNammaArogyaId: string;
    relationship: FamilyRelationship;
    canViewRecords: boolean;
    canApproveEmergency: boolean;
    requestId: string;
    clientIp: string | null;
  }): Promise<PatientFamilyLinkDTO> {
    const normalized = normalizeNammaArogyaPatientId(params.dependentNammaArogyaId);
    if (!normalized || !isValidNammaArogyaPatientId(normalized)) {
      throw new ConsentFamilyPortalError(
        404,
        "PATIENT_NOT_FOUND",
        "Patient not found",
        "No Namma Arogya patient matches that Patient ID.",
      );
    }

    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const primaryRes = await client.query<{ id: string }>(
        `SELECT id FROM public.patients WHERE user_id = $1 LIMIT 1`,
        [params.userId],
      );
      const primary = primaryRes.rows[0];
      if (!primary) {
        throw new ConsentFamilyPortalError(
          404,
          "PATIENT_NOT_FOUND",
          "Patient profile missing",
          "Patient profile does not exist.",
        );
      }

      const depRes = await client.query<{ id: string; namma_arogya_id: string; full_name: string }>(
        `SELECT id, namma_arogya_id, full_name FROM public.patients WHERE namma_arogya_id = $1 LIMIT 1`,
        [normalized],
      );
      const dep = depRes.rows[0];
      if (!dep) {
        throw new ConsentFamilyPortalError(
          404,
          "PATIENT_NOT_FOUND",
          "Patient not found",
          "No Namma Arogya patient matches that Patient ID.",
        );
      }
      if (dep.id === primary.id) {
        throw new ConsentFamilyPortalError(
          422,
          "SELF_FAMILY_LINK_FORBIDDEN",
          "Invalid family link",
          "Cannot link your own Patient ID as a dependent.",
        );
      }

      const ins = await client.query(
        `
        INSERT INTO public.patient_family_links (
          primary_patient_id, dependent_patient_id, relationship,
          can_view_records, can_approve_emergency, status
        ) VALUES ($1, $2, $3, $4, $5, 'active')
        RETURNING id, primary_patient_id, dependent_patient_id, relationship,
                  can_view_records, can_approve_emergency, status, created_at, revoked_at
        `,
        [
          primary.id,
          dep.id,
          params.relationship,
          params.canViewRecords,
          params.canApproveEmergency,
        ],
      );
      const row = ins.rows[0]!;
      await this.insertAudit(client, {
        contour: "patient_portal",
        actorUserId: params.userId,
        patientId: primary.id,
        action: "patient.family_link.create",
        resourceType: "patient_family_link",
        resourceId: row.id,
        outcome: "success",
        requestId: params.requestId,
        clientIp: params.clientIp,
        metadata: { relationship: params.relationship },
      });
      await client.query("COMMIT");
      return {
        id: row.id,
        primary_patient_id: row.primary_patient_id,
        dependent_patient_id: row.dependent_patient_id,
        dependent_namma_arogya_id: dep.namma_arogya_id,
        dependent_full_name: dep.full_name,
        relationship: row.relationship,
        can_view_records: Boolean(row.can_view_records),
        can_approve_emergency: Boolean(row.can_approve_emergency),
        status: row.status,
        created_at: toIso(row.created_at),
        revoked_at: null,
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      const pgErr = err as { code?: string };
      if (pgErr.code === "23505") {
        throw new ConsentFamilyPortalError(
          409,
          "FAMILY_LINK_EXISTS",
          "Family link already active",
          "This family member is already actively linked.",
        );
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async revokeFamilyLink(params: {
    userId: string;
    linkId: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<PatientFamilyLinkDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const upd = await client.query(
        `
        UPDATE public.patient_family_links pfl
        SET status = 'revoked', revoked_at = now()
        FROM public.patients pri, public.patients dep
        WHERE pfl.id = $1
          AND pfl.primary_patient_id = pri.id
          AND pfl.dependent_patient_id = dep.id
          AND pri.user_id = $2
          AND pfl.status = 'active'
        RETURNING pfl.id, pfl.primary_patient_id, pfl.dependent_patient_id,
                  dep.namma_arogya_id AS dependent_namma_arogya_id,
                  dep.full_name AS dependent_full_name,
                  pfl.relationship, pfl.can_view_records, pfl.can_approve_emergency,
                  pfl.status, pfl.created_at, pfl.revoked_at
        `,
        [params.linkId, params.userId],
      );
      const row = upd.rows[0];
      if (!row) {
        throw new ConsentFamilyPortalError(
          404,
          "FAMILY_LINK_NOT_FOUND",
          "Family link not found",
          "No active family link found for revocation.",
        );
      }
      await this.insertAudit(client, {
        contour: "patient_portal",
        actorUserId: params.userId,
        patientId: row.primary_patient_id,
        action: "patient.family_link.revoke",
        resourceType: "patient_family_link",
        resourceId: row.id,
        outcome: "success",
        requestId: params.requestId,
        clientIp: params.clientIp,
      });
      await client.query("COMMIT");
      return {
        id: row.id,
        primary_patient_id: row.primary_patient_id,
        dependent_patient_id: row.dependent_patient_id,
        dependent_namma_arogya_id: row.dependent_namma_arogya_id,
        dependent_full_name: row.dependent_full_name,
        relationship: row.relationship,
        can_view_records: Boolean(row.can_view_records),
        can_approve_emergency: Boolean(row.can_approve_emergency),
        status: row.status,
        created_at: toIso(row.created_at),
        revoked_at: row.revoked_at ? toIso(row.revoked_at) : null,
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async requestWriteConsentOtp(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
    purpose: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<DoctorConsentOtpRequestResultDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const patRes = await client.query<{ id: string; user_id: string }>(
        `SELECT id, user_id FROM public.patients WHERE id = $1 AND status = 'active' LIMIT 1`,
        [params.patientId],
      );
      const patient = patRes.rows[0];
      if (!patient) {
        throw new ConsentFamilyPortalError(
          404,
          "PATIENT_NOT_FOUND",
          "Patient not found",
          "Patient not found.",
        );
      }

      const clinicRes = await client.query<{ name: string }>(
        `SELECT name FROM public.clinics WHERE id = $1 LIMIT 1`,
        [params.clinicId],
      );
      const docRes = await client.query<{ full_name: string }>(
        `SELECT full_name FROM public.doctor_profiles WHERE user_id = $1 LIMIT 1`,
        [params.doctorUserId],
      );

      await client.query(
        `
        UPDATE public.patient_write_consent_otps
        SET status = 'revoked'
        WHERE patient_id = $1 AND clinic_id = $2 AND doctor_user_id = $3 AND status = 'pending'
        `,
        [params.patientId, params.clinicId, params.doctorUserId],
      );

      const otpCode = String(randomInt(100000, 999999));
      const otpHash = hashOtp(otpCode);
      const ins = await client.query<{ id: string; expires_at: Date | string }>(
        `
        INSERT INTO public.patient_write_consent_otps (
          patient_id, clinic_id, doctor_user_id, otp_code_preview, otp_hash,
          purpose, status, expires_at
        ) VALUES ($1, $2, $3, $4, $5, $6, 'pending', now() + interval '10 minutes')
        RETURNING id, expires_at
        `,
        [params.patientId, params.clinicId, params.doctorUserId, otpCode, otpHash, params.purpose],
      );
      const row = ins.rows[0]!;
      const docName = docRes.rows[0]?.full_name ?? "Doctor";
      const clinicName = clinicRes.rows[0]?.name ?? "Clinic";

      await client.query(
        `
        INSERT INTO public.user_notifications (
          recipient_user_id, category, title, message, reference_type, reference_id
        ) VALUES ($1, 'consent_otp', $2, $3, 'patient_write_consent_otp', $4)
        `,
        [
          patient.user_id,
          "Consultation Edit OTP Requested",
          `Dr. ${docName} at ${clinicName} requested consent to add to your health record. Share your in-portal OTP only if you approve.`,
          row.id,
        ],
      );

      await this.insertAudit(client, {
        contour: "tenant_staff",
        actorUserId: params.doctorUserId,
        clinicId: params.clinicId,
        patientId: params.patientId,
        action: "doctor.write_consent_otp.request",
        resourceType: "patient_write_consent_otp",
        resourceId: row.id,
        outcome: "success",
        requestId: params.requestId,
        clientIp: params.clientIp,
        metadata: { purpose: params.purpose },
      });

      await client.query("COMMIT");
      return {
        otp_request_id: row.id,
        patient_id: params.patientId,
        clinic_id: params.clinicId,
        purpose: params.purpose,
        status: "pending",
        expires_at: toIso(row.expires_at),
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async listPatientPendingOtps(userId: string): Promise<PatientConsentOtpPatientDTO[]> {
    const pool = await this.getPool();
    const res = await pool.query(
      `
      SELECT o.id, o.clinic_id, c.name AS clinic_name, o.doctor_user_id,
             dp.full_name AS doctor_name, o.otp_code_preview, o.purpose,
             CASE
               WHEN o.status = 'pending' AND o.expires_at <= now() THEN 'expired'
               ELSE o.status
             END AS status,
             o.expires_at, o.verified_at, o.session_expires_at, o.created_at
      FROM public.patient_write_consent_otps o
      JOIN public.patients p ON p.id = o.patient_id
      JOIN public.clinics c ON c.id = o.clinic_id
      JOIN public.doctor_profiles dp ON dp.user_id = o.doctor_user_id
      WHERE p.user_id = $1
      ORDER BY o.created_at DESC
      LIMIT 25
      `,
      [userId],
    );
    return res.rows.map((r) => ({
      id: r.id,
      clinic_id: r.clinic_id,
      clinic_name: r.clinic_name,
      doctor_user_id: r.doctor_user_id,
      doctor_name: r.doctor_name,
      otp_code_preview: r.status === "pending" ? r.otp_code_preview : "******",
      purpose: r.purpose,
      status: r.status,
      expires_at: toIso(r.expires_at),
      verified_at: r.verified_at ? toIso(r.verified_at) : null,
      session_expires_at: r.session_expires_at ? toIso(r.session_expires_at) : null,
      created_at: toIso(r.created_at),
    }));
  }

  async verifyWriteConsentOtp(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
    otpCode: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<{ verified: true; session_expires_at: string }> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const res = await client.query<{
        id: string;
        otp_hash: string;
        attempts: number;
        expires_at: Date | string;
      }>(
        `
        SELECT id, otp_hash, attempts, expires_at
        FROM public.patient_write_consent_otps
        WHERE patient_id = $1 AND clinic_id = $2 AND doctor_user_id = $3 AND status = 'pending'
        ORDER BY created_at DESC
        LIMIT 1
        FOR UPDATE
        `,
        [params.patientId, params.clinicId, params.doctorUserId],
      );
      const otpRow = res.rows[0];
      if (!otpRow || new Date(otpRow.expires_at).getTime() <= Date.now()) {
        if (otpRow) {
          await client.query(
            `UPDATE public.patient_write_consent_otps SET status = 'expired' WHERE id = $1`,
            [otpRow.id],
          );
          await client.query("COMMIT");
        } else {
          await client.query("ROLLBACK");
        }
        throw new ConsentFamilyPortalError(
          422,
          "WRITE_CONSENT_OTP_EXPIRED",
          "Consent OTP expired or missing",
          "Request a fresh write-consent OTP from the patient.",
        );
      }

      if (otpRow.attempts >= 5 || !verifyOtpHash(params.otpCode, otpRow.otp_hash)) {
        const nextAttempts = otpRow.attempts + 1;
        await client.query(
          `
          UPDATE public.patient_write_consent_otps
          SET attempts = $1,
              status = CASE WHEN $1 >= 5 THEN 'revoked' ELSE 'pending' END
          WHERE id = $2
          `,
          [nextAttempts, otpRow.id],
        );
        await this.insertAudit(client, {
          contour: "tenant_staff",
          actorUserId: params.doctorUserId,
          clinicId: params.clinicId,
          patientId: params.patientId,
          action: "doctor.write_consent_otp.verify",
          resourceType: "patient_write_consent_otp",
          resourceId: otpRow.id,
          outcome: "denied",
          requestId: params.requestId,
          clientIp: params.clientIp,
        });
        await client.query("COMMIT");
        throw new ConsentFamilyPortalError(
          403,
          "INVALID_WRITE_CONSENT_OTP",
          "Invalid consultation consent OTP",
          "The consultation consent OTP did not match.",
        );
      }

      const upd = await client.query<{ session_expires_at: Date | string }>(
        `
        UPDATE public.patient_write_consent_otps
        SET status = 'verified', verified_at = now(), session_expires_at = now() + interval '2 hours'
        WHERE id = $1
        RETURNING session_expires_at
        `,
        [otpRow.id],
      );
      await this.insertAudit(client, {
        contour: "tenant_staff",
        actorUserId: params.doctorUserId,
        clinicId: params.clinicId,
        patientId: params.patientId,
        action: "doctor.write_consent_otp.verify",
        resourceType: "patient_write_consent_otp",
        resourceId: otpRow.id,
        outcome: "success",
        requestId: params.requestId,
        clientIp: params.clientIp,
      });
      await client.query("COMMIT");
      return {
        verified: true,
        session_expires_at: toIso(upd.rows[0]!.session_expires_at),
      };
    } catch (err) {
      if (!(err instanceof ConsentFamilyPortalError)) {
        await client.query("ROLLBACK").catch(() => undefined);
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async hasActiveWriteConsentSession(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
  }): Promise<boolean> {
    const pool = await this.getPool();
    const res = await pool.query<{ ok: number }>(
      `
      SELECT 1 AS ok
      FROM public.patient_write_consent_otps
      WHERE patient_id = $1 AND clinic_id = $2 AND doctor_user_id = $3
        AND status = 'verified' AND session_expires_at > now()
      UNION ALL
      SELECT 1 AS ok
      FROM public.emergency_override_logs
      WHERE patient_id = $1 AND clinic_id = $2 AND doctor_user_id = $3
        AND session_expires_at > now()
      LIMIT 1
      `,
      [params.patientId, params.clinicId, params.doctorUserId],
    );
    return res.rows.length > 0;
  }

  async createEmergencyOverride(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
    clinicalUrgency: EmergencyUrgency;
    overrideReason: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<EmergencyOverrideLogDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const patRes = await client.query<{ id: string; user_id: string }>(
        `SELECT id, user_id FROM public.patients WHERE id = $1 LIMIT 1`,
        [params.patientId],
      );
      const patient = patRes.rows[0];
      if (!patient) {
        throw new ConsentFamilyPortalError(
          404,
          "PATIENT_NOT_FOUND",
          "Patient not found",
          "Patient not found.",
        );
      }
      const clinicRes = await client.query<{ name: string }>(
        `SELECT name FROM public.clinics WHERE id = $1 LIMIT 1`,
        [params.clinicId],
      );
      const docRes = await client.query<{ full_name: string }>(
        `SELECT full_name FROM public.doctor_profiles WHERE user_id = $1 LIMIT 1`,
        [params.doctorUserId],
      );
      const clinicName = clinicRes.rows[0]?.name ?? "Clinic";
      const docName = docRes.rows[0]?.full_name ?? "Doctor";

      const ins = await client.query(
        `
        INSERT INTO public.emergency_override_logs (
          patient_id, clinic_id, doctor_user_id, clinical_urgency, override_reason, session_expires_at
        ) VALUES ($1, $2, $3, $4, $5, now() + interval '4 hours')
        RETURNING id, patient_id, clinic_id, doctor_user_id, clinical_urgency, override_reason, session_expires_at, created_at
        `,
        [
          params.patientId,
          params.clinicId,
          params.doctorUserId,
          params.clinicalUrgency,
          params.overrideReason,
        ],
      );
      const row = ins.rows[0]!;

      await this.insertAudit(client, {
        contour: "break_glass",
        actorUserId: params.doctorUserId,
        clinicId: params.clinicId,
        patientId: params.patientId,
        action: "doctor.emergency_override",
        resourceType: "emergency_override_log",
        resourceId: row.id,
        outcome: "success",
        requestId: params.requestId,
        clientIp: params.clientIp,
        metadata: { clinical_urgency: params.clinicalUrgency },
      });

      await client.query(
        `
        INSERT INTO public.security_events (
          event_type, severity, actor_user_id, clinic_id, client_ip, request_id, details_json
        ) VALUES ('emergency_override_invoked', 'high', $1, $2, $3, $4, $5::jsonb)
        `,
        [
          params.doctorUserId,
          params.clinicId,
          params.clientIp,
          params.requestId,
          JSON.stringify(
            sanitizeAuditMetadata({
              override_id: row.id,
              clinical_urgency: params.clinicalUrgency,
            }),
          ),
        ],
      );

      await client.query(
        `
        INSERT INTO public.user_notifications (
          recipient_user_id, category, title, message, reference_type, reference_id
        ) VALUES ($1, 'emergency_override', $2, $3, 'emergency_override_log', $4)
        `,
        [
          patient.user_id,
          "Emergency Access Override Recorded",
          `Dr. ${docName} at ${clinicName} activated emergency treatment access (${params.clinicalUrgency}).`,
          row.id,
        ],
      );

      await client.query("COMMIT");
      return {
        id: row.id,
        patient_id: row.patient_id,
        clinic_id: row.clinic_id,
        clinic_name: clinicName,
        doctor_user_id: row.doctor_user_id,
        doctor_name: docName,
        clinical_urgency: row.clinical_urgency,
        override_reason: row.override_reason,
        session_expires_at: toIso(row.session_expires_at),
        created_at: toIso(row.created_at),
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async listEmergencyOverridesForPatient(userId: string): Promise<EmergencyOverrideLogDTO[]> {
    const pool = await this.getPool();
    const res = await pool.query(
      `
      SELECT e.id, e.patient_id, e.clinic_id, c.name AS clinic_name,
             e.doctor_user_id, dp.full_name AS doctor_name,
             e.clinical_urgency, e.override_reason, e.session_expires_at, e.created_at
      FROM public.emergency_override_logs e
      JOIN public.patients p ON p.id = e.patient_id
      JOIN public.clinics c ON c.id = e.clinic_id
      JOIN public.doctor_profiles dp ON dp.user_id = e.doctor_user_id
      WHERE p.user_id = $1
      ORDER BY e.created_at DESC
      `,
      [userId],
    );
    return res.rows.map((r) => ({
      id: r.id,
      patient_id: r.patient_id,
      clinic_id: r.clinic_id,
      clinic_name: r.clinic_name,
      doctor_user_id: r.doctor_user_id,
      doctor_name: r.doctor_name,
      clinical_urgency: r.clinical_urgency,
      override_reason: r.override_reason,
      session_expires_at: toIso(r.session_expires_at),
      created_at: toIso(r.created_at),
    }));
  }

  async listNotifications(userId: string): Promise<UserNotificationDTO[]> {
    const pool = await this.getPool();
    const res = await pool.query(
      `
      SELECT id, recipient_user_id, category, title, message,
             reference_type, reference_id, is_read, read_at, created_at
      FROM public.user_notifications
      WHERE recipient_user_id = $1
      ORDER BY created_at DESC
      LIMIT 50
      `,
      [userId],
    );
    return res.rows.map((r) => ({
      id: r.id,
      recipient_user_id: r.recipient_user_id,
      category: r.category,
      title: r.title,
      message: r.message,
      reference_type: r.reference_type ?? null,
      reference_id: r.reference_id ?? null,
      is_read: Boolean(r.is_read),
      read_at: r.read_at ? toIso(r.read_at) : null,
      created_at: toIso(r.created_at),
    }));
  }

  async markNotificationRead(params: {
    userId: string;
    notificationId: string;
  }): Promise<UserNotificationDTO> {
    const pool = await this.getPool();
    const res = await pool.query(
      `
      UPDATE public.user_notifications
      SET is_read = true, read_at = COALESCE(read_at, now())
      WHERE id = $1 AND recipient_user_id = $2
      RETURNING id, recipient_user_id, category, title, message,
                reference_type, reference_id, is_read, read_at, created_at
      `,
      [params.notificationId, params.userId],
    );
    const r = res.rows[0];
    if (!r) {
      throw new ConsentFamilyPortalError(
        404,
        "NOTIFICATION_NOT_FOUND",
        "Notification not found",
        "Notification not found.",
      );
    }
    return {
      id: r.id,
      recipient_user_id: r.recipient_user_id,
      category: r.category,
      title: r.title,
      message: r.message,
      reference_type: r.reference_type ?? null,
      reference_id: r.reference_id ?? null,
      is_read: Boolean(r.is_read),
      read_at: r.read_at ? toIso(r.read_at) : null,
      created_at: toIso(r.created_at),
    };
  }
}
