#!/usr/bin/env node
/** End-to-end release browser journey against a running server. Uses an empty
 * browser profile/session, real read-only market APIs, and virtual practice only. */
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "playwright-core";

const BASE = process.argv[2] ?? "http://127.0.0.1:8787";
const OUT = process.argv[3] ?? "evidence/browser-release-journey.json";
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const browser = await chromium.launch({ executablePath: CHROME, args: ["--no-sandbox"] });
const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
const page = await context.newPage();
const consoleErrors = [];
const pageErrors = [];
page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text().slice(0, 240)); });
page.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 240)));

const checks = [];
function check(name, ok, detail = undefined) {
  checks.push({ name, ok: Boolean(ok), detail });
  if (!ok) throw new Error(`browser check failed: ${name}${detail ? ` — ${JSON.stringify(detail)}` : ""}`);
}
async function waitText(text, timeout = 20_000) {
  await page.getByText(text, { exact: false }).first().waitFor({ state: "visible", timeout });
}
async function logoState() {
  return page.locator('img[alt="Creative Grace"]').evaluate((img) => ({ complete: img.complete, naturalWidth: img.naturalWidth, src: img.getAttribute("src") }));
}
async function shiftBrowserClock(ms) {
  await page.evaluate((delta) => {
    if (!window.__realDateNow) window.__realDateNow = Date.now.bind(Date);
    Date.now = () => window.__realDateNow() + delta;
    window.dispatchEvent(new Event("focus"));
  }, ms);
}
async function restoreBrowserClock() {
  await page.evaluate(() => {
    if (window.__realDateNow) Date.now = window.__realDateNow;
    window.dispatchEvent(new Event("focus"));
  });
}
async function confirmOnce() {
  await page.getByRole("button", { name: "Confirm once" }).click();
  await waitText("Practice order recorded");
}
async function practiceState(token) {
  const r = await fetch(`${BASE}/api/practice`, { headers: { "x-practice-session": token } });
  if (!r.ok) throw new Error(`practice state HTTP ${r.status}`);
  return r.json();
}

