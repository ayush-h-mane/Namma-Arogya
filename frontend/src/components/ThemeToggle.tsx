import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { useTheme, type ThemePreference } from "../lib/theme";

function SunIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" aria-hidden="true">
      <circle cx="12" cy="12" r="4" />
      <path
        d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"
        strokeLinecap="round"
      />
    </svg>
  );
}

function SystemIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" aria-hidden="true">
      <rect x="3" y="4" width="18" height="12" rx="2" />
      <path d="M8 20h8M12 16v4" strokeLinecap="round" />
    </svg>
  );
}

function MoonIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" aria-hidden="true">
      <path
        d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function ThemeToggle() {
  const { t } = useTranslation();
  const { preference, setPreference } = useTheme();

  const options: Array<{
    id: ThemePreference;
    label: string;
    testId: string;
    icon: ReactNode;
  }> = [
    {
      id: "light",
      label: t("app.dayMode"),
      testId: "theme-mode-light",
      icon: <SunIcon />,
    },
    {
      id: "system",
      label: t("app.systemMode"),
      testId: "theme-mode-system",
      icon: <SystemIcon />,
    },
    {
      id: "dark",
      label: t("app.nightMode"),
      testId: "theme-mode-dark",
      icon: <MoonIcon />,
    },
  ];

  return (
    <div
      className="cs-theme-segment"
      role="group"
      aria-label={t("app.toggleTheme")}
      data-testid="theme-toggle"
    >
      {options.map((opt) => {
        const active = preference === opt.id;
        return (
          <button
            key={opt.id}
            type="button"
            data-testid={opt.testId}
            aria-pressed={active}
            aria-label={opt.label}
            title={opt.label}
            className={`cs-theme-segment-btn cs-theme-segment-${opt.id} ${
              active ? "cs-theme-segment-active" : ""
            }`}
            onClick={() => setPreference(opt.id)}
          >
            {opt.icon}
            <span>{opt.label}</span>
          </button>
        );
      })}
    </div>
  );
}
