import { resolve, sep } from "node:path";

export const origin = "http://localhost";
const dist = resolve("frontend/dist");
const profile = {
  patient_id: "test", namma_arogya_id: "NA-7K4M-9P2X-Q", full_name: "Demo User", consents: [],
  preferred_locale: "en", status: "active", contact_number: "0000000001", permanent_address: "Test address",
};
const emptyRecords = {
  summary: { active_allergies: [], ongoing_conditions: [], recent_surgeries: [], recent_encounter_headlines: [] },
  appointments: [], encounters: [], history_entries: [], surgeries: [], prescriptions: [], reports: [],
};

export async function mockPatient(page, records = emptyRecords) {
  // Intercept every request, even external assets. No server or credentials required.
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || route.request().method() !== "GET") return route.abort();
    if (url.pathname.startsWith("/api/")) {
      const json = url.pathname.endsWith("/records") ? records :
        url.pathname.endsWith("/profile") ? profile :
        { ...profile, portal_role: "patient", owner: "test", revision: null,
          access_logs: [], active_grants: [], bills: [], items: [] };
      return route.fulfill({ json });
    }
    const file = resolve(dist, url.pathname === "/portal" ? "index.html" : url.pathname.slice(1));
    return file.startsWith(dist + sep) ? route.fulfill({ path: file }) : route.abort();
  });
}
