import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

export function ConnectionStatus() {
  const { t } = useTranslation();
  const [status, setStatus] = useState<"online" | "offline" | "restored">(
    navigator.onLine ? "online" : "offline",
  );

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    function offline() {
      clearTimeout(timer);
      setStatus("offline");
    }
    function online() {
      setStatus("restored");
      clearTimeout(timer);
      timer = setTimeout(() => setStatus("online"), 6000);
    }
    function preventOfflineSubmit(event: SubmitEvent) {
      if (navigator.onLine) return;
      event.preventDefault();
      event.stopPropagation();
      offline();
    }
    window.addEventListener("offline", offline);
    window.addEventListener("online", online);
    document.addEventListener("submit", preventOfflineSubmit, true);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("offline", offline);
      window.removeEventListener("online", online);
      document.removeEventListener("submit", preventOfflineSubmit, true);
    };
  }, []);

  if (status === "online") return null;
  return (
    <div role="status" className="cs-connection-status" data-testid="connection-status">
      {t(status === "offline" ? "app.offline" : "app.reconnected")}
    </div>
  );
}
