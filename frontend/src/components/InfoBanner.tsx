import { useEffect, useState } from "react";

interface InfoBannerProps {
  readonly tone?: "info" | "subtle" | "error";
  readonly message: string;
  readonly onDismiss?: () => void;
  readonly testId?: string;
}

export function InfoBanner({
  tone = "info",
  message,
  onDismiss,
  testId,
}: InfoBannerProps) {
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    setDismissed(false);
  }, [message]);

  if (dismissed || !message) return null;

  const toneClass =
    tone === "error"
      ? "cs-alert-error"
      : tone === "subtle"
        ? "cs-alert-subtle"
        : "cs-alert-info";

  return (
    <div
      className={`cs-alert cs-toast ${toneClass}`}
      role={tone === "error" ? "alert" : "status"}
      data-testid={testId}
    >
      <div className="cs-toast-content">
        <span>{message}</span>
      </div>
      <button
        type="button"
        className="cs-toast-close"
        data-testid="info-banner-close"
        aria-label="Close message"
        title="Close"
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
