/**
 * Track C (Module 1) — Clinic / Hospital Owner & Facility Administration Repository (PostgreSQL 17).
 *
 * Security invariants:
 * - Strictly zero patient PHI access: owners manage facilities, clinical licenses, and staff rosters only.
 * - Clinical establishment license numbers are unique case-insensitively (`409 LICENSE_ALREADY_REGISTERED`).
 * - Last-active-owner protection serialized via `pg_advisory_xact_lock` (`409 LAST_ACTIVE_OWNER_REQUIRED`).
 * - Suspending/revoking a doctor membership immediately releases any active `doctor_active_clinic_sessions`
 *   lease for that clinic so revoked doctors lose clinical access instantaneously.
 * - Every facility registration, onboarding, and membership mutation writes an immutable `audit_logs` row.
 */

import { randomBytes } from "node:crypto";
import { createDatabaseConnector } from "@aws-amplifygen3/db-js";
import pg from "pg";

import { sanitizeAuditMetadata } from "./schemas.js";

export type FacilityType = "clinic" | "hospital" | "dental_clinic" | "diagnostic_center";
export type OnboardableStaffRole =
  | "nurse"
  | "pharmacist"
  | "clinic_admin"
  | "receptionist"
  | "lab_technician";

export interface ClinicOwnerProfileDTO {
  readonly user_id: string;
  readonly full_name: string;
  readonly contact_phone: string;
  readonly status: "active" | "suspended";
}

export interface OwnedFacilityDTO {
  readonly clinic_id: string;
  readonly slug: string;
  readonly clinic_code: string;
  readonly name: string;
  readonly facility_type: FacilityType;
  readonly license_number: string | null;
  readonly city: string;
  readonly state: string;
  readonly address_line: string;
  readonly contact_phone: string;
  readonly status: string;
  readonly active_doctors_count: number;
  readonly active_staff_count: number;
  readonly created_at: string;
}

export interface FacilityRosterMemberDTO {
  readonly membership_id: string;
  readonly clinic_id: string;
  readonly user_id: string;
  readonly full_name: string;
  readonly role_code: string;
  readonly status: "active" | "suspended" | "revoked";
  readonly registration_or_license: string | null;
  readonly discipline: string | null;
  readonly specialty: string | null;
  readonly joined_at: string;
}

export class OwnerPortalError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly title: string,
    message: string,
  ) {
    super(message);
    this.name = "OwnerPortalError";
  }
}

export interface OwnerRepository {
  getOwnerProfile(userId: string): Promise<ClinicOwnerProfileDTO | null>;

