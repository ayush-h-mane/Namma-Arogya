import { useEffect, useState } from "react";
import type { PatientPortalRecords } from "../lib/apiClient";
import { historyFacts, localModel, recordPoints, summarize } from "../lib/historySummary";

export function HistorySummary({ records }: { records: PatientPortalRecords }) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ source: PatientPortalRecords; points?: string[]; status: string }>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    function update(status: string, points?: string[]) {
      if (!signal.aborted) setResult({ source: records, status, points });
    }
    async function generate() {
      const facts = historyFacts(records);
      if (!facts.length) return update("empty");
      const model = localModel();
      if (!model) return update("unavailable");
      // A model download requires a user gesture. Start it directly in the click-triggered effect.
      if (!attempt) {
        const state = await model.availability();
        if (state === "unavailable") return update("unavailable");
        if (state !== "available") return update("download");
      }
      if (signal.aborted) return;
      update("loading");
      update("ready", await summarize(model, facts, signal));
    }
    void generate().catch(() => update("failed"));
    return () => controller.abort();
  }, [records, attempt]);

  const current = result?.source === records ? result : undefined;
  const points = recordPoints(records);
  const status = current?.status;
  if (status === "empty") return <p>No clinical history recorded yet. Your summary will appear after your first record is added.</p>;
  return (
    <>
      <ul className="na-history">
        {(current?.points ? [points[0], ...current.points] : points).map((point, i) => <li key={i}>{point}</li>)}
      </ul>
      <small role="status" className="cs-muted">
        {status === "ready" ? "On-device AI summary · May contain errors. Check the original records."
          : status === "unavailable" ? "Record summary · On-device AI is unavailable in this browser."
          : status === "download" ? "Record summary · On-device AI requires a model download."
          : status === "failed" ? "Record summary · AI could not summarize the complete history."
          : "Record summary · Preparing on-device AI…"}
      </small>
      {(status === "download" || status === "failed") && (
        <div><button className="cs-btn cs-btn-secondary" type="button" onClick={() => setAttempt(n => n + 1)}>
          {status === "download" ? "Download AI model and summarize" : "Retry AI summary"}
        </button></div>
      )}
    </>
  );
}
