/**
 * Namma Arogya V3 (Module C) — Pharmacy Stock Inventory, Batch/Expiry Alerts &
 * Pharmacist-to-Doctor Prescription Substitution Approval Repository.
 */

import { createDatabaseConnector } from "@aws-amplifygen3/db-js";
import pg from "pg";

import { sanitizeAuditMetadata } from "./schemas.js";

export type SubstitutionStatus = "pending" | "approved" | "rejected";

export interface PharmacyInventoryItemDTO {
  readonly id: string;
  readonly clinic_id: string;
  readonly medicine_name: string;
  readonly generic_name: string;
  readonly batch_number: string;
  readonly expiry_date: string;
  readonly quantity_in_stock: number;
  readonly reorder_level: number;
  readonly unit_price_paise: number;
  readonly is_low_stock: boolean;
  readonly expiring_within_30_days: boolean;
  readonly updated_at: string;
}

export interface PrescriptionSubstitutionDTO {
  readonly id: string;
  readonly clinic_id: string;
  readonly prescription_id: string;
  readonly patient_id: string;
  readonly requested_by_user_id: string;
  readonly original_medicine: string;
  readonly proposed_medicine: string;
  readonly reason: string;
  readonly status: SubstitutionStatus;
  readonly reviewed_by_doctor_user_id: string | null;
  readonly reviewer_notes: string;
  readonly reviewed_at: string | null;
  readonly created_at: string;
}

export class PharmacyInventoryError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly title: string,
    message: string,
  ) {
    super(message);
    this.name = "PharmacyInventoryError";
  }
}

