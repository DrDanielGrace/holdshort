#!/usr/bin/env node
/** Space-mode + protection-desktop capture helper (part of visual pass). */
import { chromium } from "playwright-core";
const BASE = process.argv[2] ?? "http://127.0.0.1:8787";
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const browser = await chromium.launch({ executablePath: CHROME, args: ["--no-sandbox"] });
for (const width of [360, 1440]) {
  const page = await browser.newPage({ viewport: { width, height: width < 600 ? 844 : 900 } });
  const errors = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 160)); });
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(3000);
  await page.locator("button", { hasText: "Space" }).filter({ visible: true }).first().click();
  await page.waitForTimeout(2500);
  await page.screenshot({ path: `docs/screenshots/after/space-${width}.png`, fullPage: true });
  const spaceOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  await page.locator("button", { hasText: "Protection" }).filter({ visible: true }).first().click();
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `docs/screenshots/after/protection-desktop-${width}.png`, fullPage: true });
  console.log(width, "spaceOverflowPx:", spaceOverflow, "consoleErrors:", errors);
  await page.close();
}
await browser.close();
