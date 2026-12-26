/**
 * Namma Arogya V3 (Module B) — Hospital / Clinic Manager Portal (8th Portal),
 * Staff Shifts, Wards & Beds, Inpatient Admissions, Nurse Shift Handovers & Task Escalations.
 *
 * Privacy boundary:
 * - Managers (`staff_role = 'clinic_admin'`) manage rosters, shifts, beds, live operational counts,
 *   and daily/monthly volume reports with ZERO individual patient PHI.
 */

import { createDatabaseConnector } from "@aws-amplifygen3/db-js";
import pg from "pg";

import { sanitizeAuditMetadata } from "./schemas.js";

export type ShiftLabel = "morning" | "evening" | "night" | "general";
export type ShiftStatus = "scheduled" | "on_duty" | "completed" | "on_leave" | "cancelled";
export type BedType =
  | "general"
  | "semi_private"
  | "private"
  | "icu"
  | "emergency"
  | "maternity"
  | "pediatric";
export type BedStatus = "available" | "occupied" | "maintenance" | "reserved";
export type EscalationSeverity = "medium" | "high" | "critical";

export interface ManagerProfileDTO {
  readonly user_id: string;
  readonly full_name: string;
  readonly staff_role: "clinic_admin";
  readonly license_number: string | null;
  readonly verification_status: string;
}

export interface ManagerClinicMembershipDTO {
  readonly membership_id: string;
  readonly clinic_id: string;
  readonly clinic_name: string;
  readonly clinic_slug: string;
  readonly city: string;
  readonly facility_type: string;
}

export interface StaffShiftDTO {
  readonly id: string;
  readonly clinic_id: string;
  readonly staff_user_id: string;
  readonly staff_name: string;
  readonly role_code: string;
  readonly ward_or_department: string;
  readonly shift_label: ShiftLabel;
  readonly shift_date: string;
  readonly status: ShiftStatus;
  readonly notes: string;
  readonly created_at: string;
}

export interface ClinicBedDTO {
  readonly id: string;
  readonly clinic_id: string;
  readonly ward_name: string;
  readonly bed_code: string;
  readonly bed_type: BedType;
  readonly status: BedStatus;
  readonly daily_rate_paise: number;
  readonly updated_at: string;
}

export interface LiveClinicActivityDTO {
  readonly clinic_id: string;
  readonly active_doctors_count: number;
  readonly on_duty_staff_count: number;
  readonly pending_nurse_tasks_count: number;
  readonly overdue_nurse_tasks_count: number;
  readonly open_escalations_count: number;
  readonly today_appointments_count: number;
  readonly waiting_queue_count: number;
  readonly occupied_beds_count: number;
  readonly available_beds_count: number;
  readonly active_admissions_count: number;
}

export interface ManagerOperationalReportDTO {
  readonly clinic_id: string;
  readonly total_appointments_30d: number;
  readonly completed_appointments_30d: number;
  readonly walk_ins_30d: number;
  readonly encounters_finalized_30d: number;
  readonly lab_orders_completed_30d: number;
  readonly admissions_30d: number;
}

export interface ManagerStaffSummaryDTO {
  readonly membership_id: string;
  readonly user_id: string;
  readonly full_name: string;
  readonly role_code: string;
  readonly verification_status: string;
  readonly status: string;
}

export interface ManagerWorkspaceDTO {
  readonly manager: ManagerProfileDTO;
  readonly clinics: ManagerClinicMembershipDTO[];
  readonly selected_clinic_id: string | null;
  readonly live_activity: LiveClinicActivityDTO | null;
}

export interface NurseHandoverDTO {
  readonly id: string;
  readonly clinic_id: string;
  readonly ward_name: string;
  readonly shift_label: ShiftLabel;
  readonly outgoing_nurse_user_id: string;
  readonly outgoing_nurse_name: string;
  readonly incoming_nurse_user_id: string | null;
  readonly pending_task_count: number;
  readonly handover_notes: string;
  readonly acknowledged_at: string | null;
  readonly created_at: string;
}

export interface NurseTaskEscalationDTO {
  readonly id: string;
  readonly clinic_id: string;
  readonly task_id: string;
  readonly escalated_by_user_id: string;
  readonly severity: EscalationSeverity;
  readonly reason: string;
  readonly created_at: string;
}

export interface PatientAdmissionDTO {
  readonly id: string;
  readonly clinic_id: string;
  readonly patient_id: string;
  readonly patient_name: string;
  readonly patient_namma_arogya_id: string;
  readonly bed_id: string | null;
  readonly bed_code: string | null;
  readonly admitting_doctor_user_id: string;
  readonly ward_name: string;
  readonly admission_reason: string;
  readonly status: "admitted" | "discharged" | "transferred";
  readonly admitted_at: string;
  readonly discharged_at: string | null;
  readonly discharge_notes: string;
}

export class ManagerPortalError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly title: string,
    message: string,
  ) {
    super(message);
    this.name = "ManagerPortalError";
  }
}

export interface ManagerRepository {
  getManagerContext(userId: string): Promise<{
    profile: ManagerProfileDTO | null;
    clinics: ManagerClinicMembershipDTO[];
  }>;
  getManagerWorkspace(userId: string, clinicId?: string): Promise<ManagerWorkspaceDTO>;
  listClinicStaff(params: { managerUserId: string; clinicId: string }): Promise<ManagerStaffSummaryDTO[]>;

