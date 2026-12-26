/**
 * PostgreSQL 17 Patient & Audit Repository using `@aws-amplifygen3/db-js` (`pg.Pool`).
 *
 * Security invariants:
 * - Parameterized SQL ONLY (`$1`, `$2`, ...); zero string interpolation in queries.
 * - `patients`, `patient_consents`, and immutable `audit_logs` are written atomically.
 * - `audit_logs.metadata_json` is sanitized via `sanitizeAuditMetadata()` (zero PHI/PII).
 */

import { createDatabaseConnector } from "@aws-amplifygen3/db-js";
import pg from "pg";

import { decryptSensitiveField, encryptSensitiveField } from "./fieldCrypto.js";
import { generateNammaArogyaPatientId } from "./patientId.js";
import { sanitizeAuditMetadata } from "./schemas.js";

const EMERGENCY_PHONE_PURPOSE = "patient:emergency_phone";
const ALLERGIES_SUMMARY_PURPOSE = "patient:allergies_summary";

const MAX_PATIENT_ID_RETRIES = 5;

export interface PatientConsentSummary {
  readonly consent_type: string;
  readonly consent_version: string;
  readonly accepted: boolean;
  readonly accepted_at: string;
}

export interface PatientProfileDTO {
  readonly patient_id: string;
  readonly user_id: string;
  readonly namma_arogya_id: string;
  readonly full_name: string;
  readonly email: string;
  readonly contact_number: string;
  readonly permanent_address: string;
  readonly preferred_locale: "en" | "kn";
  readonly blood_group: string | null;
  readonly emergency_contact_name: string | null;
  readonly emergency_contact_phone: string | null;
  readonly known_allergies_summary: string | null;
  readonly status: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly clinical_records_read_only: true;
  readonly consents: PatientConsentSummary[];
}

export interface CreatePatientParams {
  readonly userId: string;
  readonly email: string;
  readonly fullName: string;
  readonly contactNumber: string;
  readonly permanentAddress: string;
  readonly preferredLocale: "en" | "kn";
  readonly consentVersion: string;
  readonly requestId: string;
  readonly clientIp: string | null;
  readonly idGenerator?: () => string;
}

export interface UpdatePatientParams {
  readonly userId: string;
  readonly email: string;
  readonly fullName?: string;
  readonly contactNumber?: string;
  readonly permanentAddress?: string;
  readonly preferredLocale?: "en" | "kn";
  readonly bloodGroup?: string | null;
  readonly emergencyContactName?: string | null;
  readonly emergencyContactPhone?: string | null;
  readonly knownAllergiesSummary?: string | null;
  readonly requestId: string;
  readonly clientIp: string | null;
}

export class DuplicatePatientError extends Error {
  constructor(message = "Patient account already exists.") {
    super(message);
    this.name = "DuplicatePatientError";
  }
}

export class PatientIdAllocationError extends Error {
  constructor(message = "Unable to allocate unique Namma Arogya Patient ID.") {
    super(message);
    this.name = "PatientIdAllocationError";
  }
}

