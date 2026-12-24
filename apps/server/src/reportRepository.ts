/**
 * Slice 5 PostgreSQL 17 Private Diagnostic Reports Repository (`DOC-05` / `PAT-05` / `OD-08`).
 *
 * Security invariants:
 * - 2-phase S3 upload: 120 s signed PUT URL -> server-side magic-byte & SHA-256 verification.
 * - Spoofed SVG/HTML/EXE/ZIP or MIME mismatches are immediately deleted from S3, marked `rejected`,
 *   logged as high-severity `security_events`, and rejected with RFC 7807 `422 INVALID_FILE_SIGNATURE`.
 * - Patients only see `upload_status = 'verified'` reports on finalized/amended encounters and download
 *   them via audited 60 s signed URLs forcing `Content-Disposition: attachment`.
 * - Erroneous uploads use audited soft-retraction (`retracted` + mandatory reason + `security_events`),
 *   never silent hard-deletion (blocked by PostgreSQL 17 trigger `SQLSTATE 55000`).
 */

import { randomUUID } from "node:crypto";
import { createDatabaseConnector } from "@aws-amplifygen3/db-js";
import pg from "pg";

import { ClinicalDomainError } from "./clinicalRepository.js";
import { PatientAccessGrantRequiredError } from "./longitudinalRepository.js";
import {
  MAX_REPORT_SIZE_BYTES,
  MIME_TO_EXT,
  inspectReportMagicBytes,
  sanitizeReportFilename,
  type AllowedReportMime,
} from "./magicBytes.js";
import type { ReportStorageGateway } from "./s3Storage.js";
import { sanitizeAuditMetadata } from "./schemas.js";

export interface ClinicalReportDTO {
  readonly id: string;
  readonly encounter_id: string;
  readonly patient_id: string;
  readonly authoring_clinic_id: string;
  readonly authoring_clinic_name: string;
  readonly authoring_clinic_city: string;
  readonly authoring_doctor_user_id: string;
  readonly authoring_doctor_name: string;
  readonly title: string;
  readonly report_category: "lab" | "imaging" | "dental_xray" | "discharge_summary" | "other";
  readonly original_filename: string;
  readonly declared_mime: AllowedReportMime;
  readonly verified_mime: AllowedReportMime | null;
  readonly size_bytes: number;
  readonly sha256_hex: string | null;
  readonly upload_status: "pending" | "verified" | "rejected" | "retracted";
  readonly magic_bytes_verified: boolean;
  readonly verified_at: string | null;
  readonly retracted_at: string | null;
  readonly retraction_reason: string | null;
  readonly created_at: string;
  readonly retractable_by_current_doctor: boolean;
}

export interface ReportUploadInitDTO {
  readonly report: ClinicalReportDTO;
  readonly upload_url: string;
  readonly upload_method: "PUT";
  readonly required_content_type: AllowedReportMime;
  readonly expires_in_seconds: number;
}

export interface ReportDownloadUrlDTO {
  readonly report_id: string;
  readonly filename: string;
  readonly content_type: AllowedReportMime;
  readonly download_url: string;
  readonly expires_in_seconds: number;
}

