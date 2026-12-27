import { DraftForm } from "../DraftForm";
import { LoadError } from "../LoadError";
import { InlineSkeleton } from "../InlineSkeleton";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";

import { EmptyState } from "../EmptyState";
import { ToastBanner } from "../ToastBanner";
import { ApiProblemError, type BillPaymentMethod } from "../../lib/apiClient";
import { queryKeys } from "../../lib/queryKeys";
import { formatInrPaise, pharmacyV3Api, rupeesToPaise } from "../../lib/v3ApiClient";

interface PharmacyV3PanelProps {
  clinicId: string;
  section: "inventory" | "substitutions" | "bills";
  defaultPatientId?: string;
}

export function PharmacyV3Panel({
  clinicId,
  section,
  defaultPatientId = "",
}: PharmacyV3PanelProps) {
  const queryClient = useQueryClient();

  const [feedback, setFeedback] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Inventory form state
  const [medName, setMedName] = useState("");
  const [genericName, setGenericName] = useState("");
  const [batchNo, setBatchNo] = useState("");
  const [expiryDate, setExpiryDate] = useState("2027-06-30");
  const [qty, setQty] = useState("100");
  const [reorder, setReorder] = useState("20");
  const [unitRupees, setUnitRupees] = useState("25");

  // Substitution form state
  const [rxId, setRxId] = useState("");
  const [origMed, setOrigMed] = useState("");
  const [propMed, setPropMed] = useState("");
  const [subReason, setSubReason] = useState("");

  // Bill form state
  const [billPatientId, setBillPatientId] = useState(defaultPatientId);
  const [billMed, setBillMed] = useState("");
  const [billBatch, setBillBatch] = useState("");
  const [billQty, setBillQty] = useState("10");
  const [billUnitRupees, setBillUnitRupees] = useState("25");
  const [markPaid, setMarkPaid] = useState(true);
  const [payMethod, setPayMethod] = useState<BillPaymentMethod>("upi");
  const [payRef, setPayRef] = useState("UPI-PHM-001");

  const invQuery = useQuery({
    queryKey: queryKeys.pharmacy.inventory(clinicId),
    queryFn: ({ signal }) => pharmacyV3Api.listInventory(clinicId, signal),
    enabled: Boolean(clinicId && section === "inventory"),
    retry: false,
  });

  const subsQuery = useQuery({
    queryKey: queryKeys.pharmacy.substitutions(clinicId),
    queryFn: ({ signal }) => pharmacyV3Api.listSubstitutions(clinicId, signal),
    enabled: Boolean(clinicId && section === "substitutions"),
    retry: false,
  });

  const billsQuery = useQuery({
    queryKey: queryKeys.pharmacy.bills(clinicId),
    queryFn: ({ signal }) => pharmacyV3Api.listBills(clinicId, signal),
    enabled: Boolean(clinicId && section === "bills"),
    retry: false,
  });

  const upsertInvMutation = useMutation({
    mutationFn: () =>
      pharmacyV3Api.upsertInventory({
        clinic_id: clinicId,
        medicine_name: medName.trim(),
        generic_name: genericName.trim(),
        batch_number: batchNo.trim(),
        expiry_date: expiryDate,
        quantity_in_stock: Number(qty) || 0,
        reorder_level: Number(reorder) || 10,
        unit_price_paise: rupeesToPaise(unitRupees),
      }),
    onSuccess: (item) => {
      setActionError(null);
      setFeedback(`Saved inventory batch ${item.batch_number} (${item.medicine_name}).`);
      setMedName("");
      setBatchNo("");
      void queryClient.invalidateQueries({ queryKey: queryKeys.pharmacy.inventory(clinicId) });
    },
    onError: (err) => {
      setFeedback(null);
      setActionError(err instanceof ApiProblemError ? err.detail : "Unable to save inventory.");
    },
  });

  const adjustMutation = useMutation({
    mutationFn: (p: { id: string; delta: number }) =>
      pharmacyV3Api.adjustStock(p.id, {
        clinic_id: clinicId,
        quantity_delta: p.delta,
        reason: p.delta > 0 ? "Restock adjustment" : "Counter dispense",
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.pharmacy.inventory(clinicId) });
    },
  });

  const createSubMutation = useMutation({
    mutationFn: () =>
      pharmacyV3Api.createSubstitution(rxId.trim(), {
        clinic_id: clinicId,
        original_medicine: origMed.trim(),
        proposed_medicine: propMed.trim(),
        reason: subReason.trim(),
      }),
    onSuccess: (sub) => {
      setActionError(null);
      setFeedback(`Sent substitution request (${sub.original_medicine} -> ${sub.proposed_medicine}).`);
      setOrigMed("");
      setPropMed("");
      setSubReason("");
      void queryClient.invalidateQueries({ queryKey: queryKeys.pharmacy.substitutions(clinicId) });
    },
    onError: (err) => {
      setFeedback(null);
      setActionError(err instanceof ApiProblemError ? err.detail : "Unable to request substitution.");
    },
  });

  const createBillMutation = useMutation({
    mutationFn: () =>
      pharmacyV3Api.createBill({
        clinic_id: clinicId,
        namma_arogya_id: billPatientId.trim(),
        prescription_id: null,
        items: [
          {
            medicine_name: billMed.trim(),
            batch_number: billBatch.trim(),
            quantity: Number(billQty) || 1,
            unit_price_paise: rupeesToPaise(billUnitRupees),
            gst_rate_bps: 1200,
          },
        ],
        mark_paid_immediately: markPaid,
        payment_method: markPaid ? payMethod : null,
        payment_reference: markPaid ? payRef.trim() : "",
      }),
    onSuccess: (b) => {
      setActionError(null);
      setFeedback(`Issued pharmacy invoice ${b.invoice_number} (${formatInrPaise(b.total_paise)}).`);
      setBillMed("");
      void queryClient.invalidateQueries({ queryKey: queryKeys.pharmacy.bills(clinicId) });
    },
    onError: (err) => {
      setFeedback(null);
      setActionError(err instanceof ApiProblemError ? err.detail : "Unable to create pharmacy bill.");
    },
  });

  return (
    <div style={{ display: "grid", gap: "1.2rem" }} data-testid={`pharmacy-v3-${section}`}>
      {feedback && (
        <ToastBanner tone="info" message={feedback} onDismiss={() => setFeedback(null)} />
      )}
      {actionError && (
        <ToastBanner tone="error" message={actionError} onDismiss={() => setActionError(null)} />
      )}

      {section === "inventory" && (
        <>
          <section className="cs-card">
            <h2>Add / Update Medicine Batch</h2>
            <DraftForm
              draft="inventory" clinic={clinicId}
              fields={{
                medName: [medName, setMedName],
                genericName: [genericName, setGenericName],
                batchNo: [batchNo, setBatchNo],
                expiryDate: [expiryDate, setExpiryDate],
                qty: [qty, setQty],
                reorder: [reorder, setReorder],
                unitRupees: [unitRupees, setUnitRupees],
              }}
              className="cs-form"
              onSubmit={(e: FormEvent) => {
                e.preventDefault();
                upsertInvMutation.mutate();
              }}
            >
              <div className="cs-grid-2">
                <label className="cs-field">
                  <span>Medicine Name</span>
                  <input required minLength={2} value={medName} onChange={(e) => setMedName(e.target.value)} />
                </label>
                <label className="cs-field">
                  <span>Generic Name</span>
                  <input value={genericName} onChange={(e) => setGenericName(e.target.value)} />
                </label>
                <label className="cs-field">
                  <span>Batch Number</span>
                  <input required value={batchNo} onChange={(e) => setBatchNo(e.target.value)} />
                </label>
                <label className="cs-field">
                  <span>Expiry Date</span>
                  <input type="date" required value={expiryDate} onChange={(e) => setExpiryDate(e.target.value)} />
                </label>
                <label className="cs-field">
                  <span>Quantity / Reorder Level</span>
                  <div className="cs-action-row">
                    <input type="number" min="0" required value={qty} onChange={(e) => setQty(e.target.value)} aria-label="Quantity in stock" />
                    <input type="number" min="0" required value={reorder} onChange={(e) => setReorder(e.target.value)} aria-label="Reorder level" />
                  </div>
                </label>
                <label className="cs-field">
                  <span>Unit MRP (INR)</span>
                  <input type="number" min="0" required value={unitRupees} onChange={(e) => setUnitRupees(e.target.value)} />
                </label>
              </div>
              <button type="submit" className="cs-btn cs-btn-primary">
                Save Inventory Batch
              </button>
            </DraftForm>
          </section>

          <section className="cs-card">
            <h2>Medicine Stock ({invQuery.data?.items.length ?? 0})</h2>
            {invQuery.isLoading ? (
              <InlineSkeleton label="Loading records..." />
            ) : invQuery.isError && !invQuery.data ? (
              <LoadError retry={() => void invQuery.refetch()} />
            ) : (invQuery.data?.items ?? []).length === 0 ? (
              <EmptyState title="No batches tracked yet" description="Add stock batches above." />
            ) : (
              <div className="cs-record-list">
                {invQuery.data!.items.map((item) => (
                  <article key={item.id} className="cs-record-item">
                    <div className="cs-record-header">
                      <div>
                        <strong>{item.medicine_name}</strong> · Batch {item.batch_number} · Exp{" "}
                        {item.expiry_date}
                        <div className="cs-muted" style={{ fontSize: "0.85rem" }}>
                          Stock: <strong>{item.quantity_in_stock}</strong> · Unit:{" "}
                          {formatInrPaise(item.unit_price_paise)}
                        </div>
                      </div>
                      <div className="cs-action-row">
                        {item.is_low_stock && (
                          <span className="cs-status-pill cs-status-pill-warn">Low Stock</span>
                        )}
                        {item.expiring_within_30_days && (
                          <span className="cs-status-pill cs-status-pill-danger">Expiring &lt;30d</span>
                        )}
                        <button
                          type="button"
                          className="cs-btn cs-btn-quiet"
                          onClick={() => adjustMutation.mutate({ id: item.id, delta: 10 })}
                        >
                          +10
                        </button>
                        <button
                          type="button"
                          className="cs-btn cs-btn-quiet"
                          onClick={() => adjustMutation.mutate({ id: item.id, delta: -1 })}
                        >
                          -1
                        </button>
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>
        </>
      )}

      {section === "substitutions" && (
        <section className="cs-card">
          <h2>Request Doctor Substitution Approval</h2>
          <DraftForm
            draft="substitution" clinic={clinicId}
            fields={{
              rxId: [rxId, setRxId],
              origMed: [origMed, setOrigMed],
              propMed: [propMed, setPropMed],
              subReason: [subReason, setSubReason],
            }}
            className="cs-form"
            style={{ marginBottom: "1rem" }}
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              createSubMutation.mutate();
            }}
          >
            <div className="cs-grid-2">
              <label className="cs-field">
                <span>Prescription UUID</span>
                <input required value={rxId} onChange={(e) => setRxId(e.target.value)} />
              </label>
              <label className="cs-field">
                <span>Prescribed Medicine</span>
                <input required value={origMed} onChange={(e) => setOrigMed(e.target.value)} />
              </label>
              <label className="cs-field">
                <span>Proposed Substitute</span>
                <input required value={propMed} onChange={(e) => setPropMed(e.target.value)} />
              </label>
              <label className="cs-field">
                <span>Reason</span>
                <input required minLength={5} value={subReason} onChange={(e) => setSubReason(e.target.value)} />
              </label>
            </div>
            <button type="submit" className="cs-btn cs-btn-primary">
              Send to Prescribing Doctor
            </button>
          </DraftForm>

          {(subsQuery.data?.items ?? []).map((s) => (
            <div key={s.id} className="cs-member-row" style={{ marginBottom: "0.45rem" }}>
              <div>
                <strong>
                  {s.original_medicine} &rarr; {s.proposed_medicine}
                </strong>{" "}
                ({s.reason})
              </div>
              <span className="cs-status-pill">{s.status}</span>
            </div>
          ))}
        </section>
      )}

      {section === "bills" && (
        <section className="cs-card">
          <h2>Pharmacy GST Billing</h2>
          <DraftForm
            draft="bill" clinic={clinicId}
            fields={{
              billPatientId: [billPatientId, setBillPatientId],
              billMed: [billMed, setBillMed],
              billBatch: [billBatch, setBillBatch],
              billQty: [billQty, setBillQty],
              billUnitRupees: [billUnitRupees, setBillUnitRupees],
              payMethod: [payMethod, setPayMethod],
              payRef: [payRef, setPayRef],
            }}
            className="cs-form"
            style={{ marginBottom: "1rem" }}
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              createBillMutation.mutate();
            }}
          >
            <div className="cs-grid-2">
              <label className="cs-field">
                <span>Patient ID</span>
                <input
                  required
                  placeholder="NA-XXXX-XXXX-C"
                  value={billPatientId}
                  onChange={(e) => setBillPatientId(e.target.value)}
                />
              </label>
              <label className="cs-field">
                <span>Medicine Name</span>
                <input required value={billMed} onChange={(e) => setBillMed(e.target.value)} />
              </label>
              <label className="cs-field">
                <span>Batch (optional)</span>
                <input value={billBatch} onChange={(e) => setBillBatch(e.target.value)} />
              </label>
              <label className="cs-field">
                <span>Qty &amp; Unit INR</span>
                <div className="cs-action-row">
                  <input type="number" min="1" value={billQty} onChange={(e) => setBillQty(e.target.value)} aria-label="Quantity" />
                  <input type="number" min="0" value={billUnitRupees} onChange={(e) => setBillUnitRupees(e.target.value)} aria-label="Unit INR" />
                </div>
              </label>
            </div>
            <div className="cs-action-row">
              <label className="cs-inline-checkbox">
                <input type="checkbox" checked={markPaid} onChange={(e) => setMarkPaid(e.target.checked)} />
                <span>Mark Paid Immediately</span>
              </label>
              {markPaid && (
                <>
                  <select value={payMethod} onChange={(e) => setPayMethod(e.target.value as BillPaymentMethod)}>
                    <option value="upi">UPI</option>
                    <option value="cash">Cash</option>
                    <option value="card">Card</option>
                    <option value="insurance">Insurance</option>
                  </select>
                  <input value={payRef} onChange={(e) => setPayRef(e.target.value)} placeholder="Reference" />
                </>
              )}
            </div>
            <button type="submit" className="cs-btn cs-btn-primary">
              Issue GST Pharmacy Bill
            </button>
          </DraftForm>

          {(billsQuery.data?.items ?? []).map((pb) => (
            <div key={pb.id} className="cs-member-row" style={{ marginBottom: "0.45rem" }}>
              <div>
                <strong>{pb.invoice_number}</strong> · {pb.patient_name} ({pb.patient_namma_arogya_id}) ·{" "}
                <strong>{formatInrPaise(pb.total_paise)}</strong>
              </div>
              <span className="cs-status-pill">{pb.status}</span>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
