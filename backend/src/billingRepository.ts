/**
 * Track C (Module 6) — Clinic Billing, Revenue Tracking & Printable GST-Ready Receipts Repository.
 *
 * Security & financial invariants:
 * - Zero clinical PHI: bills store only non-clinical service line items (`consultation`, `procedure`,
 *   `lab`, `pharmacy`, `other`), integer paise amounts, GST rate in bps (0..2800), and payment state.
 * - Line items (`clinic_bill_items`) are strictly append-only; totals and bill numbers are locked
 *   at the PostgreSQL 17 trigger layer (`SQLSTATE 55000`).
 * - Paid bills can only be voided with an explicit reason (`>= 5` chars), never edited or deleted.
 * - Patients have strictly read-only receipt access across participating clinics.
 * - Every bill creation, payment, and void writes an immutable zero-PHI `audit_logs` row.
 */

import { createDatabaseConnector } from "@aws-amplifygen3/db-js";
import pg from "pg";

import { isValidNammaArogyaPatientId, normalizeNammaArogyaPatientId } from "./patientId.js";
import { sanitizeAuditMetadata } from "./schemas.js";

export type BillItemCategory = "consultation" | "procedure" | "lab" | "pharmacy" | "other";
export type BillPaymentStatus = "unpaid" | "paid" | "void";
export type BillPaymentMethod = "cash" | "upi" | "card" | "bank_transfer" | "insurance";

export interface ClinicBillItemInput {
  readonly description: string;
  readonly category: BillItemCategory;
  readonly quantity: number;
  readonly unit_price_paise: number;
  readonly gst_rate_bps: number;
}

export interface ClinicBillItemDTO {
  readonly id: string;
  readonly bill_id: string;
  readonly description: string;
  readonly category: BillItemCategory;
  readonly quantity: number;
  readonly unit_price_paise: number;
  readonly gst_rate_bps: number;
  readonly line_subtotal_paise: number;
  readonly line_tax_paise: number;
  readonly line_total_paise: number;
  readonly sort_order: number;
}

export interface ClinicBillDTO {
  readonly id: string;
  readonly bill_number: string;
  readonly clinic_id: string;
  readonly clinic_name: string;
  readonly clinic_city: string;
  readonly clinic_address_line: string;
  readonly clinic_license_number: string | null;
  readonly clinic_contact_phone: string;
  readonly patient_id: string;
  readonly patient_name: string;
  readonly patient_namma_arogya_id: string;
  readonly appointment_id: string | null;
  readonly created_by_user_id: string;
  readonly created_by_role: "receptionist" | "clinic_owner";
  readonly currency_code: string;
  readonly subtotal_paise: number;
  readonly tax_paise: number;
  readonly discount_paise: number;
  readonly total_paise: number;
  readonly payment_status: BillPaymentStatus;
  readonly payment_method: BillPaymentMethod | null;
  readonly payment_reference: string;
  readonly paid_at: string | null;
  readonly voided_at: string | null;
  readonly void_reason: string | null;
  readonly notes: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly items: ClinicBillItemDTO[];
}

export interface ClinicRevenueSummaryDTO {
  readonly total_bills: number;
  readonly paid_count: number;
  readonly unpaid_count: number;
  readonly void_count: number;
  readonly collected_paise: number;
  readonly unpaid_paise: number;
  readonly tax_collected_paise: number;
}

export class BillingPortalError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly title: string,
    message: string,
  ) {
    super(message);
    this.name = "BillingPortalError";
  }
}

export function computeBillTotals(
  items: ClinicBillItemInput[],
  discountPaise: number,
): {
  subtotal_paise: number;
  tax_paise: number;
  discount_paise: number;
  total_paise: number;
  computedItems: Array<Omit<ClinicBillItemDTO, "id" | "bill_id">>;
} {
  let subtotal = 0;
  let tax = 0;
  const computedItems = items.map((item, idx) => {
    const lineSubtotal = item.quantity * item.unit_price_paise;
    const lineTax = Math.round((lineSubtotal * item.gst_rate_bps) / 10_000);
    const lineTotal = lineSubtotal + lineTax;
    subtotal += lineSubtotal;
    tax += lineTax;
    return {
      description: item.description,
      category: item.category,
      quantity: item.quantity,
      unit_price_paise: item.unit_price_paise,
      gst_rate_bps: item.gst_rate_bps,
      line_subtotal_paise: lineSubtotal,
      line_tax_paise: lineTax,
      line_total_paise: lineTotal,
      sort_order: idx,
    };
  });
  const totalBeforeDiscount = subtotal + tax;
  const boundedDiscount = Math.min(Math.max(0, discountPaise), totalBeforeDiscount);
  return {
    subtotal_paise: subtotal,
    tax_paise: tax,
    discount_paise: boundedDiscount,
    total_paise: totalBeforeDiscount - boundedDiscount,
    computedItems,
  };
}

