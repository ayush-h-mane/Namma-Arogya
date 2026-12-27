import { DraftForm } from "../components/DraftForm";
import { ActionLabel } from "../components/ActionLabel";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { EmptyState } from "../components/EmptyState";
import { PortalShell } from "../components/PortalShell";
import { SelectionBar } from "../components/SelectionBar";
import { ToastBanner } from "../components/ToastBanner";
import { VitalsCards } from "../components/VitalsCards";
import { NurseV3Panel } from "../components/v3/NurseV3Panel";
import { ApiProblemError, authApi, nurseApi } from "../lib/apiClient";
import { clearAuthMemory } from "../lib/authMemory";
import { useUrlTabState } from "../lib/navigationHistory";
import { queryKeys } from "../lib/queryKeys";
import type { SecurityChannelController } from "../lib/securityChannel";

interface NursePortalPageProps {
  securityChannel: SecurityChannelController;
}

type NurseTab = "tasks" | "vitals" | "handovers";
type NurseTaskFilter = "all" | "pending" | "urgent" | "completed";

const NURSE_TABS: readonly NurseTab[] = ["tasks", "vitals", "handovers"];

export function NursePortalPage({ securityChannel }: NursePortalPageProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [selectedClinicId, setSelectedClinicId] = useState<string>("");
  const [activeTab, setActiveTab] = useUrlTabState<NurseTab>("tasks", NURSE_TABS);
  const [taskFilter, setTaskFilter] = useState<NurseTaskFilter>("all");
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
    onMutate: async (payload) => {
      const wsKey = queryKeys.nurse.workspace(selectedClinicId || undefined);
      await queryClient.cancelQueries({ queryKey: wsKey });
      const previous = queryClient.getQueryData<{ tasks?: Array<{ id: string; status: string }> }>(wsKey);
      if (previous?.tasks) {
        queryClient.setQueryData(wsKey, {
          ...previous,
          tasks: previous.tasks.map((task) =>
            task.id === payload.taskId ? { ...task, status: payload.status } : task,
          ),
        });
      }
      return { previous, wsKey };
    },
    onSuccess: (updated) => {
      setActionError(null);
      setFeedback(`Care task "${updated.title}" marked ${updated.status.replace("_", " ")}.`);
      setCompletingTaskId(null);
      setCompletionNote("");
      refreshWorkspace();
    },
    onError: (err, _payload, context) => {
      if (context?.previous && context.wsKey) {
        queryClient.setQueryData(context.wsKey, context.previous);
      }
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
  const allTasks = workspaceQuery.data?.tasks ?? [];
  const pendingCount = allTasks.filter((tk) => tk.status === "pending").length;
  const inProgressCount = allTasks.filter((tk) => tk.status === "in_progress").length;
  const completedCount = allTasks.filter((tk) => tk.status === "completed").length;
  const filteredTasks = allTasks.filter((tk) => {
    if (taskFilter === "pending") return tk.status === "pending" || tk.status === "in_progress";
    if (taskFilter === "urgent") return tk.priority === "urgent" && tk.status !== "completed";
    if (taskFilter === "completed") return tk.status === "completed";
    return true;
  });

  return (
    <PortalShell
      themeClass="cs-nurse-theme"
      badgeLabel={t("nurse.badge")}
      subtitle={
        workspaceQuery.data
          ? `${workspaceQuery.data.nurse.full_name}${workspaceQuery.data.nurse.license_number ? ` · ${workspaceQuery.data.nurse.license_number}` : ""}`
          : undefined
      }
      navLabel="Nurse Portal Sections"
      sidebarTitle="Nursing Desk"
      activeId={activeTab}
      onSelect={setActiveTab}
      items={[
        {
          id: "tasks",
          label: "Assigned Care Tasks",
          badge: allTasks.length,
        },
        {
          id: "vitals",
          label: "Record Vitals & Observations",
          badge: workspaceQuery.data?.recent_vitals.length ?? 0,
          accent: "orange",
        },
        { id: "handovers", label: "Handovers & Escalations" },
      ]}
      onSignOut={() => void handleLogout(false)}
      onSignOutAll={() => void handleLogout(true)}
    >
        {workspaceQuery.isLoading ? (
          <section className="cs-skeleton-card" role="status" aria-live="polite">
            <div className="cs-skeleton-block" style={{ width: 180, height: 16 }} />
            <div className="cs-skeleton-block" style={{ width: "55%", height: 26 }} />
            <div className="cs-skeleton-block" style={{ width: "85%", height: 14 }} />
            <p className="cs-muted" style={{ margin: "0.25rem 0 0" }}>
              Loading nursing station &amp; assigned tasks...
            </p>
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

            <section className="cs-kpi-grid" aria-label="Nursing shift summary">
              <button type="button" className="cs-kpi-card" onClick={() => { setActiveTab("tasks"); setTaskFilter("pending"); }}>
                <span className="cs-kpi-label">Pending Tasks</span>
                <span className="cs-kpi-value">{pendingCount}</span>
                <span className="cs-kpi-hint">Awaiting action</span>
              </button>
              <button type="button" className="cs-kpi-card" onClick={() => { setActiveTab("tasks"); setTaskFilter("pending"); }}>
                <span className="cs-kpi-label">In Progress</span>
                <span className="cs-kpi-value">{inProgressCount}</span>
                <span className="cs-kpi-hint">Active bedside</span>
              </button>
              <button type="button" className="cs-kpi-card" onClick={() => { setActiveTab("tasks"); setTaskFilter("completed"); }}>
                <span className="cs-kpi-label">Completed</span>
                <span className="cs-kpi-value">{completedCount}</span>
                <span className="cs-kpi-hint">Synced to chart</span>
              </button>
              <button type="button" className="cs-kpi-card" onClick={() => setActiveTab("vitals")}>
                <span className="cs-kpi-label">Vitals Logged</span>
                <span className="cs-kpi-value">{workspaceQuery.data.recent_vitals.length}</span>
                <span className="cs-kpi-hint">Immutable records</span>
              </button>
            </section>

            {feedback && (
              <ToastBanner tone="info" message={feedback} onDismiss={() => setFeedback(null)} />
            )}
            {actionError && (
              <ToastBanner tone="error" message={actionError} onDismiss={() => setActionError(null)} />
            )}

            {activeTab === "tasks" && (
              <section key="nurse-tasks" className="cs-card cs-tab-panel" data-testid="nurse-task-queue">
                <h2>Doctor-Assigned Care Task Queue</h2>
                {allTasks.length > 0 && (
                  <div className="cs-filter-bar">
                    <SelectionBar
                      variant="green"
                      ariaLabel="Filter care tasks"
                      value={taskFilter}
                      onChange={setTaskFilter}
                      options={[
                        { id: "all", label: "All", badge: allTasks.length },
                        {
                          id: "pending",
                          label: "Open",
                          badge: pendingCount + inProgressCount,
                        },
                        { id: "urgent", label: "Urgent" },
                        { id: "completed", label: "Completed", badge: completedCount },
                      ]}
                    />
                  </div>
                )}
                {filteredTasks.length === 0 ? (
                  <EmptyState
                    title={allTasks.length === 0 ? "No care tasks assigned yet" : "No matching care tasks"}
                    description={
                      allTasks.length === 0
                        ? "Care tasks assigned by treating doctors at this clinic will appear here."
                        : "Try switching the task filter chip above to view all tasks."
                    }
                  />
                ) : (
                  <div className="cs-record-list">
                    {filteredTasks.map((task) => (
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
                          <DraftForm
                            draft="complete" clinic={selectedClinicId || workspaceQuery.data.clinics[0]?.clinic_id} context={task.id}
                            fields={{
                              completionNote: [completionNote, setCompletionNote],
                            }}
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
                          </DraftForm>
                        )}
                      </article>
                    ))}
                  </div>
                )}
              </section>
            )}

            {activeTab === "vitals" && (
              <section key="nurse-vitals" className="cs-card cs-tab-panel" data-testid="nurse-vitals-section">
                <h2>Record Patient Vitals &amp; Care Observation</h2>
                <p className="cs-muted">
                  Vitals observations are append-only and immediately visible to the treating doctor
                  on the patient chart.
                </p>
                <DraftForm
                  draft="vitals" clinic={selectedClinicId || workspaceQuery.data.clinics[0]?.clinic_id} context={linkedTaskId ?? ""}
                  fields={{
                    patientIdInput: [patientIdInput, setPatientIdInput],
                    bpSys: [bpSys, setBpSys],
                    bpDia: [bpDia, setBpDia],
                    pulse: [pulse, setPulse],
                    tempC: [tempC, setTempC],
                    spo2: [spo2, setSpo2],
                    weightKg: [weightKg, setWeightKg],
                    obsNote: [obsNote, setObsNote],
                  }}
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
                      <ActionLabel pending={recordVitalsMutation.isPending} idle="Save Vitals Observation" busy="Saving..." />
                    </button>
                  </div>
                </DraftForm>

                <h3 style={{ marginTop: "1.5rem" }}>Recent Clinic Vitals Log</h3>
                {workspaceQuery.data.recent_vitals.length === 0 ? (
                  <EmptyState
                    title="No vitals recorded yet"
                    description="Use the form above to record immutable blood pressure, pulse, temperature, SpO2, or weight."
                  />
                ) : (
                  <VitalsCards observations={workspaceQuery.data.recent_vitals} />
                )}
              </section>
            )}

            {activeTab === "handovers" && (
              <NurseV3Panel
                clinicId={selectedClinicId || workspaceQuery.data.clinics[0]?.clinic_id || ""}
                tasks={allTasks.map((tk) => ({
                  id: tk.id,
                  title: tk.title,
                  status: tk.status,
                }))}
              />
            )}
          </>
        ) : null}

        <footer className="cs-zero-phi-note">{t("security.zeroPhiNotice")}</footer>
    </PortalShell>
  );
}
