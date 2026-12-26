import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { BackButton } from "./BackButton";
import { BrandMark } from "./BrandMark";
import { LanguageToggle } from "./LanguageToggle";
import type { SidebarNavItem } from "./PortalSidebar";
import { ThemeToggle } from "./ThemeToggle";

interface PortalShellProps<T extends string = string> {
  readonly themeClass?: string;
  readonly badgeLabel: string;
  readonly subtitle?: string | null;
  readonly navLabel: string;
  readonly sidebarTitle?: string;
  readonly items: readonly SidebarNavItem<T>[];
  readonly activeId: T;
  readonly onSelect: (id: T) => void;
  readonly extraActions?: ReactNode;
  readonly showBack?: boolean;
  readonly backFallback?: string;
  readonly onSignOut: () => void;
  readonly onSignOutAll?: () => void;
  readonly children: ReactNode;
}

function DefaultShellNavIcon({ index }: { index: number }) {
  const variant = index % 4;
  if (variant === 0) {
    return (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
        <rect x="3" y="4" width="18" height="16" rx="2.5" />
        <path d="M8 9h8M8 13h5" strokeLinecap="round" />
      </svg>
    );
  }
  if (variant === 1) {
    return (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
        <circle cx="12" cy="12" r="8" />
        <path d="M12 8v4l2.5 2.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (variant === 2) {
    return (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
        <path d="M4 12h4l2.2-5 3.6 10 2.2-5H20" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
      <path d="M4 6h16M4 12h16M4 18h10" strokeLinecap="round" />
    </svg>
  );
}

export function PortalShell<T extends string = string>({
  themeClass = "",
  badgeLabel,
  subtitle,
  navLabel,
  sidebarTitle,
  items,
  activeId,
  onSelect,
  extraActions,
  showBack = true,
  backFallback = "/login",
  onSignOut,
  onSignOutAll,
  children,
}: PortalShellProps<T>) {
  const { t } = useTranslation();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);

  const activeItem = items.find((item) => item.id === activeId) ?? items[0];

  return (
    <div
      className={`cs-app-shell ${collapsed ? "cs-app-shell-collapsed" : ""} ${themeClass}`}
    >
      {mobileOpen && (
        <div
          className="cs-app-drawer-backdrop"
          aria-hidden="true"
          onClick={() => setMobileOpen(false)}
        />
      )}

      <aside
        className={`cs-app-sidebar ${collapsed ? "cs-sidebar-collapsed" : ""} ${
          mobileOpen ? "cs-app-sidebar-open" : ""
        }`}
        data-testid="portal-sidebar"
      >
        <div className="cs-app-sidebar-brand">
          <div className="cs-app-sidebar-brand-row">
            <BrandMark />
            {!collapsed && (
              <div className="cs-app-sidebar-brand-text">
                <strong>{t("app.name")}</strong>
                <span className="cs-badge">{badgeLabel}</span>
              </div>
            )}
          </div>
          <button
            type="button"
            className="cs-sidebar-toggle cs-sidebar-collapse-btn"
            data-testid="sidebar-collapse-toggle"
            aria-expanded={!collapsed}
            aria-label={collapsed ? t("app.expandSidebar") : t("app.collapseSidebar")}
            title={collapsed ? t("app.expandSidebar") : t("app.collapseSidebar")}
            onClick={() => setCollapsed((prev) => !prev)}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              {collapsed ? (
                <path d="M9 18l6-6-6-6" strokeLinecap="round" strokeLinejoin="round" />
              ) : (
                <path d="M15 18l-6-6 6-6" strokeLinecap="round" strokeLinejoin="round" />
              )}
            </svg>
          </button>
          <button
            type="button"
            className="cs-sidebar-toggle cs-sidebar-drawer-close"
            data-testid="sidebar-mobile-close"
            aria-label={t("app.close", "Close menu")}
            onClick={() => setMobileOpen(false)}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="M18 6L6 18M6 6l12 12" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        </div>

        {!collapsed && subtitle && (
          <div className="cs-app-sidebar-identity" title={subtitle}>
            <span className="cs-sidebar-title">{sidebarTitle ?? t("app.navigationMenu")}</span>
            <span className="cs-app-sidebar-subtitle">{subtitle}</span>
          </div>
        )}

        <nav className="cs-sidebar-nav cs-app-sidebar-nav" aria-label={navLabel}>
          {items.map((item, idx) => {
            const active = item.id === activeId;
            return (
              <button
                key={item.id}
                type="button"
                title={collapsed ? item.label : undefined}
                aria-current={active ? "page" : undefined}
                className={`cs-sidebar-item ${active ? "cs-sidebar-item-active" : ""} ${
                  item.accent === "orange" ? "cs-sidebar-item-orange" : ""
                }`}
                onClick={() => {
                  onSelect(item.id);
                  setMobileOpen(false);
                }}
              >
                <span className="cs-sidebar-item-icon">
                  {item.icon ?? <DefaultShellNavIcon index={idx} />}
                </span>
                <span className="cs-sidebar-item-label">{item.label}</span>
                {item.badge !== undefined && (
                  <span className="cs-sidebar-item-badge">{item.badge}</span>
                )}
              </button>
            );
          })}
        </nav>

        {!collapsed && (
          <div className="cs-app-sidebar-footer">
            <span className="cs-app-zero-phi-pill">{t("auth.trustZeroPhi")}</span>
            <button
              type="button"
              className="cs-btn cs-btn-quiet"
              style={{ width: "100%", justifyContent: "center" }}
              onClick={onSignOut}
            >
              {t("auth.signOut")}
            </button>
          </div>
        )}
      </aside>

      <div className="cs-app-main">
        <header className="cs-app-topbar">
          <div className="cs-app-topbar-left">
            <button
              type="button"
              className="cs-sidebar-toggle cs-sidebar-mobile-btn"
              data-testid="sidebar-mobile-toggle"
              aria-expanded={mobileOpen}
              aria-label={navLabel}
              onClick={() => setMobileOpen((prev) => !prev)}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="M4 7h16M4 12h16M4 17h16" strokeLinecap="round" />
              </svg>
            </button>
            {showBack && <BackButton fallbackTo={backFallback} />}
            <div className="cs-app-topbar-heading">
              <span className="cs-app-topbar-section">{activeItem?.label ?? badgeLabel}</span>
              {subtitle && <span className="cs-app-topbar-context">{subtitle}</span>}
            </div>
            {extraActions}
          </div>

          <div className="cs-app-topbar-right">
            <ThemeToggle />
            <LanguageToggle />
            <button type="button" className="cs-btn cs-btn-secondary cs-btn-compact" onClick={onSignOut}>
              {t("auth.signOut")}
            </button>
            {onSignOutAll && (
              <button type="button" className="cs-btn cs-btn-danger cs-btn-compact" onClick={onSignOutAll}>
                {t("auth.signOutAll")}
              </button>
            )}
          </div>
        </header>

        <main className="cs-app-content">{children}</main>
      </div>
    </div>
  );
}
