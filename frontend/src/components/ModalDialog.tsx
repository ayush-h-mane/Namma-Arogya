import { useEffect, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

interface ModalDialogProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly title: string;
  readonly subtitle?: string | null;
  readonly eyebrow?: string | null;
  readonly maxWidthPx?: number;
  readonly testId?: string;
  readonly children: ReactNode;
}

export function ModalDialog({
  open,
  onClose,
  title,
  subtitle,
  eyebrow,
  maxWidthPx = 480,
  testId = "modal-dialog",
  children,
}: ModalDialogProps) {
  const { t } = useTranslation();

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="cs-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby={`${testId}-title`}
      data-testid={testId}
      onClick={onClose}
    >
      <div
        className="cs-modal-card"
        style={{ maxWidth: maxWidthPx }}
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          className="cs-modal-close"
          data-testid="modal-close-btn"
          aria-label={t("app.closeWindow", "Close")}
          title={t("app.closeWindow", "Close")}
          onClick={onClose}
        >
          <span aria-hidden="true">&times;</span>
        </button>

        <div className="cs-modal-header">
          {eyebrow && <span className="cs-eyebrow">{eyebrow}</span>}
          <h2 id={`${testId}-title`} className="cs-modal-title">
            {title}
          </h2>
          {subtitle && <p className="cs-muted cs-modal-subtitle">{subtitle}</p>}
        </div>

        <div className="cs-modal-body">{children}</div>
      </div>
    </div>
  );
}
