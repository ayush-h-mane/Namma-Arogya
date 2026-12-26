/**
 * Track C (Module 3) — Chemist / Pharmacy Portal Repository.
 *
 * Privacy & security invariants:
 * - Pharmacists must hold a verified `staff_profiles` row (`staff_role = 'pharmacist'`) and an
 *   active `pharmacist` membership in `public.clinic_memberships`.
 * - Patient lookup returns ONLY minimal patient identification (`patient_id`, `namma_arogya_id`,
 *   `full_name`) and finalized/amended prescriptions + their dispense history.
 * - ZERO access to diagnoses, chief complaints, examinations, private clinical notes, medical/dental
 *   history, surgeries, diagnostic reports, appointments, phone numbers, email, or permanent address.
 * - Dispense logs are append-only (enforced immutable by PG17 trigger `SQLSTATE 55000`).
 * - Every lookup and dispense event writes an immutable zero-PHI `audit_logs` row.
 */

import { randomBytes } from "node:crypto";
import { createDatabaseConnector } from "@aws-amplifygen3/db-js";
import pg from "pg";

import { isValidNammaArogyaPatientId, normalizeNammaArogyaPatientId } from "./patientId.js";
import { sanitizeAuditMetadata } from "./schemas.js";

export type DispenseStatus = "dispensed" | "partially_dispensed";

export interface PharmacistProfileDTO {
  readonly user_id: string;
  readonly full_name: string;
  readonly staff_role: "pharmacist";
  readonly license_number: string | null;
  readonly verification_status: string;
  readonly contact_phone?: string;
  readonly store_or_lab_address?: string;
  readonly gstin_number?: string | null;
  readonly is_external?: boolean;
}

export interface PharmacistClinicMembershipDTO {
  readonly membership_id: string;
  readonly clinic_id: string;
  readonly clinic_name: string;
  readonly clinic_slug: string;
  readonly city: string;
  readonly address_line?: string;
  readonly license_number?: string | null;
  readonly gstin_number?: string | null;
  readonly is_external_facility?: boolean;
}

export interface PrescriptionDispenseLogDTO {
  readonly id: string;
  readonly clinic_id: string;
  readonly clinic_name: string;
  readonly prescription_id: string;
  readonly patient_id: string;
  readonly patient_name: string;
  readonly patient_namma_arogya_id: string;
  readonly dispensed_by_user_id: string;
  readonly dispensed_by_name: string;
  readonly dispense_status: DispenseStatus;
  readonly dispensed_items_summary: string;
  readonly batch_reference: string;
  readonly pharmacist_notes: string;
  readonly dispensed_at: string;
}

export interface PharmacyPrescriptionItemDTO {
  readonly id: string;
  readonly medicine_name: string;
  readonly dosage: string;
  readonly frequency: string;
  readonly duration: string;
  readonly instructions: string;
  readonly sort_order: number;
}

export interface PharmacyPrescriptionDTO {
  readonly id: string;
  readonly status: "finalized" | "amended";
  readonly issued_at: string;
  readonly authoring_clinic_name: string;
  readonly authoring_clinic_city: string;
  readonly authoring_doctor_name: string;
  readonly authoring_doctor_specialty: string;
  readonly notes: string;
  readonly items: PharmacyPrescriptionItemDTO[];
  readonly dispense_logs: PrescriptionDispenseLogDTO[];
}

export interface PharmacyPatientLookupDTO {
  readonly patient: {
    readonly patient_id: string;
    readonly namma_arogya_id: string;
    readonly full_name: string;
  };
  readonly prescriptions: PharmacyPrescriptionDTO[];
}

export interface PharmacyWorkspaceDTO {
  readonly pharmacist: PharmacistProfileDTO;
  readonly clinics: PharmacistClinicMembershipDTO[];
  readonly recent_dispenses: PrescriptionDispenseLogDTO[];
}

export class PharmacyPortalError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly title: string,
    message: string,
  ) {
    super(message);
    this.name = "PharmacyPortalError";
  }
}

export interface PharmacyRepository {
  getPharmacistContext(userId: string): Promise<{
    profile: PharmacistProfileDTO | null;
    clinics: PharmacistClinicMembershipDTO[];
  }>;

