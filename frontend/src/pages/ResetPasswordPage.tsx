import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useSearchParams } from "react-router-dom";

import { BackButton } from "../components/BackButton";
import { BrandMark } from "../components/BrandMark";
import { LanguageToggle } from "../components/LanguageToggle";
import { PasswordInput } from "../components/PasswordInput";
import { PasswordStrengthHint } from "../components/PasswordStrengthHint";
import { ThemeToggle } from "../components/ThemeToggle";
import { ApiProblemError, authApi } from "../lib/apiClient";

export function ResetPasswordPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const tokenHash = params.get("token_hash") ?? "";

  const [newPassword, setNewPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await authApi.resetPassword(tokenHash, newPassword);
      setDone(true);
    } catch (err) {
      setError(err instanceof ApiProblemError ? err.detail : "Password reset failed.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="cs-auth-layout">
      <section className="cs-card cs-auth-card">
        <header className="cs-auth-header">
          <div className="cs-brand-lockup">
            <BrandMark />
            <div>
              <h1>{t("app.name")}</h1>
              <p className="cs-muted" style={{ margin: 0, fontSize: "0.86rem" }}>
                {t("auth.resetTitle")}
              </p>
            </div>
          </div>
          <div className="cs-auth-header-actions">
            <BackButton fallbackTo="/login" />
            <ThemeToggle />
            <LanguageToggle />
          </div>
        </header>

        {done ? (
          <div className="cs-form cs-form-animate">
            <p className="cs-alert cs-alert-info">
              Password updated and all prior sessions were revoked.
            </p>
            <button
              type="button"
              className="cs-btn cs-btn-primary"
              onClick={() => navigate("/login", { replace: true })}
            >
              {t("auth.backToSignIn")}
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="cs-form">
            <label className="cs-field" htmlFor="reset-new-password">
              <span>{t("auth.newPassword")}</span>
              <PasswordInput
                id="reset-new-password"
                name="new_password"
                minLength={12}
                required
                autoComplete="new-password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                showLabel={t("auth.showPassword")}
                hideLabel={t("auth.hidePassword")}
              />
              <PasswordStrengthHint value={newPassword} />
            </label>
            {error && (
              <p className="cs-alert cs-alert-error" role="alert">
                {error}
              </p>
            )}
            <button
              type="submit"
              className="cs-btn cs-btn-primary"
              disabled={submitting || !tokenHash}
            >
              {submitting ? (
                <>
                  <span className="cs-spinner" aria-hidden="true" />
                  {t("auth.confirmReset")}
                </>
              ) : (
                t("auth.confirmReset")
              )}
            </button>
          </form>
        )}

        <footer className="cs-zero-phi-note">{t("security.zeroPhiNotice")}</footer>
      </section>
    </main>
  );
}
