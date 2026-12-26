import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router-dom";

import { BackButton } from "../components/BackButton";
import { BrandMark } from "../components/BrandMark";
import { LanguageToggle } from "../components/LanguageToggle";
import { PasswordInput } from "../components/PasswordInput";
import { PasswordStrengthHint } from "../components/PasswordStrengthHint";
import { ThemeToggle } from "../components/ThemeToggle";
import {
  ApiProblemError,
  patientApi,
  type PatientRegisterResponse,
} from "../lib/apiClient";
import { setAuthSessionState } from "../lib/authMemory";
import type { SupportedLocale } from "../lib/i18n";

export function PatientRegisterPage() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();

  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [contactNumber, setContactNumber] = useState("");
  const [permanentAddress, setPermanentAddress] = useState("");
  const [password, setPassword] = useState("");
  const [dpdpConsent, setDpdpConsent] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [pendingConfirmation, setPendingConfirmation] =
    useState<PatientRegisterResponse | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!dpdpConsent) {
      setError("Please confirm consent to continue registration.");
      return;
    }

    setSubmitting(true);
    try {
      const locale: SupportedLocale = i18n.language === "kn" ? "kn" : "en";
      const result = await patientApi.register({
        full_name: fullName.trim(),
        email: email.trim(),
        contact_number: contactNumber.trim(),
        permanent_address: permanentAddress.trim(),
        password,
        preferred_locale: locale,
        dpdp_consent_accepted: true,
      });

      if (result.session_active) {
        setAuthSessionState({
          accessToken: result.access_token,
          sessionBindingToken: result.session_binding_token,
          aal: result.aal ?? "aal1",
          mfaRequired: false,
          activeClinicId: null,
          activeClinicSessionVersion: result.active_clinic_session_version,
        });
        navigate("/portal/profile");
      } else {
        setPendingConfirmation(result);
      }
    } catch (err) {
      setError(
        err instanceof ApiProblemError ? err.detail : "Unable to complete patient registration.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="cs-entry-shell">
      <header className="cs-entry-topbar">
        <div className="cs-brand-lockup">
          <BrandMark />
          <div className="cs-topbar-title-row">
            <h1 className="cs-entry-brand-title">{t("app.name")}</h1>
            <span className="cs-badge">{t("register.badge")}</span>
          </div>
        </div>
        <div className="cs-auth-header-actions">
          <BackButton fallbackTo="/login?portal=patient" />
          <ThemeToggle />
          <LanguageToggle />
        </div>
      </header>

      <main className="cs-entry-form-wrap">
        <section className="cs-card cs-register-card">
          <div style={{ marginBottom: "1rem" }}>
            <h2 style={{ marginTop: 0 }}>{t("register.title")}</h2>
            <p className="cs-muted" style={{ marginBottom: 0 }}>
              {t("register.subtitle")}
            </p>
          </div>

        {pendingConfirmation ? (
          <div className="cs-form cs-form-animate">
            <h2>{t("register.verificationTitle")}</h2>
            <p className="cs-alert cs-alert-info">{pendingConfirmation.message}</p>
            <div className="cs-patient-id-box">
              <span className="cs-muted">{t("register.patientIdGenerated")}</span>
              <strong
                className="cs-patient-id-value"
                data-testid="generated-namma-arogya-id"
              >
                {pendingConfirmation.patient.namma_arogya_id}
              </strong>
            </div>
            <Link to="/login?portal=patient" className="cs-btn cs-btn-primary cs-link-btn">
              {t("auth.backToSignIn")}
            </Link>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="cs-form" aria-label="Patient registration form">
            <h2>{t("register.title")}</h2>

            <label className="cs-field" htmlFor="reg-full-name">
              <span>{t("register.fullName")}</span>
              <input
                id="reg-full-name"
                name="full_name"
                type="text"
                required
                minLength={2}
                maxLength={150}
                autoComplete="name"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
              />
            </label>

            <label className="cs-field" htmlFor="reg-email">
              <span>{t("register.email")}</span>
              <input
                id="reg-email"
                name="email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </label>

            <label className="cs-field" htmlFor="reg-contact">
              <span>{t("register.contactNumber")}</span>
              <input
                id="reg-contact"
                name="contact_number"
                type="tel"
                required
                minLength={10}
                maxLength={20}
                autoComplete="tel"
                placeholder="+91 98765 43210"
                value={contactNumber}
                onChange={(e) => setContactNumber(e.target.value)}
              />
              <small className="cs-field-hint">{t("register.contactHint")}</small>
            </label>

            <label className="cs-field" htmlFor="reg-address">
              <span>{t("register.permanentAddress")}</span>
              <textarea
                id="reg-address"
                name="permanent_address"
                required
                minLength={5}
                maxLength={500}
                rows={3}
                value={permanentAddress}
                onChange={(e) => setPermanentAddress(e.target.value)}
              />
            </label>

            <label className="cs-field" htmlFor="patient-reg-password">
              <span>{t("register.password")}</span>
              <PasswordInput
                id="patient-reg-password"
                name="password"
                required
                minLength={12}
                maxLength={256}
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                showLabel={t("auth.showPassword")}
                hideLabel={t("auth.hidePassword")}
              />
              <PasswordStrengthHint value={password} />
            </label>

            <label className="cs-checkbox-field" htmlFor="reg-dpdp-consent">
              <input
                id="reg-dpdp-consent"
                name="dpdp_consent_accepted"
                type="checkbox"
                required
                checked={dpdpConsent}
                onChange={(e) => setDpdpConsent(e.target.checked)}
              />
              <span>{t("register.dpdpConsent")}</span>
            </label>

            <p className="cs-alert cs-alert-info">{t("register.noAadhaarNotice")}</p>

            {error && (
              <p className="cs-alert cs-alert-error" role="alert">
                {error}
              </p>
            )}

            <button type="submit" className="cs-btn cs-btn-primary" disabled={submitting}>
              {submitting ? (
                <>
                  <span className="cs-spinner" aria-hidden="true" />
                  {t("register.submitting")}
                </>
              ) : (
                t("register.submitButton")
              )}
            </button>

            <Link to="/login?portal=patient" className="cs-btn cs-btn-link cs-link-btn">
              {t("register.haveAccount")}
            </Link>
          </form>
        )}

        <footer className="cs-zero-phi-note">{t("security.zeroPhiNotice")}</footer>
        </section>
      </main>
    </div>
  );
}
