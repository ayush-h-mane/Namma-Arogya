import { useEffect, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate, useSearchParams } from "react-router-dom";

import { BrandMark } from "../components/BrandMark";
import { LanguageToggle } from "../components/LanguageToggle";
import { PasswordInput } from "../components/PasswordInput";
import { SelectionBar } from "../components/SelectionBar";
import { ThemeToggle } from "../components/ThemeToggle";
import { ToastBanner } from "../components/ToastBanner";
import { ApiProblemError, authApi, doctorApi, type PortalRole } from "../lib/apiClient";
import { clearAuthMemory, setAuthSessionState } from "../lib/authMemory";

function PatientIcon() {
  return (
    <span className="cs-role-icon" aria-hidden="true">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
        <circle cx="12" cy="8" r="4" />
        <path d="M4 20c0-3.8 3.6-6 8-6s8 2.2 8 6" strokeLinecap="round" />
      </svg>
    </span>
  );
}

function DoctorIcon() {
  return (
    <span className="cs-role-icon" aria-hidden="true">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
        <path d="M4 7v4a5 5 0 0 0 10 0V7" strokeLinecap="round" />
        <path d="M9 16v1a4 4 0 0 0 8 0v-2" strokeLinecap="round" />
        <circle cx="17" cy="12" r="2" />
      </svg>
    </span>
  );
}

function OwnerIcon() {
  return (
    <span className="cs-role-icon" aria-hidden="true">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
        <path d="M4 21V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v15" strokeLinecap="round" />
        <path d="M9 21v-5h6v5M12 8v4M10 10h4" strokeLinecap="round" />
      </svg>
    </span>
  );
}

function NurseIcon() {
  return (
    <span className="cs-role-icon" aria-hidden="true">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
        <path d="M4 12h4l2-5 4 10 2-5h4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </span>
  );
}

function PharmacyIcon() {
  return (
    <span className="cs-role-icon" aria-hidden="true">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
        <rect x="5" y="4" width="14" height="16" rx="2" />
        <path d="M9 12h6M12 9v6" strokeLinecap="round" />
      </svg>
    </span>
  );
}

function ReceptionIcon() {
  return (
    <span className="cs-role-icon" aria-hidden="true">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
        <rect x="4" y="4" width="16" height="16" rx="2" />
        <path d="M8 9h8M8 13h5M8 17h3" strokeLinecap="round" />
      </svg>
    </span>
  );
}

function LabIcon() {
  return (
    <span className="cs-role-icon" aria-hidden="true">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
        <path d="M9 3h6M10 3v5l-5 9a2 2 0 0 0 1.7 3h10.6A2 2 0 0 0 19 17l-5-9V3" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M8 14h8" strokeLinecap="round" />
      </svg>
    </span>
  );
}

function ManagerIcon() {
  return (
    <span className="cs-role-icon" aria-hidden="true">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
        <path d="M3 20h18M5 16v-4M10 16V8M15 16v-6M20 16V5" strokeLinecap="round" />
      </svg>
    </span>
  );
}

function InsuranceIcon() {
  return (
    <span className="cs-role-icon" aria-hidden="true">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
        <path d="M12 3l7 3v5c0 4.8-3 8.4-7 10-4-1.6-7-5.2-7-10V6l7-3z" strokeLinejoin="round" />
        <path d="M9 12h6M12 9v6" strokeLinecap="round" />
      </svg>
    </span>
  );
}

function PlatformIcon() {
  return (
    <span className="cs-role-icon" aria-hidden="true">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
        <circle cx="12" cy="12" r="3" />
        <path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1" strokeLinecap="round" />
      </svg>
    </span>
  );
}

function ShieldCheckIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d="M12 3l7 3v6c0 4.5-3 7.8-7 9-4-1.2-7-4.5-7-9V6l7-3z" strokeLinejoin="round" />
      <path d="M9 12l2 2 4-4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function LoginPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const initialPortalParam = searchParams.get("portal");
  const selectedPortal: PortalRole | null =
    initialPortalParam === "patient" ||
    initialPortalParam === "doctor" ||
    initialPortalParam === "owner" ||
    initialPortalParam === "nurse" ||
    initialPortalParam === "pharmacist" ||
    initialPortalParam === "receptionist" ||
    initialPortalParam === "lab_technician" ||
    initialPortalParam === "manager" ||
    initialPortalParam === "platform_admin" ||
    initialPortalParam === "insurer"
      ? initialPortalParam
      : null;

  const mode: "login" | "forgot" =
    searchParams.get("mode") === "forgot" ? "forgot" : "login";
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [portalGroupFilter, setPortalGroupFilter] = useState<
    "all" | "primary" | "care_team" | "governance"
  >("all");

  useEffect(() => {
    setError(null);
    setInfo(null);
    setPassword("");
  }, [selectedPortal, mode]);

  function choosePortal(portal: PortalRole) {
    setSearchParams({ portal });
  }

  function clearPortalChoice() {
    setSearchParams({});
  }

  function getPortalBadgeLabel(portal: PortalRole): string {
    if (portal === "patient") return t("portal.badge");
    if (portal === "doctor") return t("doctor.badge");
    if (portal === "nurse") return t("nurse.badge");
    if (portal === "pharmacist") return t("pharmacy.badge");
    if (portal === "receptionist") return t("reception.badge");
    if (portal === "lab_technician") return t("lab.badge");
    if (portal === "manager") return t("manager.badge");
    if (portal === "platform_admin") return t("platform.badge");
    if (portal === "insurer") return t("insurance.badge");
    return t("owner.badge");
  }

  async function handleLogin(e: FormEvent) {
    e.preventDefault();
    if (!selectedPortal) return;

    setError(null);
    setInfo(null);
    setSubmitting(true);
    try {
      // Server-enforced portal isolation: wrong role returns 403 PORTAL_ROLE_MISMATCH
      // and immediately revokes the session cookie before returning.
      const tokens = await authApi.login(email.trim(), password, selectedPortal);
      setAuthSessionState({
        accessToken: tokens.access_token,
        sessionBindingToken: tokens.session_binding_token,
        aal: tokens.aal,
        mfaRequired: tokens.mfa_required,
        activeClinicId: tokens.active_clinic_id,
        activeClinicSessionVersion: tokens.active_clinic_session_version,
      });

      if (tokens.mfa_required) {
        navigate("/auth/mfa");
        return;
      }

      if (selectedPortal === "patient") {
        // Strict Patient-only route — never cross-connects to Doctor or Owner workspace
        navigate("/portal/profile");
        return;
      }

      if (selectedPortal === "owner") {
        // Strict Facility Owner-only route — zero patient PHI access
        navigate("/owner");
        return;
      }

      if (selectedPortal === "nurse") {
        // Strict Nurse-only route — clinic-scoped vitals & care tasks
        navigate("/nurse");
        return;
      }

      if (selectedPortal === "pharmacist") {
        // Strict Pharmacy-only route — finalized Rx verification & dispensing only
        navigate("/pharmacy");
        return;
      }

      if (selectedPortal === "receptionist") {
        // Strict Reception-only route — front-desk check-in & queue management only
        navigate("/reception");
        return;
      }

      if (selectedPortal === "lab_technician") {
        // Strict Lab-only route — clinic-ordered tests & S3 magic-byte verified reports
        navigate("/lab");
        return;
      }

      if (selectedPortal === "manager") {
        // Strict Manager-only route — zero individual patient PHI
        navigate("/manager");
        return;
      }

      if (selectedPortal === "platform_admin") {
        // Strict Platform Governance route — zero patient PHI
        navigate("/platform");
        return;
      }

      if (selectedPortal === "insurer") {
        // Strict Insurer-only route — patient-consented clearance certificates only
        navigate("/insurance");
        return;
      }

      // Strict Doctor-only flow — verify doctor profile and enter clinic shift selection
      const me = await authApi.me();
      if (!me.is_verified_doctor) {
        await authApi.logout().catch(() => undefined);
        clearAuthMemory();
        setError(
          "This account is not a verified Namma Arogya doctor. Please select Patient to access the Patient Portal.",
        );
        return;
      }

      if (me.doctor_active_session) {
        navigate(`/c/${me.doctor_active_session.clinic_slug}/doctor`);
        return;
      }

      const activeMemberships = (me.doctor_memberships ?? []).filter(
        (m) => m.membership_status === "active" && m.clinic_status === "active",
      );
      if (activeMemberships.length === 1 && activeMemberships[0]) {
        const started = await doctorApi.startClinicSession({
          clinic_id: activeMemberships[0].clinic_id,
        });
        navigate(`/c/${started.active_session.clinic_slug}/doctor`);
        return;
      }
      navigate("/doctor/select-clinic");
    } catch (err) {
      clearAuthMemory();
      setError(err instanceof ApiProblemError ? err.detail : "Unable to sign in.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleForgot(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setInfo(null);
    setSubmitting(true);
    try {
      await authApi.forgotPassword(email.trim());
      setInfo(t("auth.resetSent"));
    } catch (err) {
      setError(err instanceof ApiProblemError ? err.detail : "Unable to request reset.");
    } finally {
      setSubmitting(false);
    }
  }

  const themeClass =
    selectedPortal === "doctor"
      ? "cs-doctor-theme"
      : selectedPortal === "owner"
        ? "cs-owner-theme"
        : selectedPortal === "nurse"
          ? "cs-nurse-theme"
          : selectedPortal === "pharmacist"
            ? "cs-pharmacy-theme"
            : selectedPortal === "receptionist"
              ? "cs-reception-theme"
              : selectedPortal === "lab_technician"
                ? "cs-lab-theme"
                : selectedPortal === "manager"
                  ? "cs-manager-theme"
                  : selectedPortal === "platform_admin"
                    ? "cs-platform-theme"
                    : selectedPortal === "insurer"
                      ? "cs-insurance-theme"
                      : "";

  return (
    <div className={`cs-entry-shell ${themeClass}`}>
      <header className="cs-entry-topbar">
        <div className="cs-brand-lockup">
          <BrandMark />
          <div>
            <strong>{t("app.name")}</strong>
            <p className="cs-topbar-subtitle" style={{ margin: 0 }}>
              {t("app.subtitle")}
            </p>
          </div>
        </div>
        <div className="cs-auth-header-actions">
          <ThemeToggle />
          <LanguageToggle />
        </div>
      </header>

      <main className="cs-entry-container">
        {selectedPortal === null ? (
          <div className="cs-entry-chooser" data-testid="portal-role-chooser">
            <div className="cs-entry-hero">
              <div className="cs-entry-hero-copy">
                <span className="cs-eyebrow">{t("app.phaseBadge")}</span>
                <h1>{t("auth.choosePortalTitle")}</h1>
                <p className="cs-muted" style={{ marginBottom: 0 }}>
                  {t("auth.choosePortalSubtitle")}
                </p>
              </div>
              <SelectionBar
                testId="login-portal-filter"
                variant="orange"
                ariaLabel={t("auth.choosePortalTitle")}
                value={portalGroupFilter}
                onChange={setPortalGroupFilter}
                options={[
                  { id: "all", label: t("auth.filterAllPortals"), badge: 10 },
                  { id: "primary", label: t("auth.filterPrimary"), badge: 2 },
                  { id: "care_team", label: t("auth.filterCareTeam"), badge: 6 },
                  { id: "governance", label: t("auth.filterGovernance"), badge: 2 },
                ]}
              />
            </div>

            {(portalGroupFilter === "all" || portalGroupFilter === "primary") && (
              <>
                <p className="cs-role-section-label">{t("auth.sectionPrimaryPortals")}</p>
                <div className="cs-role-grid-primary">
              <button
                type="button"
                className="cs-role-card cs-stagger-1"
                data-testid="choose-patient-portal"
                onClick={() => choosePortal("patient")}
              >
                <PatientIcon />
                <span className="cs-role-title">{t("auth.patientOptionTitle")}</span>
                <p className="cs-role-desc">{t("auth.patientOptionDesc")}</p>
                <span className="cs-role-cta">
                  {t("auth.patientOptionAction")}{" "}
                  <span className="cs-role-arrow" aria-hidden="true">
                    &rarr;
                  </span>
                </span>
              </button>

              <button
                type="button"
                className="cs-role-card cs-role-card-doctor cs-stagger-2"
                data-testid="choose-doctor-portal"
                onClick={() => choosePortal("doctor")}
              >
                <DoctorIcon />
                <span className="cs-role-title">{t("auth.doctorOptionTitle")}</span>
                <p className="cs-role-desc">{t("auth.doctorOptionDesc")}</p>
                <span className="cs-role-cta">
                  {t("auth.doctorOptionAction")}{" "}
                  <span className="cs-role-arrow" aria-hidden="true">
                    &rarr;
                  </span>
                </span>
              </button>
            </div>
              </>
            )}

            {(portalGroupFilter === "all" || portalGroupFilter === "care_team") && (
              <>
            <p className="cs-role-section-label cs-role-section-label-spaced">
              {t("auth.sectionCareTeamPortals")}
            </p>
            <div className="cs-role-grid-bento">
              <button
                type="button"
                className="cs-role-card cs-role-card-compact cs-role-card-owner cs-stagger-3"
                data-testid="choose-owner-portal"
                onClick={() => choosePortal("owner")}
              >
                <OwnerIcon />
                <span className="cs-role-title">{t("auth.ownerOptionTitle")}</span>
                <p className="cs-role-desc">{t("auth.ownerOptionDesc")}</p>
                <span className="cs-role-cta">
                  {t("auth.ownerOptionAction")}{" "}
                  <span className="cs-role-arrow" aria-hidden="true">
                    &rarr;
                  </span>
                </span>
              </button>

              <button
                type="button"
                className="cs-role-card cs-role-card-compact cs-role-card-nurse cs-stagger-4"
                data-testid="choose-nurse-portal"
                onClick={() => choosePortal("nurse")}
              >
                <NurseIcon />
                <span className="cs-role-title">{t("auth.nurseOptionTitle")}</span>
                <p className="cs-role-desc">{t("auth.nurseOptionDesc")}</p>
                <span className="cs-role-cta">
                  {t("auth.nurseOptionAction")}{" "}
                  <span className="cs-role-arrow" aria-hidden="true">
                    &rarr;
                  </span>
                </span>
              </button>

              <button
                type="button"
                className="cs-role-card cs-role-card-compact cs-role-card-pharmacy cs-stagger-5"
                data-testid="choose-pharmacy-portal"
                onClick={() => choosePortal("pharmacist")}
              >
                <PharmacyIcon />
                <span className="cs-role-title">{t("auth.pharmacyOptionTitle")}</span>
                <p className="cs-role-desc">{t("auth.pharmacyOptionDesc")}</p>
                <span className="cs-role-cta">
                  {t("auth.pharmacyOptionAction")}{" "}
                  <span className="cs-role-arrow" aria-hidden="true">
                    &rarr;
                  </span>
                </span>
              </button>

              <button
                type="button"
                className="cs-role-card cs-role-card-compact cs-role-card-reception cs-stagger-6"
                data-testid="choose-reception-portal"
                onClick={() => choosePortal("receptionist")}
              >
                <ReceptionIcon />
                <span className="cs-role-title">{t("auth.receptionOptionTitle")}</span>
                <p className="cs-role-desc">{t("auth.receptionOptionDesc")}</p>
                <span className="cs-role-cta">
                  {t("auth.receptionOptionAction")}{" "}
                  <span className="cs-role-arrow" aria-hidden="true">
                    &rarr;
                  </span>
                </span>
              </button>

              <button
                type="button"
                className="cs-role-card cs-role-card-compact cs-role-card-lab cs-stagger-7"
                data-testid="choose-lab-portal"
                onClick={() => choosePortal("lab_technician")}
              >
                <LabIcon />
                <span className="cs-role-title">{t("auth.labOptionTitle")}</span>
                <p className="cs-role-desc">{t("auth.labOptionDesc")}</p>
                <span className="cs-role-cta">
                  {t("auth.labOptionAction")}{" "}
                  <span className="cs-role-arrow" aria-hidden="true">
                    &rarr;
                  </span>
                </span>
              </button>

              <button
                type="button"
                className="cs-role-card cs-role-card-compact cs-role-card-manager cs-stagger-8"
                data-testid="choose-manager-portal"
                onClick={() => choosePortal("manager")}
              >
                <ManagerIcon />
                <span className="cs-role-title">{t("auth.managerOptionTitle")}</span>
                <p className="cs-role-desc">{t("auth.managerOptionDesc")}</p>
                <span className="cs-role-cta">
                  {t("auth.managerOptionAction")}{" "}
                  <span className="cs-role-arrow" aria-hidden="true">
                    &rarr;
                  </span>
                </span>
              </button>
            </div>
              </>
            )}

            {(portalGroupFilter === "all" || portalGroupFilter === "governance") && (
              <>
            <p className="cs-role-section-label cs-role-section-label-spaced">
              {t("auth.sectionGovernancePortals")}
            </p>
            <div className="cs-role-grid-primary">
              <button
                type="button"
                className="cs-role-card cs-role-card-compact cs-role-card-insurance cs-stagger-9"
                data-testid="choose-insurance-portal"
                onClick={() => choosePortal("insurer")}
              >
                <InsuranceIcon />
                <span className="cs-role-title">{t("auth.insuranceOptionTitle")}</span>
                <p className="cs-role-desc">{t("auth.insuranceOptionDesc")}</p>
                <span className="cs-role-cta">
                  {t("auth.insuranceOptionAction")}{" "}
                  <span className="cs-role-arrow" aria-hidden="true">
                    &rarr;
                  </span>
                </span>
              </button>

              <button
                type="button"
                className="cs-role-card cs-role-card-compact cs-role-card-platform cs-stagger-10"
                data-testid="choose-platform-portal"
                onClick={() => choosePortal("platform_admin")}
              >
                <PlatformIcon />
                <span className="cs-role-title">{t("auth.platformOptionTitle")}</span>
                <p className="cs-role-desc">{t("auth.platformOptionDesc")}</p>
                <span className="cs-role-cta">
                  {t("auth.platformOptionAction")}{" "}
                  <span className="cs-role-arrow" aria-hidden="true">
                    &rarr;
                  </span>
                </span>
              </button>
            </div>
              </>
            )}

            <div className="cs-trust-strip" aria-label="Privacy guarantees">
              <span className="cs-trust-item">
                <ShieldCheckIcon />
                {t("auth.trustZeroAadhaar")}
              </span>
              <span className="cs-trust-item">
                <ShieldCheckIcon />
                {t("auth.trustAuditedAccess")}
              </span>
              <span className="cs-trust-item">
                <ShieldCheckIcon />
                {t("auth.trustZeroPhi")}
              </span>
            </div>
            <footer className="cs-zero-phi-note">{t("security.zeroPhiNotice")}</footer>
          </div>
        ) : (
          <div className="cs-auth-split">
            <aside className="cs-card cs-auth-aside">
              <span className="cs-badge" data-testid="selected-portal-badge">
                {getPortalBadgeLabel(selectedPortal)}
              </span>
              <h2 className="cs-auth-aside-title">
                {selectedPortal === "patient"
                  ? t("auth.patientSignInTitle")
                  : selectedPortal === "doctor"
                    ? t("auth.doctorSignInTitle")
                    : selectedPortal === "nurse"
                      ? t("auth.nurseSignInTitle")
                      : selectedPortal === "pharmacist"
                        ? t("auth.pharmacySignInTitle")
                        : selectedPortal === "receptionist"
                          ? t("auth.receptionSignInTitle")
                          : selectedPortal === "lab_technician"
                            ? t("auth.labSignInTitle")
                            : selectedPortal === "manager"
                              ? t("auth.managerSignInTitle")
                              : selectedPortal === "platform_admin"
                                ? t("auth.platformSignInTitle")
                                : selectedPortal === "insurer"
                                  ? t("auth.insuranceSignInTitle")
                                  : t("auth.ownerSignInTitle")}
              </h2>
              <p className="cs-muted">
                {selectedPortal === "patient"
                  ? t("auth.patientSignInHint")
                  : selectedPortal === "doctor"
                    ? t("auth.doctorSignInHint")
                    : selectedPortal === "nurse"
                      ? t("auth.nurseSignInHint")
                      : selectedPortal === "pharmacist"
                        ? t("auth.pharmacySignInHint")
                        : selectedPortal === "receptionist"
                          ? t("auth.receptionSignInHint")
                          : selectedPortal === "lab_technician"
                            ? t("auth.labSignInHint")
                            : selectedPortal === "manager"
                              ? t("auth.managerSignInHint")
                              : selectedPortal === "platform_admin"
                                ? t("auth.platformSignInHint")
                                : selectedPortal === "insurer"
                                  ? t("auth.insuranceSignInHint")
                                  : t("auth.ownerSignInHint")}
              </p>
              <div className="cs-trust-strip" aria-label="Privacy guarantees" style={{ marginTop: "auto" }}>
                <span className="cs-trust-item">
                  <ShieldCheckIcon />
                  {t("auth.trustZeroAadhaar")}
                </span>
                <span className="cs-trust-item">
                  <ShieldCheckIcon />
                  {t("auth.trustAuditedAccess")}
                </span>
                <span className="cs-trust-item">
                  <ShieldCheckIcon />
                  {t("auth.trustZeroPhi")}
                </span>
              </div>
              <button
                type="button"
                className="cs-btn cs-btn-secondary"
                onClick={clearPortalChoice}
                style={{ alignSelf: "flex-start" }}
              >
                &larr; {t("auth.changePortal")}
              </button>
            </aside>

            <section className="cs-card cs-auth-form-card">
              {mode === "login" ? (
                <form
                  key={`login-${selectedPortal}`}
                  onSubmit={handleLogin}
                  className="cs-form cs-form-animate"
                  data-testid={`${selectedPortal}-login-form`}
                >
                  <div>
                    <h2 style={{ marginBottom: "0.2rem" }}>{t("auth.signInTitle")}</h2>
                    <p className="cs-muted" style={{ marginBottom: 0 }}>
                      {getPortalBadgeLabel(selectedPortal)}
                    </p>
                  </div>

            <label className="cs-field" htmlFor="login-email">
              <span>{t("auth.email")}</span>
              <input
                id="login-email"
                name="email"
                type="email"
                required
                autoComplete="username"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </label>
            <label className="cs-field" htmlFor="login-password">
              <span>{t("auth.password")}</span>
              <PasswordInput
                id="login-password"
                name="password"
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                showLabel={t("auth.showPassword")}
                hideLabel={t("auth.hidePassword")}
              />
            </label>

            {error && (
              <p className="cs-alert cs-alert-error" role="alert">
                {error}
              </p>
            )}

            <button type="submit" className="cs-btn cs-btn-primary" disabled={submitting}>
              {submitting ? (
                <>
                  <span className="cs-spinner" aria-hidden="true" />
                  {t("auth.signingIn")}
                </>
              ) : (
                t("auth.signInButton")
              )}
            </button>

            <button
              type="button"
              className="cs-btn cs-btn-link"
              onClick={() => {
                setSearchParams(
                  selectedPortal ? { portal: selectedPortal, mode: "forgot" } : { mode: "forgot" },
                );
              }}
            >
              {t("auth.forgotPassword")}
            </button>

            {selectedPortal === "patient" ? (
              <Link to="/register" className="cs-btn cs-btn-secondary cs-link-btn">
                {t("auth.createPatientAccount")}
              </Link>
            ) : selectedPortal === "owner" ? (
              <Link to="/owner/register" className="cs-btn cs-btn-secondary cs-link-btn">
                {t("auth.createOwnerAccount")}
              </Link>
            ) : selectedPortal === "nurse" ? (
              <p className="cs-alert cs-alert-subtle" data-testid="nurse-verification-note">
                {t("auth.nurseVerificationNote")}
              </p>
            ) : selectedPortal === "pharmacist" ? (
              <>
                <Link to="/pharmacy/register" className="cs-btn cs-btn-secondary cs-link-btn">
                  {t("auth.createPharmacyAccount")}
                </Link>
                <p className="cs-alert cs-alert-subtle" data-testid="pharmacy-verification-note">
                  {t("auth.pharmacyVerificationNote")}
                </p>
              </>
            ) : selectedPortal === "receptionist" ? (
              <p className="cs-alert cs-alert-subtle" data-testid="reception-verification-note">
                {t("auth.receptionVerificationNote")}
              </p>
            ) : selectedPortal === "lab_technician" ? (
              <>
                <Link to="/lab/register" className="cs-btn cs-btn-secondary cs-link-btn">
                  {t("auth.createLabAccount")}
                </Link>
                <p className="cs-alert cs-alert-subtle" data-testid="lab-verification-note">
                  {t("auth.labVerificationNote")}
                </p>
              </>
            ) : selectedPortal === "manager" ? (
              <p className="cs-alert cs-alert-subtle" data-testid="manager-verification-note">
                {t("auth.managerVerificationNote")}
              </p>
            ) : selectedPortal === "platform_admin" ? (
              <p className="cs-alert cs-alert-subtle" data-testid="platform-verification-note">
                {t("auth.platformVerificationNote")}
              </p>
            ) : selectedPortal === "insurer" ? (
              <>
                <Link to="/insurance/register" className="cs-btn cs-btn-secondary cs-link-btn">
                  {t("auth.createInsurerAccount")}
                </Link>
                <p className="cs-alert cs-alert-subtle" data-testid="insurance-verification-note">
                  {t("auth.insuranceVerificationNote")}
                </p>
              </>
            ) : (
              <p className="cs-alert cs-alert-subtle" data-testid="doctor-verification-note">
                {t("auth.doctorVerificationNote")}
              </p>
            )}
                </form>
              ) : (
                <form
                  key={`forgot-${selectedPortal}`}
                  onSubmit={handleForgot}
                  className="cs-form cs-form-animate"
                >
                  <h2>{t("auth.forgotPassword")}</h2>
            <label className="cs-field" htmlFor="forgot-email">
              <span>{t("auth.email")}</span>
              <input
                id="forgot-email"
                name="email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </label>
            {error && (
              <ToastBanner
                tone="error"
                message={error}
                onDismiss={() => setError(null)}
              />
            )}
            {info && (
              <ToastBanner
                tone="info"
                message={info}
                onDismiss={() => setInfo(null)}
              />
            )}
            <button type="submit" className="cs-btn cs-btn-primary" disabled={submitting}>
              {submitting ? (
                <>
                  <span className="cs-spinner" aria-hidden="true" />
                  {t("auth.sendResetLink")}
                </>
              ) : (
                t("auth.sendResetLink")
              )}
            </button>
                  <button
                    type="button"
                    className="cs-btn cs-btn-link"
                    onClick={() => {
                      setSearchParams(selectedPortal ? { portal: selectedPortal } : {});
                    }}
                  >
                    {t("auth.backToSignIn")}
                  </button>
                </form>
              )}
              <footer className="cs-zero-phi-note">{t("security.zeroPhiNotice")}</footer>
            </section>
          </div>
        )}
      </main>
    </div>
  );
}
