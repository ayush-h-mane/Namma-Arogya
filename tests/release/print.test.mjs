import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mockPatient, origin } from "./mockPatient.mjs";
import { chromium } from "playwright-core";

const id = "NA-7K4M-9P2X-Q";
test("Print ID Card produces one scannable page", { timeout: 60000 }, async t => {
  const browser = await chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());
  for (const width of [390, 1440]) {
    await t.test(width + "px", async () => {
      const page = await browser.newPage({
        viewport: { width, height: 844 }, isMobile: width === 390, hasTouch: width === 390,
        colorScheme: width === 390 ? "dark" : "light", serviceWorkers: "block",
      });
      await mockPatient(page);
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
