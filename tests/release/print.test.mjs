import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve, sep } from "node:path";
import { chromium } from "playwright-core";

const id = "NA-7K4M-9P2X-Q";
const origin = "http://localhost";
const dist = resolve("frontend/dist");
const profile = {
  patient_id: "test", namma_arogya_id: id, full_name: "Demo User", consents: [],
  preferred_locale: "en", status: "active", contact_number: "0000000001", permanent_address: "Test address",
};
const records = {
  summary: { active_allergies: [], ongoing_conditions: [], recent_surgeries: [], recent_encounter_headlines: [] },
  appointments: [], encounters: [], history_entries: [], surgeries: [], prescriptions: [], reports: [],
};

test("Print ID Card produces one scannable page", { timeout: 60000 }, async t => {
  const browser = await chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());
  for (const width of [390, 1440]) {
    await t.test(width + "px", async () => {
      const page = await browser.newPage({
        viewport: { width, height: 844 }, isMobile: width === 390, hasTouch: width === 390,
        colorScheme: width === 390 ? "dark" : "light", serviceWorkers: "block",
      });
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
      await page.addInitScript(() => {
        // Replace only the native dialog. Chrome still renders the actual print stylesheet.
        window.print = () => { document.body.dataset.printRequested = "yes"; };
      });

      await page.goto(origin + "/portal");
      await page.getByRole("button", { name: "Print ID Card" }).click({ timeout: 10000 });
      assert.equal(await page.locator("body").getAttribute("data-print-requested"), "yes");
      const pdf = await page.pdf({ format: "A4", printBackground: false });
      execFileSync(process.env.PYTHON || "python", ["tests/release/check_card.py", id], { input: pdf });
      await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
      assert.equal(await page.locator("#na-print-id").count(), 0);
      await page.close();
    });
  }
});
