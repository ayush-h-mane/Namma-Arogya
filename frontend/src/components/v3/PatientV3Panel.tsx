import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";

import { EmptyState } from "../EmptyState";
import { ToastBanner } from "../ToastBanner";
import { ApiProblemError } from "../../lib/apiClient";
import { queryKeys } from "../../lib/queryKeys";
import { formatInrPaise, patientV3Api, type FamilyRelationship } from "../../lib/v3ApiClient";

export function PatientV3Panel() {
  const queryClient = useQueryClient();

  const [depId, setDepId] = useState("");
  const [relationship, setRelationship] = useState<FamilyRelationship>("child");
  const [canView, setCanView] = useState(true);
  const [canEmergency, setCanEmergency] = useState(true);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const familyQuery = useQuery({
    queryKey: queryKeys.portal.family(),
    queryFn: ({ signal }) => patientV3Api.listFamily(signal),
    retry: false,
  });

  const otpsQuery = useQuery({
    queryKey: queryKeys.portal.consentOtps(),
    queryFn: ({ signal }) => patientV3Api.listConsentOtps(signal),
    retry: false,
  });

  const overridesQuery = useQuery({
    queryKey: queryKeys.portal.emergencyOverrides(),
    queryFn: ({ signal }) => patientV3Api.listEmergencyOverrides(signal),
    retry: false,
  });

  const notifsQuery = useQuery({
    queryKey: queryKeys.portal.notifications(),
    queryFn: ({ signal }) => patientV3Api.listNotifications(signal),
    retry: false,
  });

  const pharmacyBillsQuery = useQuery({
    queryKey: queryKeys.portal.pharmacyBills(),
    queryFn: ({ signal }) => patientV3Api.listPharmacyBills(signal),
    retry: false,
  });

  const referralsQuery = useQuery({
    queryKey: queryKeys.portal.referrals(),
    queryFn: ({ signal }) => patientV3Api.listReferrals(signal),
    retry: false,
  });

  const createFamilyMutation = useMutation({
    mutationFn: () =>
      patientV3Api.createFamilyLink({
        dependent_namma_arogya_id: depId.trim(),
        relationship,
        can_view_records: canView,
        can_approve_emergency: canEmergency,
      }),
    onSuccess: (link) => {
      setActionError(null);
      setFeedback(`Linked dependent ${link.dependent_full_name} (${link.relationship}).`);
      setDepId("");
      void queryClient.invalidateQueries({ queryKey: queryKeys.portal.family() });
    },
    onError: (err) => {
      setFeedback(null);
      setActionError(
        err instanceof ApiProblemError ? err.detail : "Unable to link family member.",
      );
    },
  });

  const revokeFamilyMutation = useMutation({
    mutationFn: (linkId: string) => patientV3Api.revokeFamilyLink(linkId),
    onSuccess: () => {
      setActionError(null);
      setFeedback("Family link revoked.");
      void queryClient.invalidateQueries({ queryKey: queryKeys.portal.family() });
    },
    onError: (err) => {
      setFeedback(null);
      setActionError(
        err instanceof ApiProblemError ? err.detail : "Unable to revoke family link.",
      );
    },
  });

  const markReadMutation = useMutation({
    mutationFn: (notificationId: string) => patientV3Api.markNotificationRead(notificationId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.portal.notifications() });
    },
  });

  function handleLinkSubmit(e: FormEvent) {
    e.preventDefault();
    createFamilyMutation.mutate();
  }

  return (
    <div style={{ display: "grid", gap: "1.2rem" }} data-testid="patient-v3-family-panel">
      {feedback && (
        <ToastBanner tone="info" message={feedback} onDismiss={() => setFeedback(null)} />
      )}
      {actionError && (
        <ToastBanner tone="error" message={actionError} onDismiss={() => setActionError(null)} />
      )}

      <section className="cs-card">
        <h2>Write-Consent OTPs &amp; Notifications</h2>
        <p className="cs-muted">
          When a treating doctor requests write consent, share the 6-digit OTP below verbally to
          authorize consultation updates.
        </p>

        {(otpsQuery.data?.items ?? []).length === 0 ? (
          <p className="cs-muted">No pending or recent consent OTP requests.</p>
        ) : (
          <div className="cs-record-list" style={{ marginBottom: "1rem" }}>
            {otpsQuery.data!.items.map((otp) => (
              <article key={otp.id} className="cs-record-item">
                <div className="cs-record-header">
                  <div>
                    <strong>OTP: {otp.otp_code_preview}</strong> · {otp.doctor_name} (
                    {otp.clinic_name})
                    <div className="cs-muted" style={{ fontSize: "0.84rem" }}>
                      Purpose: {otp.purpose} · Expires{" "}
                      {new Date(otp.expires_at).toLocaleString()}
                    </div>
                  </div>
                  <span
                    className={`cs-status-pill ${
                      otp.status === "verified" ? "cs-status-pill-ok" : "cs-status-pill-warn"
                    }`}
                  >
                    {otp.status}
                  </span>
                </div>
              </article>
            ))}
          </div>
        )}

        <h3>Notifications ({notifsQuery.data?.items.length ?? 0})</h3>
        {(notifsQuery.data?.items ?? []).length === 0 ? (
          <p className="cs-muted">No alerts right now.</p>
        ) : (
          <div className="cs-record-list">
            {notifsQuery.data!.items.map((n) => (
              <article key={n.id} className="cs-record-item">
                <div className="cs-record-header">
                  <div>
                    <strong>{n.title}</strong> <span className="cs-contour-pill">{n.category}</span>
                    <div className="cs-muted" style={{ fontSize: "0.86rem" }}>
                      {n.message}
                    </div>
                  </div>
                  {!n.is_read && (
                    <button
                      type="button"
                      className="cs-btn cs-btn-quiet"
                      onClick={() => markReadMutation.mutate(n.id)}
                    >
                      Mark Read
                    </button>
                  )}
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="cs-card">
        <h2>Family &amp; Dependent Links</h2>
        <form onSubmit={handleLinkSubmit} className="cs-form" style={{ marginBottom: "1rem" }}>
          <div className="cs-grid-2">
            <label className="cs-field" htmlFor="fam-dep-id">
              <span>Dependent Patient ID</span>
              <input
                id="fam-dep-id"
                required
                minLength={6}
                placeholder="NA-XXXX-XXXX-C"
                value={depId}
                onChange={(e) => setDepId(e.target.value)}
              />
            </label>
            <label className="cs-field" htmlFor="fam-rel">
              <span>Relationship</span>
              <select
                id="fam-rel"
                value={relationship}
                onChange={(e) => setRelationship(e.target.value as FamilyRelationship)}
              >
                <option value="child">Child</option>
                <option value="parent">Parent</option>
                <option value="spouse">Spouse</option>
                <option value="guardian">Guardian</option>
                <option value="other">Other</option>
              </select>
            </label>
          </div>
          <div className="cs-action-row">
            <label className="cs-inline-checkbox">
              <input
                type="checkbox"
                checked={canView}
                onChange={(e) => setCanView(e.target.checked)}
              />
              <span>Can view records</span>
            </label>
            <label className="cs-inline-checkbox">
              <input
                type="checkbox"
                checked={canEmergency}
                onChange={(e) => setCanEmergency(e.target.checked)}
              />
              <span>Can approve emergency access</span>
            </label>
          </div>
          <button
            type="submit"
            className="cs-btn cs-btn-primary"
            disabled={createFamilyMutation.isPending}
          >
            {createFamilyMutation.isPending ? "Linking..." : "Link Family Member"}
          </button>
        </form>

        {(familyQuery.data?.items ?? []).length === 0 ? (
          <EmptyState
            title="No family members linked"
            description="Link children, parents, or spouses by their Namma Arogya Patient ID."
          />
        ) : (
          <div className="cs-record-list">
            {familyQuery.data!.items.map((link) => (
              <article key={link.id} className="cs-record-item">
                <div className="cs-record-header">
                  <div>
                    <strong>{link.dependent_full_name}</strong>{" "}
                    <span className="cs-contour-pill">{link.dependent_namma_arogya_id}</span>
                    <div className="cs-muted" style={{ fontSize: "0.85rem" }}>
                      Relationship: {link.relationship} · Status: {link.status}
                    </div>
                  </div>
                  {link.status === "active" && (
                    <button
                      type="button"
                      className="cs-btn cs-btn-quiet"
                      onClick={() => revokeFamilyMutation.mutate(link.id)}
                    >
                      Revoke Link
                    </button>
                  )}
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="cs-card">
        <h2>Emergency Override Audit Alerts &amp; Specialist Referrals</h2>
        {(overridesQuery.data?.items ?? []).length > 0 && (
          <div className="cs-record-list" style={{ marginBottom: "1rem" }}>
            {overridesQuery.data!.items.map((ov) => (
              <article key={ov.id} className="cs-record-item">
                <strong>Emergency Override ({ov.clinical_urgency})</strong> — {ov.doctor_name} (
                {ov.clinic_name})
                <div className="cs-muted" style={{ fontSize: "0.85rem" }}>
                  Reason: {ov.override_reason} · {new Date(ov.created_at).toLocaleString()}
                </div>
              </article>
            ))}
          </div>
        )}

        <h3>Specialist Referrals ({referralsQuery.data?.items.length ?? 0})</h3>
        {(referralsQuery.data?.items ?? []).length === 0 ? (
          <p className="cs-muted">No cross-clinic referrals recorded.</p>
        ) : (
          <div className="cs-record-list" style={{ marginBottom: "1rem" }}>
            {referralsQuery.data!.items.map((rf) => (
              <article key={rf.id} className="cs-record-item">
                <div className="cs-record-header">
                  <div>
                    <strong>{rf.target_specialty}</strong> ({rf.urgency}) · From{" "}
                    {rf.from_clinic_name}
                    {rf.to_clinic_name ? ` -> ${rf.to_clinic_name}` : ""}
                    <div className="cs-muted" style={{ fontSize: "0.85rem" }}>
                      {rf.reason}
                    </div>
                  </div>
                  <span className="cs-status-pill">{rf.status}</span>
                </div>
              </article>
            ))}
          </div>
        )}

        <h3>Pharmacy Bills &amp; GST Receipts ({pharmacyBillsQuery.data?.items.length ?? 0})</h3>
        {(pharmacyBillsQuery.data?.items ?? []).length === 0 ? (
          <p className="cs-muted">No pharmacy bills issued yet.</p>
        ) : (
          <div className="cs-record-list">
            {pharmacyBillsQuery.data!.items.map((pb) => (
              <article key={pb.id} className="cs-record-item">
                <div className="cs-record-header">
                  <div>
                    <strong>{pb.invoice_number}</strong> · {pb.clinic_name} ·{" "}
                    <strong>{formatInrPaise(pb.total_paise)}</strong>
                    <div className="cs-muted" style={{ fontSize: "0.84rem" }}>
                      {pb.items.length} item(s) · {new Date(pb.created_at).toLocaleDateString()}
                    </div>
                  </div>
                  <span
                    className={`cs-status-pill ${
                      pb.status === "paid" ? "cs-status-pill-ok" : "cs-status-pill-warn"
                    }`}
                  >
                    {pb.status}
                  </span>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
