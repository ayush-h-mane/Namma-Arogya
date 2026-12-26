import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router-dom";

import { BackButton } from "../components/BackButton";
import { BrandMark } from "../components/BrandMark";
import { LanguageToggle } from "../components/LanguageToggle";
import { PasswordInput } from "../components/PasswordInput";
import { PasswordStrengthHint } from "../components/PasswordStrengthHint";
import { ThemeToggle } from "../components/ThemeToggle";
import { ApiProblemError, pharmacyApi } from "../lib/apiClient";

export function PharmacyRegisterPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();

  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [contactPhone, setContactPhone] = useState("");
  const [password, setPassword] = useState("");
  const [storeName, setStoreName] = useState("");
  const [storeAddress, setStoreAddress] = useState("");
  const [licenseNumber, setLicenseNumber] = useState("");
  const [gstinNumber, setGstinNumber] = useState("");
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
      const outcome = await pharmacyApi.register({
        full_name: fullName.trim(),
        email: email.trim(),
        contact_phone: contactPhone.trim(),
        password,
        store_name: storeName.trim(),
        store_address: storeAddress.trim(),
        license_number: licenseNumber.trim(),
        gstin_number: gstinNumber.trim().toUpperCase(),
        city: city.trim(),
        state: stateName.trim(),
      });
      if (outcome.session_active) {
        navigate("/pharmacy");
        return;
      }
      setPendingMessage(outcome.message);
    } catch (err) {
      setError(
        err instanceof ApiProblemError
          ? err.detail
          : "Unable to register chemist store.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="cs-entry-shell cs-pharmacy-theme">
      <header className="cs-entry-topbar">
        <div className="cs-brand-lockup">
          <BrandMark />
          <div className="cs-topbar-title-row">
            <strong>{t("app.name")}</strong>
            <span className="cs-badge">{t("pharmacy.badge")}</span>
          </div>
        </div>
        <div className="cs-auth-header-actions">
          <BackButton fallbackTo="/login?portal=pharmacist" />
          <ThemeToggle />
          <LanguageToggle />
        </div>
      </header>

      <main className="cs-entry-form-wrap">
        <section className="cs-card cs-register-card">
          <div style={{ marginBottom: "1rem" }}>
            <h1 style={{ marginTop: 0 }}>Chemist &amp; Medical Store Registration</h1>
            <p className="cs-muted" style={{ marginBottom: 0 }}>
              Register your standalone chemist / pharmacy store with your Drug License number,
              15-character GSTIN, and verified store address.
            </p>
          </div>

          {pendingMessage ? (
            <div className="cs-form cs-form-animate">
              <h2>Confirm your email to open Pharmacy Portal</h2>
              <p className="cs-alert cs-alert-info">{pendingMessage}</p>
              <Link to="/login?portal=pharmacist" className="cs-btn cs-btn-primary cs-link-btn">
                Return to Pharmacy Sign In
              </Link>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="cs-form" data-testid="pharmacy-register-form">
              <h2>Chemist &amp; Account Credentials</h2>

              <div className="cs-grid-2">
                <label className="cs-field" htmlFor="pharmacy-reg-name">
                  <span>Chemist / Pharmacist full name</span>
                  <input
                    id="pharmacy-reg-name"
                    name="full_name"
                    required
                    minLength={2}
                    maxLength={150}
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                  />
                </label>

                <label className="cs-field" htmlFor="pharmacy-reg-phone">
                  <span>Contact mobile number</span>
                  <input
                    id="pharmacy-reg-phone"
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
                <label className="cs-field" htmlFor="pharmacy-reg-email">
                  <span>{t("auth.email")}</span>
                  <input
                    id="pharmacy-reg-email"
                    name="email"
                    type="email"
                    required
                    autoComplete="username"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                </label>

                <label className="cs-field" htmlFor="pharmacy-reg-password">
                  <span>{t("register.password")}</span>
                  <PasswordInput
                    id="pharmacy-reg-password"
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

              <h2 style={{ marginTop: "0.5rem" }}>Pharmacy Store &amp; Statutory Details</h2>

              <label className="cs-field" htmlFor="pharmacy-reg-store">
                <span>Pharmacy / Medical Store name</span>
                <input
                  id="pharmacy-reg-store"
                  name="store_name"
                  required
                  minLength={3}
                  maxLength={150}
                  placeholder="e.g. Namma Janatha Medicals"
                  value={storeName}
                  onChange={(e) => setStoreName(e.target.value)}
                />
              </label>

              <div className="cs-grid-2">
                <label className="cs-field" htmlFor="pharmacy-reg-license">
                  <span>Drug License Number</span>
                  <input
                    id="pharmacy-reg-license"
                    name="license_number"
                    required
                    minLength={4}
                    maxLength={80}
                    placeholder="e.g. KA-BLR-DL-2026-102"
                    value={licenseNumber}
                    onChange={(e) => setLicenseNumber(e.target.value)}
                  />
                </label>

                <label className="cs-field" htmlFor="pharmacy-reg-gstin">
                  <span>GSTIN Number (15 chars)</span>
                  <input
                    id="pharmacy-reg-gstin"
                    name="gstin_number"
                    required
                    minLength={15}
                    maxLength={15}
                    placeholder="e.g. 29ABCDE1234F1Z5"
                    value={gstinNumber}
                    onChange={(e) => setGstinNumber(e.target.value.toUpperCase())}
                  />
                </label>
              </div>

              <label className="cs-field" htmlFor="pharmacy-reg-address">
                <span>Store Full Address</span>
                <input
                  id="pharmacy-reg-address"
                  name="store_address"
                  required
                  minLength={5}
                  maxLength={300}
                  placeholder="Door No., Street, Locality, PIN Code"
                  value={storeAddress}
                  onChange={(e) => setStoreAddress(e.target.value)}
                />
              </label>

              <div className="cs-grid-2">
                <label className="cs-field" htmlFor="pharmacy-reg-city">
                  <span>City</span>
                  <input
                    id="pharmacy-reg-city"
                    name="city"
                    required
                    minLength={2}
                    maxLength={80}
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                  />
                </label>

                <label className="cs-field" htmlFor="pharmacy-reg-state">
                  <span>State</span>
                  <input
                    id="pharmacy-reg-state"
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
                Privacy guarantee: Pharmacy portals can verify finalized prescriptions by Patient ID
                without accessing private clinical notes, diagnoses, or contact PII.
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
                    Registering pharmacy store...
                  </>
                ) : (
                  "Register Chemist & Pharmacy Store"
                )}
              </button>

              <Link to="/login?portal=pharmacist" className="cs-btn cs-btn-link cs-link-btn">
                Already registered? Pharmacist Sign In
              </Link>
            </form>
          )}

          <footer className="cs-zero-phi-note">{t("security.zeroPhiNotice")}</footer>
        </section>
      </main>
    </div>
  );
}
