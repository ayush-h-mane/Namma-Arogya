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
import { ApiProblemError, authApi } from "../lib/apiClient";
import { clearAuthMemory } from "../lib/authMemory";
import { useUrlTabState } from "../lib/navigationHistory";
import { queryKeys } from "../lib/queryKeys";
import type { SecurityChannelController } from "../lib/securityChannel";
import {
  formatInrPaise,
  insuranceApi,
  rupeesToPaise,
  type UnderwritingDecision,
} from "../lib/v3ApiClient";

interface InsurancePortalPageProps {
  securityChannel: SecurityChannelController;
}

type InsuranceTab = "queue" | "plans";

const INSURANCE_TABS: readonly InsuranceTab[] = ["queue", "plans"];

export function InsurancePortalPage({ securityChannel }: InsurancePortalPageProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [activeTab, setActiveTab] = useUrlTabState<InsuranceTab>("queue", INSURANCE_TABS);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Plan creation state
  const [planCode, setPlanCode] = useState("");
  const [planName, setPlanName] = useState("");
  const [sumInsuredRupees, setSumInsuredRupees] = useState("500000");
  const [premiumRupees, setPremiumRupees] = useState("9500");
  const [waitingDays, setWaitingDays] = useState("30");
  const [requiresZeroActive, setRequiresZeroActive] = useState(true);

  // Inline decision state per underwriting request
  const [decidingId, setDecidingId] = useState<string | null>(null);
  const [decisionChoice, setDecisionChoice] = useState<UnderwritingDecision>("eligible");
  const [quotedRupees, setQuotedRupees] = useState("");
  const [underwriterNotes, setUnderwriterNotes] = useState("");

  const workspaceQuery = useQuery({
    queryKey: queryKeys.insurance.workspace(),
    queryFn: ({ signal }) => insuranceApi.getWorkspace(signal),
    retry: false,
  });

  const refreshAll = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.insurance.all() });
  };

  const createPlanMutation = useMutation({
    mutationFn: () =>
      insuranceApi.createPlan({
        plan_code: planCode.trim(),
        plan_name: planName.trim(),
        sum_insured_paise: rupeesToPaise(sumInsuredRupees),
        base_annual_premium_paise: rupeesToPaise(premiumRupees),
        waiting_period_days: Number(waitingDays) || 0,
        requires_zero_active_conditions: requiresZeroActive,
      }),
    onSuccess: (created) => {
      setActionError(null);
      setFeedback(`Published insurance plan "${created.plan_name}" (${created.plan_code}).`);
      setPlanCode("");
      setPlanName("");
      refreshAll();
    },
    onError: (err) => {
      setFeedback(null);
      setActionError(err instanceof ApiProblemError ? err.detail : "Unable to create insurance plan.");
    },
  });

  const decideMutation = useMutation({
    mutationFn: (requestId: string) =>
      insuranceApi.recordDecision(requestId, {
        decision: decisionChoice,
        underwriter_notes: underwriterNotes.trim(),
        quoted_annual_premium_paise: quotedRupees.trim()
          ? rupeesToPaise(quotedRupees)
          : null,
      }),
    onSuccess: (updated) => {
      setActionError(null);
      setFeedback(
        `Underwriting decision recorded as ${updated.status.replace(/_/g, " ")} for ${updated.patient_namma_arogya_id}.`,
      );
      setDecidingId(null);
      setQuotedRupees("");
      setUnderwriterNotes("");
      refreshAll();
    },
    onError: (err) => {
      setFeedback(null);
      setActionError(
        err instanceof ApiProblemError
          ? err.detail
          : "Unable to record underwriting decision.",
      );
    },
  });

  async function handleLogout(allDevices: boolean) {
    try {
      if (allDevices) await authApi.logoutAll();
      else await authApi.logout();
    } finally {
      clearAuthMemory();
      const ev = allDevices ? "LOGOUT_ALL" : "LOGOUT";
      securityChannel.broadcast(ev);
      await securityChannel.applyLocalEvent(ev);
      securityChannel.acknowledgeBarrier();
      navigate("/login?portal=insurer", { replace: true });
    }
  }

  function handleCreatePlanSubmit(e: FormEvent) {
    e.preventDefault();
    createPlanMutation.mutate();
  }

  function handleDecisionSubmit(e: FormEvent, requestId: string) {
    e.preventDefault();
    decideMutation.mutate(requestId);
  }

  if (workspaceQuery.isLoading) {
    return (
      <PortalSkeleton
        label="Loading Health Insurance Portal..."
        themeClass="cs-insurance-theme"
      />
    );
  }

  if (workspaceQuery.isError) {
    const err = workspaceQuery.error;
    return (
      <main className="cs-auth-layout cs-insurance-theme">
        <section className="cs-card cs-auth-card">
          <span className="cs-badge">{t("insurance.badge")}</span>
          <h1>Health Insurance Portal Access Required</h1>
          <p className="cs-alert cs-alert-error" role="alert">
            {err instanceof ApiProblemError
              ? err.detail
              : "Sign in with a verified Health Insurer account to review underwriting requests."}
          </p>
          <button
            type="button"
            className="cs-btn cs-btn-secondary"
            onClick={() => void handleLogout(false)}
          >
            Return to Sign In
          </button>
        </section>
      </main>
    );
  }

  const ws = workspaceQuery.data!;
  const pendingCount = ws.underwriting_requests.filter(
    (r) => r.status === "pending_doctor_clearance" || r.status === "pending_insurer_review",
  ).length;
  const approvedCount = ws.underwriting_requests.filter(
    (r) => r.status === "eligible" || r.status === "eligible_with_waiting_period",
  ).length;

  return (
    <PortalShell
      themeClass="cs-insurance-theme"
      badgeLabel={t("insurance.badge")}
      subtitle={`${ws.insurer.company_name} · IRDAI ${ws.insurer.irdai_registration_number}`}
      navLabel="Insurance Portal Sections"
      sidebarTitle="Underwriting"
      activeId={activeTab}
      onSelect={setActiveTab}
      items={[
        {
          id: "queue",
          label: "Underwriting Queue",
          badge: ws.underwriting_requests.length,
          accent: "orange",
        },
        {
          id: "plans",
          label: "Policy Catalog",
          badge: ws.plans.length,
        },
      ]}
      onSignOut={() => void handleLogout(false)}
      onSignOutAll={() => void handleLogout(true)}
    >
        <section className="cs-card" data-testid="insurance-overview-card">
          <div className="cs-record-header">
            <div>
              <h1 style={{ margin: 0 }}>{ws.insurer.company_name}</h1>
              <p className="cs-muted" style={{ margin: "0.25rem 0 0" }}>
                Underwriter: <strong>{ws.insurer.underwriter_full_name}</strong> · IRDAI:{" "}
                <span className="cs-contour-pill">{ws.insurer.irdai_registration_number}</span>
              </p>
            </div>
            <span
              className={`cs-status-pill ${
                ws.insurer.verification_status === "verified"
                  ? "cs-status-pill-ok"
                  : "cs-status-pill-warn"
              }`}
            >
              {ws.insurer.verification_status}
            </span>
          </div>

          <div className="cs-kpi-grid" style={{ marginTop: "1rem" }}>
            <div className="cs-kpi-card">
              <span className="cs-kpi-label">Active Plans</span>
              <span className="cs-kpi-value">{ws.plans.length}</span>
            </div>
            <div className="cs-kpi-card">
              <span className="cs-kpi-label">Consented Requests</span>
              <span className="cs-kpi-value">{ws.underwriting_requests.length}</span>
            </div>
            <div className="cs-kpi-card">
              <span className="cs-kpi-label">Awaiting Review</span>
              <span className="cs-kpi-value">{pendingCount}</span>
            </div>
            <div className="cs-kpi-card">
              <span className="cs-kpi-label">Quoted / Eligible</span>
              <span className="cs-kpi-value">{approvedCount}</span>
            </div>
          </div>

          <p className="cs-alert cs-alert-subtle" style={{ marginTop: "1rem" }}>
            <strong>Underwriting Boundary:</strong> Plans requiring zero active conditions can only
            be marked <em>eligible</em> when a treating doctor has cleared all active fractures or
            illnesses and issued a valid <code>cleared_no_active_conditions</code> certificate.
          </p>
        </section>

        {feedback && (
          <ToastBanner tone="info" message={feedback} onDismiss={() => setFeedback(null)} />
        )}
        {actionError && (
          <ToastBanner tone="error" message={actionError} onDismiss={() => setActionError(null)} />
        )}

        {activeTab === "queue" ? (
          <section className="cs-card" data-testid="insurance-queue-section">
            <h2>Consented Underwriting Queue</h2>
            {ws.underwriting_requests.length === 0 ? (
              <EmptyState
                title="No underwriting applications yet"
                description="Patients who grant explicit consent to your plans appear here alongside their doctor-verified clearance status."
              />
            ) : (
              <div className="cs-record-list">
                {ws.underwriting_requests.map((reqItem) => {
                  const canDecide =
                    reqItem.patient_consent_granted &&
                    reqItem.status !== "consent_revoked";
                  const isClear = reqItem.clearance_status === "cleared_no_active_conditions";
                  return (
                    <article key={reqItem.id} className="cs-record-item">
                      <div className="cs-record-header">
                        <div>
                          <strong>{reqItem.patient_name}</strong>{" "}
                          <span className="cs-contour-pill">
                            {reqItem.patient_namma_arogya_id}
                          </span>
                          <div className="cs-muted" style={{ fontSize: "0.86rem" }}>
                            Plan: <strong>{reqItem.plan_name ?? "General Underwriting"}</strong>
                          </div>
                        </div>
                        <span
                          className={`cs-status-pill ${
                            reqItem.status === "eligible"
                              ? "cs-status-pill-ok"
                              : reqItem.status === "declined" || reqItem.status === "consent_revoked"
                                ? "cs-status-pill-danger"
                                : "cs-status-pill-warn"
                          }`}
                        >
                          {reqItem.status.replace(/_/g, " ")}
                        </span>
                      </div>

                      <div className="cs-grid-2" style={{ marginTop: "0.5rem", fontSize: "0.88rem" }}>
                        <div>
                          <span className="cs-muted">Doctor Clearance Certificate: </span>
                          <strong>{reqItem.certificate_number ?? "Not yet issued"}</strong>
                        </div>
                        <div>
                          <span className="cs-muted">Clinical Clearance Status: </span>
                          <span
                            className={`cs-status-pill ${
                              isClear ? "cs-status-pill-ok" : "cs-status-pill-warn"
                            }`}
                          >
                            {reqItem.clearance_status
                              ? reqItem.clearance_status.replace(/_/g, " ")
                              : "pending"}
                          </span>
                        </div>
                        {reqItem.doctor_name && (
                          <div>
                            <span className="cs-muted">Certifying Clinician: </span>
                            {reqItem.doctor_name} ({reqItem.clinic_name})
                          </div>
                        )}
                        {reqItem.unresolved_conditions_count !== null && (
                          <div>
                            <span className="cs-muted">Unresolved Active Conditions: </span>
                            <strong>{reqItem.unresolved_conditions_count}</strong>
                          </div>
                        )}
                        {reqItem.quoted_annual_premium_paise !== null && (
                          <div>
                            <span className="cs-muted">Quoted Annual Premium: </span>
                            <strong>{formatInrPaise(reqItem.quoted_annual_premium_paise)}</strong>
                          </div>
                        )}
                      </div>

                      {reqItem.underwriter_notes && (
                        <p className="cs-muted" style={{ margin: "0.55rem 0 0", fontSize: "0.87rem" }}>
                          Underwriter notes: {reqItem.underwriter_notes}
                        </p>
                      )}

                      {canDecide && decidingId !== reqItem.id && (
                        <div className="cs-action-row" style={{ marginTop: "0.75rem" }}>
                          <button
                            type="button"
                            className="cs-btn cs-btn-secondary"
                            onClick={() => {
                              setDecidingId(reqItem.id);
                              setDecisionChoice(isClear ? "eligible" : "deferred_active_condition");
                              setQuotedRupees("");
                              setUnderwriterNotes("");
                            }}
                          >
                            Record Underwriting Decision
                          </button>
                        </div>
                      )}

                      {decidingId === reqItem.id && (
                        <DraftForm
                          draft="decision" context={reqItem.id}
                          fields={{
                            decisionChoice: [decisionChoice, setDecisionChoice],
                            quotedRupees: [quotedRupees, setQuotedRupees],
                            underwriterNotes: [underwriterNotes, setUnderwriterNotes],
                          }}
                          onSubmit={(e) => handleDecisionSubmit(e, reqItem.id)}
                          className="cs-form cs-form-animate"
                          style={{ marginTop: "0.85rem" }}
                        >
                          <div className="cs-grid-2">
                            <label className="cs-field" htmlFor={`decision-${reqItem.id}`}>
                              <span>Decision</span>
                              <select
                                id={`decision-${reqItem.id}`}
                                value={decisionChoice}
                                onChange={(e) =>
                                  setDecisionChoice(e.target.value as UnderwritingDecision)
                                }
                              >
                                <option value="eligible">Eligible (Standard Issue)</option>
                                <option value="eligible_with_waiting_period">
                                  Eligible with Waiting Period
                                </option>
                                <option value="deferred_active_condition">
                                  Deferred (Active Condition Present)
                                </option>
                                <option value="declined">Declined</option>
                              </select>
                            </label>
                            <label className="cs-field" htmlFor={`quote-${reqItem.id}`}>
                              <span>Quoted Annual Premium (INR, optional)</span>
                              <input
                                id={`quote-${reqItem.id}`}
                                type="number"
                                min="0"
                                step="1"
                                placeholder="e.g., 9500"
                                value={quotedRupees}
                                onChange={(e) => setQuotedRupees(e.target.value)}
                              />
                            </label>
                          </div>
                          <label className="cs-field" htmlFor={`notes-${reqItem.id}`}>
                            <span>Underwriter remarks</span>
                            <input
                              id={`notes-${reqItem.id}`}
                              required
                              minLength={3}
                              placeholder="Clearance certificate verified; standard terms approved."
                              value={underwriterNotes}
                              onChange={(e) => setUnderwriterNotes(e.target.value)}
                            />
                          </label>
                          <div className="cs-action-row">
                            <button
                              type="submit"
                              className="cs-btn cs-btn-primary"
                              disabled={decideMutation.isPending}
                            >
                              <ActionLabel pending={decideMutation.isPending} idle="Submit Decision" busy="Saving..." />
                            </button>
                            <button
                              type="button"
                              className="cs-btn cs-btn-quiet"
                              onClick={() => setDecidingId(null)}
                            >
                              Cancel
                            </button>
                          </div>
                        </DraftForm>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        ) : (
          <div style={{ display: "grid", gap: "1.2rem" }}>
            <section className="cs-card" data-testid="insurance-create-plan-card">
              <h2>Publish Health Insurance Plan</h2>
              <DraftForm
                draft="plan"
                fields={{
                  planCode: [planCode, setPlanCode],
                  planName: [planName, setPlanName],
                  sumInsuredRupees: [sumInsuredRupees, setSumInsuredRupees],
                  premiumRupees: [premiumRupees, setPremiumRupees],
                  waitingDays: [waitingDays, setWaitingDays],
                }} onSubmit={handleCreatePlanSubmit} className="cs-form">
                <div className="cs-grid-2">
                  <label className="cs-field" htmlFor="ins-plan-code">
                    <span>Plan code</span>
                    <input
                      id="ins-plan-code"
                      name="plan_code"
                      required
                      minLength={2}
                      placeholder="AROGYA-SHIELD-5L"
                      value={planCode}
                      onChange={(e) => setPlanCode(e.target.value)}
                    />
                  </label>
                  <label className="cs-field" htmlFor="ins-plan-name">
                    <span>Plan name</span>
                    <input
                      id="ins-plan-name"
                      name="plan_name"
                      required
                      minLength={3}
                      placeholder="Suraksha Individual Health Shield 5L"
                      value={planName}
                      onChange={(e) => setPlanName(e.target.value)}
                    />
                  </label>
                  <label className="cs-field" htmlFor="ins-sum-insured">
                    <span>Sum insured (INR)</span>
                    <input
                      id="ins-sum-insured"
                      type="number"
                      min="1000"
                      required
                      value={sumInsuredRupees}
                      onChange={(e) => setSumInsuredRupees(e.target.value)}
                    />
                  </label>
                  <label className="cs-field" htmlFor="ins-base-premium">
                    <span>Base annual premium (INR)</span>
                    <input
                      id="ins-base-premium"
                      type="number"
                      min="100"
                      required
                      value={premiumRupees}
                      onChange={(e) => setPremiumRupees(e.target.value)}
                    />
                  </label>
                  <label className="cs-field" htmlFor="ins-waiting-days">
                    <span>Initial waiting period (days)</span>
                    <input
                      id="ins-waiting-days"
                      type="number"
                      min="0"
                      max="1460"
                      value={waitingDays}
                      onChange={(e) => setWaitingDays(e.target.value)}
                    />
                  </label>
                </div>

                <label className="cs-inline-checkbox">
                  <input
                    type="checkbox"
                    checked={requiresZeroActive}
                    onChange={(e) => setRequiresZeroActive(e.target.checked)}
                  />
                  <span>
                    Require doctor-issued <code>cleared_no_active_conditions</code> certificate before
                    issuing standard coverage
                  </span>
                </label>

                <button
                  type="submit"
                  className="cs-btn cs-btn-primary"
                  disabled={createPlanMutation.isPending}
                >
                  <ActionLabel pending={createPlanMutation.isPending} idle="Create Plan" busy="Publishing plan..." />
                </button>
              </DraftForm>
            </section>

            <section className="cs-card">
              <h2>Published Plans</h2>
              {ws.plans.length === 0 ? (
                <EmptyState
                  title="No plans published yet"
                  description="Create your first health insurance plan above so consented patients can apply for underwriting."
                />
              ) : (
                <div className="cs-record-list">
                  {ws.plans.map((plan) => (
                    <article key={plan.id} className="cs-record-item">
                      <div className="cs-record-header">
                        <div>
                          <strong>{plan.plan_name}</strong>{" "}
                          <span className="cs-contour-pill">{plan.plan_code}</span>
                        </div>
                        <span className="cs-status-pill cs-status-pill-ok">{plan.status}</span>
                      </div>
                      <p className="cs-muted" style={{ margin: 0, fontSize: "0.88rem" }}>
                        Sum Insured: <strong>{formatInrPaise(plan.sum_insured_paise)}</strong> · Base
                        Premium: <strong>{formatInrPaise(plan.base_annual_premium_paise)}/yr</strong>{" "}
                        · Waiting Period: {plan.waiting_period_days} days · Zero Active Conditions
                        Required: {plan.requires_zero_active_conditions ? "Yes" : "No"}
                      </p>
                    </article>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}
    </PortalShell>
  );
}