  registerStandaloneChemist(params: {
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
  }): Promise<{
    pharmacist: PharmacistProfileDTO;
    store: PharmacistClinicMembershipDTO;
  }>;

  getPharmacyWorkspace(userId: string, clinicId?: string): Promise<PharmacyWorkspaceDTO>;

  lookupPatientPrescriptions(params: {
    pharmacistUserId: string;
    clinicId: string;
    nammaArogyaId: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<PharmacyPatientLookupDTO>;

  recordPrescriptionDispense(params: {
    pharmacistUserId: string;
    clinicId: string;
    prescriptionId: string;
    dispenseStatus: DispenseStatus;
    dispensedItemsSummary: string;
    batchReference: string;
    pharmacistNotes: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<PrescriptionDispenseLogDTO>;

  listDispenseLogsForPatient(patientId: string): Promise<PrescriptionDispenseLogDTO[]>;
}

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

function slugifyPharmacyStore(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 56);
  const suffix = randomBytes(2).toString("hex");
  return `${base || "pharmacy"}-${suffix}`;
}

function generatePharmacyCode(city: string): string {
  const prefix = city
    .toUpperCase()
    .replace(/[^A-Z]/g, "")
    .slice(0, 3)
    .padEnd(3, "X");
  return `NA-${prefix}-${randomBytes(2).toString("hex").toUpperCase()}`;
}

export class PostgresPharmacyRepository implements PharmacyRepository {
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

  async getPharmacistContext(userId: string): Promise<{
    profile: PharmacistProfileDTO | null;
    clinics: PharmacistClinicMembershipDTO[];
  }> {
    const pool = await this.getPool();
    const profRes = await pool.query<PharmacistProfileDTO>(
      `select user_id, full_name, staff_role, license_number, verification_status,
              contact_phone, store_or_lab_address, gstin_number, is_external
       from public.staff_profiles
       where user_id = $1 and staff_role = 'pharmacist'
       limit 1`,
      [userId],
    );
    const profile = profRes.rows[0] ?? null;
    if (!profile) return { profile: null, clinics: [] };

    const clinRes = await pool.query<PharmacistClinicMembershipDTO>(
      `select
         cm.id as membership_id,
         c.id as clinic_id,
         c.name as clinic_name,
         c.slug as clinic_slug,
         c.city,
         c.address_line,
         c.license_number,
         c.gstin_number,
         c.is_external_facility
       from public.clinic_memberships cm
       join public.clinics c on c.id = cm.clinic_id and c.status = 'active'
       where cm.user_id = $1 and cm.role_code = 'pharmacist' and cm.status = 'active'
       order by c.name asc`,
      [userId],
    );
    return { profile, clinics: clinRes.rows };
  }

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
  }): Promise<{
    pharmacist: PharmacistProfileDTO;
    store: PharmacistClinicMembershipDTO;
  }> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("begin");

      const dupLic = await client.query<{ id: string }>(
        `select id from public.clinics where lower(license_number) = lower($1) limit 1`,
        [params.licenseNumber],
      );
      if (dupLic.rows.length > 0) {
        throw new PharmacyPortalError(
          409,
          "LICENSE_ALREADY_REGISTERED",
          "License already registered",
          "A pharmacy or healthcare facility with this license number is already registered on Namma Arogya.",
        );
      }

      const dupGstin = await client.query<{ id: string }>(
        `select id from public.clinics where upper(gstin_number) = upper($1) limit 1`,
        [params.gstinNumber],
      );
      if (dupGstin.rows.length > 0) {
        throw new PharmacyPortalError(
          409,
          "GSTIN_ALREADY_REGISTERED",
          "GSTIN already registered",
          "A pharmacy store with this GSTIN number is already registered on Namma Arogya.",
        );
      }

      const slug = slugifyPharmacyStore(params.storeName);
      const clinicCode = generatePharmacyCode(params.city);

      const storeRes = await client.query<{
        id: string;
        name: string;
        slug: string;
        city: string;
        address_line: string;
        license_number: string;
        gstin_number: string;
        is_external_facility: boolean;
      }>(
        `insert into public.clinics
           (slug, clinic_code, name, facility_type, license_number, gstin_number,
            is_external_facility, city, state, address_line, contact_phone, status)
         values ($1, $2, $3, 'pharmacy', $4, upper($5), true, $6, $7, $8, $9, 'active')
         returning id, name, slug, city, address_line, license_number, gstin_number, is_external_facility`,
        [
          slug,
          clinicCode,
          params.storeName,
          params.licenseNumber,
          params.gstinNumber,
          params.city,
          params.state,
          params.storeAddress,
          params.contactPhone,
        ],
      );
      const clinic = storeRes.rows[0]!;

      const profRes = await client.query<PharmacistProfileDTO>(
        `insert into public.staff_profiles
           (user_id, full_name, staff_role, license_number, verification_status,
            contact_phone, store_or_lab_address, gstin_number, is_external)
         values ($1, $2, 'pharmacist', $3, 'verified', $4, $5, upper($6), true)
         returning user_id, full_name, staff_role, license_number, verification_status,
                   contact_phone, store_or_lab_address, gstin_number, is_external`,
        [
          params.userId,
          params.fullName,
          params.licenseNumber,
          params.contactPhone,
          params.storeAddress,
          params.gstinNumber,
        ],
      );
      const pharmacist = profRes.rows[0]!;

      const memRes = await client.query<{ id: string }>(
        `insert into public.clinic_memberships (clinic_id, user_id, role_code, status)
         values ($1::uuid, $2, 'pharmacist', 'active')
         returning id`,
        [clinic.id, params.userId],
      );

      await client.query(
        `insert into public.audit_logs
           (request_contour, actor_user_id, clinic_id, action, resource_type, resource_id, outcome, request_id, client_ip, metadata_json)
         values ('tenant_staff', $1, $2::uuid, 'pharmacy.chemist.register', 'clinic', $2::uuid, 'success', $3, $4, $5::jsonb)`,
        [
          params.userId,
          clinic.id,
          params.requestId,
          params.clientIp,
          JSON.stringify(sanitizeAuditMetadata({ facility_type: "pharmacy", external: true })),
        ],
      );

      await client.query("commit");
      return {
        pharmacist,
        store: {
          membership_id: memRes.rows[0]!.id,
          clinic_id: clinic.id,
          clinic_name: clinic.name,
          clinic_slug: clinic.slug,
          city: clinic.city,
          address_line: clinic.address_line,
          license_number: clinic.license_number,
          gstin_number: clinic.gstin_number,
          is_external_facility: clinic.is_external_facility,
        },
      };
    } catch (err) {
      await client.query("rollback").catch(() => undefined);
      const pgCode =
        typeof err === "object" && err !== null && "code" in err
          ? String((err as { code?: unknown }).code)
          : "";
      if (pgCode === "23505") {
        throw new PharmacyPortalError(
          409,
          "CHEMIST_ALREADY_REGISTERED",
          "License or GSTIN conflict",
          "A chemist store with this license number or GSTIN is already registered.",
        );
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async getPharmacyWorkspace(userId: string, clinicId?: string): Promise<PharmacyWorkspaceDTO> {
    const ctx = await this.getPharmacistContext(userId);
    if (!ctx.profile || ctx.profile.verification_status !== "verified" || ctx.clinics.length === 0) {
      throw new PharmacyPortalError(
        403,
        "PHARMACIST_ACCOUNT_REQUIRED",
        "Verified clinic pharmacist required",
        "An active pharmacist assignment is required to access the Pharmacy Portal.",
      );
    }
    const allowedIds = ctx.clinics.map((c) => c.clinic_id);
    const scopedClinicIds = clinicId
      ? allowedIds.includes(clinicId)
        ? [clinicId]
        : (() => {
            throw new PharmacyPortalError(
              403,
              "CLINIC_ACCESS_DENIED",
              "Clinic access denied",
              "You are not assigned as an active pharmacist at that facility.",
            );
          })()
      : allowedIds;

    const pool = await this.getPool();
    const res = await pool.query<{
      id: string;
      clinic_id: string;
      clinic_name: string;
      prescription_id: string;
      patient_id: string;
      patient_name: string;
      patient_namma_arogya_id: string;
      dispensed_by_user_id: string;
      dispensed_by_name: string;
      dispense_status: DispenseStatus;
      dispensed_items_summary: string;
      batch_reference: string;
      pharmacist_notes: string;
      dispensed_at: Date;
    }>(
      `select
         d.id, d.clinic_id, c.name as clinic_name,
         d.prescription_id, d.patient_id,
         p.full_name as patient_name, p.namma_arogya_id as patient_namma_arogya_id,
         d.dispensed_by_user_id, sp.full_name as dispensed_by_name,
         d.dispense_status, d.dispensed_items_summary, d.batch_reference,
         d.pharmacist_notes, d.dispensed_at
       from public.prescription_dispense_logs d
       join public.clinics c on c.id = d.clinic_id
       join public.patients p on p.id = d.patient_id
       join public.staff_profiles sp on sp.user_id = d.dispensed_by_user_id
       where d.clinic_id = any($1::uuid[])
       order by d.dispensed_at desc
       limit 50`,
      [scopedClinicIds],
    );

    return {
      pharmacist: ctx.profile,
      clinics: ctx.clinics,
      recent_dispenses: res.rows.map((r) => ({
        ...r,
        dispensed_at: toIso(r.dispensed_at),
      })),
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
    const assignedClinic = ctx.clinics.find((c) => c.clinic_id === params.clinicId);
    if (!ctx.profile || ctx.profile.verification_status !== "verified" || !assignedClinic) {
      throw new PharmacyPortalError(
        403,
        "CLINIC_ACCESS_DENIED",
        "Clinic access denied",
        "You are not assigned as an active pharmacist at the selected facility.",
      );
    }

    const normalized = normalizeNammaArogyaPatientId(params.nammaArogyaId);
    if (!normalized || !isValidNammaArogyaPatientId(normalized)) {
      throw new PharmacyPortalError(
        422,
        "INVALID_PATIENT_ID_FORMAT",
        "Invalid Patient ID format",
        "Enter a valid Namma Arogya Patient ID (format NA-XXXX-XXXX-C).",
      );
    }

    const pool = await this.getPool();
    const patRes = await pool.query<{
      id: string;
      namma_arogya_id: string;
      full_name: string;
    }>(
      `select id, namma_arogya_id, full_name
       from public.patients
       where namma_arogya_id = $1 and status = 'active'
       limit 1`,
      [normalized],
    );
    const patient = patRes.rows[0];
    if (!patient) {
      await pool.query(
        `insert into public.audit_logs
           (request_contour, actor_user_id, clinic_id, action, resource_type, outcome, request_id, client_ip, metadata_json)
         values ('tenant_staff', $1, $2::uuid, 'pharmacy.prescription.lookup', 'patient_prescriptions', 'denied', $3, $4, $5::jsonb)`,
        [
          params.pharmacistUserId,
          params.clinicId,
          params.requestId,
          params.clientIp,
          JSON.stringify(sanitizeAuditMetadata({ found: false })),
        ],
      );
      throw new PharmacyPortalError(
        404,
        "PATIENT_NOT_FOUND",
        "Patient not found",
        "No active Namma Arogya patient matches that Patient ID.",
      );
    }

    const [rxRes, itemsRes, logs] = await Promise.all([
      pool.query<{
        id: string;
        status: "finalized" | "amended";
        finalized_at: Date | null;
        created_at: Date;
        authoring_clinic_name: string;
        authoring_clinic_city: string;
        authoring_doctor_name: string;
        authoring_doctor_specialty: string;
        notes: string;
      }>(
        `select
           rx.id,
           rx.status,
           rx.finalized_at,
           rx.created_at,
           c.name as authoring_clinic_name,
           c.city as authoring_clinic_city,
           dp.full_name as authoring_doctor_name,
           dp.specialty as authoring_doctor_specialty,
           rx.notes
         from public.prescriptions rx
         join public.clinics c on c.id = rx.authoring_clinic_id
         join public.doctor_profiles dp on dp.user_id = rx.authoring_doctor_user_id
         where rx.patient_id = $1::uuid
           and rx.status in ('finalized', 'amended')
         order by coalesce(rx.finalized_at, rx.created_at) desc
         limit 50`,
        [patient.id],
      ),
      pool.query<PharmacyPrescriptionItemDTO & { prescription_id: string }>(
        `select
           pi.id,
           pi.prescription_id,
           pi.medicine_name,
           pi.dosage,
           pi.frequency,
           pi.duration,
           pi.instructions,
           pi.sort_order
         from public.prescription_items pi
         join public.prescriptions rx on rx.id = pi.prescription_id
         where rx.patient_id = $1::uuid
           and rx.status in ('finalized', 'amended')
         order by pi.sort_order asc, pi.id asc`,
        [patient.id],
      ),
      this.listDispenseLogsForPatient(patient.id),
    ]);

    await pool.query(
      `insert into public.audit_logs
         (request_contour, actor_user_id, clinic_id, patient_id, action, resource_type, resource_id, outcome, request_id, client_ip, metadata_json)
       values ('tenant_staff', $1, $2::uuid, $3::uuid, 'pharmacy.prescription.lookup', 'patient_prescriptions', $3::uuid, 'success', $4, $5, $6::jsonb)`,
      [
        params.pharmacistUserId,
        params.clinicId,
        patient.id,
        params.requestId,
        params.clientIp,
        JSON.stringify(
          sanitizeAuditMetadata({
            prescriptions_returned: rxRes.rows.length,
          }),
        ),
      ],
    );

    const itemsByRx = new Map<string, PharmacyPrescriptionItemDTO[]>();
    for (const item of itemsRes.rows) {
      const list = itemsByRx.get(item.prescription_id) ?? [];
      list.push({
        id: item.id,
        medicine_name: item.medicine_name,
        dosage: item.dosage,
        frequency: item.frequency,
        duration: item.duration,
        instructions: item.instructions,
        sort_order: item.sort_order,
      });
      itemsByRx.set(item.prescription_id, list);
    }

    const logsByRx = new Map<string, PrescriptionDispenseLogDTO[]>();
    for (const log of logs) {
      const list = logsByRx.get(log.prescription_id) ?? [];
      list.push(log);
      logsByRx.set(log.prescription_id, list);
    }

    return {
      patient: {
        patient_id: patient.id,
        namma_arogya_id: patient.namma_arogya_id,
        full_name: patient.full_name,
      },
      prescriptions: rxRes.rows.map((rx) => ({
        id: rx.id,
        status: rx.status,
        issued_at: toIso(rx.finalized_at ?? rx.created_at),
        authoring_clinic_name: rx.authoring_clinic_name,
        authoring_clinic_city: rx.authoring_clinic_city,
        authoring_doctor_name: rx.authoring_doctor_name,
        authoring_doctor_specialty: rx.authoring_doctor_specialty,
        notes: rx.notes,
        items: itemsByRx.get(rx.id) ?? [],
        dispense_logs: logsByRx.get(rx.id) ?? [],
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
    const assignedClinic = ctx.clinics.find((c) => c.clinic_id === params.clinicId);
    if (!ctx.profile || ctx.profile.verification_status !== "verified" || !assignedClinic) {
      throw new PharmacyPortalError(
        403,
        "CLINIC_ACCESS_DENIED",
        "Clinic access denied",
        "You are not assigned as an active pharmacist at the selected facility.",
      );
    }

    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("begin");
      const rxRes = await client.query<{
        id: string;
        patient_id: string;
        status: string;
        patient_name: string;
        patient_namma_arogya_id: string;
      }>(
        `select
           rx.id,
           rx.patient_id,
           rx.status,
           p.full_name as patient_name,
           p.namma_arogya_id as patient_namma_arogya_id
         from public.prescriptions rx
         join public.patients p on p.id = rx.patient_id and p.status = 'active'
         where rx.id = $1::uuid
         limit 1`,
        [params.prescriptionId],
      );
      const rx = rxRes.rows[0];
      if (!rx) {
        throw new PharmacyPortalError(
          404,
          "PRESCRIPTION_NOT_FOUND",
          "Prescription not found",
          "No active prescription matches that identifier.",
        );
      }
      if (rx.status !== "finalized" && rx.status !== "amended") {
        throw new PharmacyPortalError(
          409,
          "PRESCRIPTION_NOT_FINALIZED",
          "Prescription is not finalized",
          "Only doctor-finalized prescriptions can be dispensed.",
        );
      }

      const ins = await client.query<{ id: string; dispensed_at: Date }>(
        `insert into public.prescription_dispense_logs
           (clinic_id, prescription_id, patient_id, dispensed_by_user_id, dispense_status, dispensed_items_summary, batch_reference, pharmacist_notes)
         values ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7, $8)
         returning id, dispensed_at`,
        [
          params.clinicId,
          params.prescriptionId,
          rx.patient_id,
          params.pharmacistUserId,
          params.dispenseStatus,
          params.dispensedItemsSummary,
          params.batchReference,
          params.pharmacistNotes,
        ],
      );
      const row = ins.rows[0]!;

      await client.query(
        `insert into public.audit_logs
           (request_contour, actor_user_id, clinic_id, patient_id, action, resource_type, resource_id, outcome, request_id, client_ip, metadata_json)
         values ('tenant_staff', $1, $2::uuid, $3::uuid, 'pharmacy.prescription.dispense', 'prescription_dispense_log', $4, 'success', $5, $6, $7::jsonb)`,
        [
          params.pharmacistUserId,
          params.clinicId,
          rx.patient_id,
          row.id,
          params.requestId,
          params.clientIp,
          JSON.stringify(
            sanitizeAuditMetadata({
              prescription_id: params.prescriptionId,
              dispense_status: params.dispenseStatus,
            }),
          ),
        ],
      );

      await client.query("commit");
      return {
        id: row.id,
        clinic_id: params.clinicId,
        clinic_name: assignedClinic.clinic_name,
        prescription_id: params.prescriptionId,
        patient_id: rx.patient_id,
        patient_name: rx.patient_name,
        patient_namma_arogya_id: rx.patient_namma_arogya_id,
        dispensed_by_user_id: params.pharmacistUserId,
        dispensed_by_name: ctx.profile.full_name,
        dispense_status: params.dispenseStatus,
        dispensed_items_summary: params.dispensedItemsSummary,
        batch_reference: params.batchReference,
        pharmacist_notes: params.pharmacistNotes,
        dispensed_at: toIso(row.dispensed_at),
      };
    } catch (err) {
      await client.query("rollback").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async listDispenseLogsForPatient(patientId: string): Promise<PrescriptionDispenseLogDTO[]> {
    const pool = await this.getPool();
    const res = await pool.query<{
      id: string;
      clinic_id: string;
      clinic_name: string;
      prescription_id: string;
      patient_id: string;
      patient_name: string;
      patient_namma_arogya_id: string;
      dispensed_by_user_id: string;
      dispensed_by_name: string;
      dispense_status: DispenseStatus;
      dispensed_items_summary: string;
      batch_reference: string;
      pharmacist_notes: string;
      dispensed_at: Date;
    }>(
      `select
         d.id, d.clinic_id, c.name as clinic_name,
         d.prescription_id, d.patient_id,
         p.full_name as patient_name, p.namma_arogya_id as patient_namma_arogya_id,
         d.dispensed_by_user_id, sp.full_name as dispensed_by_name,
         d.dispense_status, d.dispensed_items_summary, d.batch_reference,
         d.pharmacist_notes, d.dispensed_at
       from public.prescription_dispense_logs d
       join public.clinics c on c.id = d.clinic_id
       join public.patients p on p.id = d.patient_id
       join public.staff_profiles sp on sp.user_id = d.dispensed_by_user_id
       where d.patient_id = $1::uuid
       order by d.dispensed_at desc
       limit 100`,
      [patientId],
    );
    return res.rows.map((r) => ({
      ...r,
      dispensed_at: toIso(r.dispensed_at),
    }));
  }
}
