import { Settings2, X } from "lucide-react";
import { useRef, useSyncExternalStore, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { LanguageToggle } from "./LanguageToggle";
import { ThemeToggle } from "./ThemeToggle";

const phone = window.matchMedia?.("(max-width: 760px)");
function subscribe(update: () => void) {
  phone?.addEventListener?.("change", update);
  return () => phone?.removeEventListener?.("change", update);
}

export function HeaderOptions({ children, themeOnly = false }: { children?: ReactNode; themeOnly?: boolean }) {
  const { t } = useTranslation();
  const mobile = useSyncExternalStore(subscribe, () => phone?.matches ?? false);
  const dialog = useRef<HTMLDialogElement>(null);
  const controls = <><ThemeToggle />{!themeOnly && <LanguageToggle />}</>;
  if (!mobile) return <>{children}{controls}</>;

  return (
    <>
      <button type="button" className="na-options" aria-haspopup="dialog" aria-label={t("app.options")}
        onClick={() => dialog.current?.showModal()}>
        <Settings2 size={21} aria-hidden="true" />
      </button>
      <dialog ref={dialog} className="na-options-panel" aria-labelledby="na-options-title"
        onClick={event => { if (event.target === event.currentTarget) dialog.current?.close(); }}>
        <div>
          <header>
            <h2 id="na-options-title">{t("app.options")}</h2>
            <button type="button" className="na-options" aria-label={t("app.closeWindow", "Close")}
              onClick={() => dialog.current?.close()}><X size={20} /></button>
          </header>
          {controls}
          {children}
        </div>
      </dialog>
    </>
  );
}