  listStaffShifts(params: { managerUserId: string; clinicId: string }): Promise<StaffShiftDTO[]>;
  upsertStaffShift(params: {
    managerUserId: string;
    clinicId: string;
    staffUserId: string;
    wardOrDepartment: string;
    shiftLabel: ShiftLabel;
    shiftDate: string;
    status: ShiftStatus;
    notes: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<StaffShiftDTO>;
  updateShiftStatus(params: {
    managerUserId: string;
    clinicId: string;
    shiftId: string;
    status: ShiftStatus;
    requestId: string;
    clientIp: string | null;
  }): Promise<StaffShiftDTO>;

  listClinicBeds(params: { actorUserId: string; clinicId: string }): Promise<ClinicBedDTO[]>;
  createClinicBed(params: {
    managerUserId: string;
    clinicId: string;
    wardName: string;
    bedCode: string;
    bedType: BedType;
    dailyRatePaise: number;
    requestId: string;
    clientIp: string | null;
  }): Promise<ClinicBedDTO>;
  updateBedStatus(params: {
    managerUserId: string;
    clinicId: string;
    bedId: string;
    status: BedStatus;
    requestId: string;
    clientIp: string | null;
  }): Promise<ClinicBedDTO>;

  getLiveClinicActivity(params: {
    managerUserId: string;
    clinicId: string;
  }): Promise<LiveClinicActivityDTO>;
  getOperationalReport(params: {
    managerUserId: string;
    clinicId: string;
  }): Promise<ManagerOperationalReportDTO>;

  listNurseHandovers(params: { clinicId: string }): Promise<NurseHandoverDTO[]>;
  createNurseHandover(params: {
    nurseUserId: string;
    clinicId: string;
    wardName: string;
    shiftLabel: ShiftLabel;
    pendingTaskCount: number;
    handoverNotes: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<NurseHandoverDTO>;
  acknowledgeNurseHandover(params: {
    nurseUserId: string;
    clinicId: string;
    handoverId: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<NurseHandoverDTO>;

  escalateNurseTask(params: {
    actorUserId: string;
    clinicId: string;
    taskId: string;
    severity: EscalationSeverity;
    reason: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<NurseTaskEscalationDTO>;
  listClinicEscalations(params: { clinicId: string }): Promise<NurseTaskEscalationDTO[]>;

  createPatientAdmission(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
    bedId: string | null;
    wardName: string;
    admissionReason: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<PatientAdmissionDTO>;
  listClinicAdmissions(params: { clinicId: string }): Promise<PatientAdmissionDTO[]>;
  dischargePatientAdmission(params: {
    doctorUserId: string;
    clinicId: string;
    admissionId: string;
    dischargeNotes: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<PatientAdmissionDTO>;
}

function toIso(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : new Date(v).toISOString();
}

function toDateStr(v: Date | string): string {
  return v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
}

export class PostgresManagerRepository implements ManagerRepository {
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
      actorUserId: string;
      clinicId: string;
      patientId?: string | null;
      action: string;
      resourceType: string;
      resourceId?: string | null;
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
      ) VALUES ('tenant_staff', $1, $2, $3, $4, $5, $6, 'success', $7, $8, $9::jsonb)
      `,
      [
        params.actorUserId,
        params.clinicId,
        params.patientId ?? null,
        params.action,
        params.resourceType,
        params.resourceId ?? null,
        params.requestId,
        params.clientIp,
        JSON.stringify(sanitizeAuditMetadata(params.metadata)),
      ],
    );
  }

  async getManagerContext(userId: string): Promise<{
    profile: ManagerProfileDTO | null;
    clinics: ManagerClinicMembershipDTO[];
  }> {
    const pool = await this.getPool();
    const profRes = await pool.query<ManagerProfileDTO>(
      `
      SELECT user_id, full_name, staff_role, license_number, verification_status
      FROM public.staff_profiles
      WHERE user_id = $1 AND staff_role = 'clinic_admin'
      LIMIT 1
      `,
      [userId],
    );
    const profile = profRes.rows[0] ?? null;
    if (!profile) return { profile: null, clinics: [] };

    const clinRes = await pool.query<ManagerClinicMembershipDTO>(
      `
      SELECT cm.id AS membership_id, c.id AS clinic_id, c.name AS clinic_name,
             c.slug AS clinic_slug, c.city, c.facility_type
      FROM public.clinic_memberships cm
      JOIN public.clinics c ON c.id = cm.clinic_id
      WHERE cm.user_id = $1 AND cm.role_code = 'clinic_admin' AND cm.status = 'active'
      ORDER BY c.name ASC
      `,
      [userId],
    );
    return { profile, clinics: clinRes.rows };
  }

  private async assertManagerAccess(userId: string, clinicId: string): Promise<ManagerProfileDTO> {
    const ctx = await this.getManagerContext(userId);
    if (!ctx.profile || ctx.profile.verification_status !== "verified") {
      throw new ManagerPortalError(
        403,
        "MANAGER_NOT_VERIFIED",
        "Manager portal access denied",
        "Account does not have a verified Hospital / Clinic Manager assignment.",
      );
    }
    if (!ctx.clinics.some((c) => c.clinic_id === clinicId)) {
      throw new ManagerPortalError(
        403,
        "MANAGER_CLINIC_FORBIDDEN",
        "Facility access denied",
        "You are not assigned as an active manager for this clinic.",
      );
    }
    return ctx.profile;
  }

  async getManagerWorkspace(userId: string, clinicId?: string): Promise<ManagerWorkspaceDTO> {
    const ctx = await this.getManagerContext(userId);
    if (!ctx.profile || ctx.profile.verification_status !== "verified" || ctx.clinics.length === 0) {
      throw new ManagerPortalError(
        403,
        "MANAGER_FORBIDDEN",
        "Manager portal access denied",
        "Verified Hospital / Clinic Manager credentials are required.",
      );
    }
    const selected = clinicId
      ? ctx.clinics.find((c) => c.clinic_id === clinicId)?.clinic_id ?? null
      : ctx.clinics[0]?.clinic_id ?? null;
    if (clinicId && !selected) {
      throw new ManagerPortalError(
        403,
        "MANAGER_CLINIC_FORBIDDEN",
        "Facility access denied",
        "You do not manage this clinic.",
      );
    }
    const live = selected
      ? await this.getLiveClinicActivity({ managerUserId: userId, clinicId: selected })
      : null;
    return {
      manager: ctx.profile,
      clinics: ctx.clinics,
      selected_clinic_id: selected,
      live_activity: live,
    };
  }

  async listClinicStaff(params: {
    managerUserId: string;
    clinicId: string;
  }): Promise<ManagerStaffSummaryDTO[]> {
    await this.assertManagerAccess(params.managerUserId, params.clinicId);
    const pool = await this.getPool();
    const res = await pool.query(
      `
      SELECT cm.id AS membership_id, cm.user_id,
             COALESCE(sp.full_name, dp.full_name, cop.full_name, 'Staff') AS full_name,
             cm.role_code,
             COALESCE(sp.verification_status, dp.verification_status, 'active') AS verification_status,
             cm.status
      FROM public.clinic_memberships cm
      LEFT JOIN public.staff_profiles sp ON sp.user_id = cm.user_id
      LEFT JOIN public.doctor_profiles dp ON dp.user_id = cm.user_id
      LEFT JOIN public.clinic_owner_profiles cop ON cop.user_id = cm.user_id
      WHERE cm.clinic_id = $1
      ORDER BY cm.role_code ASC, full_name ASC
      `,
      [params.clinicId],
    );
    return res.rows.map((r) => ({
      membership_id: r.membership_id,
      user_id: r.user_id,
      full_name: r.full_name,
      role_code: r.role_code,
      verification_status: r.verification_status,
      status: r.status,
    }));
  }

  async getLiveClinicActivity(params: {
    managerUserId: string;
    clinicId: string;
  }): Promise<LiveClinicActivityDTO> {
    await this.assertManagerAccess(params.managerUserId, params.clinicId);
    const pool = await this.getPool();
    const res = await pool.query(
      `
      SELECT
        (SELECT COUNT(*)::int FROM public.doctor_active_clinic_sessions
         WHERE clinic_id = $1 AND released_at IS NULL AND expires_at > now()) AS active_doctors_count,
        (SELECT COUNT(*)::int FROM public.staff_shifts
         WHERE clinic_id = $1 AND shift_date = CURRENT_DATE AND status = 'on_duty') AS on_duty_staff_count,
        (SELECT COUNT(*)::int FROM public.nurse_care_tasks
         WHERE clinic_id = $1 AND status = 'pending') AS pending_nurse_tasks_count,
        (SELECT COUNT(*)::int FROM public.nurse_care_tasks
         WHERE clinic_id = $1 AND status = 'pending' AND scheduled_for < now()) AS overdue_nurse_tasks_count,
        (SELECT COUNT(*)::int FROM public.nurse_task_escalations
         WHERE clinic_id = $1 AND created_at >= now() - interval '24 hours') AS open_escalations_count,
        (SELECT COUNT(*)::int FROM public.appointments
         WHERE clinic_id = $1 AND (scheduled_start_at AT TIME ZONE 'Asia/Kolkata')::date = (now() AT TIME ZONE 'Asia/Kolkata')::date) AS today_appointments_count,
        (SELECT COUNT(*)::int FROM public.appointments
         WHERE clinic_id = $1 AND queue_date = (now() AT TIME ZONE 'Asia/Kolkata')::date AND status = 'scheduled' AND queue_number IS NOT NULL) AS waiting_queue_count,
        (SELECT COUNT(*)::int FROM public.clinic_wards_beds
         WHERE clinic_id = $1 AND status = 'occupied') AS occupied_beds_count,
        (SELECT COUNT(*)::int FROM public.clinic_wards_beds
         WHERE clinic_id = $1 AND status = 'available') AS available_beds_count,
        (SELECT COUNT(*)::int FROM public.patient_admissions
         WHERE clinic_id = $1 AND status = 'admitted') AS active_admissions_count
      `,
      [params.clinicId],
    );
    const r = res.rows[0]!;
    return {
      clinic_id: params.clinicId,
      active_doctors_count: Number(r.active_doctors_count ?? 0),
      on_duty_staff_count: Number(r.on_duty_staff_count ?? 0),
      pending_nurse_tasks_count: Number(r.pending_nurse_tasks_count ?? 0),
      overdue_nurse_tasks_count: Number(r.overdue_nurse_tasks_count ?? 0),
      open_escalations_count: Number(r.open_escalations_count ?? 0),
      today_appointments_count: Number(r.today_appointments_count ?? 0),
      waiting_queue_count: Number(r.waiting_queue_count ?? 0),
      occupied_beds_count: Number(r.occupied_beds_count ?? 0),
      available_beds_count: Number(r.available_beds_count ?? 0),
      active_admissions_count: Number(r.active_admissions_count ?? 0),
    };
  }

  async getOperationalReport(params: {
    managerUserId: string;
    clinicId: string;
  }): Promise<ManagerOperationalReportDTO> {
    await this.assertManagerAccess(params.managerUserId, params.clinicId);
    const pool = await this.getPool();
    const res = await pool.query(
      `
      SELECT
        (SELECT COUNT(*)::int FROM public.appointments
         WHERE clinic_id = $1 AND created_at >= now() - interval '30 days') AS total_appointments_30d,
        (SELECT COUNT(*)::int FROM public.appointments
         WHERE clinic_id = $1 AND status = 'completed' AND created_at >= now() - interval '30 days') AS completed_appointments_30d,
        (SELECT COUNT(*)::int FROM public.appointments
         WHERE clinic_id = $1 AND visit_type = 'walk_in' AND created_at >= now() - interval '30 days') AS walk_ins_30d,
        (SELECT COUNT(*)::int FROM public.encounters
         WHERE authoring_clinic_id = $1 AND status IN ('finalized', 'amended') AND created_at >= now() - interval '30 days') AS encounters_finalized_30d,
        (SELECT COUNT(*)::int FROM public.lab_diagnostic_orders
         WHERE clinic_id = $1 AND status = 'completed' AND created_at >= now() - interval '30 days') AS lab_orders_completed_30d,
        (SELECT COUNT(*)::int FROM public.patient_admissions
         WHERE clinic_id = $1 AND admitted_at >= now() - interval '30 days') AS admissions_30d
      `,
      [params.clinicId],
    );
    const r = res.rows[0]!;
    return {
      clinic_id: params.clinicId,
      total_appointments_30d: Number(r.total_appointments_30d ?? 0),
      completed_appointments_30d: Number(r.completed_appointments_30d ?? 0),
      walk_ins_30d: Number(r.walk_ins_30d ?? 0),
      encounters_finalized_30d: Number(r.encounters_finalized_30d ?? 0),
      lab_orders_completed_30d: Number(r.lab_orders_completed_30d ?? 0),
      admissions_30d: Number(r.admissions_30d ?? 0),
    };
  }

  async listStaffShifts(params: {
    managerUserId: string;
    clinicId: string;
  }): Promise<StaffShiftDTO[]> {
    await this.assertManagerAccess(params.managerUserId, params.clinicId);
    const pool = await this.getPool();
    const res = await pool.query(
      `
      SELECT ss.id, ss.clinic_id, ss.staff_user_id,
             COALESCE(sp.full_name, dp.full_name, cop.full_name, 'Staff') AS staff_name,
             ss.role_code, ss.ward_or_department, ss.shift_label, ss.shift_date,
             ss.status, ss.notes, ss.created_at
      FROM public.staff_shifts ss
      LEFT JOIN public.staff_profiles sp ON sp.user_id = ss.staff_user_id
      LEFT JOIN public.doctor_profiles dp ON dp.user_id = ss.staff_user_id
      LEFT JOIN public.clinic_owner_profiles cop ON cop.user_id = ss.staff_user_id
      WHERE ss.clinic_id = $1
      ORDER BY ss.shift_date DESC, ss.created_at DESC
      LIMIT 100
      `,
      [params.clinicId],
    );
    return res.rows.map((r) => ({
      id: r.id,
      clinic_id: r.clinic_id,
      staff_user_id: r.staff_user_id,
      staff_name: r.staff_name,
      role_code: r.role_code,
      ward_or_department: r.ward_or_department,
      shift_label: r.shift_label,
      shift_date: toDateStr(r.shift_date),
      status: r.status,
      notes: r.notes,
      created_at: toIso(r.created_at),
    }));
  }

  async upsertStaffShift(params: {
    managerUserId: string;
    clinicId: string;
    staffUserId: string;
    wardOrDepartment: string;
    shiftLabel: ShiftLabel;
    shiftDate: string;
    status: ShiftStatus;
    notes: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<StaffShiftDTO> {
    await this.assertManagerAccess(params.managerUserId, params.clinicId);
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const memRes = await client.query<{ role_code: string; staff_name: string }>(
        `
        SELECT cm.role_code,
               COALESCE(sp.full_name, dp.full_name, cop.full_name, 'Staff') AS staff_name
        FROM public.clinic_memberships cm
        LEFT JOIN public.staff_profiles sp ON sp.user_id = cm.user_id
        LEFT JOIN public.doctor_profiles dp ON dp.user_id = cm.user_id
        LEFT JOIN public.clinic_owner_profiles cop ON cop.user_id = cm.user_id
        WHERE cm.clinic_id = $1 AND cm.user_id = $2 AND cm.status = 'active'
        LIMIT 1
        `,
        [params.clinicId, params.staffUserId],
      );
      const mem = memRes.rows[0];
      if (!mem) {
        throw new ManagerPortalError(
          404,
          "STAFF_MEMBER_NOT_FOUND",
          "Staff member not found",
          "Staff user does not hold an active membership at this clinic.",
        );
      }

      const ins = await client.query(
        `
        INSERT INTO public.staff_shifts (
          clinic_id, staff_user_id, role_code, ward_or_department,
          shift_label, shift_date, status, assigned_by_user_id, notes
        ) VALUES ($1, $2, $3, $4, $5, $6::date, $7, $8, $9)
        RETURNING id, clinic_id, staff_user_id, role_code, ward_or_department,
                  shift_label, shift_date, status, notes, created_at
        `,
        [
          params.clinicId,
          params.staffUserId,
          mem.role_code,
          params.wardOrDepartment,
          params.shiftLabel,
          params.shiftDate,
          params.status,
          params.managerUserId,
          params.notes,
        ],
      );
      const row = ins.rows[0]!;
      await this.insertAudit(client, {
        actorUserId: params.managerUserId,
        clinicId: params.clinicId,
        action: "manager.shift.assign",
        resourceType: "staff_shift",
        resourceId: row.id,
        requestId: params.requestId,
        clientIp: params.clientIp,
        metadata: { role_code: mem.role_code, shift_label: params.shiftLabel },
      });
      await client.query("COMMIT");
      return {
        id: row.id,
        clinic_id: row.clinic_id,
        staff_user_id: row.staff_user_id,
        staff_name: mem.staff_name,
        role_code: row.role_code,
        ward_or_department: row.ward_or_department,
        shift_label: row.shift_label,
        shift_date: toDateStr(row.shift_date),
        status: row.status,
        notes: row.notes,
        created_at: toIso(row.created_at),
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async updateShiftStatus(params: {
    managerUserId: string;
    clinicId: string;
    shiftId: string;
    status: ShiftStatus;
    requestId: string;
    clientIp: string | null;
  }): Promise<StaffShiftDTO> {
    await this.assertManagerAccess(params.managerUserId, params.clinicId);
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const upd = await client.query(
        `
        UPDATE public.staff_shifts
        SET status = $1, updated_at = now()
        WHERE id = $2 AND clinic_id = $3
        RETURNING id, clinic_id, staff_user_id, role_code, ward_or_department,
                  shift_label, shift_date, status, notes, created_at
        `,
        [params.status, params.shiftId, params.clinicId],
      );
      const r = upd.rows[0];
      if (!r) {
        throw new ManagerPortalError(404, "SHIFT_NOT_FOUND", "Shift not found", "Shift not found.");
      }
      await this.insertAudit(client, {
        actorUserId: params.managerUserId,
        clinicId: params.clinicId,
        action: "manager.shift.status_update",
        resourceType: "staff_shift",
        resourceId: r.id,
        requestId: params.requestId,
        clientIp: params.clientIp,
        metadata: { status: params.status },
      });
      await client.query("COMMIT");
      return {
        id: r.id,
        clinic_id: r.clinic_id,
        staff_user_id: r.staff_user_id,
        staff_name: "Staff",
        role_code: r.role_code,
        ward_or_department: r.ward_or_department,
        shift_label: r.shift_label,
        shift_date: toDateStr(r.shift_date),
        status: r.status,
        notes: r.notes,
        created_at: toIso(r.created_at),
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async listClinicBeds(params: { clinicId: string }): Promise<ClinicBedDTO[]> {
    const pool = await this.getPool();
    const res = await pool.query(
      `
      SELECT id, clinic_id, ward_name, bed_code, bed_type, status, daily_rate_paise, updated_at
      FROM public.clinic_wards_beds
      WHERE clinic_id = $1
      ORDER BY ward_name ASC, bed_code ASC
      `,
      [params.clinicId],
    );
    return res.rows.map((r) => ({
      id: r.id,
      clinic_id: r.clinic_id,
      ward_name: r.ward_name,
      bed_code: r.bed_code,
      bed_type: r.bed_type,
      status: r.status,
      daily_rate_paise: Number(r.daily_rate_paise),
      updated_at: toIso(r.updated_at),
    }));
  }

  async createClinicBed(params: {
    managerUserId: string;
    clinicId: string;
    wardName: string;
    bedCode: string;
    bedType: BedType;
    dailyRatePaise: number;
    requestId: string;
    clientIp: string | null;
  }): Promise<ClinicBedDTO> {
    await this.assertManagerAccess(params.managerUserId, params.clinicId);
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const ins = await client.query(
        `
        INSERT INTO public.clinic_wards_beds (
          clinic_id, ward_name, bed_code, bed_type, status, daily_rate_paise
        ) VALUES ($1, $2, $3, $4, 'available', $5)
        RETURNING id, clinic_id, ward_name, bed_code, bed_type, status, daily_rate_paise, updated_at
        `,
        [params.clinicId, params.wardName, params.bedCode, params.bedType, params.dailyRatePaise],
      );
      const r = ins.rows[0]!;
      await this.insertAudit(client, {
        actorUserId: params.managerUserId,
        clinicId: params.clinicId,
        action: "manager.bed.create",
        resourceType: "clinic_ward_bed",
        resourceId: r.id,
        requestId: params.requestId,
        clientIp: params.clientIp,
        metadata: { bed_type: params.bedType },
      });
      await client.query("COMMIT");
      return {
        id: r.id,
        clinic_id: r.clinic_id,
        ward_name: r.ward_name,
        bed_code: r.bed_code,
        bed_type: r.bed_type,
        status: r.status,
        daily_rate_paise: Number(r.daily_rate_paise),
        updated_at: toIso(r.updated_at),
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      const pgErr = err as { code?: string };
      if (pgErr.code === "23505") {
        throw new ManagerPortalError(
          409,
          "BED_CODE_EXISTS",
          "Bed already exists",
          "A bed with that ward and code already exists in this clinic.",
        );
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async updateBedStatus(params: {
    managerUserId: string;
    clinicId: string;
    bedId: string;
    status: BedStatus;
    requestId: string;
    clientIp: string | null;
  }): Promise<ClinicBedDTO> {
    await this.assertManagerAccess(params.managerUserId, params.clinicId);
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const upd = await client.query(
        `
        UPDATE public.clinic_wards_beds
        SET status = $1, updated_at = now()
        WHERE id = $2 AND clinic_id = $3
        RETURNING id, clinic_id, ward_name, bed_code, bed_type, status, daily_rate_paise, updated_at
        `,
        [params.status, params.bedId, params.clinicId],
      );
      const r = upd.rows[0];
      if (!r) {
        throw new ManagerPortalError(404, "BED_NOT_FOUND", "Bed not found", "Bed not found.");
      }
      await this.insertAudit(client, {
        actorUserId: params.managerUserId,
        clinicId: params.clinicId,
        action: "manager.bed.status_update",
        resourceType: "clinic_ward_bed",
        resourceId: r.id,
        requestId: params.requestId,
        clientIp: params.clientIp,
        metadata: { status: params.status },
      });
      await client.query("COMMIT");
      return {
        id: r.id,
        clinic_id: r.clinic_id,
        ward_name: r.ward_name,
        bed_code: r.bed_code,
        bed_type: r.bed_type,
        status: r.status,
        daily_rate_paise: Number(r.daily_rate_paise),
        updated_at: toIso(r.updated_at),
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async listNurseHandovers(params: { clinicId: string }): Promise<NurseHandoverDTO[]> {
    const pool = await this.getPool();
    const res = await pool.query(
      `
      SELECT h.id, h.clinic_id, h.ward_name, h.shift_label,
             h.outgoing_nurse_user_id, COALESCE(sp.full_name, 'Nurse') AS outgoing_nurse_name,
             h.incoming_nurse_user_id, h.pending_task_count, h.handover_notes,
             h.acknowledged_at, h.created_at
      FROM public.nurse_shift_handovers h
      LEFT JOIN public.staff_profiles sp ON sp.user_id = h.outgoing_nurse_user_id
      WHERE h.clinic_id = $1
      ORDER BY h.created_at DESC
      LIMIT 50
      `,
      [params.clinicId],
    );
    return res.rows.map((r) => ({
      id: r.id,
      clinic_id: r.clinic_id,
      ward_name: r.ward_name,
      shift_label: r.shift_label,
      outgoing_nurse_user_id: r.outgoing_nurse_user_id,
      outgoing_nurse_name: r.outgoing_nurse_name,
      incoming_nurse_user_id: r.incoming_nurse_user_id ?? null,
      pending_task_count: Number(r.pending_task_count),
      handover_notes: r.handover_notes,
      acknowledged_at: r.acknowledged_at ? toIso(r.acknowledged_at) : null,
      created_at: toIso(r.created_at),
    }));
  }

  async createNurseHandover(params: {
    nurseUserId: string;
    clinicId: string;
    wardName: string;
    shiftLabel: ShiftLabel;
    pendingTaskCount: number;
    handoverNotes: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<NurseHandoverDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const spRes = await client.query<{ full_name: string }>(
        `SELECT full_name FROM public.staff_profiles WHERE user_id = $1 LIMIT 1`,
        [params.nurseUserId],
      );
      const ins = await client.query(
        `
        INSERT INTO public.nurse_shift_handovers (
          clinic_id, ward_name, shift_label, outgoing_nurse_user_id,
          pending_task_count, handover_notes
        ) VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING id, clinic_id, ward_name, shift_label, outgoing_nurse_user_id,
                  incoming_nurse_user_id, pending_task_count, handover_notes,
                  acknowledged_at, created_at
        `,
        [
          params.clinicId,
          params.wardName,
          params.shiftLabel,
          params.nurseUserId,
          params.pendingTaskCount,
          params.handoverNotes,
        ],
      );
      const r = ins.rows[0]!;
      await this.insertAudit(client, {
        actorUserId: params.nurseUserId,
        clinicId: params.clinicId,
        action: "nurse.shift_handover.create",
        resourceType: "nurse_shift_handover",
        resourceId: r.id,
        requestId: params.requestId,
        clientIp: params.clientIp,
      });
      await client.query("COMMIT");
      return {
        id: r.id,
        clinic_id: r.clinic_id,
        ward_name: r.ward_name,
        shift_label: r.shift_label,
        outgoing_nurse_user_id: r.outgoing_nurse_user_id,
        outgoing_nurse_name: spRes.rows[0]?.full_name ?? "Nurse",
        incoming_nurse_user_id: null,
        pending_task_count: Number(r.pending_task_count),
        handover_notes: r.handover_notes,
        acknowledged_at: null,
        created_at: toIso(r.created_at),
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async acknowledgeNurseHandover(params: {
    nurseUserId: string;
    clinicId: string;
    handoverId: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<NurseHandoverDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const upd = await client.query(
        `
        UPDATE public.nurse_shift_handovers h
        SET incoming_nurse_user_id = $1, acknowledged_at = now()
        WHERE h.id = $2 AND h.clinic_id = $3 AND h.acknowledged_at IS NULL
        RETURNING h.id, h.clinic_id, h.ward_name, h.shift_label, h.outgoing_nurse_user_id,
                  h.incoming_nurse_user_id, h.pending_task_count, h.handover_notes,
                  h.acknowledged_at, h.created_at
        `,
        [params.nurseUserId, params.handoverId, params.clinicId],
      );
      const r = upd.rows[0];
      if (!r) {
        throw new ManagerPortalError(
          404,
          "HANDOVER_NOT_FOUND",
          "Handover not found",
          "No unacknowledged handover found.",
        );
      }
      await this.insertAudit(client, {
        actorUserId: params.nurseUserId,
        clinicId: params.clinicId,
        action: "nurse.shift_handover.acknowledge",
        resourceType: "nurse_shift_handover",
        resourceId: r.id,
        requestId: params.requestId,
        clientIp: params.clientIp,
      });
      await client.query("COMMIT");
      return {
        id: r.id,
        clinic_id: r.clinic_id,
        ward_name: r.ward_name,
        shift_label: r.shift_label,
        outgoing_nurse_user_id: r.outgoing_nurse_user_id,
        outgoing_nurse_name: "Nurse",
        incoming_nurse_user_id: r.incoming_nurse_user_id,
        pending_task_count: Number(r.pending_task_count),
        handover_notes: r.handover_notes,
        acknowledged_at: r.acknowledged_at ? toIso(r.acknowledged_at) : null,
        created_at: toIso(r.created_at),
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async escalateNurseTask(params: {
    actorUserId: string;
    clinicId: string;
    taskId: string;
    severity: EscalationSeverity;
    reason: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<NurseTaskEscalationDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const taskRes = await client.query<{ id: string; ordering_doctor_user_id: string }>(
        `SELECT id, ordering_doctor_user_id FROM public.nurse_care_tasks WHERE id = $1 AND clinic_id = $2 LIMIT 1`,
        [params.taskId, params.clinicId],
      );
      const task = taskRes.rows[0];
      if (!task) {
        throw new ManagerPortalError(
          404,
          "NURSE_TASK_NOT_FOUND",
          "Nurse task not found",
          "Task does not belong to this clinic.",
        );
      }

      const ins = await client.query(
        `
        INSERT INTO public.nurse_task_escalations (
          clinic_id, task_id, escalated_by_user_id, severity, reason
        ) VALUES ($1, $2, $3, $4, $5)
        RETURNING id, clinic_id, task_id, escalated_by_user_id, severity, reason, created_at
        `,
        [params.clinicId, params.taskId, params.actorUserId, params.severity, params.reason],
      );
      const r = ins.rows[0]!;
      await client.query(
        `
        INSERT INTO public.user_notifications (
          recipient_user_id, category, title, message, reference_type, reference_id
        ) VALUES ($1, 'nurse_escalation', $2, $3, 'nurse_task_escalation', $4)
        `,
        [
          task.ordering_doctor_user_id,
          `Nurse Task Escalation (${params.severity})`,
          `A clinical care task requires attention: ${params.reason}`,
          r.id,
        ],
      );
      await this.insertAudit(client, {
        actorUserId: params.actorUserId,
        clinicId: params.clinicId,
        action: "nurse.task.escalate",
        resourceType: "nurse_task_escalation",
        resourceId: r.id,
        requestId: params.requestId,
        clientIp: params.clientIp,
        metadata: { severity: params.severity },
      });
      await client.query("COMMIT");
      return {
        id: r.id,
        clinic_id: r.clinic_id,
        task_id: r.task_id,
        escalated_by_user_id: r.escalated_by_user_id,
        severity: r.severity,
        reason: r.reason,
        created_at: toIso(r.created_at),
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async listClinicEscalations(params: { clinicId: string }): Promise<NurseTaskEscalationDTO[]> {
    const pool = await this.getPool();
    const res = await pool.query(
      `
      SELECT id, clinic_id, task_id, escalated_by_user_id, severity, reason, created_at
      FROM public.nurse_task_escalations
      WHERE clinic_id = $1
      ORDER BY created_at DESC
      LIMIT 50
      `,
      [params.clinicId],
    );
    return res.rows.map((r) => ({
      id: r.id,
      clinic_id: r.clinic_id,
      task_id: r.task_id,
      escalated_by_user_id: r.escalated_by_user_id,
      severity: r.severity,
      reason: r.reason,
      created_at: toIso(r.created_at),
    }));
  }

  async createPatientAdmission(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
    bedId: string | null;
    wardName: string;
    admissionReason: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<PatientAdmissionDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const patRes = await client.query<{ full_name: string; namma_arogya_id: string }>(
        `SELECT full_name, namma_arogya_id FROM public.patients WHERE id = $1 LIMIT 1`,
        [params.patientId],
      );
      const pat = patRes.rows[0];
      if (!pat) {
        throw new ManagerPortalError(
          404,
          "PATIENT_NOT_FOUND",
          "Patient not found",
          "Patient not found.",
        );
      }

      let bedCode: string | null = null;
      if (params.bedId) {
        const bedUpd = await client.query<{ bed_code: string }>(
          `
          UPDATE public.clinic_wards_beds
          SET status = 'occupied', updated_at = now()
          WHERE id = $1 AND clinic_id = $2 AND status IN ('available', 'reserved')
          RETURNING bed_code
          `,
          [params.bedId, params.clinicId],
        );
        if (!bedUpd.rows[0]) {
          throw new ManagerPortalError(
            409,
            "BED_UNAVAILABLE",
            "Bed unavailable",
            "Selected bed does not exist in this clinic or is currently occupied.",
          );
        }
        bedCode = bedUpd.rows[0].bed_code;
      }

      const ins = await client.query(
        `
        INSERT INTO public.patient_admissions (
          clinic_id, patient_id, bed_id, admitting_doctor_user_id,
          ward_name, admission_reason, status
        ) VALUES ($1, $2, $3, $4, $5, $6, 'admitted')
        RETURNING id, clinic_id, patient_id, bed_id, admitting_doctor_user_id,
                  ward_name, admission_reason, status, admitted_at, discharged_at, discharge_notes
        `,
        [
          params.clinicId,
          params.patientId,
          params.bedId,
          params.doctorUserId,
          params.wardName,
          params.admissionReason,
        ],
      );
      const r = ins.rows[0]!;
      await this.insertAudit(client, {
        actorUserId: params.doctorUserId,
        clinicId: params.clinicId,
        patientId: params.patientId,
        action: "doctor.admission.create",
        resourceType: "patient_admission",
        resourceId: r.id,
        requestId: params.requestId,
        clientIp: params.clientIp,
      });
      await client.query("COMMIT");
      return {
        id: r.id,
        clinic_id: r.clinic_id,
        patient_id: r.patient_id,
        patient_name: pat.full_name,
        patient_namma_arogya_id: pat.namma_arogya_id,
        bed_id: r.bed_id ?? null,
        bed_code: bedCode,
        admitting_doctor_user_id: r.admitting_doctor_user_id,
        ward_name: r.ward_name,
        admission_reason: r.admission_reason,
        status: r.status,
        admitted_at: toIso(r.admitted_at),
        discharged_at: null,
        discharge_notes: r.discharge_notes,
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async listClinicAdmissions(params: { clinicId: string }): Promise<PatientAdmissionDTO[]> {
    const pool = await this.getPool();
    const res = await pool.query(
      `
      SELECT a.id, a.clinic_id, a.patient_id, p.full_name AS patient_name,
             p.namma_arogya_id AS patient_namma_arogya_id, a.bed_id, b.bed_code,
             a.admitting_doctor_user_id, a.ward_name, a.admission_reason, a.status,
             a.admitted_at, a.discharged_at, a.discharge_notes
      FROM public.patient_admissions a
      JOIN public.patients p ON p.id = a.patient_id
      LEFT JOIN public.clinic_wards_beds b ON b.id = a.bed_id
      WHERE a.clinic_id = $1
      ORDER BY a.admitted_at DESC
      LIMIT 100
      `,
      [params.clinicId],
    );
    return res.rows.map((r) => ({
      id: r.id,
      clinic_id: r.clinic_id,
      patient_id: r.patient_id,
      patient_name: r.patient_name,
      patient_namma_arogya_id: r.patient_namma_arogya_id,
      bed_id: r.bed_id ?? null,
      bed_code: r.bed_code ?? null,
      admitting_doctor_user_id: r.admitting_doctor_user_id,
      ward_name: r.ward_name,
      admission_reason: r.admission_reason,
      status: r.status,
      admitted_at: toIso(r.admitted_at),
      discharged_at: r.discharged_at ? toIso(r.discharged_at) : null,
      discharge_notes: r.discharge_notes,
    }));
  }

  async dischargePatientAdmission(params: {
    doctorUserId: string;
    clinicId: string;
    admissionId: string;
    dischargeNotes: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<PatientAdmissionDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const upd = await client.query(
        `
        UPDATE public.patient_admissions a
        SET status = 'discharged', discharged_at = now(), discharge_notes = $1, updated_at = now()
        FROM public.patients p
        WHERE a.id = $2 AND a.clinic_id = $3 AND a.status = 'admitted' AND p.id = a.patient_id
        RETURNING a.id, a.clinic_id, a.patient_id, p.full_name AS patient_name,
                  p.namma_arogya_id AS patient_namma_arogya_id, a.bed_id,
                  a.admitting_doctor_user_id, a.ward_name, a.admission_reason, a.status,
                  a.admitted_at, a.discharged_at, a.discharge_notes
        `,
        [params.dischargeNotes, params.admissionId, params.clinicId],
      );
      const r = upd.rows[0];
      if (!r) {
        throw new ManagerPortalError(
          404,
          "ADMISSION_NOT_FOUND",
          "Active admission not found",
          "No active admission found to discharge.",
        );
      }
      if (r.bed_id) {
        await client.query(
          `UPDATE public.clinic_wards_beds SET status = 'available', updated_at = now() WHERE id = $1`,
          [r.bed_id],
        );
      }
      await this.insertAudit(client, {
        actorUserId: params.doctorUserId,
        clinicId: params.clinicId,
        patientId: r.patient_id,
        action: "doctor.admission.discharge",
        resourceType: "patient_admission",
        resourceId: r.id,
        requestId: params.requestId,
        clientIp: params.clientIp,
      });
      await client.query("COMMIT");
      return {
        id: r.id,
        clinic_id: r.clinic_id,
        patient_id: r.patient_id,
        patient_name: r.patient_name,
        patient_namma_arogya_id: r.patient_namma_arogya_id,
        bed_id: r.bed_id ?? null,
        bed_code: null,
        admitting_doctor_user_id: r.admitting_doctor_user_id,
        ward_name: r.ward_name,
        admission_reason: r.admission_reason,
        status: r.status,
        admitted_at: toIso(r.admitted_at),
        discharged_at: r.discharged_at ? toIso(r.discharged_at) : null,
        discharge_notes: r.discharge_notes,
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
}
