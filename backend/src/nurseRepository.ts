/**
 * Track C (Module 2) — Nurse Portal Repository (Care Task Queue & Append-Only Vitals Observations).
 *
 * Security invariants:
 * - Strictly clinic-scoped: nurses see ONLY tasks and vitals for clinics where they hold an
 *   active `nurse` membership.
 * - Zero access to doctor `private_clinical_notes`, diagnoses, prescriptions, or cross-clinic history.
 * - Vitals rows are append-only (enforced immutable by PG17 trigger `SQLSTATE 55000`).
 * - Every task assignment, task status transition, and vitals recording writes an immutable zero-PHI `audit_logs` row.
 */

import { createDatabaseConnector } from "@aws-amplifygen3/db-js";
import pg from "pg";

import { isValidNammaArogyaPatientId, normalizeNammaArogyaPatientId } from "./patientId.js";
import { sanitizeAuditMetadata } from "./schemas.js";

export type NurseTaskType =
  | "vitals"
  | "medication_admin"
  | "dressing"
  | "sample_collection"
  | "observation"
  | "follow_up";

export interface NurseProfileDTO {
  readonly user_id: string;
  readonly full_name: string;
  readonly staff_role: "nurse";
  readonly license_number: string | null;
  readonly verification_status: string;
}

export interface NurseClinicMembershipDTO {
  readonly membership_id: string;
  readonly clinic_id: string;
  readonly clinic_name: string;
  readonly clinic_slug: string;
  readonly city: string;
}

export interface NurseCareTaskDTO {
  readonly id: string;
  readonly clinic_id: string;
  readonly clinic_name: string;
  readonly patient_id: string;
  readonly patient_name: string;
  readonly patient_namma_arogya_id: string;
  readonly assigned_by_doctor_user_id: string;
  readonly assigned_by_doctor_name: string;
  readonly title: string;
  readonly task_type: NurseTaskType;
  readonly priority: "routine" | "urgent";
  readonly instructions: string;
  readonly status: "pending" | "in_progress" | "completed" | "cancelled";
  readonly completed_by_nurse_name: string | null;
  readonly completion_notes: string;
  readonly completed_at: string | null;
  readonly created_at: string;
}

export interface PatientVitalsObservationDTO {
  readonly id: string;
  readonly clinic_id: string;
  readonly clinic_name: string;
  readonly patient_id: string;
  readonly patient_name: string;
  readonly patient_namma_arogya_id: string;
  readonly recorded_by_nurse_user_id: string;
  readonly recorded_by_nurse_name: string;
  readonly task_id: string | null;
  readonly bp_systolic: number | null;
  readonly bp_diastolic: number | null;
  readonly pulse_bpm: number | null;
  readonly temperature_c: number | null;
  readonly spo2_percent: number | null;
  readonly weight_kg: number | null;
  readonly observation_note: string;
  readonly recorded_at: string;
}

export interface NurseWorkspaceDTO {
  readonly nurse: NurseProfileDTO;
  readonly clinics: NurseClinicMembershipDTO[];
  readonly tasks: NurseCareTaskDTO[];
  readonly recent_vitals: PatientVitalsObservationDTO[];
}

export class NursePortalError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly title: string,
    message: string,
  ) {
    super(message);
    this.name = "NursePortalError";
  }
}

export interface NurseRepository {
  getNurseContext(userId: string): Promise<{
    profile: NurseProfileDTO | null;
    clinics: NurseClinicMembershipDTO[];
  }>;

  getNurseWorkspace(userId: string, clinicId?: string): Promise<NurseWorkspaceDTO>;

