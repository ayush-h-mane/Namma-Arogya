import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { BackButton } from "./BackButton";
import { BrandMark } from "./BrandMark";
import { LanguageToggle } from "./LanguageToggle";
import { ThemeToggle } from "./ThemeToggle";

interface PortalHeaderProps {
  badgeLabel: string;
  subtitle?: string | null;
  extraActions?: ReactNode;
  showBack?: boolean;
  backFallback?: string;
  onSignOut: () => void;
  onSignOutAll?: () => void;
}

export function PortalHeader({
  badgeLabel,
  subtitle,
  extraActions,
  showBack = true,
  backFallback = "/login",
  onSignOut,
  onSignOutAll,
}: PortalHeaderProps) {
  const { t } = useTranslation();

  return (
    <header className="cs-topbar">
      <div className="cs-topbar-brand">
        {showBack && <BackButton fallbackTo={backFallback} />}
        <BrandMark />
        <div className="cs-topbar-title-group">
          <div className="cs-topbar-title-row">
            <strong>{t("app.name")}</strong>
            <span className="cs-badge">{badgeLabel}</span>
          </div>
          {subtitle && <span className="cs-topbar-subtitle">{subtitle}</span>}
        </div>
      </div>

      <div className="cs-topbar-actions">
        {extraActions}
        <ThemeToggle />
        <LanguageToggle />
        <button type="button" className="cs-btn cs-btn-secondary" onClick={onSignOut}>
          {t("auth.signOut")}
        </button>
        {onSignOutAll && (
          <button type="button" className="cs-btn cs-btn-danger" onClick={onSignOutAll}>
            {t("auth.signOutAll")}
          </button>
        )}
      </div>
    </header>
  );
}
