import { LoadError } from "../components/LoadError";
import { InlineSkeleton } from "../components/InlineSkeleton";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { EmptyState } from "../components/EmptyState";
import { PaginationControls } from "../components/PaginationControls";
import { PortalShell } from "../components/PortalShell";
import { PortalSkeleton } from "../components/PortalSkeleton";
import { SelectionBar } from "../components/SelectionBar";
import { ToastBanner } from "../components/ToastBanner";
import { ApiProblemError, authApi } from "../lib/apiClient";
import { clearAuthMemory } from "../lib/authMemory";
import { useUrlTabState } from "../lib/navigationHistory";
import { queryKeys } from "../lib/queryKeys";
import type { SecurityChannelController } from "../lib/securityChannel";
import { platformApi, type PlatformVerificationEntityType } from "../lib/v3ApiClient";

interface PlatformPortalPageProps {
  securityChannel: SecurityChannelController;
}

type PlatformTab = "verifications" | "security" | "rbac";
type EntityFilter = "all" | PlatformVerificationEntityType;
type SeverityFilter = "all" | "critical" | "high" | "medium" | "low";

const PLATFORM_TABS: readonly PlatformTab[] = ["verifications", "security", "rbac"];

export function PlatformPortalPage({ securityChannel }: PlatformPortalPageProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [activeTab, setActiveTab] = useUrlTabState<PlatformTab>("verifications", PLATFORM_TABS);
  const [entityFilter, setEntityFilter] = useState<EntityFilter>("all");
  const [severityFilter, setSeverityFilter] = useState<SeverityFilter>("all");
  const [eventsPage, setEventsPage] = useState(1);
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

  const siemQuery = useQuery({
    queryKey: queryKeys.platform.siemSummary(),
    queryFn: ({ signal }) => platformApi.getSiemSummary(signal),
    enabled: Boolean(workspaceQuery.data?.admin && activeTab === "security"),
    retry: false,
  });

  const rbacQuery = useQuery({
    queryKey: queryKeys.platform.rbacMatrix(),
    queryFn: ({ signal }) => platformApi.getRbacMatrix(signal),
    enabled: Boolean(workspaceQuery.data?.admin && activeTab === "rbac"),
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

  const resolveEventMutation = useMutation({
    mutationFn: (eventId: string) => platformApi.resolveSecurityEvent(eventId),
    onMutate: async (eventId) => {
      const eventsKey = queryKeys.platform.securityEvents();
      await queryClient.cancelQueries({ queryKey: eventsKey });
      const previous = queryClient.getQueryData<{ items: Array<{ id: string; resolved_at: string | null }> }>(eventsKey);
      if (previous) {
        queryClient.setQueryData(eventsKey, {
          ...previous,
          items: previous.items.map((ev) =>
            ev.id === eventId ? { ...ev, resolved_at: new Date().toISOString() } : ev,
          ),
        });
      }
      return { previous, eventsKey };
    },
    onSuccess: (ev) => {
      setActionError(null);
      setFeedback(`Security event "${ev.event_type}" marked resolved.`);
      void queryClient.invalidateQueries({ queryKey: queryKeys.platform.all() });
    },
    onError: (err, _eventId, context) => {
      if (context?.previous && context.eventsKey) {
        queryClient.setQueryData(context.eventsKey, context.previous);
      }
      setFeedback(null);
      setActionError(err instanceof ApiProblemError ? err.detail : "Unable to resolve event.");
    },
  });

  const unblockIpMutation = useMutation({
    mutationFn: (ipAddress: string) => platformApi.unblockIpsIp(ipAddress),
    onSuccess: (res) => {
      setActionError(null);
      setFeedback(`IPS quarantine lifted for ${res.ip_address}.`);
      void queryClient.invalidateQueries({ queryKey: queryKeys.platform.siemSummary() });
    },
    onError: (err) => {
      setFeedback(null);
      setActionError(err instanceof ApiProblemError ? err.detail : "Unable to unblock IP.");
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
  const filteredEvents = (securityQuery.data?.items ?? []).filter(
    (ev) => severityFilter === "all" || ev.severity === severityFilter,
  );
  const EVENTS_PAGE_SIZE = 10;
  const pagedEvents = filteredEvents.slice(
    (eventsPage - 1) * EVENTS_PAGE_SIZE,
    eventsPage * EVENTS_PAGE_SIZE,
  );
  const siem = siemQuery.data;

  return (
    <PortalShell
      themeClass="cs-platform-theme"
      badgeLabel={t("platform.badge")}
      subtitle={`${ws.admin.full_name} · Zero-PHI Governance & SIEM`}
      navLabel="Platform Governance Tabs"
      sidebarTitle="Governance"
      activeId={activeTab}
      onSelect={setActiveTab}
      items={[
        {
          id: "verifications",
          label: "Verification Queue",
          badge: verificationsQuery.data?.items.length ?? 0,
        },
        {
          id: "security",
          label: "SIEM & IDS/IPS",
          accent: "orange",
        },
        { id: "rbac", label: "RBAC Matrix" },
      ]}
      onSignOut={() => void handleLogout(false)}
      onSignOutAll={() => void handleLogout(true)}
    >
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
            zero-PHI SIEM, IDS/IPS, and RBAC posture without access to patient clinical records.
          </p>
        </section>

        {feedback && (
          <ToastBanner tone="info" message={feedback} onDismiss={() => setFeedback(null)} />
        )}
        {actionError && (
          <ToastBanner tone="error" message={actionError} onDismiss={() => setActionError(null)} />
        )}

        {activeTab === "verifications" && (
          <section className="cs-card" data-testid="platform-verifications-section">
            <div className="cs-record-header">
              <h2>Entity Verification Queue</h2>
              <SelectionBar
                variant="green"
                ariaLabel="Filter verification queue by entity"
                value={entityFilter}
                onChange={setEntityFilter}
                options={[
                  { id: "all", label: "all" },
                  { id: "clinic", label: "clinic" },
                  { id: "doctor", label: "doctor" },
                  { id: "staff", label: "staff" },
                  { id: "insurer", label: "insurer" },
                ]}
              />
            </div>

            {verificationsQuery.isLoading ? (
              <InlineSkeleton label="Loading verifications..." />
            ) : verificationsQuery.isError && !verificationsQuery.data ? (
              <LoadError retry={() => void verificationsQuery.refetch()} />
            ) : items.length === 0 ? (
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
        )}

        {activeTab === "security" && (
          <div style={{ display: "grid", gap: "1.2rem" }} data-testid="platform-security-section">
            {siemQuery.isLoading && <InlineSkeleton label="Loading security overview..." />}
            {siemQuery.isError && !siem && <LoadError retry={() => void siemQuery.refetch()} />}
            {siem && (
              <section className="cs-card" data-testid="platform-siem-summary">
                <h2>Live Security Posture, WAF &amp; IDS/IPS Telemetry</h2>
                <div className="cs-action-row" style={{ marginBottom: "0.9rem" }}>
                  <span className="cs-status-pill cs-status-pill-ok">
                    Edge WAF: {siem.posture.waf_managed ? "Managed Active" : "Off"}
                  </span>
                  <span
                    className={`cs-status-pill ${
                      siem.posture.ids_ips_active ? "cs-status-pill-ok" : "cs-status-pill-warn"
                    }`}
                  >
                    App IDS/IPS: {siem.posture.ids_ips_active ? "Enforcing" : "Disabled"}
                  </span>
                  <span
                    className={`cs-status-pill ${
                      siem.posture.field_encryption_active
                        ? "cs-status-pill-ok"
                        : "cs-status-pill-warn"
                    }`}
                  >
                    AES-256-GCM Field Crypto:{" "}
                    {siem.posture.field_encryption_active ? "Active" : "Dev Keyless"}
                  </span>
                  <span
                    className={`cs-status-pill ${
                      siem.posture.privileged_mfa_enforced
                        ? "cs-status-pill-ok"
                        : "cs-status-pill-warn"
                    }`}
                  >
                    Privileged TOTP MFA:{" "}
                    {siem.posture.privileged_mfa_enforced
                      ? "All Roles AAL2"
                      : siem.posture.doctor_mfa_enforced
                        ? "Doctors AAL2"
                        : "Opt-In"}
                  </span>
                </div>

                <div className="cs-kpi-grid">
                  <div className="cs-kpi-card">
                    <span className="cs-kpi-label">Requests Inspected</span>
                    <span className="cs-kpi-value">{siem.shield.total_inspected}</span>
                  </div>
                  <div className="cs-kpi-card">
                    <span className="cs-kpi-label">WAF Signature Blocks</span>
                    <span className="cs-kpi-value">{siem.shield.waf_blocked_count}</span>
                  </div>
                  <div className="cs-kpi-card">
                    <span className="cs-kpi-label">IDS Alerts</span>
                    <span className="cs-kpi-value">{siem.shield.ids_alerts_count}</span>
                  </div>
                  <div className="cs-kpi-card">
                    <span className="cs-kpi-label">IPS Quarantines Enforced</span>
                    <span className="cs-kpi-value">{siem.shield.ips_quarantined_blocks_count}</span>
                  </div>
                </div>

                {siem.shield.active_quarantined_ips.length > 0 && (
                  <div style={{ marginTop: "1rem" }}>
                    <h3>Active IPS Quarantined IPs</h3>
                    <div className="cs-record-list">
                      {siem.shield.active_quarantined_ips.map((blk) => (
                        <article key={blk.ip_address} className="cs-record-item">
                          <div className="cs-record-header">
                            <div>
                              <strong className="cs-contour-pill">{blk.ip_address}</strong> ·{" "}
                              {blk.reason}
                              <div className="cs-muted" style={{ fontSize: "0.84rem" }}>
                                Offenses: {blk.offense_count} · Until{" "}
                                {new Date(blk.blocked_until).toLocaleString()}
                              </div>
                            </div>
                            <button
                              type="button"
                              className="cs-btn cs-btn-secondary"
                              onClick={() => unblockIpMutation.mutate(blk.ip_address)}
                            >
                              Unblock IP
                            </button>
                          </div>
                        </article>
                      ))}
                    </div>
                  </div>
                )}
              </section>
            )}

            <section className="cs-card">
              <div className="cs-record-header">
                <h2>Zero-PHI Security Events</h2>
                <div className="cs-action-row">
                  {(["all", "critical", "high", "medium", "low"] as const).map((sev) => (
                    <button
                      key={sev}
                      type="button"
                      className={`cs-chip ${severityFilter === sev ? "cs-chip-active" : ""}`}
                      onClick={() => {
                        setSeverityFilter(sev);
                        setEventsPage(1);
                      }}
                    >
                      {sev}
                    </button>
                  ))}
                </div>
              </div>
              {securityQuery.isLoading ? (
                <InlineSkeleton label="Loading events..." />
              ) : securityQuery.isError && !securityQuery.data ? (
                <LoadError retry={() => void securityQuery.refetch()} />
              ) : filteredEvents.length === 0 ? (
                <EmptyState
                  title="No security events logged"
                  description="Platform security events, IDS/IPS alerts, and MFA failures appear here."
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
                        <th>Status / Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pagedEvents.map((ev) => (
                        <tr key={ev.id}>
                          <td>{new Date(ev.occurred_at).toLocaleString()}</td>
                          <td>{ev.event_type}</td>
                          <td>{ev.severity}</td>
                          <td className="cs-contour-pill">{ev.clinic_id ?? "global"}</td>
                          <td>
                            {ev.resolved_at ? (
                              <span className="cs-status-pill cs-status-pill-ok">Resolved</span>
                            ) : (
                              <button
                                type="button"
                                className="cs-btn cs-btn-quiet"
                                onClick={() => resolveEventMutation.mutate(ev.id)}
                              >
                                Mark Resolved
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <PaginationControls
                    page={eventsPage}
                    pageSize={EVENTS_PAGE_SIZE}
                    total={filteredEvents.length}
                    onPageChange={setEventsPage}
                    label="security events"
                  />
                </div>
              )}
            </section>
          </div>
        )}

        {activeTab === "rbac" && (
          <section className="cs-card" data-testid="platform-rbac-section">
            <h2>10-Role RBAC Isolation &amp; Permission Matrix</h2>
            <p className="cs-muted">
              Declarative least-privilege grants across Namma Arogya&apos;s{" "}
              {rbacQuery.data?.roles.length ?? 10} isolated portals (
              {rbacQuery.data?.total_permissions ?? 0} enforced capabilities).
            </p>
            {!rbacQuery.data ? (
              rbacQuery.isError ? <LoadError retry={() => void rbacQuery.refetch()} /> : <InlineSkeleton label="Loading access permissions..." />
            ) : (
              <div className="cs-table-wrap">
                <table className="cs-rx-table">
                  <thead>
                    <tr>
                      <th>Role</th>
                      <th>PHI Access Boundary</th>
                      <th>Enforced Capabilities</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rbacQuery.data.roles.map((r) => (
                      <tr key={r.role}>
                        <td>
                          <strong>{r.role}</strong>
                        </td>
                        <td>
                          <span
                            className={`cs-status-pill ${
                              r.zero_phi_boundary ? "cs-status-pill-ok" : "cs-status-pill-warn"
                            }`}
                          >
                            {r.zero_phi_boundary ? "Zero-PHI Enforced" : "Consent/Role Scoped"}
                          </span>
                        </td>
                        <td className="cs-contour-pill">{r.permissions.join(", ")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}
    </PortalShell>
  );
}