export function summarizeClinicBills(bills: ClinicBillDTO[]): ClinicRevenueSummaryDTO {
  let paidCount = 0;
  let unpaidCount = 0;
  let voidCount = 0;
  let collected = 0;
  let unpaid = 0;
  let taxCollected = 0;
  for (const b of bills) {
    if (b.payment_status === "paid") {
      paidCount += 1;
      collected += b.total_paise;
      taxCollected += b.tax_paise;
    } else if (b.payment_status === "unpaid") {
      unpaidCount += 1;
      unpaid += b.total_paise;
    } else {
      voidCount += 1;
    }
  }
  return {
    total_bills: bills.length,
    paid_count: paidCount,
    unpaid_count: unpaidCount,
    void_count: voidCount,
    collected_paise: collected,
    unpaid_paise: unpaid,
    tax_collected_paise: taxCollected,
  };
}

export interface BillingRepository {
  listClinicBillsForReceptionist(
    userId: string,
    clinicId?: string,
  ): Promise<{ bills: ClinicBillDTO[]; summary: ClinicRevenueSummaryDTO }>;

  listClinicBillsForOwner(params: {
    ownerUserId: string;
    clinicId: string;
  }): Promise<{ bills: ClinicBillDTO[]; summary: ClinicRevenueSummaryDTO }>;

  listBillsForPatient(patientUserId: string): Promise<ClinicBillDTO[]>;

