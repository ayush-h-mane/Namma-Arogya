/**
 * Namma Arogya V3 (Module D — Phase 2 Financial Module) Repository.
 *
 * Financial & security invariants:
 * - All monetary values use integer INR paise (zero floating-point drift).
 * - Pharmacy bills allocate sequential annual invoice numbers (`PHM-<CODE>-<YEAR>-NNNN`) under
 *   transaction-scoped `pg_advisory_xact_lock`.
 * - Paid/void pharmacy bills, paid payroll entries, and approved/rejected expenses are locked at
 *   both application and PostgreSQL 17 trigger layers (`SQLSTATE 55000`).
 * - Owner P&L analytics return strictly zero patient PHI.
 */

import { createDatabaseConnector } from "@aws-amplifygen3/db-js";
import pg from "pg";

import { isValidNammaArogyaPatientId, normalizeNammaArogyaPatientId } from "./patientId.js";
import { sanitizeAuditMetadata } from "./schemas.js";

export type PharmacyBillStatus = "unpaid" | "paid" | "void";
export type PaymentMethod = "cash" | "upi" | "card" | "bank_transfer" | "insurance";
export type PayrollStatus = "pending" | "paid" | "cancelled";
export type ExpenseCategory =
  | "supplies"
  | "utilities"
  | "equipment"
  | "rent"
  | "maintenance"
  | "other";
export type ExpenseStatus = "recorded" | "approved" | "rejected";

export interface PharmacyBillItemInput {
  readonly medicine_name: string;
  readonly batch_number: string;
  readonly quantity: number;
  readonly unit_price_paise: number;
  readonly gst_rate_bps: number;
}

export interface PharmacyBillItemDTO {
  readonly id: string;
  readonly bill_id: string;
  readonly medicine_name: string;
  readonly batch_number: string;
  readonly quantity: number;
  readonly unit_price_paise: number;
  readonly gst_rate_bps: number;
  readonly line_subtotal_paise: number;
  readonly line_gst_paise: number;
  readonly line_total_paise: number;
  readonly sort_order: number;
}

export interface PharmacyBillDTO {
  readonly id: string;
  readonly invoice_number: string;
  readonly clinic_id: string;
  readonly clinic_name: string;
  readonly patient_id: string;
  readonly patient_name: string;
  readonly patient_namma_arogya_id: string;
  readonly prescription_id: string | null;
  readonly status: PharmacyBillStatus;
  readonly subtotal_paise: number;
  readonly gst_total_paise: number;
  readonly total_paise: number;
  readonly payment_method: PaymentMethod | null;
  readonly payment_reference: string | null;
  readonly paid_at: string | null;
  readonly void_reason: string | null;
  readonly created_by_user_id: string;
  readonly created_at: string;
  readonly items: PharmacyBillItemDTO[];
}

export interface StaffPayrollDTO {
  readonly id: string;
  readonly clinic_id: string;
  readonly staff_user_id: string;
  readonly staff_name: string;
  readonly role_code: string;
  readonly pay_period: string;
  readonly base_salary_paise: number;
  readonly allowances_paise: number;
  readonly deductions_paise: number;
  readonly net_pay_paise: number;
  readonly status: PayrollStatus;
  readonly payment_reference: string | null;
  readonly paid_at: string | null;
  readonly created_at: string;
}

export interface ClinicExpenseDTO {
  readonly id: string;
  readonly clinic_id: string;
  readonly category: ExpenseCategory;
  readonly vendor_name: string;
  readonly description: string;
  readonly amount_paise: number;
  readonly expense_date: string;
  readonly receipt_reference: string;
  readonly status: ExpenseStatus;
  readonly recorded_by_user_id: string;
  readonly approved_by_user_id: string | null;
  readonly approved_at: string | null;
  readonly created_at: string;
}

export interface ClinicFinancialSummaryDTO {
  readonly clinic_id: string;
  readonly clinic_name: string;
  readonly clinic_revenue_paise: number;
  readonly pharmacy_revenue_paise: number;
  readonly total_revenue_paise: number;
  readonly payroll_paid_paise: number;
  readonly expenses_approved_paise: number;
  readonly net_operating_paise: number;
}

export interface OwnerFinancialAnalyticsDTO {
  readonly total_clinic_revenue_paise: number;
  readonly total_pharmacy_revenue_paise: number;
  readonly total_revenue_paise: number;
  readonly total_payroll_paid_paise: number;
  readonly total_expenses_approved_paise: number;
  readonly net_operating_paise: number;
  readonly clinics: ClinicFinancialSummaryDTO[];
}

export class FinancialsPortalError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly title: string,
    message: string,
  ) {
    super(message);
    this.name = "FinancialsPortalError";
  }
}

