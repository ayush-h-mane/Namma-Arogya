import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { PatientPortalRecords } from "../lib/apiClient";
import { historyView } from "../lib/historySummary";

export function HistorySummary({ records }: { records: PatientPortalRecords }) {
  const { t } = useTranslation();
  // Keep only a display token in state, never a previous patient's chart.
  const revision = useMemo(() => Symbol(), [records, records.patient_id]);
  const [shownFor, setShownFor] = useState<symbol | null>(null);
  const { points, lines, more } = historyView(records, key => t("historyView." + key));
  const shown = shownFor === revision;
  if (!points.length) return <p className="cs-muted">{t("historyView.empty")}</p>;
  return (
    <>
      <button type="button" className="cs-btn cs-btn-primary na-summarize" aria-expanded={shown}
        aria-controls="na-summary-result" onClick={() => setShownFor(shown ? null : revision)}>
        {t(shown ? "historyView.hide" : "historyView.action")}
      </button>
      <div id="na-summary-result" aria-live="polite" aria-atomic="true">
        {shown && lines.map((line, index) => <p key={index}>{line}</p>)}
      </div>
      <h3>{t("historyView.history")}</h3>
      <ul className="na-history">
        {points.map((point, i) => <li key={i}>{point}</li>)}
      </ul>
      {more && <p className="cs-muted">{t("historyView.more")}</p>}
    </>
  );
}
