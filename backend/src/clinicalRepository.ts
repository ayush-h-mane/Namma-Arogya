/**
 * Slice 4 PostgreSQL 17 Longitudinal Clinical Authoring, Read-Only Patient Views,
 * Deterministic Summary Rollup & Append-Only Addenda Repository.
 *
 * Security & medico-legal invariants:
 * - Patients have ZERO write methods in this repository (strictly read-only views).
 * - Patient encounter reads query `public.v_patient_encounter_read` (security_invoker = true),
 *   strictly excluding drafts and `private_clinical_notes` (ADR-04 / OD-09).
 * - Doctor writes bind `authoring_clinic_id` and `authoring_doctor_user_id` strictly from the
 *   verified active clinic session (DOC-01).
 * - Clinic B can READ finalized Clinic A records across providers, but can NEVER edit drafts
 *   or append addenda to Clinic A records (`403 CROSS_CLINIC_EDIT_FORBIDDEN` / `OD-08` Option A).
 * - Finalized encounters & prescriptions are locked by PostgreSQL 17 triggers (`NEG-12`).
 * - Every write and longitudinal read records a zero-PHI row in immutable `public.audit_logs`.
 */

import { createDatabaseConnector } from "@aws-amplifygen3/db-js";
import pg from "pg";

import { decryptSensitiveField, encryptSensitiveField } from "./fieldCrypto.js";
import { PatientAccessGrantRequiredError } from "./longitudinalRepository.js";
import { sanitizeAuditMetadata } from "./schemas.js";

const PRIVATE_NOTES_CRYPTO_PURPOSE = "clinical:private_notes";

export interface ClinicalAddendumDTO {
  readonly id: string;
  readonly target_type: "encounter" | "prescription" | "history_entry";
  readonly target_id: string;
  readonly encounter_id: string | null;
  readonly patient_id: string;
  readonly authoring_clinic_id: string;
  readonly authoring_clinic_name: string;
  readonly authoring_doctor_user_id: string;
  readonly authoring_doctor_name: string;
  readonly reason: string;
  readonly correction_text: string;
  readonly created_at: string;
}

export interface PrescriptionItemDTO {
  readonly id: string;
  readonly medicine_name: string;
  readonly dosage: string;
  readonly frequency: string;
  readonly duration: string;
  readonly instructions: string;
  readonly sort_order: number;
}

export interface PrescriptionDTO {
  readonly id: string;
  readonly encounter_id: string;
  readonly patient_id: string;
  readonly authoring_clinic_id: string;
  readonly authoring_clinic_name: string;
  readonly authoring_clinic_city: string;
  readonly authoring_doctor_user_id: string;
  readonly authoring_doctor_name: string;
  readonly authoring_doctor_specialty: string;
  readonly notes: string;
  readonly status: "draft" | "finalized" | "amended";
  readonly finalized_at: string | null;
  readonly created_at: string;
  readonly items: PrescriptionItemDTO[];
  readonly addenda: ClinicalAddendumDTO[];
  readonly amendable_by_current_doctor: boolean;
}

export interface EncounterDTO {
  readonly id: string;
  readonly patient_id: string;
  readonly authoring_clinic_id: string;
  readonly authoring_clinic_name: string;
  readonly authoring_clinic_city: string;
  readonly authoring_doctor_user_id: string;
  readonly authoring_doctor_name: string;
  readonly authoring_doctor_registration_number: string;
  readonly authoring_doctor_specialty: string;
  readonly discipline: "medical" | "dental";
  readonly encounter_date: string;
  readonly chief_complaint: string;
  readonly examination_analysis: string;
  readonly private_clinical_notes?: string | null;
  readonly status: "draft" | "finalized" | "amended";
  readonly finalized_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly editable_by_current_doctor: boolean;
  readonly amendable_by_current_doctor: boolean;
  readonly prescriptions: PrescriptionDTO[];
  readonly addenda: ClinicalAddendumDTO[];
}

export interface HistoryEntryDTO {
  readonly id: string;
  readonly patient_id: string;
  readonly authoring_clinic_id: string;
  readonly authoring_clinic_name: string;
  readonly authoring_clinic_city: string;
  readonly authoring_doctor_user_id: string;
  readonly authoring_doctor_name: string;
  readonly encounter_id: string | null;
  readonly category: "allergy" | "medical_condition" | "dental_history" | "surgery";
  readonly title: string;
  readonly clinical_status: "active" | "resolved" | "completed";
  readonly recorded_date: string;
  readonly details: string;
  readonly created_at: string;
  readonly addenda: ClinicalAddendumDTO[];
  readonly amendable_by_current_doctor: boolean;
}

export interface AppointmentDTO {
  readonly id: string;
  readonly patient_id: string;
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
  readonly status: "scheduled" | "checked_in" | "completed" | "cancelled" | "no_show";
  readonly queue_token?: string | null;
  readonly checked_in_at?: string | null;
  readonly notes: string;
  readonly created_at: string;
}

export interface RecentEncounterHeadlineDTO {
  readonly encounter_id: string;
  readonly encounter_date: string;
  readonly discipline: "medical" | "dental";
  readonly clinic_name: string;
  readonly doctor_name: string;
  readonly chief_complaint: string;
  readonly status: "finalized" | "amended";
}

export interface DeterministicClinicalSummaryDTO {
  readonly generated_mode: "deterministic_structured_rollup";
  readonly active_allergies: string[];
  readonly ongoing_conditions: string[];
  readonly recent_surgeries: string[];
  readonly recent_surgeries_count: number;
  readonly active_prescriptions_count: number;
  readonly total_finalized_encounters: number;
  readonly last_encounter_at: string | null;
  readonly recent_encounter_headlines: RecentEncounterHeadlineDTO[];
}

export interface ClinicalRecordsBundleDTO {
  readonly summary: DeterministicClinicalSummaryDTO;
  readonly history_entries: HistoryEntryDTO[];
  readonly surgeries: HistoryEntryDTO[];
  readonly encounters: EncounterDTO[];
  readonly prescriptions: PrescriptionDTO[];
  readonly appointments: AppointmentDTO[];
}

export interface PatientPortalRecordsDTO extends ClinicalRecordsBundleDTO {
  readonly patient_id: string;
  readonly namma_arogya_id: string;
  readonly clinical_records_read_only: true;
}

export class ClinicalDomainError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly title: string,
    message: string,
  ) {
    super(message);
    this.name = "ClinicalDomainError";
  }
}

