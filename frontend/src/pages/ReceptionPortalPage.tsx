import { DraftForm } from "../components/DraftForm";
import { LoadError } from "../components/LoadError";
import { InlineSkeleton } from "../components/InlineSkeleton";
import { ActionLabel } from "../components/ActionLabel";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { EmptyState } from "../components/EmptyState";
import { PaginationControls } from "../components/PaginationControls";
import { PortalShell } from "../components/PortalShell";
import { PortalSkeleton } from "../components/PortalSkeleton";
import { SelectionBar } from "../components/SelectionBar";
import { ToastBanner } from "../components/ToastBanner";
import {
  ApiProblemError,
  authApi,
  receptionApi,
  type BillItemCategory,
  type BillPaymentMethod,
  type ReceptionAppointmentStatus,
  type ReceptionPatientLookupResult,
  type ReceptionQueueAppointment,
} from "../lib/apiClient";
import { clearAuthMemory } from "../lib/authMemory";
import { useUrlTabState } from "../lib/navigationHistory";
import { printBillingReceiptSheet } from "../lib/printDocuments";
import { queryKeys } from "../lib/queryKeys";
import type { SecurityChannelController } from "../lib/securityChannel";
import { useDebounce } from "../lib/useDebounce";

interface ReceptionPortalPageProps {
  securityChannel: SecurityChannelController;
}

type QueueStatusFilter = "all" | "checked_in" | "scheduled" | "completed" | "inactive";

function formatLocalDateTimeInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function getStatusBadgeClass(status: ReceptionAppointmentStatus): string {
  if (status === "checked_in" || status === "completed") return "cs-badge cs-badge-success";
  if (status === "cancelled" || status === "no_show") return "cs-badge cs-badge-warn";
  return "cs-badge";
}

function formatStatusLabel(status: ReceptionAppointmentStatus): string {
  if (status === "checked_in") return "Checked In";
  if (status === "no_show") return "No-Show";
  return status.charAt(0).toUpperCase() + status.slice(1);
}

type ReceptionTab = "queue" | "desk" | "billing";
const RECEPTION_TABS: readonly ReceptionTab[] = ["queue", "desk", "billing"];