  assignCareTaskFromDoctor(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
    title: string;
    taskType: NurseTaskType;
    priority: "routine" | "urgent";
    instructions: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<NurseCareTaskDTO>;

  updateTaskStatusByNurse(params: {
    nurseUserId: string;
    taskId: string;
    status: "in_progress" | "completed" | "cancelled";
    completionNotes: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<NurseCareTaskDTO>;

  recordVitalsByNurse(params: {
    nurseUserId: string;
    clinicId: string;
    nammaArogyaId: string;
    taskId?: string | null;
    bpSystolic?: number | null;
    bpDiastolic?: number | null;
    pulseBpm?: number | null;
    temperatureC?: number | null;
    spo2Percent?: number | null;
    weightKg?: number | null;
    observationNote: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<PatientVitalsObservationDTO>;

  listPatientVitalsAndTasksForDoctor(params: {
    clinicId: string;
    patientId: string;
  }): Promise<{
    tasks: NurseCareTaskDTO[];
    vitals: PatientVitalsObservationDTO[];
  }>;
}

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

export class PostgresNurseRepository implements NurseRepository {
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

  async getNurseContext(userId: string): Promise<{
    profile: NurseProfileDTO | null;
    clinics: NurseClinicMembershipDTO[];
  }> {
    const pool = await this.getPool();
    const profRes = await pool.query<NurseProfileDTO>(
      `select user_id, full_name, staff_role, license_number, verification_status
       from public.staff_profiles
       where user_id = $1 and staff_role = 'nurse'
       limit 1`,
      [userId],
    );
    const profile = profRes.rows[0] ?? null;
    if (!profile) return { profile: null, clinics: [] };

    const clinRes = await pool.query<NurseClinicMembershipDTO>(
      `select
         cm.id as membership_id,
         c.id as clinic_id,
         c.name as clinic_name,
         c.slug as clinic_slug,
         c.city
       from public.clinic_memberships cm
       join public.clinics c on c.id = cm.clinic_id and c.status = 'active'
       where cm.user_id = $1 and cm.role_code = 'nurse' and cm.status = 'active'
       order by c.name asc`,
      [userId],
    );
    return { profile, clinics: clinRes.rows };
  }

  async getNurseWorkspace(userId: string, clinicId?: string): Promise<NurseWorkspaceDTO> {
    const ctx = await this.getNurseContext(userId);
    if (!ctx.profile || ctx.profile.verification_status !== "verified" || ctx.clinics.length === 0) {
      throw new NursePortalError(
        403,
        "NURSE_ACCOUNT_REQUIRED",
        "Verified clinic nurse required",
        "An active clinic nurse assignment is required to access the Nurse Portal.",
      );
    }

    const allowedIds = ctx.clinics.map((c) => c.clinic_id);
    const scopedClinicIds = clinicId
      ? allowedIds.includes(clinicId)
        ? [clinicId]
        : (() => {
            throw new NursePortalError(
              403,
              "CLINIC_ACCESS_DENIED",
              "Clinic access denied",
              "You are not assigned as an active nurse at that clinic.",
            );
          })()
      : allowedIds;

    const pool = await this.getPool();
    const [tasksRes, vitalsRes] = await Promise.all([
      pool.query<{
        id: string;
        clinic_id: string;
        clinic_name: string;
        patient_id: string;
        patient_name: string;
        patient_namma_arogya_id: string;
        assigned_by_doctor_user_id: string;
        assigned_by_doctor_name: string;
        title: string;
        task_type: NurseTaskType;
        priority: "routine" | "urgent";
        instructions: string;
        status: "pending" | "in_progress" | "completed" | "cancelled";
        completed_by_nurse_name: string | null;
        completion_notes: string;
        completed_at: Date | null;
        created_at: Date;
      }>(
        `select
           t.id, t.clinic_id, c.name as clinic_name,
           t.patient_id, p.full_name as patient_name, p.namma_arogya_id as patient_namma_arogya_id,
           t.assigned_by_doctor_user_id, dp.full_name as assigned_by_doctor_name,
           t.title, t.task_type, t.priority, t.instructions, t.status,
           sp.full_name as completed_by_nurse_name, t.completion_notes, t.completed_at, t.created_at
         from public.nurse_care_tasks t
         join public.clinics c on c.id = t.clinic_id
         join public.patients p on p.id = t.patient_id
         join public.doctor_profiles dp on dp.user_id = t.assigned_by_doctor_user_id
         left join public.staff_profiles sp on sp.user_id = t.completed_by_nurse_user_id
         where t.clinic_id = any($1::uuid[])
         order by
           case when t.status in ('pending', 'in_progress') then 0 else 1 end,
           case when t.priority = 'urgent' then 0 else 1 end,
           t.created_at desc
         limit 60`,
        [scopedClinicIds],
      ),
      pool.query<{
        id: string;
        clinic_id: string;
        clinic_name: string;
        patient_id: string;
        patient_name: string;
        patient_namma_arogya_id: string;
        recorded_by_nurse_user_id: string;
        recorded_by_nurse_name: string;
        task_id: string | null;
        bp_systolic: number | null;
        bp_diastolic: number | null;
        pulse_bpm: number | null;
        temperature_c: string | null;
        spo2_percent: number | null;
        weight_kg: string | null;
        observation_note: string;
        recorded_at: Date;
      }>(
        `select
           v.id, v.clinic_id, c.name as clinic_name,
           v.patient_id, p.full_name as patient_name, p.namma_arogya_id as patient_namma_arogya_id,
           v.recorded_by_nurse_user_id, sp.full_name as recorded_by_nurse_name,
           v.task_id, v.bp_systolic, v.bp_diastolic, v.pulse_bpm, v.temperature_c,
           v.spo2_percent, v.weight_kg, v.observation_note, v.recorded_at
         from public.patient_vitals_observations v
         join public.clinics c on c.id = v.clinic_id
         join public.patients p on p.id = v.patient_id
         join public.staff_profiles sp on sp.user_id = v.recorded_by_nurse_user_id
         where v.clinic_id = any($1::uuid[])
         order by v.recorded_at desc
         limit 40`,
        [scopedClinicIds],
      ),
    ]);

    return {
      nurse: ctx.profile,
      clinics: ctx.clinics,
      tasks: tasksRes.rows.map((r) => ({
        ...r,
        completed_at: r.completed_at ? toIso(r.completed_at) : null,
        created_at: toIso(r.created_at),
      })),
      recent_vitals: vitalsRes.rows.map((r) => ({
        ...r,
        temperature_c: r.temperature_c !== null ? Number(r.temperature_c) : null,
        weight_kg: r.weight_kg !== null ? Number(r.weight_kg) : null,
        recorded_at: toIso(r.recorded_at),
      })),
    };
  }

  async assignCareTaskFromDoctor(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
    title: string;
    taskType: NurseTaskType;
    priority: "routine" | "urgent";
    instructions: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<NurseCareTaskDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("begin");
      const metaRes = await client.query<{
        clinic_name: string;
        patient_name: string;
        patient_namma_arogya_id: string;
        doctor_name: string;
      }>(
        `select
           c.name as clinic_name,
           p.full_name as patient_name,
           p.namma_arogya_id as patient_namma_arogya_id,
           dp.full_name as doctor_name
         from public.clinics c
         join public.patients p on p.id = $2::uuid and p.status = 'active'
         join public.doctor_profiles dp on dp.user_id = $3
         where c.id = $1::uuid`,
        [params.clinicId, params.patientId, params.doctorUserId],
      );
      const meta = metaRes.rows[0];
      if (!meta) {
        throw new NursePortalError(
          404,
          "PATIENT_NOT_FOUND",
          "Patient not found",
          "Active patient record not found.",
        );
      }

      const ins = await client.query<{ id: string; created_at: Date }>(
        `insert into public.nurse_care_tasks
           (clinic_id, patient_id, assigned_by_doctor_user_id, title, task_type, priority, instructions, status)
         values ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, 'pending')
         returning id, created_at`,
        [
          params.clinicId,
          params.patientId,
          params.doctorUserId,
          params.title,
          params.taskType,
          params.priority,
          params.instructions,
        ],
      );
      const row = ins.rows[0]!;

      await client.query(
        `insert into public.audit_logs
           (request_contour, actor_user_id, clinic_id, patient_id, action, resource_type, resource_id, outcome, request_id, client_ip, metadata_json)
         values ('tenant_staff', $1, $2::uuid, $3::uuid, 'doctor.nurse_task.assign', 'nurse_care_task', $4, 'success', $5, $6, $7::jsonb)`,
        [
          params.doctorUserId,
          params.clinicId,
          params.patientId,
          row.id,
          params.requestId,
          params.clientIp,
          JSON.stringify(
            sanitizeAuditMetadata({ task_type: params.taskType, priority: params.priority }),
          ),
        ],
      );

      await client.query("commit");
      return {
        id: row.id,
        clinic_id: params.clinicId,
        clinic_name: meta.clinic_name,
        patient_id: params.patientId,
        patient_name: meta.patient_name,
        patient_namma_arogya_id: meta.patient_namma_arogya_id,
        assigned_by_doctor_user_id: params.doctorUserId,
        assigned_by_doctor_name: meta.doctor_name,
        title: params.title,
        task_type: params.taskType,
        priority: params.priority,
        instructions: params.instructions,
        status: "pending",
        completed_by_nurse_name: null,
        completion_notes: "",
        completed_at: null,
        created_at: toIso(row.created_at),
      };
    } catch (err) {
      await client.query("rollback").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async updateTaskStatusByNurse(params: {
    nurseUserId: string;
    taskId: string;
    status: "in_progress" | "completed" | "cancelled";
    completionNotes: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<NurseCareTaskDTO> {
    const ctx = await this.getNurseContext(params.nurseUserId);
    if (!ctx.profile || ctx.clinics.length === 0) {
      throw new NursePortalError(403, "NURSE_ACCOUNT_REQUIRED", "Denied", "Active nurse required.");
    }
    const allowedClinicIds = ctx.clinics.map((c) => c.clinic_id);
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("begin");
      const found = await client.query<{
        id: string;
        clinic_id: string;
        clinic_name: string;
        patient_id: string;
        patient_name: string;
        patient_namma_arogya_id: string;
        assigned_by_doctor_user_id: string;
        assigned_by_doctor_name: string;
        title: string;
        task_type: NurseTaskType;
        priority: "routine" | "urgent";
        instructions: string;
        status: "pending" | "in_progress" | "completed" | "cancelled";
        created_at: Date;
      }>(
        `select
           t.id, t.clinic_id, c.name as clinic_name,
           t.patient_id, p.full_name as patient_name, p.namma_arogya_id as patient_namma_arogya_id,
           t.assigned_by_doctor_user_id, dp.full_name as assigned_by_doctor_name,
           t.title, t.task_type, t.priority, t.instructions, t.status, t.created_at
         from public.nurse_care_tasks t
         join public.clinics c on c.id = t.clinic_id
         join public.patients p on p.id = t.patient_id
         join public.doctor_profiles dp on dp.user_id = t.assigned_by_doctor_user_id
         where t.id = $1::uuid and t.clinic_id = any($2::uuid[])
         for update of t`,
        [params.taskId, allowedClinicIds],
      );
      const row = found.rows[0];
      if (!row) {
        throw new NursePortalError(
          404,
          "TASK_NOT_FOUND",
          "Task not found",
          "No matching care task exists in your assigned clinic.",
        );
      }

      const completedAt = params.status === "completed" ? new Date().toISOString() : null;
      await client.query(
        `update public.nurse_care_tasks
         set status = $2::text,
             completion_notes = $3::text,
             completed_by_nurse_user_id = case when $2::text = 'completed' then $4::text else completed_by_nurse_user_id end,
             completed_at = case when $2::text = 'completed' then now() else completed_at end,
             updated_at = now()
         where id = $1::uuid`,
        [row.id, params.status, params.completionNotes, params.nurseUserId],
      );

      await client.query(
        `insert into public.audit_logs
           (request_contour, actor_user_id, clinic_id, patient_id, action, resource_type, resource_id, outcome, request_id, client_ip, metadata_json)
         values ('tenant_staff', $1, $2::uuid, $3::uuid, 'nurse.care_task.update', 'nurse_care_task', $4, 'success', $5, $6, $7::jsonb)`,
        [
          params.nurseUserId,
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
        ...row,
        status: params.status,
        completed_by_nurse_name: params.status === "completed" ? ctx.profile.full_name : null,
        completion_notes: params.completionNotes,
        completed_at: completedAt,
        created_at: toIso(row.created_at),
      };
    } catch (err) {
      await client.query("rollback").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async recordVitalsByNurse(params: {
    nurseUserId: string;
    clinicId: string;
    nammaArogyaId: string;
    taskId?: string | null;
    bpSystolic?: number | null;
    bpDiastolic?: number | null;
    pulseBpm?: number | null;
    temperatureC?: number | null;
    spo2Percent?: number | null;
    weightKg?: number | null;
    observationNote: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<PatientVitalsObservationDTO> {
    const ctx = await this.getNurseContext(params.nurseUserId);
    const clinic = ctx.clinics.find((c) => c.clinic_id === params.clinicId);
    if (!ctx.profile || !clinic) {
      throw new NursePortalError(
        403,
        "CLINIC_ACCESS_DENIED",
        "Clinic access denied",
        "You must have an active nurse assignment at the selected clinic.",
      );
    }

    const normalized = normalizeNammaArogyaPatientId(params.nammaArogyaId);
    if (!normalized || !isValidNammaArogyaPatientId(normalized)) {
      throw new NursePortalError(
        404,
        "PATIENT_NOT_FOUND",
        "Patient not found",
        "No active Namma Arogya patient matched the supplied Patient ID.",
      );
    }

    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("begin");
      const patRes = await client.query<{ id: string; full_name: string; namma_arogya_id: string }>(
        `select id, full_name, namma_arogya_id
         from public.patients
         where namma_arogya_id = $1 and status = 'active'
         limit 1`,
        [normalized],
      );
      const patient = patRes.rows[0];
      if (!patient) {
        throw new NursePortalError(
          404,
          "PATIENT_NOT_FOUND",
          "Patient not found",
          "No active Namma Arogya patient matched the supplied Patient ID.",
        );
      }

      const ins = await client.query<{ id: string; recorded_at: Date }>(
        `insert into public.patient_vitals_observations
           (clinic_id, patient_id, recorded_by_nurse_user_id, task_id,
            bp_systolic, bp_diastolic, pulse_bpm, temperature_c, spo2_percent, weight_kg, observation_note)
         values ($1::uuid, $2::uuid, $3, $4::uuid, $5, $6, $7, $8, $9, $10, $11)
         returning id, recorded_at`,
        [
          params.clinicId,
          patient.id,
          params.nurseUserId,
          params.taskId ?? null,
          params.bpSystolic ?? null,
          params.bpDiastolic ?? null,
          params.pulseBpm ?? null,
          params.temperatureC ?? null,
          params.spo2Percent ?? null,
          params.weightKg ?? null,
          params.observationNote,
        ],
      );
      const row = ins.rows[0]!;

      await client.query(
        `insert into public.audit_logs
           (request_contour, actor_user_id, clinic_id, patient_id, action, resource_type, resource_id, outcome, request_id, client_ip, metadata_json)
         values ('tenant_staff', $1, $2::uuid, $3::uuid, 'nurse.vitals.record', 'patient_vitals_observation', $4, 'success', $5, $6, $7::jsonb)`,
        [
          params.nurseUserId,
          params.clinicId,
          patient.id,
          row.id,
          params.requestId,
          params.clientIp,
          JSON.stringify(
            sanitizeAuditMetadata({
              has_bp: params.bpSystolic !== null && params.bpSystolic !== undefined,
              has_spo2: params.spo2Percent !== null && params.spo2Percent !== undefined,
            }),
          ),
        ],
      );

      await client.query("commit");
      return {
        id: row.id,
        clinic_id: params.clinicId,
        clinic_name: clinic.clinic_name,
        patient_id: patient.id,
        patient_name: patient.full_name,
        patient_namma_arogya_id: patient.namma_arogya_id,
        recorded_by_nurse_user_id: params.nurseUserId,
        recorded_by_nurse_name: ctx.profile.full_name,
        task_id: params.taskId ?? null,
        bp_systolic: params.bpSystolic ?? null,
        bp_diastolic: params.bpDiastolic ?? null,
        pulse_bpm: params.pulseBpm ?? null,
        temperature_c: params.temperatureC ?? null,
        spo2_percent: params.spo2Percent ?? null,
        weight_kg: params.weightKg ?? null,
        observation_note: params.observationNote,
        recorded_at: toIso(row.recorded_at),
      };
    } catch (err) {
      await client.query("rollback").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async listPatientVitalsAndTasksForDoctor(params: {
    clinicId: string;
    patientId: string;
  }): Promise<{
    tasks: NurseCareTaskDTO[];
    vitals: PatientVitalsObservationDTO[];
  }> {
    const pool = await this.getPool();
    const [tasksRes, vitalsRes] = await Promise.all([
      pool.query<{
        id: string;
        clinic_id: string;
        clinic_name: string;
        patient_id: string;
        patient_name: string;
        patient_namma_arogya_id: string;
        assigned_by_doctor_user_id: string;
        assigned_by_doctor_name: string;
        title: string;
        task_type: NurseTaskType;
        priority: "routine" | "urgent";
        instructions: string;
        status: "pending" | "in_progress" | "completed" | "cancelled";
        completed_by_nurse_name: string | null;
        completion_notes: string;
        completed_at: Date | null;
        created_at: Date;
      }>(
        `select
           t.id, t.clinic_id, c.name as clinic_name,
           t.patient_id, p.full_name as patient_name, p.namma_arogya_id as patient_namma_arogya_id,
           t.assigned_by_doctor_user_id, dp.full_name as assigned_by_doctor_name,
           t.title, t.task_type, t.priority, t.instructions, t.status,
           sp.full_name as completed_by_nurse_name, t.completion_notes, t.completed_at, t.created_at
         from public.nurse_care_tasks t
         join public.clinics c on c.id = t.clinic_id
         join public.patients p on p.id = t.patient_id
         join public.doctor_profiles dp on dp.user_id = t.assigned_by_doctor_user_id
         left join public.staff_profiles sp on sp.user_id = t.completed_by_nurse_user_id
         where t.clinic_id = $1::uuid and t.patient_id = $2::uuid
         order by t.created_at desc
         limit 30`,
        [params.clinicId, params.patientId],
      ),
      pool.query<{
        id: string;
        clinic_id: string;
        clinic_name: string;
        patient_id: string;
        patient_name: string;
        patient_namma_arogya_id: string;
        recorded_by_nurse_user_id: string;
        recorded_by_nurse_name: string;
        task_id: string | null;
        bp_systolic: number | null;
        bp_diastolic: number | null;
        pulse_bpm: number | null;
        temperature_c: string | null;
        spo2_percent: number | null;
        weight_kg: string | null;
        observation_note: string;
        recorded_at: Date;
      }>(
        `select
           v.id, v.clinic_id, c.name as clinic_name,
           v.patient_id, p.full_name as patient_name, p.namma_arogya_id as patient_namma_arogya_id,
           v.recorded_by_nurse_user_id, sp.full_name as recorded_by_nurse_name,
           v.task_id, v.bp_systolic, v.bp_diastolic, v.pulse_bpm, v.temperature_c,
           v.spo2_percent, v.weight_kg, v.observation_note, v.recorded_at
         from public.patient_vitals_observations v
         join public.clinics c on c.id = v.clinic_id
         join public.patients p on p.id = v.patient_id
         join public.staff_profiles sp on sp.user_id = v.recorded_by_nurse_user_id
         where v.patient_id = $1::uuid
         order by v.recorded_at desc
         limit 30`,
        [params.patientId],
      ),
    ]);

    return {
      tasks: tasksRes.rows.map((r) => ({
        ...r,
        completed_at: r.completed_at ? toIso(r.completed_at) : null,
        created_at: toIso(r.created_at),
      })),
      vitals: vitalsRes.rows.map((r) => ({
        ...r,
        temperature_c: r.temperature_c !== null ? Number(r.temperature_c) : null,
        weight_kg: r.weight_kg !== null ? Number(r.weight_kg) : null,
        recorded_at: toIso(r.recorded_at),
      })),
    };
  }
}
