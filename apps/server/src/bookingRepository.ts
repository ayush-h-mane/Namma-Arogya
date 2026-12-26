/**
 * Track C (V2 Phase 1) — Participating Clinic Directory, Patient Self-Service Appointment Booking
 * & Doctor Active-Clinic Appointment Queue Repository (PostgreSQL 17).
 *
 * Security invariants:
 * - Directory exposes ONLY public clinic metadata and verified doctor clinical profiles (zero emails/phones).
 * - Atomic per-doctor advisory transaction lock (`pg_advisory_xact_lock`) prevents overlapping double-bookings (`409`).
 * - Patients can ONLY book for themselves and cancel their own `scheduled` appointments.
 * - Doctors can ONLY view/update appointments scoped to their active clinic & own `doctor_user_id`.
 * - Every booking, cancellation, and status transition writes an immutable zero-PHI `audit_logs` entry.
 */

import { createDatabaseConnector } from "@aws-amplifygen3/db-js";
import pg from "pg";

import type { AppointmentDTO } from "./clinicalRepository.js";
import { sanitizeAuditMetadata } from "./schemas.js";

export interface DirectoryDoctorDTO {
  readonly doctor_user_id: string;
  readonly full_name: string;
  readonly registration_number: string;
  readonly discipline: "medical" | "dental";
  readonly specialty: string;
}

export interface DirectoryClinicDTO {
  readonly clinic_id: string;
  readonly clinic_slug: string;
  readonly clinic_code: string;
  readonly clinic_name: string;
  readonly city: string;
  readonly state: string;
  readonly doctors: DirectoryDoctorDTO[];
}

export interface DoctorQueueAppointmentDTO extends AppointmentDTO {
  readonly patient_name: string;
  readonly patient_namma_arogya_id: string;
  readonly booked_by_role: "doctor" | "patient" | "receptionist";
  readonly cancellation_reason: string | null;
  readonly queue_token: string | null;
  readonly checked_in_at: string | null;
}

export class BookingError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly title: string,
    message: string,
  ) {
    super(message);
    this.name = "BookingError";
  }
}

export interface BookingRepository {
  listParticipatingClinics(): Promise<DirectoryClinicDTO[]>;

