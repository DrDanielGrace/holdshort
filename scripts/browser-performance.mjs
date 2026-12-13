#!/usr/bin/env node
/**
 * Browser performance evidence against a running server.
 * Fresh profile, named network/CPU conditions, no credentials. "First usable"
 * means the terminal chart, resolved market quote and primary practice action are visible.
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { chromium } from "playwright-core";

const BASE = process.argv[2] ?? "http://127.0.0.1:8787";
const OUT = process.argv[3] ?? `docs/evidence/browser-performance-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const scenarios = [
  {
    name: "mobile-390-fast-3g-cpu4x",
    viewport: { width: 390, height: 844 },
    cpu: 4,
    network: { latency: 150, downloadThroughput: Math.floor(1.6 * 1024 * 1024 / 8), uploadThroughput: Math.floor(750 * 1024 / 8), offline: false },
  },
  {
    name: "desktop-1366-unthrottled",
    viewport: { width: 1366, height: 900 },
    cpu: 1,
    network: null,
  },
];

const browser = await chromium.launch({ executablePath: CHROME, args: ["--no-sandbox"] });
const results = [];
for (const sc of scenarios) {
  const context = await browser.newContext({ viewport: sc.viewport });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  if (sc.cpu > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: sc.cpu });
  if (sc.network) {
    await cdp.send("Network.enable");
    await cdp.send("Network.emulateNetworkConditions", sc.network);
  }
  const errors = [];
  const failed = [];
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 200)); });
  page.on("requestfailed", (r) => failed.push(`${r.url().slice(0, 120)}:${r.failure()?.errorText ?? "failed"}`));

  const measureLoad = async (kind) => {
    await page.evaluate(() => performance.clearResourceTimings()).catch(() => undefined);
    const t0 = Date.now();
    await page.goto(BASE, { waitUntil: "domcontentloaded", timeout: 30_000 });
    const domContentLoadedMs = Date.now() - t0;
    await page.locator(".terminalChart").waitFor({ state: "visible", timeout: 20_000 });
    await page.getByRole("button", { name: /Start virtual practice|Review practice buy/ }).first().waitFor({ state: "visible", timeout: 20_000 });
    await page.waitForFunction(() => {
      const text = document.body.textContent ?? "";
      return /Buy\s+1\s+SPCXc/.test(text) && document.querySelector(".terminalChart svg") !== null;
    }, null, { timeout: 20_000 });
    const firstUsableMs = Date.now() - t0;
    const stats = await page.evaluate(() => {
      const resources = performance.getEntriesByType("resource");
      return {
        resourceCount: resources.length,
        transferBytes: resources.reduce((a, r) => a + (r.transferSize || 0), 0),
        encodedBytes: resources.reduce((a, r) => a + (r.encodedBodySize || 0), 0),
      };
    });
    // First-usable is already measured above. Let secondary evidence/font
    // requests finish afterwards so the error counts are real failures rather
    // than artefacts of closing or reloading at the first-usable moment.
    await page.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => undefined);
    return { kind, domContentLoadedMs, firstUsableMs, ...stats };
  };

  const fresh = await measureLoad("fresh");
  const warm = await measureLoad("warm-reload");
  results.push({ scenario: sc.name, viewport: sc.viewport, cpuThrottle: sc.cpu, network: sc.network ?? "unthrottled", fresh, warm, errors, failedRequests: failed });
  await context.close();
}
await browser.close();
mkdirSync(OUT.split("/").slice(0, -1).join("/") || ".", { recursive: true });
writeFileSync(OUT, JSON.stringify({ base: BASE, generatedAt: new Date().toISOString(), definition: "first usable = terminal chart + resolved market quote + primary practice action visible", results }, null, 2));
console.log(JSON.stringify({ out: OUT, results: results.map((r) => ({ scenario: r.scenario, freshFirstUsableMs: r.fresh.firstUsableMs, warmFirstUsableMs: r.warm.firstUsableMs, errors: r.errors.length, failedRequests: r.failedRequests.length, transferBytes: r.fresh.transferBytes })) }, null, 2));
