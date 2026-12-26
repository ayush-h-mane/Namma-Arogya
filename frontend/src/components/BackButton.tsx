import { useTranslation } from "react-i18next";

import { useSafeBack } from "../lib/navigationHistory";

interface BackButtonProps {
  fallbackTo?: string;
  label?: string;
  onClick?: () => void;
  className?: string;
  testId?: string;
}

export function BackButton({
  fallbackTo = "/login",
  label,
  onClick,
  className,
  testId,
}: BackButtonProps) {
  const { t } = useTranslation();
  const { goBack } = useSafeBack(fallbackTo);
  const visibleLabel = label ?? t("nav.back");

  return (
    <button
      type="button"
      className={className ? `cs-btn cs-btn-secondary cs-back-btn ${className}` : "cs-btn cs-btn-secondary cs-back-btn"}
      data-testid={testId ?? "nav-back-btn"}
      aria-label={label ?? t("nav.backToPrevious")}
      onClick={onClick ?? goBack}
    >
      <svg
        width="15"
        height="15"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        className="cs-back-arrow"
      >
        <path d="M10 3L5 8l5 5" />
      </svg>
      <span>{visibleLabel}</span>
    </button>
  );
}
