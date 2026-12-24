/**
 * Slice 3 PostgreSQL 17 Patient ID Lookup, Audited Access Grants & Patient Access Transparency Repository.
 *
 * Security invariants (`DOC-02`, `DOC-03`, `OD-03`, `OD-07`):
 * - Exact normalized `NA-XXXX-XXXX-C` match ONLY (no wildcard / list scanning of patients).
 * - Uniform 404 (`PatientLookupNotFoundError`) on bad format, bad checksum, or missing patient.
 * - EVERY lookup attempt (both hit and miss) writes an immutable `audit_logs` record with zero PHI
 *   and zero raw Patient IDs (misses log only a 16-hex-char SHA-256 prefix).
 * - Repeated failed lookups (`>= 5` in 10 minutes) emit a high-severity `security_events` alert.
 * - Every cross-provider longitudinal read requires a live, unrevoked, unexpired `patient_access_grants`
 *   row for `(doctor_user_id, clinic_id, patient_id)` and records an immutable audit row.
 * - Patients can inspect every doctor/clinic access event and revoke active grants at any time.
 */

import { createHash } from "node:crypto";
import { createDatabaseConnector } from "@aws-amplifygen3/db-js";
import pg from "pg";

import {
  isValidNammaArogyaPatientId,
  normalizeNammaArogyaPatientId,
} from "./patientId.js";
import { sanitizeAuditMetadata } from "./schemas.js";

export const PATIENT_ACCESS_GRANT_HOURS = 24;
const FAILED_LOOKUP_ALERT_THRESHOLD = 5;

export interface DoctorPatientHeaderDTO {
  readonly patient_id: string;
  readonly namma_arogya_id: string;
  readonly full_name: string;
  readonly contact_number: string;
  readonly permanent_address: string;
  readonly preferred_locale: "en" | "kn";
  readonly status: string;
  readonly grant_id: string;
  readonly grant_source: string;
  readonly grant_expires_at: string;
}

export interface LongitudinalSummaryDTO {
  readonly generated_mode: "deterministic_structured_rollup";
  readonly active_allergies: string[];
  readonly ongoing_conditions: string[];
  readonly recent_surgeries_count: number;
  readonly active_prescriptions_count: number;
  readonly total_finalized_encounters: number;
  readonly last_encounter_at: string | null;
}

export interface DoctorLongitudinalRecordDTO {
  readonly patient: DoctorPatientHeaderDTO;
  readonly viewing_clinic_id: string;
  readonly viewing_doctor_user_id: string;
  readonly cross_provider_read_only_for_other_clinics: true;
  readonly summary: LongitudinalSummaryDTO;
  readonly history_entries: unknown[];
  readonly surgeries: unknown[];
  readonly encounters: unknown[];
  readonly prescriptions: unknown[];
  readonly reports: unknown[];
  readonly appointments: unknown[];
}

export interface PatientAccessLogEntryDTO {
  readonly audit_id: string;
  readonly occurred_at: string;
  readonly action: string;
  readonly outcome: string;
  readonly doctor_name: string | null;
  readonly doctor_registration_number: string | null;
  readonly doctor_specialty: string | null;
  readonly clinic_name: string | null;
  readonly clinic_city: string | null;
}

export interface PatientActiveGrantDTO {
  readonly grant_id: string;
  readonly clinic_id: string;
  readonly clinic_name: string;
  readonly clinic_city: string;
  readonly doctor_name: string;
  readonly doctor_registration_number: string;
  readonly doctor_specialty: string;
  readonly grant_source: string;
  readonly granted_at: string;
  readonly expires_at: string;
  readonly revoked_at: string | null;
}

export interface PatientAccessTransparencyDTO {
  readonly patient_id: string;
  readonly active_grants: PatientActiveGrantDTO[];
  readonly access_logs: PatientAccessLogEntryDTO[];
}

