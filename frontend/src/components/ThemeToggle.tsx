import { useTranslation } from "react-i18next";

import { useTheme } from "../lib/theme";

export function ThemeToggle() {
  const { t } = useTranslation();
  const { isDark, toggleTheme } = useTheme();
  const label = isDark ? t("app.dayMode") : t("app.nightMode");

  return (
    <button
      type="button"
      className={`cs-theme-toggle ${isDark ? "cs-theme-toggle-dark" : ""}`}
      data-testid="theme-toggle"
      aria-pressed={isDark}
      aria-label={t("app.toggleTheme")}
      title={t("app.toggleTheme")}
      onClick={toggleTheme}
    >
      <span className="cs-theme-toggle-track" aria-hidden="true">
        <span className="cs-theme-toggle-icon cs-theme-sun">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1">
            <circle cx="12" cy="12" r="4" />
            <path
              d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"
              strokeLinecap="round"
            />
          </svg>
        </span>
        <span className="cs-theme-toggle-icon cs-theme-moon">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1">
            <path
              d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </span>
        <span className="cs-theme-toggle-thumb" />
      </span>
      <span className="cs-theme-toggle-text">{label}</span>
    </button>
  );
}
