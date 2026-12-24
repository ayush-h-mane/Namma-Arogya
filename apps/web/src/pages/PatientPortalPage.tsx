import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router-dom";

import { ApiProblemError, authApi, portalApi } from "../lib/apiClient";
import { clearAuthMemory } from "../lib/authMemory";
import { switchAppLocale, type SupportedLocale } from "../lib/i18n";
import { queryKeys } from "../lib/queryKeys";
import type { SecurityChannelController } from "../lib/securityChannel";

interface PatientPortalPageProps {
  securityChannel: SecurityChannelController;
}

export function PatientPortalPage({ securityChannel }: PatientPortalPageProps) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [fullName, setFullName] = useState("");
  const [contactNumber, setContactNumber] = useState("");
  const [permanentAddress, setPermanentAddress] = useState("");
  const [preferredLocale, setPreferredLocale] = useState<SupportedLocale>("en");
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const profileQuery = useQuery({
    queryKey: queryKeys.portal.profile(),
    queryFn: ({ signal }) => portalApi.getProfile(signal),
    retry: false,
  });

  const accessLogsQuery = useQuery({
    queryKey: queryKeys.portal.accessLogs(),
    queryFn: ({ signal }) => portalApi.getAccessLogs(signal),
    enabled: Boolean(profileQuery.data?.patient_id),
    retry: false,
  });

  const revokeGrantMutation = useMutation({
    mutationFn: (grantId: string) => portalApi.revokeAccessGrant(grantId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.portal.accessLogs() });
    },
  });

  useEffect(() => {
    const profile = profileQuery.data;
    if (!profile) return;
    setFullName(profile.full_name);
    setContactNumber(profile.contact_number);
    setPermanentAddress(profile.permanent_address);
    setPreferredLocale(profile.preferred_locale);
  }, [profileQuery.data]);

  const updateMutation = useMutation({
    mutationFn: () =>
      portalApi.updateProfile({
        full_name: fullName.trim(),
        contact_number: contactNumber.trim(),
        permanent_address: permanentAddress.trim(),
        preferred_locale: preferredLocale,
      }),
    onSuccess: async (updated) => {
      setSaveError(null);
      setSaveMessage(t("portal.profileSaved"));
      queryClient.setQueryData(queryKeys.portal.profile(), updated);
      await switchAppLocale(updated.preferred_locale);
    },
    onError: (err) => {
      setSaveMessage(null);
      setSaveError(err instanceof ApiProblemError ? err.detail : "Unable to update profile.");
    },
  });

  async function handleCopyId() {
    const idValue = profileQuery.data?.namma_arogya_id;
    if (!idValue || typeof navigator === "undefined" || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(idValue);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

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
      // Clear local RAM state regardless of network result
    } finally {
      clearAuthMemory();
      queryClient.clear();
      navigate("/login", { replace: true });
    }
  }

  function handleSaveProfile(e: FormEvent) {
    e.preventDefault();
    setSaveMessage(null);
    setSaveError(null);
    updateMutation.mutate();
  }

  const profileError =
    profileQuery.error instanceof ApiProblemError ? profileQuery.error : null;

  return (
    <div className="cs-shell">
      <header className="cs-topbar">
        <div className="cs-topbar-brand">
          <strong>{t("app.name")}</strong>
          <span className="cs-badge">{t("portal.badge")}</span>
          <span className="cs-contour-pill">/portal/profile</span>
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
        {profileQuery.isLoading ? (
          <section className="cs-card">
            <p className="cs-muted">{t("portal.loading")}</p>
          </section>
        ) : profileError?.code === "PATIENT_PROFILE_NOT_FOUND" ? (
          <section className="cs-card">
            <h2>{t("portal.noProfileTitle")}</h2>
            <p className="cs-muted">{t("portal.noProfileBody")}</p>
            <div className="cs-topbar-actions">
              <Link to="/register" className="cs-btn cs-btn-primary cs-link-btn">
                {t("register.title")}
              </Link>
              <Link to="/login" className="cs-btn cs-btn-secondary cs-link-btn">
                {t("auth.backToSignIn")}
              </Link>
            </div>
          </section>
        ) : profileQuery.isError ? (
          <section className="cs-card">
            <p className="cs-alert cs-alert-error" role="alert">
              {profileError?.detail || "Unable to load patient profile. Please sign in again."}
            </p>
            <Link to="/login" className="cs-btn cs-btn-primary cs-link-btn">
              {t("auth.backToSignIn")}
            </Link>
          </section>
        ) : profileQuery.data ? (
          <>
            <section className="cs-card cs-patient-id-card" aria-label="Namma Arogya Patient ID">
              <div className="cs-patient-id-header">
                <div>
                  <span className="cs-badge">{t("portal.patientIdTitle")}</span>
                  <h1 className="cs-patient-id-value" data-testid="portal-namma-arogya-id">
                    {profileQuery.data.namma_arogya_id}
                  </h1>
                </div>
                <button
                  type="button"
                  className="cs-btn cs-btn-secondary"
                  onClick={() => void handleCopyId()}
                >
                  {copied ? t("portal.copiedId") : t("portal.copyId")}
                </button>
              </div>
              <p className="cs-muted">{t("portal.patientIdHint")}</p>
            </section>

            <section className="cs-card">
              <h2>{t("portal.profileTitle")}</h2>
              <p className="cs-muted">{t("portal.profileHint")}</p>

              <dl className="cs-meta-grid">
                <div>
                  <dt>{t("portal.emailReadOnly")}</dt>
                  <dd data-testid="portal-email">{profileQuery.data.email}</dd>
                </div>
                <div>
                  <dt>{t("portal.statusLabel")}</dt>
                  <dd>{profileQuery.data.status}</dd>
                </div>
                <div>
                  <dt>{t("portal.consentRecorded")}</dt>
                  <dd>
                    {(() => {
                      const latestConsent = profileQuery.data.consents[0];
                      return latestConsent
                        ? `${latestConsent.consent_version} (${
                            latestConsent.accepted ? "Accepted" : "Pending"
                          })`
                        : "Pending";
                    })()}
                  </dd>
                </div>
              </dl>

              <form onSubmit={handleSaveProfile} className="cs-form cs-profile-form">
                <label className="cs-field">
                  <span>{t("register.fullName")}</span>
                  <input
                    name="full_name"
                    type="text"
                    required
                    minLength={2}
                    maxLength={150}
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                  />
                </label>

                <label className="cs-field">
                  <span>{t("register.contactNumber")}</span>
                  <input
                    name="contact_number"
                    type="tel"
                    required
                    minLength={10}
                    maxLength={20}
                    value={contactNumber}
                    onChange={(e) => setContactNumber(e.target.value)}
                  />
                </label>

                <label className="cs-field">
                  <span>{t("register.permanentAddress")}</span>
                  <textarea
                    name="permanent_address"
                    required
                    minLength={5}
                    maxLength={500}
                    rows={3}
                    value={permanentAddress}
                    onChange={(e) => setPermanentAddress(e.target.value)}
                  />
                </label>

                <label className="cs-field">
                  <span>{t("app.languageLabel")}</span>
                  <select
                    name="preferred_locale"
                    value={preferredLocale}
                    onChange={(e) => setPreferredLocale(e.target.value as SupportedLocale)}
                  >
                    <option value="en">English</option>
                    <option value="kn">ಕನ್ನಡ (Kannada)</option>
                  </select>
                </label>

                {saveError && (
                  <p className="cs-alert cs-alert-error" role="alert">
                    {saveError}
                  </p>
                )}
                {saveMessage && <p className="cs-alert cs-alert-info">{saveMessage}</p>}

                <button
                  type="submit"
                  className="cs-btn cs-btn-primary"
                  disabled={updateMutation.isPending}
                >
                  {updateMutation.isPending ? t("portal.savingProfile") : t("portal.saveProfile")}
                </button>
              </form>
            </section>

            <section className="cs-card" data-testid="clinical-readonly-notice">
              <span className="cs-badge cs-badge-warn">Read-Only Policy</span>
              <h2>{t("portal.readOnlyClinicalTitle")}</h2>
              <p className="cs-muted">{t("portal.readOnlyClinicalBody")}</p>
            </section>

            {/* Slice 3: Audited Patient Access Transparency & Grant Revocation */}
            <section className="cs-card" data-testid="patient-access-transparency">
              <h2>{t("portal.accessLogsTitle")}</h2>
              <p className="cs-muted">{t("portal.accessLogsSubtitle")}</p>

              <h3 style={{ marginBottom: "0.5rem" }}>{t("portal.activeGrantsTitle")}</h3>
              {accessLogsQuery.data?.active_grants.length ? (
                <ul className="cs-member-list">
                  {accessLogsQuery.data.active_grants.map((g) => (
                    <li key={g.grant_id} className="cs-member-row">
                      <div>
                        <strong>{g.doctor_name}</strong> ({g.doctor_specialty} —{" "}
                        {g.doctor_registration_number})
                        <div className="cs-muted" style={{ fontSize: "0.85rem" }}>
                          {g.clinic_name}, {g.clinic_city} · Expires{" "}
                          {new Date(g.expires_at).toLocaleString()}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="cs-btn cs-btn-danger"
                        disabled={revokeGrantMutation.isPending}
                        onClick={() => revokeGrantMutation.mutate(g.grant_id)}
                      >
                        {revokeGrantMutation.isPending
                          ? t("portal.revokingGrant")
                          : t("portal.revokeGrant")}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="cs-muted">{t("portal.noActiveGrants")}</p>
              )}

              <h3 style={{ marginBottom: "0.5rem", marginTop: "1rem" }}>
                {t("portal.recentAccessTitle")}
              </h3>
              {accessLogsQuery.data?.access_logs.length ? (
                <ul className="cs-member-list">
                  {accessLogsQuery.data.access_logs.map((entry) => (
                    <li key={entry.audit_id} className="cs-member-row">
                      <div>
                        <strong>{entry.doctor_name ?? "Verified Clinician"}</strong>{" "}
                        <span className="cs-contour-pill">{entry.action}</span>
                        <div className="cs-muted" style={{ fontSize: "0.85rem" }}>
                          {entry.clinic_name ?? "Participating Clinic"}
                          {entry.clinic_city ? `, ${entry.clinic_city}` : ""}
                        </div>
                      </div>
                      <span className="cs-muted" style={{ fontSize: "0.82rem" }}>
                        {new Date(entry.occurred_at).toLocaleString()}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="cs-muted">{t("portal.noAccessLogs")}</p>
              )}
            </section>

            <section className="cs-card">
              <h2>{t("portal.upcomingTitle")}</h2>
              <p className="cs-muted">{t("portal.upcomingIntro")}</p>
              <ul className="cs-upcoming-grid">
                <li>{t("portal.upcomingSummary")}</li>
                <li>{t("portal.upcomingAppointments")}</li>
                <li>{t("portal.upcomingHistory")}</li>
                <li>{t("portal.upcomingSurgeries")}</li>
                <li>{t("portal.upcomingExaminations")}</li>
                <li>{t("portal.upcomingReports")}</li>
                <li>{t("portal.upcomingPrescriptions")}</li>
              </ul>
            </section>
          </>
        ) : null}

        <footer className="cs-zero-phi-note">{t("security.zeroPhiNotice")}</footer>
      </main>
    </div>
  );
}
