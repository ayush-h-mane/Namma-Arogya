import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { EmptyState } from "../components/EmptyState";
import { PortalHeader } from "../components/PortalHeader";
import { PortalSkeleton } from "../components/PortalSkeleton";
import { ToastBanner } from "../components/ToastBanner";
import { ApiProblemError, authApi } from "../lib/apiClient";
import { clearAuthMemory } from "../lib/authMemory";
import { queryKeys } from "../lib/queryKeys";
import type { SecurityChannelController } from "../lib/securityChannel";
import { platformApi, type PlatformVerificationEntityType } from "../lib/v3ApiClient";

interface PlatformPortalPageProps {
  securityChannel: SecurityChannelController;
}

type PlatformTab = "verifications" | "security";
type EntityFilter = "all" | PlatformVerificationEntityType;

export function PlatformPortalPage({ securityChannel }: PlatformPortalPageProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [activeTab, setActiveTab] = useState<PlatformTab>("verifications");
  const [entityFilter, setEntityFilter] = useState<EntityFilter>("all");
  const [feedback, setFeedback] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const workspaceQuery = useQuery({
    queryKey: queryKeys.platform.workspace(),
    queryFn: ({ signal }) => platformApi.getWorkspace(signal),
    retry: false,
  });

  const verificationsQuery = useQuery({
    queryKey: queryKeys.platform.verifications(),
    queryFn: ({ signal }) => platformApi.listVerifications(signal),
    enabled: Boolean(workspaceQuery.data?.admin),
    retry: false,
  });

  const securityQuery = useQuery({
    queryKey: queryKeys.platform.securityEvents(),
    queryFn: ({ signal }) => platformApi.listSecurityEvents(signal),
    enabled: Boolean(workspaceQuery.data?.admin && activeTab === "security"),
    retry: false,
  });

  const reviewMutation = useMutation({
    mutationFn: (payload: {
      entity_type: PlatformVerificationEntityType;
      entity_id: string;
      decision: "verified" | "suspended";
    }) => platformApi.reviewVerification(payload),
    onSuccess: (updated) => {
      setActionError(null);
      setFeedback(`${updated.entity_type} "${updated.label}" marked ${updated.status}.`);
      void queryClient.invalidateQueries({ queryKey: queryKeys.platform.all() });
    },
    onError: (err) => {
      setFeedback(null);
      setActionError(
        err instanceof ApiProblemError ? err.detail : "Unable to update verification status.",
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
      navigate("/login?portal=platform_admin", { replace: true });
    }
  }

  if (workspaceQuery.isLoading) {
    return (
      <PortalSkeleton
        label="Loading Platform Admin Governance Portal..."
        themeClass="cs-platform-theme"
      />
    );
  }

  if (workspaceQuery.isError) {
    const err = workspaceQuery.error;
    return (
      <main className="cs-auth-layout cs-platform-theme">
        <section className="cs-card cs-auth-card">
          <span className="cs-badge">{t("platform.badge")}</span>
          <h1>Platform Governance Access Required</h1>
          <p className="cs-alert cs-alert-error" role="alert">
            {err instanceof ApiProblemError
              ? err.detail
              : "Sign in with an active Platform Admin account."}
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
  const items = (verificationsQuery.data?.items ?? []).filter(
    (item) => entityFilter === "all" || item.entity_type === entityFilter,
  );

  return (
    <div className="cs-shell cs-platform-theme">
      <PortalHeader
        badgeLabel={t("platform.badge")}
        subtitle={`${ws.admin.full_name} · Zero-PHI Governance`}
        onSignOut={() => void handleLogout(false)}
        onSignOutAll={() => void handleLogout(true)}
      />

      <main className="cs-main">
        <section className="cs-card" data-testid="platform-overview-card">
          <h1 style={{ margin: "0 0 0.75rem" }}>Namma Arogya Platform Governance</h1>
          <div className="cs-kpi-grid">
            <div className="cs-kpi-card">
              <span className="cs-kpi-label">Active / Total Clinics</span>
              <span className="cs-kpi-value">
                {ws.active_clinics} / {ws.total_clinics}
              </span>
            </div>
            <div className="cs-kpi-card">
              <span className="cs-kpi-label">Verified Doctors</span>
              <span className="cs-kpi-value">{ws.verified_doctors}</span>
            </div>
            <div className="cs-kpi-card">
              <span className="cs-kpi-label">Verified Care Staff</span>
              <span className="cs-kpi-value">{ws.verified_staff}</span>
            </div>
            <div className="cs-kpi-card">
              <span className="cs-kpi-label">Open Security Events</span>
              <span className="cs-kpi-value">{ws.open_security_events}</span>
            </div>
            <div className="cs-kpi-card">
              <span className="cs-kpi-label">Emergency Overrides (24h)</span>
              <span className="cs-kpi-value">{ws.emergency_overrides_24h}</span>
            </div>
          </div>
          <p className="cs-alert cs-alert-subtle" style={{ marginTop: "0.9rem" }}>
            Privacy boundary: Platform administrators verify institutional credentials and monitor
            zero-PHI security telemetry without access to patient clinical records.
          </p>
        </section>

        {feedback && (
          <ToastBanner tone="info" message={feedback} onDismiss={() => setFeedback(null)} />
        )}
        {actionError && (
          <ToastBanner tone="error" message={actionError} onDismiss={() => setActionError(null)} />
        )}

        <nav className="cs-tabs" aria-label="Platform Governance Tabs">
          <button
            type="button"
            className={`cs-tab-btn ${activeTab === "verifications" ? "cs-tab-btn-active" : ""}`}
            onClick={() => setActiveTab("verifications")}
          >
            Verification Queue ({verificationsQuery.data?.items.length ?? 0})
          </button>
          <button
            type="button"
            className={`cs-tab-btn ${activeTab === "security" ? "cs-tab-btn-active" : ""}`}
            onClick={() => setActiveTab("security")}
          >
            Security Telemetry
          </button>
        </nav>

        {activeTab === "verifications" ? (
          <section className="cs-card" data-testid="platform-verifications-section">
            <div className="cs-record-header">
              <h2>Entity Verification Queue</h2>
              <div className="cs-action-row">
                {(["all", "clinic", "doctor", "staff", "insurer"] as const).map((filterVal) => (
                  <button
                    key={filterVal}
                    type="button"
                    className={`cs-chip ${entityFilter === filterVal ? "cs-chip-active" : ""}`}
                    onClick={() => setEntityFilter(filterVal)}
                  >
                    {filterVal}
                  </button>
                ))}
              </div>
            </div>

            {items.length === 0 ? (
              <EmptyState
                title="No verification items in this filter"
                description="Clinics, doctors, staff, and IRDAI health insurers appear here for governance review."
              />
            ) : (
              <div className="cs-record-list">
                {items.map((item) => (
                  <article key={`${item.entity_type}-${item.entity_id}`} className="cs-record-item">
                    <div className="cs-record-header">
                      <div>
                        <strong>{item.label}</strong>{" "}
                        <span className="cs-contour-pill">{item.entity_type}</span>
                        <div className="cs-muted" style={{ fontSize: "0.86rem" }}>
                          {item.sublabel}
                          {item.license_or_registration
                            ? ` · Reg/License: ${item.license_or_registration}`
                            : ""}
                        </div>
                      </div>
                      <span
                        className={`cs-status-pill ${
                          item.status === "verified" || item.status === "active"
                            ? "cs-status-pill-ok"
                            : item.status === "suspended"
                              ? "cs-status-pill-danger"
                              : "cs-status-pill-warn"
                        }`}
                      >
                        {item.status}
                      </span>
                    </div>

                    <div className="cs-action-row" style={{ marginTop: "0.55rem" }}>
                      {item.status !== "verified" && item.status !== "active" && (
                        <button
                          type="button"
                          className="cs-btn cs-btn-secondary"
                          disabled={reviewMutation.isPending}
                          onClick={() =>
                            reviewMutation.mutate({
                              entity_type: item.entity_type,
                              entity_id: item.entity_id,
                              decision: "verified",
                            })
                          }
                        >
                          Verify Entity
                        </button>
                      )}
                      {item.status !== "suspended" && (
                        <button
                          type="button"
                          className="cs-btn cs-btn-quiet"
                          disabled={reviewMutation.isPending}
                          onClick={() =>
                            reviewMutation.mutate({
                              entity_type: item.entity_type,
                              entity_id: item.entity_id,
                              decision: "suspended",
                            })
                          }
                        >
                          Suspend
                        </button>
                      )}
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>
        ) : (
          <section className="cs-card" data-testid="platform-security-section">
            <h2>Zero-PHI Security Events</h2>
            {(securityQuery.data?.items ?? []).length === 0 ? (
              <EmptyState
                title="No security events logged"
                description="Platform security events and emergency override telemetry will appear here."
              />
            ) : (
              <div className="cs-table-wrap">
                <table className="cs-rx-table">
                  <thead>
                    <tr>
                      <th>Occurred At</th>
                      <th>Event Type</th>
                      <th>Severity</th>
                      <th>Clinic Scope</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {securityQuery.data!.items.map((ev) => (
                      <tr key={ev.id}>
                        <td>{new Date(ev.occurred_at).toLocaleString()}</td>
                        <td>{ev.event_type}</td>
                        <td>{ev.severity}</td>
                        <td className="cs-contour-pill">{ev.clinic_id ?? "global"}</td>
                        <td>{ev.resolved_at ? "Resolved" : "Open"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}
      </main>
    </div>
  );
}