export interface PatientRepository {
  createRegisteredPatient(params: CreatePatientParams): Promise<PatientProfileDTO>;
  getPatientProfile(params: {
    userId: string;
    email: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<PatientProfileDTO | null>;
  updatePatientProfile(params: UpdatePatientParams): Promise<PatientProfileDTO | null>;
  checkReady(): Promise<boolean>;
}

interface PatientDbRow {
  id: string;
  user_id: string;
  namma_arogya_id: string;
  full_name: string;
  contact_number: string;
  permanent_address: string;
  preferred_locale: string;
  blood_group: string | null;
  emergency_contact_name: string | null;
  emergency_contact_phone: string | null;
  known_allergies_summary: string | null;
  status: string;
  created_at: Date | string;
  updated_at: Date | string;
}

interface ConsentDbRow {
  consent_type: string;
  consent_version: string;
  accepted: boolean;
  accepted_at: Date | string;
}

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

function mapProfile(
  row: PatientDbRow,
  email: string,
  consents: readonly ConsentDbRow[],
): PatientProfileDTO {
  return {
    patient_id: row.id,
    user_id: row.user_id,
    namma_arogya_id: row.namma_arogya_id,
    full_name: row.full_name,
    email,
    contact_number: row.contact_number,
    permanent_address: row.permanent_address,
    preferred_locale: row.preferred_locale === "kn" ? "kn" : "en",
    blood_group: row.blood_group ?? null,
    emergency_contact_name: row.emergency_contact_name ?? null,
    emergency_contact_phone: decryptSensitiveField(
      row.emergency_contact_phone ?? null,
      EMERGENCY_PHONE_PURPOSE,
    ),
    known_allergies_summary: decryptSensitiveField(
      row.known_allergies_summary ?? null,
      ALLERGIES_SUMMARY_PURPOSE,
    ),
    status: row.status,
    created_at: toIso(row.created_at),
    updated_at: toIso(row.updated_at),
    clinical_records_read_only: true,
    consents: consents.map((c) => ({
      consent_type: c.consent_type,
      consent_version: c.consent_version,
      accepted: Boolean(c.accepted),
      accepted_at: toIso(c.accepted_at),
    })),
  };
}

let sharedPoolPromise: Promise<pg.Pool> | null = null;

/**
 * Shared lazy PostgreSQL 17 connection pool backed by Amplify Gen 3's connector,
 * configured with a 15-second query timeout guard for stateless server scaling.
 */
export function getSharedPool(): Promise<pg.Pool> {
  if (!sharedPoolPromise) {
    sharedPoolPromise = (async () => {
      const connector = createDatabaseConnector();
      const cfg = await connector.pgConfig();
      return new pg.Pool({
        ...cfg,
        statement_timeout: 15_000,
      });
    })().catch((err) => {
      sharedPoolPromise = null;
      throw err;
    });
  }
  return sharedPoolPromise;
}

export class PostgresPatientRepository implements PatientRepository {
  private getPool(): Promise<pg.Pool> {
    return getSharedPool();
  }

  private async insertAudit(
    client: pg.PoolClient,
    params: {
      contour: "auth_discovery" | "patient_portal";
      actorUserId: string;
      patientId: string;
      action: string;
      resourceType: string;
      resourceId: string;
      outcome: "success" | "denied" | "failure";
      requestId: string;
      clientIp: string | null;
      metadata?: Record<string, unknown>;
    },
  ): Promise<void> {
    const cleanMeta = sanitizeAuditMetadata(params.metadata);
    await client.query(
      `
      INSERT INTO public.audit_logs (
        request_contour, actor_user_id, patient_id, action,
        resource_type, resource_id, outcome, request_id, client_ip, metadata_json
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)
      `,
      [
        params.contour,
        params.actorUserId,
        params.patientId,
        params.action,
        params.resourceType,
        params.resourceId,
        params.outcome,
        params.requestId,
        params.clientIp,
        JSON.stringify(cleanMeta),
      ],
    );
  }

  private async loadProfileInTx(
    client: pg.PoolClient,
    userId: string,
    email: string,
  ): Promise<PatientProfileDTO | null> {
    const patRes = await client.query<PatientDbRow>(
      `
      SELECT id, user_id, namma_arogya_id, full_name, contact_number,
             permanent_address, preferred_locale, blood_group,
             emergency_contact_name, emergency_contact_phone, known_allergies_summary,
             status, created_at, updated_at
      FROM public.patients
      WHERE user_id = $1
      LIMIT 1
      `,
      [userId],
    );
    const pat = patRes.rows[0];
    if (!pat) return null;

    const consRes = await client.query<ConsentDbRow>(
      `
      SELECT consent_type, consent_version, accepted, accepted_at
      FROM public.patient_consents
      WHERE patient_id = $1
      ORDER BY accepted_at DESC
      `,
      [pat.id],
    );
    return mapProfile(pat, email, consRes.rows);
  }

  async createRegisteredPatient(params: CreatePatientParams): Promise<PatientProfileDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    const idGenerator = params.idGenerator ?? generateNammaArogyaPatientId;

    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL statement_timeout = '8000'");

      let insertedPatient: PatientDbRow | null = null;
      for (let attempt = 0; attempt < MAX_PATIENT_ID_RETRIES; attempt += 1) {
        const candidateId = idGenerator();
        await client.query("SAVEPOINT sp_patient_insert");
        try {
          const res = await client.query<PatientDbRow>(
            `
            INSERT INTO public.patients (
              user_id, namma_arogya_id, full_name, contact_number,
              permanent_address, preferred_locale, status
            ) VALUES ($1, $2, $3, $4, $5, $6, 'active')
            RETURNING id, user_id, namma_arogya_id, full_name, contact_number,
                      permanent_address, preferred_locale, blood_group,
                      emergency_contact_name, emergency_contact_phone, known_allergies_summary,
                      status, created_at, updated_at
            `,
            [
              params.userId,
              candidateId,
              params.fullName,
              params.contactNumber,
              params.permanentAddress,
              params.preferredLocale,
            ],
          );
          await client.query("RELEASE SAVEPOINT sp_patient_insert");
          insertedPatient = res.rows[0] ?? null;
          break;
        } catch (err) {
          await client.query("ROLLBACK TO SAVEPOINT sp_patient_insert");
          const pgErr = err as { code?: string; constraint?: string; message?: string };
          if (pgErr.code === "23505") {
            const detail = `${pgErr.constraint ?? ""} ${pgErr.message ?? ""}`.toLowerCase();
            if (detail.includes("namma_arogya_id")) {
              continue;
            }
            throw new DuplicatePatientError("Patient profile already exists for this account.");
          }
          throw err;
        }
      }

      if (!insertedPatient) {
        throw new PatientIdAllocationError();
      }

      const consRes = await client.query<ConsentDbRow>(
        `
        INSERT INTO public.patient_consents (
          patient_id, user_id, consent_type, consent_version, accepted, request_id
        ) VALUES ($1, $2, 'dpdp_registration', $3, true, $4)
        RETURNING consent_type, consent_version, accepted, accepted_at
        `,
        [insertedPatient.id, params.userId, params.consentVersion, params.requestId],
      );

      await this.insertAudit(client, {
        contour: "auth_discovery",
        actorUserId: params.userId,
        patientId: insertedPatient.id,
        action: "patient.register",
        resourceType: "patient",
        resourceId: insertedPatient.id,
        outcome: "success",
        requestId: params.requestId,
        clientIp: params.clientIp,
        metadata: {
          consent_type: "dpdp_registration",
          consent_version: params.consentVersion,
          preferred_locale: params.preferredLocale,
        },
      });

      await client.query("COMMIT");
      return mapProfile(insertedPatient, params.email, consRes.rows);
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async getPatientProfile(params: {
    userId: string;
    email: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<PatientProfileDTO | null> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const profile = await this.loadProfileInTx(client, params.userId, params.email);
      if (!profile) {
        await client.query("ROLLBACK");
        return null;
      }
      await this.insertAudit(client, {
        contour: "patient_portal",
        actorUserId: params.userId,
        patientId: profile.patient_id,
        action: "patient.profile.read",
        resourceType: "patient",
        resourceId: profile.patient_id,
        outcome: "success",
        requestId: params.requestId,
        clientIp: params.clientIp,
      });
      await client.query("COMMIT");
      return profile;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async updatePatientProfile(params: UpdatePatientParams): Promise<PatientProfileDTO | null> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const existing = await this.loadProfileInTx(client, params.userId, params.email);
      if (!existing) {
        await client.query("ROLLBACK");
        return null;
      }

      const updatedFields: string[] = [];
      if (params.fullName !== undefined) updatedFields.push("full_name");
      if (params.contactNumber !== undefined) updatedFields.push("contact_number");
      if (params.permanentAddress !== undefined) updatedFields.push("permanent_address");
      if (params.preferredLocale !== undefined) updatedFields.push("preferred_locale");
      if (params.bloodGroup !== undefined) updatedFields.push("blood_group");
      if (params.emergencyContactName !== undefined) updatedFields.push("emergency_contact_name");
      if (params.emergencyContactPhone !== undefined) updatedFields.push("emergency_contact_phone");
      if (params.knownAllergiesSummary !== undefined) updatedFields.push("known_allergies_summary");
      updatedFields.sort();

      await client.query(
        `
        UPDATE public.patients
        SET
          full_name = COALESCE($1, full_name),
          contact_number = COALESCE($2, contact_number),
          permanent_address = COALESCE($3, permanent_address),
          preferred_locale = COALESCE($4, preferred_locale),
          blood_group = CASE WHEN $5::boolean THEN $6 ELSE blood_group END,
          emergency_contact_name = CASE WHEN $7::boolean THEN $8 ELSE emergency_contact_name END,
          emergency_contact_phone = CASE WHEN $9::boolean THEN $10 ELSE emergency_contact_phone END,
          known_allergies_summary = CASE WHEN $11::boolean THEN $12 ELSE known_allergies_summary END,
          updated_at = now()
        WHERE id = $13 AND user_id = $14
        `,
        [
          params.fullName ?? null,
          params.contactNumber ?? null,
          params.permanentAddress ?? null,
          params.preferredLocale ?? null,
          params.bloodGroup !== undefined,
          params.bloodGroup ?? null,
          params.emergencyContactName !== undefined,
          params.emergencyContactName ?? null,
          params.emergencyContactPhone !== undefined,
          params.emergencyContactPhone !== undefined
            ? encryptSensitiveField(params.emergencyContactPhone, EMERGENCY_PHONE_PURPOSE)
            : null,
          params.knownAllergiesSummary !== undefined,
          params.knownAllergiesSummary !== undefined
            ? encryptSensitiveField(params.knownAllergiesSummary, ALLERGIES_SUMMARY_PURPOSE)
            : null,
          existing.patient_id,
          params.userId,
        ],
      );

      await this.insertAudit(client, {
        contour: "patient_portal",
        actorUserId: params.userId,
        patientId: existing.patient_id,
        action: "patient.profile.update",
        resourceType: "patient",
        resourceId: existing.patient_id,
        outcome: "success",
        requestId: params.requestId,
        clientIp: params.clientIp,
        metadata: { updated_fields: updatedFields },
      });

      const refreshed = await this.loadProfileInTx(client, params.userId, params.email);
      await client.query("COMMIT");
      return refreshed;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async checkReady(): Promise<boolean> {
    try {
      const pool = await this.getPool();
      const res = await pool.query("SELECT 1 AS ok");
      return res.rows.length === 1;
    } catch {
      return false;
    }
  }
}
