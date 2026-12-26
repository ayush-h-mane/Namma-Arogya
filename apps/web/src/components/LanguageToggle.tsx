import { useTranslation } from "react-i18next";

import { switchAppLocale, type SupportedLocale } from "../lib/i18n";

export function LanguageToggle() {
  const { t, i18n } = useTranslation();
  const current: SupportedLocale = i18n.language === "kn" ? "kn" : "en";

  return (
    <div
      className="cs-lang-segment"
      role="group"
      aria-label={t("app.languageLabel")}
      data-testid="language-toggle"
    >
      <button
        type="button"
        className={`cs-lang-segment-btn ${current === "en" ? "cs-lang-segment-active" : ""}`}
        aria-pressed={current === "en"}
        onClick={() => void switchAppLocale("en")}
      >
        EN
      </button>
      <button
        type="button"
        className={`cs-lang-segment-btn ${current === "kn" ? "cs-lang-segment-active" : ""}`}
        aria-pressed={current === "kn"}
        onClick={() => void switchAppLocale("kn")}
      >
        ಕನ್ನಡ
      </button>
    </div>
  );
}