export function ReceptionPortalPage({ securityChannel }: ReceptionPortalPageProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [selectedClinicId, setSelectedClinicId] = useState<string>("");
  const [activeTab, setActiveTab] = useUrlTabState<ReceptionTab>("queue", RECEPTION_TABS);
  const [statusFilter, setStatusFilter] = useState<QueueStatusFilter>("all");
  const [doctorFilter, setDoctorFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const debouncedSearchQuery = useDebounce(searchQuery, 250);
  const [billsPage, setBillsPage] = useState(1);

  // Front-desk Patient ID lookup & walk-in booking form state
  const [patientIdInput, setPatientIdInput] = useState("");
  const [lookupResult, setLookupResult] = useState<ReceptionPatientLookupResult | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [selectedDoctorId, setSelectedDoctorId] = useState<string>("");
  const [visitType, setVisitType] = useState<
    "consultation" | "follow_up" | "dental_procedure" | "review"
  >("consultation");
  const [startLocal, setStartLocal] = useState(() => formatLocalDateTimeInput(new Date()));
  const [durationMinutes, setDurationMinutes] = useState<number>(30);
  const [deskNotes, setDeskNotes] = useState("");
  const [checkInImmediately, setCheckInImmediately] = useState(true);

  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [actionErr, setActionErr] = useState<string | null>(null);

  // Module 6: Clinic billing form & payment/void state
  const [billPatientId, setBillPatientId] = useState("");
  const [billItems, setBillItems] = useState<
    Array<{
      description: string;
      category: BillItemCategory;
      quantity: number;
      unitPriceRupees: string;
      gstRateBps: number;
    }>
  >([
    {
      description: "Outpatient Consultation",
      category: "consultation",
      quantity: 1,
      unitPriceRupees: "500",
      gstRateBps: 0,
    },
  ]);
  const [billDiscountRupees, setBillDiscountRupees] = useState("0");
  const [billNotes, setBillNotes] = useState("");
  const [billMarkPaid, setBillMarkPaid] = useState(true);
  const [billPayMethod, setBillPayMethod] = useState<BillPaymentMethod>("upi");
  const [billPayRef, setBillPayRef] = useState("");
  const [payingBillId, setPayingBillId] = useState<string | null>(null);
  const [settleMethod, setSettleMethod] = useState<BillPaymentMethod>("upi");
  const [settleRef, setSettleRef] = useState("");
  const [voidingBillId, setVoidingBillId] = useState<string | null>(null);
  const [voidReason, setVoidReason] = useState("");

  const wsQuery = useQuery({
    queryKey: queryKeys.reception.workspace(selectedClinicId || undefined),
    queryFn: ({ signal }) => receptionApi.getWorkspace(selectedClinicId || undefined, signal),
    staleTime: 15_000,
    retry: false,
  });

  const activeClinicId = selectedClinicId || wsQuery.data?.clinics[0]?.clinic_id || "";

  const billsQuery = useQuery({
    queryKey: queryKeys.reception.bills(activeClinicId || undefined),
    queryFn: ({ signal }) => receptionApi.listBills(activeClinicId || undefined, signal),
    enabled: Boolean(wsQuery.data && activeTab === "billing"),
    staleTime: 15_000,
    retry: false,
  });
  const clinicDoctors = (wsQuery.data?.doctors ?? []).filter(
    (d) => !activeClinicId || d.clinic_id === activeClinicId,
  );
  const effectiveDoctorId = selectedDoctorId || clinicDoctors[0]?.doctor_user_id || "";

  const lookupMutation = useMutation({
    mutationFn: () =>
      receptionApi.lookupPatient({
        clinic_id: activeClinicId,
        namma_arogya_id: patientIdInput.trim(),
      }),
    onSuccess: (patient) => {
      setLookupResult(patient);
      setLookupError(null);
      setActionErr(null);
    },
    onError: (err) => {
      setLookupResult(null);
      setLookupError(err instanceof ApiProblemError ? err.detail : "Unable to look up patient.");
    },
  });

  const bookMutation = useMutation({
    mutationFn: () => {
      const start = new Date(startLocal);
      const end = new Date(start.getTime() + durationMinutes * 60_000);
      return receptionApi.bookAppointment({
        clinic_id: activeClinicId,
        namma_arogya_id: (lookupResult?.namma_arogya_id ?? patientIdInput).trim(),
        doctor_user_id: effectiveDoctorId,
        scheduled_start_at: start.toISOString(),
        scheduled_end_at: end.toISOString(),
        visit_type: visitType,
        notes: deskNotes.trim(),
        check_in_immediately: checkInImmediately,
      });
    },
    onSuccess: (created) => {
      setActionErr(null);
      setActionMsg(
        created.queue_token
          ? `Walk-in checked in for ${created.patient_name} — Token ${created.queue_token} assigned.`
          : `Appointment scheduled for ${created.patient_name} with ${created.doctor_name}.`,
      );
      setDeskNotes("");
      setActiveTab("queue");
      setStatusFilter("all");
      void queryClient.invalidateQueries({ queryKey: queryKeys.reception.all() });
    },
    onError: (err) => {
      setActionMsg(null);
      setActionErr(err instanceof ApiProblemError ? err.detail : "Unable to book appointment.");
    },
  });

  const checkInMutation = useMutation({
    mutationFn: (appointmentId: string) => receptionApi.checkInAppointment(appointmentId),
    onMutate: async (appointmentId) => {
      const wsKey = queryKeys.reception.workspace(selectedClinicId || undefined);
      await queryClient.cancelQueries({ queryKey: wsKey });
      const previous = queryClient.getQueryData<{ queue?: Array<{ id: string; status: string }> }>(wsKey);
      if (previous?.queue) {
        queryClient.setQueryData(wsKey, {
          ...previous,
          queue: previous.queue.map((appt) =>
            appt.id === appointmentId ? { ...appt, status: "checked_in" } : appt,
          ),
        });
      }
      return { previous, wsKey };
    },
    onSuccess: (updated) => {
      setActionErr(null);
      setActionMsg(
        `Checked in ${updated.patient_name} — assigned queue token ${updated.queue_token ?? "Q-001"}.`,
      );
      void queryClient.invalidateQueries({ queryKey: queryKeys.reception.all() });
    },
    onError: (err, _appointmentId, context) => {
      if (context?.previous && context.wsKey) {
        queryClient.setQueryData(context.wsKey, context.previous);
      }
      setActionMsg(null);
      setActionErr(err instanceof ApiProblemError ? err.detail : "Unable to check in patient.");
    },
  });

  const statusMutation = useMutation({
    mutationFn: (params: { appointmentId: string; status: "cancelled" | "no_show" }) =>
      receptionApi.updateAppointmentStatus(params.appointmentId, { status: params.status }),
    onMutate: async (params) => {
      const wsKey = queryKeys.reception.workspace(selectedClinicId || undefined);
      await queryClient.cancelQueries({ queryKey: wsKey });
      const previous = queryClient.getQueryData<{ queue?: Array<{ id: string; status: string }> }>(wsKey);
      if (previous?.queue) {
        queryClient.setQueryData(wsKey, {
          ...previous,
          queue: previous.queue.map((appt) =>
            appt.id === params.appointmentId ? { ...appt, status: params.status } : appt,
          ),
        });
      }
      return { previous, wsKey };
    },
    onSuccess: (updated) => {
      setActionErr(null);
      setActionMsg(
        `Marked ${updated.patient_name}'s visit as ${formatStatusLabel(updated.status)}.`,
      );
      void queryClient.invalidateQueries({ queryKey: queryKeys.reception.all() });
    },
    onError: (err, _params, context) => {
      if (context?.previous && context.wsKey) {
        queryClient.setQueryData(context.wsKey, context.previous);
      }
      setActionMsg(null);
      setActionErr(
        err instanceof ApiProblemError ? err.detail : "Unable to update appointment status.",
      );
    },
  });

  const createBillMutation = useMutation({
    mutationFn: () =>
      receptionApi.createBill({
        clinic_id: activeClinicId,
        namma_arogya_id: billPatientId.trim(),
        items: billItems.map((it) => ({
          description: it.description.trim(),
          category: it.category,
          quantity: Math.max(1, Math.round(it.quantity)),
          unit_price_paise: Math.max(0, Math.round(Number(it.unitPriceRupees || "0") * 100)),
          gst_rate_bps: it.gstRateBps,
        })),
        discount_paise: Math.max(0, Math.round(Number(billDiscountRupees || "0") * 100)),
        mark_paid_immediately: billMarkPaid,
        payment_method: billMarkPaid ? billPayMethod : null,
        payment_reference: billPayRef.trim(),
        notes: billNotes.trim(),
      }),
    onSuccess: (created) => {
      setActionErr(null);
      setActionMsg(
        `Issued receipt ${created.bill_number} for ₹${(created.total_paise / 100).toFixed(2)} (${created.payment_status.toUpperCase()}).`,
      );
      setBillPayRef("");
      setBillNotes("");
      void queryClient.invalidateQueries({ queryKey: queryKeys.reception.bills() });
    },
    onError: (err) => {
      setActionMsg(null);
      setActionErr(err instanceof ApiProblemError ? err.detail : "Unable to issue clinic bill.");
    },
  });

  const payBillMutation = useMutation({
    mutationFn: (billId: string) =>
      receptionApi.recordBillPayment(billId, {
        payment_method: settleMethod,
        payment_reference: settleRef.trim(),
      }),
    onSuccess: (paid) => {
      setActionErr(null);
      setActionMsg(`Payment recorded for ${paid.bill_number} via ${paid.payment_method?.toUpperCase()}.`);
      setPayingBillId(null);
      setSettleRef("");
      void queryClient.invalidateQueries({ queryKey: queryKeys.reception.bills() });
    },
    onError: (err) => {
      setActionMsg(null);
      setActionErr(err instanceof ApiProblemError ? err.detail : "Unable to record payment.");
    },
  });

  const voidBillMutation = useMutation({
    mutationFn: (billId: string) => receptionApi.voidBill(billId, voidReason.trim()),
    onSuccess: (voided) => {
      setActionErr(null);
      setActionMsg(`Bill ${voided.bill_number} voided and locked immutably.`);
      setVoidingBillId(null);
      setVoidReason("");
      void queryClient.invalidateQueries({ queryKey: queryKeys.reception.bills() });
    },
    onError: (err) => {
      setActionMsg(null);
      setActionErr(err instanceof ApiProblemError ? err.detail : "Unable to void bill.");
    },
  });

  async function handleSignOut(redirectPortal = false) {
    await authApi.logout().catch(() => undefined);
    clearAuthMemory();
    queryClient.clear();
    securityChannel.broadcast("LOGOUT");
    navigate(redirectPortal ? "/login?portal=receptionist" : "/login", { replace: true });
  }

  function handleLookupSubmit(e: FormEvent) {
    e.preventDefault();
    if (!activeClinicId || !patientIdInput.trim()) return;
    setLookupError(null);
    lookupMutation.mutate();
  }

  function handleBookSubmit(e: FormEvent) {
    e.preventDefault();
    if (!activeClinicId || !effectiveDoctorId) return;
    setActionErr(null);
    bookMutation.mutate();
  }

  if (wsQuery.isLoading) {
    return (
      <PortalSkeleton
        themeClass="cs-reception-theme"
        label="Loading Reception Portal..."
      />
    );
  }

  if (wsQuery.isError) {
    const detail =
      wsQuery.error instanceof ApiProblemError
        ? wsQuery.error.detail
        : "Sign in with a facility-provisioned Receptionist account to access this portal.";
    return (
      <main className="cs-auth-layout cs-reception-theme">
        <section className="cs-card cs-auth-card">
          <span className="cs-badge">{t("reception.badge")}</span>
          <h2>Receptionist Access Required</h2>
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
  const queue = ws.queue;

  const checkedInCount = queue.filter((a) => a.status === "checked_in").length;
  const scheduledCount = queue.filter((a) => a.status === "scheduled").length;
  const completedCount = queue.filter((a) => a.status === "completed").length;
  const inactiveCount = queue.filter(
    (a) => a.status === "cancelled" || a.status === "no_show",
  ).length;

  const filteredQueue: ReceptionQueueAppointment[] = queue.filter((appt) => {
    if (statusFilter === "checked_in" && appt.status !== "checked_in") return false;
    if (statusFilter === "scheduled" && appt.status !== "scheduled") return false;
    if (statusFilter === "completed" && appt.status !== "completed") return false;
    if (statusFilter === "inactive" && appt.status !== "cancelled" && appt.status !== "no_show") {
      return false;
    }
    if (doctorFilter !== "all" && appt.doctor_user_id !== doctorFilter) return false;
    const q = debouncedSearchQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      appt.patient_name.toLowerCase().includes(q) ||
      appt.patient_namma_arogya_id.toLowerCase().includes(q) ||
      (appt.queue_token ?? "").toLowerCase().includes(q) ||
      appt.doctor_name.toLowerCase().includes(q)
    );
  });

  const activeClinicName =
    ws.clinics.find((c) => c.clinic_id === activeClinicId)?.clinic_name ?? "Clinic Front Desk";

  return (
    <PortalShell
      themeClass="cs-reception-theme"
      badgeLabel={t("reception.badge")}
      subtitle={`${ws.receptionist.full_name}${ws.receptionist.license_number ? ` · ID: ${ws.receptionist.license_number}` : ""}`}
      navLabel="Reception Portal sections"
      sidebarTitle="Front Desk"
      activeId={activeTab}
      onSelect={setActiveTab}
      items={[
        {
          id: "queue",
          label: "Live Clinic Queue & Check-In",
          badge: queue.length,
        },
        {
          id: "desk",
          label: "+ Walk-In & Front-Desk Booking",
          accent: "orange",
        },
        { id: "billing", label: "Billing & Receipts", accent: "orange" },
      ]}
      extraActions={
        ws.clinics.length > 1 ? (
          <select
            aria-label="Select facility"
            value={activeClinicId}
            onChange={(e) => {
              setSelectedClinicId(e.target.value);
              setSelectedDoctorId("");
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
          <div className="cs-record-header" style={{ marginBottom: "0.75rem" }}>
            <div>
              <h2 style={{ marginBottom: "0.25rem" }}>{activeClinicName}</h2>
              <p className="cs-muted" style={{ marginBottom: 0 }}>
                Privacy scope: Receptionists manage patient check-ins, daily queue tokens, and
                appointment slots. Diagnoses, clinical notes, prescriptions, vitals, and contact
                PII are never exposed here.
              </p>
            </div>
          </div>

          <div className="cs-kpi-grid" role="group" aria-label="Queue summary counts">
            <button
              type="button"
              className={`cs-kpi-card ${statusFilter === "checked_in" ? "cs-kpi-card-active" : ""}`}
              onClick={() => {
                setActiveTab("queue");
                setStatusFilter(statusFilter === "checked_in" ? "all" : "checked_in");
              }}
            >
              <span className="cs-kpi-value">{checkedInCount}</span>
              <span className="cs-kpi-label">Waiting / Checked In</span>
            </button>
            <button
              type="button"
              className={`cs-kpi-card ${statusFilter === "scheduled" ? "cs-kpi-card-active" : ""}`}
              onClick={() => {
                setActiveTab("queue");
                setStatusFilter(statusFilter === "scheduled" ? "all" : "scheduled");
              }}
            >
              <span className="cs-kpi-value">{scheduledCount}</span>
              <span className="cs-kpi-label">Scheduled Arrivals</span>
            </button>
            <button
              type="button"
              className={`cs-kpi-card ${statusFilter === "completed" ? "cs-kpi-card-active" : ""}`}
              onClick={() => {
                setActiveTab("queue");
                setStatusFilter(statusFilter === "completed" ? "all" : "completed");
              }}
            >
              <span className="cs-kpi-value">{completedCount}</span>
              <span className="cs-kpi-label">Completed Visits</span>
            </button>
            <button
              type="button"
              className={`cs-kpi-card ${statusFilter === "inactive" ? "cs-kpi-card-active" : ""}`}
              onClick={() => {
                setActiveTab("queue");
                setStatusFilter(statusFilter === "inactive" ? "all" : "inactive");
              }}
            >
              <span className="cs-kpi-value">{inactiveCount}</span>
              <span className="cs-kpi-label">Cancelled / No-Show</span>
            </button>
          </div>
        </section>

        {actionMsg && (
          <ToastBanner tone="info" message={actionMsg} onDismiss={() => setActionMsg(null)} />
        )}
        {actionErr && (
          <ToastBanner tone="error" message={actionErr} onDismiss={() => setActionErr(null)} />
        )}

        {activeTab === "queue" && (
          <section key="reception-queue" className="cs-card cs-tab-panel">
            <h2>Clinic Appointment &amp; Check-In Queue</h2>
            <p className="cs-muted">
              Check in arriving patients to issue an ordered daily queue token (<code>Q-001</code>
              ), or mark missed visits cleanly.
            </p>

            <div className="cs-filter-bar">
              <SelectionBar
                variant="orange"
                ariaLabel="Filter queue by status"
                value={statusFilter}
                onChange={setStatusFilter}
                options={[
                  { id: "all", label: "All", badge: queue.length },
                  { id: "checked_in", label: "Checked In", badge: checkedInCount },
                  { id: "scheduled", label: "Scheduled", badge: scheduledCount },
                  { id: "completed", label: "Completed", badge: completedCount },
                  { id: "inactive", label: "Cancelled / No-Show", badge: inactiveCount },
                ]}
              />

              <div className="cs-inline-form">
                <select
                  aria-label="Filter by doctor"
                  value={doctorFilter}
                  onChange={(e) => setDoctorFilter(e.target.value)}
                >
                  <option value="all">All doctors ({clinicDoctors.length})</option>
                  {clinicDoctors.map((doc) => (
                    <option key={doc.doctor_user_id} value={doc.doctor_user_id}>
                      {doc.full_name} ({doc.specialty})
                    </option>
                  ))}
                </select>
                <input
                  type="search"
                  className="cs-search-input"
                  aria-label="Search queue by patient name, Patient ID, or token"
                  placeholder="Search name, NA-ID, or Q-001..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
              </div>
            </div>

            {filteredQueue.length === 0 ? (
              <EmptyState
                title="No matching appointments in queue"
                description="Scheduled patient bookings and front-desk walk-in check-ins will appear here."
                action={
                  <button
                    type="button"
                    className="cs-btn cs-btn-secondary"
                    onClick={() => setActiveTab("desk")}
                  >
                    Register Walk-In or Book Slot
                  </button>
                }
              />
            ) : (
              <div className="cs-record-list" data-testid="reception-queue-list">
                {filteredQueue.map((appt) => (
                  <article key={appt.id} className="cs-record-item">
                    <div className="cs-record-header">
                      <div>
                        <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap" }}>
                          {appt.queue_token && (
                            <span className="cs-badge" data-testid="queue-token-badge">
                              Token {appt.queue_token}
                            </span>
                          )}
                          <span className={getStatusBadgeClass(appt.status)}>
                            {formatStatusLabel(appt.status)}
                          </span>
                          <span className="cs-contour-pill">
                            {appt.visit_type.replace("_", " ")} ·{" "}
                            {appt.booked_by_role === "patient"
                              ? "Patient-booked"
                              : appt.booked_by_role === "receptionist"
                                ? "Desk-booked"
                                : "Doctor-booked"}
                          </span>
                        </div>
                        <h3 style={{ margin: "0.45rem 0 0.15rem" }}>
                          {appt.patient_name}{" "}
                          <span className="cs-contour-pill">{appt.patient_namma_arogya_id}</span>
                        </h3>
                        <div className="cs-muted" style={{ fontSize: "0.85rem", marginBottom: 0 }}>
                          {appt.doctor_name} ({appt.doctor_specialty}) · Slot:{" "}
                          {new Date(appt.scheduled_start_at).toLocaleString()}
                          {appt.checked_in_at
                            ? ` · Checked in ${new Date(appt.checked_in_at).toLocaleTimeString()}`
                            : ""}
                          {appt.notes ? ` · Note: ${appt.notes}` : ""}
                          {appt.cancellation_reason ? ` · Reason: ${appt.cancellation_reason}` : ""}
                        </div>
                      </div>

                      <div className="cs-action-row">
                        {appt.status === "scheduled" && (
                          <button
                            type="button"
                            className="cs-btn cs-btn-primary"
                            disabled={checkInMutation.isPending || statusMutation.isPending}
                            onClick={() => checkInMutation.mutate(appt.id)}
                          >
                            Check In
                          </button>
                        )}
                        {(appt.status === "scheduled" || appt.status === "checked_in") && (
                          <>
                            <button
                              type="button"
                              className="cs-btn cs-btn-secondary"
                              disabled={checkInMutation.isPending || statusMutation.isPending}
                              onClick={() =>
                                statusMutation.mutate({
                                  appointmentId: appt.id,
                                  status: "no_show",
                                })
                              }
                            >
                              Mark No-Show
                            </button>
                            <button
                              type="button"
                              className="cs-btn cs-btn-quiet"
                              disabled={checkInMutation.isPending || statusMutation.isPending}
                              onClick={() =>
                                statusMutation.mutate({
                                  appointmentId: appt.id,
                                  status: "cancelled",
                                })
                              }
                            >
                              Cancel
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>
        )}

        {activeTab === "desk" && (
          <section key="reception-desk" className="cs-card cs-tab-panel">
            <h2>Front-Desk Patient Lookup &amp; Walk-In Booking</h2>
            <p className="cs-muted">
              Verify a patient by their Namma Arogya Patient ID (<code>NA-XXXX-XXXX-C</code>),
              then schedule an appointment or immediately check them in for a doctor queue token.
            </p>

            <form onSubmit={handleLookupSubmit} className="cs-inline-form cs-lookup-bar">
              <input
                type="text"
                required
                placeholder="NA-XXXX-XXXX-C"
                aria-label="Namma Arogya Patient ID"
                value={patientIdInput}
                onChange={(e) => setPatientIdInput(e.target.value)}
              />
              <button
                type="submit"
                className="cs-btn cs-btn-secondary"
                disabled={lookupMutation.isPending}
              >
                <ActionLabel pending={lookupMutation.isPending} idle="Verify Patient ID" busy="Checking ID..." />
              </button>
            </form>

            {lookupError && (
              <p className="cs-alert cs-alert-error" role="alert" style={{ marginTop: "0.85rem" }}>
                {lookupError}
              </p>
            )}

            {lookupResult && (
              <div
                className="cs-record-item"
                style={{ marginTop: "1rem" }}
                data-testid="reception-patient-verified"
              >
                <span className="cs-badge cs-badge-success">VERIFIED DESK IDENTITY</span>
                <h3 style={{ margin: "0.35rem 0 0.1rem" }}>{lookupResult.full_name}</h3>
                <div className="cs-muted" style={{ fontSize: "0.85rem", marginBottom: 0 }}>
                  Patient ID: <code>{lookupResult.namma_arogya_id}</code> · Preferred Language:{" "}
                  {lookupResult.preferred_locale === "kn" ? "ಕನ್ನಡ (kn)" : "English (en)"}
                </div>
              </div>
            )}

            {clinicDoctors.length === 0 ? (
              <p className="cs-alert cs-alert-subtle" style={{ marginTop: "1rem" }}>
                No active verified doctors are assigned to this clinic yet. Ask your Facility Owner
                to onboard a doctor first.
              </p>
            ) : (
              <DraftForm
                draft="booking" clinic={activeClinicId}
                fields={{
                  patientIdInput: [patientIdInput, setPatientIdInput],
                  visitType: [visitType, setVisitType],
                  startLocal: [startLocal, setStartLocal],
                  durationMinutes: [durationMinutes, setDurationMinutes],
                  deskNotes: [deskNotes, setDeskNotes],
                  selectedDoctorId: [selectedDoctorId, setSelectedDoctorId],
                }}
                onSubmit={handleBookSubmit}
                className="cs-form"
                style={{ marginTop: "1.15rem" }}
              >
                <div className="cs-grid-2">
                  <label className="cs-field">
                    <span>Patient ID (NA-XXXX-XXXX-C)</span>
                    <input
                      type="text"
                      required
                      placeholder="NA-XXXX-XXXX-C"
                      value={patientIdInput}
                      onChange={(e) => setPatientIdInput(e.target.value)}
                    />
                  </label>

                  <label className="cs-field">
                    <span>Assigned Doctor</span>
                    <select
                      required
                      value={effectiveDoctorId}
                      onChange={(e) => setSelectedDoctorId(e.target.value)}
                    >
                      {clinicDoctors.map((doc) => (
                        <option key={doc.doctor_user_id} value={doc.doctor_user_id}>
                          {doc.full_name} ({doc.specialty})
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className="cs-grid-2">
                  <label className="cs-field">
                    <span>Visit Type</span>
                    <select
                      value={visitType}
                      onChange={(e) =>
                        setVisitType(
                          e.target.value as
                            | "consultation"
                            | "follow_up"
                            | "dental_procedure"
                            | "review",
                        )
                      }
                    >
                      <option value="consultation">Consultation</option>
                      <option value="follow_up">Follow-Up</option>
                      <option value="dental_procedure">Dental Procedure</option>
                      <option value="review">Report / Medication Review</option>
                    </select>
                  </label>

                  <label className="cs-field">
                    <span>Slot Start Time</span>
                    <input
                      type="datetime-local"
                      required
                      value={startLocal}
                      onChange={(e) => setStartLocal(e.target.value)}
                    />
                  </label>

                  <label className="cs-field">
                    <span>Duration</span>
                    <select
                      value={durationMinutes}
                      onChange={(e) => setDurationMinutes(Number(e.target.value))}
                    >
                      <option value={15}>15 minutes</option>
                      <option value={30}>30 minutes</option>
                      <option value={45}>45 minutes</option>
                      <option value={60}>60 minutes</option>
                    </select>
                  </label>

                  <label className="cs-field">
                    <span>Front-Desk Note (optional)</span>
                    <input
                      type="text"
                      maxLength={500}
                      placeholder="e.g., Walk-in check-in, prefers Kannada"
                      value={deskNotes}
                      onChange={(e) => setDeskNotes(e.target.value)}
                    />
                  </label>
                </div>

                <label className="cs-checkbox">
                  <input
                    type="checkbox"
                    checked={checkInImmediately}
                    onChange={(e) => setCheckInImmediately(e.target.checked)}
                  />
                  <span>
                    Check in patient immediately and issue a clinic queue token (for walk-in
                    arrivals)
                  </span>
                </label>

                <button
                  type="submit"
                  className="cs-btn cs-btn-primary"
                  disabled={bookMutation.isPending}
                >
                  {bookMutation.isPending
                    ? "Booking..."
                    : checkInImmediately
                      ? "Confirm Walk-In & Issue Queue Token"
                      : "Schedule Appointment"}
                </button>
              </DraftForm>
            )}
          </section>
        )}

        {activeTab === "billing" && (
          <section key="reception-billing" className="cs-card cs-tab-panel" data-testid="reception-billing-section">
            <h2>Itemized Clinic Billing &amp; GST-Ready Receipts</h2>
            <p className="cs-muted">
              Issue itemized non-PHI invoices in INR, record cash/UPI/card settlements, and print
              receipts. Patients also receive read-only receipt copies in their Patient Portal.
            </p>

            {billsQuery.data && (
              <div className="cs-kpi-grid" style={{ marginBottom: "1.15rem" }}>
                <div className="cs-kpi-card">
                  <span className="cs-kpi-value">
                    ₹{(billsQuery.data.summary.collected_paise / 100).toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                  </span>
                  <span className="cs-kpi-label">Collected ({billsQuery.data.summary.paid_count} paid)</span>
                </div>
                <div className="cs-kpi-card">
                  <span className="cs-kpi-value">
                    ₹{(billsQuery.data.summary.unpaid_paise / 100).toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                  </span>
                  <span className="cs-kpi-label">Pending Dues ({billsQuery.data.summary.unpaid_count} unpaid)</span>
                </div>
                <div className="cs-kpi-card">
                  <span className="cs-kpi-value">{billsQuery.data.summary.total_bills}</span>
                  <span className="cs-kpi-label">Total Bills Issued</span>
                </div>
              </div>
            )}

            <DraftForm
              draft="bill" clinic={activeClinicId}
              fields={{
                billPatientId: [billPatientId, setBillPatientId],
                billDiscountRupees: [billDiscountRupees, setBillDiscountRupees],
                billPayMethod: [billPayMethod, setBillPayMethod],
                billPayRef: [billPayRef, setBillPayRef],
                billNotes: [billNotes, setBillNotes],
                billItems: [billItems, setBillItems],
              }}
              className="cs-form"
              style={{ marginBottom: "1.35rem", paddingBottom: "1rem", borderBottom: "1px solid var(--na-border)" }}
              onSubmit={(e) => {
                e.preventDefault();
                createBillMutation.mutate();
              }}
            >
              <h3>Create New Invoice / Receipt</h3>
              <div className="cs-grid-2">
                <label className="cs-field">
                  <span>Patient ID (NA-XXXX-XXXX-C)</span>
                  <input
                    required
                    placeholder="NA-XXXX-XXXX-C"
                    value={billPatientId}
                    onChange={(e) => setBillPatientId(e.target.value)}
                  />
                </label>
                <label className="cs-field">
                  <span>Discount (₹)</span>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={billDiscountRupees}
                    onChange={(e) => setBillDiscountRupees(e.target.value)}
                  />
                </label>
              </div>

              {billItems.map((item, idx) => (
                <div key={idx} className="cs-record-item" style={{ padding: "0.75rem" }}>
                  <div className="cs-grid-2">
                    <label className="cs-field">
                      <span>Service Description</span>
                      <input
                        required
                        minLength={2}
                        maxLength={160}
                        value={item.description}
                        onChange={(e) =>
                          setBillItems((prev) =>
                            prev.map((row, i) => (i === idx ? { ...row, description: e.target.value } : row)),
                          )
                        }
                      />
                    </label>
                    <label className="cs-field">
                      <span>Category</span>
                      <select
                        value={item.category}
                        onChange={(e) =>
                          setBillItems((prev) =>
                            prev.map((row, i) =>
                              i === idx ? { ...row, category: e.target.value as BillItemCategory } : row,
                            ),
                          )
                        }
                      >
                        <option value="consultation">Consultation</option>
                        <option value="procedure">Procedure</option>
                        <option value="lab">Lab / Diagnostics</option>
                        <option value="pharmacy">Pharmacy</option>
                        <option value="other">Other</option>
                      </select>
                    </label>
                    <label className="cs-field">
                      <span>Qty &times; Unit Price (₹)</span>
                      <div className="cs-inline-form">
                        <input
                          type="number"
                          min={1}
                          max={1000}
                          required
                          style={{ width: 80 }}
                          value={item.quantity}
                          onChange={(e) =>
                            setBillItems((prev) =>
                              prev.map((row, i) =>
                                i === idx ? { ...row, quantity: Number(e.target.value) || 1 } : row,
                              ),
                            )
                          }
                        />
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          required
                          value={item.unitPriceRupees}
                          onChange={(e) =>
                            setBillItems((prev) =>
                              prev.map((row, i) =>
                                i === idx ? { ...row, unitPriceRupees: e.target.value } : row,
                              ),
                            )
                          }
                        />
                      </div>
                    </label>
                    <label className="cs-field">
                      <span>GST Rate</span>
                      <div className="cs-inline-form">
                        <select
                          value={item.gstRateBps}
                          onChange={(e) =>
                            setBillItems((prev) =>
                              prev.map((row, i) =>
                                i === idx ? { ...row, gstRateBps: Number(e.target.value) } : row,
                              ),
                            )
                          }
                        >
                          <option value={0}>0% (Exempt healthcare)</option>
                          <option value={500}>5% GST</option>
                          <option value={1200}>12% GST</option>
                          <option value={1800}>18% GST</option>
                        </select>
                        {billItems.length > 1 && (
                          <button
                            type="button"
                            className="cs-btn cs-btn-quiet"
                            onClick={() =>
                              setBillItems((prev) => prev.filter((_, i) => i !== idx))
                            }
                          >
                            Remove
                          </button>
                        )}
                      </div>
                    </label>
                  </div>
                </div>
              ))}

              <div className="cs-inline-form">
                <button
                  type="button"
                  className="cs-btn cs-btn-secondary"
                  onClick={() =>
                    setBillItems((prev) => [
                      ...prev,
                      {
                        description: "Diagnostic Panel",
                        category: "lab",
                        quantity: 1,
                        unitPriceRupees: "350",
                        gstRateBps: 1800,
                      },
                    ])
                  }
                >
                  + Add Line Item
                </button>
              </div>

              <label className="cs-checkbox">
                <input
                  type="checkbox"
                  checked={billMarkPaid}
                  onChange={(e) => setBillMarkPaid(e.target.checked)}
                />
                <span>Record payment immediately upon issuing receipt</span>
              </label>

              {billMarkPaid && (
                <div className="cs-grid-2">
                  <label className="cs-field">
                    <span>Payment Method</span>
                    <select
                      value={billPayMethod}
                      onChange={(e) => setBillPayMethod(e.target.value as BillPaymentMethod)}
                    >
                      <option value="upi">UPI</option>
                      <option value="cash">Cash</option>
                      <option value="card">Card</option>
                      <option value="bank_transfer">Bank Transfer</option>
                      <option value="insurance">Insurance</option>
                    </select>
                  </label>
                  <label className="cs-field">
                    <span>Transaction / Receipt Ref (optional)</span>
                    <input
                      maxLength={80}
                      placeholder="e.g., UPI-20261226-4412"
                      value={billPayRef}
                      onChange={(e) => setBillPayRef(e.target.value)}
                    />
                  </label>
                </div>
              )}

              <label className="cs-field">
                <span>Desk Note (optional)</span>
                <input
                  maxLength={300}
                  value={billNotes}
                  onChange={(e) => setBillNotes(e.target.value)}
                />
              </label>

              <button
                type="submit"
                className="cs-btn cs-btn-primary"
                disabled={createBillMutation.isPending}
              >
                <ActionLabel pending={createBillMutation.isPending} idle="Issue Clinic Invoice / Receipt" busy="Issuing Bill..." />
              </button>
            </DraftForm>

            <h3>Facility Bills{billsQuery.data && ` (${billsQuery.data.bills.length})`}</h3>
            {billsQuery.isLoading ? (
              <InlineSkeleton label="Loading facility bills..." />
            ) : billsQuery.isError && !billsQuery.data ? (
              <LoadError retry={() => void billsQuery.refetch()} />
            ) : !billsQuery.data || billsQuery.data.bills.length === 0 ? (
              <EmptyState
                title="No bills issued yet"
                description="Itemized invoices and GST-ready receipts created at the desk will appear here."
              />
            ) : (
              <>
                <div className="cs-record-list">
                  {billsQuery.data.bills
                    .slice((billsPage - 1) * 10, billsPage * 10)
                    .map((bill) => (
                  <article key={bill.id} className="cs-record-item">
                    <div className="cs-record-header">
                      <div>
                        <span
                          className={`cs-badge ${
                            bill.payment_status === "paid"
                              ? "cs-badge-success"
                              : bill.payment_status === "void"
                                ? "cs-badge-warn"
                                : ""
                          }`}
                        >
                          {bill.payment_status.toUpperCase()}
                        </span>{" "}
                        <span className="cs-contour-pill">{bill.bill_number}</span>
                        <h4 style={{ margin: "0.35rem 0 0.1rem" }}>
                          {bill.patient_name} · ₹{(bill.total_paise / 100).toFixed(2)}
                        </h4>
                        <div className="cs-muted" style={{ fontSize: "0.84rem", marginBottom: 0 }}>
                          {bill.patient_namma_arogya_id} · {bill.items.length} item(s) · GST ₹
                          {(bill.tax_paise / 100).toFixed(2)} ·{" "}
                          {new Date(bill.created_at).toLocaleString()}
                          {bill.void_reason ? ` · Voided: ${bill.void_reason}` : ""}
                        </div>
                      </div>
                      <div className="cs-action-row">
                        <button
                          type="button"
                          className="cs-btn cs-btn-secondary"
                          onClick={() => printBillingReceiptSheet(bill)}
                        >
                          Print Receipt
                        </button>
                        {bill.payment_status === "unpaid" && (
                          <button
                            type="button"
                            className="cs-btn cs-btn-primary"
                            onClick={() => {
                              setPayingBillId(bill.id);
                              setVoidingBillId(null);
                            }}
                          >
                            Mark Paid
                          </button>
                        )}
                        {bill.payment_status !== "void" && (
                          <button
                            type="button"
                            className="cs-btn cs-btn-quiet"
                            onClick={() => {
                              setVoidingBillId(bill.id);
                              setPayingBillId(null);
                            }}
                          >
                            Void
                          </button>
                        )}
                      </div>
                    </div>

                    {payingBillId === bill.id && (
                      <DraftForm
                        draft="payment" clinic={activeClinicId} context={bill.id}
                        fields={{
                          settleMethod: [settleMethod, setSettleMethod],
                          settleRef: [settleRef, setSettleRef],
                        }}
                        className="cs-form"
                        style={{ marginTop: "0.75rem", paddingTop: "0.75rem", borderTop: "1px solid var(--na-border)" }}
                        onSubmit={(e) => {
                          e.preventDefault();
                          payBillMutation.mutate(bill.id);
                        }}
                      >
                        <div className="cs-grid-2">
                          <label className="cs-field">
                            <span>Payment Method</span>
                            <select
                              value={settleMethod}
                              onChange={(e) => setSettleMethod(e.target.value as BillPaymentMethod)}
                            >
                              <option value="upi">UPI</option>
                              <option value="cash">Cash</option>
                              <option value="card">Card</option>
                              <option value="bank_transfer">Bank Transfer</option>
                              <option value="insurance">Insurance</option>
                            </select>
                          </label>
                          <label className="cs-field">
                            <span>Reference (optional)</span>
                            <input
                              maxLength={80}
                              value={settleRef}
                              onChange={(e) => setSettleRef(e.target.value)}
                            />
                          </label>
                        </div>
                        <div className="cs-inline-form">
                          <button type="submit" className="cs-btn cs-btn-primary" disabled={payBillMutation.isPending}>
                            Confirm Settlement
                          </button>
                          <button type="button" className="cs-btn cs-btn-secondary" onClick={() => setPayingBillId(null)}>
                            Cancel
                          </button>
                        </div>
                      </DraftForm>
                    )}

                    {voidingBillId === bill.id && (
                      <DraftForm
                        draft="void" clinic={activeClinicId} context={bill.id}
                        fields={{
                          voidReason: [voidReason, setVoidReason],
                        }}
                        className="cs-form"
                        style={{ marginTop: "0.75rem", paddingTop: "0.75rem", borderTop: "1px solid var(--na-border)" }}
                        onSubmit={(e) => {
                          e.preventDefault();
                          voidBillMutation.mutate(bill.id);
                        }}
                      >
                        <label className="cs-field">
                          <span>Mandatory Void Reason (min 5 chars)</span>
                          <input
                            required
                            minLength={5}
                            maxLength={240}
                            value={voidReason}
                            onChange={(e) => setVoidReason(e.target.value)}
                          />
                        </label>
                        <div className="cs-inline-form">
                          <button type="submit" className="cs-btn cs-btn-danger" disabled={voidBillMutation.isPending}>
                            Confirm Void
                          </button>
                          <button type="button" className="cs-btn cs-btn-secondary" onClick={() => setVoidingBillId(null)}>
                            Cancel
                          </button>
                        </div>
                      </DraftForm>
                    )}
                  </article>
                  ))}
                </div>
                <PaginationControls
                  page={billsPage}
                  pageSize={10}
                  total={billsQuery.data.bills.length}
                  onPageChange={setBillsPage}
                  label="bills"
                />
              </>
            )}
          </section>
        )}
    </PortalShell>
  );
}