  bookPatientAppointment(params: {
    patientUserId: string;
    clinicId: string;
    doctorUserId: string;
    scheduledStartAt: string;
    scheduledEndAt: string;
    visitType: "consultation" | "follow_up" | "dental_procedure" | "review";
    notes: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<AppointmentDTO & { booked_by_role: "patient" }>;

  cancelPatientAppointment(params: {
    patientUserId: string;
    appointmentId: string;
    reason?: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<AppointmentDTO>;

  listDoctorClinicQueue(params: {
    doctorUserId: string;
    clinicId: string;
  }): Promise<DoctorQueueAppointmentDTO[]>;

  updateDoctorAppointmentStatus(params: {
    doctorUserId: string;
    clinicId: string;
    appointmentId: string;
    status: "completed" | "cancelled";
    reason?: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<DoctorQueueAppointmentDTO>;
}

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

export class PostgresBookingRepository implements BookingRepository {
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

  async listParticipatingClinics(): Promise<DirectoryClinicDTO[]> {
    const pool = await this.getPool();
    const res = await pool.query<{
      clinic_id: string;
      clinic_slug: string;
      clinic_code: string;
      clinic_name: string;
      city: string;
      state: string;
      doctor_user_id: string;
      doctor_full_name: string;
      registration_number: string;
      discipline: "medical" | "dental";
      specialty: string;
    }>(
      `select
         c.id as clinic_id,
         c.slug as clinic_slug,
         c.clinic_code,
         c.name as clinic_name,
         c.city,
         c.state,
         dp.user_id as doctor_user_id,
         dp.full_name as doctor_full_name,
         dp.registration_number,
         dp.discipline,
         dp.specialty
       from public.clinics c
       join public.clinic_memberships cm
         on cm.clinic_id = c.id and cm.status = 'active' and cm.role_code = 'doctor'
       join public.doctor_profiles dp
         on dp.user_id = cm.user_id and dp.verification_status = 'verified'
       where c.status = 'active'
       order by c.name asc, dp.full_name asc`,
    );

    const byClinic = new Map<string, DirectoryClinicDTO>();
    for (const row of res.rows) {
      let entry = byClinic.get(row.clinic_id);
      if (!entry) {
        entry = {
          clinic_id: row.clinic_id,
          clinic_slug: row.clinic_slug,
          clinic_code: row.clinic_code,
          clinic_name: row.clinic_name,
          city: row.city,
          state: row.state,
          doctors: [],
        };
        byClinic.set(row.clinic_id, entry);
      }
      entry.doctors.push({
        doctor_user_id: row.doctor_user_id,
        full_name: row.doctor_full_name,
        registration_number: row.registration_number,
        discipline: row.discipline,
        specialty: row.specialty,
      });
    }
    return Array.from(byClinic.values());
  }

  async bookPatientAppointment(params: {
    patientUserId: string;
    clinicId: string;
    doctorUserId: string;
    scheduledStartAt: string;
    scheduledEndAt: string;
    visitType: "consultation" | "follow_up" | "dental_procedure" | "review";
    notes: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<AppointmentDTO & { booked_by_role: "patient" }> {
    const startMs = new Date(params.scheduledStartAt).getTime();
    const endMs = new Date(params.scheduledEndAt).getTime();
    const nowMs = Date.now();
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
      throw new BookingError(
        422,
        "INVALID_APPOINTMENT_WINDOW",
        "Invalid appointment time",
        "Appointment end time must be after the start time.",
      );
    }
    if (startMs < nowMs - 60_000) {
      throw new BookingError(
        422,
        "APPOINTMENT_IN_PAST",
        "Appointment must be in the future",
        "Please select a future date and time for your appointment.",
      );
    }
    if (startMs > nowMs + 90 * 86_400_000) {
      throw new BookingError(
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

      const patRes = await client.query<{ id: string }>(
        `select id from public.patients where user_id = $1 and status = 'active' limit 1`,
        [params.patientUserId],
      );
      const patientId = patRes.rows[0]?.id;
      if (!patientId) {
        throw new BookingError(
          404,
          "PATIENT_PROFILE_NOT_FOUND",
          "Patient profile required",
          "No active Namma Arogya patient profile exists for this account.",
        );
      }

      const affRes = await client.query<{
        clinic_name: string;
        clinic_city: string;
        doctor_name: string;
        doctor_specialty: string;
      }>(
        `select
           c.name as clinic_name,
           c.city as clinic_city,
           dp.full_name as doctor_name,
           dp.specialty as doctor_specialty
         from public.clinics c
         join public.clinic_memberships cm
           on cm.clinic_id = c.id
          and cm.user_id = $2
          and cm.status = 'active'
          and cm.role_code = 'doctor'
         join public.doctor_profiles dp
           on dp.user_id = cm.user_id and dp.verification_status = 'verified'
         where c.id = $1::uuid and c.status = 'active'
         limit 1`,
        [params.clinicId, params.doctorUserId],
      );
      const affiliation = affRes.rows[0];
      if (!affiliation) {
        throw new BookingError(
          404,
          "DOCTOR_OR_CLINIC_NOT_AVAILABLE",
          "Doctor unavailable at selected clinic",
          "The selected doctor is not currently active at this participating clinic.",
        );
      }

      // Serialize concurrent slot bookings for this doctor across all clinics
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
        throw new BookingError(
          409,
          "APPOINTMENT_SLOT_CONFLICT",
          "Selected time slot is already booked",
          "This doctor already has a scheduled appointment during the selected time. Please pick another time.",
        );
      }

      const inserted = await client.query<{
        id: string;
        scheduled_start_at: Date;
        scheduled_end_at: Date;
        visit_type: "consultation" | "follow_up" | "dental_procedure" | "review";
        status: "scheduled" | "completed" | "cancelled";
        notes: string;
        created_at: Date;
      }>(
        `insert into public.appointments
           (patient_id, clinic_id, doctor_user_id, scheduled_start_at, scheduled_end_at, visit_type, status, notes, booked_by_role)
         values ($1::uuid, $2::uuid, $3, $4::timestamptz, $5::timestamptz, $6, 'scheduled', $7, 'patient')
         returning id, scheduled_start_at, scheduled_end_at, visit_type, status, notes, created_at`,
        [
          patientId,
          params.clinicId,
          params.doctorUserId,
          params.scheduledStartAt,
          params.scheduledEndAt,
          params.visitType,
          params.notes,
        ],
      );
      const row = inserted.rows[0]!;

      await client.query(
        `insert into public.audit_logs
           (request_contour, actor_user_id, clinic_id, patient_id, action, resource_type, resource_id, outcome, request_id, client_ip, metadata_json)
         values ('patient_portal', $1, $2::uuid, $3::uuid, 'patient.appointment.book', 'appointment', $4, 'success', $5, $6, $7::jsonb)`,
        [
          params.patientUserId,
          params.clinicId,
          patientId,
          row.id,
          params.requestId,
          params.clientIp,
          JSON.stringify(
            sanitizeAuditMetadata({
              visit_type: params.visitType,
              booked_by_role: "patient",
            }),
          ),
        ],
      );

      await client.query("commit");
      return {
        id: row.id,
        patient_id: patientId,
        clinic_id: params.clinicId,
        clinic_name: affiliation.clinic_name,
        clinic_city: affiliation.clinic_city,
        doctor_user_id: params.doctorUserId,
        doctor_name: affiliation.doctor_name,
        doctor_specialty: affiliation.doctor_specialty,
        encounter_id: null,
        scheduled_start_at: toIso(row.scheduled_start_at),
        scheduled_end_at: toIso(row.scheduled_end_at),
        visit_type: row.visit_type,
        status: row.status,
        queue_token: null,
        checked_in_at: null,
        notes: row.notes,
        created_at: toIso(row.created_at),
        booked_by_role: "patient",
      };
    } catch (err) {
      await client.query("rollback").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async cancelPatientAppointment(params: {
    patientUserId: string;
    appointmentId: string;
    reason?: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<AppointmentDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("begin");
      const found = await client.query<{
        id: string;
        patient_id: string;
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
        status: "scheduled" | "checked_in" | "completed" | "cancelled" | "no_show";
        queue_token: string | null;
        checked_in_at: Date | null;
        notes: string;
        created_at: Date;
      }>(
        `select
           a.id, a.patient_id, a.clinic_id, c.name as clinic_name, c.city as clinic_city,
           a.doctor_user_id, dp.full_name as doctor_name, dp.specialty as doctor_specialty,
           a.encounter_id, a.scheduled_start_at, a.scheduled_end_at, a.visit_type, a.status,
           a.queue_token, a.checked_in_at, a.notes, a.created_at
         from public.appointments a
         join public.patients p on p.id = a.patient_id and p.user_id = $2
         join public.clinics c on c.id = a.clinic_id
         join public.doctor_profiles dp on dp.user_id = a.doctor_user_id
         where a.id = $1::uuid
         for update of a`,
        [params.appointmentId, params.patientUserId],
      );
      const row = found.rows[0];
      if (!row) {
        throw new BookingError(
          404,
          "APPOINTMENT_NOT_FOUND",
          "Appointment not found",
          "No matching appointment was found for your account.",
        );
      }
      if (row.status !== "scheduled") {
        throw new BookingError(
          409,
          "APPOINTMENT_NOT_CANCELLABLE",
          "Appointment cannot be cancelled",
          `Appointments with status '${row.status}' cannot be cancelled.`,
        );
      }

      await client.query(
        `update public.appointments
         set status = 'cancelled', cancellation_reason = $2, updated_at = now()
         where id = $1::uuid`,
        [row.id, params.reason?.trim() || "Cancelled by patient"],
      );

      await client.query(
        `insert into public.audit_logs
           (request_contour, actor_user_id, clinic_id, patient_id, action, resource_type, resource_id, outcome, request_id, client_ip, metadata_json)
         values ('patient_portal', $1, $2::uuid, $3::uuid, 'patient.appointment.cancel', 'appointment', $4, 'success', $5, $6, $7::jsonb)`,
        [
          params.patientUserId,
          row.clinic_id,
          row.patient_id,
          row.id,
          params.requestId,
          params.clientIp,
          JSON.stringify(sanitizeAuditMetadata({ previous_status: row.status })),
        ],
      );

      await client.query("commit");
      return {
        id: row.id,
        patient_id: row.patient_id,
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
        status: "cancelled",
        queue_token: row.queue_token,
        checked_in_at: row.checked_in_at ? toIso(row.checked_in_at) : null,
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

  async listDoctorClinicQueue(params: {
    doctorUserId: string;
    clinicId: string;
  }): Promise<DoctorQueueAppointmentDTO[]> {
    const pool = await this.getPool();
    const res = await pool.query<{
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
      status: "scheduled" | "checked_in" | "completed" | "cancelled" | "no_show";
      notes: string;
      booked_by_role: "doctor" | "patient" | "receptionist";
      cancellation_reason: string | null;
      queue_token: string | null;
      checked_in_at: Date | null;
      created_at: Date;
    }>(
      `select
         a.id, a.patient_id, p.full_name as patient_name, p.namma_arogya_id as patient_namma_arogya_id,
         a.clinic_id, c.name as clinic_name, c.city as clinic_city,
         a.doctor_user_id, dp.full_name as doctor_name, dp.specialty as doctor_specialty,
         a.encounter_id, a.scheduled_start_at, a.scheduled_end_at, a.visit_type, a.status,
         a.notes, a.booked_by_role, a.cancellation_reason, a.queue_token, a.checked_in_at, a.created_at
       from public.appointments a
       join public.patients p on p.id = a.patient_id
       join public.clinics c on c.id = a.clinic_id
       join public.doctor_profiles dp on dp.user_id = a.doctor_user_id
       where a.clinic_id = $1::uuid and a.doctor_user_id = $2
       order by
         case when a.status = 'checked_in' then 0 when a.status = 'scheduled' then 1 else 2 end,
         coalesce(a.checked_in_at, a.scheduled_start_at) asc
       limit 50`,
      [params.clinicId, params.doctorUserId],
    );

    return res.rows.map((r) => ({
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
      notes: r.notes,
      booked_by_role: r.booked_by_role,
      cancellation_reason: r.cancellation_reason,
      queue_token: r.queue_token,
      checked_in_at: r.checked_in_at ? toIso(r.checked_in_at) : null,
      created_at: toIso(r.created_at),
    }));
  }

  async updateDoctorAppointmentStatus(params: {
    doctorUserId: string;
    clinicId: string;
    appointmentId: string;
    status: "completed" | "cancelled";
    reason?: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<DoctorQueueAppointmentDTO> {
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
        status: "scheduled" | "checked_in" | "completed" | "cancelled" | "no_show";
        notes: string;
        booked_by_role: "doctor" | "patient" | "receptionist";
        cancellation_reason: string | null;
        queue_token: string | null;
        checked_in_at: Date | null;
        created_at: Date;
      }>(
        `select
           a.id, a.patient_id, p.full_name as patient_name, p.namma_arogya_id as patient_namma_arogya_id,
           a.clinic_id, c.name as clinic_name, c.city as clinic_city,
           a.doctor_user_id, dp.full_name as doctor_name, dp.specialty as doctor_specialty,
           a.encounter_id, a.scheduled_start_at, a.scheduled_end_at, a.visit_type, a.status,
           a.notes, a.booked_by_role, a.cancellation_reason, a.queue_token, a.checked_in_at, a.created_at
         from public.appointments a
         join public.patients p on p.id = a.patient_id
         join public.clinics c on c.id = a.clinic_id
         join public.doctor_profiles dp on dp.user_id = a.doctor_user_id
         where a.id = $1::uuid and a.clinic_id = $2::uuid and a.doctor_user_id = $3
         for update of a`,
        [params.appointmentId, params.clinicId, params.doctorUserId],
      );
      const row = found.rows[0];
      if (!row) {
        throw new BookingError(
          404,
          "APPOINTMENT_NOT_FOUND",
          "Appointment not found",
          "No matching appointment exists in your active clinic queue.",
        );
      }
      if (row.status !== "scheduled" && row.status !== "checked_in") {
        throw new BookingError(
          409,
          "APPOINTMENT_ALREADY_FINAL",
          "Appointment already finalized",
          `Appointment is already '${row.status}'.`,
        );
      }

      const nextReason =
        params.status === "cancelled" ? params.reason?.trim() || "Cancelled by doctor" : null;
      await client.query(
        `update public.appointments
         set status = $2, cancellation_reason = $3, updated_at = now()
         where id = $1::uuid`,
        [row.id, params.status, nextReason],
      );

      await client.query(
        `insert into public.audit_logs
           (request_contour, actor_user_id, clinic_id, patient_id, action, resource_type, resource_id, outcome, request_id, client_ip, metadata_json)
         values ('tenant_staff', $1, $2::uuid, $3::uuid, 'doctor.appointment.status_update', 'appointment', $4, 'success', $5, $6, $7::jsonb)`,
        [
          params.doctorUserId,
          params.clinicId,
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
        notes: row.notes,
        booked_by_role: row.booked_by_role,
        cancellation_reason: nextReason,
        queue_token: row.queue_token,
        checked_in_at: row.checked_in_at ? toIso(row.checked_in_at) : null,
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