export function computePharmacyBillTotals(items: PharmacyBillItemInput[]): {
  subtotal_paise: number;
  gst_total_paise: number;
  total_paise: number;
  computedItems: Array<Omit<PharmacyBillItemDTO, "id" | "bill_id">>;
} {
  let subtotal = 0;
  let gst = 0;
  const computedItems = items.map((item, idx) => {
    const lineSub = item.quantity * item.unit_price_paise;
    const lineGst = Math.round((lineSub * item.gst_rate_bps) / 10_000);
    const lineTotal = lineSub + lineGst;
    subtotal += lineSub;
    gst += lineGst;
    return {
      medicine_name: item.medicine_name,
      batch_number: item.batch_number,
      quantity: item.quantity,
      unit_price_paise: item.unit_price_paise,
      gst_rate_bps: item.gst_rate_bps,
      line_subtotal_paise: lineSub,
      line_gst_paise: lineGst,
      line_total_paise: lineTotal,
      sort_order: idx,
    };
  });
  return {
    subtotal_paise: subtotal,
    gst_total_paise: gst,
    total_paise: subtotal + gst,
    computedItems,
  };
}

export interface FinancialsRepository {
  listPharmacyBills(params: { clinicId: string }): Promise<PharmacyBillDTO[]>;
  createPharmacyBill(params: {
    pharmacistUserId: string;
    clinicId: string;
    nammaArogyaId: string;
    prescriptionId: string | null;
    items: PharmacyBillItemInput[];
    markPaidImmediately: boolean;
    paymentMethod: PaymentMethod | null;
    paymentReference: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<PharmacyBillDTO>;
  recordPharmacyBillPayment(params: {
    pharmacistUserId: string;
    clinicId: string;
    billId: string;
    paymentMethod: PaymentMethod;
    paymentReference: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<PharmacyBillDTO>;
  voidPharmacyBill(params: {
    pharmacistUserId: string;
    clinicId: string;
    billId: string;
    reason: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<PharmacyBillDTO>;
  listPatientPharmacyBills(userId: string): Promise<PharmacyBillDTO[]>;

  listPayrollRecords(params: { clinicId: string }): Promise<StaffPayrollDTO[]>;
  createPayrollRecord(params: {
    actorUserId: string;
    clinicId: string;
    staffUserId: string;
    payPeriod: string;
    baseSalaryPaise: number;
    allowancesPaise: number;
    deductionsPaise: number;
    requestId: string;
    clientIp: string | null;
  }): Promise<StaffPayrollDTO>;
  markPayrollPaid(params: {
    actorUserId: string;
    clinicId: string;
    payrollId: string;
    paymentReference: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<StaffPayrollDTO>;

  listExpenseRecords(params: { clinicId: string }): Promise<ClinicExpenseDTO[]>;
  createExpenseRecord(params: {
    actorUserId: string;
    clinicId: string;
    category: ExpenseCategory;
    vendorName: string;
    description: string;
    amountPaise: number;
    expenseDate: string;
    receiptReference: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<ClinicExpenseDTO>;
  reviewExpenseRecord(params: {
    actorUserId: string;
    clinicId: string;
    expenseId: string;
    decision: "approved" | "rejected";
    requestId: string;
    clientIp: string | null;
  }): Promise<ClinicExpenseDTO>;

  getOwnerFinancialAnalytics(ownerUserId: string): Promise<OwnerFinancialAnalyticsDTO>;
}

function toIso(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : new Date(v).toISOString();
}

function toDateStr(v: Date | string): string {
  return v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
}

export class PostgresFinancialsRepository implements FinancialsRepository {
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
      contour: "tenant_staff" | "patient_portal";
      actorUserId: string;
      clinicId?: string | null;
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
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'success', $8, $9, $10::jsonb)
      `,
      [
        params.contour,
        params.actorUserId,
        params.clinicId ?? null,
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

  private async hydrateBills(
    client: pg.Pool | pg.PoolClient,
    rows: Array<Record<string, unknown>>,
  ): Promise<PharmacyBillDTO[]> {
    if (rows.length === 0) return [];
    const billIds = rows.map((r) => String(r.id));
    const itemRes = await client.query(
      `
      SELECT id, bill_id, medicine_name, batch_number, quantity, unit_price_paise,
             gst_rate_bps, line_subtotal_paise, line_gst_paise, line_total_paise, sort_order
      FROM public.pharmacy_bill_items
      WHERE bill_id = ANY($1::uuid[])
      ORDER BY sort_order ASC
      `,
      [billIds],
    );
    const itemsByBill = new Map<string, PharmacyBillItemDTO[]>();
    for (const ir of itemRes.rows) {
      const bid = String(ir.bill_id);
      const list = itemsByBill.get(bid) ?? [];
      list.push({
        id: String(ir.id),
        bill_id: bid,
        medicine_name: String(ir.medicine_name),
        batch_number: String(ir.batch_number ?? ""),
        quantity: Number(ir.quantity),
        unit_price_paise: Number(ir.unit_price_paise),
        gst_rate_bps: Number(ir.gst_rate_bps),
        line_subtotal_paise: Number(ir.line_subtotal_paise),
        line_gst_paise: Number(ir.line_gst_paise),
        line_total_paise: Number(ir.line_total_paise),
        sort_order: Number(ir.sort_order),
      });
      itemsByBill.set(bid, list);
    }

    return rows.map((r) => ({
      id: String(r.id),
      invoice_number: String(r.invoice_number),
      clinic_id: String(r.clinic_id),
      clinic_name: String(r.clinic_name),
      patient_id: String(r.patient_id),
      patient_name: String(r.patient_name),
      patient_namma_arogya_id: String(r.patient_namma_arogya_id),
      prescription_id: r.prescription_id ? String(r.prescription_id) : null,
      status: r.status as PharmacyBillStatus,
      subtotal_paise: Number(r.subtotal_paise),
      gst_total_paise: Number(r.gst_total_paise),
      total_paise: Number(r.total_paise),
      payment_method: (r.payment_method as PaymentMethod | null) ?? null,
      payment_reference: r.payment_reference ? String(r.payment_reference) : null,
      paid_at: r.paid_at ? toIso(r.paid_at as Date | string) : null,
      void_reason: r.void_reason ? String(r.void_reason) : null,
      created_by_user_id: String(r.created_by_user_id),
      created_at: toIso(r.created_at as Date | string),
      items: itemsByBill.get(String(r.id)) ?? [],
    }));
  }

  async listPharmacyBills(params: { clinicId: string }): Promise<PharmacyBillDTO[]> {
    const pool = await this.getPool();
    const res = await pool.query(
      `
      SELECT b.id, b.invoice_number, b.clinic_id, c.name AS clinic_name,
             b.patient_id, p.full_name AS patient_name, p.namma_arogya_id AS patient_namma_arogya_id,
             b.prescription_id, b.status, b.subtotal_paise, b.gst_total_paise, b.total_paise,
             b.payment_method, b.payment_reference, b.paid_at, b.void_reason,
             b.created_by_user_id, b.created_at
      FROM public.pharmacy_bills b
      JOIN public.clinics c ON c.id = b.clinic_id
      JOIN public.patients p ON p.id = b.patient_id
      WHERE b.clinic_id = $1
      ORDER BY b.created_at DESC
      LIMIT 100
      `,
      [params.clinicId],
    );
    return this.hydrateBills(pool, res.rows);
  }

  async createPharmacyBill(params: {
    pharmacistUserId: string;
    clinicId: string;
    nammaArogyaId: string;
    prescriptionId: string | null;
    items: PharmacyBillItemInput[];
    markPaidImmediately: boolean;
    paymentMethod: PaymentMethod | null;
    paymentReference: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<PharmacyBillDTO> {
    const normalizedId = normalizeNammaArogyaPatientId(params.nammaArogyaId);
    if (!normalizedId || !isValidNammaArogyaPatientId(normalizedId)) {
      throw new FinancialsPortalError(
        404,
        "PATIENT_NOT_FOUND",
        "Patient not found",
        "No Namma Arogya patient matches that Patient ID.",
      );
    }

    const totals = computePharmacyBillTotals(params.items);
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const clinicRes = await client.query<{ clinic_code: string; name: string }>(
        `SELECT clinic_code, name FROM public.clinics WHERE id = $1 LIMIT 1`,
        [params.clinicId],
      );
      const clinic = clinicRes.rows[0];
      if (!clinic) {
        throw new FinancialsPortalError(404, "CLINIC_NOT_FOUND", "Clinic not found", "Clinic not found.");
      }

      const patRes = await client.query<{ id: string; full_name: string; namma_arogya_id: string }>(
        `SELECT id, full_name, namma_arogya_id FROM public.patients WHERE namma_arogya_id = $1 LIMIT 1`,
        [normalizedId],
      );
      const pat = patRes.rows[0];
      if (!pat) {
        throw new FinancialsPortalError(
          404,
          "PATIENT_NOT_FOUND",
          "Patient not found",
          "No Namma Arogya patient matches that Patient ID.",
        );
      }

      const year = new Date().getUTCFullYear();
      const lockKey = `phm_bill:${params.clinicId}:${year}`;
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [lockKey]);
      const seqRes = await client.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM public.pharmacy_bills WHERE clinic_id = $1 AND EXTRACT(YEAR FROM created_at) = $2`,
        [params.clinicId, year],
      );
      const seq = String((seqRes.rows[0]?.cnt ?? 0) + 1).padStart(4, "0");
      const cleanCode = clinic.clinic_code.replace(/[^A-Za-z0-9]/g, "").slice(0, 8).toUpperCase() || "CLN";
      const invoiceNumber = `PHM-${cleanCode}-${year}-${seq}`;

      const status: PharmacyBillStatus = params.markPaidImmediately ? "paid" : "unpaid";
      const billIns = await client.query(
        `
        INSERT INTO public.pharmacy_bills (
          clinic_id, patient_id, prescription_id, invoice_number, status,
          subtotal_paise, gst_total_paise, total_paise,
          payment_method, payment_reference, paid_at, created_by_user_id
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
          CASE WHEN $11::boolean THEN now() ELSE null END,
          $12
        )
        RETURNING id, invoice_number, clinic_id, patient_id, prescription_id, status,
                  subtotal_paise, gst_total_paise, total_paise,
                  payment_method, payment_reference, paid_at, void_reason,
                  created_by_user_id, created_at
        `,
        [
          params.clinicId,
          pat.id,
          params.prescriptionId,
          invoiceNumber,
          status,
          totals.subtotal_paise,
          totals.gst_total_paise,
          totals.total_paise,
          params.markPaidImmediately ? params.paymentMethod : null,
          params.markPaidImmediately ? params.paymentReference : null,
          params.markPaidImmediately,
          params.pharmacistUserId,
        ],
      );
      const billRow = billIns.rows[0]!;
      const createdItems: PharmacyBillItemDTO[] = [];
      if (totals.computedItems.length > 0) {
        const ir = await client.query<{
          id: string;
          bill_id: string;
          medicine_name: string;
          batch_number: string | null;
          quantity: number;
          unit_price_paise: number;
          gst_rate_bps: number;
          line_subtotal_paise: number;
          line_gst_paise: number;
          line_total_paise: number;
          sort_order: number;
        }>(
          `
          INSERT INTO public.pharmacy_bill_items (
            bill_id, medicine_name, batch_number, quantity, unit_price_paise,
            gst_rate_bps, line_subtotal_paise, line_gst_paise, line_total_paise, sort_order
          )
          SELECT $1::uuid, t.medicine_name, t.batch_number, t.quantity, t.unit_price_paise,
                 t.gst_rate_bps, t.line_subtotal_paise, t.line_gst_paise, t.line_total_paise, t.sort_order
          FROM unnest(
            $2::text[], $3::text[], $4::integer[], $5::integer[],
            $6::integer[], $7::integer[], $8::integer[], $9::integer[], $10::integer[]
          ) AS t(
            medicine_name, batch_number, quantity, unit_price_paise,
            gst_rate_bps, line_subtotal_paise, line_gst_paise, line_total_paise, sort_order
          )
          RETURNING id, bill_id, medicine_name, batch_number, quantity, unit_price_paise,
                    gst_rate_bps, line_subtotal_paise, line_gst_paise, line_total_paise, sort_order
          `,
          [
            billRow.id,
            totals.computedItems.map((it) => it.medicine_name),
            totals.computedItems.map((it) => it.batch_number),
            totals.computedItems.map((it) => it.quantity),
            totals.computedItems.map((it) => it.unit_price_paise),
            totals.computedItems.map((it) => it.gst_rate_bps),
            totals.computedItems.map((it) => it.line_subtotal_paise),
            totals.computedItems.map((it) => it.line_gst_paise),
            totals.computedItems.map((it) => it.line_total_paise),
            totals.computedItems.map((it) => it.sort_order),
          ],
        );
        for (const r of ir.rows) {
          createdItems.push({
            id: r.id,
            bill_id: r.bill_id,
            medicine_name: r.medicine_name,
            batch_number: r.batch_number ?? "",
            quantity: Number(r.quantity),
            unit_price_paise: Number(r.unit_price_paise),
            gst_rate_bps: Number(r.gst_rate_bps),
            line_subtotal_paise: Number(r.line_subtotal_paise),
            line_gst_paise: Number(r.line_gst_paise),
            line_total_paise: Number(r.line_total_paise),
            sort_order: Number(r.sort_order),
          });
        }
      }

      await this.insertAudit(client, {
        contour: "tenant_staff",
        actorUserId: params.pharmacistUserId,
        clinicId: params.clinicId,
        patientId: pat.id,
        action: "pharmacy.bill.create",
        resourceType: "pharmacy_bill",
        resourceId: billRow.id,
        requestId: params.requestId,
        clientIp: params.clientIp,
        metadata: { status, total_paise: totals.total_paise },
      });
      await client.query("COMMIT");
      return {
        id: billRow.id,
        invoice_number: billRow.invoice_number,
        clinic_id: billRow.clinic_id,
        clinic_name: clinic.name,
        patient_id: billRow.patient_id,
        patient_name: pat.full_name,
        patient_namma_arogya_id: pat.namma_arogya_id,
        prescription_id: billRow.prescription_id ?? null,
        status: billRow.status,
        subtotal_paise: Number(billRow.subtotal_paise),
        gst_total_paise: Number(billRow.gst_total_paise),
        total_paise: Number(billRow.total_paise),
        payment_method: billRow.payment_method ?? null,
        payment_reference: billRow.payment_reference ?? null,
        paid_at: billRow.paid_at ? toIso(billRow.paid_at) : null,
        void_reason: null,
        created_by_user_id: billRow.created_by_user_id,
        created_at: toIso(billRow.created_at),
        items: createdItems,
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async recordPharmacyBillPayment(params: {
    pharmacistUserId: string;
    clinicId: string;
    billId: string;
    paymentMethod: PaymentMethod;
    paymentReference: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<PharmacyBillDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const cur = await client.query<{ status: PharmacyBillStatus }>(
        `SELECT status FROM public.pharmacy_bills WHERE id = $1 AND clinic_id = $2 FOR UPDATE`,
        [params.billId, params.clinicId],
      );
      if (!cur.rows[0]) {
        throw new FinancialsPortalError(404, "PHARMACY_BILL_NOT_FOUND", "Bill not found", "Pharmacy bill not found.");
      }
      if (cur.rows[0].status !== "unpaid") {
        throw new FinancialsPortalError(
          409,
          "PHARMACY_BILL_IMMUTABLE",
          "Bill already finalized",
          "Paid or voided pharmacy bills are immutable.",
        );
      }

      const upd = await client.query(
        `
        UPDATE public.pharmacy_bills b
        SET status = 'paid', payment_method = $1, payment_reference = $2, paid_at = now(), updated_at = now()
        FROM public.clinics c, public.patients p
        WHERE b.id = $3 AND b.clinic_id = $4 AND c.id = b.clinic_id AND p.id = b.patient_id
        RETURNING b.id, b.invoice_number, b.clinic_id, c.name AS clinic_name,
                  b.patient_id, p.full_name AS patient_name, p.namma_arogya_id AS patient_namma_arogya_id,
                  b.prescription_id, b.status, b.subtotal_paise, b.gst_total_paise, b.total_paise,
                  b.payment_method, b.payment_reference, b.paid_at, b.void_reason,
                  b.created_by_user_id, b.created_at
        `,
        [params.paymentMethod, params.paymentReference, params.billId, params.clinicId],
      );
      const [bill] = await this.hydrateBills(client, upd.rows);
      await this.insertAudit(client, {
        contour: "tenant_staff",
        actorUserId: params.pharmacistUserId,
        clinicId: params.clinicId,
        patientId: bill!.patient_id,
        action: "pharmacy.bill.pay",
        resourceType: "pharmacy_bill",
        resourceId: bill!.id,
        requestId: params.requestId,
        clientIp: params.clientIp,
      });
      await client.query("COMMIT");
      return bill!;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async voidPharmacyBill(params: {
    pharmacistUserId: string;
    clinicId: string;
    billId: string;
    reason: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<PharmacyBillDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const cur = await client.query<{ status: PharmacyBillStatus }>(
        `SELECT status FROM public.pharmacy_bills WHERE id = $1 AND clinic_id = $2 FOR UPDATE`,
        [params.billId, params.clinicId],
      );
      if (!cur.rows[0]) {
        throw new FinancialsPortalError(404, "PHARMACY_BILL_NOT_FOUND", "Bill not found", "Pharmacy bill not found.");
      }
      if (cur.rows[0].status !== "unpaid") {
        throw new FinancialsPortalError(
          409,
          "PHARMACY_BILL_IMMUTABLE",
          "Bill already finalized",
          "Paid or already voided pharmacy bills cannot be changed.",
        );
      }
      const upd = await client.query(
        `
        UPDATE public.pharmacy_bills b
        SET status = 'void', void_reason = $1, updated_at = now()
        FROM public.clinics c, public.patients p
        WHERE b.id = $2 AND b.clinic_id = $3 AND c.id = b.clinic_id AND p.id = b.patient_id
        RETURNING b.id, b.invoice_number, b.clinic_id, c.name AS clinic_name,
                  b.patient_id, p.full_name AS patient_name, p.namma_arogya_id AS patient_namma_arogya_id,
                  b.prescription_id, b.status, b.subtotal_paise, b.gst_total_paise, b.total_paise,
                  b.payment_method, b.payment_reference, b.paid_at, b.void_reason,
                  b.created_by_user_id, b.created_at
        `,
        [params.reason, params.billId, params.clinicId],
      );
      const [bill] = await this.hydrateBills(client, upd.rows);
      await this.insertAudit(client, {
        contour: "tenant_staff",
        actorUserId: params.pharmacistUserId,
        clinicId: params.clinicId,
        patientId: bill!.patient_id,
        action: "pharmacy.bill.void",
        resourceType: "pharmacy_bill",
        resourceId: bill!.id,
        requestId: params.requestId,
        clientIp: params.clientIp,
      });
      await client.query("COMMIT");
      return bill!;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async listPatientPharmacyBills(userId: string): Promise<PharmacyBillDTO[]> {
    const pool = await this.getPool();
    const res = await pool.query(
      `
      SELECT b.id, b.invoice_number, b.clinic_id, c.name AS clinic_name,
             b.patient_id, p.full_name AS patient_name, p.namma_arogya_id AS patient_namma_arogya_id,
             b.prescription_id, b.status, b.subtotal_paise, b.gst_total_paise, b.total_paise,
             b.payment_method, b.payment_reference, b.paid_at, b.void_reason,
             b.created_by_user_id, b.created_at
      FROM public.pharmacy_bills b
      JOIN public.clinics c ON c.id = b.clinic_id
      JOIN public.patients p ON p.id = b.patient_id
      WHERE p.user_id = $1
      ORDER BY b.created_at DESC
      LIMIT 100
      `,
      [userId],
    );
    return this.hydrateBills(pool, res.rows);
  }

  async listPayrollRecords(params: { clinicId: string }): Promise<StaffPayrollDTO[]> {
    const pool = await this.getPool();
    const res = await pool.query(
      `
      SELECT pr.id, pr.clinic_id, pr.staff_user_id,
             COALESCE(sp.full_name, dp.full_name, cop.full_name, 'Staff') AS staff_name,
             pr.role_code, pr.pay_period, pr.base_salary_paise, pr.allowances_paise,
             pr.deductions_paise, pr.net_pay_paise, pr.status, pr.payment_reference,
             pr.paid_at, pr.created_at
      FROM public.staff_payroll_records pr
      LEFT JOIN public.staff_profiles sp ON sp.user_id = pr.staff_user_id
      LEFT JOIN public.doctor_profiles dp ON dp.user_id = pr.staff_user_id
      LEFT JOIN public.clinic_owner_profiles cop ON cop.user_id = pr.staff_user_id
      WHERE pr.clinic_id = $1
      ORDER BY pr.pay_period DESC, pr.created_at DESC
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
      pay_period: r.pay_period,
      base_salary_paise: Number(r.base_salary_paise),
      allowances_paise: Number(r.allowances_paise),
      deductions_paise: Number(r.deductions_paise),
      net_pay_paise: Number(r.net_pay_paise),
      status: r.status,
      payment_reference: r.payment_reference ?? null,
      paid_at: r.paid_at ? toIso(r.paid_at) : null,
      created_at: toIso(r.created_at),
    }));
  }

  async createPayrollRecord(params: {
    actorUserId: string;
    clinicId: string;
    staffUserId: string;
    payPeriod: string;
    baseSalaryPaise: number;
    allowancesPaise: number;
    deductionsPaise: number;
    requestId: string;
    clientIp: string | null;
  }): Promise<StaffPayrollDTO> {
    const netPay = params.baseSalaryPaise + params.allowancesPaise - params.deductionsPaise;
    if (netPay < 0) {
      throw new FinancialsPortalError(
        422,
        "NEGATIVE_NET_PAY",
        "Invalid payroll deductions",
        "Deductions cannot exceed base salary plus allowances.",
      );
    }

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
        throw new FinancialsPortalError(
          404,
          "STAFF_MEMBER_NOT_FOUND",
          "Staff member not found",
          "Active staff membership not found for this facility.",
        );
      }
      const ins = await client.query(
        `
        INSERT INTO public.staff_payroll_records (
          clinic_id, staff_user_id, role_code, pay_period,
          base_salary_paise, allowances_paise, deductions_paise, net_pay_paise,
          status, created_by_user_id
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending', $9)
        RETURNING id, clinic_id, staff_user_id, role_code, pay_period,
                  base_salary_paise, allowances_paise, deductions_paise, net_pay_paise,
                  status, payment_reference, paid_at, created_at
        `,
        [
          params.clinicId,
          params.staffUserId,
          mem.role_code,
          params.payPeriod,
          params.baseSalaryPaise,
          params.allowancesPaise,
          params.deductionsPaise,
          netPay,
          params.actorUserId,
        ],
      );
      const r = ins.rows[0]!;
      await this.insertAudit(client, {
        contour: "tenant_staff",
        actorUserId: params.actorUserId,
        clinicId: params.clinicId,
        action: "financials.payroll.create",
        resourceType: "staff_payroll_record",
        resourceId: r.id,
        requestId: params.requestId,
        clientIp: params.clientIp,
        metadata: { pay_period: params.payPeriod },
      });
      await client.query("COMMIT");
      return {
        id: r.id,
        clinic_id: r.clinic_id,
        staff_user_id: r.staff_user_id,
        staff_name: mem.staff_name,
        role_code: r.role_code,
        pay_period: r.pay_period,
        base_salary_paise: Number(r.base_salary_paise),
        allowances_paise: Number(r.allowances_paise),
        deductions_paise: Number(r.deductions_paise),
        net_pay_paise: Number(r.net_pay_paise),
        status: r.status,
        payment_reference: null,
        paid_at: null,
        created_at: toIso(r.created_at),
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      const pgErr = err as { code?: string };
      if (pgErr.code === "23505") {
        throw new FinancialsPortalError(
          409,
          "PAYROLL_PERIOD_EXISTS",
          "Payroll already exists",
          "A payroll record already exists for this staff member and pay period.",
        );
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async markPayrollPaid(params: {
    actorUserId: string;
    clinicId: string;
    payrollId: string;
    paymentReference: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<StaffPayrollDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const upd = await client.query(
        `
        UPDATE public.staff_payroll_records
        SET status = 'paid', payment_reference = $1, paid_at = now(), updated_at = now()
        WHERE id = $2 AND clinic_id = $3 AND status = 'pending'
        RETURNING id, clinic_id, staff_user_id, role_code, pay_period,
                  base_salary_paise, allowances_paise, deductions_paise, net_pay_paise,
                  status, payment_reference, paid_at, created_at
        `,
        [params.paymentReference, params.payrollId, params.clinicId],
      );
      const r = upd.rows[0];
      if (!r) {
        throw new FinancialsPortalError(
          409,
          "PAYROLL_NOT_PENDING",
          "Payroll cannot be marked paid",
          "Payroll record not found or already finalized.",
        );
      }
      await this.insertAudit(client, {
        contour: "tenant_staff",
        actorUserId: params.actorUserId,
        clinicId: params.clinicId,
        action: "financials.payroll.pay",
        resourceType: "staff_payroll_record",
        resourceId: r.id,
        requestId: params.requestId,
        clientIp: params.clientIp,
      });
      await client.query("COMMIT");
      return {
        id: r.id,
        clinic_id: r.clinic_id,
        staff_user_id: r.staff_user_id,
        staff_name: "Staff",
        role_code: r.role_code,
        pay_period: r.pay_period,
        base_salary_paise: Number(r.base_salary_paise),
        allowances_paise: Number(r.allowances_paise),
        deductions_paise: Number(r.deductions_paise),
        net_pay_paise: Number(r.net_pay_paise),
        status: r.status,
        payment_reference: r.payment_reference ?? null,
        paid_at: r.paid_at ? toIso(r.paid_at) : null,
        created_at: toIso(r.created_at),
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async listExpenseRecords(params: { clinicId: string }): Promise<ClinicExpenseDTO[]> {
    const pool = await this.getPool();
    const res = await pool.query(
      `
      SELECT id, clinic_id, category, vendor_name, description, amount_paise, expense_date,
             receipt_reference, status, recorded_by_user_id, approved_by_user_id, approved_at, created_at
      FROM public.clinic_expense_records
      WHERE clinic_id = $1
      ORDER BY expense_date DESC, created_at DESC
      LIMIT 100
      `,
      [params.clinicId],
    );
    return res.rows.map((r) => ({
      id: r.id,
      clinic_id: r.clinic_id,
      category: r.category,
      vendor_name: r.vendor_name,
      description: r.description,
      amount_paise: Number(r.amount_paise),
      expense_date: toDateStr(r.expense_date),
      receipt_reference: r.receipt_reference,
      status: r.status,
      recorded_by_user_id: r.recorded_by_user_id,
      approved_by_user_id: r.approved_by_user_id ?? null,
      approved_at: r.approved_at ? toIso(r.approved_at) : null,
      created_at: toIso(r.created_at),
    }));
  }

  async createExpenseRecord(params: {
    actorUserId: string;
    clinicId: string;
    category: ExpenseCategory;
    vendorName: string;
    description: string;
    amountPaise: number;
    expenseDate: string;
    receiptReference: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<ClinicExpenseDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const ins = await client.query(
        `
        INSERT INTO public.clinic_expense_records (
          clinic_id, category, vendor_name, description, amount_paise,
          expense_date, receipt_reference, status, recorded_by_user_id
        ) VALUES ($1, $2, $3, $4, $5, $6::date, $7, 'recorded', $8)
        RETURNING id, clinic_id, category, vendor_name, description, amount_paise, expense_date,
                  receipt_reference, status, recorded_by_user_id, approved_by_user_id, approved_at, created_at
        `,
        [
          params.clinicId,
          params.category,
          params.vendorName,
          params.description,
          params.amountPaise,
          params.expenseDate,
          params.receiptReference,
          params.actorUserId,
        ],
      );
      const r = ins.rows[0]!;
      await this.insertAudit(client, {
        contour: "tenant_staff",
        actorUserId: params.actorUserId,
        clinicId: params.clinicId,
        action: "financials.expense.record",
        resourceType: "clinic_expense_record",
        resourceId: r.id,
        requestId: params.requestId,
        clientIp: params.clientIp,
        metadata: { category: params.category },
      });
      await client.query("COMMIT");
      return {
        id: r.id,
        clinic_id: r.clinic_id,
        category: r.category,
        vendor_name: r.vendor_name,
        description: r.description,
        amount_paise: Number(r.amount_paise),
        expense_date: toDateStr(r.expense_date),
        receipt_reference: r.receipt_reference,
        status: r.status,
        recorded_by_user_id: r.recorded_by_user_id,
        approved_by_user_id: null,
        approved_at: null,
        created_at: toIso(r.created_at),
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async reviewExpenseRecord(params: {
    actorUserId: string;
    clinicId: string;
    expenseId: string;
    decision: "approved" | "rejected";
    requestId: string;
    clientIp: string | null;
  }): Promise<ClinicExpenseDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const upd = await client.query(
        `
        UPDATE public.clinic_expense_records
        SET status = $1, approved_by_user_id = $2, approved_at = now(), updated_at = now()
        WHERE id = $3 AND clinic_id = $4 AND status = 'recorded'
        RETURNING id, clinic_id, category, vendor_name, description, amount_paise, expense_date,
                  receipt_reference, status, recorded_by_user_id, approved_by_user_id, approved_at, created_at
        `,
        [params.decision, params.actorUserId, params.expenseId, params.clinicId],
      );
      const r = upd.rows[0];
      if (!r) {
        throw new FinancialsPortalError(
          409,
          "EXPENSE_NOT_REVIEWABLE",
          "Expense already reviewed",
          "Expense record not found or already finalized.",
        );
      }
      await this.insertAudit(client, {
        contour: "tenant_staff",
        actorUserId: params.actorUserId,
        clinicId: params.clinicId,
        action: "financials.expense.review",
        resourceType: "clinic_expense_record",
        resourceId: r.id,
        requestId: params.requestId,
        clientIp: params.clientIp,
        metadata: { decision: params.decision },
      });
      await client.query("COMMIT");
      return {
        id: r.id,
        clinic_id: r.clinic_id,
        category: r.category,
        vendor_name: r.vendor_name,
        description: r.description,
        amount_paise: Number(r.amount_paise),
        expense_date: toDateStr(r.expense_date),
        receipt_reference: r.receipt_reference,
        status: r.status,
        recorded_by_user_id: r.recorded_by_user_id,
        approved_by_user_id: r.approved_by_user_id ?? null,
        approved_at: r.approved_at ? toIso(r.approved_at) : null,
        created_at: toIso(r.created_at),
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async getOwnerFinancialAnalytics(ownerUserId: string): Promise<OwnerFinancialAnalyticsDTO> {
    const pool = await this.getPool();
    const res = await pool.query(
      `
      SELECT c.id AS clinic_id, c.name AS clinic_name,
        COALESCE((SELECT SUM(cb.total_paise) FROM public.clinic_bills cb WHERE cb.clinic_id = c.id AND cb.payment_status = 'paid'), 0)::bigint AS clinic_revenue_paise,
        COALESCE((SELECT SUM(pb.total_paise) FROM public.pharmacy_bills pb WHERE pb.clinic_id = c.id AND pb.status = 'paid'), 0)::bigint AS pharmacy_revenue_paise,
        COALESCE((SELECT SUM(pr.net_pay_paise) FROM public.staff_payroll_records pr WHERE pr.clinic_id = c.id AND pr.status = 'paid'), 0)::bigint AS payroll_paid_paise,
        COALESCE((SELECT SUM(er.amount_paise) FROM public.clinic_expense_records er WHERE er.clinic_id = c.id AND er.status = 'approved'), 0)::bigint AS expenses_approved_paise
      FROM public.clinics c
      WHERE c.id IN (
        SELECT cm.clinic_id
        FROM public.clinic_memberships cm
        WHERE cm.user_id = $1 AND cm.role_code = 'clinic_owner' AND cm.status = 'active'
      )
      ORDER BY c.name ASC
      `,
      [ownerUserId],
    );
    let totalClinic = 0;
    let totalPharm = 0;
    let totalPayroll = 0;
    let totalExp = 0;
    const clinics: ClinicFinancialSummaryDTO[] = res.rows.map((r) => {
      const clinicRev = Number(r.clinic_revenue_paise);
      const pharmRev = Number(r.pharmacy_revenue_paise);
      const pay = Number(r.payroll_paid_paise);
      const exp = Number(r.expenses_approved_paise);
      const totalRev = clinicRev + pharmRev;
      totalClinic += clinicRev;
      totalPharm += pharmRev;
      totalPayroll += pay;
      totalExp += exp;
      return {
        clinic_id: r.clinic_id,
        clinic_name: r.clinic_name,
        clinic_revenue_paise: clinicRev,
        pharmacy_revenue_paise: pharmRev,
        total_revenue_paise: totalRev,
        payroll_paid_paise: pay,
        expenses_approved_paise: exp,
        net_operating_paise: totalRev - pay - exp,
      };
    });
    const totalRev = totalClinic + totalPharm;
    return {
      total_clinic_revenue_paise: totalClinic,
      total_pharmacy_revenue_paise: totalPharm,
      total_revenue_paise: totalRev,
      total_payroll_paid_paise: totalPayroll,
      total_expenses_approved_paise: totalExp,
      net_operating_paise: totalRev - totalPayroll - totalExp,
      clinics,
    };
  }
}
