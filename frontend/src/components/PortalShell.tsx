import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { profileApi } from "../lib/apiClient";
import { getNameInitials, PROFILE_AVATAR_CHANGED_EVENT } from "../lib/imageUpload";
import { BackButton } from "./BackButton";
import { BrandMark } from "./BrandMark";
import { LanguageToggle } from "./LanguageToggle";
import type { SidebarNavItem } from "./PortalSidebar";
import { ProfileEditModal } from "./ProfileEditModal";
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
  readonly onEditProfile?: () => void;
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
  onEditProfile,
  onSignOut,
  onSignOutAll,
  children,
}: PortalShellProps<T>) {
  const { t } = useTranslation();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [pendingName, setPendingName] = useState<string | null>(null);
  const [savedName, setDisplayName] = useState<string | null>(subtitle ?? null);

  const displayName = pendingName ?? savedName;

  useEffect(() => {
    setDisplayName(subtitle ?? null);
  }, [subtitle]);

  useEffect(() => {
    const ac = new AbortController();
    profileApi
      .getAvatar(ac.signal)
      .then((res) => {
        if (!ac.signal.aborted) {
          setAvatarUrl(res.avatar_data_url ?? null);
        }
      })
      .catch(() => {
        // Safely ignore when unauthenticated or in isolated component tests
      });

    const onAvatarChange = (ev: Event) => {
      const detail = (ev as CustomEvent<{ avatarDataUrl?: string | null }>).detail;
      if (detail && "avatarDataUrl" in detail) {
        setAvatarUrl(detail.avatarDataUrl ?? null);
      }
    };
    window.addEventListener(PROFILE_AVATAR_CHANGED_EVENT, onAvatarChange);
    return () => {
      ac.abort();
      window.removeEventListener(PROFILE_AVATAR_CHANGED_EVENT, onAvatarChange);
    };
  }, []);

  const activeItem = items.find((item) => item.id === activeId) ?? items[0];

  function handleOpenEditProfile() {
    setMobileOpen(false);
    if (onEditProfile) {
      onEditProfile();
    } else {
      setProfileModalOpen(true);
    }
  }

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
            aria-label={t("app.closeWindow", "Close menu")}
            onClick={() => setMobileOpen(false)}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="M18 6L6 18M6 6l12 12" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        </div>

        {!collapsed ? (
          <div className="cs-app-sidebar-identity" title={displayName ?? badgeLabel}>
            <div className="cs-sidebar-profile-row">
              <div className="cs-avatar-circle cs-avatar-sm" aria-hidden="true">
                {avatarUrl ? (
                  <img src={avatarUrl} alt={displayName ?? "Profile"} />
                ) : (
                  <span>{getNameInitials(displayName ?? badgeLabel)}</span>
                )}
              </div>
              <div className="cs-sidebar-profile-meta">
                <span className="cs-sidebar-title">{sidebarTitle ?? t("app.navigationMenu")}</span>
                <span className="cs-app-sidebar-subtitle">
                  {displayName ?? badgeLabel}
                </span>
              </div>
            </div>
            <button
              type="button"
              className="cs-btn cs-btn-quiet cs-btn-compact cs-sidebar-edit-profile-btn"
              data-testid="shell-edit-profile-btn"
              onClick={handleOpenEditProfile}
            >
              {t("portal.editProfile", "Edit Profile")}
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="cs-avatar-circle cs-avatar-sm cs-avatar-btn"
            style={{ alignSelf: "center" }}
            title={t("portal.editProfile", "Edit Profile")}
            aria-label={t("portal.editProfile", "Edit Profile")}
            data-testid="shell-edit-profile-btn"
            onClick={handleOpenEditProfile}
          >
            {avatarUrl ? (
              <img src={avatarUrl} alt={displayName ?? "Profile"} />
            ) : (
              <span>{getNameInitials(displayName ?? badgeLabel)}</span>
            )}
          </button>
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

        {!collapsed ? (
          <div className="cs-app-sidebar-footer">
            <span className="cs-app-zero-phi-pill">{t("auth.trustZeroPhi")}</span>
            <div className="cs-sidebar-footer-actions">
              <button
                type="button"
                className="cs-btn cs-btn-secondary cs-btn-compact"
                style={{ width: "100%", justifyContent: "center" }}
                onClick={onSignOut}
              >
                {t("auth.signOut")}
              </button>
              {onSignOutAll && (
                <button
                  type="button"
                  className="cs-btn cs-btn-quiet cs-btn-compact"
                  style={{ width: "100%", justifyContent: "center" }}
                  onClick={onSignOutAll}
                >
                  {t("auth.signOutAll")}
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="cs-app-sidebar-footer" style={{ alignItems: "center" }}>
            <button
              type="button"
              className="cs-sidebar-toggle"
              title={t("auth.signOut")}
              aria-label={t("auth.signOut")}
              onClick={onSignOut}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          </div>
        )}
      </aside>

      <div className="cs-app-main">
        <header className="cs-app-topbar" data-testid="portal-topbar">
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
              {displayName && <span className="cs-app-topbar-context">{displayName}</span>}
            </div>
            {extraActions}
          </div>

          <div className="cs-app-topbar-right">
            <ThemeToggle />
            <LanguageToggle />
          </div>
        </header>

        <main className="cs-app-content">{children}</main>
      </div>

      {!onEditProfile && (
        <ProfileEditModal
          open={profileModalOpen}
          onClose={() => setProfileModalOpen(false)}
          fallbackName={savedName}
          onPendingName={setPendingName}
          onSaved={(updated) => {
            setDisplayName(updated.full_name);
            setAvatarUrl(updated.avatar_data_url);
          }}
        />
      )}
    </div>
  );
}
