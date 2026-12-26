/**
 * Track C (Module 5) — Lab / Diagnostic Technician Portal Repository.
 *
 * Security & privacy invariants:
 * - Lab technicians must hold a verified `staff_profiles` row (`staff_role = 'lab_technician'`) and
 *   an active `lab_technician` membership in `public.clinic_memberships`.
 * - Strictly clinic-scoped: technicians see ONLY diagnostic orders for facilities where they hold
 *   an active membership, and ZERO doctor private notes, clinical history, prescriptions, vitals,
 *   or patient contact PII.
 * - Diagnostic report uploads reuse the 2-phase private S3 vault with server-side magic-byte &
 *   SHA-256 verification. Spoofed SVG/HTML/EXE/oversized files are immediately deleted from S3,
 *   marked `rejected`, logged to `public.security_events`, and rejected (`422 INVALID_FILE_SIGNATURE`).
 * - Verified uploads atomically transition the `lab_diagnostic_orders` row to `completed` and link
 *   `report_id` so Doctors & Patients see the verified report on the ordering encounter.
 */

import { randomBytes, randomUUID } from "node:crypto";
import { createDatabaseConnector } from "@aws-amplifygen3/db-js";
import pg from "pg";

import { PatientAccessGrantRequiredError } from "./longitudinalRepository.js";
import {
  MAX_REPORT_SIZE_BYTES,
  MIME_TO_EXT,
  inspectReportMagicBytes,
  sanitizeReportFilename,
  type AllowedReportMime,
} from "./magicBytes.js";
import type { ClinicalReportDTO } from "./reportRepository.js";
import type { ReportStorageGateway } from "./s3Storage.js";
import { sanitizeAuditMetadata } from "./schemas.js";

export type LabOrderCategory = "lab" | "imaging" | "dental_xray" | "discharge_summary" | "other";
export type LabOrderStatus = "ordered" | "sample_collected" | "completed" | "cancelled";

export interface LabTechProfileDTO {
  readonly user_id: string;
  readonly full_name: string;
  readonly staff_role: "lab_technician";
  readonly license_number: string | null;
  readonly verification_status: string;
  readonly contact_phone?: string;
  readonly store_or_lab_address?: string;
  readonly is_external?: boolean;
}

export interface LabClinicMembershipDTO {
  readonly membership_id: string;
  readonly clinic_id: string;
  readonly clinic_name: string;
  readonly clinic_slug: string;
  readonly city: string;
  readonly address_line?: string;
  readonly license_number?: string | null;
  readonly is_external_facility?: boolean;
}

export interface LabDiagnosticOrderDTO {
  readonly id: string;
  readonly clinic_id: string;
  readonly clinic_name: string;
  readonly patient_id: string;
  readonly patient_name: string;
  readonly patient_namma_arogya_id: string;
  readonly encounter_id: string;
  readonly ordered_by_doctor_user_id: string;
  readonly ordered_by_doctor_name: string;
  readonly test_name: string;
  readonly order_category: LabOrderCategory;
  readonly priority: "routine" | "urgent";
  readonly specimen_or_instructions: string;
  readonly status: LabOrderStatus;
  readonly report_id: string | null;
  readonly processed_by_user_id: string | null;
  readonly processed_by_name: string | null;
  readonly technician_notes: string;
  readonly sample_collected_at: string | null;
  readonly completed_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface LabWorkspaceDTO {
  readonly technician: LabTechProfileDTO;
  readonly clinics: LabClinicMembershipDTO[];
  readonly orders: LabDiagnosticOrderDTO[];
}

export interface LabOrderReportUploadInitDTO {
  readonly order_id: string;
  readonly report_id: string;
  readonly upload_url: string;
  readonly upload_method: "PUT";
  readonly required_content_type: AllowedReportMime;
  readonly expires_in_seconds: number;
}

export interface LabOrderReportConfirmOutcomeDTO {
  readonly order: LabDiagnosticOrderDTO;
  readonly report: ClinicalReportDTO;
}

export class LabPortalError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly title: string,
    message: string,
  ) {
    super(message);
    this.name = "LabPortalError";
  }
}

export interface LabRepository {
  getLabTechContext(userId: string): Promise<{
    profile: LabTechProfileDTO | null;
    clinics: LabClinicMembershipDTO[];
  }>;

