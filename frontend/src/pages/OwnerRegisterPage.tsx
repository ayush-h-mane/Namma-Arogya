import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router-dom";

import { BackButton } from "../components/BackButton";
import { BrandMark } from "../components/BrandMark";
import { LanguageToggle } from "../components/LanguageToggle";
import { PasswordInput } from "../components/PasswordInput";
import { PasswordStrengthHint } from "../components/PasswordStrengthHint";
import { ThemeToggle } from "../components/ThemeToggle";
import { ApiProblemError, ownerApi } from "../lib/apiClient";

export function OwnerRegisterPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();

  const [ownerFullName, setOwnerFullName] = useState("");
  const [email, setEmail] = useState("");
  const [contactPhone, setContactPhone] = useState("");
  const [password, setPassword] = useState("");
  const [facilityName, setFacilityName] = useState("");
  const [facilityType, setFacilityType] = useState<
    "clinic" | "hospital" | "dental_clinic" | "diagnostic_center"
  >("clinic");
  const [licenseNumber, setLicenseNumber] = useState("");
  const [city, setCity] = useState("Bengaluru");
  const [stateName, setStateName] = useState("Karnataka");
  const [addressLine, setAddressLine] = useState("");
  const [facilityPhone, setFacilityPhone] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingMessage, setPendingMessage] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await ownerApi.register({
        owner_full_name: ownerFullName.trim(),
        email: email.trim(),
        contact_phone: contactPhone.trim(),
        password,
        facility_name: facilityName.trim(),
        facility_type: facilityType,
        license_number: licenseNumber.trim(),
        city: city.trim(),
        state: stateName.trim(),
        address_line: addressLine.trim(),
        facility_phone: facilityPhone.trim(),
      });
      if (res.session_active) {
        navigate("/owner");
      } else {
        setPendingMessage(res.message);
      }
    } catch (err) {
      setError(
        err instanceof ApiProblemError
          ? err.detail
          : "Unable to register your clinic or hospital.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="cs-entry-shell cs-owner-theme">
      <header className="cs-entry-topbar">
        <div className="cs-brand-lockup">
          <BrandMark />
          <div>
            <strong>{t("app.name")}</strong>
            <span className="cs-badge" style={{ marginLeft: "0.5rem" }}>{t("owner.badge")}</span>
          </div>
        </div>
        <div className="cs-auth-header-actions">
          <BackButton fallbackTo="/login?portal=owner" />
          <ThemeToggle />
          <LanguageToggle />
        </div>
      </header>

      <main className="cs-entry-form-wrap">
        <section className="cs-card cs-register-card">
          <div style={{ marginBottom: "1rem" }}>
            <h1 style={{ marginTop: 0 }}>{t("owner.badge")}</h1>
            <p className="cs-muted" style={{ marginBottom: 0 }}>
              Register your clinic or hospital with its Clinical Establishment / KPME license
              number.
            </p>
          </div>

        {pendingMessage ? (
          <div className="cs-form cs-form-animate">
            <h2>Verify your email to open Facility Admin</h2>
            <p className="cs-alert cs-alert-info">{pendingMessage}</p>
            <Link to="/login?portal=owner" className="cs-btn cs-btn-primary cs-link-btn">
              Return to Owner Sign In
            </Link>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="cs-form" data-testid="owner-register-form">
            <h2>Owner &amp; Facility Details</h2>

            <div className="cs-grid-2">
              <label className="cs-field" htmlFor="owner-reg-name">
                <span>Owner / Medical Director name</span>
                <input
                  id="owner-reg-name"
                  name="owner_full_name"
                  required
                  minLength={2}
                  autoComplete="name"
                  value={ownerFullName}
                  onChange={(e) => setOwnerFullName(e.target.value)}
                />
              </label>
              <label className="cs-field" htmlFor="owner-reg-phone">
                <span>Owner contact number</span>
                <input
                  id="owner-reg-phone"
                  name="contact_phone"
                  type="tel"
                  required
                  minLength={10}
                  autoComplete="tel"
                  placeholder="+91 98765 00000"
                  value={contactPhone}
                  onChange={(e) => setContactPhone(e.target.value)}
                />
              </label>
              <label className="cs-field" htmlFor="owner-reg-email">
                <span>Owner email address</span>
                <input
                  id="owner-reg-email"
                  name="email"
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </label>
              <label className="cs-field" htmlFor="owner-reg-password">
                <span>Password (min 12 chars)</span>
                <PasswordInput
                  id="owner-reg-password"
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

            <h3 style={{ marginTop: "0.5rem" }}>Licensed Clinic / Hospital</h3>
            <div className="cs-grid-2">
              <label className="cs-field" htmlFor="owner-fac-name">
                <span>Facility name</span>
                <input
                  id="owner-fac-name"
                  name="facility_name"
                  required
                  minLength={3}
                  placeholder="e.g., Shanti Multispecialty Clinic"
                  value={facilityName}
                  onChange={(e) => setFacilityName(e.target.value)}
                />
              </label>
              <label className="cs-field" htmlFor="owner-fac-type">
                <span>Facility type</span>
                <select
                  id="owner-fac-type"
                  name="facility_type"
                  value={facilityType}
                  onChange={(e) =>
                    setFacilityType(
                      e.target.value as
                        | "clinic"
                        | "hospital"
                        | "dental_clinic"
                        | "diagnostic_center",
                    )
                  }
                >
                  <option value="clinic">Outpatient Clinic</option>
                  <option value="hospital">Hospital</option>
                  <option value="dental_clinic">Dental Clinic</option>
                  <option value="diagnostic_center">Diagnostic Center</option>
                </select>
              </label>
              <label className="cs-field" htmlFor="owner-fac-license">
                <span>Clinical Establishment / KPME License Number</span>
                <input
                  id="owner-fac-license"
                  name="license_number"
                  required
                  minLength={4}
                  placeholder="e.g., KPME-BLR-2026-00412"
                  value={licenseNumber}
                  onChange={(e) => setLicenseNumber(e.target.value)}
                />
              </label>
              <label className="cs-field" htmlFor="owner-fac-phone">
                <span>Facility reception phone</span>
                <input
                  id="owner-fac-phone"
                  name="facility_phone"
                  type="tel"
                  required
                  minLength={10}
                  placeholder="+91 80 2345 6789"
                  value={facilityPhone}
                  onChange={(e) => setFacilityPhone(e.target.value)}
                />
              </label>
              <label className="cs-field" htmlFor="owner-fac-city">
                <span>City</span>
                <input
                  id="owner-fac-city"
                  name="city"
                  required
                  minLength={2}
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                />
              </label>
              <label className="cs-field" htmlFor="owner-fac-state">
                <span>State</span>
                <input
                  id="owner-fac-state"
                  name="state"
                  required
                  minLength={2}
                  value={stateName}
                  onChange={(e) => setStateName(e.target.value)}
                />
              </label>
            </div>

            <label className="cs-field" htmlFor="owner-fac-address">
              <span>Facility street address</span>
              <textarea
                id="owner-fac-address"
                name="address_line"
                required
                minLength={5}
                rows={2}
                value={addressLine}
                onChange={(e) => setAddressLine(e.target.value)}
              />
            </label>

            <p className="cs-alert cs-alert-subtle">
              Privacy separation: Facility owner accounts manage licensing, verified doctors, and
              staff rosters only — they never access patient medical records.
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
                  Registering facility...
                </>
              ) : (
                "Register Clinic / Hospital"
              )}
            </button>

            <Link to="/login?portal=owner" className="cs-btn cs-btn-link cs-link-btn">
              Already registered a facility? Owner Sign In
            </Link>
          </form>
        )}

        <footer className="cs-zero-phi-note">{t("security.zeroPhiNotice")}</footer>
        </section>
      </main>
    </div>
  );
}
