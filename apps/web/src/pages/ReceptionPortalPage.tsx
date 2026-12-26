import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { EmptyState } from "../components/EmptyState";
import { PortalHeader } from "../components/PortalHeader";
import { PortalSkeleton } from "../components/PortalSkeleton";
import { ToastBanner } from "../components/ToastBanner";
import {
  ApiProblemError,
  authApi,
  receptionApi,
  type ReceptionAppointmentStatus,
  type ReceptionPatientLookupResult,
  type ReceptionQueueAppointment,
} from "../lib/apiClient";
import { clearAuthMemory } from "../lib/authMemory";
import { queryKeys } from "../lib/queryKeys";
import type { SecurityChannelController } from "../lib/securityChannel";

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

export function ReceptionPortalPage({ securityChannel }: ReceptionPortalPageProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [selectedClinicId, setSelectedClinicId] = useState<string>("");
  const [activeTab, setActiveTab] = useState<"queue" | "desk">("queue");
  const [statusFilter, setStatusFilter] = useState<QueueStatusFilter>("all");
  const [doctorFilter, setDoctorFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState("");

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

  const wsQuery = useQuery({
    queryKey: queryKeys.reception.workspace(selectedClinicId || undefined),
    queryFn: ({ signal }) => receptionApi.getWorkspace(selectedClinicId || undefined, signal),
    staleTime: 15_000,
    retry: false,
  });

  const activeClinicId = selectedClinicId || wsQuery.data?.clinics[0]?.clinic_id || "";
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
    onSuccess: (updated) => {
      setActionErr(null);
      setActionMsg(
        `Checked in ${updated.patient_name} — assigned queue token ${updated.queue_token ?? "Q-001"}.`,
      );
      void queryClient.invalidateQueries({ queryKey: queryKeys.reception.all() });
    },
    onError: (err) => {
      setActionMsg(null);
      setActionErr(err instanceof ApiProblemError ? err.detail : "Unable to check in patient.");
    },
  });

  const statusMutation = useMutation({
    mutationFn: (params: { appointmentId: string; status: "cancelled" | "no_show" }) =>
      receptionApi.updateAppointmentStatus(params.appointmentId, { status: params.status }),
    onSuccess: (updated) => {
      setActionErr(null);
      setActionMsg(
        `Marked ${updated.patient_name}'s visit as ${formatStatusLabel(updated.status)}.`,
      );
      void queryClient.invalidateQueries({ queryKey: queryKeys.reception.all() });
    },
    onError: (err) => {
      setActionMsg(null);
      setActionErr(
        err instanceof ApiProblemError ? err.detail : "Unable to update appointment status.",
      );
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
    const q = searchQuery.trim().toLowerCase();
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
    <div className="cs-shell cs-reception-theme">
      <PortalHeader
        badgeLabel={t("reception.badge")}
        subtitle={`${ws.receptionist.full_name}${ws.receptionist.license_number ? ` · ID: ${ws.receptionist.license_number}` : ""}`}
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
      />

      <main className="cs-main">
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

        <nav className="cs-tabs" aria-label="Reception Portal sections">
          <button
            type="button"
            className={`cs-tab-btn ${activeTab === "queue" ? "cs-tab-btn-active" : ""}`}
            onClick={() => setActiveTab("queue")}
          >
            Live Clinic Queue &amp; Check-In ({queue.length})
          </button>
          <button
            type="button"
            className={`cs-tab-btn ${activeTab === "desk" ? "cs-tab-btn-active" : ""}`}
            onClick={() => setActiveTab("desk")}
          >
            + Walk-In &amp; Front-Desk Booking
          </button>
        </nav>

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
              <div className="cs-filter-chips" role="group" aria-label="Filter queue by status">
                {(
                  [
                    ["all", `All (${queue.length})`],
                    ["checked_in", `Checked In (${checkedInCount})`],
                    ["scheduled", `Scheduled (${scheduledCount})`],
                    ["completed", `Completed (${completedCount})`],
                    ["inactive", `Cancelled / No-Show (${inactiveCount})`],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    className={`cs-chip ${statusFilter === key ? "cs-chip-active" : ""}`}
                    onClick={() => setStatusFilter(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>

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
                            disabled={checkInMutation.isPending}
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
                              disabled={statusMutation.isPending}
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
                              disabled={statusMutation.isPending}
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
                {lookupMutation.isPending ? "Checking ID..." : "Verify Patient ID"}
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
              <form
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
              </form>
            )}
          </section>
        )}
      </main>
    </div>
  );
}