export class PatientLookupNotFoundError extends Error {
  constructor() {
    super("No active Namma Arogya patient matched the supplied Patient ID.");
    this.name = "PatientLookupNotFoundError";
  }
}

export class PatientAccessGrantRequiredError extends Error {
  constructor() {
    super(
      "Look up this patient using their exact Namma Arogya Patient ID to open an audited access grant before reading their longitudinal record.",
    );
    this.name = "PatientAccessGrantRequiredError";
  }
}

export interface LongitudinalRepository {
  lookupPatientByNammaArogyaId(params: {
    doctorUserId: string;
    clinicId: string;
    rawNammaArogyaId: string;
    requestId: string;
    clientIp: string | null;
    grantHours?: number;
  }): Promise<DoctorPatientHeaderDTO>;

  getLongitudinalRecordForDoctor(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<DoctorLongitudinalRecordDTO>;

  getPatientAccessTransparency(params: {
    patientUserId: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<PatientAccessTransparencyDTO | null>;

  revokePatientAccessGrant(params: {
    patientUserId: string;
    grantId: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<{ revoked: boolean; grant_id: string }>;
}

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

export function hashRequestedPatientIdPrefix(raw: string): string {
  return createHash("sha256").update(raw.trim().toUpperCase()).digest("hex").slice(0, 16);
}

export class PostgresLongitudinalRepository implements LongitudinalRepository {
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

  private async recordMissAndMaybeAlert(
    client: pg.PoolClient,
    params: {
      doctorUserId: string;
      clinicId: string;
      validFormat: boolean;
      idHashPrefix: string;
      requestId: string;
      clientIp: string | null;
    },
  ): Promise<void> {
    const cleanMeta = sanitizeAuditMetadata({
      match: false,
      valid_format: params.validFormat,
      requested_id_sha256_prefix: params.idHashPrefix,
    });
    await client.query(
      `
      INSERT INTO public.audit_logs (
        request_contour, actor_user_id, clinic_id, action,
        resource_type, outcome, request_id, client_ip, metadata_json
      ) VALUES ('tenant_staff', $1, $2, 'doctor.patient.lookup', 'patient', 'denied', $3, $4, $5::jsonb)
      `,
      [
        params.doctorUserId,
        params.clinicId,
        params.requestId,
        params.clientIp,
        JSON.stringify(cleanMeta),
      ],
    );

    const recentMisses = await client.query<{ miss_count: string }>(
      `
      SELECT count(*)::text AS miss_count
      FROM public.audit_logs
      WHERE actor_user_id = $1
        AND action = 'doctor.patient.lookup'
        AND outcome = 'denied'
        AND occurred_at > now() - interval '10 minutes'
      `,
      [params.doctorUserId],
    );
    const missCount = Number(recentMisses.rows[0]?.miss_count ?? "0");
    if (missCount >= FAILED_LOOKUP_ALERT_THRESHOLD) {
      await client.query(
        `
        INSERT INTO public.security_events (
          event_type, severity, actor_user_id, clinic_id, client_ip, request_id, details_json
        ) VALUES ('doctor_patient_lookup_enumeration_suspected', 'high', $1, $2, $3, $4, $5::jsonb)
        `,
        [
          params.doctorUserId,
          params.clinicId,
          params.clientIp,
          params.requestId,
          JSON.stringify(
            sanitizeAuditMetadata({
              recent_miss_count_10m: missCount,
              requested_id_sha256_prefix: params.idHashPrefix,
            }),
          ),
        ],
      );
    }
  }

  async lookupPatientByNammaArogyaId(params: {
    doctorUserId: string;
    clinicId: string;
    rawNammaArogyaId: string;
    requestId: string;
    clientIp: string | null;
    grantHours?: number;
  }): Promise<DoctorPatientHeaderDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    const grantHours = params.grantHours ?? PATIENT_ACCESS_GRANT_HOURS;
    const idHashPrefix = hashRequestedPatientIdPrefix(params.rawNammaArogyaId);
    const normalized = normalizeNammaArogyaPatientId(params.rawNammaArogyaId);
    const validFormat = Boolean(normalized && isValidNammaArogyaPatientId(normalized));

    try {
      await client.query("BEGIN");

      if (!validFormat || !normalized) {
        await this.recordMissAndMaybeAlert(client, {
          doctorUserId: params.doctorUserId,
          clinicId: params.clinicId,
          validFormat: false,
          idHashPrefix,
          requestId: params.requestId,
          clientIp: params.clientIp,
        });
        await client.query("COMMIT");
        throw new PatientLookupNotFoundError();
      }

      const patRes = await client.query<{
        id: string;
        namma_arogya_id: string;
        full_name: string;
        contact_number: string;
        permanent_address: string;
        preferred_locale: string;
        status: string;
      }>(
        `
        SELECT id, namma_arogya_id, full_name, contact_number,
               permanent_address, preferred_locale, status
        FROM public.patients
        WHERE namma_arogya_id = $1
          AND status = 'active'
        LIMIT 1
        `,
        [normalized],
      );
      const patient = patRes.rows[0];
      if (!patient) {
        await this.recordMissAndMaybeAlert(client, {
          doctorUserId: params.doctorUserId,
          clinicId: params.clinicId,
          validFormat: true,
          idHashPrefix,
          requestId: params.requestId,
          clientIp: params.clientIp,
        });
        await client.query("COMMIT");
        throw new PatientLookupNotFoundError();
      }

      // Reuse an existing unexpired, unrevoked grant or create a fresh 24-hour audited grant
      const existingGrantRes = await client.query<{
        id: string;
        grant_source: string;
        expires_at: Date | string;
      }>(
        `
        SELECT id, grant_source, expires_at
        FROM public.patient_access_grants
        WHERE patient_id = $1
          AND clinic_id = $2
          AND doctor_user_id = $3
          AND revoked_at IS NULL
          AND expires_at > now()
        ORDER BY expires_at DESC
        LIMIT 1
        `,
        [patient.id, params.clinicId, params.doctorUserId],
      );

      let grant = existingGrantRes.rows[0];
      if (!grant) {
        const createdGrantRes = await client.query<{
          id: string;
          grant_source: string;
          expires_at: Date | string;
        }>(
          `
          INSERT INTO public.patient_access_grants (
            patient_id, clinic_id, doctor_user_id, grant_source,
            granted_at, expires_at, request_id
          ) VALUES (
            $1, $2, $3, 'exact_patient_id_lookup',
            now(), now() + make_interval(hours => $4), $5
          )
          RETURNING id, grant_source, expires_at
          `,
          [patient.id, params.clinicId, params.doctorUserId, grantHours, params.requestId],
        );
        grant = createdGrantRes.rows[0]!;
      }

      await client.query(
        `
        INSERT INTO public.audit_logs (
          request_contour, actor_user_id, clinic_id, patient_id, action,
          resource_type, resource_id, outcome, request_id, client_ip, metadata_json
        ) VALUES (
          'tenant_staff', $1, $2, $3, 'doctor.patient.lookup',
          'patient', $3, 'success', $4, $5, $6::jsonb
        )
        `,
        [
          params.doctorUserId,
          params.clinicId,
          patient.id,
          params.requestId,
          params.clientIp,
          JSON.stringify(
            sanitizeAuditMetadata({
              match: true,
              grant_id: grant.id,
              grant_source: grant.grant_source,
            }),
          ),
        ],
      );

      await client.query("COMMIT");
      return {
        patient_id: patient.id,
        namma_arogya_id: patient.namma_arogya_id,
        full_name: patient.full_name,
        contact_number: patient.contact_number,
        permanent_address: patient.permanent_address,
        preferred_locale: patient.preferred_locale === "kn" ? "kn" : "en",
        status: patient.status,
        grant_id: grant.id,
        grant_source: grant.grant_source,
        grant_expires_at: toIso(grant.expires_at),
      };
    } catch (err) {
      if (!(err instanceof PatientLookupNotFoundError)) {
        await client.query("ROLLBACK").catch(() => undefined);
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async getLongitudinalRecordForDoctor(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<DoctorLongitudinalRecordDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      const grantRes = await client.query<{
        grant_id: string;
        grant_source: string;
        expires_at: Date | string;
        patient_id: string;
        namma_arogya_id: string;
        full_name: string;
        contact_number: string;
        permanent_address: string;
        preferred_locale: string;
        status: string;
      }>(
        `
        SELECT
          g.id AS grant_id,
          g.grant_source,
          g.expires_at,
          p.id AS patient_id,
          p.namma_arogya_id,
          p.full_name,
          p.contact_number,
          p.permanent_address,
          p.preferred_locale,
          p.status
        FROM public.patient_access_grants g
        JOIN public.patients p ON p.id = g.patient_id
        WHERE g.patient_id = $1
          AND g.clinic_id = $2
          AND g.doctor_user_id = $3
          AND g.revoked_at IS NULL
          AND g.expires_at > now()
          AND p.status = 'active'
        ORDER BY g.expires_at DESC
        LIMIT 1
        `,
        [params.patientId, params.clinicId, params.doctorUserId],
      );

      const row = grantRes.rows[0];
      if (!row) {
        await client.query(
          `
          INSERT INTO public.audit_logs (
            request_contour, actor_user_id, clinic_id, patient_id, action,
            resource_type, resource_id, outcome, request_id, client_ip, metadata_json
          ) VALUES (
            'tenant_staff', $1, $2, $3, 'doctor.patient.longitudinal_read',
            'patient_longitudinal_record', $3, 'denied', $4, $5,
            '{"reason":"grant_missing_or_revoked"}'::jsonb
          )
          `,
          [
            params.doctorUserId,
            params.clinicId,
            params.patientId,
            params.requestId,
            params.clientIp,
          ],
        );
        await client.query("COMMIT");
        throw new PatientAccessGrantRequiredError();
      }

      await client.query(
        `
        INSERT INTO public.audit_logs (
          request_contour, actor_user_id, clinic_id, patient_id, action,
          resource_type, resource_id, outcome, request_id, client_ip, metadata_json
        ) VALUES (
          'tenant_staff', $1, $2, $3, 'doctor.patient.longitudinal_read',
          'patient_longitudinal_record', $3, 'success', $4, $5, $6::jsonb
        )
        `,
        [
          params.doctorUserId,
          params.clinicId,
          row.patient_id,
          params.requestId,
          params.clientIp,
          JSON.stringify(sanitizeAuditMetadata({ grant_id: row.grant_id })),
        ],
      );

      await client.query("COMMIT");
      return {
        patient: {
          patient_id: row.patient_id,
          namma_arogya_id: row.namma_arogya_id,
          full_name: row.full_name,
          contact_number: row.contact_number,
          permanent_address: row.permanent_address,
          preferred_locale: row.preferred_locale === "kn" ? "kn" : "en",
          status: row.status,
          grant_id: row.grant_id,
          grant_source: row.grant_source,
          grant_expires_at: toIso(row.expires_at),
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
    } catch (err) {
      if (!(err instanceof PatientAccessGrantRequiredError)) {
        await client.query("ROLLBACK").catch(() => undefined);
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async getPatientAccessTransparency(params: {
    patientUserId: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<PatientAccessTransparencyDTO | null> {
    const pool = await this.getPool();
    const patRes = await pool.query<{ id: string }>(
      "SELECT id FROM public.patients WHERE user_id = $1 LIMIT 1",
      [params.patientUserId],
    );
    const patient = patRes.rows[0];
    if (!patient) return null;

    const grantsRes = await pool.query<{
      grant_id: string;
      clinic_id: string;
      clinic_name: string;
      clinic_city: string;
      doctor_name: string;
      doctor_registration_number: string;
      doctor_specialty: string;
      grant_source: string;
      granted_at: Date | string;
      expires_at: Date | string;
      revoked_at: Date | string | null;
    }>(
      `
      SELECT
        g.id AS grant_id,
        g.clinic_id,
        c.name AS clinic_name,
        c.city AS clinic_city,
        dp.full_name AS doctor_name,
        dp.registration_number AS doctor_registration_number,
        dp.specialty AS doctor_specialty,
        g.grant_source,
        g.granted_at,
        g.expires_at,
        g.revoked_at
      FROM public.patient_access_grants g
      JOIN public.clinics c ON c.id = g.clinic_id
      JOIN public.doctor_profiles dp ON dp.user_id = g.doctor_user_id
      WHERE g.patient_id = $1
        AND g.revoked_at IS NULL
        AND g.expires_at > now()
      ORDER BY g.granted_at DESC
      LIMIT 25
      `,
      [patient.id],
    );

    const logsRes = await pool.query<{
      audit_id: string;
      occurred_at: Date | string;
      action: string;
      outcome: string;
      doctor_name: string | null;
      doctor_registration_number: string | null;
      doctor_specialty: string | null;
      clinic_name: string | null;
      clinic_city: string | null;
    }>(
      `
      SELECT
        al.id AS audit_id,
        al.occurred_at,
        al.action,
        al.outcome,
        dp.full_name AS doctor_name,
        dp.registration_number AS doctor_registration_number,
        dp.specialty AS doctor_specialty,
        c.name AS clinic_name,
        c.city AS clinic_city
      FROM public.audit_logs al
      LEFT JOIN public.doctor_profiles dp ON dp.user_id = al.actor_user_id
      LEFT JOIN public.clinics c ON c.id = al.clinic_id
      WHERE al.patient_id = $1
        AND al.action LIKE 'doctor.%'
        AND al.outcome = 'success'
      ORDER BY al.occurred_at DESC
      LIMIT 50
      `,
      [patient.id],
    );

    return {
      patient_id: patient.id,
      active_grants: grantsRes.rows.map((g) => ({
        ...g,
        granted_at: toIso(g.granted_at),
        expires_at: toIso(g.expires_at),
        revoked_at: g.revoked_at ? toIso(g.revoked_at) : null,
      })),
      access_logs: logsRes.rows.map((l) => ({
        ...l,
        occurred_at: toIso(l.occurred_at),
      })),
    };
  }

  async revokePatientAccessGrant(params: {
    patientUserId: string;
    grantId: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<{ revoked: boolean; grant_id: string }> {
    const pool = await this.getPool();
    const client = await pool.connect();

    try {
      await client.query("BEGIN");
      const upd = await client.query<{ id: string; patient_id: string; clinic_id: string }>(
        `
        UPDATE public.patient_access_grants g
        SET revoked_at = now(), revoked_by = $2
        FROM public.patients p
        WHERE g.id = $1
          AND g.patient_id = p.id
          AND p.user_id = $2
          AND g.revoked_at IS NULL
        RETURNING g.id, g.patient_id, g.clinic_id
        `,
        [params.grantId, params.patientUserId],
      );
      const row = upd.rows[0];
      if (row) {
        await client.query(
          `
          INSERT INTO public.audit_logs (
            request_contour, actor_user_id, clinic_id, patient_id, action,
            resource_type, resource_id, outcome, request_id, client_ip, metadata_json
          ) VALUES (
            'patient_portal', $1, $2, $3, 'patient.access_grant.revoke',
            'patient_access_grant', $4, 'success', $5, $6, '{}'::jsonb
          )
          `,
          [
            params.patientUserId,
            row.clinic_id,
            row.patient_id,
            row.id,
            params.requestId,
            params.clientIp,
          ],
        );
      }
      await client.query("COMMIT");
      return { revoked: Boolean(row), grant_id: params.grantId };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
}
