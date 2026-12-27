import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

interface ToastBannerProps {
  tone: "info" | "error";
  message: string;
  onDismiss?: () => void;
  testId?: string;
}

export function ToastBanner({ tone, message, onDismiss, testId }: ToastBannerProps) {
  const { t } = useTranslation();
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    setDismissed(false);
  }, [message]);

  if (dismissed) return null;

  return (
    <div
      className={`cs-alert cs-toast ${tone === "error" ? "cs-alert-error" : "cs-alert-info"}`}
      role={tone === "error" ? "alert" : "status"}
      data-testid={testId}
    >
      <div className="cs-toast-content">
        <span className="cs-toast-icon" aria-hidden="true">
          {tone === "error" ? (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1">
              <circle cx="12" cy="12" r="9" />
              <path d="M12 8v5M12 16h.01" strokeLinecap="round" />
            </svg>
          ) : (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
              <circle cx="12" cy="12" r="9" />
              <path d="M8.5 12.5l2.5 2.5 4.5-5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          )}
        </span>
        <span>{message}</span>
      </div>
      <button
        type="button"
        className="cs-toast-close"
        data-testid="toast-close-btn"
        aria-label={t("app.dismissMessage", "Dismiss message")}
        title={t("app.dismissMessage", "Dismiss message")}
        onClick={() => {
          setDismissed(true);
          onDismiss?.();
        }}
      >
        &times;
      </button>
    </div>
  );
}