  registerOwnerAndFirstFacility(params: {
    ownerUserId: string;
    ownerFullName: string;
    ownerPhone: string;
    facilityName: string;
    facilityType: FacilityType;
    licenseNumber: string;
    city: string;
    state: string;
    addressLine: string;
    facilityPhone: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<{ owner: ClinicOwnerProfileDTO; facility: OwnedFacilityDTO }>;

  listOwnedFacilities(ownerUserId: string): Promise<OwnedFacilityDTO[]>;

  createAdditionalFacility(params: {
    ownerUserId: string;
    facilityName: string;
    facilityType: FacilityType;
    licenseNumber: string;
    city: string;
    state: string;
    addressLine: string;
    facilityPhone: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<OwnedFacilityDTO>;

  listFacilityRoster(params: {
    ownerUserId: string;
    clinicId: string;
  }): Promise<FacilityRosterMemberDTO[]>;

  onboardDoctorToFacility(params: {
    ownerUserId: string;
    clinicId: string;
    doctorUserId: string;
    fullName: string;
    registrationNumber: string;
    discipline: "medical" | "dental";
    specialty: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<FacilityRosterMemberDTO>;

  onboardStaffToFacility(params: {
    ownerUserId: string;
    clinicId: string;
    staffUserId: string;
    fullName: string;
    staffRole: OnboardableStaffRole;
    licenseNumber: string | null;
    requestId: string;
    clientIp: string | null;
  }): Promise<FacilityRosterMemberDTO>;

  updateFacilityMemberStatus(params: {
    ownerUserId: string;
    clinicId: string;
    membershipId: string;
    status: "active" | "suspended" | "revoked";
    requestId: string;
    clientIp: string | null;
  }): Promise<FacilityRosterMemberDTO>;
}

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

function slugifyFacilityName(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 56);
  const suffix = randomBytes(2).toString("hex");
  return `${base || "facility"}-${suffix}`;
}

function generateClinicCode(city: string): string {
  const prefix = city
    .toUpperCase()
    .replace(/[^A-Z]/g, "")
    .slice(0, 3)
    .padEnd(3, "X");
  const suffix = randomBytes(2).toString("hex").toUpperCase();
  return `NA-${prefix}-${suffix}`;
}

export class PostgresOwnerRepository implements OwnerRepository {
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

  private async assertActiveFacilityOwner(
    client: pg.PoolClient,
    ownerUserId: string,
    clinicId: string,
  ): Promise<void> {
    const check = await client.query<{ id: string }>(
      `select cm.id
       from public.clinic_memberships cm
       join public.clinic_owner_profiles op
         on op.user_id = cm.user_id and op.status = 'active'
       where cm.clinic_id = $1::uuid
         and cm.user_id = $2
         and cm.role_code = 'clinic_owner'
         and cm.status = 'active'
       limit 1`,
      [clinicId, ownerUserId],
    );
    if (check.rows.length === 0) {
      throw new OwnerPortalError(
        403,
        "FACILITY_OWNER_ACCESS_DENIED",
        "Facility access denied",
        "You do not have active clinic owner permissions for this facility.",
      );
    }
  }

  async getOwnerProfile(userId: string): Promise<ClinicOwnerProfileDTO | null> {
    const pool = await this.getPool();
    const res = await pool.query<ClinicOwnerProfileDTO>(
      `select user_id, full_name, contact_phone, status
       from public.clinic_owner_profiles
       where user_id = $1
       limit 1`,
      [userId],
    );
    return res.rows[0] ?? null;
  }

  async registerOwnerAndFirstFacility(params: {
    ownerUserId: string;
    ownerFullName: string;
    ownerPhone: string;
    facilityName: string;
    facilityType: FacilityType;
    licenseNumber: string;
    city: string;
    state: string;
    addressLine: string;
    facilityPhone: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<{ owner: ClinicOwnerProfileDTO; facility: OwnedFacilityDTO }> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("begin");

      const licCheck = await client.query<{ id: string }>(
        `select id from public.clinics where lower(license_number) = lower($1) limit 1`,
        [params.licenseNumber],
      );
      if (licCheck.rows.length > 0) {
        throw new OwnerPortalError(
          409,
          "LICENSE_ALREADY_REGISTERED",
          "Facility license already registered",
          "A clinic or hospital with this clinical establishment license number is already registered on Namma Arogya.",
        );
      }

      const ownerRes = await client.query<ClinicOwnerProfileDTO>(
        `insert into public.clinic_owner_profiles (user_id, full_name, contact_phone, status)
         values ($1, $2, $3, 'active')
         returning user_id, full_name, contact_phone, status`,
        [params.ownerUserId, params.ownerFullName, params.ownerPhone],
      );
      const owner = ownerRes.rows[0]!;

      const slug = slugifyFacilityName(params.facilityName);
      const clinicCode = generateClinicCode(params.city);

      const clinicRes = await client.query<{
        id: string;
        slug: string;
        clinic_code: string;
        name: string;
        facility_type: FacilityType;
        license_number: string;
        city: string;
        state: string;
        address_line: string;
        contact_phone: string;
        status: string;
        created_at: Date;
      }>(
        `insert into public.clinics
           (slug, clinic_code, name, facility_type, license_number, city, state, address_line, contact_phone, owner_user_id, status)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'active')
         returning id, slug, clinic_code, name, facility_type, license_number, city, state, address_line, contact_phone, status, created_at`,
        [
          slug,
          clinicCode,
          params.facilityName,
          params.facilityType,
          params.licenseNumber,
          params.city,
          params.state,
          params.addressLine,
          params.facilityPhone,
          params.ownerUserId,
        ],
      );
      const clinic = clinicRes.rows[0]!;

      await client.query(
        `insert into public.clinic_memberships (clinic_id, user_id, role_code, status)
         values ($1::uuid, $2, 'clinic_owner', 'active')`,
        [clinic.id, params.ownerUserId],
      );

      await client.query(
        `insert into public.audit_logs
           (request_contour, actor_user_id, clinic_id, action, resource_type, resource_id, outcome, request_id, client_ip, metadata_json)
         values ('tenant_staff', $1, $2::uuid, 'owner.facility.register', 'clinic', $2::uuid, 'success', $3, $4, $5::jsonb)`,
        [
          params.ownerUserId,
          clinic.id,
          params.requestId,
          params.clientIp,
          JSON.stringify(sanitizeAuditMetadata({ facility_type: params.facilityType })),
        ],
      );

      await client.query("commit");
      return {
        owner,
        facility: {
          clinic_id: clinic.id,
          slug: clinic.slug,
          clinic_code: clinic.clinic_code,
          name: clinic.name,
          facility_type: clinic.facility_type,
          license_number: clinic.license_number,
          city: clinic.city,
          state: clinic.state,
          address_line: clinic.address_line,
          contact_phone: clinic.contact_phone,
          status: clinic.status,
          active_doctors_count: 0,
          active_staff_count: 1,
          created_at: toIso(clinic.created_at),
        },
      };
    } catch (err) {
      await client.query("rollback").catch(() => undefined);
      const pgCode =
        typeof err === "object" && err !== null && "code" in err
          ? String((err as { code?: unknown }).code)
          : "";
      if (pgCode === "23505") {
        throw new OwnerPortalError(
          409,
          "LICENSE_ALREADY_REGISTERED",
          "Duplicate facility or license",
          "A facility with that license number or identifier is already registered.",
        );
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async listOwnedFacilities(ownerUserId: string): Promise<OwnedFacilityDTO[]> {
    const pool = await this.getPool();
    const res = await pool.query<{
      clinic_id: string;
      slug: string;
      clinic_code: string;
      name: string;
      facility_type: FacilityType;
      license_number: string | null;
      city: string;
      state: string;
      address_line: string;
      contact_phone: string;
      status: string;
      active_doctors_count: string;
      active_staff_count: string;
      created_at: Date;
    }>(
      `select
         c.id as clinic_id,
         c.slug,
         c.clinic_code,
         c.name,
         c.facility_type,
         c.license_number,
         c.city,
         c.state,
         c.address_line,
         c.contact_phone,
         c.status,
         (select count(*) from public.clinic_memberships m2 where m2.clinic_id = c.id and m2.role_code = 'doctor' and m2.status = 'active') as active_doctors_count,
         (select count(*) from public.clinic_memberships m3 where m3.clinic_id = c.id and m3.status = 'active') as active_staff_count,
         c.created_at
       from public.clinics c
       join public.clinic_memberships cm
         on cm.clinic_id = c.id
        and cm.user_id = $1
        and cm.role_code = 'clinic_owner'
        and cm.status = 'active'
       order by c.created_at desc`,
      [ownerUserId],
    );

    return res.rows.map((r) => ({
      clinic_id: r.clinic_id,
      slug: r.slug,
      clinic_code: r.clinic_code,
      name: r.name,
      facility_type: r.facility_type,
      license_number: r.license_number,
      city: r.city,
      state: r.state,
      address_line: r.address_line,
      contact_phone: r.contact_phone,
      status: r.status,
      active_doctors_count: Number(r.active_doctors_count),
      active_staff_count: Number(r.active_staff_count),
      created_at: toIso(r.created_at),
    }));
  }

  async createAdditionalFacility(params: {
    ownerUserId: string;
    facilityName: string;
    facilityType: FacilityType;
    licenseNumber: string;
    city: string;
    state: string;
    addressLine: string;
    facilityPhone: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<OwnedFacilityDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("begin");
      const ownerRes = await client.query<{ user_id: string }>(
        `select user_id from public.clinic_owner_profiles where user_id = $1 and status = 'active' limit 1`,
        [params.ownerUserId],
      );
      if (ownerRes.rows.length === 0) {
        throw new OwnerPortalError(
          403,
          "OWNER_ACCOUNT_REQUIRED",
          "Clinic owner account required",
          "Only active clinic or hospital owners can register facilities.",
        );
      }
      const licCheck = await client.query<{ id: string }>(
        `select id from public.clinics where lower(license_number) = lower($1) limit 1`,
        [params.licenseNumber],
      );
      if (licCheck.rows.length > 0) {
        throw new OwnerPortalError(
          409,
          "LICENSE_ALREADY_REGISTERED",
          "Facility license already registered",
          "That clinical establishment license number is already registered.",
        );
      }

      const slug = slugifyFacilityName(params.facilityName);
      const clinicCode = generateClinicCode(params.city);

      const clinicRes = await client.query<{
        id: string;
        slug: string;
        clinic_code: string;
        name: string;
        facility_type: FacilityType;
        license_number: string;
        city: string;
        state: string;
        address_line: string;
        contact_phone: string;
        status: string;
        created_at: Date;
      }>(
        `insert into public.clinics
           (slug, clinic_code, name, facility_type, license_number, city, state, address_line, contact_phone, owner_user_id, status)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'active')
         returning id, slug, clinic_code, name, facility_type, license_number, city, state, address_line, contact_phone, status, created_at`,
        [
          slug,
          clinicCode,
          params.facilityName,
          params.facilityType,
          params.licenseNumber,
          params.city,
          params.state,
          params.addressLine,
          params.facilityPhone,
          params.ownerUserId,
        ],
      );
      const clinic = clinicRes.rows[0]!;

      await client.query(
        `insert into public.clinic_memberships (clinic_id, user_id, role_code, status)
         values ($1::uuid, $2, 'clinic_owner', 'active')`,
        [clinic.id, params.ownerUserId],
      );

      await client.query(
        `insert into public.audit_logs
           (request_contour, actor_user_id, clinic_id, action, resource_type, resource_id, outcome, request_id, client_ip, metadata_json)
         values ('tenant_staff', $1, $2::uuid, 'owner.facility.create', 'clinic', $2::uuid, 'success', $3, $4, $5::jsonb)`,
        [
          params.ownerUserId,
          clinic.id,
          params.requestId,
          params.clientIp,
          JSON.stringify(sanitizeAuditMetadata({ facility_type: params.facilityType })),
        ],
      );

      await client.query("commit");
      return {
        clinic_id: clinic.id,
        slug: clinic.slug,
        clinic_code: clinic.clinic_code,
        name: clinic.name,
        facility_type: clinic.facility_type,
        license_number: clinic.license_number,
        city: clinic.city,
        state: clinic.state,
        address_line: clinic.address_line,
        contact_phone: clinic.contact_phone,
        status: clinic.status,
        active_doctors_count: 0,
        active_staff_count: 1,
        created_at: toIso(clinic.created_at),
      };
    } catch (err) {
      await client.query("rollback").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async listFacilityRoster(params: {
    ownerUserId: string;
    clinicId: string;
  }): Promise<FacilityRosterMemberDTO[]> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await this.assertActiveFacilityOwner(client, params.ownerUserId, params.clinicId);
      const res = await client.query<{
        membership_id: string;
        clinic_id: string;
        user_id: string;
        role_code: string;
        status: "active" | "suspended" | "revoked";
        joined_at: Date;
        full_name: string | null;
        registration_or_license: string | null;
        discipline: string | null;
        specialty: string | null;
      }>(
        `select
           cm.id as membership_id,
           cm.clinic_id,
           cm.user_id,
           cm.role_code,
           cm.status,
           cm.joined_at,
           coalesce(dp.full_name, sp.full_name, op.full_name, 'Staff Member') as full_name,
           coalesce(dp.registration_number, sp.license_number) as registration_or_license,
           dp.discipline,
           dp.specialty
         from public.clinic_memberships cm
         left join public.doctor_profiles dp on dp.user_id = cm.user_id
         left join public.staff_profiles sp on sp.user_id = cm.user_id
         left join public.clinic_owner_profiles op on op.user_id = cm.user_id
         where cm.clinic_id = $1::uuid
         order by
           case cm.role_code
             when 'clinic_owner' then 0
             when 'doctor' then 1
             when 'nurse' then 2
             when 'pharmacist' then 3
             else 4
           end,
           cm.joined_at desc`,
        [params.clinicId],
      );

      return res.rows.map((r) => ({
        membership_id: r.membership_id,
        clinic_id: r.clinic_id,
        user_id: r.user_id,
        full_name: r.full_name ?? "Staff Member",
        role_code: r.role_code,
        status: r.status,
        registration_or_license: r.registration_or_license,
        discipline: r.discipline,
        specialty: r.specialty,
        joined_at: toIso(r.joined_at),
      }));
    } finally {
      client.release();
    }
  }

  async onboardDoctorToFacility(params: {
    ownerUserId: string;
    clinicId: string;
    doctorUserId: string;
    fullName: string;
    registrationNumber: string;
    discipline: "medical" | "dental";
    specialty: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<FacilityRosterMemberDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("begin");
      await this.assertActiveFacilityOwner(client, params.ownerUserId, params.clinicId);

      // Ensure account is not a patient or clinic owner (strict role separation)
      const crossCheck = await client.query<{ conflict: string }>(
        `select 'patient' as conflict from public.patients where user_id = $1
         union all
         select 'owner' as conflict from public.clinic_owner_profiles where user_id = $1
         limit 1`,
        [params.doctorUserId],
      );
      if (crossCheck.rows.length > 0) {
        throw new OwnerPortalError(
          409,
          "PORTAL_ROLE_CONFLICT",
          "Email belongs to another portal role",
          "Use a dedicated clinician email address that is not registered as a patient or facility owner.",
        );
      }

      const dupReg = await client.query<{ user_id: string }>(
        `select user_id from public.doctor_profiles where lower(registration_number) = lower($1) and user_id <> $2 limit 1`,
        [params.registrationNumber, params.doctorUserId],
      );
      if (dupReg.rows.length > 0) {
        throw new OwnerPortalError(
          409,
          "REGISTRATION_NUMBER_IN_USE",
          "Registration number already assigned",
          "Another doctor account already uses that medical/dental registration number.",
        );
      }

      await client.query(
        `insert into public.doctor_profiles
           (user_id, full_name, registration_number, discipline, specialty, verification_status, verified_at)
         values ($1, $2, $3, $4, $5, 'verified', now())
         on conflict (user_id) do update
           set full_name = excluded.full_name,
               specialty = excluded.specialty,
               verification_status = 'verified',
               updated_at = now()`,
        [
          params.doctorUserId,
          params.fullName,
          params.registrationNumber,
          params.discipline,
          params.specialty,
        ],
      );

      const memRes = await client.query<{ id: string; joined_at: Date }>(
        `insert into public.clinic_memberships (clinic_id, user_id, role_code, status)
         values ($1::uuid, $2, 'doctor', 'active')
         on conflict (clinic_id, user_id) do update
           set role_code = 'doctor', status = 'active', revoked_at = null
         returning id, joined_at`,
        [params.clinicId, params.doctorUserId],
      );
      const mem = memRes.rows[0]!;

      await client.query(
        `insert into public.audit_logs
           (request_contour, actor_user_id, clinic_id, action, resource_type, resource_id, outcome, request_id, client_ip, metadata_json)
         values ('tenant_staff', $1, $2::uuid, 'owner.doctor.onboard', 'clinic_membership', $3, 'success', $4, $5, $6::jsonb)`,
        [
          params.ownerUserId,
          params.clinicId,
          mem.id,
          params.requestId,
          params.clientIp,
          JSON.stringify(sanitizeAuditMetadata({ discipline: params.discipline })),
        ],
      );

      await client.query("commit");
      return {
        membership_id: mem.id,
        clinic_id: params.clinicId,
        user_id: params.doctorUserId,
        full_name: params.fullName,
        role_code: "doctor",
        status: "active",
        registration_or_license: params.registrationNumber,
        discipline: params.discipline,
        specialty: params.specialty,
        joined_at: toIso(mem.joined_at),
      };
    } catch (err) {
      await client.query("rollback").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async onboardStaffToFacility(params: {
    ownerUserId: string;
    clinicId: string;
    staffUserId: string;
    fullName: string;
    staffRole: OnboardableStaffRole;
    licenseNumber: string | null;
    requestId: string;
    clientIp: string | null;
  }): Promise<FacilityRosterMemberDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("begin");
      await this.assertActiveFacilityOwner(client, params.ownerUserId, params.clinicId);

      await client.query(
        `insert into public.staff_profiles
           (user_id, full_name, staff_role, license_number, verification_status)
         values ($1, $2, $3, $4, 'verified')
         on conflict (user_id) do update
           set full_name = excluded.full_name,
               staff_role = excluded.staff_role,
               license_number = excluded.license_number,
               verification_status = 'verified',
               updated_at = now()`,
        [params.staffUserId, params.fullName, params.staffRole, params.licenseNumber],
      );

      const memRes = await client.query<{ id: string; joined_at: Date }>(
        `insert into public.clinic_memberships (clinic_id, user_id, role_code, status)
         values ($1::uuid, $2, $3, 'active')
         on conflict (clinic_id, user_id) do update
           set role_code = excluded.role_code, status = 'active', revoked_at = null
         returning id, joined_at`,
        [params.clinicId, params.staffUserId, params.staffRole],
      );
      const mem = memRes.rows[0]!;

      await client.query(
        `insert into public.audit_logs
           (request_contour, actor_user_id, clinic_id, action, resource_type, resource_id, outcome, request_id, client_ip, metadata_json)
         values ('tenant_staff', $1, $2::uuid, 'owner.staff.onboard', 'clinic_membership', $3, 'success', $4, $5, $6::jsonb)`,
        [
          params.ownerUserId,
          params.clinicId,
          mem.id,
          params.requestId,
          params.clientIp,
          JSON.stringify(sanitizeAuditMetadata({ staff_role: params.staffRole })),
        ],
      );

      await client.query("commit");
      return {
        membership_id: mem.id,
        clinic_id: params.clinicId,
        user_id: params.staffUserId,
        full_name: params.fullName,
        role_code: params.staffRole,
        status: "active",
        registration_or_license: params.licenseNumber,
        discipline: null,
        specialty: null,
        joined_at: toIso(mem.joined_at),
      };
    } catch (err) {
      await client.query("rollback").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async updateFacilityMemberStatus(params: {
    ownerUserId: string;
    clinicId: string;
    membershipId: string;
    status: "active" | "suspended" | "revoked";
    requestId: string;
    clientIp: string | null;
  }): Promise<FacilityRosterMemberDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("begin");
      await this.assertActiveFacilityOwner(client, params.ownerUserId, params.clinicId);

      // Serialize owner status changes per clinic to prevent removing the last active owner
      await client.query(`select pg_advisory_xact_lock(hashtext('clinic_owner:' || $1))`, [
        params.clinicId,
      ]);

      const found = await client.query<{
        id: string;
        user_id: string;
        role_code: string;
        status: "active" | "suspended" | "revoked";
        joined_at: Date;
        full_name: string | null;
        registration_or_license: string | null;
        discipline: string | null;
        specialty: string | null;
      }>(
        `select
           cm.id, cm.user_id, cm.role_code, cm.status, cm.joined_at,
           coalesce(dp.full_name, sp.full_name, op.full_name, 'Staff Member') as full_name,
           coalesce(dp.registration_number, sp.license_number) as registration_or_license,
           dp.discipline,
           dp.specialty
         from public.clinic_memberships cm
         left join public.doctor_profiles dp on dp.user_id = cm.user_id
         left join public.staff_profiles sp on sp.user_id = cm.user_id
         left join public.clinic_owner_profiles op on op.user_id = cm.user_id
         where cm.id = $1::uuid and cm.clinic_id = $2::uuid
         for update of cm`,
        [params.membershipId, params.clinicId],
      );
      const target = found.rows[0];
      if (!target) {
        throw new OwnerPortalError(
          404,
          "MEMBERSHIP_NOT_FOUND",
          "Staff membership not found",
          "No matching staff membership exists in this facility.",
        );
      }

      if (target.role_code === "clinic_owner" && params.status !== "active") {
        const ownersCountRes = await client.query<{ cnt: string }>(
          `select count(*) as cnt
           from public.clinic_memberships
           where clinic_id = $1::uuid and role_code = 'clinic_owner' and status = 'active'`,
          [params.clinicId],
        );
        if (Number(ownersCountRes.rows[0]?.cnt ?? 0) <= 1) {
          throw new OwnerPortalError(
            409,
            "LAST_ACTIVE_OWNER_REQUIRED",
            "Cannot remove last active facility owner",
            "Every clinic or hospital must retain at least one active clinic owner.",
          );
        }
      }

      await client.query(
        `update public.clinic_memberships
         set status = $2::text,
             revoked_at = case when $2::text = 'active' then null else now() end
         where id = $1::uuid`,
        [target.id, params.status],
      );

      // Immediately terminate active doctor clinic shift lease if doctor is suspended/revoked
      if (target.role_code === "doctor" && params.status !== "active") {
        await client.query(
          `update public.doctor_active_clinic_sessions
           set released_at = now()
           where user_id = $1 and clinic_id = $2::uuid and released_at is null`,
          [target.user_id, params.clinicId],
        );
      }

      await client.query(
        `insert into public.audit_logs
           (request_contour, actor_user_id, clinic_id, action, resource_type, resource_id, outcome, request_id, client_ip, metadata_json)
         values ('tenant_staff', $1, $2::uuid, 'owner.member.status_update', 'clinic_membership', $3, 'success', $4, $5, $6::jsonb)`,
        [
          params.ownerUserId,
          params.clinicId,
          target.id,
          params.requestId,
          params.clientIp,
          JSON.stringify(
            sanitizeAuditMetadata({
              role_code: target.role_code,
              previous_status: target.status,
              next_status: params.status,
            }),
          ),
        ],
      );

      await client.query("commit");
      return {
        membership_id: target.id,
        clinic_id: params.clinicId,
        user_id: target.user_id,
        full_name: target.full_name ?? "Staff Member",
        role_code: target.role_code,
        status: params.status,
        registration_or_license: target.registration_or_license,
        discipline: target.discipline,
        specialty: target.specialty,
        joined_at: toIso(target.joined_at),
      };
    } catch (err) {
      await client.query("rollback").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
}
