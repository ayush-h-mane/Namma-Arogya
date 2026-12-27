import { DraftForm } from "../components/DraftForm";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { EmptyState } from "../components/EmptyState";
import { PortalShell } from "../components/PortalShell";
import { PortalSkeleton } from "../components/PortalSkeleton";
import { SelectionBar } from "../components/SelectionBar";
import { ToastBanner } from "../components/ToastBanner";
import {
  ApiProblemError,
  authApi,
  labApi,
  type AllowedReportMime,
  type LabDiagnosticOrder,
  type LabOrderStatus,
} from "../lib/apiClient";
import { clearAuthMemory } from "../lib/authMemory";
import { queryKeys } from "../lib/queryKeys";
import type { SecurityChannelController } from "../lib/securityChannel";
import { useDebounce } from "../lib/useDebounce";

interface LabPortalPageProps {
  securityChannel: SecurityChannelController;
}

type OrderStatusFilter = "all" | "ordered" | "sample_collected" | "completed" | "cancelled";

function statusBadgeClass(status: LabOrderStatus): string {
  if (status === "completed") return "cs-badge cs-badge-success";
  if (status === "cancelled") return "cs-badge cs-badge-warn";
  return "cs-badge";
}

function formatStatusLabel(status: LabOrderStatus): string {
  if (status === "sample_collected") return "Sample Collected";
  return status.charAt(0).toUpperCase() + status.slice(1);
}

