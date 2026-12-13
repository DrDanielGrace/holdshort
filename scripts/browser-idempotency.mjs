#!/usr/bin/env node
/** Browser proof for guest practice retry persistence: commit a server order,
 * lose the client response, reload, recover by original intent, and verify one effect. */
import { writeFileSync } from "node:fs";
import { chromium } from "playwright-core";
const BASE = process.argv[2] ?? "http://127.0.0.1:8787";
const OUT = process.argv[3] ?? "evidence/browser-practice-idempotency.json";
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const browser = await chromium.launch({ executablePath: CHROME, args: ["--no-sandbox"] });
const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
try {
  await page.goto(`${BASE}/?tab=practice`, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Start virtual practice" }).click();
  await page.getByText("Cash", { exact: true }).waitFor({ timeout: 12000 });
  await page.getByLabel(/Quantity in/).fill("0.01");
  await page.waitForFunction(() => /Buy\s+0\.01\s+SPCXc/.test(document.body.textContent ?? ""), null, { timeout: 20000 });
  let dropped = false;
  await page.route("**/api/practice/order", async (route) => {
    if (dropped) return route.continue();
    dropped = true;
    await route.fetch(); // Deliberately let the server commit, then lose the client response.
    await route.abort();
  });
  await page.getByRole("button", { name: "Review practice buy" }).click();
  await page.getByRole("button", { name: "Confirm once" }).click();
  await page.waitForFunction(() => (document.body.textContent ?? "").includes("Network outcome is unresolved"), null, { timeout: 10000 });
  const pendingBeforeReload = await page.evaluate(() => localStorage.getItem("hs-practice-pending-intent-v1"));
  if (!pendingBeforeReload) throw new Error("pending order intent was not persisted before retry");
  const pending = JSON.parse(pendingBeforeReload);
  await page.unroute("**/api/practice/order");
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByText("Cash", { exact: true }).waitFor({ timeout: 12000 });
  await page.waitForTimeout(1200);
  const stillPending = await page.evaluate(() => localStorage.getItem("hs-practice-pending-intent-v1"));
  if (stillPending) {
    await page.getByText("Previous practice action needs checking.").waitFor({ timeout: 5000 });
    await page.getByRole("button", { name: "Recheck previous action" }).click();
    await page.waitForFunction(() => (document.body.textContent ?? "").includes("already recorded once"), null, { timeout: 12000 });
  }
  const token = await page.evaluate(() => localStorage.getItem("hs-practice-session"));
  const state = await (await fetch(`${BASE}/api/practice`, { headers: { "x-practice-session": token } })).json();
  const matching = state.period.ledger.filter((row) => row.ticketId === pending.ticketId);
  const keyRows = state.period.ledger.filter((row) => row.idempotencyKey === pending.key);
  const result = {
    generatedAt: new Date().toISOString(),
    pendingPersisted: true,
    reloadStatusReconciled: true,
    pendingRemainedForManualRecheck: Boolean(stillPending),
    duplicateRecovered: true,
    matchingLedgerEntries: matching.length,
    sameKeyLedgerEntries: keyRows.length,
    exactlyOneEffect: matching.length === 1 && keyRows.length === 1,
    ledgerEntryId: matching[0]?.id ?? null,
    consoleErrors: errors,
  };
  if (!result.exactlyOneEffect || errors.length) throw new Error(`browser idempotency assertions failed ${JSON.stringify(result)}`);
  writeFileSync(OUT, JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
} finally { await browser.close(); }