export interface PharmacyInventoryRepository {
  listInventory(params: { clinicId: string }): Promise<PharmacyInventoryItemDTO[]>;
  upsertInventoryItem(params: {
    pharmacistUserId: string;
    clinicId: string;
    medicineName: string;
    genericName: string;
    batchNumber: string;
    expiryDate: string;
    quantityInStock: number;
    reorderLevel: number;
    unitPricePaise: number;
    requestId: string;
    clientIp: string | null;
  }): Promise<PharmacyInventoryItemDTO>;
  adjustInventoryStock(params: {
    pharmacistUserId: string;
    clinicId: string;
    itemId: string;
    quantityDelta: number;
    reason: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<PharmacyInventoryItemDTO>;

  createSubstitutionRequest(params: {
    pharmacistUserId: string;
    clinicId: string;
    prescriptionId: string;
    originalMedicine: string;
    proposedMedicine: string;
    reason: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<PrescriptionSubstitutionDTO>;
  listPharmacySubstitutions(params: { clinicId: string }): Promise<PrescriptionSubstitutionDTO[]>;
  listDoctorSubstitutions(params: { clinicId: string }): Promise<PrescriptionSubstitutionDTO[]>;
  reviewSubstitutionRequest(params: {
    doctorUserId: string;
    clinicId: string;
    substitutionId: string;
    decision: "approved" | "rejected";
    reviewerNotes: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<PrescriptionSubstitutionDTO>;
}

function toIso(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : new Date(v).toISOString();
}

function toDateStr(v: Date | string): string {
  return v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
}

function mapInventoryRow(r: Record<string, unknown>): PharmacyInventoryItemDTO {
  const expiryStr = toDateStr(r.expiry_date as Date | string);
  const qty = Number(r.quantity_in_stock);
  const reorder = Number(r.reorder_level);
  const msUntilExpiry = new Date(`${expiryStr}T00:00:00Z`).getTime() - Date.now();
  return {
    id: String(r.id),
    clinic_id: String(r.clinic_id),
    medicine_name: String(r.medicine_name),
    generic_name: String(r.generic_name ?? ""),
    batch_number: String(r.batch_number),
    expiry_date: expiryStr,
    quantity_in_stock: qty,
    reorder_level: reorder,
    unit_price_paise: Number(r.unit_price_paise),
    is_low_stock: qty <= reorder,
    expiring_within_30_days: msUntilExpiry <= 30 * 24 * 60 * 60 * 1000,
    updated_at: toIso(r.updated_at as Date | string),
  };
}

function mapSubRow(r: Record<string, unknown>): PrescriptionSubstitutionDTO {
  return {
    id: String(r.id),
    clinic_id: String(r.clinic_id),
    prescription_id: String(r.prescription_id),
    patient_id: String(r.patient_id),
    requested_by_user_id: String(r.requested_by_user_id),
    original_medicine: String(r.original_medicine),
    proposed_medicine: String(r.proposed_medicine),
    reason: String(r.reason),
    status: r.status as SubstitutionStatus,
    reviewed_by_doctor_user_id: r.reviewed_by_doctor_user_id
      ? String(r.reviewed_by_doctor_user_id)
      : null,
    reviewer_notes: String(r.reviewer_notes ?? ""),
    reviewed_at: r.reviewed_at ? toIso(r.reviewed_at as Date | string) : null,
    created_at: toIso(r.created_at as Date | string),
  };
}

export class PostgresPharmacyInventoryRepository implements PharmacyInventoryRepository {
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

  async listInventory(params: { clinicId: string }): Promise<PharmacyInventoryItemDTO[]> {
    const pool = await this.getPool();
    const res = await pool.query(
      `
      SELECT id, clinic_id, medicine_name, generic_name, batch_number,
             expiry_date, quantity_in_stock, reorder_level, unit_price_paise, updated_at
      FROM public.pharmacy_inventory_items
      WHERE clinic_id = $1
      ORDER BY expiry_date ASC, medicine_name ASC
      `,
      [params.clinicId],
    );
    return res.rows.map(mapInventoryRow);
  }

  async upsertInventoryItem(params: {
    pharmacistUserId: string;
    clinicId: string;
    medicineName: string;
    genericName: string;
    batchNumber: string;
    expiryDate: string;
    quantityInStock: number;
    reorderLevel: number;
    unitPricePaise: number;
    requestId: string;
    clientIp: string | null;
  }): Promise<PharmacyInventoryItemDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const res = await client.query(
        `
        INSERT INTO public.pharmacy_inventory_items (
          clinic_id, medicine_name, generic_name, batch_number, expiry_date,
          quantity_in_stock, reorder_level, unit_price_paise, updated_by_user_id
        ) VALUES ($1, $2, $3, $4, $5::date, $6, $7, $8, $9)
        ON CONFLICT (clinic_id, medicine_name, batch_number)
        DO UPDATE SET
          generic_name = EXCLUDED.generic_name,
          expiry_date = EXCLUDED.expiry_date,
          quantity_in_stock = EXCLUDED.quantity_in_stock,
          reorder_level = EXCLUDED.reorder_level,
          unit_price_paise = EXCLUDED.unit_price_paise,
          updated_by_user_id = EXCLUDED.updated_by_user_id,
          updated_at = now()
        RETURNING id, clinic_id, medicine_name, generic_name, batch_number,
                  expiry_date, quantity_in_stock, reorder_level, unit_price_paise, updated_at
        `,
        [
          params.clinicId,
          params.medicineName,
          params.genericName,
          params.batchNumber,
          params.expiryDate,
          params.quantityInStock,
          params.reorderLevel,
          params.unitPricePaise,
          params.pharmacistUserId,
        ],
      );
      const item = mapInventoryRow(res.rows[0]!);
      await this.insertAudit(client, {
        actorUserId: params.pharmacistUserId,
        clinicId: params.clinicId,
        action: "pharmacy.inventory.upsert",
        resourceType: "pharmacy_inventory_item",
        resourceId: item.id,
        requestId: params.requestId,
        clientIp: params.clientIp,
      });
      await client.query("COMMIT");
      return item;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async adjustInventoryStock(params: {
    pharmacistUserId: string;
    clinicId: string;
    itemId: string;
    quantityDelta: number;
    reason: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<PharmacyInventoryItemDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const cur = await client.query<{ quantity_in_stock: number }>(
        `
        SELECT quantity_in_stock FROM public.pharmacy_inventory_items
        WHERE id = $1 AND clinic_id = $2
        FOR UPDATE
        `,
        [params.itemId, params.clinicId],
      );
      if (!cur.rows[0]) {
        throw new PharmacyInventoryError(
          404,
          "INVENTORY_ITEM_NOT_FOUND",
          "Inventory item not found",
          "Inventory item not found for this clinic.",
        );
      }
      const nextQty = Number(cur.rows[0].quantity_in_stock) + params.quantityDelta;
      if (nextQty < 0) {
        throw new PharmacyInventoryError(
          422,
          "INSUFFICIENT_STOCK",
          "Insufficient pharmacy stock",
          "Stock adjustment cannot reduce quantity below zero.",
        );
      }
      const upd = await client.query(
        `
        UPDATE public.pharmacy_inventory_items
        SET quantity_in_stock = $1, updated_by_user_id = $2, updated_at = now()
        WHERE id = $3 AND clinic_id = $4
        RETURNING id, clinic_id, medicine_name, generic_name, batch_number,
                  expiry_date, quantity_in_stock, reorder_level, unit_price_paise, updated_at
        `,
        [nextQty, params.pharmacistUserId, params.itemId, params.clinicId],
      );
      const item = mapInventoryRow(upd.rows[0]!);
      await this.insertAudit(client, {
        actorUserId: params.pharmacistUserId,
        clinicId: params.clinicId,
        action: "pharmacy.inventory.adjust",
        resourceType: "pharmacy_inventory_item",
        resourceId: item.id,
        requestId: params.requestId,
        clientIp: params.clientIp,
        metadata: { delta: params.quantityDelta },
      });
      await client.query("COMMIT");
      return item;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async createSubstitutionRequest(params: {
    pharmacistUserId: string;
    clinicId: string;
    prescriptionId: string;
    originalMedicine: string;
    proposedMedicine: string;
    reason: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<PrescriptionSubstitutionDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const rxRes = await client.query<{
        id: string;
        patient_id: string;
        authoring_doctor_user_id: string;
      }>(
        `
        SELECT id, patient_id, authoring_doctor_user_id
        FROM public.prescriptions
        WHERE id = $1 AND status IN ('finalized', 'amended')
        LIMIT 1
        `,
        [params.prescriptionId],
      );
      const rx = rxRes.rows[0];
      if (!rx) {
        throw new PharmacyInventoryError(
          404,
          "PRESCRIPTION_NOT_FOUND",
          "Prescription not found",
          "Finalized prescription not found.",
        );
      }

      const ins = await client.query(
        `
        INSERT INTO public.prescription_substitution_requests (
          clinic_id, prescription_id, patient_id, requested_by_user_id,
          original_medicine, proposed_medicine, reason, status
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending')
        RETURNING id, clinic_id, prescription_id, patient_id, requested_by_user_id,
                  original_medicine, proposed_medicine, reason, status,
                  reviewed_by_doctor_user_id, reviewer_notes, reviewed_at, created_at
        `,
        [
          params.clinicId,
          rx.id,
          rx.patient_id,
          params.pharmacistUserId,
          params.originalMedicine,
          params.proposedMedicine,
          params.reason,
        ],
      );
      const dto = mapSubRow(ins.rows[0]!);
      await client.query(
        `
        INSERT INTO public.user_notifications (
          recipient_user_id, category, title, message, reference_type, reference_id
        ) VALUES ($1, 'system', 'Medicine Substitution Approval Requested', $2, 'prescription_substitution', $3)
        `,
        [
          rx.authoring_doctor_user_id,
          `Pharmacist requested substituting ${params.originalMedicine} with ${params.proposedMedicine}.`,
          dto.id,
        ],
      );
      await this.insertAudit(client, {
        actorUserId: params.pharmacistUserId,
        clinicId: params.clinicId,
        patientId: rx.patient_id,
        action: "pharmacy.substitution.request",
        resourceType: "prescription_substitution",
        resourceId: dto.id,
        requestId: params.requestId,
        clientIp: params.clientIp,
      });
      await client.query("COMMIT");
      return dto;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async listPharmacySubstitutions(params: {
    clinicId: string;
  }): Promise<PrescriptionSubstitutionDTO[]> {
    const pool = await this.getPool();
    const res = await pool.query(
      `
      SELECT id, clinic_id, prescription_id, patient_id, requested_by_user_id,
             original_medicine, proposed_medicine, reason, status,
             reviewed_by_doctor_user_id, reviewer_notes, reviewed_at, created_at
      FROM public.prescription_substitution_requests
      WHERE clinic_id = $1
      ORDER BY created_at DESC
      LIMIT 50
      `,
      [params.clinicId],
    );
    return res.rows.map(mapSubRow);
  }

  async listDoctorSubstitutions(params: {
    clinicId: string;
  }): Promise<PrescriptionSubstitutionDTO[]> {
    return this.listPharmacySubstitutions(params);
  }

  async reviewSubstitutionRequest(params: {
    doctorUserId: string;
    clinicId: string;
    substitutionId: string;
    decision: "approved" | "rejected";
    reviewerNotes: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<PrescriptionSubstitutionDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const upd = await client.query(
        `
        UPDATE public.prescription_substitution_requests
        SET status = $1, reviewed_by_doctor_user_id = $2, reviewer_notes = $3, reviewed_at = now()
        WHERE id = $4 AND status = 'pending'
        RETURNING id, clinic_id, prescription_id, patient_id, requested_by_user_id,
                  original_medicine, proposed_medicine, reason, status,
                  reviewed_by_doctor_user_id, reviewer_notes, reviewed_at, created_at
        `,
        [params.decision, params.doctorUserId, params.reviewerNotes, params.substitutionId],
      );
      const r = upd.rows[0];
      if (!r) {
        throw new PharmacyInventoryError(
          404,
          "SUBSTITUTION_NOT_FOUND",
          "Substitution request not found",
          "No pending substitution request found.",
        );
      }
      const dto = mapSubRow(r);
      await client.query(
        `
        INSERT INTO public.user_notifications (
          recipient_user_id, category, title, message, reference_type, reference_id
        ) VALUES ($1, 'system', $2, $3, 'prescription_substitution', $4)
        `,
        [
          dto.requested_by_user_id,
          `Substitution Request ${params.decision === "approved" ? "Approved" : "Rejected"}`,
          `Doctor ${params.decision} substituting ${dto.original_medicine} -> ${dto.proposed_medicine}.`,
          dto.id,
        ],
      );
      await this.insertAudit(client, {
        actorUserId: params.doctorUserId,
        clinicId: params.clinicId,
        patientId: dto.patient_id,
        action: "doctor.substitution.review",
        resourceType: "prescription_substitution",
        resourceId: dto.id,
        requestId: params.requestId,
        clientIp: params.clientIp,
        metadata: { decision: params.decision },
      });
      await client.query("COMMIT");
      return dto;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
}