export function LabPortalPage({ securityChannel }: LabPortalPageProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [selectedClinicId, setSelectedClinicId] = useState<string>("");
  const [statusFilter, setStatusFilter] = useState<OrderStatusFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const debouncedSearchQuery = useDebounce(searchQuery, 250);

  // Inline 2-phase S3 upload & confirm form state
  const [uploadingOrderId, setUploadingOrderId] = useState<string | null>(null);
  const [reportTitle, setReportTitle] = useState("");
  const [reportFile, setReportFile] = useState<File | null>(null);
  const [techNotes, setTechNotes] = useState("");

  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [actionErr, setActionErr] = useState<string | null>(null);

  const wsQuery = useQuery({
    queryKey: queryKeys.lab.workspace(selectedClinicId || undefined),
    queryFn: ({ signal }) => labApi.getWorkspace(selectedClinicId || undefined, signal),
    staleTime: 15_000,
    retry: false,
  });

  const activeClinicId = selectedClinicId || wsQuery.data?.clinics[0]?.clinic_id || "";

  const statusMutation = useMutation({
    mutationFn: (params: {
      orderId: string;
      status: "sample_collected" | "cancelled";
      notes: string;
    }) =>
      labApi.updateOrderStatus(params.orderId, {
        status: params.status,
        technician_notes: params.notes,
      }),
    onSuccess: (updated) => {
      setActionErr(null);
      setActionMsg(`Order "${updated.test_name}" updated to ${formatStatusLabel(updated.status)}.`);
      void queryClient.invalidateQueries({ queryKey: queryKeys.lab.all() });
    },
    onError: (err) => {
      setActionMsg(null);
      setActionErr(err instanceof ApiProblemError ? err.detail : "Unable to update test order.");
    },
  });

  const uploadMutation = useMutation({
    mutationFn: async (orderId: string) => {
      if (!reportFile) {
        throw new Error("Choose a PDF, JPEG, PNG, or WebP report file.");
      }
      const mime = reportFile.type as AllowedReportMime;
      if (
        mime !== "application/pdf" &&
        mime !== "image/jpeg" &&
        mime !== "image/png" &&
        mime !== "image/webp"
      ) {
        throw new Error("Unsupported file type. Upload a PDF, JPEG, PNG, or WebP file.");
      }
      const init = await labApi.initiateReportUpload(orderId, {
        title: reportTitle.trim(),
        filename: reportFile.name,
        content_type: mime,
        size_bytes: reportFile.size,
      });
      const putRes = await fetch(init.upload_url, {
        method: "PUT",
        headers: { "Content-Type": init.required_content_type },
        body: reportFile,
      });
      if (!putRes.ok) {
        throw new Error(`Upload to private S3 vault failed (HTTP ${putRes.status}).`);
      }
      return labApi.confirmReportUpload(orderId, init.report_id, techNotes.trim());
    },
    onSuccess: (outcome) => {
      setActionErr(null);
      setActionMsg(
        `Verified report "${outcome.report.title}" uploaded cleanly and linked to doctor/patient records.`,
      );
      setUploadingOrderId(null);
      setReportTitle("");
      setReportFile(null);
      setTechNotes("");
      void queryClient.invalidateQueries({ queryKey: queryKeys.lab.all() });
    },
    onError: (err) => {
      setActionMsg(null);
      setActionErr(
        err instanceof ApiProblemError
          ? err.detail
          : err instanceof Error
            ? err.message
            : "Unable to upload report.",
      );
    },
  });

  async function handleSignOut(redirectPortal = false) {
    await authApi.logout().catch(() => undefined);
    clearAuthMemory();
    queryClient.clear();
    securityChannel.broadcast("LOGOUT");
    navigate(redirectPortal ? "/login?portal=lab_technician" : "/login", { replace: true });
  }

  function openUploadForm(order: LabDiagnosticOrder) {
    setUploadingOrderId(order.id);
    setReportTitle(order.test_name);
    setReportFile(null);
    setTechNotes(order.technician_notes || "");
    setActionErr(null);
    setActionMsg(null);
  }

  function handleUploadSubmit(e: FormEvent, orderId: string) {
    e.preventDefault();
    setActionErr(null);
    uploadMutation.mutate(orderId);
  }

  if (wsQuery.isLoading) {
    return (
      <PortalSkeleton
        themeClass="cs-lab-theme"
        label="Loading Lab Portal..."
      />
    );
  }

  if (wsQuery.isError) {
    const detail =
      wsQuery.error instanceof ApiProblemError
        ? wsQuery.error.detail
        : "Sign in with a facility-provisioned Lab Technician account to access this portal.";
    return (
      <main className="cs-auth-layout cs-lab-theme">
        <section className="cs-card cs-auth-card">
          <span className="cs-badge">{t("lab.badge")}</span>
          <h2>Lab Technician Access Required</h2>
          <p className="cs-muted">{detail}</p>
          <button
            type="button"
            className="cs-btn cs-btn-primary"
            onClick={() => void handleSignOut(true)}
          >
            Return to Sign In
          </button>
        </section>
      </main>
    );
  }

  const ws = wsQuery.data!;
  const orders = ws.orders;
  const orderedCount = orders.filter((o) => o.status === "ordered").length;
  const collectedCount = orders.filter((o) => o.status === "sample_collected").length;
  const completedCount = orders.filter((o) => o.status === "completed").length;
  const cancelledCount = orders.filter((o) => o.status === "cancelled").length;

  const filteredOrders = orders.filter((order) => {
    if (statusFilter !== "all" && order.status !== statusFilter) return false;
    const q = debouncedSearchQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      order.test_name.toLowerCase().includes(q) ||
      order.patient_name.toLowerCase().includes(q) ||
      order.patient_namma_arogya_id.toLowerCase().includes(q) ||
      order.ordered_by_doctor_name.toLowerCase().includes(q)
    );
  });

  const activeClinicName =
    ws.clinics.find((c) => c.clinic_id === activeClinicId)?.clinic_name ?? "Facility Diagnostics Lab";

  return (
    <PortalShell
      themeClass="cs-lab-theme"
      badgeLabel={t("lab.badge")}
      subtitle={`${ws.technician.full_name}${ws.technician.license_number ? ` · Lic: ${ws.technician.license_number}` : ""}`}
      navLabel="Lab Portal Sections"
      sidebarTitle="Diagnostics Lab"
      activeId={statusFilter}
      onSelect={setStatusFilter}
      items={[
        { id: "all", label: "All Lab Orders", badge: orders.length },
        { id: "ordered", label: "New Orders", badge: orderedCount, accent: "orange" },
        { id: "sample_collected", label: "Sample Collected", badge: collectedCount },
        { id: "completed", label: "Completed & Verified", badge: completedCount },
        { id: "cancelled", label: "Cancelled", badge: cancelledCount },
      ]}
      extraActions={
        ws.clinics.length > 1 ? (
          <select
            aria-label="Select facility"
            value={activeClinicId}
            onChange={(e) => {
              setSelectedClinicId(e.target.value);
              setUploadingOrderId(null);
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
          <div className="cs-record-header" style={{ marginBottom: "0.75rem" }}>
            <div>
              <h2 style={{ marginBottom: "0.25rem" }}>{activeClinicName}</h2>
              {(() => {
                const activeLab = ws.clinics.find((c) => c.clinic_id === activeClinicId);
                if (!activeLab?.license_number && !activeLab?.address_line && !activeLab?.is_external_facility) {
                  return null;
                }
                return (
                  <p className="cs-contour-pill" style={{ margin: "0.15rem 0 0.45rem" }}>
                    {activeLab.is_external_facility ? "External Lab" : "Diagnostic Center"}
                    {activeLab.license_number ? ` · Lic: ${activeLab.license_number}` : ""}
                    {activeLab.address_line ? ` · ${activeLab.address_line}` : ""}
                  </p>
                );
              })()}
              <p className="cs-muted" style={{ marginBottom: 0 }}>
                Privacy scope: Lab technicians process clinic-ordered diagnostic tests and upload
                magic-byte verified reports to private S3. Private doctor notes, prescriptions,
                vitals, and contact PII are never exposed here.
              </p>
            </div>
          </div>

          <div className="cs-kpi-grid" role="group" aria-label="Diagnostic order counts">
            <button
              type="button"
              className={`cs-kpi-card ${statusFilter === "ordered" ? "cs-kpi-card-active" : ""}`}
              onClick={() => setStatusFilter(statusFilter === "ordered" ? "all" : "ordered")}
            >
              <span className="cs-kpi-value">{orderedCount}</span>
              <span className="cs-kpi-label">New Orders</span>
            </button>
            <button
              type="button"
              className={`cs-kpi-card ${statusFilter === "sample_collected" ? "cs-kpi-card-active" : ""}`}
              onClick={() =>
                setStatusFilter(statusFilter === "sample_collected" ? "all" : "sample_collected")
              }
            >
              <span className="cs-kpi-value">{collectedCount}</span>
              <span className="cs-kpi-label">Sample Collected</span>
            </button>
            <button
              type="button"
              className={`cs-kpi-card ${statusFilter === "completed" ? "cs-kpi-card-active" : ""}`}
              onClick={() => setStatusFilter(statusFilter === "completed" ? "all" : "completed")}
            >
              <span className="cs-kpi-value">{completedCount}</span>
              <span className="cs-kpi-label">Completed &amp; Verified</span>
            </button>
            <button
              type="button"
              className={`cs-kpi-card ${statusFilter === "cancelled" ? "cs-kpi-card-active" : ""}`}
              onClick={() => setStatusFilter(statusFilter === "cancelled" ? "all" : "cancelled")}
            >
              <span className="cs-kpi-value">{cancelledCount}</span>
              <span className="cs-kpi-label">Cancelled</span>
            </button>
          </div>
        </section>

        {actionMsg && (
          <ToastBanner tone="info" message={actionMsg} onDismiss={() => setActionMsg(null)} />
        )}
        {actionErr && (
          <ToastBanner tone="error" message={actionErr} onDismiss={() => setActionErr(null)} />
        )}

        <section className="cs-card cs-tab-panel">
          <h2>Clinic Diagnostic Order Queue ({filteredOrders.length})</h2>
          <p className="cs-muted">
            Collect samples cleanly and upload verified PDF, JPEG, PNG, or WebP reports directly into
            the ordering doctor&apos;s encounter record.
          </p>

          <div className="cs-filter-bar">
            <SelectionBar
              variant="green"
              ariaLabel="Filter lab orders by status"
              value={statusFilter}
              onChange={setStatusFilter}
              options={[
                { id: "all", label: "All", badge: orders.length },
                { id: "ordered", label: "Ordered", badge: orderedCount },
                { id: "sample_collected", label: "Sample Collected", badge: collectedCount },
                { id: "completed", label: "Completed", badge: completedCount },
                { id: "cancelled", label: "Cancelled", badge: cancelledCount },
              ]}
            />
            <input
              type="search"
              className="cs-search-input"
              aria-label="Search orders by test, patient, or doctor"
              placeholder="Search test, patient NA-ID, or doctor..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>

          {filteredOrders.length === 0 ? (
            <EmptyState
              title="No diagnostic orders matching filter"
              description="Orders created by doctors inside this clinic will appear here for sample collection and report upload."
            />
          ) : (
            <div className="cs-record-list" data-testid="lab-orders-list">
              {filteredOrders.map((order) => (
                <article key={order.id} className="cs-record-item">
                  <div className="cs-record-header">
                    <div>
                      <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap" }}>
                        <span className={statusBadgeClass(order.status)}>
                          {formatStatusLabel(order.status)}
                        </span>
                        <span
                          className={`cs-badge ${order.priority === "urgent" ? "cs-badge-warn" : ""}`}
                        >
                          {order.priority.toUpperCase()} · {order.order_category.replace("_", " ")}
                        </span>
                      </div>
                      <h3 style={{ margin: "0.45rem 0 0.15rem" }}>{order.test_name}</h3>
                      <div className="cs-muted" style={{ fontSize: "0.85rem", marginBottom: 0 }}>
                        Patient: <strong>{order.patient_name}</strong>{" "}
                        <code>{order.patient_namma_arogya_id}</code> · Ordered by{" "}
                        {order.ordered_by_doctor_name} ·{" "}
                        {new Date(order.created_at).toLocaleString()}
                      </div>
                      {order.specimen_or_instructions && (
                        <div style={{ fontSize: "0.86rem", marginTop: "0.25rem" }}>
                          <strong>Instructions:</strong> {order.specimen_or_instructions}
                        </div>
                      )}
                      {order.technician_notes && (
                        <div className="cs-muted" style={{ fontSize: "0.84rem", marginTop: "0.2rem" }}>
                          Tech note: {order.technician_notes}
                        </div>
                      )}
                    </div>

                    <div className="cs-action-row">
                      {order.status === "ordered" && (
                        <button
                          type="button"
                          className="cs-btn cs-btn-secondary"
                          disabled={statusMutation.isPending}
                          onClick={() =>
                            statusMutation.mutate({
                              orderId: order.id,
                              status: "sample_collected",
                              notes: "Sample collected at diagnostic desk",
                            })
                          }
                        >
                          Mark Sample Collected
                        </button>
                      )}
                      {(order.status === "ordered" || order.status === "sample_collected") &&
                        uploadingOrderId !== order.id && (
                          <>
                            <button
                              type="button"
                              className="cs-btn cs-btn-primary"
                              onClick={() => openUploadForm(order)}
                            >
                              Upload &amp; Verify Report
                            </button>
                            <button
                              type="button"
                              className="cs-btn cs-btn-quiet"
                              disabled={statusMutation.isPending}
                              onClick={() =>
                                statusMutation.mutate({
                                  orderId: order.id,
                                  status: "cancelled",
                                  notes: "Cancelled at diagnostic desk",
                                })
                              }
                            >
                              Cancel
                            </button>
                          </>
                        )}
                    </div>
                  </div>

                  {uploadingOrderId === order.id && (
                    <DraftForm
                      draft="lab-report" clinic={activeClinicId} context={order.id}
                      fields={{
                        reportTitle: [reportTitle, setReportTitle],
                        techNotes: [techNotes, setTechNotes],
                      }}
                      onSubmit={(e) => handleUploadSubmit(e, order.id)}
                      className="cs-form"
                      style={{
                        marginTop: "0.9rem",
                        paddingTop: "0.85rem",
                        borderTop: "1px solid var(--na-border)",
                      }}
                    >
                      <h4 style={{ margin: 0 }}>Upload &amp; Verify Diagnostic Report</h4>
                      <p className="cs-muted" style={{ marginBottom: 0 }}>
                        Uploads straight to private S3 and verifies real file magic bytes + SHA-256
                        before marking this order completed.
                      </p>
                      <div className="cs-grid-2">
                        <label className="cs-field">
                          <span>Report Title</span>
                          <input
                            type="text"
                            required
                            minLength={2}
                            maxLength={160}
                            value={reportTitle}
                            onChange={(e) => setReportTitle(e.target.value)}
                          />
                        </label>
                        <label className="cs-field">
                          <span>File (PDF, JPEG, PNG, WebP — max 10 MB)</span>
                          <input
                            type="file"
                            required
                            accept="application/pdf,image/jpeg,image/png,image/webp"
                            onChange={(e) => setReportFile(e.target.files?.[0] ?? null)}
                          />
                        </label>
                      </div>
                      <label className="cs-field">
                        <span>Technician Processing Notes (optional)</span>
                        <input
                          type="text"
                          maxLength={1000}
                          placeholder="e.g., Fasting serum sample verified and uploaded"
                          value={techNotes}
                          onChange={(e) => setTechNotes(e.target.value)}
                        />
                      </label>
                      <div className="cs-inline-form">
                        <button
                          type="submit"
                          className="cs-btn cs-btn-primary"
                          disabled={uploadMutation.isPending}
                        >
                          {uploadMutation.isPending
                            ? "Uploading & Verifying..."
                            : "Upload, Verify & Complete Order"}
                        </button>
                        <button
                          type="button"
                          className="cs-btn cs-btn-secondary"
                          onClick={() => setUploadingOrderId(null)}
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
        </section>
    </PortalShell>
  );
}
