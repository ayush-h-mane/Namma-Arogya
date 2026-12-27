import { DraftForm } from "../DraftForm";
import { InlineSkeleton } from "../InlineSkeleton";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";

import { EmptyState } from "../EmptyState";
import { ToastBanner } from "../ToastBanner";
import { ApiProblemError } from "../../lib/apiClient";
import { queryKeys } from "../../lib/queryKeys";
import { formatInrPaise, patientV3Api } from "../../lib/v3ApiClient";

export function PatientInsurancePanel() {
  const queryClient = useQueryClient();

  const [selectedPlanKey, setSelectedPlanKey] = useState("");
  const [consentAccepted, setConsentAccepted] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const readinessQuery = useQuery({
    queryKey: queryKeys.portal.insuranceReadiness(),
    queryFn: ({ signal }) => patientV3Api.getInsuranceReadiness(signal),
    retry: false,
  });

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.portal.insuranceReadiness() });
  };

  const applyMutation = useMutation({
    mutationFn: () => {
      const plan = readinessQuery.data?.available_plans.find((p) => p.id === selectedPlanKey);
      if (!plan) {
        throw new Error("Select a health insurance plan before submitting an underwriting request.");
      }
      if (!consentAccepted) {
        throw new Error(
          "You must explicitly accept consent before sharing clearance status with an insurer.",
        );
      }
      return patientV3Api.createUnderwritingRequest({
        insurer_user_id: plan.insurer_user_id,
        plan_id: plan.id,
        patient_consent_accepted: true,
      });
    },
    onSuccess: (created) => {
      setActionError(null);
      setFeedback(
        `Underwriting application submitted to ${created.company_name} (status: ${created.status.replace(/_/g, " ")}).`,
      );
      setConsentAccepted(false);
      refresh();
    },
    onError: (err) => {
      setFeedback(null);
      setActionError(
        err instanceof ApiProblemError
          ? err.detail
          : err instanceof Error
            ? err.message
            : "Unable to submit underwriting request.",
      );
    },
  });

  const revokeMutation = useMutation({
    mutationFn: (requestId: string) => patientV3Api.revokeUnderwritingRequest(requestId),
    onSuccess: () => {
      setActionError(null);
      setFeedback("Insurer data-sharing consent revoked immediately.");
      refresh();
    },
    onError: (err) => {
      setFeedback(null);
      setActionError(
        err instanceof ApiProblemError ? err.detail : "Unable to revoke insurer consent.",
      );
    },
  });

  if (readinessQuery.isLoading) {
    return (
      <section className="cs-card">
        <InlineSkeleton label="Checking health insurance clearance readiness..." />
      </section>
    );
  }

  if (readinessQuery.isError || !readinessQuery.data) {
    return (
      <section className="cs-card">
        <p className="cs-alert cs-alert-error" role="alert">
          {readinessQuery.error instanceof ApiProblemError
            ? readinessQuery.error.detail
            : "Unable to load health insurance readiness."}
        </p>
      </section>
    );
  }

  const data = readinessQuery.data;

  function handleApplySubmit(e: FormEvent) {
    e.preventDefault();
    applyMutation.mutate();
  }

  return (
    <div style={{ display: "grid", gap: "1.2rem" }} data-testid="patient-insurance-panel">
      <section className="cs-card">
        <div className="cs-record-header">
          <div>
            <h2 style={{ margin: 0 }}>Health Insurance Loop &amp; Clearance Readiness</h2>
            <p className="cs-muted" style={{ margin: "0.25rem 0 0" }}>
              Health insurers require zero unresolved active conditions (such as active fractures or
              ongoing acute diseases). Treating doctors must certify recovery before issuing your
              clearance certificate.
            </p>
          </div>
          <span
            className={`cs-status-pill ${
              data.is_clear_for_standard_underwriting ? "cs-status-pill-ok" : "cs-status-pill-warn"
            }`}
            data-testid="patient-insurance-readiness-badge"
          >
            {data.is_clear_for_standard_underwriting
              ? "Ready for Clearance"
              : "Active Conditions Require Doctor Update"}
          </span>
        </div>

        <div className="cs-kpi-grid" style={{ marginTop: "0.95rem" }}>
          <div className="cs-kpi-card">
            <span className="cs-kpi-label">Unresolved Conditions</span>
            <span className="cs-kpi-value">{data.unresolved_conditions.length}</span>
          </div>
          <div className="cs-kpi-card">
            <span className="cs-kpi-label">Active Admissions</span>
            <span className="cs-kpi-value">{data.active_admissions_count}</span>
          </div>
          <div className="cs-kpi-card">
            <span className="cs-kpi-label">Doctor Certificates</span>
            <span className="cs-kpi-value">{data.clearance_certificates.length}</span>
          </div>
          <div className="cs-kpi-card">
            <span className="cs-kpi-label">Quoted / Active Policies</span>
            <span className="cs-kpi-value">{data.policies.length}</span>
          </div>
        </div>
      </section>

      {feedback && (
        <ToastBanner tone="info" message={feedback} onDismiss={() => setFeedback(null)} />
      )}
      {actionError && (
        <ToastBanner tone="error" message={actionError} onDismiss={() => setActionError(null)} />
      )}

      {data.unresolved_conditions.length > 0 && (
        <section className="cs-card" data-testid="patient-unresolved-conditions">
          <h3>Active Conditions Blocking Standard Issuance</h3>
          <p className="cs-muted">
            Ask your treating doctor to clinically verify healing and update each item below before
            issuing a no-active-conditions certificate.
          </p>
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
                  <span className="cs-status-pill cs-status-pill-warn">{c.clinical_status}</span>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}

      <section className="cs-card">
        <h3>Doctor-Issued Insurance Clearance Certificates ({data.clearance_certificates.length})</h3>
        {data.clearance_certificates.length === 0 ? (
          <EmptyState
            title="No clearance certificates issued yet"
            description="Once your doctor confirms there are no active health conditions, they can issue your time-bound clearance certificate here."
          />
        ) : (
          <div className="cs-record-list">
            {data.clearance_certificates.map((cert) => (
              <article key={cert.id} className="cs-record-item">
                <div className="cs-record-header">
                  <div>
                    <strong>{cert.certificate_number}</strong> · {cert.doctor_name} (
                    {cert.clinic_name})
                    <div className="cs-muted" style={{ fontSize: "0.85rem" }}>
                      Issued {new Date(cert.issued_at).toLocaleDateString()} · Valid until{" "}
                      {new Date(cert.valid_until).toLocaleDateString()}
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
                {cert.clinical_remarks && (
                  <p className="cs-muted" style={{ margin: "0.45rem 0 0", fontSize: "0.88rem" }}>
                    {cert.clinical_remarks}
                  </p>
                )}
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="cs-card" data-testid="patient-apply-insurance-card">
        <h3>Apply for Health Insurance Underwriting (Explicit Consent)</h3>
        {data.available_plans.length === 0 ? (
          <EmptyState
            title="No active insurer plans published yet"
            description="Verified IRDAI health insurers will list plans here once active."
          />
        ) : (
          <DraftForm
            draft="insurance"
            fields={{
              selectedPlanKey: [selectedPlanKey, setSelectedPlanKey],
            }} onSubmit={handleApplySubmit} className="cs-form">
            <label className="cs-field" htmlFor="patient-ins-plan">
              <span>Select IRDAI Health Insurance Plan</span>
              <select
                id="patient-ins-plan"
                required
                value={selectedPlanKey}
                onChange={(e) => setSelectedPlanKey(e.target.value)}
              >
                <option value="">Choose a plan...</option>
                {data.available_plans.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.company_name} — {p.plan_name} (Cover {formatInrPaise(p.sum_insured_paise)},{" "}
                    {formatInrPaise(p.base_annual_premium_paise)}/yr)
                  </option>
                ))}
              </select>
            </label>

            <label className="cs-inline-checkbox">
              <input
                type="checkbox"
                checked={consentAccepted}
                onChange={(e) => setConsentAccepted(e.target.checked)}
              />
              <span>
                I explicitly consent to sharing only my doctor-issued health clearance certificate and
                active-condition resolution status with the selected insurer (private clinical
                notes and prescriptions remain hidden).
              </span>
            </label>

            <button
              type="submit"
              className="cs-btn cs-btn-primary"
              disabled={applyMutation.isPending}
            >
              {applyMutation.isPending ? "Submitting..." : "Submit Underwriting Request"}
            </button>
          </DraftForm>
        )}
      </section>

      <section className="cs-card">
        <h3>Your Underwriting Applications &amp; Policies</h3>
        {data.underwriting_requests.length === 0 && data.policies.length === 0 ? (
          <EmptyState
            title="No insurance applications yet"
            description="Submitted underwriting requests and quoted/active policies appear here."
          />
        ) : (
          <div className="cs-record-list">
            {data.policies.map((pol) => (
              <article key={pol.id} className="cs-record-item">
                <div className="cs-record-header">
                  <div>
                    <strong>{pol.policy_number}</strong> · {pol.company_name} ({pol.plan_name})
                    <div className="cs-muted" style={{ fontSize: "0.86rem" }}>
                      Sum Insured: {formatInrPaise(pol.sum_insured_paise)} · Annual Premium:{" "}
                      {formatInrPaise(pol.annual_premium_paise)}
                    </div>
                  </div>
                  <span className="cs-status-pill cs-status-pill-ok">Policy: {pol.status}</span>
                </div>
              </article>
            ))}

            {data.underwriting_requests.map((reqItem) => (
              <article key={reqItem.id} className="cs-record-item">
                <div className="cs-record-header">
                  <div>
                    <strong>{reqItem.company_name}</strong> —{" "}
                    {reqItem.plan_name ?? "General Underwriting"}
                    <div className="cs-muted" style={{ fontSize: "0.85rem" }}>
                      Certificate: {reqItem.certificate_number ?? "Pending"}
                      {reqItem.quoted_annual_premium_paise !== null
                        ? ` · Quote: ${formatInrPaise(reqItem.quoted_annual_premium_paise)}`
                        : ""}
                    </div>
                  </div>
                  <span className="cs-status-pill">{reqItem.status.replace(/_/g, " ")}</span>
                </div>
                {reqItem.underwriter_notes && (
                  <p className="cs-muted" style={{ margin: "0.4rem 0 0", fontSize: "0.85rem" }}>
                    Underwriter notes: {reqItem.underwriter_notes}
                  </p>
                )}
                {reqItem.patient_consent_granted && reqItem.status !== "consent_revoked" && (
                  <div style={{ marginTop: "0.55rem" }}>
                    <button
                      type="button"
                      className="cs-btn cs-btn-quiet"
                      disabled={revokeMutation.isPending}
                      onClick={() => revokeMutation.mutate(reqItem.id)}
                    >
                      Revoke Insurer Consent
                    </button>
                  </div>
                )}
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