export interface ClinicalRepository {
  getBundleForDoctor(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
  }): Promise<ClinicalRecordsBundleDTO>;

  getPortalRecordsForPatient(params: {
    patientUserId: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<PatientPortalRecordsDTO | null>;

  createEncounter(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
    discipline: "medical" | "dental";
    encounterDate?: string;
    chiefComplaint: string;
    examinationAnalysis: string;
    privateClinicalNotes?: string | null;
    finalizeImmediately: boolean;
    requestId: string;
    clientIp: string | null;
  }): Promise<EncounterDTO>;

  updateDraftEncounter(params: {
    doctorUserId: string;
    clinicId: string;
    encounterId: string;
    chiefComplaint?: string;
    examinationAnalysis?: string;
    privateClinicalNotes?: string | null;
    requestId: string;
    clientIp: string | null;
  }): Promise<EncounterDTO>;

  finalizeEncounter(params: {
    doctorUserId: string;
    clinicId: string;
    encounterId: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<EncounterDTO>;

  createHistoryEntry(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
    category: "allergy" | "medical_condition" | "dental_history" | "surgery";
    title: string;
    clinicalStatus: "active" | "resolved" | "completed";
    recordedDate?: string;
    details: string;
    encounterId?: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<HistoryEntryDTO>;

  createPrescription(params: {
    doctorUserId: string;
    clinicId: string;
    encounterId: string;
    notes: string;
    items: Array<{
      medicine_name: string;
      dosage: string;
      frequency: string;
      duration: string;
      instructions: string;
    }>;
    requestId: string;
    clientIp: string | null;
  }): Promise<PrescriptionDTO>;

  createAddendum(params: {
    doctorUserId: string;
    clinicId: string;
    targetType: "encounter" | "prescription" | "history_entry";
    targetId: string;
    reason: string;
    correctionText: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<ClinicalAddendumDTO>;

  createAppointment(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
    scheduledStartAt: string;
    scheduledEndAt: string;
    visitType: "consultation" | "follow_up" | "dental_procedure" | "review";
    notes: string;
    encounterId?: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<AppointmentDTO>;
}

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

function toDateStr(val: Date | string): string {
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  return String(val).slice(0, 10);
}

export function buildDeterministicSummary(params: {
  historyEntries: readonly HistoryEntryDTO[];
  surgeries: readonly HistoryEntryDTO[];
  encounters: readonly EncounterDTO[];
  prescriptions: readonly PrescriptionDTO[];
}): DeterministicClinicalSummaryDTO {
  const activeAllergies = params.historyEntries
    .filter((h) => h.category === "allergy" && h.clinical_status === "active")
    .map((h) => h.title);

  const ongoingConditions = params.historyEntries
    .filter(
      (h) =>
        (h.category === "medical_condition" || h.category === "dental_history") &&
        h.clinical_status === "active",
    )
    .map((h) => h.title);

  const recentSurgeries = params.surgeries.slice(0, 5).map((s) => `${s.title} (${s.recorded_date})`);

  const finalizedEncounters = params.encounters.filter(
    (e) => e.status === "finalized" || e.status === "amended",
  );
  const finalizedPrescriptions = params.prescriptions.filter(
    (rx) => rx.status === "finalized" || rx.status === "amended",
  );

  const headlines: RecentEncounterHeadlineDTO[] = finalizedEncounters.slice(0, 3).map((e) => ({
    encounter_id: e.id,
    encounter_date: e.encounter_date,
    discipline: e.discipline,
    clinic_name: e.authoring_clinic_name,
    doctor_name: e.authoring_doctor_name,
    chief_complaint: e.chief_complaint,
    status: e.status === "amended" ? "amended" : "finalized",
  }));

  return {
    generated_mode: "deterministic_structured_rollup",
    active_allergies: Array.from(new Set(activeAllergies)),
    ongoing_conditions: Array.from(new Set(ongoingConditions)),
    recent_surgeries: recentSurgeries,
    recent_surgeries_count: params.surgeries.length,
    active_prescriptions_count: finalizedPrescriptions.length,
    total_finalized_encounters: finalizedEncounters.length,
    last_encounter_at: finalizedEncounters[0]?.finalized_at ?? null,
    recent_encounter_headlines: headlines,
  };
}

export class PostgresClinicalRepository implements ClinicalRepository {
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
      WHERE patient_id = $1
        AND clinic_id = $2
        AND doctor_user_id = $3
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
      resourceType: string;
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
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)
      `,
      [
        params.contour,
        params.actorUserId,
        params.clinicId,
        params.patientId,
        params.action,
        params.resourceType,
        params.resourceId,
        params.outcome,
        params.requestId,
        params.clientIp,
        JSON.stringify(sanitizeAuditMetadata(params.metadata)),
      ],
    );
  }

  private async loadBundleInClient(
    client: pg.PoolClient,
    params: {
      patientId: string;
      mode: "patient" | "doctor";
      viewingClinicId?: string;
      viewingDoctorUserId?: string;
    },
  ): Promise<ClinicalRecordsBundleDTO> {
    const isDoctor = params.mode === "doctor";

    // 1. Load addenda for patient
    const addendaRes = await client.query<{
      id: string;
      target_type: "encounter" | "prescription" | "history_entry";
      target_id: string;
      encounter_id: string | null;
      patient_id: string;
      authoring_clinic_id: string;
      authoring_clinic_name: string;
      authoring_doctor_user_id: string;
      authoring_doctor_name: string;
      reason: string;
      correction_text: string;
      created_at: Date | string;
    }>(
      `
      SELECT
        a.id, a.target_type, a.target_id, a.encounter_id, a.patient_id,
        a.authoring_clinic_id, c.name AS authoring_clinic_name,
        a.authoring_doctor_user_id, dp.full_name AS authoring_doctor_name,
        a.reason, a.correction_text, a.created_at
      FROM public.clinical_addenda a
      JOIN public.clinics c ON c.id = a.authoring_clinic_id
      JOIN public.doctor_profiles dp ON dp.user_id = a.authoring_doctor_user_id
      WHERE a.patient_id = $1
      ORDER BY a.created_at ASC
      LIMIT 200
      `,
      [params.patientId],
    );

    const addendaByTarget = new Map<string, ClinicalAddendumDTO[]>();
    for (const row of addendaRes.rows) {
      const dto: ClinicalAddendumDTO = {
        ...row,
        created_at: toIso(row.created_at),
      };
      const key = `${row.target_type}:${row.target_id}`;
      const list = addendaByTarget.get(key) ?? [];
      list.push(dto);
      addendaByTarget.set(key, list);
    }

    // 2. Load history entries & surgeries
    const histRes = await client.query<{
      id: string;
      patient_id: string;
      authoring_clinic_id: string;
      authoring_clinic_name: string;
      authoring_clinic_city: string;
      authoring_doctor_user_id: string;
      authoring_doctor_name: string;
      encounter_id: string | null;
      category: "allergy" | "medical_condition" | "dental_history" | "surgery";
      title: string;
      clinical_status: "active" | "resolved" | "completed";
      recorded_date: Date | string;
      details: string;
      created_at: Date | string;
    }>(
      `
      SELECT
        h.id, h.patient_id, h.authoring_clinic_id, c.name AS authoring_clinic_name,
        c.city AS authoring_clinic_city, h.authoring_doctor_user_id,
        dp.full_name AS authoring_doctor_name, h.encounter_id, h.category,
        h.title, h.clinical_status, h.recorded_date, h.details, h.created_at
      FROM public.medical_dental_history_entries h
      JOIN public.clinics c ON c.id = h.authoring_clinic_id
      JOIN public.doctor_profiles dp ON dp.user_id = h.authoring_doctor_user_id
      WHERE h.patient_id = $1
      ORDER BY h.recorded_date DESC, h.created_at DESC
      LIMIT 150
      `,
      [params.patientId],
    );

    const allHistory: HistoryEntryDTO[] = histRes.rows.map((r) => ({
      ...r,
      recorded_date: toDateStr(r.recorded_date),
      created_at: toIso(r.created_at),
      addenda: addendaByTarget.get(`history_entry:${r.id}`) ?? [],
      amendable_by_current_doctor:
        isDoctor &&
        r.authoring_clinic_id === params.viewingClinicId &&
        r.authoring_doctor_user_id === params.viewingDoctorUserId,
    }));
    const surgeries = allHistory.filter((h) => h.category === "surgery");
    const historyEntries = allHistory.filter((h) => h.category !== "surgery");

    // 3. Load prescriptions + items (patients see ONLY finalized/amended; doctor sees finalized/amended + own drafts at active clinic)
    const rxRes = isDoctor
      ? await client.query<{
          id: string;
          encounter_id: string;
          patient_id: string;
          authoring_clinic_id: string;
          authoring_clinic_name: string;
          authoring_clinic_city: string;
          authoring_doctor_user_id: string;
          authoring_doctor_name: string;
          authoring_doctor_specialty: string;
          notes: string;
          status: "draft" | "finalized" | "amended";
          finalized_at: Date | string | null;
          created_at: Date | string;
        }>(
          `
          SELECT
            rx.id, rx.encounter_id, rx.patient_id, rx.authoring_clinic_id,
            c.name AS authoring_clinic_name, c.city AS authoring_clinic_city,
            rx.authoring_doctor_user_id, dp.full_name AS authoring_doctor_name,
            dp.specialty AS authoring_doctor_specialty, rx.notes, rx.status,
            rx.finalized_at, rx.created_at
          FROM public.prescriptions rx
          JOIN public.clinics c ON c.id = rx.authoring_clinic_id
          JOIN public.doctor_profiles dp ON dp.user_id = rx.authoring_doctor_user_id
          WHERE rx.patient_id = $1
            AND (
              rx.status IN ('finalized', 'amended')
              OR (rx.authoring_clinic_id = $2 AND rx.authoring_doctor_user_id = $3)
            )
          ORDER BY rx.created_at DESC
          LIMIT 100
          `,
          [params.patientId, params.viewingClinicId, params.viewingDoctorUserId],
        )
      : await client.query<{
          id: string;
          encounter_id: string;
          patient_id: string;
          authoring_clinic_id: string;
          authoring_clinic_name: string;
          authoring_clinic_city: string;
          authoring_doctor_user_id: string;
          authoring_doctor_name: string;
          authoring_doctor_specialty: string;
          notes: string;
          status: "draft" | "finalized" | "amended";
          finalized_at: Date | string | null;
          created_at: Date | string;
        }>(
          `
          SELECT
            rx.id, rx.encounter_id, rx.patient_id, rx.authoring_clinic_id,
            c.name AS authoring_clinic_name, c.city AS authoring_clinic_city,
            rx.authoring_doctor_user_id, dp.full_name AS authoring_doctor_name,
            dp.specialty AS authoring_doctor_specialty, rx.notes, rx.status,
            rx.finalized_at, rx.created_at
          FROM public.prescriptions rx
          JOIN public.clinics c ON c.id = rx.authoring_clinic_id
          JOIN public.doctor_profiles dp ON dp.user_id = rx.authoring_doctor_user_id
          WHERE rx.patient_id = $1
            AND rx.status IN ('finalized', 'amended')
          ORDER BY rx.created_at DESC
          LIMIT 100
          `,
          [params.patientId],
        );

    const rxIds = rxRes.rows.map((r) => r.id);
    const itemsByRx = new Map<string, PrescriptionItemDTO[]>();
    if (rxIds.length > 0) {
      const itemsRes = await client.query<PrescriptionItemDTO & { prescription_id: string }>(
        `
        SELECT id, prescription_id, medicine_name, dosage, frequency, duration, instructions, sort_order
        FROM public.prescription_items
        WHERE prescription_id = ANY($1::uuid[])
        ORDER BY sort_order ASC, id ASC
        `,
        [rxIds],
      );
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
    }

    const prescriptions: PrescriptionDTO[] = rxRes.rows.map((r) => ({
      ...r,
      finalized_at: r.finalized_at ? toIso(r.finalized_at) : null,
      created_at: toIso(r.created_at),
      items: itemsByRx.get(r.id) ?? [],
      addenda: addendaByTarget.get(`prescription:${r.id}`) ?? [],
      amendable_by_current_doctor:
        isDoctor &&
        (r.status === "finalized" || r.status === "amended") &&
        r.authoring_clinic_id === params.viewingClinicId &&
        r.authoring_doctor_user_id === params.viewingDoctorUserId,
    }));
    const rxByEncounter = new Map<string, PrescriptionDTO[]>();
    for (const rx of prescriptions) {
      const list = rxByEncounter.get(rx.encounter_id) ?? [];
      list.push(rx);
      rxByEncounter.set(rx.encounter_id, list);
    }

    // 4. Load encounters (patients strictly query public.v_patient_encounter_read — zero drafts, zero private notes!)
    const encRes = isDoctor
      ? await client.query<{
          id: string;
          patient_id: string;
          authoring_clinic_id: string;
          authoring_clinic_name: string;
          authoring_clinic_city: string;
          authoring_doctor_user_id: string;
          authoring_doctor_name: string;
          authoring_doctor_registration_number: string;
          authoring_doctor_specialty: string;
          discipline: "medical" | "dental";
          encounter_date: Date | string;
          chief_complaint: string;
          examination_analysis: string;
          private_clinical_notes: string | null;
          status: "draft" | "finalized" | "amended";
          finalized_at: Date | string | null;
          created_at: Date | string;
          updated_at: Date | string;
        }>(
          `
          SELECT
            e.id, e.patient_id, e.authoring_clinic_id,
            c.name AS authoring_clinic_name, c.city AS authoring_clinic_city,
            e.authoring_doctor_user_id, dp.full_name AS authoring_doctor_name,
            dp.registration_number AS authoring_doctor_registration_number,
            dp.specialty AS authoring_doctor_specialty,
            e.discipline, e.encounter_date, e.chief_complaint, e.examination_analysis,
            CASE
              WHEN e.authoring_clinic_id = $2 AND e.authoring_doctor_user_id = $3
              THEN e.private_clinical_notes
              ELSE NULL
            END AS private_clinical_notes,
            e.status, e.finalized_at, e.created_at, e.updated_at
          FROM public.encounters e
          JOIN public.clinics c ON c.id = e.authoring_clinic_id
          JOIN public.doctor_profiles dp ON dp.user_id = e.authoring_doctor_user_id
          WHERE e.patient_id = $1
            AND (
              e.status IN ('finalized', 'amended')
              OR (e.authoring_clinic_id = $2 AND e.authoring_doctor_user_id = $3)
            )
          ORDER BY e.encounter_date DESC, e.created_at DESC
          LIMIT 100
          `,
          [params.patientId, params.viewingClinicId, params.viewingDoctorUserId],
        )
      : await client.query<{
          id: string;
          patient_id: string;
          authoring_clinic_id: string;
          authoring_clinic_name: string;
          authoring_clinic_city: string;
          authoring_doctor_user_id: string;
          authoring_doctor_name: string;
          authoring_doctor_registration_number: string;
          authoring_doctor_specialty: string;
          discipline: "medical" | "dental";
          encounter_date: Date | string;
          chief_complaint: string;
          examination_analysis: string;
          status: "draft" | "finalized" | "amended";
          finalized_at: Date | string | null;
          created_at: Date | string;
          updated_at: Date | string;
        }>(
          `
          SELECT
            v.id, v.patient_id, v.authoring_clinic_id,
            c.name AS authoring_clinic_name, c.city AS authoring_clinic_city,
            v.authoring_doctor_user_id, dp.full_name AS authoring_doctor_name,
            dp.registration_number AS authoring_doctor_registration_number,
            dp.specialty AS authoring_doctor_specialty,
            v.discipline, v.encounter_date, v.chief_complaint, v.examination_analysis,
            v.status, v.finalized_at, v.created_at, v.updated_at
          FROM public.v_patient_encounter_read v
          JOIN public.clinics c ON c.id = v.authoring_clinic_id
          JOIN public.doctor_profiles dp ON dp.user_id = v.authoring_doctor_user_id
          WHERE v.patient_id = $1
          ORDER BY v.encounter_date DESC, v.created_at DESC
          LIMIT 100
          `,
          [params.patientId],
        );

    const encounters: EncounterDTO[] = encRes.rows.map((e) => {
      const isAuthorHere =
        isDoctor &&
        e.authoring_clinic_id === params.viewingClinicId &&
        e.authoring_doctor_user_id === params.viewingDoctorUserId;
      const base: EncounterDTO = {
        id: e.id,
        patient_id: e.patient_id,
        authoring_clinic_id: e.authoring_clinic_id,
        authoring_clinic_name: e.authoring_clinic_name,
        authoring_clinic_city: e.authoring_clinic_city,
        authoring_doctor_user_id: e.authoring_doctor_user_id,
        authoring_doctor_name: e.authoring_doctor_name,
        authoring_doctor_registration_number: e.authoring_doctor_registration_number,
        authoring_doctor_specialty: e.authoring_doctor_specialty,
        discipline: e.discipline,
        encounter_date: toDateStr(e.encounter_date),
        chief_complaint: e.chief_complaint,
        examination_analysis: e.examination_analysis,
        status: e.status,
        finalized_at: e.finalized_at ? toIso(e.finalized_at) : null,
        created_at: toIso(e.created_at),
        updated_at: toIso(e.updated_at),
        editable_by_current_doctor: isAuthorHere && e.status === "draft",
        amendable_by_current_doctor:
          isAuthorHere && (e.status === "finalized" || e.status === "amended"),
        prescriptions: rxByEncounter.get(e.id) ?? [],
        addenda: addendaByTarget.get(`encounter:${e.id}`) ?? [],
        ...(isDoctor && "private_clinical_notes" in e
          ? {
              private_clinical_notes: decryptSensitiveField(
                (e.private_clinical_notes as string | null) ?? null,
                PRIVATE_NOTES_CRYPTO_PURPOSE,
              ),
            }
          : {}),
      };
      return base;
    });

    // 5. Load appointments
    const apptRes = await client.query<{
      id: string;
      patient_id: string;
      clinic_id: string;
      clinic_name: string;
      clinic_city: string;
      doctor_user_id: string;
      doctor_name: string;
      doctor_specialty: string;
      encounter_id: string | null;
      scheduled_start_at: Date | string;
      scheduled_end_at: Date | string;
      visit_type: "consultation" | "follow_up" | "dental_procedure" | "review";
      status: "scheduled" | "checked_in" | "completed" | "cancelled" | "no_show";
      queue_token: string | null;
      checked_in_at: Date | string | null;
      notes: string;
      created_at: Date | string;
    }>(
      `
      SELECT
        a.id, a.patient_id, a.clinic_id, c.name AS clinic_name, c.city AS clinic_city,
        a.doctor_user_id, dp.full_name AS doctor_name, dp.specialty AS doctor_specialty,
        a.encounter_id, a.scheduled_start_at, a.scheduled_end_at,
        a.visit_type, a.status, a.queue_token, a.checked_in_at, a.notes, a.created_at
      FROM public.appointments a
      JOIN public.clinics c ON c.id = a.clinic_id
      JOIN public.doctor_profiles dp ON dp.user_id = a.doctor_user_id
      WHERE a.patient_id = $1
      ORDER BY a.scheduled_start_at DESC
      LIMIT 100
      `,
      [params.patientId],
    );

    const appointments: AppointmentDTO[] = apptRes.rows.map((a) => ({
      ...a,
      checked_in_at: a.checked_in_at ? toIso(a.checked_in_at) : null,
      scheduled_start_at: toIso(a.scheduled_start_at),
      scheduled_end_at: toIso(a.scheduled_end_at),
      created_at: toIso(a.created_at),
    }));

    return {
      summary: buildDeterministicSummary({
        historyEntries,
        surgeries,
        encounters,
        prescriptions,
      }),
      history_entries: historyEntries,
      surgeries,
      encounters,
      prescriptions,
      appointments,
    };
  }

  async getBundleForDoctor(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
  }): Promise<ClinicalRecordsBundleDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      return await this.loadBundleInClient(client, {
        patientId: params.patientId,
        mode: "doctor",
        viewingClinicId: params.clinicId,
        viewingDoctorUserId: params.doctorUserId,
      });
    } finally {
      client.release();
    }
  }

  async getPortalRecordsForPatient(params: {
    patientUserId: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<PatientPortalRecordsDTO | null> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const patRes = await client.query<{ id: string; namma_arogya_id: string }>(
        "SELECT id, namma_arogya_id FROM public.patients WHERE user_id = $1 LIMIT 1",
        [params.patientUserId],
      );
      const patient = patRes.rows[0];
      if (!patient) {
        await client.query("ROLLBACK");
        return null;
      }

      const bundle = await this.loadBundleInClient(client, {
        patientId: patient.id,
        mode: "patient",
      });

      await this.insertAudit(client, {
        contour: "patient_portal",
        actorUserId: params.patientUserId,
        clinicId: null,
        patientId: patient.id,
        action: "patient.records.read",
        resourceType: "patient_longitudinal_record",
        resourceId: patient.id,
        outcome: "success",
        requestId: params.requestId,
        clientIp: params.clientIp,
      });

      await client.query("COMMIT");
      return {
        patient_id: patient.id,
        namma_arogya_id: patient.namma_arogya_id,
        clinical_records_read_only: true,
        ...bundle,
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  private async loadSingleEncounterForDoctor(
    client: pg.PoolClient,
    encounterId: string,
    viewingClinicId: string,
    viewingDoctorUserId: string,
  ): Promise<EncounterDTO> {
    const res = await client.query<{
      id: string;
      patient_id: string;
      authoring_clinic_id: string;
      authoring_clinic_name: string;
      authoring_clinic_city: string;
      authoring_doctor_user_id: string;
      authoring_doctor_name: string;
      authoring_doctor_registration_number: string;
      authoring_doctor_specialty: string;
      discipline: "medical" | "dental";
      encounter_date: Date | string;
      chief_complaint: string;
      examination_analysis: string;
      private_clinical_notes: string | null;
      status: "draft" | "finalized" | "amended";
      finalized_at: Date | string | null;
      created_at: Date | string;
      updated_at: Date | string;
    }>(
      `
      SELECT
        e.id, e.patient_id, e.authoring_clinic_id,
        c.name AS authoring_clinic_name, c.city AS authoring_clinic_city,
        e.authoring_doctor_user_id, dp.full_name AS authoring_doctor_name,
        dp.registration_number AS authoring_doctor_registration_number,
        dp.specialty AS authoring_doctor_specialty,
        e.discipline, e.encounter_date, e.chief_complaint, e.examination_analysis,
        e.private_clinical_notes, e.status, e.finalized_at, e.created_at, e.updated_at
      FROM public.encounters e
      JOIN public.clinics c ON c.id = e.authoring_clinic_id
      JOIN public.doctor_profiles dp ON dp.user_id = e.authoring_doctor_user_id
      WHERE e.id = $1
      LIMIT 1
      `,
      [encounterId],
    );
    const e = res.rows[0]!;
    const isAuthorHere =
      e.authoring_clinic_id === viewingClinicId &&
      e.authoring_doctor_user_id === viewingDoctorUserId;
    return {
      id: e.id,
      patient_id: e.patient_id,
      authoring_clinic_id: e.authoring_clinic_id,
      authoring_clinic_name: e.authoring_clinic_name,
      authoring_clinic_city: e.authoring_clinic_city,
      authoring_doctor_user_id: e.authoring_doctor_user_id,
      authoring_doctor_name: e.authoring_doctor_name,
      authoring_doctor_registration_number: e.authoring_doctor_registration_number,
      authoring_doctor_specialty: e.authoring_doctor_specialty,
      discipline: e.discipline,
      encounter_date: toDateStr(e.encounter_date),
      chief_complaint: e.chief_complaint,
      examination_analysis: e.examination_analysis,
      private_clinical_notes: isAuthorHere
        ? decryptSensitiveField(e.private_clinical_notes, PRIVATE_NOTES_CRYPTO_PURPOSE)
        : null,
      status: e.status,
      finalized_at: e.finalized_at ? toIso(e.finalized_at) : null,
      created_at: toIso(e.created_at),
      updated_at: toIso(e.updated_at),
      editable_by_current_doctor: isAuthorHere && e.status === "draft",
      amendable_by_current_doctor:
        isAuthorHere && (e.status === "finalized" || e.status === "amended"),
      prescriptions: [],
      addenda: [],
    };
  }

  async createEncounter(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
    discipline: "medical" | "dental";
    encounterDate?: string;
    chiefComplaint: string;
    examinationAnalysis: string;
    privateClinicalNotes?: string | null;
    finalizeImmediately: boolean;
    requestId: string;
    clientIp: string | null;
  }): Promise<EncounterDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await this.assertLiveGrant(client, params.doctorUserId, params.clinicId, params.patientId);

      const status = params.finalizeImmediately ? "finalized" : "draft";
      const ins = await client.query<{ id: string }>(
        `
        INSERT INTO public.encounters (
          patient_id, authoring_clinic_id, authoring_doctor_user_id,
          discipline, encounter_date, chief_complaint, examination_analysis,
          private_clinical_notes, status, finalized_at
        ) VALUES (
          $1::uuid, $2::uuid, $3::text, $4::varchar, COALESCE($5::date, current_date),
          $6::text, $7::text, $8::text, $9::varchar,
          CASE WHEN $10::boolean THEN now() ELSE NULL END
        )
        RETURNING id
        `,
        [
          params.patientId,
          params.clinicId,
          params.doctorUserId,
          params.discipline,
          params.encounterDate ?? null,
          params.chiefComplaint,
          params.examinationAnalysis,
          encryptSensitiveField(params.privateClinicalNotes ?? null, PRIVATE_NOTES_CRYPTO_PURPOSE),
          status,
          params.finalizeImmediately,
        ],
      );
      const encId = ins.rows[0]!.id;

      await this.insertAudit(client, {
        contour: "tenant_staff",
        actorUserId: params.doctorUserId,
        clinicId: params.clinicId,
        patientId: params.patientId,
        action: params.finalizeImmediately ? "doctor.encounter.finalize" : "doctor.encounter.create",
        resourceType: "encounter",
        resourceId: encId,
        outcome: "success",
        requestId: params.requestId,
        clientIp: params.clientIp,
        metadata: { discipline: params.discipline, status },
      });

      const dto = await this.loadSingleEncounterForDoctor(
        client,
        encId,
        params.clinicId,
        params.doctorUserId,
      );
      await client.query("COMMIT");
      return dto;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async updateDraftEncounter(params: {
    doctorUserId: string;
    clinicId: string;
    encounterId: string;
    chiefComplaint?: string;
    examinationAnalysis?: string;
    privateClinicalNotes?: string | null;
    requestId: string;
    clientIp: string | null;
  }): Promise<EncounterDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const curRes = await client.query<{
        id: string;
        patient_id: string;
        authoring_clinic_id: string;
        authoring_doctor_user_id: string;
        status: string;
      }>(
        `
        SELECT id, patient_id, authoring_clinic_id, authoring_doctor_user_id, status
        FROM public.encounters
        WHERE id = $1
        FOR UPDATE
        `,
        [params.encounterId],
      );
      const cur = curRes.rows[0];
      if (!cur) {
        throw new ClinicalDomainError(404, "ENCOUNTER_NOT_FOUND", "Not found", "Encounter not found.");
      }
      if (
        cur.authoring_clinic_id !== params.clinicId ||
        cur.authoring_doctor_user_id !== params.doctorUserId
      ) {
        throw new ClinicalDomainError(
          403,
          "CROSS_CLINIC_EDIT_FORBIDDEN",
          "Cross-clinic modification forbidden",
          "Only the original authoring doctor inside the authoring clinic may edit a draft encounter.",
        );
      }
      if (cur.status !== "draft") {
        throw new ClinicalDomainError(
          409,
          "RECORD_FINALIZED_IMMUTABLE",
          "Finalized record is immutable",
          "Finalized encounters cannot be edited in place. Append a clinical addendum instead.",
        );
      }

      await client.query(
        `
        UPDATE public.encounters
        SET
          chief_complaint = COALESCE($1::text, chief_complaint),
          examination_analysis = COALESCE($2::text, examination_analysis),
          private_clinical_notes = CASE WHEN $3::boolean THEN $4::text ELSE private_clinical_notes END,
          updated_at = now()
        WHERE id = $5::uuid
        `,
        [
          params.chiefComplaint ?? null,
          params.examinationAnalysis ?? null,
          params.privateClinicalNotes !== undefined,
          params.privateClinicalNotes !== undefined
            ? encryptSensitiveField(params.privateClinicalNotes, PRIVATE_NOTES_CRYPTO_PURPOSE)
            : null,
          params.encounterId,
        ],
      );

      await this.insertAudit(client, {
        contour: "tenant_staff",
        actorUserId: params.doctorUserId,
        clinicId: params.clinicId,
        patientId: cur.patient_id,
        action: "doctor.encounter.update_draft",
        resourceType: "encounter",
        resourceId: cur.id,
        outcome: "success",
        requestId: params.requestId,
        clientIp: params.clientIp,
      });

      const dto = await this.loadSingleEncounterForDoctor(
        client,
        cur.id,
        params.clinicId,
        params.doctorUserId,
      );
      await client.query("COMMIT");
      return dto;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async finalizeEncounter(params: {
    doctorUserId: string;
    clinicId: string;
    encounterId: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<EncounterDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const curRes = await client.query<{
        id: string;
        patient_id: string;
        authoring_clinic_id: string;
        authoring_doctor_user_id: string;
        status: string;
      }>(
        `
        SELECT id, patient_id, authoring_clinic_id, authoring_doctor_user_id, status
        FROM public.encounters
        WHERE id = $1
        FOR UPDATE
        `,
        [params.encounterId],
      );
      const cur = curRes.rows[0];
      if (!cur) {
        throw new ClinicalDomainError(404, "ENCOUNTER_NOT_FOUND", "Not found", "Encounter not found.");
      }
      if (
        cur.authoring_clinic_id !== params.clinicId ||
        cur.authoring_doctor_user_id !== params.doctorUserId
      ) {
        throw new ClinicalDomainError(
          403,
          "CROSS_CLINIC_EDIT_FORBIDDEN",
          "Cross-clinic modification forbidden",
          "Only the original authoring doctor inside the authoring clinic may finalize this encounter.",
        );
      }
      if (cur.status !== "draft") {
        throw new ClinicalDomainError(
          409,
          "RECORD_ALREADY_FINALIZED",
          "Encounter already finalized",
          "This encounter is already finalized.",
        );
      }

      await client.query(
        `
        UPDATE public.encounters
        SET status = 'finalized', finalized_at = now(), updated_at = now()
        WHERE id = $1
        `,
        [cur.id],
      );
      await client.query(
        `
        UPDATE public.prescriptions
        SET status = 'finalized', finalized_at = now(), updated_at = now()
        WHERE encounter_id = $1 AND status = 'draft'
        `,
        [cur.id],
      );

      await this.insertAudit(client, {
        contour: "tenant_staff",
        actorUserId: params.doctorUserId,
        clinicId: params.clinicId,
        patientId: cur.patient_id,
        action: "doctor.encounter.finalize",
        resourceType: "encounter",
        resourceId: cur.id,
        outcome: "success",
        requestId: params.requestId,
        clientIp: params.clientIp,
      });

      const dto = await this.loadSingleEncounterForDoctor(
        client,
        cur.id,
        params.clinicId,
        params.doctorUserId,
      );
      await client.query("COMMIT");
      return dto;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async createHistoryEntry(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
    category: "allergy" | "medical_condition" | "dental_history" | "surgery";
    title: string;
    clinicalStatus: "active" | "resolved" | "completed";
    recordedDate?: string;
    details: string;
    encounterId?: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<HistoryEntryDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await this.assertLiveGrant(client, params.doctorUserId, params.clinicId, params.patientId);

      const ins = await client.query<{ id: string }>(
        `
        INSERT INTO public.medical_dental_history_entries (
          patient_id, authoring_clinic_id, authoring_doctor_user_id, encounter_id,
          category, title, clinical_status, recorded_date, details
        ) VALUES (
          $1::uuid, $2::uuid, $3::text, $4::uuid, $5::varchar, $6::varchar,
          $7::varchar, COALESCE($8::date, current_date), $9::text
        )
        RETURNING id
        `,
        [
          params.patientId,
          params.clinicId,
          params.doctorUserId,
          params.encounterId ?? null,
          params.category,
          params.title,
          params.clinicalStatus,
          params.recordedDate ?? null,
          params.details,
        ],
      );
      const entryId = ins.rows[0]!.id;

      await this.insertAudit(client, {
        contour: "tenant_staff",
        actorUserId: params.doctorUserId,
        clinicId: params.clinicId,
        patientId: params.patientId,
        action: "doctor.history_entry.create",
        resourceType: "history_entry",
        resourceId: entryId,
        outcome: "success",
        requestId: params.requestId,
        clientIp: params.clientIp,
        metadata: { category: params.category, clinical_status: params.clinicalStatus },
      });

      const res = await client.query<{
        id: string;
        patient_id: string;
        authoring_clinic_id: string;
        authoring_clinic_name: string;
        authoring_clinic_city: string;
        authoring_doctor_user_id: string;
        authoring_doctor_name: string;
        encounter_id: string | null;
        category: "allergy" | "medical_condition" | "dental_history" | "surgery";
        title: string;
        clinical_status: "active" | "resolved" | "completed";
        recorded_date: Date | string;
        details: string;
        created_at: Date | string;
      }>(
        `
        SELECT
          h.id, h.patient_id, h.authoring_clinic_id, c.name AS authoring_clinic_name,
          c.city AS authoring_clinic_city, h.authoring_doctor_user_id,
          dp.full_name AS authoring_doctor_name, h.encounter_id, h.category,
          h.title, h.clinical_status, h.recorded_date, h.details, h.created_at
        FROM public.medical_dental_history_entries h
        JOIN public.clinics c ON c.id = h.authoring_clinic_id
        JOIN public.doctor_profiles dp ON dp.user_id = h.authoring_doctor_user_id
        WHERE h.id = $1
        LIMIT 1
        `,
        [entryId],
      );
      const r = res.rows[0]!;
      await client.query("COMMIT");
      return {
        ...r,
        recorded_date: toDateStr(r.recorded_date),
        created_at: toIso(r.created_at),
        addenda: [],
        amendable_by_current_doctor: true,
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async createPrescription(params: {
    doctorUserId: string;
    clinicId: string;
    encounterId: string;
    notes: string;
    items: Array<{
      medicine_name: string;
      dosage: string;
      frequency: string;
      duration: string;
      instructions: string;
    }>;
    requestId: string;
    clientIp: string | null;
  }): Promise<PrescriptionDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const encRes = await client.query<{
        id: string;
        patient_id: string;
        authoring_clinic_id: string;
        authoring_doctor_user_id: string;
        status: string;
      }>(
        `
        SELECT id, patient_id, authoring_clinic_id, authoring_doctor_user_id, status
        FROM public.encounters
        WHERE id = $1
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
          "Cross-clinic prescription forbidden",
          "Prescriptions can only be added to your own encounter in the active clinic.",
        );
      }
      await this.assertLiveGrant(client, params.doctorUserId, params.clinicId, enc.patient_id);

      const finalStatus = enc.status === "draft" ? "draft" : "finalized";
      // Insert prescription in draft first so items can be inserted before trigger locks finalized Rx
      const rxIns = await client.query<{ id: string }>(
        `
        INSERT INTO public.prescriptions (
          encounter_id, patient_id, authoring_clinic_id, authoring_doctor_user_id,
          notes, status, finalized_at
        ) VALUES ($1, $2, $3, $4, $5, 'draft', NULL)
        RETURNING id
        `,
        [enc.id, enc.patient_id, params.clinicId, params.doctorUserId, params.notes],
      );
      const rxId = rxIns.rows[0]!.id;

      const insertedItems: PrescriptionItemDTO[] = [];
      if (params.items.length > 0) {
        const itRes = await client.query<{
          id: string;
          medicine_name: string;
          dosage: string;
          frequency: string;
          duration: string;
          instructions: string;
          sort_order: number;
        }>(
          `
          INSERT INTO public.prescription_items (
            prescription_id, medicine_name, dosage, frequency, duration, instructions, sort_order
          )
          SELECT $1, t.medicine_name, t.dosage, t.frequency, t.duration, t.instructions, t.sort_order
          FROM unnest(
            $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::integer[]
          ) AS t(medicine_name, dosage, frequency, duration, instructions, sort_order)
          RETURNING id, medicine_name, dosage, frequency, duration, instructions, sort_order
          `,
          [
            rxId,
            params.items.map((it) => it.medicine_name),
            params.items.map((it) => it.dosage),
            params.items.map((it) => it.frequency),
            params.items.map((it) => it.duration),
            params.items.map((it) => it.instructions),
            params.items.map((_it, idx) => idx),
          ],
        );
        for (const r of itRes.rows) {
          insertedItems.push({
            id: r.id,
            medicine_name: r.medicine_name,
            dosage: r.dosage,
            frequency: r.frequency,
            duration: r.duration,
            instructions: r.instructions,
            sort_order: Number(r.sort_order),
          });
        }
      }

      if (finalStatus === "finalized") {
        await client.query(
          `
          UPDATE public.prescriptions
          SET status = 'finalized', finalized_at = now(), updated_at = now()
          WHERE id = $1
          `,
          [rxId],
        );
      }

      await this.insertAudit(client, {
        contour: "tenant_staff",
        actorUserId: params.doctorUserId,
        clinicId: params.clinicId,
        patientId: enc.patient_id,
        action: "doctor.prescription.create",
        resourceType: "prescription",
        resourceId: rxId,
        outcome: "success",
        requestId: params.requestId,
        clientIp: params.clientIp,
        metadata: { status: finalStatus, item_count: insertedItems.length },
      });

      const metaRes = await client.query<{
        clinic_name: string;
        clinic_city: string;
        doctor_name: string;
        doctor_specialty: string;
        finalized_at: Date | string | null;
        created_at: Date | string;
      }>(
        `
        SELECT
          c.name AS clinic_name, c.city AS clinic_city,
          dp.full_name AS doctor_name, dp.specialty AS doctor_specialty,
          rx.finalized_at, rx.created_at
        FROM public.prescriptions rx
        JOIN public.clinics c ON c.id = rx.authoring_clinic_id
        JOIN public.doctor_profiles dp ON dp.user_id = rx.authoring_doctor_user_id
        WHERE rx.id = $1
        LIMIT 1
        `,
        [rxId],
      );
      const m = metaRes.rows[0]!;
      await client.query("COMMIT");

      return {
        id: rxId,
        encounter_id: enc.id,
        patient_id: enc.patient_id,
        authoring_clinic_id: params.clinicId,
        authoring_clinic_name: m.clinic_name,
        authoring_clinic_city: m.clinic_city,
        authoring_doctor_user_id: params.doctorUserId,
        authoring_doctor_name: m.doctor_name,
        authoring_doctor_specialty: m.doctor_specialty,
        notes: params.notes,
        status: finalStatus,
        finalized_at: m.finalized_at ? toIso(m.finalized_at) : null,
        created_at: toIso(m.created_at),
        items: insertedItems,
        addenda: [],
        amendable_by_current_doctor: finalStatus === "finalized",
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async createAddendum(params: {
    doctorUserId: string;
    clinicId: string;
    targetType: "encounter" | "prescription" | "history_entry";
    targetId: string;
    reason: string;
    correctionText: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<ClinicalAddendumDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      let patientId = "";
      let encounterId: string | null = null;
      let authorClinicId = "";
      let authorDoctorId = "";
      let targetStatus = "finalized";

      if (params.targetType === "encounter") {
        const res = await client.query<{
          id: string;
          patient_id: string;
          authoring_clinic_id: string;
          authoring_doctor_user_id: string;
          status: string;
        }>(
          "SELECT id, patient_id, authoring_clinic_id, authoring_doctor_user_id, status FROM public.encounters WHERE id = $1 FOR UPDATE",
          [params.targetId],
        );
        const row = res.rows[0];
        if (!row) {
          throw new ClinicalDomainError(404, "TARGET_NOT_FOUND", "Not found", "Target encounter not found.");
        }
        patientId = row.patient_id;
        encounterId = row.id;
        authorClinicId = row.authoring_clinic_id;
        authorDoctorId = row.authoring_doctor_user_id;
        targetStatus = row.status;
      } else if (params.targetType === "prescription") {
        const res = await client.query<{
          id: string;
          encounter_id: string;
          patient_id: string;
          authoring_clinic_id: string;
          authoring_doctor_user_id: string;
          status: string;
        }>(
          "SELECT id, encounter_id, patient_id, authoring_clinic_id, authoring_doctor_user_id, status FROM public.prescriptions WHERE id = $1 FOR UPDATE",
          [params.targetId],
        );
        const row = res.rows[0];
        if (!row) {
          throw new ClinicalDomainError(404, "TARGET_NOT_FOUND", "Not found", "Target prescription not found.");
        }
        patientId = row.patient_id;
        encounterId = row.encounter_id;
        authorClinicId = row.authoring_clinic_id;
        authorDoctorId = row.authoring_doctor_user_id;
        targetStatus = row.status;
      } else {
        const res = await client.query<{
          id: string;
          encounter_id: string | null;
          patient_id: string;
          authoring_clinic_id: string;
          authoring_doctor_user_id: string;
        }>(
          "SELECT id, encounter_id, patient_id, authoring_clinic_id, authoring_doctor_user_id FROM public.medical_dental_history_entries WHERE id = $1",
          [params.targetId],
        );
        const row = res.rows[0];
        if (!row) {
          throw new ClinicalDomainError(404, "TARGET_NOT_FOUND", "Not found", "Target history entry not found.");
        }
        patientId = row.patient_id;
        encounterId = row.encounter_id;
        authorClinicId = row.authoring_clinic_id;
        authorDoctorId = row.authoring_doctor_user_id;
      }

      // OD-08 Option A: Only original authoring doctor in original authoring clinic can append addenda
      if (authorClinicId !== params.clinicId || authorDoctorId !== params.doctorUserId) {
        throw new ClinicalDomainError(
          403,
          "CROSS_CLINIC_AMENDMENT_FORBIDDEN",
          "Cross-clinic amendment forbidden",
          "Only the original authoring doctor inside the original clinic may append an addendum. Author a new encounter in your active clinic to record updated clinical judgment.",
        );
      }
      if (targetStatus === "draft") {
        throw new ClinicalDomainError(
          409,
          "DRAFT_USE_EDIT_INSTEAD",
          "Target record is still a draft",
          "Edit the draft record directly before finalizing instead of appending an addendum.",
        );
      }

      const ins = await client.query<{ id: string; created_at: Date | string }>(
        `
        INSERT INTO public.clinical_addenda (
          target_type, target_id, encounter_id, patient_id,
          authoring_clinic_id, authoring_doctor_user_id, reason, correction_text
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        RETURNING id, created_at
        `,
        [
          params.targetType,
          params.targetId,
          encounterId,
          patientId,
          params.clinicId,
          params.doctorUserId,
          params.reason,
          params.correctionText,
        ],
      );
      const addendum = ins.rows[0]!;

      // Mark finalized encounter/prescription as amended (strictly allowed by immutability trigger)
      if (params.targetType === "encounter" && targetStatus === "finalized") {
        await client.query(
          "UPDATE public.encounters SET status = 'amended' WHERE id = $1",
          [params.targetId],
        );
      } else if (params.targetType === "prescription" && targetStatus === "finalized") {
        await client.query(
          "UPDATE public.prescriptions SET status = 'amended' WHERE id = $1",
          [params.targetId],
        );
      }

      await this.insertAudit(client, {
        contour: "tenant_staff",
        actorUserId: params.doctorUserId,
        clinicId: params.clinicId,
        patientId,
        action: "doctor.addendum.create",
        resourceType: params.targetType,
        resourceId: addendum.id,
        outcome: "success",
        requestId: params.requestId,
        clientIp: params.clientIp,
        metadata: { target_type: params.targetType, target_id: params.targetId },
      });

      const metaRes = await client.query<{ clinic_name: string; doctor_name: string }>(
        `
        SELECT c.name AS clinic_name, dp.full_name AS doctor_name
        FROM public.clinics c, public.doctor_profiles dp
        WHERE c.id = $1 AND dp.user_id = $2
        LIMIT 1
        `,
        [params.clinicId, params.doctorUserId],
      );
      const m = metaRes.rows[0]!;
      await client.query("COMMIT");

      return {
        id: addendum.id,
        target_type: params.targetType,
        target_id: params.targetId,
        encounter_id: encounterId,
        patient_id: patientId,
        authoring_clinic_id: params.clinicId,
        authoring_clinic_name: m.clinic_name,
        authoring_doctor_user_id: params.doctorUserId,
        authoring_doctor_name: m.doctor_name,
        reason: params.reason,
        correction_text: params.correctionText,
        created_at: toIso(addendum.created_at),
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async createAppointment(params: {
    doctorUserId: string;
    clinicId: string;
    patientId: string;
    scheduledStartAt: string;
    scheduledEndAt: string;
    visitType: "consultation" | "follow_up" | "dental_procedure" | "review";
    notes: string;
    encounterId?: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<AppointmentDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await this.assertLiveGrant(client, params.doctorUserId, params.clinicId, params.patientId);

      const ins = await client.query<{ id: string; created_at: Date | string }>(
        `
        INSERT INTO public.appointments (
          patient_id, clinic_id, doctor_user_id, encounter_id,
          scheduled_start_at, scheduled_end_at, visit_type, status, notes
        ) VALUES (
          $1::uuid, $2::uuid, $3::text, $4::uuid, $5::timestamptz,
          $6::timestamptz, $7::varchar, 'scheduled', $8::text
        )
        RETURNING id, created_at
        `,
        [
          params.patientId,
          params.clinicId,
          params.doctorUserId,
          params.encounterId ?? null,
          params.scheduledStartAt,
          params.scheduledEndAt,
          params.visitType,
          params.notes,
        ],
      );
      const appt = ins.rows[0]!;

      await this.insertAudit(client, {
        contour: "tenant_staff",
        actorUserId: params.doctorUserId,
        clinicId: params.clinicId,
        patientId: params.patientId,
        action: "doctor.appointment.create",
        resourceType: "appointment",
        resourceId: appt.id,
        outcome: "success",
        requestId: params.requestId,
        clientIp: params.clientIp,
        metadata: { visit_type: params.visitType },
      });

      const metaRes = await client.query<{
        clinic_name: string;
        clinic_city: string;
        doctor_name: string;
        doctor_specialty: string;
      }>(
        `
        SELECT c.name AS clinic_name, c.city AS clinic_city,
               dp.full_name AS doctor_name, dp.specialty AS doctor_specialty
        FROM public.clinics c, public.doctor_profiles dp
        WHERE c.id = $1 AND dp.user_id = $2
        LIMIT 1
        `,
        [params.clinicId, params.doctorUserId],
      );
      const m = metaRes.rows[0]!;
      await client.query("COMMIT");

      return {
        id: appt.id,
        patient_id: params.patientId,
        clinic_id: params.clinicId,
        clinic_name: m.clinic_name,
        clinic_city: m.clinic_city,
        doctor_user_id: params.doctorUserId,
        doctor_name: m.doctor_name,
        doctor_specialty: m.doctor_specialty,
        encounter_id: params.encounterId ?? null,
        scheduled_start_at: toIso(params.scheduledStartAt),
        scheduled_end_at: toIso(params.scheduledEndAt),
        visit_type: params.visitType,
        status: "scheduled",
        notes: params.notes,
        created_at: toIso(appt.created_at),
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
}