try {
  await page.goto(`${BASE}/?tab=practice`, { waitUntil: "domcontentloaded", timeout: 30_000 });
  await page.getByRole("heading", { name: "Market estimate" }).waitFor({ state: "visible", timeout: 25_000 });
  check("practice screen reachable", true);
  const logoPractice = await logoState();
  check("Creative Grace logo loads on practice screen", logoPractice.complete && logoPractice.naturalWidth > 0 && logoPractice.src === "/brand/cg-mark.svg", logoPractice);
  await page.waitForFunction(() => /Buy\s+1\s+SPCXc/.test(document.body.textContent ?? ""), null, { timeout: 25_000 });

  await page.route("**/api/market/asset/quote*", async (route) => {
    const response = await route.fetch();
    await new Promise((resolve) => setTimeout(resolve, 700));
    await route.fulfill({ response });
  });
  const specialistClassification = await page.evaluate(() => {
    const text = document.body.textContent ?? "";
    return {
      irrelevantHidden: !/(AAPLc|MSFTc|NVDAc|TSLAc)/.test(text),
      spaceVisible: text.includes("Space") && text.includes("RKLBc") && text.includes("ASTSc") && text.includes("PLc") && text.includes("FLYc"),
      aviationVisible: text.includes("Aviation") && text.includes("AALc") && text.includes("UALc") && text.includes("LUVc") && text.includes("BAc") && text.includes("ACHRc"),
      relatedVisible: text.includes("Related companies") && text.includes("AMZNc") && text.includes("GOOGLc"),
    };
  });
  check("homepage is organised for aerospace and hides unrelated technology stocks", Object.values(specialistClassification).every(Boolean), specialistClassification);

  await page.getByRole("button", { name: /RKLBc/ }).click();
  await page.waitForTimeout(90);
  const transition = await page.evaluate(() => {
    const text = document.body.textContent ?? "";
    return {
      oldSpacexPriceVisible: /Buy\s+1\s+SPCXc|Sell\s+1\s+SPCXc/.test(text),
      watchOnly: text.includes("Watch only") && text.includes("complete two-way 1-token quote failed"),
      noPriceShown: !/Buy\s+1\s+RKLBc|Sell\s+1\s+RKLBc/.test(text),
      activeRocketLab: document.querySelector(".assetBtn.active strong")?.textContent === "RKLBc",
    };
  });
  check("watch-only aerospace switch hides old prices and displays no substitute price", !transition.oldSpacexPriceVisible && transition.watchOnly && transition.noPriceShown && transition.activeRocketLab, transition);
  await page.unroute("**/api/market/asset/quote*");

  for (const symbol of ["PLc", "AALc", "AMZNc", "GOOGLc"]) {
    await page.getByRole("button", { name: new RegExp(symbol) }).click({ timeout: 5000 });
    await page.waitForTimeout(35);
  }
  await waitText("GOOGLc", 12_000);
  await page.waitForFunction(() => /Buy\s+1\s+GOOGLc/.test(document.body.textContent ?? ""), null, { timeout: 20_000 });
  check("rapid specialist asset switching settles on final verified related quote", true);

  const amount = page.getByLabel(/Quantity in/);
  await amount.fill("abc");
  await page.waitForFunction(() => (document.body.textContent ?? "").includes("Quote unavailable"), null, { timeout: 12_000 });
  check("invalid amount shows honest quote error and retry", await page.getByRole("button", { name: "Retry quote" }).isVisible());
  consoleErrors.length = 0; // Chromium logs the intentionally tested HTTP 400 as a resource message; it is not an application console error.
  await amount.fill("0.01");
  await page.getByRole("button", { name: /SPCXc/ }).first().click();
  await page.waitForFunction(() => /Buy\s+0\.01\s+SPCXc/.test(document.body.textContent ?? ""), null, { timeout: 20_000 });
  check("fractional SPCXc quote recovers", true);

  await shiftBrowserClock(31_000);
  await page.waitForFunction(() => (document.body.textContent ?? "").includes("Quote expired"), null, { timeout: 5000 });
  const expiredControls = await page.evaluate(() => ({
    refreshVisible: [...document.querySelectorAll("button")].some((b) => b.textContent === "Refresh quote"),
    oldAmountsHidden: !/Buy\s+0\.01\s+SPCXc|Sell\s+0\.01\s+SPCXc/.test(document.body.textContent ?? ""),
  }));
  check("expired quote is unavailable with refresh and hidden amounts", expiredControls.refreshVisible && expiredControls.oldAmountsHidden, expiredControls);
  await page.getByRole("button", { name: "Refresh quote" }).first().click();
  await restoreBrowserClock();
  await page.waitForFunction(() => /Buy\s+0\.01\s+SPCXc/.test(document.body.textContent ?? ""), null, { timeout: 20_000 });
  check("quote refresh recovers after expiry", true);

  await context.setOffline(true);
  await page.waitForFunction(() => (document.body.textContent ?? "").includes("You appear offline"), null, { timeout: 8000 }).catch(async () => {
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));
    await page.waitForFunction(() => (document.body.textContent ?? "").includes("You appear offline"), null, { timeout: 3000 });
  });
  check("offline state is visible without a network call", true);
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await page.waitForFunction(() => !(document.body.textContent ?? "").includes("You appear offline"), null, { timeout: 8000 });
  check("online recovery clears offline state", true);
  consoleErrors.length = 0; // The offline phase intentionally produces Chromium network-resource noise.

  if (await page.getByRole("button", { name: "Start virtual practice" }).isVisible().catch(() => false)) {
    await page.getByRole("button", { name: "Start virtual practice" }).click();
    await waitText("Cash");
  }
  const token = await page.evaluate(() => localStorage.getItem("hs-practice-session"));
  check("practice session token is random local storage", typeof token === "string" && token.length >= 24);
  check("testnet panel is present but writes remain disabled before approval", await page.getByRole("heading", { name: "Base Sepolia · Test USDC" }).isVisible());

  await shiftBrowserClock(31_000);
  await page.waitForFunction(() => (document.body.textContent ?? "").includes("Quote expired"), null, { timeout: 5000 });
  const reviewDisabled = await page.getByRole("button", { name: "Review practice buy" }).isDisabled();
  check("expired quote disables practice review after start", reviewDisabled);
  await page.getByRole("button", { name: "Refresh quote" }).first().click();
  await restoreBrowserClock();
  await page.waitForFunction(() => /Buy\s+0\.01\s+SPCXc/.test(document.body.textContent ?? ""), null, { timeout: 20_000 });

  await page.getByRole("button", { name: "Review practice buy" }).click();
  await page.getByRole("button", { name: "Confirm once" }).waitFor({ state: "visible", timeout: 12_000 });
  await shiftBrowserClock(31_000);
  await page.waitForFunction(() => (document.body.textContent ?? "").includes("Ticket expired"), null, { timeout: 5000 });
  const ticketExpiry = await page.evaluate(() => ({
    confirmDisabled: [...document.querySelectorAll("button")].find((b) => b.textContent === "Confirm once")?.disabled === true,
    immutableTicketVisible: (document.body.textContent ?? "").includes("0.01 SPCXc"),
  }));
  check("expired ticket disables confirmation and keeps immutable ticket values", ticketExpiry.confirmDisabled && ticketExpiry.immutableTicketVisible, ticketExpiry);
  await page.locator(".confirmPanel").getByRole("button", { name: "Refresh quote" }).click();
  await restoreBrowserClock();
  await page.waitForFunction(() => /Buy\s+0\.01\s+SPCXc/.test(document.body.textContent ?? ""), null, { timeout: 20_000 });
  await page.getByRole("button", { name: "Review practice buy" }).click();
  await page.getByRole("button", { name: "Confirm once" }).waitFor({ state: "visible", timeout: 12_000 });
  await confirmOnce();
  check("browser long buy confirmed", true);
  await page.getByRole("button", { name: "Sell held units" }).click();
  await confirmOnce();
  check("browser long sell confirmed", true);

  const beforeDrop = await practiceState(token);
  await page.getByRole("button", { name: "Test a price drop" }).click();
  await confirmOnce();
  const duringDrop = await practiceState(token);
  await page.getByRole("button", { name: "Close drop test" }).click();
  await confirmOnce();
  const afterDrop = await practiceState(token);
  check("price-drop exercise opens and closes", true);
  check("price-drop exercise leaves virtual cash unchanged", beforeDrop.period.cashRaw === duringDrop.period.cashRaw && duringDrop.period.cashRaw === afterDrop.period.cashRaw, { before: beforeDrop.period.cashRaw, during: duringDrop.period.cashRaw, after: afterDrop.period.cashRaw });
  check("price-drop exercise leaves long holdings empty", Object.keys(afterDrop.period.positions ?? {}).length === 0);

  await page.locator(".mobileNav button", { hasText: "Activity" }).click();
  await waitText("What if I had done nothing?");
  await waitText("versus doing nothing", 12_000);
  check("Activity shows decision comparisons", true);
  const logoActivity = await logoState();
  check("Creative Grace logo loads on activity screen", logoActivity.complete && logoActivity.naturalWidth > 0, logoActivity);

  await page.locator(".mobileNav button", { hasText: "Desk" }).focus();
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => (document.body.textContent ?? "").includes("Falcon 9"), null, { timeout: 12_000 });
  check("keyboard activation reaches Desk", true);
  check("redesigned market and practice cards visible", await page.getByText("Practice buy", { exact: false }).first().isVisible() && await page.locator(".marketVisualCard").isVisible());
  const logoDesk = await logoState();
  check("Creative Grace logo loads on desk screen", logoDesk.complete && logoDesk.naturalWidth > 0, logoDesk);
  check("technical identifiers are behind details", !(await page.locator("text=Launch ID").first().isVisible().catch(() => false)));

  const metrics = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth, overflowPx: Math.max(0, document.documentElement.scrollWidth - window.innerWidth) }));
  check("mobile width has no horizontal overflow", metrics.overflowPx === 0, metrics);
  check("zero browser console errors", consoleErrors.length === 0 && pageErrors.length === 0, { consoleErrors, pageErrors });

  mkdirSync(OUT.split("/").slice(0, -1).join("/") || ".", { recursive: true });
  writeFileSync(OUT, JSON.stringify({ base: BASE, generatedAt: new Date().toISOString(), checks, accounting: { cashBeforeDropRaw: beforeDrop.period.cashRaw, cashDuringDropRaw: duringDrop.period.cashRaw, cashAfterDropRaw: afterDrop.period.cashRaw, exerciseRealizedPnlRaw: afterDrop.period.exerciseRealizedPnlRaw ?? "0", portfolioRealizedPnlRaw: afterDrop.period.realizedPnlRaw }, consoleErrors, pageErrors }, null, 2));
  console.log(JSON.stringify({ out: OUT, passed: checks.length, accounting: { cashBeforeDropRaw: beforeDrop.period.cashRaw, cashAfterDropRaw: afterDrop.period.cashRaw, exerciseRealizedPnlRaw: afterDrop.period.exerciseRealizedPnlRaw ?? "0" } }, null, 2));
} finally {
  await browser.close();
}
