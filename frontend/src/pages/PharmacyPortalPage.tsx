import { DraftForm } from "../components/DraftForm";
import { ActionLabel } from "../components/ActionLabel";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { EmptyState } from "../components/EmptyState";
import { PortalShell } from "../components/PortalShell";
import { PortalSkeleton } from "../components/PortalSkeleton";
import { ToastBanner } from "../components/ToastBanner";
import { PharmacyV3Panel } from "../components/v3/PharmacyV3Panel";
import {
  ApiProblemError,
  authApi,
  pharmacyApi,
  type PharmacyPatientLookupResult,
  type PharmacyPrescription,
} from "../lib/apiClient";
import { clearAuthMemory } from "../lib/authMemory";
import { useUrlTabState } from "../lib/navigationHistory";
import { queryKeys } from "../lib/queryKeys";
import type { SecurityChannelController } from "../lib/securityChannel";

interface PharmacyPortalPageProps {
  securityChannel: SecurityChannelController;
}

type PharmacyTab = "lookup" | "history" | "inventory" | "substitutions" | "bills";
const PHARMACY_TABS: readonly PharmacyTab[] = [
  "lookup",
  "history",
  "inventory",
  "substitutions",
  "bills",
];

export function PharmacyPortalPage({ securityChannel }: PharmacyPortalPageProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [selectedClinicId, setSelectedClinicId] = useState<string>("");
  const [activeTab, setActiveTab] = useUrlTabState<PharmacyTab>("lookup", PHARMACY_TABS);
  const [patientIdInput, setPatientIdInput] = useState("");
  const [lookupResult, setLookupResult] = useState<PharmacyPatientLookupResult | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);

  // Per-prescription dispense form state
  const [dispensingRxId, setDispensingRxId] = useState<string | null>(null);
  const [dispenseStatus, setDispenseStatus] = useState<"dispensed" | "partially_dispensed">(
    "dispensed",
  );
  const [dispensedSummary, setDispensedSummary] = useState("");
  const [batchReference, setBatchReference] = useState("");
  const [pharmacistNotes, setPharmacistNotes] = useState("");
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [actionErr, setActionErr] = useState<string | null>(null);

  const wsQuery = useQuery({
    queryKey: queryKeys.pharmacy.workspace(selectedClinicId || undefined),
    queryFn: ({ signal }) => pharmacyApi.getWorkspace(selectedClinicId || undefined, signal),
    staleTime: 20_000,
    retry: false,
  });

  const activeClinicId = selectedClinicId || wsQuery.data?.clinics[0]?.clinic_id || "";

  const lookupMutation = useMutation({
    mutationFn: () =>
      pharmacyApi.lookupPrescriptions({
        clinic_id: activeClinicId,
        namma_arogya_id: patientIdInput.trim(),
      }),
    onSuccess: (data) => {
      setLookupResult(data);
      setLookupError(null);
      setActionMsg(null);
      setActionErr(null);
      setDispensingRxId(null);
    },
    onError: (err) => {
      setLookupResult(null);
      setLookupError(
        err instanceof ApiProblemError ? err.detail : "Unable to look up prescriptions.",
      );
    },
  });

  const dispenseMutation = useMutation({
    mutationFn: (prescriptionId: string) =>
      pharmacyApi.recordDispense(prescriptionId, {
        clinic_id: activeClinicId,
        dispense_status: dispenseStatus,
        dispensed_items_summary: dispensedSummary.trim(),
        batch_reference: batchReference.trim(),
        pharmacist_notes: pharmacistNotes.trim(),
      }),
    onSuccess: (createdLog) => {
      setActionMsg(
        `Recorded ${createdLog.dispense_status.replace("_", " ")} status (audited & immutable).`,
      );
      setActionErr(null);
      setDispensingRxId(null);
      setDispensedSummary("");
      setBatchReference("");
      setPharmacistNotes("");
      // Update visible lookup result immediately and refresh workspace recent log
      setLookupResult((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          prescriptions: prev.prescriptions.map((rx) =>
            rx.id === createdLog.prescription_id
              ? { ...rx, dispense_logs: [createdLog, ...rx.dispense_logs] }
              : rx,
          ),
        };
      });
      void queryClient.invalidateQueries({ queryKey: queryKeys.pharmacy.all() });
    },
    onError: (err) => {
      setActionErr(err instanceof ApiProblemError ? err.detail : "Unable to record dispensing.");
    },
  });

  async function handleSignOut(redirectPortal = false) {
    await authApi.logout().catch(() => undefined);
    clearAuthMemory();
    queryClient.clear();
    securityChannel.broadcast("LOGOUT");
    navigate(redirectPortal ? "/login?portal=pharmacist" : "/login", { replace: true });
  }

  function handleLookupSubmit(e: FormEvent) {
    e.preventDefault();
    if (!activeClinicId || !patientIdInput.trim()) return;
    setLookupError(null);
    lookupMutation.mutate();
  }

  function openDispenseForm(rx: PharmacyPrescription) {
    setDispensingRxId(rx.id);
    setDispenseStatus("dispensed");
    setDispensedSummary(
      rx.items.length > 0
        ? `Dispensed ${rx.items.length} prescribed item(s): ${rx.items.map((i) => i.medicine_name).join(", ")}`
        : "",
    );
    setBatchReference("");
    setPharmacistNotes("");
    setActionErr(null);
    setActionMsg(null);
  }

  function handleDispenseSubmit(e: FormEvent, prescriptionId: string) {
    e.preventDefault();
    if (!activeClinicId) return;
    setActionErr(null);
    dispenseMutation.mutate(prescriptionId);
  }

  if (wsQuery.isLoading) {
    return (
      <PortalSkeleton
        themeClass="cs-pharmacy-theme"
        label="Loading Pharmacy Portal..."
      />
    );
  }

  if (wsQuery.isError) {
    const detail =
      wsQuery.error instanceof ApiProblemError
        ? wsQuery.error.detail
        : "Sign in with a facility-provisioned Pharmacist account to access this portal.";
    return (
      <main className="cs-auth-layout cs-pharmacy-theme">
        <section className="cs-card cs-auth-card">
          <span className="cs-badge">{t("pharmacy.badge")}</span>
          <h2>Pharmacist Access Required</h2>
          <p className="cs-muted">{detail}</p>
          <button type="button" className="cs-btn cs-btn-primary" onClick={() => void handleSignOut(true)}>
            Return to Sign In
          </button>
        </section>
      </main>
    );
  }

  const ws = wsQuery.data!;

  return (
    <PortalShell
      themeClass="cs-pharmacy-theme"
      badgeLabel={t("pharmacy.badge")}
      subtitle={`${ws.pharmacist.full_name}${ws.pharmacist.license_number ? ` · Lic: ${ws.pharmacist.license_number}` : ""}`}
      navLabel="Pharmacy Portal sections"
      sidebarTitle="Dispensary"
      activeId={activeTab}
      onSelect={setActiveTab}
      items={[
        { id: "lookup", label: "Verify & Dispense Prescriptions" },
        {
          id: "history",
          label: "Recent Dispense Log",
          badge: ws.recent_dispenses.length,
          accent: "orange",
        },
        { id: "inventory", label: "Inventory & Expiry" },
        { id: "substitutions", label: "Substitutions" },
        { id: "bills", label: "GST Pharmacy Bills", accent: "orange" },
      ]}
      extraActions={
        ws.clinics.length > 1 ? (
          <select
            aria-label="Select facility"
            value={activeClinicId}
            onChange={(e) => {
              setSelectedClinicId(e.target.value);
              setLookupResult(null);
            }}
          >
            {ws.clinics.map((c) => (
              <option key={c.clinic_id} value={c.clinic_id}>
                {c.clinic_name} ({c.city})
              </option>
            ))}
          </select>
        ) : undefined
      }
      onSignOut={() => void handleSignOut()}
    >
        <section className="cs-card" style={{ marginBottom: "1rem" }}>
          <div className="cs-record-header" style={{ marginBottom: 0 }}>
            <div>
              <h2 style={{ marginBottom: "0.25rem" }}>
                {ws.clinics.find((c) => c.clinic_id === activeClinicId)?.clinic_name ??
                  "Facility Pharmacy"}
              </h2>
              {(() => {
                const activeStore = ws.clinics.find((c) => c.clinic_id === activeClinicId);
                if (!activeStore?.gstin_number && !activeStore?.address_line && !activeStore?.license_number) {
                  return null;
                }
                return (
                  <p className="cs-contour-pill" style={{ margin: "0.15rem 0 0.45rem" }}>
                    {activeStore.license_number ? `DL: ${activeStore.license_number}` : ""}
                    {activeStore.gstin_number ? ` · GSTIN: ${activeStore.gstin_number}` : ""}
                    {activeStore.address_line ? ` · ${activeStore.address_line}` : ""}
                  </p>
                );
              })()}
              <p className="cs-muted" style={{ marginBottom: 0 }}>
                Privacy scope: Pharmacists can verify doctor-finalized prescriptions and record
                immutable dispensing logs. Private doctor notes, diagnoses, reports, and full
                medical history are never exposed here.
              </p>
            </div>
          </div>
        </section>

        {actionMsg && (
          <ToastBanner tone="info" message={actionMsg} onDismiss={() => setActionMsg(null)} />
        )}
        {actionErr && (
          <ToastBanner tone="error" message={actionErr} onDismiss={() => setActionErr(null)} />
        )}

        {activeTab === "lookup" && (
          <section key="pharmacy-lookup" className="cs-card cs-tab-panel">
            <h2>Look Up Finalized Prescriptions by Patient ID</h2>
            <p className="cs-muted">
              Enter the patient&apos;s Namma Arogya ID (e.g., <code>NA-XXXX-XXXX-C</code>). Every
              lookup is rate-limited and recorded in the immutable audit log.
            </p>
            <form onSubmit={handleLookupSubmit} className="cs-inline-form cs-lookup-bar">
              <input
                type="text"
                required
                placeholder="NA-XXXX-XXXX-C"
                value={patientIdInput}
                onChange={(e) => setPatientIdInput(e.target.value)}
                aria-label="Namma Arogya Patient ID"
              />
              <button
                type="submit"
                className="cs-btn cs-btn-primary"
                disabled={lookupMutation.isPending}
              >
                <ActionLabel pending={lookupMutation.isPending} idle="Verify Prescriptions" busy="Verifying..." />
              </button>
            </form>

            {lookupError && (
              <p className="cs-alert cs-alert-error" role="alert" style={{ marginTop: "0.85rem" }}>
                {lookupError}
              </p>
            )}

            {lookupResult && (
              <div style={{ marginTop: "1.25rem" }} data-testid="pharmacy-lookup-results">
                <div className="cs-record-item" style={{ marginBottom: "1rem" }}>
                  <span className="cs-badge">VERIFIED PATIENT</span>
                  <h3 style={{ margin: "0.35rem 0 0.1rem" }}>{lookupResult.patient.full_name}</h3>
                  <div className="cs-muted" style={{ fontSize: "0.86rem", marginBottom: 0 }}>
                    Patient ID: <code>{lookupResult.patient.namma_arogya_id}</code> ·{" "}
                    {lookupResult.prescriptions.length} finalized prescription(s)
                  </div>
                </div>

                {lookupResult.prescriptions.length === 0 ? (
                  <p className="cs-muted">
                    No doctor-finalized prescriptions exist for this patient yet. Draft
                    prescriptions cannot be dispensed.
                  </p>
                ) : (
                  <div className="cs-record-list">
                    {lookupResult.prescriptions.map((rx) => (
                      <article key={rx.id} className="cs-record-item">
                        <div className="cs-record-header">
                          <div>
                            <span className="cs-badge">{rx.status.toUpperCase()}</span>
                            {rx.dispense_logs.length > 0 ? (
                              <span
                                className="cs-badge cs-badge-success"
                                style={{ marginLeft: "0.4rem" }}
                              >
                                {rx.dispense_logs[0]!.dispense_status.replace("_", " ").toUpperCase()}
                              </span>
                            ) : (
                              <span
                                className="cs-badge cs-badge-warn"
                                style={{ marginLeft: "0.4rem" }}
                              >
                                {t("pharmacy.readyToDispense")}
                              </span>
                            )}
                            <div className="cs-muted" style={{ fontSize: "0.84rem", marginTop: "0.3rem" }}>
                              {rx.authoring_doctor_name} ({rx.authoring_doctor_specialty}) ·{" "}
                              {rx.authoring_clinic_name}, {rx.authoring_clinic_city} ·{" "}
                              {new Date(rx.issued_at).toLocaleDateString()}
                            </div>
                          </div>
                          {dispensingRxId !== rx.id && (
                            <button
                              type="button"
                              className="cs-btn cs-btn-primary"
                              onClick={() => openDispenseForm(rx)}
                            >
                              Record Dispensing
                            </button>
                          )}
                        </div>

                        {rx.notes && (
                          <p style={{ margin: "0.45rem 0" }}>
                            <strong>Prescription Instructions:</strong> {rx.notes}
                          </p>
                        )}

                        <div className="cs-table-wrap">
                          <table className="cs-rx-table">
                            <thead>
                              <tr>
                                <th>Medicine</th>
                                <th>Dosage</th>
                                <th>Frequency</th>
                                <th>Duration</th>
                                <th>Instructions</th>
                              </tr>
                            </thead>
                            <tbody>
                              {rx.items.map((it) => (
                                <tr key={it.id}>
                                  <td>{it.medicine_name}</td>
                                  <td>{it.dosage}</td>
                                  <td>{it.frequency}</td>
                                  <td>{it.duration}</td>
                                  <td>{it.instructions || "—"}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>

                        {rx.dispense_logs.length > 0 && (
                          <div style={{ marginTop: "0.75rem" }}>
                            <strong style={{ fontSize: "0.84rem" }}>Dispense History (Immutable)</strong>
                            <ul className="cs-member-list" style={{ marginTop: "0.35rem" }}>
                              {rx.dispense_logs.map((dl) => (
                                <li key={dl.id} className="cs-member-row">
                                  <div>
                                    <span className="cs-badge">
                                      {dl.dispense_status.replace("_", " ")}
                                    </span>{" "}
                                    <strong>{dl.clinic_name}</strong> · {dl.dispensed_by_name}
                                    {dl.batch_reference ? ` · Batch: ${dl.batch_reference}` : ""}
                                    {dl.dispensed_items_summary && (
                                      <div className="cs-muted" style={{ fontSize: "0.84rem", marginBottom: 0 }}>
                                        {dl.dispensed_items_summary}
                                      </div>
                                    )}
                                    {dl.pharmacist_notes && (
                                      <div className="cs-muted" style={{ fontSize: "0.82rem", marginBottom: 0 }}>
                                        Note: {dl.pharmacist_notes}
                                      </div>
                                    )}
                                  </div>
                                  <span className="cs-muted" style={{ fontSize: "0.8rem" }}>
                                    {new Date(dl.dispensed_at).toLocaleString()}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}

                        {dispensingRxId === rx.id && (
                          <DraftForm
                            draft="dispense" clinic={activeClinicId} context={rx.id}
                            fields={{
                              dispenseStatus: [dispenseStatus, setDispenseStatus],
                              batchReference: [batchReference, setBatchReference],
                              dispensedSummary: [dispensedSummary, setDispensedSummary],
                              pharmacistNotes: [pharmacistNotes, setPharmacistNotes],
                            }}
                            onSubmit={(e) => handleDispenseSubmit(e, rx.id)}
                            className="cs-form"
                            style={{
                              marginTop: "0.9rem",
                              paddingTop: "0.85rem",
                              borderTop: "1px solid var(--na-border)",
                            }}
                          >
                            <h4 style={{ margin: 0 }}>Record Audited Dispensing</h4>
                            <div className="cs-grid-2">
                              <label className="cs-field">
                                <span>Dispense Status</span>
                                <select
                                  value={dispenseStatus}
                                  onChange={(e) =>
                                    setDispenseStatus(
                                      e.target.value as "dispensed" | "partially_dispensed",
                                    )
                                  }
                                >
                                  <option value="dispensed">Dispensed (Complete)</option>
                                  <option value="partially_dispensed">Partially Dispensed</option>
                                </select>
                              </label>
                              <label className="cs-field">
                                <span>Batch / Lot Reference (optional)</span>
                                <input
                                  type="text"
                                  maxLength={100}
                                  placeholder="e.g., BTH-2026-09A"
                                  value={batchReference}
                                  onChange={(e) => setBatchReference(e.target.value)}
                                />
                              </label>
                            </div>
                            <label className="cs-field">
                              <span>Dispensed Items Summary</span>
                              <input
                                type="text"
                                maxLength={1000}
                                value={dispensedSummary}
                                onChange={(e) => setDispensedSummary(e.target.value)}
                              />
                            </label>
                            <label className="cs-field">
                              <span>Pharmacist Counseling Notes (optional)</span>
                              <textarea
                                rows={2}
                                maxLength={1000}
                                placeholder="e.g., Counseled on taking after meals"
                                value={pharmacistNotes}
                                onChange={(e) => setPharmacistNotes(e.target.value)}
                              />
                            </label>
                            <div className="cs-inline-form">
                              <button
                                type="submit"
                                className="cs-btn cs-btn-primary"
                                disabled={dispenseMutation.isPending}
                              >
                                {dispenseMutation.isPending
                                  ? "Saving..."
                                  : "Confirm & Record Dispensing"}
                              </button>
                              <button
                                type="button"
                                className="cs-btn cs-btn-secondary"
                                onClick={() => setDispensingRxId(null)}
                              >
                                Cancel
                              </button>
                            </div>
                          </DraftForm>
                        )}
                      </article>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>
        )}

        {activeTab === "history" && (
          <section key="pharmacy-history" className="cs-card cs-tab-panel">
            <h2>Recent Audited Dispensing Log</h2>
            <p className="cs-muted">
              Append-only pharmacy dispensing records for your assigned facility.
            </p>
            {ws.recent_dispenses.length === 0 ? (
              <EmptyState
                title="No prescriptions dispensed yet"
                description="Audited dispense records for your assigned facility will appear here once recorded."
              />
            ) : (
              <ul className="cs-member-list">
                {ws.recent_dispenses.map((dl) => (
                  <li key={dl.id} className="cs-member-row">
                    <div>
                      <span className="cs-badge">{dl.dispense_status.replace("_", " ")}</span>{" "}
                      <strong>{dl.patient_name}</strong>{" "}
                      <code>{dl.patient_namma_arogya_id}</code>
                      <div className="cs-muted" style={{ fontSize: "0.84rem", marginBottom: 0 }}>
                        {dl.clinic_name} · Dispensed by {dl.dispensed_by_name}
                        {dl.batch_reference ? ` · Batch: ${dl.batch_reference}` : ""}
                      </div>
                      {dl.dispensed_items_summary && (
                        <div style={{ fontSize: "0.86rem", marginTop: "0.2rem" }}>
                          {dl.dispensed_items_summary}
                        </div>
                      )}
                    </div>
                    <span className="cs-muted" style={{ fontSize: "0.82rem" }}>
                      {new Date(dl.dispensed_at).toLocaleString()}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        {(activeTab === "inventory" ||
          activeTab === "substitutions" ||
          activeTab === "bills") && (
          <PharmacyV3Panel
            clinicId={activeClinicId}
            section={activeTab}
            defaultPatientId={lookupResult?.patient.namma_arogya_id ?? ""}
          />
        )}
    </PortalShell>
  );
}