export interface ReportRepository {
  listReportsForDoctor(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
  }): Promise<ClinicalReportDTO[]>;

  listReportsForPatient(params: { patientId: string }): Promise<ClinicalReportDTO[]>;

  initiateUpload(params: {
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
  }): Promise<ReportUploadInitDTO>;

  confirmUpload(params: {
    doctorUserId: string;
    clinicId: string;
    reportId: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<ClinicalReportDTO>;

  createDoctorDownloadUrl(params: {
    doctorUserId: string;
    clinicId: string;
    reportId: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<ReportDownloadUrlDTO>;

  createPatientDownloadUrl(params: {
    patientUserId: string;
    reportId: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<ReportDownloadUrlDTO>;

  retractReport(params: {
    doctorUserId: string;
    clinicId: string;
    reportId: string;
    reason: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<ClinicalReportDTO>;
}

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

export class PostgresReportRepository implements ReportRepository {
  private poolPromise: Promise<pg.Pool> | null = null;

  constructor(private readonly storage: ReportStorageGateway) {}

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

  private async assertLiveGrant(
    client: pg.PoolClient,
    doctorUserId: string,
    clinicId: string,
    patientId: string,
  ): Promise<void> {
    const res = await client.query<{ id: string }>(
      `
      SELECT id
      FROM public.patient_access_grants
      WHERE patient_id = $1::uuid
        AND clinic_id = $2::uuid
        AND doctor_user_id = $3::text
        AND revoked_at IS NULL
        AND expires_at > now()
      LIMIT 1
      `,
      [patientId, clinicId, doctorUserId],
    );
    if (!res.rows[0]) {
      throw new PatientAccessGrantRequiredError();
    }
  }

  private async insertAudit(
    client: pg.PoolClient,
    params: {
      contour: "tenant_staff" | "patient_portal";
      actorUserId: string;
      clinicId: string | null;
      patientId: string;
      action: string;
      resourceId: string;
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
      ) VALUES ($1, $2, $3::uuid, $4::uuid, $5, 'clinical_report', $6::uuid, $7, $8, $9, $10::jsonb)
      `,
      [
        params.contour,
        params.actorUserId,
        params.clinicId,
        params.patientId,
        params.action,
        params.resourceId,
        params.outcome,
        params.requestId,
        params.clientIp,
        JSON.stringify(sanitizeAuditMetadata(params.metadata)),
      ],
    );
  }

  private async insertSecurityEvent(
    client: pg.PoolClient,
    params: {
      eventType: string;
      severity: "low" | "medium" | "high" | "critical";
      actorUserId: string;
      clinicId: string | null;
      requestId: string;
      clientIp: string | null;
      details?: Record<string, unknown>;
    },
  ): Promise<void> {
    await client.query(
      `
      INSERT INTO public.security_events (
        event_type, severity, actor_user_id, clinic_id, client_ip, request_id, details_json
      ) VALUES ($1, $2, $3, $4::uuid, $5, $6, $7::jsonb)
      `,
      [
        params.eventType,
        params.severity,
        params.actorUserId,
        params.clinicId,
        params.clientIp,
        params.requestId,
        JSON.stringify(sanitizeAuditMetadata(params.details)),
      ],
    );
  }

  private mapRow(
    r: {
      id: string;
      encounter_id: string;
      patient_id: string;
      authoring_clinic_id: string;
      authoring_clinic_name: string;
      authoring_clinic_city: string;
      authoring_doctor_user_id: string;
      authoring_doctor_name: string;
      title: string;
      report_category: "lab" | "imaging" | "dental_xray" | "discharge_summary" | "other";
      original_filename: string;
      declared_mime: AllowedReportMime;
      verified_mime: AllowedReportMime | null;
      size_bytes: number;
      sha256_hex: string | null;
      upload_status: "pending" | "verified" | "rejected" | "retracted";
      magic_bytes_verified: boolean;
      verified_at: Date | string | null;
      retracted_at: Date | string | null;
      retraction_reason: string | null;
      created_at: Date | string;
    },
    viewingClinicId?: string,
    viewingDoctorUserId?: string,
  ): ClinicalReportDTO {
    return {
      ...r,
      verified_at: r.verified_at ? toIso(r.verified_at) : null,
      retracted_at: r.retracted_at ? toIso(r.retracted_at) : null,
      created_at: toIso(r.created_at),
      retractable_by_current_doctor:
        r.upload_status === "verified" &&
        r.authoring_clinic_id === viewingClinicId &&
        r.authoring_doctor_user_id === viewingDoctorUserId,
    };
  }

  async listReportsForDoctor(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
  }): Promise<ClinicalReportDTO[]> {
    const pool = await this.getPool();
    const res = await pool.query<{
      id: string;
      encounter_id: string;
      patient_id: string;
      authoring_clinic_id: string;
      authoring_clinic_name: string;
      authoring_clinic_city: string;
      authoring_doctor_user_id: string;
      authoring_doctor_name: string;
      title: string;
      report_category: "lab" | "imaging" | "dental_xray" | "discharge_summary" | "other";
      original_filename: string;
      declared_mime: AllowedReportMime;
      verified_mime: AllowedReportMime | null;
      size_bytes: number;
      sha256_hex: string | null;
      upload_status: "pending" | "verified" | "rejected" | "retracted";
      magic_bytes_verified: boolean;
      verified_at: Date | string | null;
      retracted_at: Date | string | null;
      retraction_reason: string | null;
      created_at: Date | string;
    }>(
      `
      SELECT
        r.id, r.encounter_id, r.patient_id, r.authoring_clinic_id,
        c.name AS authoring_clinic_name, c.city AS authoring_clinic_city,
        r.authoring_doctor_user_id, dp.full_name AS authoring_doctor_name,
        r.title, r.report_category, r.original_filename, r.declared_mime,
        r.verified_mime, r.size_bytes, r.sha256_hex, r.upload_status,
        r.magic_bytes_verified, r.verified_at, r.retracted_at,
        r.retraction_reason, r.created_at
      FROM public.clinical_reports r
      JOIN public.encounters e ON e.id = r.encounter_id
      JOIN public.clinics c ON c.id = r.authoring_clinic_id
      JOIN public.doctor_profiles dp ON dp.user_id = r.authoring_doctor_user_id
      WHERE r.patient_id = $1::uuid
        AND (
          (r.upload_status = 'verified' AND e.status IN ('finalized', 'amended'))
          OR (r.authoring_clinic_id = $2::uuid AND r.authoring_doctor_user_id = $3::text AND r.upload_status IN ('verified', 'retracted', 'pending'))
        )
      ORDER BY r.created_at DESC
      LIMIT 100
      `,
      [params.patientId, params.clinicId, params.doctorUserId],
    );
    return res.rows.map((r) => this.mapRow(r, params.clinicId, params.doctorUserId));
  }

  async listReportsForPatient(params: { patientId: string }): Promise<ClinicalReportDTO[]> {
    const pool = await this.getPool();
    const res = await pool.query<{
      id: string;
      encounter_id: string;
      patient_id: string;
      authoring_clinic_id: string;
      authoring_clinic_name: string;
      authoring_clinic_city: string;
      authoring_doctor_user_id: string;
      authoring_doctor_name: string;
      title: string;
      report_category: "lab" | "imaging" | "dental_xray" | "discharge_summary" | "other";
      original_filename: string;
      declared_mime: AllowedReportMime;
      verified_mime: AllowedReportMime | null;
      size_bytes: number;
      sha256_hex: string | null;
      upload_status: "pending" | "verified" | "rejected" | "retracted";
      magic_bytes_verified: boolean;
      verified_at: Date | string | null;
      retracted_at: Date | string | null;
      retraction_reason: string | null;
      created_at: Date | string;
    }>(
      `
      SELECT
        r.id, r.encounter_id, r.patient_id, r.authoring_clinic_id,
        c.name AS authoring_clinic_name, c.city AS authoring_clinic_city,
        r.authoring_doctor_user_id, dp.full_name AS authoring_doctor_name,
        r.title, r.report_category, r.original_filename, r.declared_mime,
        r.verified_mime, r.size_bytes, r.sha256_hex, r.upload_status,
        r.magic_bytes_verified, r.verified_at, r.retracted_at,
        r.retraction_reason, r.created_at
      FROM public.clinical_reports r
      JOIN public.encounters e ON e.id = r.encounter_id
      JOIN public.clinics c ON c.id = r.authoring_clinic_id
      JOIN public.doctor_profiles dp ON dp.user_id = r.authoring_doctor_user_id
      WHERE r.patient_id = $1::uuid
        AND r.upload_status = 'verified'
        AND e.status IN ('finalized', 'amended')
      ORDER BY r.created_at DESC
      LIMIT 100
      `,
      [params.patientId],
    );
    return res.rows.map((r) => this.mapRow(r));
  }

  private async loadSingleReport(
    client: pg.PoolClient,
    reportId: string,
    viewingClinicId?: string,
    viewingDoctorUserId?: string,
  ): Promise<ClinicalReportDTO> {
    const res = await client.query<{
      id: string;
      encounter_id: string;
      patient_id: string;
      authoring_clinic_id: string;
      authoring_clinic_name: string;
      authoring_clinic_city: string;
      authoring_doctor_user_id: string;
      authoring_doctor_name: string;
      title: string;
      report_category: "lab" | "imaging" | "dental_xray" | "discharge_summary" | "other";
      original_filename: string;
      declared_mime: AllowedReportMime;
      verified_mime: AllowedReportMime | null;
      size_bytes: number;
      sha256_hex: string | null;
      upload_status: "pending" | "verified" | "rejected" | "retracted";
      magic_bytes_verified: boolean;
      verified_at: Date | string | null;
      retracted_at: Date | string | null;
      retraction_reason: string | null;
      created_at: Date | string;
    }>(
      `
      SELECT
        r.id, r.encounter_id, r.patient_id, r.authoring_clinic_id,
        c.name AS authoring_clinic_name, c.city AS authoring_clinic_city,
        r.authoring_doctor_user_id, dp.full_name AS authoring_doctor_name,
        r.title, r.report_category, r.original_filename, r.declared_mime,
        r.verified_mime, r.size_bytes, r.sha256_hex, r.upload_status,
        r.magic_bytes_verified, r.verified_at, r.retracted_at,
        r.retraction_reason, r.created_at
      FROM public.clinical_reports r
      JOIN public.clinics c ON c.id = r.authoring_clinic_id
      JOIN public.doctor_profiles dp ON dp.user_id = r.authoring_doctor_user_id
      WHERE r.id = $1::uuid
      LIMIT 1
      `,
      [reportId],
    );
    return this.mapRow(res.rows[0]!, viewingClinicId, viewingDoctorUserId);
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
    if (!this.storage.isConfigured()) {
      throw new ClinicalDomainError(
        503,
        "REPORT_STORAGE_UNAVAILABLE",
        "Report vault unavailable",
        "Private report storage is not configured for this environment.",
      );
    }

    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const encRes = await client.query<{
        id: string;
        patient_id: string;
        authoring_clinic_id: string;
        authoring_doctor_user_id: string;
      }>(
        `
        SELECT id, patient_id, authoring_clinic_id, authoring_doctor_user_id
        FROM public.encounters
        WHERE id = $1::uuid
        LIMIT 1
        `,
        [params.encounterId],
      );
      const enc = encRes.rows[0];
      if (!enc) {
        throw new ClinicalDomainError(404, "ENCOUNTER_NOT_FOUND", "Not found", "Encounter not found.");
      }
      if (
        enc.authoring_clinic_id !== params.clinicId ||
        enc.authoring_doctor_user_id !== params.doctorUserId
      ) {
        throw new ClinicalDomainError(
          403,
          "CROSS_CLINIC_EDIT_FORBIDDEN",
          "Cross-clinic upload forbidden",
          "Reports can only be attached to your own encounter in the active clinic.",
        );
      }
      await this.assertLiveGrant(client, params.doctorUserId, params.clinicId, enc.patient_id);

      const reportId = randomUUID();
      const safeFilename = sanitizeReportFilename(params.filename);
      const ext = MIME_TO_EXT[params.contentType];
      const storageKey = `reports/${enc.patient_id}/${reportId}.${ext}`;

      await client.query(
        `
        INSERT INTO public.clinical_reports (
          id, encounter_id, patient_id, authoring_clinic_id, authoring_doctor_user_id,
          title, report_category, original_filename, storage_key,
          declared_mime, size_bytes, upload_status, magic_bytes_verified
        ) VALUES (
          $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::text,
          $6::varchar, $7::varchar, $8::varchar, $9::varchar,
          $10::varchar, $11::integer, 'pending', false
        )
        `,
        [
          reportId,
          enc.id,
          enc.patient_id,
          params.clinicId,
          params.doctorUserId,
          params.title,
          params.reportCategory,
          safeFilename,
          storageKey,
          params.contentType,
          params.sizeBytes,
        ],
      );

      const signed = await this.storage.createSignedUploadUrl({
        key: storageKey,
        contentType: params.contentType,
      });

      await this.insertAudit(client, {
        contour: "tenant_staff",
        actorUserId: params.doctorUserId,
        clinicId: params.clinicId,
        patientId: enc.patient_id,
        action: "doctor.report.upload_init",
        resourceId: reportId,
        outcome: "success",
        requestId: params.requestId,
        clientIp: params.clientIp,
        metadata: {
          report_category: params.reportCategory,
          declared_mime: params.contentType,
          size_bytes: params.sizeBytes,
        },
      });

      const report = await this.loadSingleReport(
        client,
        reportId,
        params.clinicId,
        params.doctorUserId,
      );
      await client.query("COMMIT");

      return {
        report,
        upload_url: signed.url,
        upload_method: "PUT",
        required_content_type: params.contentType,
        expires_in_seconds: signed.expiresInSeconds,
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async confirmUpload(params: {
    doctorUserId: string;
    clinicId: string;
    reportId: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<ClinicalReportDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const curRes = await client.query<{
        id: string;
        patient_id: string;
        authoring_clinic_id: string;
        authoring_doctor_user_id: string;
        storage_key: string;
        declared_mime: AllowedReportMime;
        upload_status: string;
      }>(
        `
        SELECT id, patient_id, authoring_clinic_id, authoring_doctor_user_id,
               storage_key, declared_mime, upload_status
        FROM public.clinical_reports
        WHERE id = $1::uuid
        FOR UPDATE
        `,
        [params.reportId],
      );
      const cur = curRes.rows[0];
      if (!cur) {
        throw new ClinicalDomainError(404, "REPORT_NOT_FOUND", "Not found", "Report not found.");
      }
      if (
        cur.authoring_clinic_id !== params.clinicId ||
        cur.authoring_doctor_user_id !== params.doctorUserId
      ) {
        throw new ClinicalDomainError(
          403,
          "CROSS_CLINIC_EDIT_FORBIDDEN",
          "Cross-clinic confirmation forbidden",
          "Only the uploading doctor inside the authoring clinic may confirm this report.",
        );
      }
      if (cur.upload_status !== "pending") {
        throw new ClinicalDomainError(
          409,
          "REPORT_ALREADY_PROCESSED",
          "Report already processed",
          `Report upload is already in '${cur.upload_status}' state.`,
        );
      }

      const inspected = await this.storage.inspectAndHashObject({
        key: cur.storage_key,
        maxBytes: MAX_REPORT_SIZE_BYTES,
      });

      if (!inspected.exists) {
        await client.query("ROLLBACK");
        throw new ClinicalDomainError(
          400,
          "REPORT_OBJECT_NOT_UPLOADED",
          "File upload not received",
          "Upload the file to the presigned URL before confirming.",
        );
      }

      if (inspected.sizeBytes <= 0 || inspected.sizeBytes > MAX_REPORT_SIZE_BYTES) {
        await this.storage.deleteObjectBestEffort(cur.storage_key);
        await client.query(
          "UPDATE public.clinical_reports SET upload_status = 'rejected', updated_at = now() WHERE id = $1::uuid",
          [cur.id],
        );
        await this.insertAudit(client, {
          contour: "tenant_staff",
          actorUserId: params.doctorUserId,
          clinicId: params.clinicId,
          patientId: cur.patient_id,
          action: "doctor.report.confirm",
          resourceId: cur.id,
          outcome: "denied",
          requestId: params.requestId,
          clientIp: params.clientIp,
          metadata: { reason: "size_exceeded", actual_bytes: inspected.sizeBytes },
        });
        await this.insertSecurityEvent(client, {
          eventType: "report_magic_byte_spoof_rejected",
          severity: "high",
          actorUserId: params.doctorUserId,
          clinicId: params.clinicId,
          requestId: params.requestId,
          clientIp: params.clientIp,
          details: { report_id: cur.id, reason: "size_exceeded" },
        });
        await client.query("COMMIT");
        throw new ClinicalDomainError(
          422,
          "INVALID_FILE_SIZE",
          "File size limit exceeded",
          "Uploaded diagnostic report exceeds the 10 MB security ceiling and was deleted.",
        );
      }

      const magic = inspectReportMagicBytes(inspected.headerBytes, cur.declared_mime);
      if (!magic.valid || !magic.detectedMime) {
        await this.storage.deleteObjectBestEffort(cur.storage_key);
        await client.query(
          "UPDATE public.clinical_reports SET upload_status = 'rejected', updated_at = now() WHERE id = $1::uuid",
          [cur.id],
        );
        await this.insertAudit(client, {
          contour: "tenant_staff",
          actorUserId: params.doctorUserId,
          clinicId: params.clinicId,
          patientId: cur.patient_id,
          action: "doctor.report.confirm",
          resourceId: cur.id,
          outcome: "denied",
          requestId: params.requestId,
          clientIp: params.clientIp,
          metadata: { reason: "magic_byte_mismatch", declared_mime: cur.declared_mime },
        });
        await this.insertSecurityEvent(client, {
          eventType: "report_magic_byte_spoof_rejected",
          severity: "high",
          actorUserId: params.doctorUserId,
          clinicId: params.clinicId,
          requestId: params.requestId,
          clientIp: params.clientIp,
          details: {
            report_id: cur.id,
            declared_mime: cur.declared_mime,
            detected_mime: magic.detectedMime,
          },
        });
        await client.query("COMMIT");
        throw new ClinicalDomainError(
          422,
          "INVALID_FILE_SIGNATURE",
          "Invalid or disguised file rejected",
          magic.rejectionReason ?? "File magic bytes failed security verification.",
        );
      }

      await client.query(
        `
        UPDATE public.clinical_reports
        SET
          verified_mime = $1::varchar,
          size_bytes = $2::integer,
          sha256_hex = $3::varchar,
          upload_status = 'verified',
          magic_bytes_verified = true,
          verified_at = now(),
          updated_at = now()
        WHERE id = $4::uuid
        `,
        [magic.detectedMime, inspected.sizeBytes, inspected.sha256Hex, cur.id],
      );

      await this.insertAudit(client, {
        contour: "tenant_staff",
        actorUserId: params.doctorUserId,
        clinicId: params.clinicId,
        patientId: cur.patient_id,
        action: "doctor.report.confirm",
        resourceId: cur.id,
        outcome: "success",
        requestId: params.requestId,
        clientIp: params.clientIp,
        metadata: {
          verified_mime: magic.detectedMime,
          size_bytes: inspected.sizeBytes,
          sha256_prefix: inspected.sha256Hex.slice(0, 16),
        },
      });

      const verified = await this.loadSingleReport(
        client,
        cur.id,
        params.clinicId,
        params.doctorUserId,
      );
      await client.query("COMMIT");
      return verified;
    } catch (err) {
      if (!(err instanceof ClinicalDomainError && (err.code === "INVALID_FILE_SIGNATURE" || err.code === "INVALID_FILE_SIZE"))) {
        await client.query("ROLLBACK").catch(() => undefined);
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async createDoctorDownloadUrl(params: {
    doctorUserId: string;
    clinicId: string;
    reportId: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<ReportDownloadUrlDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const res = await client.query<{
        id: string;
        patient_id: string;
        authoring_clinic_id: string;
        authoring_doctor_user_id: string;
        original_filename: string;
        storage_key: string;
        verified_mime: AllowedReportMime | null;
        upload_status: string;
        encounter_status: string;
      }>(
        `
        SELECT
          r.id, r.patient_id, r.authoring_clinic_id, r.authoring_doctor_user_id,
          r.original_filename, r.storage_key, r.verified_mime, r.upload_status,
          e.status AS encounter_status
        FROM public.clinical_reports r
        JOIN public.encounters e ON e.id = r.encounter_id
        WHERE r.id = $1::uuid
        LIMIT 1
        `,
        [params.reportId],
      );
      const row = res.rows[0];
      if (!row || row.upload_status !== "verified" || !row.verified_mime) {
        throw new ClinicalDomainError(404, "REPORT_NOT_FOUND", "Not found", "Verified report not found.");
      }

      const isAuthorHere =
        row.authoring_clinic_id === params.clinicId &&
        row.authoring_doctor_user_id === params.doctorUserId;
      if (!isAuthorHere && row.encounter_status === "draft") {
        throw new ClinicalDomainError(404, "REPORT_NOT_FOUND", "Not found", "Verified report not found.");
      }

      await this.assertLiveGrant(client, params.doctorUserId, params.clinicId, row.patient_id);

      const signed = await this.storage.createSignedDownloadUrl({
        key: row.storage_key,
        filename: row.original_filename,
        contentType: row.verified_mime,
      });

      await this.insertAudit(client, {
        contour: "tenant_staff",
        actorUserId: params.doctorUserId,
        clinicId: params.clinicId,
        patientId: row.patient_id,
        action: "doctor.report.download",
        resourceId: row.id,
        outcome: "success",
        requestId: params.requestId,
        clientIp: params.clientIp,
        metadata: { verified_mime: row.verified_mime, ttl_seconds: signed.expiresInSeconds },
      });

      await client.query("COMMIT");
      return {
        report_id: row.id,
        filename: row.original_filename,
        content_type: row.verified_mime,
        download_url: signed.url,
        expires_in_seconds: signed.expiresInSeconds,
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async createPatientDownloadUrl(params: {
    patientUserId: string;
    reportId: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<ReportDownloadUrlDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const res = await client.query<{
        id: string;
        patient_id: string;
        original_filename: string;
        storage_key: string;
        verified_mime: AllowedReportMime | null;
      }>(
        `
        SELECT r.id, r.patient_id, r.original_filename, r.storage_key, r.verified_mime
        FROM public.clinical_reports r
        JOIN public.encounters e ON e.id = r.encounter_id
        JOIN public.patients p ON p.id = r.patient_id
        WHERE r.id = $1::uuid
          AND p.user_id = $2::text
          AND r.upload_status = 'verified'
          AND e.status IN ('finalized', 'amended')
        LIMIT 1
        `,
        [params.reportId, params.patientUserId],
      );
      const row = res.rows[0];
      if (!row || !row.verified_mime) {
        throw new ClinicalDomainError(404, "REPORT_NOT_FOUND", "Not found", "Verified report not found.");
      }

      const signed = await this.storage.createSignedDownloadUrl({
        key: row.storage_key,
        filename: row.original_filename,
        contentType: row.verified_mime,
      });

      await this.insertAudit(client, {
        contour: "patient_portal",
        actorUserId: params.patientUserId,
        clinicId: null,
        patientId: row.patient_id,
        action: "patient.report.download",
        resourceId: row.id,
        outcome: "success",
        requestId: params.requestId,
        clientIp: params.clientIp,
        metadata: { verified_mime: row.verified_mime, ttl_seconds: signed.expiresInSeconds },
      });

      await client.query("COMMIT");
      return {
        report_id: row.id,
        filename: row.original_filename,
        content_type: row.verified_mime,
        download_url: signed.url,
        expires_in_seconds: signed.expiresInSeconds,
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async retractReport(params: {
    doctorUserId: string;
    clinicId: string;
    reportId: string;
    reason: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<ClinicalReportDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const curRes = await client.query<{
        id: string;
        patient_id: string;
        authoring_clinic_id: string;
        authoring_doctor_user_id: string;
        upload_status: string;
      }>(
        `
        SELECT id, patient_id, authoring_clinic_id, authoring_doctor_user_id, upload_status
        FROM public.clinical_reports
        WHERE id = $1::uuid
        FOR UPDATE
        `,
        [params.reportId],
      );
      const cur = curRes.rows[0];
      if (!cur) {
        throw new ClinicalDomainError(404, "REPORT_NOT_FOUND", "Not found", "Report not found.");
      }
      if (
        cur.authoring_clinic_id !== params.clinicId ||
        cur.authoring_doctor_user_id !== params.doctorUserId
      ) {
        throw new ClinicalDomainError(
          403,
          "CROSS_CLINIC_EDIT_FORBIDDEN",
          "Cross-clinic retraction forbidden",
          "Only the original uploading doctor in the authoring clinic may retract a report.",
        );
      }
      if (cur.upload_status !== "verified") {
        throw new ClinicalDomainError(
          409,
          "REPORT_NOT_RETRACTABLE",
          "Report cannot be retracted",
          `Only verified reports can be soft-retracted (current status: ${cur.upload_status}).`,
        );
      }

      await client.query(
        `
        UPDATE public.clinical_reports
        SET
          upload_status = 'retracted',
          retracted_at = now(),
          retracted_by = $1::text,
          retraction_reason = $2::varchar,
          updated_at = now()
        WHERE id = $3::uuid
        `,
        [params.doctorUserId, params.reason, cur.id],
      );

      await this.insertAudit(client, {
        contour: "tenant_staff",
        actorUserId: params.doctorUserId,
        clinicId: params.clinicId,
        patientId: cur.patient_id,
        action: "doctor.report.retract",
        resourceId: cur.id,
        outcome: "success",
        requestId: params.requestId,
        clientIp: params.clientIp,
        metadata: { action_type: "soft_retract" },
      });
      await this.insertSecurityEvent(client, {
        eventType: "clinical_report_retracted",
        severity: "medium",
        actorUserId: params.doctorUserId,
        clinicId: params.clinicId,
        requestId: params.requestId,
        clientIp: params.clientIp,
        details: { report_id: cur.id },
      });

      const retracted = await this.loadSingleReport(
        client,
        cur.id,
        params.clinicId,
        params.doctorUserId,
      );
      await client.query("COMMIT");
      return retracted;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
}
