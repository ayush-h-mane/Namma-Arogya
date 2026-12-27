import { ActionLabel } from "../components/ActionLabel";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router-dom";

import { PortalHeader } from "../components/PortalHeader";
import { ProfileEditModal } from "../components/ProfileEditModal";
import { ToastBanner } from "../components/ToastBanner";
import { ApiProblemError, authApi, doctorApi } from "../lib/apiClient";
import { clearAuthMemory } from "../lib/authMemory";
import { queryKeys } from "../lib/queryKeys";
import type { SecurityChannelController } from "../lib/securityChannel";

interface DoctorClinicSelectPageProps {
  securityChannel: SecurityChannelController;
}

interface ConflictDetails {
  detail: string;
  activeClinicName?: string;
  activeClinicSlug?: string;
  expiresAt?: string;
}

export function DoctorClinicSelectPage({ securityChannel }: DoctorClinicSelectPageProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [conflict, setConflict] = useState<ConflictDetails | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [editProfileOpen, setEditProfileOpen] = useState(false);

  const meQuery = useQuery({
    queryKey: queryKeys.auth.me(),
    queryFn: ({ signal }) => authApi.me(signal),
    retry: false,
  });

  const startMutation = useMutation({
    mutationFn: (clinicId: string) => doctorApi.startClinicSession({ clinic_id: clinicId }),
    onSuccess: (res) => {
      setConflict(null);
      setError(null);
      void queryClient.invalidateQueries({ queryKey: queryKeys.auth.me() });
      navigate(`/c/${res.active_session.clinic_slug}/doctor`);
    },
    onError: (err) => {
      setInfo(null);
      if (err instanceof ApiProblemError && err.code === "ACTIVE_CLINIC_SESSION_EXISTS") {
        setError(null);
        setConflict({
          detail: err.detail,
          activeClinicName: err.activeClinicName,
          activeClinicSlug: err.activeClinicSlug,
          expiresAt: err.expiresAt,
        });
        void queryClient.invalidateQueries({ queryKey: queryKeys.auth.me() });
      } else {
        setConflict(null);
        setError(err instanceof ApiProblemError ? err.detail : "Unable to start clinic session.");
      }
    },
  });

  const endMutation = useMutation({
    mutationFn: () => doctorApi.endClinicSession(),
    onSuccess: (res) => {
      setConflict(null);
      setError(null);
      setInfo(res.message);
      void queryClient.invalidateQueries({ queryKey: queryKeys.auth.me() });
    },
    onError: (err) => {
      setError(err instanceof ApiProblemError ? err.detail : "Unable to end active clinic session.");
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
      // Clear local state regardless of upstream status
    } finally {
      clearAuthMemory();
      queryClient.clear();
      navigate("/login", { replace: true });
    }
  }

  const doctor = meQuery.data?.doctor_profile;
  const memberships = meQuery.data?.doctor_memberships ?? [];
  const activeSession = meQuery.data?.doctor_active_session ?? null;

  return (
    <div className="cs-shell cs-doctor-theme">
      <PortalHeader
        badgeLabel={t("doctor.badge")}
        subtitle={doctor ? `${doctor.full_name} · ${doctor.registration_number}` : undefined}
        onSignOut={() => void handleLogout(false)}
        onSignOutAll={() => void handleLogout(true)}
      />

      <main className="cs-main">
        {meQuery.isLoading ? (
          <section className="cs-skeleton-card" role="status" aria-live="polite">
            <div className="cs-skeleton-block" style={{ width: 160, height: 14 }} />
            <div className="cs-skeleton-block" style={{ width: "56%", height: 28 }} />
            <div className="cs-skeleton-block" style={{ width: "80%", height: 14 }} />
            <p className="cs-muted" style={{ margin: "0.25rem 0 0" }}>
              Loading doctor affiliations...
            </p>
          </section>
        ) : !meQuery.data?.is_verified_doctor || !doctor ? (
          <section className="cs-card" role="alert" data-testid="doctor-portal-denied">
            <h2>Verified Doctor Account Required</h2>
            <p className="cs-muted">
              This account is not provisioned as a verified Namma Arogya doctor. Sign out and choose
              the Patient Portal from the sign-in screen.
            </p>
            <button
              type="button"
              className="cs-btn cs-btn-primary"
              onClick={() => void handleLogout(false)}
            >
              {t("auth.signOut")}
            </button>
          </section>
        ) : (
          <>
            <section className="cs-card">
              <div className="cs-section-header">
                <span className="cs-badge">{doctor.registration_number}</span>
                {meQuery.data.aal === "aal2" ? (
                  <span className="cs-badge">2FA Verified (AAL2)</span>
                ) : (
                  <Link to="/auth/mfa" className="cs-btn cs-btn-quiet cs-link-btn">
                    Set up 2FA Authenticator
                  </Link>
                )}
              </div>
              <h1>{t("doctor.selectClinicTitle")}</h1>
              <p className="cs-muted">{t("doctor.selectClinicSubtitle")}</p>
              <dl className="cs-meta-grid">
                <div>
                  <dt>{t("doctor.registrationLabel")}</dt>
                  <dd>{doctor.registration_number}</dd>
                </div>
                <div>
                  <dt>{t("doctor.disciplineLabel")}</dt>
                  <dd>
                    {doctor.discipline.toUpperCase()} — {doctor.specialty}
                  </dd>
                </div>
              </dl>
            </section>

            {conflict && (
              <section
                className="cs-card cs-conflict-card"
                role="alert"
                data-testid="doctor-clinic-conflict"
              >
                <span className="cs-badge cs-badge-warn">HTTP 409 — DOC-01 Enforced</span>
                <h2>{t("doctor.conflictTitle")}</h2>
                <p>{conflict.detail}</p>
                <p className="cs-muted">{t("doctor.conflictHint")}</p>
                <div className="cs-topbar-actions">
                  {conflict.activeClinicSlug && (
                    <Link
                      to={`/c/${conflict.activeClinicSlug}/doctor`}
                      className="cs-btn cs-btn-primary cs-link-btn"
                    >
                      {t("doctor.resumeActiveShift")} ({conflict.activeClinicName})
                    </Link>
                  )}
                  <button
                    type="button"
                    className="cs-btn cs-btn-danger"
                    disabled={endMutation.isPending}
                    onClick={() => endMutation.mutate()}
                  >
                    <ActionLabel pending={endMutation.isPending} idle={t("doctor.endActiveShift")} busy={t("doctor.endingShift")} />
                  </button>
                </div>
              </section>
            )}

            {activeSession && !conflict && (
              <section className="cs-card cs-patient-id-card" data-testid="active-clinic-banner">
                <span className="cs-badge">{t("doctor.activeShiftBanner")}</span>
                <h2>{activeSession.clinic_name}</h2>
                <p className="cs-muted">
                  {activeSession.city}, {activeSession.state} · {t("doctor.leaseExpiresLabel")}:{" "}
                  {new Date(activeSession.expires_at).toLocaleTimeString()}
                </p>
                <div className="cs-topbar-actions">
                  <Link
                    to={`/c/${activeSession.clinic_slug}/doctor`}
                    className="cs-btn cs-btn-primary cs-link-btn"
                  >
                    {t("doctor.resumeActiveShift")}
                  </Link>
                  <button
                    type="button"
                    className="cs-btn cs-btn-secondary"
                    disabled={endMutation.isPending}
                    onClick={() => endMutation.mutate()}
                  >
                    <ActionLabel pending={endMutation.isPending} idle={t("doctor.endActiveShift")} busy={t("doctor.endingShift")} />
                  </button>
                </div>
              </section>
            )}

            {info && (
              <ToastBanner
                tone="info"
                message={info}
                onDismiss={() => setInfo(null)}
              />
            )}
            {error && (
              <ToastBanner
                tone="error"
                message={error}
                onDismiss={() => setError(null)}
              />
            )}

            <section className="cs-card">
              <h2>Your Affiliated Clinics ({memberships.length})</h2>
              <ul className="cs-member-list">
                {memberships.map((m) => {
                  const isCurrent = activeSession?.clinic_id === m.clinic_id;
                  return (
                    <li key={m.membership_id} className="cs-member-row">
                      <div>
                        <strong>{m.clinic_name}</strong>
                        <div className="cs-muted">
                          {m.clinic_code} · {m.city}, {m.state}
                        </div>
                      </div>
                      <button
                        type="button"
                        className={
                          isCurrent ? "cs-btn cs-btn-primary" : "cs-btn cs-btn-secondary"
                        }
                        disabled={startMutation.isPending || m.membership_status !== "active"}
                        onClick={() => startMutation.mutate(m.clinic_id)}
                      >
                        {isCurrent ? t("doctor.resumeActiveShift") : t("doctor.startShift")}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>

            <section className="cs-card">
              <div className="cs-section-header">
                <div>
                  <h2 style={{ margin: 0 }}>{t("portal.profileTitle", "Account & Session")}</h2>
                  <p className="cs-muted" style={{ margin: "0.2rem 0 0" }}>
                    {doctor.full_name} · {doctor.registration_number}
                  </p>
                </div>
                <div className="cs-action-row">
                  <button
                    type="button"
                    className="cs-btn cs-btn-secondary"
                    data-testid="doctor-select-edit-profile-btn"
                    onClick={() => setEditProfileOpen(true)}
                  >
                    {t("portal.editProfile", "Edit Profile")}
                  </button>
                  <button
                    type="button"
                    className="cs-btn cs-btn-quiet"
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
              </div>
            </section>
          </>
        )}

        <ProfileEditModal
          open={editProfileOpen}
          onClose={() => setEditProfileOpen(false)}
          fallbackName={doctor?.full_name}
          onSaved={() => {
            void queryClient.invalidateQueries({ queryKey: queryKeys.auth.me() });
          }}
        />

        <footer className="cs-zero-phi-note">{t("security.zeroPhiNotice")}</footer>
      </main>
    </div>
  );
}
