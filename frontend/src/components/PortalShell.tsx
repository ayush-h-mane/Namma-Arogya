import { SiteCredit } from "./SiteCredit";
import { Menu, Search } from "lucide-react";
import { SectionIcon } from "./SectionIcon";
import { ModalDialog } from "./ModalDialog";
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
  const [compact, setCompact] = useState(() => window.matchMedia?.("(max-width: 1024px)").matches ?? false);
  const [finding, setFinding] = useState(false);
  const [query, setQuery] = useState("");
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

  useEffect(() => {
    const media = window.matchMedia?.("(max-width: 1024px)");
    function resize() {
      setCompact(media?.matches ?? false);
      setMobileOpen(false);
      setCollapsed(false);
    }
    function keys(event: KeyboardEvent) {
      if (event.key === "Escape") setMobileOpen(false);
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k" &&
          !document.querySelector('[role="dialog"]') && items.length > 1) {
        event.preventDefault();
        setQuery("");
        setFinding(true);
      }
    }
    media?.addEventListener?.("change", resize);
    window.addEventListener("keydown", keys);
    return () => {
      media?.removeEventListener?.("change", resize);
      window.removeEventListener("keydown", keys);
    };
  }, [items.length]);

  function selectSection(id: T) {
    onSelect(id);
    setMobileOpen(false);
    setFinding(false);
    if (window.scrollY > 0) window.scrollTo({ top: 0, behavior: "instant" });
  }

  const results = items.filter(item => item.label.toLowerCase().includes(query.trim().toLowerCase()));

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
        inert={compact && !mobileOpen}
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
          {items.map((item) => {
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
                onClick={() => selectSection(item.id)}
              >
                <span className="cs-sidebar-item-icon">
                  {item.icon ?? <SectionIcon id={item.id} />}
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
              <span className="na-portal-name">{badgeLabel}</span>
              <span className="cs-app-topbar-section">{activeItem?.label ?? badgeLabel}</span>

            </div>
            {extraActions}
          </div>

          <div className="cs-app-topbar-right">
            {items.length > 1 && (
              <button type="button" className="na-find" aria-label={t("app.findSection")}
                onClick={() => { setQuery(""); setFinding(true); }}>
                <Search size={17} aria-hidden="true" /><span>{t("app.findSection")}</span><kbd>Ctrl K</kbd>
              </button>
            )}
            <ThemeToggle />
            <LanguageToggle />
          </div>
        </header>

        <main className="cs-app-content">{children}</main>
        <SiteCredit />
      </div>

      {compact && items.length > 1 && (
        <nav className="na-dock" aria-label={t("app.quickAccess")}>
          {items.slice(0, 3).map(item => (
            <button key={item.id} type="button" aria-current={item.id === activeId ? "page" : undefined}
              onClick={() => selectSection(item.id)}>
              <SectionIcon id={item.id} /><span>{t("app.shortcuts." + item.id, { defaultValue: item.label })}</span>
            </button>
          ))}
          <button type="button" onClick={() => setMobileOpen(true)}
            aria-expanded={mobileOpen} className={items.slice(3).some(item => item.id === activeId) ? "na-more-active" : ""}>
            <Menu size={19} aria-hidden="true"/><span>{t("app.menu")}</span>
          </button>
        </nav>
      )}
      <ModalDialog open={finding} onClose={() => setFinding(false)} title={t("app.findSection")}
        eyebrow={badgeLabel} testId="section-finder">
        <label className="cs-field">
          <input type="search" autoFocus value={query} aria-label={t("app.findSection")}
            placeholder={t("app.findSection")} onChange={event => setQuery(event.target.value)}
            onKeyDown={event => {
              if (event.key === "Enter" && results[0]) selectSection(results[0].id);
            }} />
        </label>
        <div className="na-results">
          {results.map(item => (
            <button key={item.id} type="button" onClick={() => selectSection(item.id)}>
              <SectionIcon id={item.id} />{item.label}
            </button>
          ))}
          {!results.length && <p className="cs-muted">{t("app.noSection")}</p>}
        </div>
      </ModalDialog>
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
