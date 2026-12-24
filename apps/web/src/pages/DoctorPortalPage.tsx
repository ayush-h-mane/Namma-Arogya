import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate, useParams } from "react-router-dom";

import {
  ApiProblemError,
  authApi,
  doctorApi,
  type DoctorPatientHeader,
} from "../lib/apiClient";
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

  const [lookupInput, setLookupInput] = useState("");
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [activePatient, setActivePatient] = useState<DoctorPatientHeader | null>(null);

  const workspaceQuery = useQuery({
    queryKey: queryKeys.doctor.workspace(clinicSlug),
    queryFn: ({ signal }) => doctorApi.getWorkspace(clinicSlug, signal),
    enabled: Boolean(clinicSlug),
    retry: false,
  });

  const longitudinalQuery = useQuery({
    queryKey: queryKeys.doctor.longitudinalRecord(clinicSlug, activePatient?.patient_id ?? ""),
    queryFn: ({ signal }) =>
      doctorApi.getLongitudinalRecord(clinicSlug, activePatient!.patient_id, signal),
    enabled: Boolean(clinicSlug && activePatient?.patient_id),
    retry: false,
  });

  const lookupMutation = useMutation({
    mutationFn: (patientIdInput: string) => doctorApi.lookupPatient(clinicSlug, patientIdInput),
    onSuccess: (patientHeader) => {
      setLookupError(null);
      setActivePatient(patientHeader);
    },
    onError: (err) => {
      setActivePatient(null);
      setLookupError(
        err instanceof ApiProblemError
          ? err.detail
          : "No active Namma Arogya patient matched the supplied Patient ID.",
      );
    },
  });

  const endSessionMutation = useMutation({
    mutationFn: () => doctorApi.endClinicSession(),
    onSuccess: () => {
      setActivePatient(null);
      queryClient.removeQueries({ queryKey: queryKeys.doctor.all() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.auth.me() });
      navigate("/doctor/select-clinic", { replace: true });
    },
  });

  function handleLookupSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = lookupInput.trim();
    if (!trimmed) return;
    setLookupError(null);
    lookupMutation.mutate(trimmed);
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
      // Clear RAM cache even if upstream fails
    } finally {
      setActivePatient(null);
      clearAuthMemory();
      queryClient.clear();
      navigate("/login", { replace: true });
    }
  }

  const wsError = workspaceQuery.error instanceof ApiProblemError ? workspaceQuery.error : null;
  const longError =
    longitudinalQuery.error instanceof ApiProblemError ? longitudinalQuery.error : null;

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
                  <dd>
                    {new Date(workspaceQuery.data.active_session.expires_at).toLocaleTimeString()}
                  </dd>
                </div>
              </dl>
              <div className="cs-topbar-actions" style={{ marginTop: "1rem" }}>
                <Link to="/doctor/select-clinic" className="cs-btn cs-btn-secondary cs-link-btn">
                  {t("doctor.switchClinicLink")}
                </Link>
              </div>
            </section>

            {/* Slice 3: Audited Exact Patient ID Lookup (DOC-02) */}
            <section className="cs-card" data-testid="doctor-patient-lookup">
              <h2>{t("doctor.lookupTitle")}</h2>
              <p className="cs-muted">{t("doctor.lookupSubtitle")}</p>
              <form onSubmit={handleLookupSubmit} className="cs-inline-form">
                <input
                  aria-label="Namma Arogya Patient ID"
                  name="namma_arogya_id"
                  type="text"
                  required
                  placeholder={t("doctor.lookupPlaceholder")}
                  value={lookupInput}
                  onChange={(e) => setLookupInput(e.target.value)}
                />
                <button
                  type="submit"
                  className="cs-btn cs-btn-primary"
                  disabled={lookupMutation.isPending}
                >
                  {lookupMutation.isPending ? t("doctor.lookingUp") : t("doctor.lookupButton")}
                </button>
                {activePatient && (
                  <button
                    type="button"
                    className="cs-btn cs-btn-secondary"
                    onClick={() => {
                      setActivePatient(null);
                      setLookupError(null);
                    }}
                  >
                    {t("doctor.clearPatient")}
                  </button>
                )}
              </form>
              {lookupError && (
                <p className="cs-alert cs-alert-error" role="alert" style={{ marginTop: "0.75rem" }}>
                  {lookupError}
                </p>
              )}
            </section>

            {/* Slice 3: Verified Patient Header & Audited Longitudinal Read Boundary (DOC-03) */}
            {activePatient && (
              <section className="cs-card cs-patient-id-card" data-testid="doctor-patient-chart">
                <div className="cs-patient-id-header">
                  <div>
                    <span className="cs-badge">{t("doctor.grantActiveBadge")}</span>
                    <h2 style={{ margin: "0.35rem 0 0" }}>{activePatient.full_name}</h2>
                    <p className="cs-contour-pill">{activePatient.namma_arogya_id}</p>
                  </div>
                  <div className="cs-muted" style={{ fontSize: "0.82rem" }}>
                    Grant expires: {new Date(activePatient.grant_expires_at).toLocaleString()}
                  </div>
                </div>

                <dl className="cs-meta-grid">
                  <div>
                    <dt>{t("register.contactNumber")}</dt>
                    <dd>{activePatient.contact_number}</dd>
                  </div>
                  <div>
                    <dt>{t("register.permanentAddress")}</dt>
                    <dd>{activePatient.permanent_address}</dd>
                  </div>
                  <div>
                    <dt>{t("portal.statusLabel")}</dt>
                    <dd>{activePatient.status}</dd>
                  </div>
                </dl>

                <div style={{ marginTop: "1.25rem", borderTop: "1px solid var(--cs-border)", paddingTop: "1rem" }}>
                  <h3>{t("doctor.longitudinalTitle")}</h3>
                  <p className="cs-muted">{t("doctor.longitudinalReadOnlyNote")}</p>
                  {longitudinalQuery.isLoading ? (
                    <p className="cs-muted">Loading audited longitudinal record...</p>
                  ) : longError ? (
                    <p className="cs-alert cs-alert-error" role="alert">
                      {longError.detail}
                    </p>
                  ) : longitudinalQuery.data ? (
                    <dl className="cs-meta-grid" data-testid="doctor-longitudinal-summary">
                      <div>
                        <dt>Finalized Encounters</dt>
                        <dd>{longitudinalQuery.data.summary.total_finalized_encounters}</dd>
                      </div>
                      <div>
                        <dt>Active Prescriptions</dt>
                        <dd>{longitudinalQuery.data.summary.active_prescriptions_count}</dd>
                      </div>
                      <div>
                        <dt>Surgeries Recorded</dt>
                        <dd>{longitudinalQuery.data.summary.recent_surgeries_count}</dd>
                      </div>
                      <div>
                        <dt>Cross-Clinic Protection</dt>
                        <dd>
                          {longitudinalQuery.data.cross_provider_read_only_for_other_clinics
                            ? "Read-Only Enforced"
                            : "Standard"}
                        </dd>
                      </div>
                    </dl>
                  ) : null}
                </div>
              </section>
            )}

            <section className="cs-card">
              <h2>{t("doctor.upcomingTitle")}</h2>
              <ul className="cs-upcoming-grid">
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
