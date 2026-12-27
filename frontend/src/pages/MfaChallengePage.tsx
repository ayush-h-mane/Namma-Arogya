import { useEffect, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { BackButton } from "../components/BackButton";
import { BrandMark } from "../components/BrandMark";
import { PortalSkeleton } from "../components/PortalSkeleton";
import { HeaderOptions } from "../components/HeaderOptions";
import { ApiProblemError, authApi, doctorApi } from "../lib/apiClient";
import { clearAuthMemory, setAuthSessionState } from "../lib/authMemory";

export function MfaChallengePage() {
  const { t } = useTranslation();
  const navigate = useNavigate();

  const [loading, setLoading] = useState(true);
  const [hasVerifiedFactor, setHasVerifiedFactor] = useState(false);
  const [factorId, setFactorId] = useState<string | undefined>(undefined);
  const [enrollSecret, setEnrollSecret] = useState<string | null>(null);
  const [copiedSecret, setCopiedSecret] = useState(false);
  const [code, setCode] = useState("");
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [copiedRecovery, setCopiedRecovery] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let active = true;
    async function loadMfaState() {
      setLoading(true);
      setError(null);
      try {
        const status = await authApi.mfaStatus();
        if (!active) return;

        const verified = status.factors.find((f) => f.status === "verified");
        if (verified) {
          setHasVerifiedFactor(true);
          setFactorId(verified.id);
          if (status.aal === "aal2" && !status.mfa_required) {
            await proceedToDoctorPortal();
            return;
          }
        } else {
          // Begin TOTP enrollment automatically for verified doctors setting up 2FA
          const enrolled = await authApi.mfaEnroll("Namma Arogya Authenticator");
          if (!active) return;
          setHasVerifiedFactor(false);
          setFactorId(enrolled.factor_id);
          setEnrollSecret(enrolled.secret_base32);
        }
      } catch (err) {
        if (!active) return;
        setError(
          err instanceof ApiProblemError
            ? err.detail
            : "Unable to initialize two-factor verification. Sign in as a verified doctor first.",
        );
      } finally {
        if (active) setLoading(false);
      }
    }
    void loadMfaState();
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function proceedToDoctorPortal() {
    const me = await authApi.me();
    if (!me.is_verified_doctor) {
      await authApi.logout().catch(() => undefined);
      clearAuthMemory();
      navigate("/login?portal=doctor", { replace: true });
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
  }

  async function handleVerify(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const result = await authApi.mfaVerify(factorId, undefined, code.trim());
      setAuthSessionState({
        accessToken: result.access_token,
        sessionBindingToken: result.session_binding_token,
        aal: result.aal,
        mfaRequired: false,
        activeClinicId: result.active_clinic_id,
        activeClinicSessionVersion: result.active_clinic_session_version,
      });

      if (result.recovery_codes && result.recovery_codes.length > 0) {
        setRecoveryCodes(result.recovery_codes);
        return;
      }

      await proceedToDoctorPortal();
    } catch (err) {
      setError(err instanceof ApiProblemError ? err.detail : "MFA verification failed.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCopyText(value: string, kind: "secret" | "recovery") {
    if (typeof navigator === "undefined" || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(value);
      if (kind === "secret") {
        setCopiedSecret(true);
        setTimeout(() => setCopiedSecret(false), 2000);
      } else {
        setCopiedRecovery(true);
        setTimeout(() => setCopiedRecovery(false), 2000);
      }
    } catch {
      // Clipboard unavailable
    }
  }

  async function handleCancelAndSignOut() {
    await authApi.logout().catch(() => undefined);
    clearAuthMemory();
    navigate("/login?portal=doctor", { replace: true });
  }

  if (loading) {
    return (
      <PortalSkeleton
        themeClass="cs-doctor-theme"
        label="Checking two-factor verification status..."
      />
    );
  }

  return (
    <div className="cs-entry-shell cs-doctor-theme">
      <header className="cs-entry-topbar">
        <div className="cs-brand-lockup">
          <BrandMark />
          <div>
            <strong>{t("app.name")}</strong>
            <span className="cs-badge" style={{ marginLeft: "0.5rem" }}>{t("doctor.badge")} · AAL2</span>
          </div>
        </div>
        <div className="cs-auth-header-actions">
          <BackButton fallbackTo="/login?portal=doctor" />
          <HeaderOptions themeOnly />
        </div>
      </header>

      <main className="cs-entry-form-wrap cs-entry-form-narrow">
        <section className="cs-card cs-auth-card" data-testid="doctor-mfa-card">
          <h1>{hasVerifiedFactor ? t("auth.mfaTitle") : "Set up Authenticator App (2FA)"}</h1>

        {recoveryCodes ? (
          <div className="cs-form cs-form-animate" data-testid="mfa-recovery-codes">
            <p className="cs-alert cs-alert-info">
              Two-factor authentication is now active on your doctor account. Save these 8 one-time
              recovery codes in a secure offline location — they are shown only once.
            </p>
            <div className="cs-patient-id-box">
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
                  gap: "0.45rem",
                  fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                  fontSize: "0.95rem",
                }}
              >
                {recoveryCodes.map((rc) => (
                  <span key={rc}>{rc}</span>
                ))}
              </div>
            </div>
            <button
              type="button"
              className="cs-btn cs-btn-secondary"
              onClick={() => void handleCopyText(recoveryCodes.join("\n"), "recovery")}
            >
              {copiedRecovery ? "Recovery codes copied" : "Copy recovery codes"}
            </button>
            <button
              type="button"
              className="cs-btn cs-btn-primary"
              onClick={() => void proceedToDoctorPortal()}
            >
              Continue to Doctor Portal
            </button>
          </div>
        ) : (
          <form onSubmit={handleVerify} className="cs-form">
            {!hasVerifiedFactor && enrollSecret ? (
              <>
                <p className="cs-muted">
                  Add this setup key to Google Authenticator, Microsoft Authenticator, or Authy
                  (time-based 6-digit TOTP), then enter the generated code below.
                </p>
                <div className="cs-patient-id-box">
                  <span className="cs-eyebrow">Manual Setup Key (Base32)</span>
                  <strong
                    className="cs-contour-pill"
                    style={{ fontSize: "1rem", wordBreak: "break-all" }}
                    data-testid="mfa-enroll-secret"
                  >
                    {enrollSecret}
                  </strong>
                  <button
                    type="button"
                    className="cs-btn cs-btn-quiet"
                    style={{ alignSelf: "flex-start", marginTop: "0.25rem" }}
                    onClick={() => void handleCopyText(enrollSecret, "secret")}
                  >
                    {copiedSecret ? "Key copied" : "Copy setup key"}
                  </button>
                </div>
              </>
            ) : (
              <p className="cs-muted">
                {t("auth.mfaHint")} If your device is unavailable, enter one of your saved
                8-character recovery codes.
              </p>
            )}

            <label className="cs-field" htmlFor="mfa-code">
              <span>{t("auth.mfaCode")}</span>
              <input
                id="mfa-code"
                name="code"
                type="text"
                inputMode="text"
                autoComplete="one-time-code"
                required
                minLength={6}
                maxLength={16}
                placeholder="123456 or XXXX-XXXX"
                value={code}
                onChange={(e) => setCode(e.target.value)}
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
                  {t("auth.verifyMfa")}
                </>
              ) : (
                t("auth.verifyMfa")
              )}
            </button>
            <button
              type="button"
              className="cs-btn cs-btn-quiet"
              onClick={() => void handleCancelAndSignOut()}
            >
              {t("auth.signOut")}
            </button>
          </form>
        )}

        <footer className="cs-zero-phi-note">{t("security.zeroPhiNotice")}</footer>
        </section>
      </main>
    </div>
  );
}
