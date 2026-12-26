/**
 * Track C (Module 4) — Receptionist / Front-Desk Check-In & Appointment Queue Repository.
 *
 * Privacy & security invariants:
 * - Receptionists must hold a verified `staff_profiles` row (`staff_role = 'receptionist'`) and an
 *   active `receptionist` membership in `public.clinic_memberships`.
 * - Patient lookup returns ONLY minimal desk identity (`patient_id`, `namma_arogya_id`, `full_name`,
 *   `preferred_locale`). ZERO diagnoses, chief complaints, examinations, private clinical notes,
 *   history, surgeries, prescriptions, diagnostic reports, vitals, phone numbers, email, or address.
 * - Walk-in and scheduled check-ins acquire an atomic daily per-clinic advisory lock
 *   (`pg_advisory_xact_lock`) to assign unique sequential tokens (`Q-001`, `Q-002`, ...) in IST.
 * - Appointment slot overlaps are serialized per doctor (`pg_advisory_xact_lock`) so checked-in and
 *   scheduled slots never double-book (`409 APPOINTMENT_SLOT_CONFLICT`).
 * - Every lookup, desk booking, check-in, and status change writes a zero-PHI `audit_logs` row.
 */

import { createDatabaseConnector } from "@aws-amplifygen3/db-js";
import pg from "pg";

import { isValidNammaArogyaPatientId, normalizeNammaArogyaPatientId } from "./patientId.js";
import { sanitizeAuditMetadata } from "./schemas.js";

export type ReceptionAppointmentStatus =
  | "scheduled"
  | "checked_in"
  | "completed"
  | "cancelled"
  | "no_show";

export interface ReceptionistProfileDTO {
  readonly user_id: string;
  readonly full_name: string;
  readonly staff_role: "receptionist";
  readonly license_number: string | null;
  readonly verification_status: string;
}

export interface ReceptionClinicMembershipDTO {
  readonly membership_id: string;
  readonly clinic_id: string;
  readonly clinic_name: string;
  readonly clinic_slug: string;
  readonly city: string;
}

export interface ReceptionClinicDoctorDTO {
  readonly clinic_id: string;
  readonly doctor_user_id: string;
  readonly full_name: string;
  readonly registration_number: string;
  readonly discipline: "medical" | "dental";
  readonly specialty: string;
}

export interface ReceptionQueueAppointmentDTO {
  readonly id: string;
  readonly patient_id: string;
  readonly patient_name: string;
  readonly patient_namma_arogya_id: string;
  readonly clinic_id: string;
  readonly clinic_name: string;
  readonly clinic_city: string;
  readonly doctor_user_id: string;
  readonly doctor_name: string;
  readonly doctor_specialty: string;
  readonly encounter_id: string | null;
  readonly scheduled_start_at: string;
  readonly scheduled_end_at: string;
  readonly visit_type: "consultation" | "follow_up" | "dental_procedure" | "review";
  readonly status: ReceptionAppointmentStatus;
  readonly booked_by_role: "doctor" | "patient" | "receptionist";
  readonly cancellation_reason: string | null;
  readonly queue_token: string | null;
  readonly checked_in_at: string | null;
  readonly checked_in_by_name: string | null;
  readonly notes: string;
  readonly created_at: string;
}

export interface ReceptionPatientLookupDTO {
  readonly patient_id: string;
  readonly namma_arogya_id: string;
  readonly full_name: string;
  readonly preferred_locale: "en" | "kn";
}

export interface ReceptionWorkspaceDTO {
  readonly receptionist: ReceptionistProfileDTO;
  readonly clinics: ReceptionClinicMembershipDTO[];
  readonly doctors: ReceptionClinicDoctorDTO[];
  readonly queue: ReceptionQueueAppointmentDTO[];
}

export class ReceptionPortalError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly title: string,
    message: string,
  ) {
    super(message);
    this.name = "ReceptionPortalError";
  }
}

export interface ReceptionRepository {
  getReceptionistContext(userId: string): Promise<{
    profile: ReceptionistProfileDTO | null;
    clinics: ReceptionClinicMembershipDTO[];
  }>;

  getReceptionWorkspace(userId: string, clinicId?: string): Promise<ReceptionWorkspaceDTO>;

