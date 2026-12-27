import { DraftForm } from "../DraftForm";
import { LoadError } from "../LoadError";
import { InlineSkeleton } from "../InlineSkeleton";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";

import { EmptyState } from "../EmptyState";
import { ToastBanner } from "../ToastBanner";
import { ApiProblemError } from "../../lib/apiClient";
import { queryKeys } from "../../lib/queryKeys";
import {
  nurseV3Api,
  type EscalationSeverity,
  type ShiftLabel,
} from "../../lib/v3ApiClient";

interface NurseV3PanelProps {
  clinicId: string;
  tasks: Array<{ id: string; title: string; status: string }>;
}

export function NurseV3Panel({ clinicId, tasks }: NurseV3PanelProps) {
  const queryClient = useQueryClient();

  const [wardName, setWardName] = useState("General Ward A");
  const [shiftLabel, setShiftLabel] = useState<ShiftLabel>("morning");
  const [handoverNotes, setHandoverNotes] = useState("");

  const [escTaskId, setEscTaskId] = useState("");
  const [escSeverity, setEscSeverity] = useState<EscalationSeverity>("high");
  const [escReason, setEscReason] = useState("");

  const [feedback, setFeedback] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const handoversQuery = useQuery({
    queryKey: queryKeys.nurse.handovers(clinicId),
    queryFn: ({ signal }) => nurseV3Api.listHandovers(clinicId, signal),
    enabled: Boolean(clinicId),
    retry: false,
  });

  const escalationsQuery = useQuery({
    queryKey: queryKeys.nurse.escalations(clinicId),
    queryFn: ({ signal }) => nurseV3Api.listEscalations(clinicId, signal),
    enabled: Boolean(clinicId),
    retry: false,
  });

  const createHandoverMutation = useMutation({
    mutationFn: () =>
      nurseV3Api.createHandover({
        clinic_id: clinicId,
        ward_name: wardName.trim(),
        shift_label: shiftLabel,
        pending_task_count: tasks.filter((t) => t.status === "pending" || t.status === "in_progress").length,
        handover_notes: handoverNotes.trim(),
      }),
    onSuccess: (ho) => {
      setActionError(null);
      setFeedback(`Recorded ${ho.shift_label} shift handover for ${ho.ward_name}.`);
      setHandoverNotes("");
      void queryClient.invalidateQueries({ queryKey: queryKeys.nurse.handovers(clinicId) });
    },
    onError: (err) => {
      setFeedback(null);
      setActionError(err instanceof ApiProblemError ? err.detail : "Unable to record handover.");
    },
  });

  const ackMutation = useMutation({
    mutationFn: (handoverId: string) => nurseV3Api.acknowledgeHandover(handoverId, clinicId),
    onSuccess: () => {
      setActionError(null);
      setFeedback("Shift handover acknowledged.");
      void queryClient.invalidateQueries({ queryKey: queryKeys.nurse.handovers(clinicId) });
    },
  });

  const escalateMutation = useMutation({
    mutationFn: () =>
      nurseV3Api.escalateTask(escTaskId, {
        clinic_id: clinicId,
        severity: escSeverity,
        reason: escReason.trim(),
      }),
    onSuccess: () => {
      setActionError(null);
      setFeedback("Task escalated to clinic doctors and manager.");
      setEscReason("");
      void queryClient.invalidateQueries({ queryKey: queryKeys.nurse.escalations(clinicId) });
    },
    onError: (err) => {
      setFeedback(null);
      setActionError(err instanceof ApiProblemError ? err.detail : "Unable to escalate task.");
    },
  });

  const openTasks = tasks.filter((t) => t.status === "pending" || t.status === "in_progress");

  return (
    <div style={{ display: "grid", gap: "1.2rem" }} data-testid="nurse-v3-panel">
      {feedback && (
        <ToastBanner tone="info" message={feedback} onDismiss={() => setFeedback(null)} />
      )}
      {actionError && (
        <ToastBanner tone="error" message={actionError} onDismiss={() => setActionError(null)} />
      )}

      <section className="cs-card">
        <h2>Record Nursing Shift Handover</h2>
        <DraftForm
          draft="handover" clinic={clinicId}
          fields={{
            wardName: [wardName, setWardName],
            shiftLabel: [shiftLabel, setShiftLabel],
            handoverNotes: [handoverNotes, setHandoverNotes],
          }}
          className="cs-form"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            createHandoverMutation.mutate();
          }}
        >
          <div className="cs-grid-2">
            <label className="cs-field">
              <span>Ward</span>
              <input required minLength={2} value={wardName} onChange={(e) => setWardName(e.target.value)} />
            </label>
            <label className="cs-field">
              <span>Outgoing Shift</span>
              <select value={shiftLabel} onChange={(e) => setShiftLabel(e.target.value as ShiftLabel)}>
                <option value="morning">Morning</option>
                <option value="evening">Evening</option>
                <option value="night">Night</option>
                <option value="general">General</option>
              </select>
            </label>
          </div>
          <label className="cs-field">
            <span>Handover notes</span>
            <textarea
              required
              minLength={5}
              rows={2}
              placeholder="Bed 02 post-op dressing due at 18:00."
              value={handoverNotes}
              onChange={(e) => setHandoverNotes(e.target.value)}
            />
          </label>
          <button type="submit" className="cs-btn cs-btn-primary">
            Submit Shift Handover
          </button>
        </DraftForm>

        <h3 style={{ marginTop: "1.1rem" }}>Shift Handovers ({handoversQuery.data?.items.length ?? 0})</h3>
        {handoversQuery.isLoading ? (
          <InlineSkeleton label="Loading records..." />
        ) : handoversQuery.isError && !handoversQuery.data ? (
          <LoadError retry={() => void handoversQuery.refetch()} />
        ) : (handoversQuery.data?.items ?? []).length === 0 ? (
          <EmptyState title="No shift handovers yet" description="Logged handovers appear here." />
        ) : (
          <div className="cs-record-list">
            {handoversQuery.data!.items.map((ho) => (
              <article key={ho.id} className="cs-record-item">
                <div className="cs-record-header">
                  <div>
                    <strong>{ho.ward_name}</strong> ({ho.shift_label}) · {ho.outgoing_nurse_name}
                    <div className="cs-muted" style={{ fontSize: "0.85rem" }}>
                      {ho.handover_notes}
                    </div>
                  </div>
                  {ho.acknowledged_at ? (
                    <span className="cs-status-pill cs-status-pill-ok">Acknowledged</span>
                  ) : (
                    <button
                      type="button"
                      className="cs-btn cs-btn-secondary"
                      onClick={() => ackMutation.mutate(ho.id)}
                    >
                      Acknowledge
                    </button>
                  )}
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="cs-card">
        <h2>Escalate Care Task</h2>
        {openTasks.length === 0 ? (
          <p className="cs-muted">No pending or in-progress tasks to escalate.</p>
        ) : (
          <DraftForm
            draft="escalation" clinic={clinicId}
            fields={{
              escTaskId: [escTaskId, setEscTaskId],
              escSeverity: [escSeverity, setEscSeverity],
              escReason: [escReason, setEscReason],
            }}
            className="cs-form"
            style={{ marginBottom: "1rem" }}
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              escalateMutation.mutate();
            }}
          >
            <div className="cs-grid-2">
              <label className="cs-field">
                <span>Care Task</span>
                <select required value={escTaskId} onChange={(e) => setEscTaskId(e.target.value)}>
                  <option value="">Select open task...</option>
                  {openTasks.map((tk) => (
                    <option key={tk.id} value={tk.id}>
                      {tk.title} ({tk.status})
                    </option>
                  ))}
                </select>
              </label>
              <label className="cs-field">
                <span>Severity</span>
                <select
                  value={escSeverity}
                  onChange={(e) => setEscSeverity(e.target.value as EscalationSeverity)}
                >
                  <option value="medium">Medium</option>
                  <option value="high">High</option>
                  <option value="critical">Critical</option>
                </select>
              </label>
            </div>
            <label className="cs-field">
              <span>Escalation reason</span>
              <input
                required
                minLength={5}
                placeholder="Urgent SpO2 drop; physician review needed."
                value={escReason}
                onChange={(e) => setEscReason(e.target.value)}
              />
            </label>
            <button type="submit" className="cs-btn cs-btn-danger">
              Escalate Task
            </button>
          </DraftForm>
        )}

        <h3>Recent Escalations ({escalationsQuery.data?.items.length ?? 0})</h3>
        {(escalationsQuery.data?.items ?? []).map((es) => (
          <div key={es.id} className="cs-member-row" style={{ marginBottom: "0.45rem" }}>
            <div>
              <strong>{es.severity.toUpperCase()}</strong> — {es.reason}
            </div>
            <span className="cs-muted" style={{ fontSize: "0.82rem" }}>
              {new Date(es.created_at).toLocaleString()}
            </span>
          </div>
        ))}
      </section>
    </div>
  );
}
