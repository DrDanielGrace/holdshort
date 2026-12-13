#!/usr/bin/env node
/**
 * Release visual acceptance harness (system Chrome, no browser download).
 * Captures Desk / Market & Practice / Activity at required widths, checks
 * horizontal overflow and console errors, writes metrics JSON.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "playwright-core";

const mode = process.argv[2] ?? "after";
const BASE = process.argv[3] ?? "http://127.0.0.1:8787";
const outDir = `docs/screenshots/${mode}`;
mkdirSync(outDir, { recursive: true });
const WIDTHS = [320, 360, 390, 430, 768, 1024, 1366, 1440];
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const browser = await chromium.launch({ executablePath: CHROME, args: ["--no-sandbox"] });
const results = [];

for (const width of WIDTHS) {
  const page = await browser.newPage({ viewport: { width, height: width < 600 ? 844 : 900 } });
  const errors = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 200)); });
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
  const measure = async (label) => {
    const m = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth, height: document.documentElement.scrollHeight }));
    await page.screenshot({ path: `${outDir}/${label}-${width}.png`, fullPage: true });
    return { label, width, ...m, overflowPx: Math.max(0, m.scrollWidth - m.innerWidth) };
  };
  for (const tab of ["desk", "practice", "activity"]) {
    await page.goto(`${BASE}/?tab=${tab}`, { waitUntil: "domcontentloaded", timeout: 30000 });
    await page.waitForTimeout(tab === "desk" ? 3500 : 2200);
    results.push(await measure(tab));
  }
  results.push({ label: "console-errors", width, errors });
  await page.close();
}
await browser.close();
writeFileSync(`${outDir}/metrics.json`, JSON.stringify(results, null, 2));
const overflows = results.filter((r) => r.overflowPx > 0);
const consoleErrors = results.filter((r) => r.errors?.length);
console.log(JSON.stringify({ mode, shots: results.filter((r) => r.label !== "console-errors").length, overflows, consoleErrors }, null, 2));
process.exit(overflows.length || consoleErrors.length ? 1 : 0);
