import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router-dom";

import { BackButton } from "../components/BackButton";
import { BrandMark } from "../components/BrandMark";
import { LanguageToggle } from "../components/LanguageToggle";
import { PasswordInput } from "../components/PasswordInput";
import { PasswordStrengthHint } from "../components/PasswordStrengthHint";
import { ThemeToggle } from "../components/ThemeToggle";
import { ApiProblemError, labApi } from "../lib/apiClient";

export function LabRegisterPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();

  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [contactPhone, setContactPhone] = useState("");
  const [password, setPassword] = useState("");
  const [labName, setLabName] = useState("");
  const [licenseNumber, setLicenseNumber] = useState("");
  const [isExternalLab, setIsExternalLab] = useState(true);
  const [labAddress, setLabAddress] = useState("");
  const [city, setCity] = useState("Bengaluru");
  const [stateName, setStateName] = useState("Karnataka");

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingMessage, setPendingMessage] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const outcome = await labApi.register({
        full_name: fullName.trim(),
        email: email.trim(),
        contact_phone: contactPhone.trim(),
        password,
        lab_name: labName.trim(),
        license_number: licenseNumber.trim(),
        is_external_lab: isExternalLab,
        lab_address: labAddress.trim(),
        city: city.trim(),
        state: stateName.trim(),
      });
      if (outcome.session_active) {
        navigate("/lab");
        return;
      }
      setPendingMessage(outcome.message);
    } catch (err) {
      setError(
        err instanceof ApiProblemError
          ? err.detail
          : "Unable to register lab technician.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="cs-entry-shell cs-lab-theme">
      <header className="cs-entry-topbar">
        <div className="cs-brand-lockup">
          <BrandMark />
          <div className="cs-topbar-title-row">
            <strong>{t("app.name")}</strong>
            <span className="cs-badge">{t("lab.badge")}</span>
          </div>
        </div>
        <div className="cs-auth-header-actions">
          <BackButton fallbackTo="/login?portal=lab_technician" />
          <ThemeToggle />
          <LanguageToggle />
        </div>
      </header>

      <main className="cs-entry-form-wrap">
        <section className="cs-card cs-register-card">
          <div style={{ marginBottom: "1rem" }}>
            <h1 style={{ marginTop: 0 }}>Lab &amp; Diagnostic Technician Registration</h1>
            <p className="cs-muted" style={{ marginBottom: 0 }}>
              Register your diagnostic laboratory account using your official lab license number
              and lab address when operating as an external independent center.
            </p>
          </div>

          {pendingMessage ? (
            <div className="cs-form cs-form-animate">
              <h2>Confirm your email to open Lab Portal</h2>
              <p className="cs-alert cs-alert-info">{pendingMessage}</p>
              <Link to="/login?portal=lab_technician" className="cs-btn cs-btn-primary cs-link-btn">
                Return to Lab Technician Sign In
              </Link>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="cs-form" data-testid="lab-register-form">
              <h2>Technician Credentials</h2>

              <div className="cs-grid-2">
                <label className="cs-field" htmlFor="lab-reg-name">
                  <span>Lab Technician full name</span>
                  <input
                    id="lab-reg-name"
                    name="full_name"
                    required
                    minLength={2}
                    maxLength={150}
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                  />
                </label>

                <label className="cs-field" htmlFor="lab-reg-phone">
                  <span>Contact mobile number</span>
                  <input
                    id="lab-reg-phone"
                    name="contact_phone"
                    type="tel"
                    required
                    placeholder="+91 98450 00000"
                    value={contactPhone}
                    onChange={(e) => setContactPhone(e.target.value)}
                  />
                </label>
              </div>

              <div className="cs-grid-2">
                <label className="cs-field" htmlFor="lab-reg-email">
                  <span>{t("auth.email")}</span>
                  <input
                    id="lab-reg-email"
                    name="email"
                    type="email"
                    required
                    autoComplete="username"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                </label>

                <label className="cs-field" htmlFor="lab-reg-password">
                  <span>{t("register.password")}</span>
                  <PasswordInput
                    id="lab-reg-password"
                    name="password"
                    required
                    minLength={12}
                    maxLength={128}
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    showLabel={t("auth.showPassword")}
                    hideLabel={t("auth.hidePassword")}
                  />
                  <PasswordStrengthHint value={password} />
                </label>
              </div>

              <h2 style={{ marginTop: "0.5rem" }}>Laboratory License &amp; Address</h2>

              <div className="cs-grid-2">
                <label className="cs-field" htmlFor="lab-reg-center">
                  <span>Diagnostic Lab name</span>
                  <input
                    id="lab-reg-center"
                    name="lab_name"
                    required
                    minLength={3}
                    maxLength={150}
                    placeholder="e.g. Namma Precision Diagnostics"
                    value={labName}
                    onChange={(e) => setLabName(e.target.value)}
                  />
                </label>

                <label className="cs-field" htmlFor="lab-reg-license">
                  <span>Lab License / NABL / KPME Number</span>
                  <input
                    id="lab-reg-license"
                    name="license_number"
                    required
                    minLength={4}
                    maxLength={80}
                    placeholder="e.g. NABL-MC-2026-4410"
                    value={licenseNumber}
                    onChange={(e) => setLicenseNumber(e.target.value)}
                  />
                </label>
              </div>

              <label className="cs-checkbox-field" htmlFor="lab-reg-external">
                <input
                  id="lab-reg-external"
                  name="is_external_lab"
                  type="checkbox"
                  checked={isExternalLab}
                  onChange={(e) => setIsExternalLab(e.target.checked)}
                />
                <span>
                  This is an external / independent diagnostic lab (requires full lab address)
                </span>
              </label>

              <label className="cs-field" htmlFor="lab-reg-address">
                <span>
                  {isExternalLab ? "External Lab Full Address *" : "Lab Address (optional for in-house)"}
                </span>
                <input
                  id="lab-reg-address"
                  name="lab_address"
                  required={isExternalLab}
                  minLength={isExternalLab ? 5 : 0}
                  maxLength={300}
                  placeholder="Floor, Street, Locality, PIN Code"
                  value={labAddress}
                  onChange={(e) => setLabAddress(e.target.value)}
                />
              </label>

              <div className="cs-grid-2">
                <label className="cs-field" htmlFor="lab-reg-city">
                  <span>City</span>
                  <input
                    id="lab-reg-city"
                    name="city"
                    required
                    minLength={2}
                    maxLength={80}
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                  />
                </label>

                <label className="cs-field" htmlFor="lab-reg-state">
                  <span>State</span>
                  <input
                    id="lab-reg-state"
                    name="state"
                    required
                    minLength={2}
                    maxLength={80}
                    value={stateName}
                    onChange={(e) => setStateName(e.target.value)}
                  />
                </label>
              </div>

              <p className="cs-alert cs-alert-subtle">
                Privacy guarantee: Diagnostic technicians process test orders and upload verified
                PDF/image reports without access to private clinical notes or history.
              </p>

              {error && (
                <p className="cs-alert cs-alert-error" role="alert">
                  {error}
                </p>
              )}

              <button type="submit" className="cs-btn cs-btn-primary" disabled={submitting}>
                {submitting ? (
                  <>
                    <span className="cs-spinner" aria-hidden="true" />
                    Registering lab technician...
                  </>
                ) : (
                  "Register Lab & Technician Account"
                )}
              </button>

              <Link to="/login?portal=lab_technician" className="cs-btn cs-btn-link cs-link-btn">
                Already registered? Lab Technician Sign In
              </Link>
            </form>
          )}

          <footer className="cs-zero-phi-note">{t("security.zeroPhiNotice")}</footer>
        </section>
      </main>
    </div>
  );
}