  registerExternalLabTechnician(params: {
    userId: string;
    fullName: string;
    contactPhone: string;
    labName: string;
    licenseNumber: string;
    isExternalLab: boolean;
    labAddress: string;
    city: string;
    state: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<{
    technician: LabTechProfileDTO;
    lab: LabClinicMembershipDTO;
  }>;

  getLabWorkspace(userId: string, clinicId?: string): Promise<LabWorkspaceDTO>;

  createLabOrderFromDoctor(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
    encounterId: string;
    testName: string;
    orderCategory: LabOrderCategory;
    priority: "routine" | "urgent";
    specimenOrInstructions: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<LabDiagnosticOrderDTO>;

  listPatientLabOrdersForDoctor(params: {
    clinicId: string;
    patientId: string;
  }): Promise<LabDiagnosticOrderDTO[]>;

  updateLabOrderStatusByTech(params: {
    labTechUserId: string;
    orderId: string;
    status: "sample_collected" | "cancelled";
    technicianNotes: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<LabDiagnosticOrderDTO>;

  initiateOrderReportUpload(params: {
    labTechUserId: string;
    orderId: string;
    title: string;
    filename: string;
    contentType: AllowedReportMime;
    sizeBytes: number;
    requestId: string;
    clientIp: string | null;
  }): Promise<LabOrderReportUploadInitDTO>;

  confirmOrderReportUpload(params: {
    labTechUserId: string;
    orderId: string;
    reportId: string;
    technicianNotes: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<LabOrderReportConfirmOutcomeDTO>;
}

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

function slugifyLabFacility(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 56);
  return `${base || "lab"}-${randomBytes(2).toString("hex")}`;
}

function generateLabCode(city: string): string {
  const prefix = city
    .toUpperCase()
    .replace(/[^A-Z]/g, "")
    .slice(0, 3)
    .padEnd(3, "X");
  return `NA-${prefix}-${randomBytes(2).toString("hex").toUpperCase()}`;
}

interface LabOrderDbRow {
  id: string;
  clinic_id: string;
  clinic_name: string;
  patient_id: string;
  patient_name: string;
  patient_namma_arogya_id: string;
  encounter_id: string;
  ordered_by_doctor_user_id: string;
  ordered_by_doctor_name: string;
  test_name: string;
  order_category: LabOrderCategory;
  priority: "routine" | "urgent";
  specimen_or_instructions: string;
  status: LabOrderStatus;
  report_id: string | null;
  processed_by_user_id: string | null;
  processed_by_name: string | null;
  technician_notes: string;
  sample_collected_at: Date | null;
  completed_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

function mapOrderRow(r: LabOrderDbRow): LabDiagnosticOrderDTO {
  return {
    id: r.id,
    clinic_id: r.clinic_id,
    clinic_name: r.clinic_name,
    patient_id: r.patient_id,
    patient_name: r.patient_name,
    patient_namma_arogya_id: r.patient_namma_arogya_id,
    encounter_id: r.encounter_id,
    ordered_by_doctor_user_id: r.ordered_by_doctor_user_id,
    ordered_by_doctor_name: r.ordered_by_doctor_name,
    test_name: r.test_name,
    order_category: r.order_category,
    priority: r.priority,
    specimen_or_instructions: r.specimen_or_instructions,
    status: r.status,
    report_id: r.report_id,
    processed_by_user_id: r.processed_by_user_id,
    processed_by_name: r.processed_by_name,
    technician_notes: r.technician_notes,
    sample_collected_at: r.sample_collected_at ? toIso(r.sample_collected_at) : null,
    completed_at: r.completed_at ? toIso(r.completed_at) : null,
    created_at: toIso(r.created_at),
    updated_at: toIso(r.updated_at),
  };
}

export class PostgresLabRepository implements LabRepository {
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

  private async loadSingleOrder(client: pg.PoolClient, orderId: string): Promise<LabDiagnosticOrderDTO> {
    const res = await client.query<LabOrderDbRow>(
      `select
         o.id, o.clinic_id, c.name as clinic_name,
         o.patient_id, p.full_name as patient_name, p.namma_arogya_id as patient_namma_arogya_id,
         o.encounter_id, o.ordered_by_doctor_user_id, dp.full_name as ordered_by_doctor_name,
         o.test_name, o.order_category, o.priority, o.specimen_or_instructions,
         o.status, o.report_id, o.processed_by_user_id, sp.full_name as processed_by_name,
         o.technician_notes, o.sample_collected_at, o.completed_at, o.created_at, o.updated_at
       from public.lab_diagnostic_orders o
       join public.clinics c on c.id = o.clinic_id
       join public.patients p on p.id = o.patient_id
       join public.doctor_profiles dp on dp.user_id = o.ordered_by_doctor_user_id
       left join public.staff_profiles sp on sp.user_id = o.processed_by_user_id
       where o.id = $1::uuid
       limit 1`,
      [orderId],
    );
    return mapOrderRow(res.rows[0]!);
  }

  async getLabTechContext(userId: string): Promise<{
    profile: LabTechProfileDTO | null;
    clinics: LabClinicMembershipDTO[];
  }> {
    const pool = await this.getPool();
    const profRes = await pool.query<LabTechProfileDTO>(
      `select user_id, full_name, staff_role, license_number, verification_status,
              contact_phone, store_or_lab_address, is_external
       from public.staff_profiles
       where user_id = $1 and staff_role = 'lab_technician'
       limit 1`,
      [userId],
    );
    const profile = profRes.rows[0] ?? null;
    if (!profile) return { profile: null, clinics: [] };

    const clinRes = await pool.query<LabClinicMembershipDTO>(
      `select
         cm.id as membership_id,
         c.id as clinic_id,
         c.name as clinic_name,
         c.slug as clinic_slug,
         c.city,
         c.address_line,
         c.license_number,
         c.is_external_facility
       from public.clinic_memberships cm
       join public.clinics c on c.id = cm.clinic_id and c.status = 'active'
       where cm.user_id = $1 and cm.role_code = 'lab_technician' and cm.status = 'active'
       order by c.name asc`,
      [userId],
    );
    return { profile, clinics: clinRes.rows };
  }

  async registerExternalLabTechnician(params: {
    userId: string;
    fullName: string;
    contactPhone: string;
    labName: string;
    licenseNumber: string;
    isExternalLab: boolean;
    labAddress: string;
    city: string;
    state: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<{
    technician: LabTechProfileDTO;
    lab: LabClinicMembershipDTO;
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
        throw new LabPortalError(
          409,
          "LICENSE_ALREADY_REGISTERED",
          "Lab license already registered",
          "A diagnostic lab or healthcare facility with this license number is already registered on Namma Arogya.",
        );
      }

      const slug = slugifyLabFacility(params.labName);
      const clinicCode = generateLabCode(params.city);

      const labRes = await client.query<{
        id: string;
        name: string;
        slug: string;
        city: string;
        address_line: string;
        license_number: string;
        is_external_facility: boolean;
      }>(
        `insert into public.clinics
           (slug, clinic_code, name, facility_type, license_number,
            is_external_facility, city, state, address_line, contact_phone, status)
         values ($1, $2, $3, 'diagnostic_center', $4, $5, $6, $7, $8, $9, 'active')
         returning id, name, slug, city, address_line, license_number, is_external_facility`,
        [
          slug,
          clinicCode,
          params.labName,
          params.licenseNumber,
          params.isExternalLab,
          params.city,
          params.state,
          params.labAddress,
          params.contactPhone,
        ],
      );
      const clinic = labRes.rows[0]!;

      const profRes = await client.query<LabTechProfileDTO>(
        `insert into public.staff_profiles
           (user_id, full_name, staff_role, license_number, verification_status,
            contact_phone, store_or_lab_address, is_external)
         values ($1, $2, 'lab_technician', $3, 'verified', $4, $5, $6)
         returning user_id, full_name, staff_role, license_number, verification_status,
                   contact_phone, store_or_lab_address, is_external`,
        [
          params.userId,
          params.fullName,
          params.licenseNumber,
          params.contactPhone,
          params.labAddress,
          params.isExternalLab,
        ],
      );
      const technician = profRes.rows[0]!;

      const memRes = await client.query<{ id: string }>(
        `insert into public.clinic_memberships (clinic_id, user_id, role_code, status)
         values ($1::uuid, $2, 'lab_technician', 'active')
         returning id`,
        [clinic.id, params.userId],
      );

      await client.query(
        `insert into public.audit_logs
           (request_contour, actor_user_id, clinic_id, action, resource_type, resource_id, outcome, request_id, client_ip, metadata_json)
         values ('tenant_staff', $1, $2::uuid, 'lab.technician.register', 'clinic', $2::uuid, 'success', $3, $4, $5::jsonb)`,
        [
          params.userId,
          clinic.id,
          params.requestId,
          params.clientIp,
          JSON.stringify(
            sanitizeAuditMetadata({
              facility_type: "diagnostic_center",
              is_external_lab: params.isExternalLab,
            }),
          ),
        ],
      );

      await client.query("commit");
      return {
        technician,
        lab: {
          membership_id: memRes.rows[0]!.id,
          clinic_id: clinic.id,
          clinic_name: clinic.name,
          clinic_slug: clinic.slug,
          city: clinic.city,
          address_line: clinic.address_line,
          license_number: clinic.license_number,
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
        throw new LabPortalError(
          409,
          "LICENSE_ALREADY_REGISTERED",
          "Lab license already registered",
          "A diagnostic lab with this license number is already registered on Namma Arogya.",
        );
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async getLabWorkspace(userId: string, clinicId?: string): Promise<LabWorkspaceDTO> {
    const ctx = await this.getLabTechContext(userId);
    if (!ctx.profile || ctx.profile.verification_status !== "verified" || ctx.clinics.length === 0) {
      throw new LabPortalError(
        403,
        "LAB_TECH_ACCOUNT_REQUIRED",
        "Verified lab technician required",
        "An active lab technician assignment is required to access the Lab Portal.",
      );
    }

    const allowedIds = ctx.clinics.map((c) => c.clinic_id);
    const scopedClinicIds = clinicId
      ? allowedIds.includes(clinicId)
        ? [clinicId]
        : (() => {
            throw new LabPortalError(
              403,
              "CLINIC_ACCESS_DENIED",
              "Clinic access denied",
              "You are not assigned as an active lab technician at that facility.",
            );
          })()
      : allowedIds;

    const pool = await this.getPool();
    const res = await pool.query<LabOrderDbRow>(
      `select
         o.id, o.clinic_id, c.name as clinic_name,
         o.patient_id, p.full_name as patient_name, p.namma_arogya_id as patient_namma_arogya_id,
         o.encounter_id, o.ordered_by_doctor_user_id, dp.full_name as ordered_by_doctor_name,
         o.test_name, o.order_category, o.priority, o.specimen_or_instructions,
         o.status, o.report_id, o.processed_by_user_id, sp.full_name as processed_by_name,
         o.technician_notes, o.sample_collected_at, o.completed_at, o.created_at, o.updated_at
       from public.lab_diagnostic_orders o
       join public.clinics c on c.id = o.clinic_id
       join public.patients p on p.id = o.patient_id
       join public.doctor_profiles dp on dp.user_id = o.ordered_by_doctor_user_id
       left join public.staff_profiles sp on sp.user_id = o.processed_by_user_id
       where o.clinic_id = any($1::uuid[])
       order by
         case o.status
           when 'ordered' then 0
           when 'sample_collected' then 1
           when 'completed' then 2
           else 3
         end,
         case when o.priority = 'urgent' then 0 else 1 end,
         o.created_at desc
       limit 100`,
      [scopedClinicIds],
    );

    return {
      technician: ctx.profile,
      clinics: ctx.clinics,
      orders: res.rows.map(mapOrderRow),
    };
  }

  async createLabOrderFromDoctor(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
    encounterId: string;
    testName: string;
    orderCategory: LabOrderCategory;
    priority: "routine" | "urgent";
    specimenOrInstructions: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<LabDiagnosticOrderDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("begin");

      const grantRes = await client.query<{ id: string }>(
        `select id
         from public.patient_access_grants
         where patient_id = $1::uuid
           and clinic_id = $2::uuid
           and doctor_user_id = $3::text
           and revoked_at is null
           and expires_at > now()
         limit 1`,
        [params.patientId, params.clinicId, params.doctorUserId],
      );
      if (!grantRes.rows[0]) {
        throw new PatientAccessGrantRequiredError();
      }

      const encRes = await client.query<{ id: string }>(
        `select id
         from public.encounters
         where id = $1::uuid
           and patient_id = $2::uuid
           and authoring_clinic_id = $3::uuid
         limit 1`,
        [params.encounterId, params.patientId, params.clinicId],
      );
      if (!encRes.rows[0]) {
        throw new LabPortalError(
          404,
          "ENCOUNTER_NOT_FOUND",
          "Encounter not found",
          "Select an encounter authored at your active clinic for this patient before ordering tests.",
        );
      }

      const ins = await client.query<{ id: string }>(
        `insert into public.lab_diagnostic_orders
           (clinic_id, patient_id, encounter_id, ordered_by_doctor_user_id, test_name, order_category, priority, specimen_or_instructions)
         values ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7, $8)
         returning id`,
        [
          params.clinicId,
          params.patientId,
          params.encounterId,
          params.doctorUserId,
          params.testName,
          params.orderCategory,
          params.priority,
          params.specimenOrInstructions,
        ],
      );
      const orderId = ins.rows[0]!.id;

      await client.query(
        `insert into public.audit_logs
           (request_contour, actor_user_id, clinic_id, patient_id, action, resource_type, resource_id, outcome, request_id, client_ip, metadata_json)
         values ('tenant_staff', $1, $2::uuid, $3::uuid, 'doctor.lab_order.create', 'lab_diagnostic_order', $4::uuid, 'success', $5, $6, $7::jsonb)`,
        [
          params.doctorUserId,
          params.clinicId,
          params.patientId,
          orderId,
          params.requestId,
          params.clientIp,
          JSON.stringify(
            sanitizeAuditMetadata({
              order_category: params.orderCategory,
              priority: params.priority,
            }),
          ),
        ],
      );

      const created = await this.loadSingleOrder(client, orderId);
      await client.query("commit");
      return created;
    } catch (err) {
      await client.query("rollback").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async listPatientLabOrdersForDoctor(params: {
    clinicId: string;
    patientId: string;
  }): Promise<LabDiagnosticOrderDTO[]> {
    const pool = await this.getPool();
    const res = await pool.query<LabOrderDbRow>(
      `select
         o.id, o.clinic_id, c.name as clinic_name,
         o.patient_id, p.full_name as patient_name, p.namma_arogya_id as patient_namma_arogya_id,
         o.encounter_id, o.ordered_by_doctor_user_id, dp.full_name as ordered_by_doctor_name,
         o.test_name, o.order_category, o.priority, o.specimen_or_instructions,
         o.status, o.report_id, o.processed_by_user_id, sp.full_name as processed_by_name,
         o.technician_notes, o.sample_collected_at, o.completed_at, o.created_at, o.updated_at
       from public.lab_diagnostic_orders o
       join public.clinics c on c.id = o.clinic_id
       join public.patients p on p.id = o.patient_id
       join public.doctor_profiles dp on dp.user_id = o.ordered_by_doctor_user_id
       left join public.staff_profiles sp on sp.user_id = o.processed_by_user_id
       where o.clinic_id = $1::uuid and o.patient_id = $2::uuid
       order by o.created_at desc
       limit 50`,
      [params.clinicId, params.patientId],
    );
    return res.rows.map(mapOrderRow);
  }

  async updateLabOrderStatusByTech(params: {
    labTechUserId: string;
    orderId: string;
    status: "sample_collected" | "cancelled";
    technicianNotes: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<LabDiagnosticOrderDTO> {
    const ctx = await this.getLabTechContext(params.labTechUserId);
    if (!ctx.profile || ctx.profile.verification_status !== "verified" || ctx.clinics.length === 0) {
      throw new LabPortalError(
        403,
        "LAB_TECH_ACCOUNT_REQUIRED",
        "Verified lab technician required",
        "An active lab technician assignment is required.",
      );
    }

    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("begin");
      const found = await client.query<{
        id: string;
        clinic_id: string;
        patient_id: string;
        status: LabOrderStatus;
      }>(
        `select id, clinic_id, patient_id, status
         from public.lab_diagnostic_orders
         where id = $1::uuid
         for update`,
        [params.orderId],
      );
      const row = found.rows[0];
      if (!row) {
        throw new LabPortalError(
          404,
          "LAB_ORDER_NOT_FOUND",
          "Lab order not found",
          "No matching diagnostic order exists.",
        );
      }
      if (!ctx.clinics.some((c) => c.clinic_id === row.clinic_id)) {
        throw new LabPortalError(
          403,
          "CLINIC_ACCESS_DENIED",
          "Clinic access denied",
          "You are not assigned as an active lab technician at that clinic.",
        );
      }
      if (row.status === "completed" || row.status === "cancelled") {
        throw new LabPortalError(
          409,
          "LAB_ORDER_ALREADY_FINAL",
          "Lab order already finalized",
          `Order is already '${row.status}'.`,
        );
      }

      await client.query(
        `update public.lab_diagnostic_orders
         set status = $2::varchar,
             processed_by_user_id = $3,
             technician_notes = $4,
             sample_collected_at = case
               when $2::text = 'sample_collected' then coalesce(sample_collected_at, now())
               else sample_collected_at
             end,
             updated_at = now()
         where id = $1::uuid`,
        [row.id, params.status, params.labTechUserId, params.technicianNotes],
      );

      await client.query(
        `insert into public.audit_logs
           (request_contour, actor_user_id, clinic_id, patient_id, action, resource_type, resource_id, outcome, request_id, client_ip, metadata_json)
         values ('tenant_staff', $1, $2::uuid, $3::uuid, 'lab.order.status_update', 'lab_diagnostic_order', $4::uuid, 'success', $5, $6, $7::jsonb)`,
        [
          params.labTechUserId,
          row.clinic_id,
          row.patient_id,
          row.id,
          params.requestId,
          params.clientIp,
          JSON.stringify(sanitizeAuditMetadata({ next_status: params.status })),
        ],
      );

      const updated = await this.loadSingleOrder(client, row.id);
      await client.query("commit");
      return updated;
    } catch (err) {
      await client.query("rollback").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async initiateOrderReportUpload(params: {
    labTechUserId: string;
    orderId: string;
    title: string;
    filename: string;
    contentType: AllowedReportMime;
    sizeBytes: number;
    requestId: string;
    clientIp: string | null;
  }): Promise<LabOrderReportUploadInitDTO> {
    const ctx = await this.getLabTechContext(params.labTechUserId);
    if (!ctx.profile || ctx.profile.verification_status !== "verified" || ctx.clinics.length === 0) {
      throw new LabPortalError(
        403,
        "LAB_TECH_ACCOUNT_REQUIRED",
        "Verified lab technician required",
        "An active lab technician assignment is required.",
      );
    }

    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("begin");
      const found = await client.query<{
        id: string;
        clinic_id: string;
        patient_id: string;
        encounter_id: string;
        ordered_by_doctor_user_id: string;
        order_category: LabOrderCategory;
        status: LabOrderStatus;
      }>(
        `select id, clinic_id, patient_id, encounter_id, ordered_by_doctor_user_id, order_category, status
         from public.lab_diagnostic_orders
         where id = $1::uuid
         for update`,
        [params.orderId],
      );
      const order = found.rows[0];
      if (!order) {
        throw new LabPortalError(
          404,
          "LAB_ORDER_NOT_FOUND",
          "Lab order not found",
          "No matching diagnostic order exists.",
        );
      }
      if (!ctx.clinics.some((c) => c.clinic_id === order.clinic_id)) {
        throw new LabPortalError(
          403,
          "CLINIC_ACCESS_DENIED",
          "Clinic access denied",
          "You are not assigned as an active lab technician at that clinic.",
        );
      }
      if (order.status !== "ordered" && order.status !== "sample_collected") {
        throw new LabPortalError(
          409,
          "LAB_ORDER_NOT_UPLOADABLE",
          "Order cannot accept a report",
          `Cannot upload a report for an order with status '${order.status}'.`,
        );
      }

      const reportId = randomUUID();
      const safeFilename = sanitizeReportFilename(params.filename);
      const ext = MIME_TO_EXT[params.contentType];
      const storageKey = `reports/${order.clinic_id}/${order.patient_id}/${reportId}.${ext}`;

      await client.query(
        `insert into public.clinical_reports (
           id, encounter_id, patient_id, authoring_clinic_id, authoring_doctor_user_id,
           title, report_category, original_filename, storage_key,
           declared_mime, size_bytes, upload_status, magic_bytes_verified
         ) values (
           $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::text,
           $6::varchar, $7::varchar, $8::varchar, $9::varchar,
           $10::varchar, $11::integer, 'pending', false
         )`,
        [
          reportId,
          order.encounter_id,
          order.patient_id,
          order.clinic_id,
          order.ordered_by_doctor_user_id,
          params.title,
          order.order_category,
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

      await client.query(
        `insert into public.audit_logs
           (request_contour, actor_user_id, clinic_id, patient_id, action, resource_type, resource_id, outcome, request_id, client_ip, metadata_json)
         values ('tenant_staff', $1, $2::uuid, $3::uuid, 'lab.order.report_upload_init', 'clinical_report', $4::uuid, 'success', $5, $6, $7::jsonb)`,
        [
          params.labTechUserId,
          order.clinic_id,
          order.patient_id,
          reportId,
          params.requestId,
          params.clientIp,
          JSON.stringify(
            sanitizeAuditMetadata({
              order_id: order.id,
              declared_mime: params.contentType,
              size_bytes: params.sizeBytes,
            }),
          ),
        ],
      );

      await client.query("commit");
      return {
        order_id: order.id,
        report_id: reportId,
        upload_url: signed.url,
        upload_method: "PUT",
        required_content_type: params.contentType,
        expires_in_seconds: signed.expiresInSeconds,
      };
    } catch (err) {
      await client.query("rollback").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async confirmOrderReportUpload(params: {
    labTechUserId: string;
    orderId: string;
    reportId: string;
    technicianNotes: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<LabOrderReportConfirmOutcomeDTO> {
    const ctx = await this.getLabTechContext(params.labTechUserId);
    if (!ctx.profile || ctx.profile.verification_status !== "verified" || ctx.clinics.length === 0) {
      throw new LabPortalError(
        403,
        "LAB_TECH_ACCOUNT_REQUIRED",
        "Verified lab technician required",
        "An active lab technician assignment is required.",
      );
    }

    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("begin");
      const ordRes = await client.query<{
        id: string;
        clinic_id: string;
        patient_id: string;
        encounter_id: string;
        status: LabOrderStatus;
      }>(
        `select id, clinic_id, patient_id, encounter_id, status
         from public.lab_diagnostic_orders
         where id = $1::uuid
         for update`,
        [params.orderId],
      );
      const order = ordRes.rows[0];
      if (!order) {
        throw new LabPortalError(
          404,
          "LAB_ORDER_NOT_FOUND",
          "Lab order not found",
          "No matching diagnostic order exists.",
        );
      }
      if (!ctx.clinics.some((c) => c.clinic_id === order.clinic_id)) {
        throw new LabPortalError(
          403,
          "CLINIC_ACCESS_DENIED",
          "Clinic access denied",
          "You are not assigned as an active lab technician at that clinic.",
        );
      }
      if (order.status !== "ordered" && order.status !== "sample_collected") {
        throw new LabPortalError(
          409,
          "LAB_ORDER_NOT_UPLOADABLE",
          "Order cannot accept a report",
          `Order is already '${order.status}'.`,
        );
      }

      const repRes = await client.query<{
        id: string;
        encounter_id: string;
        authoring_clinic_id: string;
        storage_key: string;
        declared_mime: AllowedReportMime;
        upload_status: string;
      }>(
        `select id, encounter_id, authoring_clinic_id, storage_key, declared_mime, upload_status
         from public.clinical_reports
         where id = $1::uuid
         for update`,
        [params.reportId],
      );
      const rep = repRes.rows[0];
      if (!rep || rep.encounter_id !== order.encounter_id || rep.authoring_clinic_id !== order.clinic_id) {
        throw new LabPortalError(
          404,
          "REPORT_NOT_FOUND",
          "Pending report not found",
          "No pending report upload matches this diagnostic order.",
        );
      }
      if (rep.upload_status !== "pending") {
        throw new LabPortalError(
          409,
          "REPORT_ALREADY_PROCESSED",
          "Report already processed",
          `Report upload is already in '${rep.upload_status}' state.`,
        );
      }

      const inspected = await this.storage.inspectAndHashObject({
        key: rep.storage_key,
        maxBytes: MAX_REPORT_SIZE_BYTES,
      });

      if (!inspected.exists) {
        await client.query("rollback");
        throw new LabPortalError(
          400,
          "REPORT_OBJECT_NOT_UPLOADED",
          "File upload not received",
          "Upload the file to the presigned URL before confirming.",
        );
      }

      if (inspected.sizeBytes <= 0 || inspected.sizeBytes > MAX_REPORT_SIZE_BYTES) {
        await this.storage.deleteObjectBestEffort(rep.storage_key);
        await client.query(
          "update public.clinical_reports set upload_status = 'rejected', updated_at = now() where id = $1::uuid",
          [rep.id],
        );
        await client.query(
          `insert into public.audit_logs
             (request_contour, actor_user_id, clinic_id, patient_id, action, resource_type, resource_id, outcome, request_id, client_ip, metadata_json)
           values ('tenant_staff', $1, $2::uuid, $3::uuid, 'lab.order.report_verified', 'clinical_report', $4::uuid, 'denied', $5, $6, $7::jsonb)`,
          [
            params.labTechUserId,
            order.clinic_id,
            order.patient_id,
            rep.id,
            params.requestId,
            params.clientIp,
            JSON.stringify(sanitizeAuditMetadata({ reason: "size_exceeded" })),
          ],
        );
        await client.query(
          `insert into public.security_events
             (event_type, severity, actor_user_id, clinic_id, client_ip, request_id, details_json)
           values ('malicious_file_upload_blocked', 'high', $1, $2::uuid, $3, $4, $5::jsonb)`,
          [
            params.labTechUserId,
            order.clinic_id,
            params.clientIp,
            params.requestId,
            JSON.stringify(sanitizeAuditMetadata({ report_id: rep.id, reason: "size_exceeded" })),
          ],
        );
        await client.query("commit");
        throw new LabPortalError(
          422,
          "INVALID_FILE_SIZE",
          "File size limit exceeded",
          "Uploaded diagnostic report exceeds the 10 MB ceiling and was deleted.",
        );
      }

      const magic = inspectReportMagicBytes(inspected.headerBytes, rep.declared_mime);
      if (!magic.valid || !magic.detectedMime) {
        await this.storage.deleteObjectBestEffort(rep.storage_key);
        await client.query(
          "update public.clinical_reports set upload_status = 'rejected', updated_at = now() where id = $1::uuid",
          [rep.id],
        );
        await client.query(
          `insert into public.audit_logs
             (request_contour, actor_user_id, clinic_id, patient_id, action, resource_type, resource_id, outcome, request_id, client_ip, metadata_json)
           values ('tenant_staff', $1, $2::uuid, $3::uuid, 'lab.order.report_verified', 'clinical_report', $4::uuid, 'denied', $5, $6, $7::jsonb)`,
          [
            params.labTechUserId,
            order.clinic_id,
            order.patient_id,
            rep.id,
            params.requestId,
            params.clientIp,
            JSON.stringify(sanitizeAuditMetadata({ reason: "magic_byte_mismatch" })),
          ],
        );
        await client.query(
          `insert into public.security_events
             (event_type, severity, actor_user_id, clinic_id, client_ip, request_id, details_json)
           values ('malicious_file_upload_blocked', 'high', $1, $2::uuid, $3, $4, $5::jsonb)`,
          [
            params.labTechUserId,
            order.clinic_id,
            params.clientIp,
            params.requestId,
            JSON.stringify(
              sanitizeAuditMetadata({
                report_id: rep.id,
                declared_mime: rep.declared_mime,
                detected_mime: magic.detectedMime,
              }),
            ),
          ],
        );
        await client.query("commit");
        throw new LabPortalError(
          422,
          "INVALID_FILE_SIGNATURE",
          "Invalid or disguised file rejected",
          magic.rejectionReason ?? "File magic bytes failed security verification.",
        );
      }

      await client.query(
        `update public.clinical_reports
         set verified_mime = $1::varchar,
             size_bytes = $2::integer,
             sha256_hex = $3::varchar,
             upload_status = 'verified',
             magic_bytes_verified = true,
             verified_at = now(),
             updated_at = now()
         where id = $4::uuid`,
        [magic.detectedMime, inspected.sizeBytes, inspected.sha256Hex, rep.id],
      );

      await client.query(
        `update public.lab_diagnostic_orders
         set status = 'completed',
             report_id = $2::uuid,
             processed_by_user_id = $3,
             technician_notes = $4,
             sample_collected_at = coalesce(sample_collected_at, now()),
             completed_at = now(),
             updated_at = now()
         where id = $1::uuid`,
        [order.id, rep.id, params.labTechUserId, params.technicianNotes],
      );

      await client.query(
        `insert into public.audit_logs
           (request_contour, actor_user_id, clinic_id, patient_id, action, resource_type, resource_id, outcome, request_id, client_ip, metadata_json)
         values ('tenant_staff', $1, $2::uuid, $3::uuid, 'lab.order.report_verified', 'lab_diagnostic_order', $4::uuid, 'success', $5, $6, $7::jsonb)`,
        [
          params.labTechUserId,
          order.clinic_id,
          order.patient_id,
          order.id,
          params.requestId,
          params.clientIp,
          JSON.stringify(
            sanitizeAuditMetadata({
              report_id: rep.id,
              verified_mime: magic.detectedMime,
              size_bytes: inspected.sizeBytes,
            }),
          ),
        ],
      );

      const repDetailRes = await client.query<{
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
        verified_at: Date | null;
        retracted_at: Date | null;
        retraction_reason: string | null;
        created_at: Date;
      }>(
        `select
           r.id, r.encounter_id, r.patient_id, r.authoring_clinic_id,
           c.name as authoring_clinic_name, c.city as authoring_clinic_city,
           r.authoring_doctor_user_id, dp.full_name as authoring_doctor_name,
           r.title, r.report_category, r.original_filename, r.declared_mime,
           r.verified_mime, r.size_bytes, r.sha256_hex, r.upload_status,
           r.magic_bytes_verified, r.verified_at, r.retracted_at,
           r.retraction_reason, r.created_at
         from public.clinical_reports r
         join public.clinics c on c.id = r.authoring_clinic_id
         join public.doctor_profiles dp on dp.user_id = r.authoring_doctor_user_id
         where r.id = $1::uuid
         limit 1`,
        [rep.id],
      );
      const repRow = repDetailRes.rows[0]!;
      const updatedOrder = await this.loadSingleOrder(client, order.id);
      await client.query("commit");

      return {
        order: updatedOrder,
        report: {
          ...repRow,
          verified_at: repRow.verified_at ? toIso(repRow.verified_at) : null,
          retracted_at: repRow.retracted_at ? toIso(repRow.retracted_at) : null,
          created_at: toIso(repRow.created_at),
          retractable_by_current_doctor: false,
        },
      };
    } catch (err) {
      if (
        !(
          err instanceof LabPortalError &&
          (err.code === "INVALID_FILE_SIGNATURE" || err.code === "INVALID_FILE_SIZE")
        )
      ) {
        await client.query("rollback").catch(() => undefined);
      }
      throw err;
    } finally {
      client.release();
    }
  }
}
