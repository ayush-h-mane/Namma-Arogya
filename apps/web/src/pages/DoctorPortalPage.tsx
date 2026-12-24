import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Link, useNavigate, useParams } from "react-router-dom";

import { ApiProblemError, authApi, doctorApi } from "../lib/apiClient";
import { clearAuthMemory } from "../lib/authMemory";
import { switchAppLocale, type SupportedLocale } from "../lib/i18n";
import { queryKeys } from "../lib/queryKeys";
import type { SecurityChannelController } from "../lib/securityChannel";

interface DoctorPortalPageProps {
  securityChannel: SecurityChannelController;
}

export function DoctorPortalPage({ securityChannel }: DoctorPortalPageProps) {
  const { t, i18n } = useTranslation();
  const { clinicSlug = "" } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const workspaceQuery = useQuery({
    queryKey: queryKeys.doctor.workspace(clinicSlug),
    queryFn: ({ signal }) => doctorApi.getWorkspace(clinicSlug, signal),
    enabled: Boolean(clinicSlug),
    retry: false,
  });

  const endSessionMutation = useMutation({
    mutationFn: () => doctorApi.endClinicSession(),
    onSuccess: () => {
      queryClient.removeQueries({ queryKey: queryKeys.doctor.all() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.auth.me() });
      navigate("/doctor/select-clinic", { replace: true });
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
      // Clear RAM cache even if upstream fails
    } finally {
      clearAuthMemory();
      queryClient.clear();
      navigate("/login", { replace: true });
    }
  }

  const wsError = workspaceQuery.error instanceof ApiProblemError ? workspaceQuery.error : null;

  return (
    <div className="cs-shell">
      <header className="cs-topbar">
        <div className="cs-topbar-brand">
          <strong>{t("app.name")}</strong>
          <span className="cs-badge">{t("doctor.badge")}</span>
          <span className="cs-contour-pill">/c/{clinicSlug}/doctor</span>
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
            disabled={endSessionMutation.isPending}
            onClick={() => endSessionMutation.mutate()}
          >
            {endSessionMutation.isPending ? t("doctor.endingShift") : t("doctor.endActiveShift")}
          </button>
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
        {workspaceQuery.isLoading ? (
          <section className="cs-card">
            <p className="cs-muted">Verifying active clinic session...</p>
          </section>
        ) : wsError ? (
          <section className="cs-card" role="alert">
            <h2>{wsError.title}</h2>
            <p className="cs-alert cs-alert-error">{wsError.detail}</p>
            <div className="cs-topbar-actions">
              <Link to="/doctor/select-clinic" className="cs-btn cs-btn-primary cs-link-btn">
                {t("doctor.selectClinicTitle")}
              </Link>
              <Link to="/login" className="cs-btn cs-btn-secondary cs-link-btn">
                {t("auth.backToSignIn")}
              </Link>
            </div>
          </section>
        ) : workspaceQuery.data ? (
          <>
            <section className="cs-card cs-patient-id-card" data-testid="doctor-active-clinic">
              <span className="cs-badge">{t("doctor.activeShiftBanner")}</span>
              <h1>{workspaceQuery.data.active_session.clinic_name}</h1>
              <p className="cs-muted">{t("doctor.activeShiftRule")}</p>
              <dl className="cs-meta-grid">
                <div>
                  <dt>Doctor</dt>
                  <dd>{workspaceQuery.data.doctor.full_name}</dd>
                </div>
                <div>
                  <dt>{t("doctor.registrationLabel")}</dt>
                  <dd>{workspaceQuery.data.doctor.registration_number}</dd>
                </div>
                <div>
                  <dt>{t("doctor.disciplineLabel")}</dt>
                  <dd>
                    {workspaceQuery.data.doctor.discipline.toUpperCase()} —{" "}
                    {workspaceQuery.data.doctor.specialty}
                  </dd>
                </div>
                <div>
                  <dt>{t("doctor.leaseExpiresLabel")}</dt>
                  <dd>{new Date(workspaceQuery.data.active_session.expires_at).toLocaleTimeString()}</dd>
                </div>
              </dl>
              <div className="cs-topbar-actions" style={{ marginTop: "1rem" }}>
                <Link to="/doctor/select-clinic" className="cs-btn cs-btn-secondary cs-link-btn">
                  {t("doctor.switchClinicLink")}
                </Link>
              </div>
            </section>

            <section className="cs-card">
              <h2>{t("doctor.upcomingTitle")}</h2>
              <ul className="cs-upcoming-grid">
                <li>{t("doctor.upcomingLookup")}</li>
                <li>{t("doctor.upcomingHistory")}</li>
                <li>{t("doctor.upcomingEncounters")}</li>
                <li>{t("doctor.upcomingReports")}</li>
                <li>{t("doctor.upcomingAppointments")}</li>
              </ul>
            </section>
          </>
        ) : null}

        <footer className="cs-zero-phi-note">{t("security.zeroPhiNotice")}</footer>
      </main>
    </div>
  );
}