  lookupPatientForDesk(params: {
    receptionistUserId: string;
    clinicId: string;
    nammaArogyaId: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<ReceptionPatientLookupDTO>;

  bookAppointmentAtDesk(params: {
    receptionistUserId: string;
    clinicId: string;
    nammaArogyaId: string;
    doctorUserId: string;
    scheduledStartAt: string;
    scheduledEndAt: string;
    visitType: "consultation" | "follow_up" | "dental_procedure" | "review";
    notes: string;
    checkInImmediately: boolean;
    requestId: string;
    clientIp: string | null;
  }): Promise<ReceptionQueueAppointmentDTO>;

  checkInAppointment(params: {
    receptionistUserId: string;
    appointmentId: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<ReceptionQueueAppointmentDTO>;

  updateAppointmentStatusAtDesk(params: {
    receptionistUserId: string;
    appointmentId: string;
    status: "cancelled" | "no_show";
    reason?: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<ReceptionQueueAppointmentDTO>;
}

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

function formatQueueToken(seq: number): string {
  return `Q-${String(seq).padStart(3, "0")}`;
}

export class PostgresReceptionRepository implements ReceptionRepository {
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

  private async allocateDailyQueueToken(
    client: pg.PoolClient,
    clinicId: string,
  ): Promise<{ queueToken: string; checkinDate: string }> {
    const dateRes = await client.query<{ ist_date: string }>(
      `select ((now() at time zone 'Asia/Kolkata')::date)::text as ist_date`,
    );
    const checkinDate = dateRes.rows[0]!.ist_date;
    await client.query(`select pg_advisory_xact_lock(hashtext('queue:' || $1 || ':' || $2))`, [
      clinicId,
      checkinDate,
    ]);
    const maxRes = await client.query<{ next_seq: number }>(
      `select
         coalesce(
           max(
             case
               when queue_token ~ '^Q-[0-9]+$' then substring(queue_token from 3)::int
               else 0
             end
           ),
           0
         ) + 1 as next_seq
       from public.appointments
       where clinic_id = $1::uuid
         and checkin_date = $2::date`,
      [clinicId, checkinDate],
    );
    const nextSeq = Number(maxRes.rows[0]?.next_seq ?? 1);
    return { queueToken: formatQueueToken(nextSeq), checkinDate };
  }

  async getReceptionistContext(userId: string): Promise<{
    profile: ReceptionistProfileDTO | null;
    clinics: ReceptionClinicMembershipDTO[];
  }> {
    const pool = await this.getPool();
    const profRes = await pool.query<ReceptionistProfileDTO>(
      `select user_id, full_name, staff_role, license_number, verification_status
       from public.staff_profiles
       where user_id = $1 and staff_role = 'receptionist'
       limit 1`,
      [userId],
    );
    const profile = profRes.rows[0] ?? null;
    if (!profile) return { profile: null, clinics: [] };

    const clinRes = await pool.query<ReceptionClinicMembershipDTO>(
      `select
         cm.id as membership_id,
         c.id as clinic_id,
         c.name as clinic_name,
         c.slug as clinic_slug,
         c.city
       from public.clinic_memberships cm
       join public.clinics c on c.id = cm.clinic_id and c.status = 'active'
       where cm.user_id = $1 and cm.role_code = 'receptionist' and cm.status = 'active'
       order by c.name asc`,
      [userId],
    );
    return { profile, clinics: clinRes.rows };
  }

  async getReceptionWorkspace(userId: string, clinicId?: string): Promise<ReceptionWorkspaceDTO> {
    const ctx = await this.getReceptionistContext(userId);
    if (!ctx.profile || ctx.profile.verification_status !== "verified" || ctx.clinics.length === 0) {
      throw new ReceptionPortalError(
        403,
        "RECEPTIONIST_ACCOUNT_REQUIRED",
        "Verified clinic receptionist required",
        "An active receptionist assignment is required to access the Reception Portal.",
      );
    }
    const allowedIds = ctx.clinics.map((c) => c.clinic_id);
    const scopedClinicIds = clinicId
      ? allowedIds.includes(clinicId)
        ? [clinicId]
        : (() => {
            throw new ReceptionPortalError(
              403,
              "CLINIC_ACCESS_DENIED",
              "Clinic access denied",
              "You are not assigned as an active receptionist at that facility.",
            );
          })()
      : allowedIds;

    const pool = await this.getPool();
    const [doctorsRes, queueRes] = await Promise.all([
      pool.query<ReceptionClinicDoctorDTO>(
        `select
           cm.clinic_id,
           dp.user_id as doctor_user_id,
           dp.full_name,
           dp.registration_number,
           dp.discipline,
           dp.specialty
         from public.clinic_memberships cm
         join public.doctor_profiles dp
           on dp.user_id = cm.user_id and dp.verification_status = 'verified'
         where cm.clinic_id = any($1::uuid[])
           and cm.role_code = 'doctor'
           and cm.status = 'active'
         order by dp.full_name asc`,
        [scopedClinicIds],
      ),
      pool.query<{
        id: string;
        patient_id: string;
        patient_name: string;
        patient_namma_arogya_id: string;
        clinic_id: string;
        clinic_name: string;
        clinic_city: string;
        doctor_user_id: string;
        doctor_name: string;
        doctor_specialty: string;
        encounter_id: string | null;
        scheduled_start_at: Date;
        scheduled_end_at: Date;
        visit_type: "consultation" | "follow_up" | "dental_procedure" | "review";
        status: ReceptionAppointmentStatus;
        booked_by_role: "doctor" | "patient" | "receptionist";
        cancellation_reason: string | null;
        queue_token: string | null;
        checked_in_at: Date | null;
        checked_in_by_name: string | null;
        notes: string;
        created_at: Date;
      }>(
        `select
           a.id,
           a.patient_id,
           p.full_name as patient_name,
           p.namma_arogya_id as patient_namma_arogya_id,
           a.clinic_id,
           c.name as clinic_name,
           c.city as clinic_city,
           a.doctor_user_id,
           dp.full_name as doctor_name,
           dp.specialty as doctor_specialty,
           a.encounter_id,
           a.scheduled_start_at,
           a.scheduled_end_at,
           a.visit_type,
           a.status,
           a.booked_by_role,
           a.cancellation_reason,
           a.queue_token,
           a.checked_in_at,
           sp.full_name as checked_in_by_name,
           a.notes,
           a.created_at
         from public.appointments a
         join public.patients p on p.id = a.patient_id
         join public.clinics c on c.id = a.clinic_id
         join public.doctor_profiles dp on dp.user_id = a.doctor_user_id
         left join public.staff_profiles sp on sp.user_id = a.checked_in_by_user_id
         where a.clinic_id = any($1::uuid[])
         order by
           case a.status
             when 'checked_in' then 0
             when 'scheduled' then 1
             else 2
           end,
           case
             when a.status = 'checked_in' then coalesce(a.checked_in_at, a.scheduled_start_at)
             when a.status = 'scheduled' then a.scheduled_start_at
             else null
           end asc nulls last,
           a.scheduled_start_at desc
         limit 100`,
        [scopedClinicIds],
      ),
    ]);

    return {
      receptionist: ctx.profile,
      clinics: ctx.clinics,
      doctors: doctorsRes.rows,
      queue: queueRes.rows.map((r) => ({
        id: r.id,
        patient_id: r.patient_id,
        patient_name: r.patient_name,
        patient_namma_arogya_id: r.patient_namma_arogya_id,
        clinic_id: r.clinic_id,
        clinic_name: r.clinic_name,
        clinic_city: r.clinic_city,
        doctor_user_id: r.doctor_user_id,
        doctor_name: r.doctor_name,
        doctor_specialty: r.doctor_specialty,
        encounter_id: r.encounter_id,
        scheduled_start_at: toIso(r.scheduled_start_at),
        scheduled_end_at: toIso(r.scheduled_end_at),
        visit_type: r.visit_type,
        status: r.status,
        booked_by_role: r.booked_by_role,
        cancellation_reason: r.cancellation_reason,
        queue_token: r.queue_token,
        checked_in_at: r.checked_in_at ? toIso(r.checked_in_at) : null,
        checked_in_by_name: r.checked_in_by_name,
        notes: r.notes,
        created_at: toIso(r.created_at),
      })),
    };
  }

  async lookupPatientForDesk(params: {
    receptionistUserId: string;
    clinicId: string;
    nammaArogyaId: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<ReceptionPatientLookupDTO> {
    const ctx = await this.getReceptionistContext(params.receptionistUserId);
    const assignedClinic = ctx.clinics.find((c) => c.clinic_id === params.clinicId);
    if (!ctx.profile || ctx.profile.verification_status !== "verified" || !assignedClinic) {
      throw new ReceptionPortalError(
        403,
        "CLINIC_ACCESS_DENIED",
        "Clinic access denied",
        "You are not assigned as an active receptionist at the selected facility.",
      );
    }

    const normalized = normalizeNammaArogyaPatientId(params.nammaArogyaId);
    if (!normalized || !isValidNammaArogyaPatientId(normalized)) {
      throw new ReceptionPortalError(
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
      preferred_locale: "en" | "kn";
    }>(
      `select id, namma_arogya_id, full_name, preferred_locale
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
         values ('tenant_staff', $1, $2::uuid, 'reception.patient.lookup', 'patient_identity', 'denied', $3, $4, $5::jsonb)`,
        [
          params.receptionistUserId,
          params.clinicId,
          params.requestId,
          params.clientIp,
          JSON.stringify(sanitizeAuditMetadata({ found: false })),
        ],
      );
      throw new ReceptionPortalError(
        404,
        "PATIENT_NOT_FOUND",
        "Patient not found",
        "No active Namma Arogya patient matches that Patient ID.",
      );
    }

    await pool.query(
      `insert into public.audit_logs
         (request_contour, actor_user_id, clinic_id, patient_id, action, resource_type, resource_id, outcome, request_id, client_ip, metadata_json)
       values ('tenant_staff', $1, $2::uuid, $3::uuid, 'reception.patient.lookup', 'patient_identity', $3::uuid, 'success', $4, $5, $6::jsonb)`,
      [
        params.receptionistUserId,
        params.clinicId,
        patient.id,
        params.requestId,
        params.clientIp,
        JSON.stringify(sanitizeAuditMetadata({ found: true })),
      ],
    );

    return {
      patient_id: patient.id,
      namma_arogya_id: patient.namma_arogya_id,
      full_name: patient.full_name,
      preferred_locale: patient.preferred_locale,
    };
  }

  async bookAppointmentAtDesk(params: {
    receptionistUserId: string;
    clinicId: string;
    nammaArogyaId: string;
    doctorUserId: string;
    scheduledStartAt: string;
    scheduledEndAt: string;
    visitType: "consultation" | "follow_up" | "dental_procedure" | "review";
    notes: string;
    checkInImmediately: boolean;
    requestId: string;
    clientIp: string | null;
  }): Promise<ReceptionQueueAppointmentDTO> {
    const ctx = await this.getReceptionistContext(params.receptionistUserId);
    const assignedClinic = ctx.clinics.find((c) => c.clinic_id === params.clinicId);
    if (!ctx.profile || ctx.profile.verification_status !== "verified" || !assignedClinic) {
      throw new ReceptionPortalError(
        403,
        "CLINIC_ACCESS_DENIED",
        "Clinic access denied",
        "You are not assigned as an active receptionist at the selected facility.",
      );
    }

    const normalized = normalizeNammaArogyaPatientId(params.nammaArogyaId);
    if (!normalized || !isValidNammaArogyaPatientId(normalized)) {
      throw new ReceptionPortalError(
        422,
        "INVALID_PATIENT_ID_FORMAT",
        "Invalid Patient ID format",
        "Enter a valid Namma Arogya Patient ID (format NA-XXXX-XXXX-C).",
      );
    }

    const startMs = new Date(params.scheduledStartAt).getTime();
    const endMs = new Date(params.scheduledEndAt).getTime();
    const nowMs = Date.now();
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
      throw new ReceptionPortalError(
        422,
        "INVALID_APPOINTMENT_WINDOW",
        "Invalid appointment time",
        "Appointment end time must be after the start time.",
      );
    }
    if (startMs < nowMs - 15 * 60_000) {
      throw new ReceptionPortalError(
        422,
        "APPOINTMENT_IN_PAST",
        "Appointment cannot be in the past",
        "Front-desk walk-ins must start within 15 minutes of the current time or in the future.",
      );
    }
    if (startMs > nowMs + 90 * 86_400_000) {
      throw new ReceptionPortalError(
        422,
        "APPOINTMENT_TOO_FAR",
        "Appointment window exceeded",
        "Appointments can be booked up to 90 days in advance.",
      );
    }

    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("begin");

      const patRes = await client.query<{
        id: string;
        full_name: string;
        namma_arogya_id: string;
      }>(
        `select id, full_name, namma_arogya_id
         from public.patients
         where namma_arogya_id = $1 and status = 'active'
         limit 1`,
        [normalized],
      );
      const patient = patRes.rows[0];
      if (!patient) {
        throw new ReceptionPortalError(
          404,
          "PATIENT_NOT_FOUND",
          "Patient not found",
          "No active Namma Arogya patient matches that Patient ID.",
        );
      }

      const affRes = await client.query<{
        doctor_name: string;
        doctor_specialty: string;
      }>(
        `select
           dp.full_name as doctor_name,
           dp.specialty as doctor_specialty
         from public.clinic_memberships cm
         join public.doctor_profiles dp
           on dp.user_id = cm.user_id and dp.verification_status = 'verified'
         where cm.clinic_id = $1::uuid
           and cm.user_id = $2
           and cm.status = 'active'
           and cm.role_code = 'doctor'
         limit 1`,
        [params.clinicId, params.doctorUserId],
      );
      const doctor = affRes.rows[0];
      if (!doctor) {
        throw new ReceptionPortalError(
          404,
          "DOCTOR_OR_CLINIC_NOT_AVAILABLE",
          "Doctor unavailable at this clinic",
          "The selected doctor is not currently active at this facility.",
        );
      }

      await client.query(`select pg_advisory_xact_lock(hashtext('appt:' || $1))`, [
        params.doctorUserId,
      ]);

      const overlap = await client.query<{ id: string }>(
        `select id
         from public.appointments
         where doctor_user_id = $1
           and status in ('scheduled', 'checked_in')
           and scheduled_start_at < $3::timestamptz
           and scheduled_end_at > $2::timestamptz
         limit 1`,
        [params.doctorUserId, params.scheduledStartAt, params.scheduledEndAt],
      );
      if (overlap.rows.length > 0) {
        throw new ReceptionPortalError(
          409,
          "APPOINTMENT_SLOT_CONFLICT",
          "Selected time slot is already booked",
          "This doctor already has an active appointment during the selected time.",
        );
      }

      const tokenAllocation = params.checkInImmediately
        ? await this.allocateDailyQueueToken(client, params.clinicId)
        : null;

      const ins = await client.query<{
        id: string;
        scheduled_start_at: Date;
        scheduled_end_at: Date;
        visit_type: "consultation" | "follow_up" | "dental_procedure" | "review";
        status: ReceptionAppointmentStatus;
        checked_in_at: Date | null;
        queue_token: string | null;
        notes: string;
        created_at: Date;
      }>(
        tokenAllocation
          ? `insert into public.appointments
               (patient_id, clinic_id, doctor_user_id, scheduled_start_at, scheduled_end_at,
                visit_type, status, notes, booked_by_role, checked_in_at, checked_in_by_user_id,
                queue_token, checkin_date)
             values ($1::uuid, $2::uuid, $3, $4::timestamptz, $5::timestamptz,
                     $6, 'checked_in', $7, 'receptionist', now(), $8, $9, $10::date)
             returning id, scheduled_start_at, scheduled_end_at, visit_type, status,
                       checked_in_at, queue_token, notes, created_at`
          : `insert into public.appointments
               (patient_id, clinic_id, doctor_user_id, scheduled_start_at, scheduled_end_at,
                visit_type, status, notes, booked_by_role)
             values ($1::uuid, $2::uuid, $3, $4::timestamptz, $5::timestamptz,
                     $6, 'scheduled', $7, 'receptionist')
             returning id, scheduled_start_at, scheduled_end_at, visit_type, status,
                       checked_in_at, queue_token, notes, created_at`,
        tokenAllocation
          ? [
              patient.id,
              params.clinicId,
              params.doctorUserId,
              params.scheduledStartAt,
              params.scheduledEndAt,
              params.visitType,
              params.notes,
              params.receptionistUserId,
              tokenAllocation.queueToken,
              tokenAllocation.checkinDate,
            ]
          : [
              patient.id,
              params.clinicId,
              params.doctorUserId,
              params.scheduledStartAt,
              params.scheduledEndAt,
              params.visitType,
              params.notes,
            ],
      );
      const row = ins.rows[0]!;

      await client.query(
        `insert into public.audit_logs
           (request_contour, actor_user_id, clinic_id, patient_id, action, resource_type, resource_id, outcome, request_id, client_ip, metadata_json)
         values ('tenant_staff', $1, $2::uuid, $3::uuid, 'reception.appointment.book', 'appointment', $4::uuid, 'success', $5, $6, $7::jsonb)`,
        [
          params.receptionistUserId,
          params.clinicId,
          patient.id,
          row.id,
          params.requestId,
          params.clientIp,
          JSON.stringify(
            sanitizeAuditMetadata({
              visit_type: params.visitType,
              checked_in_immediately: params.checkInImmediately,
              booked_by_role: "receptionist",
            }),
          ),
        ],
      );

      await client.query("commit");
      return {
        id: row.id,
        patient_id: patient.id,
        patient_name: patient.full_name,
        patient_namma_arogya_id: patient.namma_arogya_id,
        clinic_id: params.clinicId,
        clinic_name: assignedClinic.clinic_name,
        clinic_city: assignedClinic.city,
        doctor_user_id: params.doctorUserId,
        doctor_name: doctor.doctor_name,
        doctor_specialty: doctor.doctor_specialty,
        encounter_id: null,
        scheduled_start_at: toIso(row.scheduled_start_at),
        scheduled_end_at: toIso(row.scheduled_end_at),
        visit_type: row.visit_type,
        status: row.status,
        booked_by_role: "receptionist",
        cancellation_reason: null,
        queue_token: row.queue_token,
        checked_in_at: row.checked_in_at ? toIso(row.checked_in_at) : null,
        checked_in_by_name: row.checked_in_at ? ctx.profile.full_name : null,
        notes: row.notes,
        created_at: toIso(row.created_at),
      };
    } catch (err) {
      await client.query("rollback").catch(() => undefined);
      const pgCode =
        typeof err === "object" && err !== null && "code" in err
          ? String((err as { code?: unknown }).code)
          : "";
      if (pgCode === "23505") {
        throw new ReceptionPortalError(
          409,
          "APPOINTMENT_SLOT_CONFLICT",
          "Selected time slot is already booked",
          "This doctor already has an active appointment at that time.",
        );
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async checkInAppointment(params: {
    receptionistUserId: string;
    appointmentId: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<ReceptionQueueAppointmentDTO> {
    const ctx = await this.getReceptionistContext(params.receptionistUserId);
    if (!ctx.profile || ctx.profile.verification_status !== "verified" || ctx.clinics.length === 0) {
      throw new ReceptionPortalError(
        403,
        "RECEPTIONIST_ACCOUNT_REQUIRED",
        "Verified receptionist required",
        "An active receptionist assignment is required.",
      );
    }

    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("begin");
      const found = await client.query<{
        id: string;
        patient_id: string;
        patient_name: string;
        patient_namma_arogya_id: string;
        clinic_id: string;
        clinic_name: string;
        clinic_city: string;
        doctor_user_id: string;
        doctor_name: string;
        doctor_specialty: string;
        encounter_id: string | null;
        scheduled_start_at: Date;
        scheduled_end_at: Date;
        visit_type: "consultation" | "follow_up" | "dental_procedure" | "review";
        status: ReceptionAppointmentStatus;
        booked_by_role: "doctor" | "patient" | "receptionist";
        cancellation_reason: string | null;
        notes: string;
        created_at: Date;
      }>(
        `select
           a.id,
           a.patient_id,
           p.full_name as patient_name,
           p.namma_arogya_id as patient_namma_arogya_id,
           a.clinic_id,
           c.name as clinic_name,
           c.city as clinic_city,
           a.doctor_user_id,
           dp.full_name as doctor_name,
           dp.specialty as doctor_specialty,
           a.encounter_id,
           a.scheduled_start_at,
           a.scheduled_end_at,
           a.visit_type,
           a.status,
           a.booked_by_role,
           a.cancellation_reason,
           a.notes,
           a.created_at
         from public.appointments a
         join public.patients p on p.id = a.patient_id
         join public.clinics c on c.id = a.clinic_id
         join public.doctor_profiles dp on dp.user_id = a.doctor_user_id
         where a.id = $1::uuid
         for update of a`,
        [params.appointmentId],
      );
      const row = found.rows[0];
      if (!row) {
        throw new ReceptionPortalError(
          404,
          "APPOINTMENT_NOT_FOUND",
          "Appointment not found",
          "No matching appointment was found.",
        );
      }
      if (!ctx.clinics.some((c) => c.clinic_id === row.clinic_id)) {
        throw new ReceptionPortalError(
          403,
          "CLINIC_ACCESS_DENIED",
          "Clinic access denied",
          "You are not assigned as an active receptionist at that clinic.",
        );
      }
      if (row.status !== "scheduled") {
        throw new ReceptionPortalError(
          409,
          "APPOINTMENT_NOT_CHECKIN_ELIGIBLE",
          "Appointment cannot be checked in",
          `Only scheduled appointments can be checked in (current status: '${row.status}').`,
        );
      }

      const { queueToken, checkinDate } = await this.allocateDailyQueueToken(
        client,
        row.clinic_id,
      );
      const upd = await client.query<{ checked_in_at: Date }>(
        `update public.appointments
         set status = 'checked_in',
             checked_in_at = now(),
             checked_in_by_user_id = $2,
             queue_token = $3,
             checkin_date = $4::date,
             updated_at = now()
         where id = $1::uuid
         returning checked_in_at`,
        [row.id, params.receptionistUserId, queueToken, checkinDate],
      );
      const checkedInAt = upd.rows[0]!.checked_in_at;

      await client.query(
        `insert into public.audit_logs
           (request_contour, actor_user_id, clinic_id, patient_id, action, resource_type, resource_id, outcome, request_id, client_ip, metadata_json)
         values ('tenant_staff', $1, $2::uuid, $3::uuid, 'reception.appointment.check_in', 'appointment', $4::uuid, 'success', $5, $6, $7::jsonb)`,
        [
          params.receptionistUserId,
          row.clinic_id,
          row.patient_id,
          row.id,
          params.requestId,
          params.clientIp,
          JSON.stringify(sanitizeAuditMetadata({ queue_token: queueToken })),
        ],
      );

      await client.query("commit");
      return {
        id: row.id,
        patient_id: row.patient_id,
        patient_name: row.patient_name,
        patient_namma_arogya_id: row.patient_namma_arogya_id,
        clinic_id: row.clinic_id,
        clinic_name: row.clinic_name,
        clinic_city: row.clinic_city,
        doctor_user_id: row.doctor_user_id,
        doctor_name: row.doctor_name,
        doctor_specialty: row.doctor_specialty,
        encounter_id: row.encounter_id,
        scheduled_start_at: toIso(row.scheduled_start_at),
        scheduled_end_at: toIso(row.scheduled_end_at),
        visit_type: row.visit_type,
        status: "checked_in",
        booked_by_role: row.booked_by_role,
        cancellation_reason: row.cancellation_reason,
        queue_token: queueToken,
        checked_in_at: toIso(checkedInAt),
        checked_in_by_name: ctx.profile.full_name,
        notes: row.notes,
        created_at: toIso(row.created_at),
      };
    } catch (err) {
      await client.query("rollback").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async updateAppointmentStatusAtDesk(params: {
    receptionistUserId: string;
    appointmentId: string;
    status: "cancelled" | "no_show";
    reason?: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<ReceptionQueueAppointmentDTO> {
    const ctx = await this.getReceptionistContext(params.receptionistUserId);
    if (!ctx.profile || ctx.profile.verification_status !== "verified" || ctx.clinics.length === 0) {
      throw new ReceptionPortalError(
        403,
        "RECEPTIONIST_ACCOUNT_REQUIRED",
        "Verified receptionist required",
        "An active receptionist assignment is required.",
      );
    }

    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("begin");
      const found = await client.query<{
        id: string;
        patient_id: string;
        patient_name: string;
        patient_namma_arogya_id: string;
        clinic_id: string;
        clinic_name: string;
        clinic_city: string;
        doctor_user_id: string;
        doctor_name: string;
        doctor_specialty: string;
        encounter_id: string | null;
        scheduled_start_at: Date;
        scheduled_end_at: Date;
        visit_type: "consultation" | "follow_up" | "dental_procedure" | "review";
        status: ReceptionAppointmentStatus;
        booked_by_role: "doctor" | "patient" | "receptionist";
        queue_token: string | null;
        checked_in_at: Date | null;
        checked_in_by_name: string | null;
        notes: string;
        created_at: Date;
      }>(
        `select
           a.id,
           a.patient_id,
           p.full_name as patient_name,
           p.namma_arogya_id as patient_namma_arogya_id,
           a.clinic_id,
           c.name as clinic_name,
           c.city as clinic_city,
           a.doctor_user_id,
           dp.full_name as doctor_name,
           dp.specialty as doctor_specialty,
           a.encounter_id,
           a.scheduled_start_at,
           a.scheduled_end_at,
           a.visit_type,
           a.status,
           a.booked_by_role,
           a.queue_token,
           a.checked_in_at,
           sp.full_name as checked_in_by_name,
           a.notes,
           a.created_at
         from public.appointments a
         join public.patients p on p.id = a.patient_id
         join public.clinics c on c.id = a.clinic_id
         join public.doctor_profiles dp on dp.user_id = a.doctor_user_id
         left join public.staff_profiles sp on sp.user_id = a.checked_in_by_user_id
         where a.id = $1::uuid
         for update of a`,
        [params.appointmentId],
      );
      const row = found.rows[0];
      if (!row) {
        throw new ReceptionPortalError(
          404,
          "APPOINTMENT_NOT_FOUND",
          "Appointment not found",
          "No matching appointment was found.",
        );
      }
      if (!ctx.clinics.some((c) => c.clinic_id === row.clinic_id)) {
        throw new ReceptionPortalError(
          403,
          "CLINIC_ACCESS_DENIED",
          "Clinic access denied",
          "You are not assigned as an active receptionist at that clinic.",
        );
      }
      if (row.status !== "scheduled" && row.status !== "checked_in") {
        throw new ReceptionPortalError(
          409,
          "APPOINTMENT_ALREADY_FINAL",
          "Appointment already finalized",
          `Appointment is already '${row.status}'.`,
        );
      }

      const nextReason =
        params.reason?.trim() ||
        (params.status === "no_show" ? "Marked no-show at front desk" : "Cancelled at front desk");

      await client.query(
        `update public.appointments
         set status = $2::varchar, cancellation_reason = $3::varchar, updated_at = now()
         where id = $1::uuid`,
        [row.id, params.status, nextReason],
      );

      await client.query(
        `insert into public.audit_logs
           (request_contour, actor_user_id, clinic_id, patient_id, action, resource_type, resource_id, outcome, request_id, client_ip, metadata_json)
         values ('tenant_staff', $1, $2::uuid, $3::uuid, 'reception.appointment.status_update', 'appointment', $4::uuid, 'success', $5, $6, $7::jsonb)`,
        [
          params.receptionistUserId,
          row.clinic_id,
          row.patient_id,
          row.id,
          params.requestId,
          params.clientIp,
          JSON.stringify(sanitizeAuditMetadata({ next_status: params.status })),
        ],
      );

      await client.query("commit");
      return {
        id: row.id,
        patient_id: row.patient_id,
        patient_name: row.patient_name,
        patient_namma_arogya_id: row.patient_namma_arogya_id,
        clinic_id: row.clinic_id,
        clinic_name: row.clinic_name,
        clinic_city: row.clinic_city,
        doctor_user_id: row.doctor_user_id,
        doctor_name: row.doctor_name,
        doctor_specialty: row.doctor_specialty,
        encounter_id: row.encounter_id,
        scheduled_start_at: toIso(row.scheduled_start_at),
        scheduled_end_at: toIso(row.scheduled_end_at),
        visit_type: row.visit_type,
        status: params.status,
        booked_by_role: row.booked_by_role,
        cancellation_reason: nextReason,
        queue_token: row.queue_token,
        checked_in_at: row.checked_in_at ? toIso(row.checked_in_at) : null,
        checked_in_by_name: row.checked_in_by_name,
        notes: row.notes,
        created_at: toIso(row.created_at),
      };
    } catch (err) {
      await client.query("rollback").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
}
