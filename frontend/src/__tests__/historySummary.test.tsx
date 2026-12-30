import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import fixture from "../../../tests/release/synthetic-history.json";
import { HistorySummary } from "../components/HistorySummary";
import type { PatientPortalRecords } from "../lib/apiClient";
import { initI18n } from "../lib/i18n";

const rich = fixture as unknown as PatientPortalRecords;
const empty = {
  ...rich, summary: { ...rich.summary, active_allergies: [], ongoing_conditions: [], recent_surgeries: [],
    active_prescriptions_count: 0, total_finalized_encounters: 0 },
  history_entries: [], surgeries: [], encounters: [], reports: [], prescriptions: [],
};
const summarize = () => fireEvent.click(screen.getByRole("button", { name: "Summarize" }));
const result = () => document.getElementById("na-summary-result");

beforeEach(async () => { await initI18n().changeLanguage("en"); });
afterEach(cleanup);

it("summarizes ten documented points on demand without a browser AI model", () => {
  render(<HistorySummary records={rich} />);
  expect(screen.getAllByRole("listitem")).toHaveLength(10);
  expect(result()).toBeEmptyDOMElement();
  summarize();
  expect(result()?.children).toHaveLength(3);
  expect(result()).toHaveTextContent("Active allergies — Penicillin");
  expect(result()).toHaveTextContent("Ongoing conditions — Asthma · Resolved — Ankle sprain");
  expect(result()).toHaveTextContent("Latest visit — 2025-08-14 · Prescriptions on file — 2");
  expect(screen.getByRole("list")).toHaveTextContent("Prescription discontinued.");
  expect(result()).not.toHaveTextContent(/Salbutamol|active prescription/i);
  fireEvent.click(screen.getByRole("button", { name: "Hide summary" }));
  expect(result()).toBeEmptyDOMElement();
});

it("shows an empty state, keeps negation intact and omits drafts, private notes and rejected reports", () => {
  const { rerender } = render(<HistorySummary records={empty} />);
  expect(screen.queryByRole("button")).toBeNull();
  rerender(<HistorySummary records={{ ...empty,
    encounters: [{ ...rich.encounters[0]!, chief_complaint: "No fever", private_clinical_notes: "PRIVATE" },
      { ...rich.encounters[1]!, status: "draft", chief_complaint: "DRAFT" }],
    prescriptions: [{ ...rich.prescriptions[0]!, status: "draft" }],
    reports: [{ ...rich.reports![0]!, upload_status: "rejected" }],
  }} />);
  summarize();
  expect(screen.getAllByRole("listitem")).toHaveLength(1);
  expect(screen.getByRole("list")).toHaveTextContent("No fever");
  expect(document.body).not.toHaveTextContent(/PRIVATE|DRAFT|Paracetamol|Blood count/);
  expect(result()).toHaveTextContent("Ongoing conditions — Not recorded");
  expect(result()).not.toHaveTextContent(/fever/i);
});

it("flags conflicting statuses and explicitly retains dated corrections", () => {
  const item = rich.history_entries[0]!;
  render(<HistorySummary records={{ ...empty, history_entries: [item,
    { ...item, id: "updated", clinical_status: "resolved", addenda: [
      { id: "edit", created_at: "2026-01-01", correction_text: "Entered in error." } as typeof item.addenda[number],
    ] }],
  }} />);
  summarize();
  expect(result()).toHaveTextContent("Review conflicting or corrected entries — Penicillin");
  expect(result()).not.toHaveTextContent("Active allergies — Penicillin");
  expect(result()).not.toHaveTextContent("Active allergies — Not recorded");
  expect(screen.getByRole("list")).toHaveTextContent("Correction · 2026-01-01 · Entered in error.");
});

it("limits points and clears output on a refresh or patient change", () => {
  const { rerender } = render(<HistorySummary records={{ ...rich, encounters: [...rich.encounters, ...rich.encounters] }} />);
  expect(screen.getAllByRole("listitem")).toHaveLength(10);
  summarize();
  rerender(<HistorySummary records={rich} />);
  expect(result()).toBeEmptyDOMElement();
  summarize();
  rerender(<HistorySummary records={{ ...empty, patient_id: "second", surgeries: rich.surgeries }} />);
  expect(result()).toBeEmptyDOMElement();
  expect(document.body).not.toHaveTextContent("Penicillin");
});

it("renders Kannada controls and status labels", async () => {
  await initI18n().changeLanguage("kn");
  render(<HistorySummary records={rich} />);
  fireEvent.click(screen.getByRole("button", { name: "ಸಾರಾಂಶ ತೋರಿಸಿ" }));
  expect(result()).toHaveTextContent("ಸಕ್ರಿಯ ಅಲರ್ಜಿಗಳು");
});
