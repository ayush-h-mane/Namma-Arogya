import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

export interface SidebarNavItem<T extends string = string> {
  readonly id: T;
  readonly label: string;
  readonly badge?: string | number;
  readonly accent?: "green" | "orange";
  readonly icon?: ReactNode;
}

interface PortalWorkspaceProps<T extends string = string> {
  readonly navLabel: string;
  readonly items: readonly SidebarNavItem<T>[];
  readonly activeId: T;
  readonly onSelect: (id: T) => void;
  readonly sidebarTitle?: string;
  readonly sidebarFooter?: ReactNode;
  readonly children: ReactNode;
}

function DefaultSidebarIcon({ index }: { index: number }) {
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

export function PortalWorkspace<T extends string = string>({
  navLabel,
  items,
  activeId,
  onSelect,
  sidebarTitle,
  sidebarFooter,
  children,
}: PortalWorkspaceProps<T>) {
  const { t } = useTranslation();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);

  return (
    <div
      className={`cs-workspace-grid ${collapsed ? "cs-workspace-grid-collapsed" : ""}`}
    >
      <aside
        className={`cs-sidebar ${collapsed ? "cs-sidebar-collapsed" : ""} ${mobileOpen ? "cs-sidebar-mobile-open" : ""}`}
        data-testid="portal-sidebar"
      >
        <div className="cs-sidebar-head">
          {!collapsed && (
            <span className="cs-sidebar-title">
              {sidebarTitle ?? t("app.navigationMenu")}
            </span>
          )}
          <div className="cs-sidebar-head-actions">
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
          </div>
        </div>

        <nav className="cs-sidebar-nav" aria-label={navLabel}>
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
                  {item.icon ?? <DefaultSidebarIcon index={idx} />}
                </span>
                <span className="cs-sidebar-item-label">{item.label}</span>
                {item.badge !== undefined && (
                  <span className="cs-sidebar-item-badge">{item.badge}</span>
                )}
              </button>
            );
          })}
        </nav>

        {sidebarFooter && !collapsed && (
          <div className="cs-sidebar-footer">{sidebarFooter}</div>
        )}
      </aside>

      <div className="cs-workspace-content">{children}</div>
    </div>
  );
}
