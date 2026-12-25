import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { ApiProblemError, authApi, nurseApi } from "../lib/apiClient";
import { clearAuthMemory } from "../lib/authMemory";
import { switchAppLocale, type SupportedLocale } from "../lib/i18n";
import { queryKeys } from "../lib/queryKeys";
import type { SecurityChannelController } from "../lib/securityChannel";

interface NursePortalPageProps {
  securityChannel: SecurityChannelController;
}

type NurseTab = "tasks" | "vitals";

export function NursePortalPage({ securityChannel }: NursePortalPageProps) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [selectedClinicId, setSelectedClinicId] = useState<string>("");
  const [activeTab, setActiveTab] = useState<NurseTab>("tasks");
  const [feedback, setFeedback] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Vitals form state
  const [patientIdInput, setPatientIdInput] = useState("");
  const [linkedTaskId, setLinkedTaskId] = useState<string | null>(null);
  const [bpSys, setBpSys] = useState("");
  const [bpDia, setBpDia] = useState("");
  const [pulse, setPulse] = useState("");
  const [tempC, setTempC] = useState("");
  const [spo2, setSpo2] = useState("");
  const [weightKg, setWeightKg] = useState("");
  const [obsNote, setObsNote] = useState("");

  // Task completion inline note
  const [completingTaskId, setCompletingTaskId] = useState<string | null>(null);
  const [completionNote, setCompletionNote] = useState("");

  const workspaceQuery = useQuery({
    queryKey: queryKeys.nurse.workspace(selectedClinicId || undefined),
    queryFn: ({ signal }) => nurseApi.getWorkspace(selectedClinicId || undefined, signal),
    retry: false,
  });

  useEffect(() => {
    const first = workspaceQuery.data?.clinics[0];
    if (first && !selectedClinicId) {
      setSelectedClinicId(first.clinic_id);
    }
  }, [workspaceQuery.data, selectedClinicId]);

  const refreshWorkspace = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.nurse.all() });
  };

  const updateTaskMutation = useMutation({
    mutationFn: (payload: {
      taskId: string;
      status: "in_progress" | "completed" | "cancelled";
      notes: string;
    }) =>
      nurseApi.updateTaskStatus(payload.taskId, {
        status: payload.status,
        completion_notes: payload.notes,
      }),
    onSuccess: (updated) => {
      setActionError(null);
      setFeedback(`Care task "${updated.title}" marked ${updated.status.replace("_", " ")}.`);
      setCompletingTaskId(null);
      setCompletionNote("");
      refreshWorkspace();
    },
    onError: (err) => {
      setFeedback(null);
      setActionError(err instanceof ApiProblemError ? err.detail : "Unable to update task.");
    },
  });

  const recordVitalsMutation = useMutation({
    mutationFn: () => {
      const targetClinic = selectedClinicId || workspaceQuery.data?.clinics[0]?.clinic_id;
      if (!targetClinic) throw new Error("No active clinic assignment.");
      return nurseApi.recordVitals({
        clinic_id: targetClinic,
        namma_arogya_id: patientIdInput.trim(),
        task_id: linkedTaskId,
        bp_systolic: bpSys.trim() ? Number(bpSys) : null,
        bp_diastolic: bpDia.trim() ? Number(bpDia) : null,
        pulse_bpm: pulse.trim() ? Number(pulse) : null,
        temperature_c: tempC.trim() ? Number(tempC) : null,
        spo2_percent: spo2.trim() ? Number(spo2) : null,
        weight_kg: weightKg.trim() ? Number(weightKg) : null,
        observation_note: obsNote.trim(),
      });
    },
    onSuccess: (obs) => {
      setActionError(null);
      setFeedback(
        `Vitals & care observation recorded immutably for ${obs.patient_name} (${obs.patient_namma_arogya_id}).`,
      );
      setPatientIdInput("");
      setLinkedTaskId(null);
      setBpSys("");
      setBpDia("");
      setPulse("");
      setTempC("");
      setSpo2("");
      setWeightKg("");
      setObsNote("");
      refreshWorkspace();
    },
    onError: (err) => {
      setFeedback(null);
      setActionError(
        err instanceof ApiProblemError
          ? err.detail
          : err instanceof Error
            ? err.message
            : "Unable to record vitals.",
      );
    },
  });

  async function handleLogout(allDevices: boolean) {
    try {
      if (allDevices) {
        await authApi.logoutAll();
        securityChannel.broadcast("LOGOUT_ALL");
      } else {
        await authApi.logout();
        securityChannel.broadcast("LOGOUT");
      }
    } catch {
      // Always clear local RAM cache
    } finally {
      clearAuthMemory();
      queryClient.clear();
      navigate("/login", { replace: true });
    }
  }

  const wsError = workspaceQuery.error instanceof ApiProblemError ? workspaceQuery.error : null;

  return (
    <div className="cs-shell cs-nurse-theme">
      <header className="cs-topbar">
        <div className="cs-topbar-brand">
          <strong>{t("app.name")}</strong>
          <span className="cs-badge">Nurse Portal</span>
          <span className="cs-contour-pill">/nurse</span>
        </div>
        <div className="cs-topbar-actions">
          <select
            aria-label={t("app.languageLabel")}
            value={i18n.language}
            onChange={(e) => void switchAppLocale(e.target.value as SupportedLocale)}
          >
            <option value="en">English</option>
            <option value="kn">ಕನ್ನಡ</option>
          </select>
          <button
            type="button"
            className="cs-btn cs-btn-secondary"
            onClick={() => void handleLogout(false)}
          >
            {t("auth.signOut")}
          </button>
          <button
            type="button"
            className="cs-btn cs-btn-danger"
            onClick={() => void handleLogout(true)}
          >
            {t("auth.signOutAll")}
          </button>
        </div>
      </header>

      <main className="cs-main">
        {workspaceQuery.isLoading ? (
          <section className="cs-card">
            <p className="cs-muted">Loading nursing station &amp; assigned tasks...</p>
          </section>
        ) : wsError ? (
          <section className="cs-card" role="alert" data-testid="nurse-portal-denied">
            <h2>Verified Clinic Nurse Account Required</h2>
            <p className="cs-alert cs-alert-error">{wsError.detail}</p>
            <div className="cs-topbar-actions" style={{ marginTop: "1rem" }}>
              <button
                type="button"
                className="cs-btn cs-btn-primary"
                onClick={() => void handleLogout(false)}
              >
                {t("auth.signOut")}
              </button>
            </div>
          </section>
        ) : workspaceQuery.data ? (
          <>
            <section className="cs-card cs-patient-id-card" data-testid="nurse-station-header">
              <div className="cs-section-header">
                <div>
                  <span className="cs-eyebrow">
                    Nursing Station · Clinic-Scoped Vitals &amp; Care Tasks
                  </span>
                  <h1>{workspaceQuery.data.nurse.full_name}</h1>
                  <p className="cs-muted" style={{ marginBottom: 0 }}>
                    {workspaceQuery.data.nurse.license_number
                      ? `Nursing Registration: ${workspaceQuery.data.nurse.license_number}`
                      : "Verified Clinic Nurse"}{" "}
                    · Doctor diagnoses &amp; private notes remain strictly separated.
                  </p>
                </div>
                {workspaceQuery.data.clinics.length > 0 && (
                  <label className="cs-lang-picker">
                    <span>Assigned Clinic</span>
                    <select
                      value={selectedClinicId || workspaceQuery.data.clinics[0]?.clinic_id || ""}
                      onChange={(e) => setSelectedClinicId(e.target.value)}
                    >
                      {workspaceQuery.data.clinics.map((c) => (
                        <option key={c.clinic_id} value={c.clinic_id}>
                          {c.clinic_name} ({c.city})
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
            </section>

            {feedback && <p className="cs-alert cs-alert-info">{feedback}</p>}
            {actionError && (
              <p className="cs-alert cs-alert-error" role="alert">
                {actionError}
              </p>
            )}

            <nav className="cs-tabs" aria-label="Nurse Portal Sections">
              <button
                type="button"
                className={`cs-tab-btn ${activeTab === "tasks" ? "cs-tab-btn-active" : ""}`}
                onClick={() => setActiveTab("tasks")}
              >
                Assigned Care Tasks ({workspaceQuery.data.tasks.length})
              </button>
              <button
                type="button"
                className={`cs-tab-btn ${activeTab === "vitals" ? "cs-tab-btn-active" : ""}`}
                onClick={() => setActiveTab("vitals")}
              >
                Record Vitals &amp; Observations ({workspaceQuery.data.recent_vitals.length})
              </button>
            </nav>

            {activeTab === "tasks" && (
              <section className="cs-card" data-testid="nurse-task-queue">
                <h2>Doctor-Assigned Care Task Queue</h2>
                {workspaceQuery.data.tasks.length === 0 ? (
                  <p className="cs-muted">No care tasks assigned for this clinic yet.</p>
                ) : (
                  <div className="cs-record-list">
                    {workspaceQuery.data.tasks.map((task) => (
                      <article key={task.id} className="cs-record-item">
                        <div className="cs-record-header">
                          <div>
                            <span
                              className={`cs-badge ${task.priority === "urgent" ? "cs-badge-warn" : ""}`}
                            >
                              {task.priority.toUpperCase()} · {task.task_type.replace("_", " ")} ·{" "}
                              {task.status.replace("_", " ")}
                            </span>
                            <h3 style={{ margin: "0.35rem 0 0.15rem" }}>{task.title}</h3>
                            <div className="cs-muted" style={{ fontSize: "0.85rem" }}>
                              Patient: <strong>{task.patient_name}</strong>{" "}
                              <span className="cs-contour-pill">
                                {task.patient_namma_arogya_id}
                              </span>{" "}
                              · Assigned by {task.assigned_by_doctor_name}
                            </div>
                          </div>
                          {(task.status === "pending" || task.status === "in_progress") && (
                            <div className="cs-action-row">
                              <button
                                type="button"
                                className="cs-btn cs-btn-secondary"
                                onClick={() => {
                                  setPatientIdInput(task.patient_namma_arogya_id);
                                  setLinkedTaskId(task.id);
                                  setActiveTab("vitals");
                                }}
                              >
                                Record Vitals
                              </button>
                              {task.status === "pending" && (
                                <button
                                  type="button"
                                  className="cs-btn cs-btn-quiet"
                                  onClick={() =>
                                    updateTaskMutation.mutate({
                                      taskId: task.id,
                                      status: "in_progress",
                                      notes: "",
                                    })
                                  }
                                >
                                  Start Task
                                </button>
                              )}
                              <button
                                type="button"
                                className="cs-btn cs-btn-primary"
                                onClick={() => {
                                  setCompletingTaskId(task.id);
                                  setCompletionNote("");
                                }}
                              >
                                Complete
                              </button>
                            </div>
                          )}
                        </div>
                        {task.instructions && (
                          <p style={{ margin: "0.45rem 0 0" }}>{task.instructions}</p>
                        )}
                        {task.completion_notes && (
                          <p className="cs-muted" style={{ margin: "0.45rem 0 0" }}>
                            <strong>Completion Note ({task.completed_by_nurse_name}):</strong>{" "}
                            {task.completion_notes}
                          </p>
                        )}
                        {completingTaskId === task.id && (
                          <form
                            className="cs-form"
                            style={{ marginTop: "0.75rem" }}
                            onSubmit={(e: FormEvent) => {
                              e.preventDefault();
                              updateTaskMutation.mutate({
                                taskId: task.id,
                                status: "completed",
                                notes: completionNote.trim(),
                              });
                            }}
                          >
                            <label className="cs-field">
                              <span>Completion note (audited)</span>
                              <input
                                value={completionNote}
                                onChange={(e) => setCompletionNote(e.target.value)}
                                placeholder="e.g., Vitals recorded and patient comfortable"
                              />
                            </label>
                            <div className="cs-action-row">
                              <button
                                type="submit"
                                className="cs-btn cs-btn-primary"
                                disabled={updateTaskMutation.isPending}
                              >
                                Confirm Completion
                              </button>
                              <button
                                type="button"
                                className="cs-btn cs-btn-quiet"
                                onClick={() => setCompletingTaskId(null)}
                              >
                                Cancel
                              </button>
                            </div>
                          </form>
                        )}
                      </article>
                    ))}
                  </div>
                )}
              </section>
            )}

            {activeTab === "vitals" && (
              <section className="cs-card" data-testid="nurse-vitals-section">
                <h2>Record Patient Vitals &amp; Care Observation</h2>
                <p className="cs-muted">
                  Vitals observations are append-only and immediately visible to the treating doctor
                  on the patient chart.
                </p>
                <form
                  className="cs-form"
                  onSubmit={(e: FormEvent) => {
                    e.preventDefault();
                    recordVitalsMutation.mutate();
                  }}
                >
                  <label className="cs-field">
                    <span>Patient Namma Arogya ID</span>
                    <input
                      required
                      placeholder="NA-XXXX-XXXX-C"
                      value={patientIdInput}
                      onChange={(e) => setPatientIdInput(e.target.value)}
                    />
                  </label>

                  <div className="cs-grid-2">
                    <label className="cs-field">
                      <span>BP Systolic (mmHg)</span>
                      <input
                        type="number"
                        min={40}
                        max={300}
                        placeholder="120"
                        value={bpSys}
                        onChange={(e) => setBpSys(e.target.value)}
                      />
                    </label>
                    <label className="cs-field">
                      <span>BP Diastolic (mmHg)</span>
                      <input
                        type="number"
                        min={20}
                        max={200}
                        placeholder="80"
                        value={bpDia}
                        onChange={(e) => setBpDia(e.target.value)}
                      />
                    </label>
                    <label className="cs-field">
                      <span>Pulse (BPM)</span>
                      <input
                        type="number"
                        min={25}
                        max={250}
                        placeholder="72"
                        value={pulse}
                        onChange={(e) => setPulse(e.target.value)}
                      />
                    </label>
                    <label className="cs-field">
                      <span>Temperature (°C)</span>
                      <input
                        type="number"
                        step="0.1"
                        min={30}
                        max={45}
                        placeholder="36.8"
                        value={tempC}
                        onChange={(e) => setTempC(e.target.value)}
                      />
                    </label>
                    <label className="cs-field">
                      <span>SpO2 (%)</span>
                      <input
                        type="number"
                        min={50}
                        max={100}
                        placeholder="99"
                        value={spo2}
                        onChange={(e) => setSpo2(e.target.value)}
                      />
                    </label>
                    <label className="cs-field">
                      <span>Weight (kg)</span>
                      <input
                        type="number"
                        step="0.1"
                        min={0.5}
                        max={400}
                        placeholder="64.5"
                        value={weightKg}
                        onChange={(e) => setWeightKg(e.target.value)}
                      />
                    </label>
                  </div>

                  <label className="cs-field">
                    <span>Nursing observation note</span>
                    <textarea
                      rows={2}
                      placeholder="Patient resting comfortably; no acute distress."
                      value={obsNote}
                      onChange={(e) => setObsNote(e.target.value)}
                    />
                  </label>

                  <div>
                    <button
                      type="submit"
                      className="cs-btn cs-btn-primary"
                      disabled={recordVitalsMutation.isPending}
                    >
                      {recordVitalsMutation.isPending ? "Saving..." : "Save Vitals Observation"}
                    </button>
                  </div>
                </form>

                <h3 style={{ marginTop: "1.5rem" }}>Recent Clinic Vitals Log</h3>
                {workspaceQuery.data.recent_vitals.length === 0 ? (
                  <p className="cs-muted">No vitals recorded at this clinic yet.</p>
                ) : (
                  <div className="cs-record-list">
                    {workspaceQuery.data.recent_vitals.map((v) => (
                      <article key={v.id} className="cs-record-item">
                        <div className="cs-record-header">
                          <strong>
                            {v.patient_name}{" "}
                            <span className="cs-contour-pill">{v.patient_namma_arogya_id}</span>
                          </strong>
                          <span className="cs-muted" style={{ fontSize: "0.82rem" }}>
                            {new Date(v.recorded_at).toLocaleString()} · {v.recorded_by_nurse_name}
                          </span>
                        </div>
                        <div className="cs-muted" style={{ fontSize: "0.88rem" }}>
                          {v.bp_systolic && v.bp_diastolic ? `BP ${v.bp_systolic}/${v.bp_diastolic} mmHg · ` : ""}
                          {v.pulse_bpm ? `Pulse ${v.pulse_bpm} bpm · ` : ""}
                          {v.temperature_c ? `Temp ${v.temperature_c}°C · ` : ""}
                          {v.spo2_percent ? `SpO2 ${v.spo2_percent}% · ` : ""}
                          {v.weight_kg ? `Weight ${v.weight_kg} kg` : ""}
                        </div>
                        {v.observation_note && (
                          <p style={{ margin: "0.35rem 0 0" }}>{v.observation_note}</p>
                        )}
                      </article>
                    ))}
                  </div>
                )}
              </section>
            )}
          </>
        ) : null}

        <footer className="cs-zero-phi-note">{t("security.zeroPhiNotice")}</footer>
      </main>
    </div>
  );
}
