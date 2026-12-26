import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router-dom";

import { BackButton } from "../components/BackButton";
import { BrandMark } from "../components/BrandMark";
import { LanguageToggle } from "../components/LanguageToggle";
import { PasswordInput } from "../components/PasswordInput";
import { PasswordStrengthHint } from "../components/PasswordStrengthHint";
import { ThemeToggle } from "../components/ThemeToggle";
import { ApiProblemError } from "../lib/apiClient";
import { insuranceApi } from "../lib/v3ApiClient";

export function InsurerRegisterPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();

  const [companyName, setCompanyName] = useState("");
  const [underwriterName, setUnderwriterName] = useState("");
  const [irdaiNumber, setIrdaiNumber] = useState("");
  const [contactPhone, setContactPhone] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingMessage, setPendingMessage] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await insuranceApi.register({
        company_name: companyName.trim(),
        underwriter_full_name: underwriterName.trim(),
        email: email.trim(),
        contact_phone: contactPhone.trim(),
        irdai_registration_number: irdaiNumber.trim(),
        password,
      });
      if (res.session_active) {
        navigate("/insurance");
      } else {
        setPendingMessage(res.message);
      }
    } catch (err) {
      setError(
        err instanceof ApiProblemError
          ? err.detail
          : "Unable to register health insurance underwriter.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="cs-entry-shell cs-insurance-theme">
      <header className="cs-entry-topbar">
        <div className="cs-brand-lockup">
          <BrandMark />
          <div>
            <strong>{t("app.name")}</strong>
            <span className="cs-badge" style={{ marginLeft: "0.5rem" }}>{t("insurance.badge")}</span>
          </div>
        </div>
        <div className="cs-auth-header-actions">
          <BackButton fallbackTo="/login?portal=insurer" />
          <ThemeToggle />
          <LanguageToggle />
        </div>
      </header>

      <main className="cs-entry-form-wrap">
        <section className="cs-card cs-register-card">
          <div style={{ marginBottom: "1rem" }}>
            <h1 style={{ marginTop: 0 }}>{t("insurance.badge")}</h1>
            <p className="cs-muted" style={{ marginBottom: 0 }}>
              Register an IRDAI-licensed health insurer underwriter portal to verify
              patient-consented doctor clearance certificates.
            </p>
          </div>

        {pendingMessage ? (
          <div className="cs-form cs-form-animate">
            <h2>Confirm your email to open Health Insurance Portal</h2>
            <p className="cs-alert cs-alert-info">{pendingMessage}</p>
            <Link to="/login?portal=insurer" className="cs-btn cs-btn-primary cs-link-btn">
              Return to Insurer Sign In
            </Link>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="cs-form" data-testid="insurer-register-form">
            <h2>Insurer &amp; Underwriter Registration</h2>

            <div className="cs-grid-2">
              <label className="cs-field" htmlFor="insurer-reg-company">
                <span>Insurance company name</span>
                <input
                  id="insurer-reg-company"
                  name="company_name"
                  required
                  minLength={2}
                  placeholder="e.g., Suraksha Health Assurance Ltd."
                  value={companyName}
                  onChange={(e) => setCompanyName(e.target.value)}
                />
              </label>

              <label className="cs-field" htmlFor="insurer-reg-irdai">
                <span>IRDAI registration number</span>
                <input
                  id="insurer-reg-irdai"
                  name="irdai_registration_number"
                  required
                  minLength={4}
                  placeholder="e.g., IRDAI-REG-2026-108"
                  value={irdaiNumber}
                  onChange={(e) => setIrdaiNumber(e.target.value)}
                />
              </label>

              <label className="cs-field" htmlFor="insurer-reg-name">
                <span>Lead underwriter full name</span>
                <input
                  id="insurer-reg-name"
                  name="underwriter_full_name"
                  required
                  minLength={2}
                  autoComplete="name"
                  value={underwriterName}
                  onChange={(e) => setUnderwriterName(e.target.value)}
                />
              </label>

              <label className="cs-field" htmlFor="insurer-reg-phone">
                <span>Official contact number</span>
                <input
                  id="insurer-reg-phone"
                  name="contact_phone"
                  type="tel"
                  required
                  minLength={10}
                  autoComplete="tel"
                  placeholder="+91 98450 11223"
                  value={contactPhone}
                  onChange={(e) => setContactPhone(e.target.value)}
                />
              </label>

              <label className="cs-field" htmlFor="insurer-reg-email">
                <span>Corporate email address</span>
                <input
                  id="insurer-reg-email"
                  name="email"
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </label>

              <label className="cs-field" htmlFor="insurer-reg-password">
                <span>Password (min 12 chars)</span>
                <PasswordInput
                  id="insurer-reg-password"
                  name="password"
                  required
                  minLength={12}
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  showLabel={t("auth.showPassword")}
                  hideLabel={t("auth.hidePassword")}
                />
                <PasswordStrengthHint value={password} />
              </label>
            </div>

            <p className="cs-alert cs-alert-subtle">
              Privacy guarantee: Health insurers see only patient-consented underwriting applications
              and doctor-certified active-condition clearance status. Private clinical notes and
              prescriptions are never accessible.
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
                  Registering underwriter portal...
                </>
              ) : (
                "Register Health Insurer"
              )}
            </button>

            <Link to="/login?portal=insurer" className="cs-btn cs-btn-link cs-link-btn">
              Already registered? Insurer Sign In
            </Link>
          </form>
        )}

        <footer className="cs-zero-phi-note">{t("security.zeroPhiNotice")}</footer>
        </section>
      </main>
    </div>
  );
}
