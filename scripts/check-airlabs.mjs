#!/usr/bin/env node
/**
 * FIRST authorised AirLabs integration check — deliberately hard to run.
 * Requires ALL of:
 *   - AIRLABS_API_KEY set in the server environment (never printed, never logged)
 *   - AIRLABS_CHECK=single-dfw-aa-page (Daniel's explicit opt-in after
 *     verifying plan terms: quota cost, public display rights, retention)
 * Makes exactly ONE request: DFW departures filtered to AA, redirects
 * disabled, and prints only HTTP status, field presence, row count, and a
 * redacted error. Stops on any error. Run only within verified free quota.
 */
const key = process.env.AIRLABS_API_KEY ?? "";
if (!key) {
  console.error("REFUSING: AIRLABS_API_KEY is not set in the environment. Provision it server-side only; never paste it into chat or the browser.");
  process.exit(2);
}
if (process.env.AIRLABS_CHECK !== "single-dfw-aa-page") {
  console.error("REFUSING: set AIRLABS_CHECK=single-dfw-aa-page only after verifying AirLabs plan terms (quota, public display, retention, redistribution). See docs/entitlements.md.");
  process.exit(2);
}

const url = `https://airlabs.co/api/v9/schedules?api_key=${encodeURIComponent(key)}&dep_iata=DFW&airline_iata=AA`;
let res;
try {
  res = await fetch(url, { signal: AbortSignal.timeout(10000), redirect: "error", headers: { "user-agent": "HoldShortPrototype/0.1" } });
} catch (err) {
  console.error(`single-check failed (redacted): ${String(err?.message ?? err).replace(/api_key=[^&\s]+/gi, "api_key=REDACTED")}`);
  process.exit(1);
}
const body = await res.json().catch(() => null);
const rows = Array.isArray(body?.response) ? body.response : [];
console.log(JSON.stringify({
  endpointHost: "airlabs.co (only host contacted)",
  request: "single DFW departure page filtered to AA (dep_iata=DFW, airline_iata=AA)",
  httpStatus: res.status,
  rowCountThisPage: rows.length,
  fieldsPresentOnFirstRow: rows.length && typeof rows[0] === "object" ? Object.keys(rows[0]) : [],
  note: "Quota cost/timestamps must be recorded by Daniel from the AirLabs dashboard; never extrapolate totals from a partial page.",
}, null, 2));
if (!res.ok) process.exit(1);
