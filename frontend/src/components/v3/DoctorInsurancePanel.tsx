import { DraftForm } from "../DraftForm";
import { InlineSkeleton } from "../InlineSkeleton";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";

import { EmptyState } from "../EmptyState";
import { ToastBanner } from "../ToastBanner";
import { ApiProblemError } from "../../lib/apiClient";
import { queryKeys } from "../../lib/queryKeys";
import {
  doctorV3Api,
  type ClearanceStatus,
  type ConditionResolutionStatus,
} from "../../lib/v3ApiClient";

interface DoctorInsurancePanelProps {
  clinicSlug: string;
  patientId: string;
  patientName: string;
  onAfterClinicalUpdate?: () => void;
}

export function DoctorInsurancePanel({
  clinicSlug,
  patientId,
  patientName,
  onAfterClinicalUpdate,
}: DoctorInsurancePanelProps) {
  const queryClient = useQueryClient();

  const [resolvingEntryId, setResolvingEntryId] = useState<string | null>(null);
  const [resolutionStatus, setResolutionStatus] = useState<ConditionResolutionStatus>("healed");
  const [resolutionNotes, setResolutionNotes] = useState("");

  const [clearanceStatus, setClearanceStatus] = useState<ClearanceStatus>(
    "cleared_no_active_conditions",
  );
  const [clearanceRemarks, setClearanceRemarks] = useState("");
  const [validDays, setValidDays] = useState("90");

  const [feedback, setFeedback] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const statusQuery = useQuery({
    queryKey: queryKeys.doctor.insuranceStatus(clinicSlug, patientId),
    queryFn: ({ signal }) => doctorV3Api.getPatientInsuranceStatus(clinicSlug, patientId, signal),
    retry: false,
  });

  const refresh = () => {
    void queryClient.invalidateQueries({
      queryKey: queryKeys.doctor.insuranceStatus(clinicSlug, patientId),
    });
    onAfterClinicalUpdate?.();
  };

  const resolveMutation = useMutation({
    mutationFn: (historyEntryId: string) =>
      doctorV3Api.resolvePatientCondition(clinicSlug, patientId, historyEntryId, {
        resolution_status: resolutionStatus,
        clinical_verification_notes: resolutionNotes.trim(),
      }),
    onSuccess: (res) => {
      setActionError(null);
      setFeedback(
        `Certified "${res.history_title}" as ${res.resolution_status} for health insurance clearance.`,
      );
      setResolvingEntryId(null);
      setResolutionNotes("");
      refresh();
    },
    onError: (err) => {
      setFeedback(null);
      setActionError(
        err instanceof ApiProblemError ? err.detail : "Unable to certify condition resolution.",
      );
    },
  });

  const clearanceMutation = useMutation({
    mutationFn: () =>
      doctorV3Api.issueInsuranceClearance(clinicSlug, patientId, {
        clearance_status: clearanceStatus,
        clinical_remarks: clearanceRemarks.trim(),
        valid_days: Number(validDays) || 90,
      }),
    onSuccess: (cert) => {
      setActionError(null);
      setFeedback(
        `Issued certificate ${cert.certificate_number} (${cert.clearance_status.replace(/_/g, " ")}).`,
      );
      setClearanceRemarks("");
      refresh();
    },
    onError: (err) => {
      setFeedback(null);
      setActionError(
        err instanceof ApiProblemError
          ? err.detail
          : "Unable to issue health insurance clearance certificate.",
      );
    },
  });

  if (statusQuery.isLoading) {
    return (
      <div style={{ marginTop: "1rem" }}>
        <InlineSkeleton label="Loading health insurance condition clearance status..." />
      </div>
    );
  }

  if (statusQuery.isError || !statusQuery.data) {
    return (
      <div style={{ marginTop: "1rem" }}>
        <p className="cs-alert cs-alert-error" role="alert">
          {statusQuery.error instanceof ApiProblemError
            ? statusQuery.error.detail
            : "Unable to load patient insurance clearance status."}
        </p>
      </div>
    );
  }

  const data = statusQuery.data;

  return (
    <div
      style={{ marginTop: "1rem", display: "grid", gap: "1.1rem" }}
      data-testid="doctor-insurance-panel"
    >
      <div className="cs-record-item">
        <div className="cs-record-header">
          <div>
            <strong>Health Insurance Clearance Gate — {patientName}</strong>
            <div className="cs-muted" style={{ fontSize: "0.86rem" }}>
              Insurers require treating-doctor certification that fractures and active illnesses are
              resolved before issuing standard coverage.
            </div>
          </div>
          <span
            className={`cs-status-pill ${
              data.is_clear_for_standard_underwriting ? "cs-status-pill-ok" : "cs-status-pill-warn"
            }`}
          >
            {data.is_clear_for_standard_underwriting
              ? "Eligible for Zero-Active Clearance"
              : `${data.unresolved_conditions.length} Active Condition(s) / ${data.active_admissions_count} Admission(s)`}
          </span>
        </div>
      </div>

      {feedback && (
        <ToastBanner tone="info" message={feedback} onDismiss={() => setFeedback(null)} />
      )}
      {actionError && (
        <ToastBanner tone="error" message={actionError} onDismiss={() => setActionError(null)} />
      )}

      <div>
        <h3>Unresolved Active Conditions ({data.unresolved_conditions.length})</h3>
        {data.unresolved_conditions.length === 0 ? (
          <EmptyState
            title="Zero active conditions remaining"
            description="All tracked fractures and medical conditions are resolved or healed. You may issue a cleared_no_active_conditions certificate below."
          />
        ) : (
          <div className="cs-record-list">
            {data.unresolved_conditions.map((c) => (
              <article key={c.history_entry_id} className="cs-record-item">
                <div className="cs-record-header">
                  <div>
                    <strong>{c.title}</strong>{" "}
                    <span className="cs-contour-pill">{c.category.replace("_", " ")}</span>
                    <div className="cs-muted" style={{ fontSize: "0.85rem" }}>
                      Recorded {c.recorded_date} · {c.authoring_doctor_name} (
                      {c.authoring_clinic_name})
                    </div>
                  </div>
                  {resolvingEntryId !== c.history_entry_id && (
                    <button
                      type="button"
                      className="cs-btn cs-btn-secondary"
                      onClick={() => {
                        setResolvingEntryId(c.history_entry_id);
                        setResolutionStatus("healed");
                        setResolutionNotes("");
                      }}
                    >
                      Certify Resolved / Healed
                    </button>
                  )}
                </div>

                {resolvingEntryId === c.history_entry_id && (
                  <DraftForm
                    draft="condition" clinic={clinicSlug} context={JSON.stringify([patientId, c.history_entry_id])}
                    fields={{
                      resolutionStatus: [resolutionStatus, setResolutionStatus],
                      resolutionNotes: [resolutionNotes, setResolutionNotes],
                    }}
                    className="cs-form cs-form-animate"
                    style={{ marginTop: "0.75rem" }}
                    onSubmit={(e: FormEvent) => {
                      e.preventDefault();
                      resolveMutation.mutate(c.history_entry_id);
                    }}
                  >
                    <div className="cs-grid-2">
                      <label className="cs-field" htmlFor={`res-status-${c.history_entry_id}`}>
                        <span>Resolution Classification</span>
                        <select
                          id={`res-status-${c.history_entry_id}`}
                          value={resolutionStatus}
                          onChange={(e) =>
                            setResolutionStatus(e.target.value as ConditionResolutionStatus)
                          }
                        >
                          <option value="healed">Healed (e.g., fracture union confirmed)</option>
                          <option value="resolved">Resolved (acute disease cleared)</option>
                          <option value="in_remission">In Remission</option>
                        </select>
                      </label>
                      <label className="cs-field" htmlFor={`res-notes-${c.history_entry_id}`}>
                        <span>Clinical verification notes</span>
                        <input
                          id={`res-notes-${c.history_entry_id}`}
                          required
                          minLength={5}
                          placeholder="Follow-up X-ray shows complete healing and normal mobility."
                          value={resolutionNotes}
                          onChange={(e) => setResolutionNotes(e.target.value)}
                        />
                      </label>
                    </div>
                    <div className="cs-action-row">
                      <button
                        type="submit"
                        className="cs-btn cs-btn-primary"
                        disabled={resolveMutation.isPending}
                      >
                        {resolveMutation.isPending ? "Saving..." : "Confirm Clinical Resolution"}
                      </button>
                      <button
                        type="button"
                        className="cs-btn cs-btn-quiet"
                        onClick={() => setResolvingEntryId(null)}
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

      <DraftForm
        draft="clearance" clinic={clinicSlug} context={patientId}
        fields={{
          clearanceStatus: [clearanceStatus, setClearanceStatus],
          validDays: [validDays, setValidDays],
          clearanceRemarks: [clearanceRemarks, setClearanceRemarks],
        }}
        className="cs-form cs-record-item"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          clearanceMutation.mutate();
        }}
      >
        <h3 style={{ marginTop: 0 }}>Issue Insurance Clearance Certificate</h3>
        <div className="cs-grid-2">
          <label className="cs-field" htmlFor="doc-clearance-status">
            <span>Clearance Status</span>
            <select
              id="doc-clearance-status"
              value={clearanceStatus}
              onChange={(e) => setClearanceStatus(e.target.value as ClearanceStatus)}
            >
              <option value="cleared_no_active_conditions">
                Cleared — Zero Active Conditions
              </option>
              <option value="active_conditions_disclosed">
                Active Conditions Disclosed
              </option>
              <option value="conditional_review_required">
                Conditional Review Required
              </option>
            </select>
          </label>
          <label className="cs-field" htmlFor="doc-clearance-days">
            <span>Certificate Validity (Days)</span>
            <input
              id="doc-clearance-days"
              type="number"
              min={7}
              max={365}
              value={validDays}
              onChange={(e) => setValidDays(e.target.value)}
            />
          </label>
        </div>
        <label className="cs-field" htmlFor="doc-clearance-remarks">
          <span>Clinical remarks for insurer</span>
          <input
            id="doc-clearance-remarks"
            required
            minLength={5}
            placeholder="Patient examined; prior fracture healed cleanly with zero active pathology."
            value={clearanceRemarks}
            onChange={(e) => setClearanceRemarks(e.target.value)}
          />
        </label>
        <button
          type="submit"
          className="cs-btn cs-btn-primary"
          disabled={clearanceMutation.isPending}
        >
          {clearanceMutation.isPending
            ? "Issuing Certificate..."
            : "Issue Clearance Certificate"}
        </button>
      </DraftForm>

      {data.clearance_certificates.length > 0 && (
        <div>
          <h3>Issued Clearance Certificates ({data.clearance_certificates.length})</h3>
          <div className="cs-record-list">
            {data.clearance_certificates.map((cert) => (
              <article key={cert.id} className="cs-record-item">
                <div className="cs-record-header">
                  <div>
                    <strong>{cert.certificate_number}</strong> · {cert.doctor_name} (
                    {cert.clinic_name})
                    <div className="cs-muted" style={{ fontSize: "0.85rem" }}>
                      Valid until {new Date(cert.valid_until).toLocaleDateString()} ·{" "}
                      {cert.clinical_remarks}
                    </div>
                  </div>
                  <span
                    className={`cs-status-pill ${
                      cert.clearance_status === "cleared_no_active_conditions"
                        ? "cs-status-pill-ok"
                        : "cs-status-pill-warn"
                    }`}
                  >
                    {cert.clearance_status.replace(/_/g, " ")}
                  </span>
                </div>
              </article>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
