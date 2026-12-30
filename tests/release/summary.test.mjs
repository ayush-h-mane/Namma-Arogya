import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import { mockPatient, origin } from "./mockPatient.mjs";

const records = JSON.parse(await readFile(new URL("./synthetic-history.json", import.meta.url), "utf8"));
test("local synthetic history stays readable without a model", { timeout: 60000 }, async t => {
  const browser = await chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());
  for (const width of [320, 390, 1440]) {
    await t.test(width + "px", async () => {
      const page = await browser.newPage({
        viewport: { width, height: 844 }, isMobile: width < 500, hasTouch: width < 500, serviceWorkers: "block",
      });
      await mockPatient(page, records);
      await page.addInitScript(() => {
        Object.defineProperty(window, "LanguageModel", { get() { throw new Error("No device model"); } });
      });
      await page.goto(origin + "/portal?tab=summary");
      const button = page.getByRole("button", { name: "Summarize", exact: true });
      await button.waitFor({ timeout: 10000 });
      const lines = page.locator("#na-summary-result p");
      assert.equal(await lines.count(), 0);
      assert.equal(await page.locator(".na-history li").count(), 10);
      await button.click();
      assert.equal(await lines.count(), 3);
      assert.match(await lines.first().innerText(), /Penicillin/);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await page.getByRole("button", { name: "Hide summary" }).click();
      if (width < 500) await page.getByRole("button", { name: "Quick settings" }).click();
      await page.getByText("ಕನ್ನಡ", { exact: true }).click();
      if (width < 500) await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "ಸಾರಾಂಶ ತೋರಿಸಿ" }).click({ timeout: 5000 });
      assert.match(await lines.first().innerText(), /ಸಕ್ರಿಯ ಅಲರ್ಜಿಗಳು/);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await page.close();
    });
  }
});