  createClinicBillAtDesk(params: {
    actorUserId: string;
    actorRole: "receptionist" | "clinic_owner";
    clinicId: string;
    nammaArogyaId: string;
    appointmentId?: string | null;
    items: ClinicBillItemInput[];
    discountPaise: number;
    paymentMethod?: BillPaymentMethod | null;
    paymentReference: string;
    markPaidImmediately: boolean;
    notes: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<ClinicBillDTO>;

  recordBillPayment(params: {
    actorUserId: string;
    actorRole: "receptionist" | "clinic_owner";
    billId: string;
    paymentMethod: BillPaymentMethod;
    paymentReference: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<ClinicBillDTO>;

  voidClinicBill(params: {
    actorUserId: string;
    actorRole: "receptionist" | "clinic_owner";
    billId: string;
    reason: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<ClinicBillDTO>;
}

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

interface BillDbRow {
  id: string;
  bill_number: string;
  clinic_id: string;
  clinic_name: string;
  clinic_city: string;
  clinic_address_line: string;
  clinic_license_number: string | null;
  clinic_contact_phone: string;
  patient_id: string;
  patient_name: string;
  patient_namma_arogya_id: string;
  appointment_id: string | null;
  created_by_user_id: string;
  created_by_role: "receptionist" | "clinic_owner";
  currency_code: string;
  subtotal_paise: number;
  tax_paise: number;
  discount_paise: number;
  total_paise: number;
  payment_status: BillPaymentStatus;
  payment_method: BillPaymentMethod | null;
  payment_reference: string;
  paid_at: Date | null;
  voided_at: Date | null;
  void_reason: string | null;
  notes: string;
  created_at: Date;
  updated_at: Date;
}

const BILL_SELECT = `
  select
    b.id, b.bill_number, b.clinic_id,
    c.name as clinic_name, c.city as clinic_city,
    c.address_line as clinic_address_line,
    c.license_number as clinic_license_number,
    c.contact_phone as clinic_contact_phone,
    b.patient_id, p.full_name as patient_name,
    p.namma_arogya_id as patient_namma_arogya_id,
    b.appointment_id, b.created_by_user_id, b.created_by_role,
    b.currency_code, b.subtotal_paise, b.tax_paise, b.discount_paise, b.total_paise,
    b.payment_status, b.payment_method, b.payment_reference,
    b.paid_at, b.voided_at, b.void_reason, b.notes, b.created_at, b.updated_at
  from public.clinic_bills b
  join public.clinics c on c.id = b.clinic_id
  join public.patients p on p.id = b.patient_id
`;

export class PostgresBillingRepository implements BillingRepository {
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

  private async attachItems(
    queryable: Pick<pg.Pool, "query">,
    rows: BillDbRow[],
  ): Promise<ClinicBillDTO[]> {
    if (rows.length === 0) return [];
    const billIds = rows.map((r) => r.id);
    const itemsRes = await queryable.query<ClinicBillItemDTO>(
      `select
         id, bill_id, description, category, quantity, unit_price_paise,
         gst_rate_bps, line_subtotal_paise, line_tax_paise, line_total_paise, sort_order
       from public.clinic_bill_items
       where bill_id = any($1::uuid[])
       order by sort_order asc, id asc`,
      [billIds],
    );
    const byBill = new Map<string, ClinicBillItemDTO[]>();
    for (const item of itemsRes.rows) {
      const list = byBill.get(item.bill_id) ?? [];
      list.push(item);
      byBill.set(item.bill_id, list);
    }
    return rows.map((r) => ({
      id: r.id,
      bill_number: r.bill_number,
      clinic_id: r.clinic_id,
      clinic_name: r.clinic_name,
      clinic_city: r.clinic_city,
      clinic_address_line: r.clinic_address_line,
      clinic_license_number: r.clinic_license_number,
      clinic_contact_phone: r.clinic_contact_phone,
      patient_id: r.patient_id,
      patient_name: r.patient_name,
      patient_namma_arogya_id: r.patient_namma_arogya_id,
      appointment_id: r.appointment_id,
      created_by_user_id: r.created_by_user_id,
      created_by_role: r.created_by_role,
      currency_code: r.currency_code,
      subtotal_paise: r.subtotal_paise,
      tax_paise: r.tax_paise,
      discount_paise: r.discount_paise,
      total_paise: r.total_paise,
      payment_status: r.payment_status,
      payment_method: r.payment_method,
      payment_reference: r.payment_reference,
      paid_at: r.paid_at ? toIso(r.paid_at) : null,
      voided_at: r.voided_at ? toIso(r.voided_at) : null,
      void_reason: r.void_reason,
      notes: r.notes,
      created_at: toIso(r.created_at),
      updated_at: toIso(r.updated_at),
      items: byBill.get(r.id) ?? [],
    }));
  }

  private async getActorClinicIds(
    queryable: Pick<pg.Pool, "query">,
    userId: string,
    role: "receptionist" | "clinic_owner",
  ): Promise<string[]> {
    const res = await queryable.query<{ clinic_id: string }>(
      `select cm.clinic_id
       from public.clinic_memberships cm
       join public.clinics c on c.id = cm.clinic_id and c.status = 'active'
       where cm.user_id = $1 and cm.role_code = $2 and cm.status = 'active'`,
      [userId, role],
    );
    return res.rows.map((r) => r.clinic_id);
  }

  async listClinicBillsForReceptionist(
    userId: string,
    clinicId?: string,
  ): Promise<{ bills: ClinicBillDTO[]; summary: ClinicRevenueSummaryDTO }> {
    const pool = await this.getPool();
    const allowed = await this.getActorClinicIds(pool, userId, "receptionist");
    if (allowed.length === 0) {
      throw new BillingPortalError(
        403,
        "RECEPTIONIST_ACCOUNT_REQUIRED",
        "Receptionist account required",
        "Active receptionist assignment required to view clinic bills.",
      );
    }
    const scoped = clinicId
      ? allowed.includes(clinicId)
        ? [clinicId]
        : (() => {
            throw new BillingPortalError(
              403,
              "CLINIC_ACCESS_DENIED",
              "Clinic access denied",
              "You are not assigned as an active receptionist at that facility.",
            );
          })()
      : allowed;

    const res = await pool.query<BillDbRow>(
      `${BILL_SELECT} where b.clinic_id = any($1::uuid[]) order by b.created_at desc limit 100`,
      [scoped],
    );
    const bills = await this.attachItems(pool, res.rows);
    return { bills, summary: summarizeClinicBills(bills) };
  }

  async listClinicBillsForOwner(params: {
    ownerUserId: string;
    clinicId: string;
  }): Promise<{ bills: ClinicBillDTO[]; summary: ClinicRevenueSummaryDTO }> {
    const pool = await this.getPool();
    const allowed = await this.getActorClinicIds(pool, params.ownerUserId, "clinic_owner");
    if (!allowed.includes(params.clinicId)) {
      throw new BillingPortalError(
        403,
        "FACILITY_OWNER_ACCESS_DENIED",
        "Facility access denied",
        "You do not have active clinic owner permissions for this facility.",
      );
    }
    const res = await pool.query<BillDbRow>(
      `${BILL_SELECT} where b.clinic_id = $1::uuid order by b.created_at desc limit 100`,
      [params.clinicId],
    );
    const bills = await this.attachItems(pool, res.rows);
    return { bills, summary: summarizeClinicBills(bills) };
  }

  async listBillsForPatient(patientUserId: string): Promise<ClinicBillDTO[]> {
    const pool = await this.getPool();
    const res = await pool.query<BillDbRow>(
      `${BILL_SELECT} where p.user_id = $1 order by b.created_at desc limit 100`,
      [patientUserId],
    );
    return this.attachItems(pool, res.rows);
  }

  async createClinicBillAtDesk(params: {
    actorUserId: string;
    actorRole: "receptionist" | "clinic_owner";
    clinicId: string;
    nammaArogyaId: string;
    appointmentId?: string | null;
    items: ClinicBillItemInput[];
    discountPaise: number;
    paymentMethod?: BillPaymentMethod | null;
    paymentReference: string;
    markPaidImmediately: boolean;
    notes: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<ClinicBillDTO> {
    if (params.markPaidImmediately && !params.paymentMethod) {
      throw new BillingPortalError(
        422,
        "PAYMENT_METHOD_REQUIRED",
        "Payment method required",
        "Choose a payment method when recording immediate payment.",
      );
    }
    const normalized = normalizeNammaArogyaPatientId(params.nammaArogyaId);
    if (!normalized || !isValidNammaArogyaPatientId(normalized)) {
      throw new BillingPortalError(
        422,
        "INVALID_PATIENT_ID_FORMAT",
        "Invalid Patient ID format",
        "Enter a valid Namma Arogya Patient ID (format NA-XXXX-XXXX-C).",
      );
    }

    const totals = computeBillTotals(params.items, params.discountPaise);
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("begin");

      const clinRes = await client.query<{ clinic_code: string }>(
        `select c.clinic_code
         from public.clinics c
         join public.clinic_memberships cm
           on cm.clinic_id = c.id
          and cm.user_id = $2
          and cm.role_code = $3
          and cm.status = 'active'
         where c.id = $1::uuid and c.status = 'active'
         limit 1`,
        [params.clinicId, params.actorUserId, params.actorRole],
      );
      const clinicRow = clinRes.rows[0];
      if (!clinicRow) {
        throw new BillingPortalError(
          403,
          "CLINIC_ACCESS_DENIED",
          "Clinic access denied",
          "You are not authorized to issue bills for this facility.",
        );
      }

      const patRes = await client.query<{ id: string }>(
        `select id from public.patients where namma_arogya_id = $1 and status = 'active' limit 1`,
        [normalized],
      );
      const patientId = patRes.rows[0]?.id;
      if (!patientId) {
        throw new BillingPortalError(
          404,
          "PATIENT_NOT_FOUND",
          "Patient not found",
          "No active Namma Arogya patient matches that Patient ID.",
        );
      }

      if (params.appointmentId) {
        const apptRes = await client.query<{ id: string }>(
          `select id from public.appointments where id = $1::uuid and clinic_id = $2::uuid and patient_id = $3::uuid limit 1`,
          [params.appointmentId, params.clinicId, patientId],
        );
        if (!apptRes.rows[0]) {
          throw new BillingPortalError(
            404,
            "APPOINTMENT_NOT_FOUND",
            "Appointment not found",
            "Referenced appointment was not found for this patient at this clinic.",
          );
        }
      }

      const yrRes = await client.query<{ ist_year: string }>(
        `select extract(year from (now() at time zone 'Asia/Kolkata'))::int::text as ist_year`,
      );
      const istYear = yrRes.rows[0]!.ist_year;
      await client.query(`select pg_advisory_xact_lock(hashtext('bill:' || $1 || ':' || $2))`, [
        params.clinicId,
        istYear,
      ]);

      const codeSlug = clinicRow.clinic_code.replace(/[^A-Z0-9]/gi, "").slice(0, 8) || "CLN";
      const prefix = `INV-${codeSlug}-${istYear}-`;
      const seqRes = await client.query<{ next_seq: number }>(
        `select count(*)::int + 1 as next_seq
         from public.clinic_bills
         where clinic_id = $1::uuid and bill_number like $2`,
        [params.clinicId, `${prefix}%`],
      );
      const nextSeq = Number(seqRes.rows[0]?.next_seq ?? 1);
      const billNumber = `${prefix}${String(nextSeq).padStart(4, "0")}`;

      const insBill = await client.query<{ id: string }>(
        `insert into public.clinic_bills
           (bill_number, clinic_id, patient_id, appointment_id, created_by_user_id, created_by_role,
            currency_code, subtotal_paise, tax_paise, discount_paise, total_paise,
            payment_status, payment_method, payment_reference, paid_at, notes)
         values ($1, $2::uuid, $3::uuid, $4::uuid, $5, $6,
                 'INR', $7::integer, $8::integer, $9::integer, $10::integer,
                 $11::varchar, $12::varchar, $13, $14::timestamptz, $15)
         returning id`,
        [
          billNumber,
          params.clinicId,
          patientId,
          params.appointmentId ?? null,
          params.actorUserId,
          params.actorRole,
          totals.subtotal_paise,
          totals.tax_paise,
          totals.discount_paise,
          totals.total_paise,
          params.markPaidImmediately ? "paid" : "unpaid",
          params.markPaidImmediately ? params.paymentMethod! : null,
          params.paymentReference,
          params.markPaidImmediately ? new Date().toISOString() : null,
          params.notes,
        ],
      );
      const billId = insBill.rows[0]!.id;

      if (totals.computedItems.length > 0) {
        await client.query(
          `insert into public.clinic_bill_items
             (bill_id, description, category, quantity, unit_price_paise, gst_rate_bps,
              line_subtotal_paise, line_tax_paise, line_total_paise, sort_order)
           select $1::uuid, t.description, t.category, t.quantity, t.unit_price_paise,
                  t.gst_rate_bps, t.line_subtotal_paise, t.line_tax_paise,
                  t.line_total_paise, t.sort_order
           from unnest(
             $2::text[], $3::text[], $4::integer[], $5::integer[], $6::integer[],
             $7::integer[], $8::integer[], $9::integer[], $10::integer[]
           ) as t(
             description, category, quantity, unit_price_paise, gst_rate_bps,
             line_subtotal_paise, line_tax_paise, line_total_paise, sort_order
           )`,
          [
            billId,
            totals.computedItems.map((it) => it.description),
            totals.computedItems.map((it) => it.category),
            totals.computedItems.map((it) => it.quantity),
            totals.computedItems.map((it) => it.unit_price_paise),
            totals.computedItems.map((it) => it.gst_rate_bps),
            totals.computedItems.map((it) => it.line_subtotal_paise),
            totals.computedItems.map((it) => it.line_tax_paise),
            totals.computedItems.map((it) => it.line_total_paise),
            totals.computedItems.map((it) => it.sort_order),
          ],
        );
      }

      await client.query(
        `insert into public.audit_logs
           (request_contour, actor_user_id, clinic_id, patient_id, action, resource_type, resource_id, outcome, request_id, client_ip, metadata_json)
         values ('tenant_staff', $1, $2::uuid, $3::uuid, 'billing.invoice.create', 'clinic_bill', $4::uuid, 'success', $5, $6, $7::jsonb)`,
        [
          params.actorUserId,
          params.clinicId,
          patientId,
          billId,
          params.requestId,
          params.clientIp,
          JSON.stringify(
            sanitizeAuditMetadata({
              total_paise: totals.total_paise,
              payment_status: params.markPaidImmediately ? "paid" : "unpaid",
              items_count: totals.computedItems.length,
            }),
          ),
        ],
      );

      const loadedRes = await client.query<BillDbRow>(`${BILL_SELECT} where b.id = $1::uuid limit 1`, [
        billId,
      ]);
      const [bill] = await this.attachItems(client, loadedRes.rows);
      await client.query("commit");
      return bill!;
    } catch (err) {
      await client.query("rollback").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async recordBillPayment(params: {
    actorUserId: string;
    actorRole: "receptionist" | "clinic_owner";
    billId: string;
    paymentMethod: BillPaymentMethod;
    paymentReference: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<ClinicBillDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("begin");
      const found = await client.query<{
        id: string;
        clinic_id: string;
        patient_id: string;
        payment_status: BillPaymentStatus;
      }>(
        `select id, clinic_id, patient_id, payment_status
         from public.clinic_bills
         where id = $1::uuid
         for update`,
        [params.billId],
      );
      const cur = found.rows[0];
      if (!cur) {
        throw new BillingPortalError(404, "BILL_NOT_FOUND", "Bill not found", "No matching clinic bill exists.");
      }
      const allowed = await this.getActorClinicIds(client, params.actorUserId, params.actorRole);
      if (!allowed.includes(cur.clinic_id)) {
        throw new BillingPortalError(
          403,
          "CLINIC_ACCESS_DENIED",
          "Clinic access denied",
          "You are not authorized to record payments for that facility.",
        );
      }
      if (cur.payment_status !== "unpaid") {
        throw new BillingPortalError(
          409,
          "BILL_NOT_PAYABLE",
          "Bill cannot be marked paid",
          `Cannot record payment for a bill in '${cur.payment_status}' state.`,
        );
      }

      await client.query(
        `update public.clinic_bills
         set payment_status = 'paid',
             payment_method = $2::varchar,
             payment_reference = $3,
             paid_at = now(),
             updated_at = now()
         where id = $1::uuid`,
        [cur.id, params.paymentMethod, params.paymentReference],
      );

      await client.query(
        `insert into public.audit_logs
           (request_contour, actor_user_id, clinic_id, patient_id, action, resource_type, resource_id, outcome, request_id, client_ip, metadata_json)
         values ('tenant_staff', $1, $2::uuid, $3::uuid, 'billing.invoice.pay', 'clinic_bill', $4::uuid, 'success', $5, $6, $7::jsonb)`,
        [
          params.actorUserId,
          cur.clinic_id,
          cur.patient_id,
          cur.id,
          params.requestId,
          params.clientIp,
          JSON.stringify(sanitizeAuditMetadata({ payment_method: params.paymentMethod })),
        ],
      );

      const loadedRes = await client.query<BillDbRow>(`${BILL_SELECT} where b.id = $1::uuid limit 1`, [
        cur.id,
      ]);
      const [bill] = await this.attachItems(client, loadedRes.rows);
      await client.query("commit");
      return bill!;
    } catch (err) {
      await client.query("rollback").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async voidClinicBill(params: {
    actorUserId: string;
    actorRole: "receptionist" | "clinic_owner";
    billId: string;
    reason: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<ClinicBillDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("begin");
      const found = await client.query<{
        id: string;
        clinic_id: string;
        patient_id: string;
        payment_status: BillPaymentStatus;
      }>(
        `select id, clinic_id, patient_id, payment_status
         from public.clinic_bills
         where id = $1::uuid
         for update`,
        [params.billId],
      );
      const cur = found.rows[0];
      if (!cur) {
        throw new BillingPortalError(404, "BILL_NOT_FOUND", "Bill not found", "No matching clinic bill exists.");
      }
      const allowed = await this.getActorClinicIds(client, params.actorUserId, params.actorRole);
      if (!allowed.includes(cur.clinic_id)) {
        throw new BillingPortalError(
          403,
          "CLINIC_ACCESS_DENIED",
          "Clinic access denied",
          "You are not authorized to void bills for that facility.",
        );
      }
      if (cur.payment_status === "void") {
        throw new BillingPortalError(409, "BILL_ALREADY_VOID", "Bill already voided", "This bill has already been voided.");
      }

      await client.query(
        `update public.clinic_bills
         set payment_status = 'void',
             void_reason = $2,
             voided_at = now(),
             updated_at = now()
         where id = $1::uuid`,
        [cur.id, params.reason.trim()],
      );

      await client.query(
        `insert into public.audit_logs
           (request_contour, actor_user_id, clinic_id, patient_id, action, resource_type, resource_id, outcome, request_id, client_ip, metadata_json)
         values ('tenant_staff', $1, $2::uuid, $3::uuid, 'billing.invoice.void', 'clinic_bill', $4::uuid, 'success', $5, $6, $7::jsonb)`,
        [
          params.actorUserId,
          cur.clinic_id,
          cur.patient_id,
          cur.id,
          params.requestId,
          params.clientIp,
          JSON.stringify(sanitizeAuditMetadata({ previous_status: cur.payment_status })),
        ],
      );

      const loadedRes = await client.query<BillDbRow>(`${BILL_SELECT} where b.id = $1::uuid limit 1`, [
        cur.id,
      ]);
      const [bill] = await this.attachItems(client, loadedRes.rows);
      await client.query("commit");
      return bill!;
    } catch (err) {
      await client.query("rollback").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
}
