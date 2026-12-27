import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { HistorySummary } from "../components/HistorySummary";
import type { PatientPortalRecords } from "../lib/apiClient";
import { historyFacts, summarize } from "../lib/historySummary";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const records = {
  summary: { active_allergies: ["Penicillin"], ongoing_conditions: [], recent_surgeries: [], recent_encounter_headlines: [] },
  history_entries: [{ id: "1", title: "Old condition", clinical_status: "resolved" }],
  surgeries: [], prescriptions: [], reports: [],
  encounters: [{ chief_complaint: "Cough", private_clinical_notes: "private", patient_id: "secret" },
    { chief_complaint: "draft text", status: "draft" }],
} as unknown as PatientPortalRecords;

it("keeps active allergies separate and excludes private fields and drafts", async () => {
  const prompt = vi.fn().mockResolvedValue(JSON.stringify(["Past condition resolved.", "Visit for cough.", "No prescriptions listed."]));
  const destroy = vi.fn();
  vi.stubGlobal("LanguageModel", { availability: async () => "available", create: async () => ({ prompt, destroy }) });
  render(<HistorySummary records={records} />);
  await screen.findByText("Visit for cough.");
  expect(screen.getAllByRole("listitem")).toHaveLength(4);
  expect(screen.getByText(/Penicillin/)).toBeTruthy();
  expect(prompt.mock.calls[0]?.[0]).toContain("Old condition");
  expect(prompt.mock.calls[0]?.[0]).not.toMatch(/private|secret|draft text/);
  expect(destroy).toHaveBeenCalled();
});

it("retains a labeled record summary if the model returns invalid content", async () => {
  vi.stubGlobal("LanguageModel", { availability: async () => "available",
    create: async () => ({ prompt: async () => '["one"]', destroy: vi.fn() }) });
  render(<HistorySummary records={records} />);
  await screen.findByText(/could not summarize/);
  expect(screen.getAllByRole("listitem")).toHaveLength(4);
  expect(screen.queryByText("one")).toBeNull();
});

it("processes early and late records before generating a combined summary", async () => {
  const prompt = vi.fn().mockResolvedValue('["First","Second","Third"]');
  const model = { create: async () => ({ prompt, destroy: vi.fn() }), availability: async () => "available" };
  await summarize(model, [...historyFacts(records), { details: "a".repeat(8000) }, { details: "b".repeat(2000) }], new AbortController().signal);
  expect(prompt).toHaveBeenCalledTimes(3);
  expect(prompt.mock.calls[1]?.[0]).toContain("bbbb");
  expect(prompt.mock.calls[2]?.[0]).toContain("highlights");
});
