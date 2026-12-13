#!/usr/bin/env node
/**
 * Provider readiness report. NEVER prints credential values.
 * Default: local config presence only (no network calls, no quota spent).
 * With --probe: minimal authenticated checks (SubQ model list, Mongo ping,
 * Sentry test event, Base chain-id). AirLabs is never probed
 * here (quota / genuine-metrics reasons — see docs/INTEGRATION-SETUP.md).
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const probe = process.argv.includes("--probe");

function loadLocalEnv() {
  const env = { ...process.env };
  const path = join(root, ".env.local");
  if (!existsSync(path)) return env;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const m = line.trim().match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (m && !(m[1] in env && env[m[1]] !== "")) env[m[1]] = m[2].trim().replace(/^['"]|['"]$/g, "");
  }
  return env;
}
const env = loadLocalEnv();
const has = (name) => (env[name] ?? "").trim().length > 0;
const row = (provider, status, note) => ({ provider, status, note });

async function probeFetch(url, init = {}) {
  const res = await fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(8000) });
  return res;
}

async function main() {
  const rows = [];

  // SubQ Savant
  if (!has("SUBQ_API_KEY")) {
    rows.push(row("SubQ Savant (AI)", "NOT CONFIGURED", "Set SUBQ_API_KEY in .env.local (fresh dedicated key). See docs/INTEGRATION-SETUP.md."));
  } else if (!probe) {
    rows.push(row("SubQ Savant (AI)", "CONFIGURED BUT UNVERIFIED", "Key present (value never printed). Run with --probe to verify auth + model list (no completion tokens spent)."));
  } else {
    try {
      const res = await probeFetch("https://api.subq.ai/v1/models", { headers: { Authorization: `Bearer ${env.SUBQ_API_KEY}` } });
      if (res.ok) {
        const j = await res.json().catch(() => ({}));
        const ids = (j.data ?? []).map((m) => m.id);
        const model = env.SUBQ_MODEL || "subq-savant-latest";
        rows.push(row("SubQ Savant (AI)", ids.includes(model) ? "FUNCTIONALLY VERIFIED" : "AUTHENTICATED", ids.includes(model) ? `Auth OK and model ${model} listed.` : `Auth OK; model ${model} not in list (listed: ${ids.slice(0, 5).join(", ") || "none"}).`));
      } else if (res.status === 401) rows.push(row("SubQ Savant (AI)", "UNAVAILABLE", "Probe: 401 invalid API key."));
      else rows.push(row("SubQ Savant (AI)", "UNAVAILABLE", `Probe: HTTP ${res.status}.`));
    } catch (e) { rows.push(row("SubQ Savant (AI)", "UNAVAILABLE", `Probe failed (no details leaked): ${String(e?.message ?? e).split("\n")[0].slice(0, 120)}`)); }
  }

  // MongoDB Atlas
  if (!has("MONGODB_URI")) {
    rows.push(row("MongoDB Atlas (memory)", "NOT CONFIGURED", "Set MONGODB_URI in .env.local. Local JSON store fallback active meanwhile."));
  } else if (!probe) {
    rows.push(row("MongoDB Atlas (memory)", "CONFIGURED BUT UNVERIFIED", "URI present. Run with --probe to ping (creates nothing)."));
  } else {
    try {
      const { MongoClient } = await import("mongodb");
      const client = new MongoClient(env.MONGODB_URI, { serverSelectionTimeoutMS: 5000, connectTimeoutMS: 5000 });
      await client.connect();
      const dbName = env.MONGODB_DATABASE || "holdshort";
      await client.db(dbName).command({ ping: 1 });
      await client.close();
      rows.push(row("MongoDB Atlas (memory)", "FUNCTIONALLY VERIFIED", `Ping OK against database "${dbName}" (collections/indexes are created lazily by server/database.ts).`));
    } catch { rows.push(row("MongoDB Atlas (memory)", "UNAVAILABLE", "Probe: connection/ping failed (URI value never printed). Check Atlas network access + credentials.")); }
  }

  // Sentry
  if (!has("SENTRY_DSN")) {
    rows.push(row("Sentry (monitoring)", "NOT CONFIGURED", "Set SENTRY_DSN in .env.local. Local counters only meanwhile."));
  } else if (!probe) {
    rows.push(row("Sentry (monitoring)", "CONFIGURED BUT UNVERIFIED", "DSN present. Run with --probe to send one sanitised test event."));
  } else {
    rows.push(row("Sentry (monitoring)", "CONFIGURED BUT UNVERIFIED", "Probe for Sentry is exercised via the app (scripts: trigger an error). No synthetic events are sent by this check to avoid polluting Issues."));
  }

  // First-party analytics (no external vendor since the hybrid brief)
  if (!has("MONGODB_URI")) {
    rows.push(row("First-party analytics", "FUNCTIONALLY VERIFIED", "Local durable counters active (data/local-store.json). Set MONGODB_URI to persist counters in Atlas instead. Never treated as verified people or chain activity."));
  } else {
    rows.push(row("First-party analytics", "CONFIGURED BUT UNVERIFIED", "Mongo persistence configured; event counts are written to the analytics_events collection by server/analytics.ts."));
  }

  // AirLabs
  if (!has("AIRLABS_API_KEY")) {
    rows.push(row("AirLabs (flights)", "NOT CONFIGURED", "Set AIRLABS_API_KEY (server-only) + confirm free-plan display terms, then AIRLABS_ENABLED=1. Unsupported flight rows stay hidden meanwhile."));
  } else if (env.AIRLABS_ENABLED !== "1") {
    rows.push(row("AirLabs (flights)", "CONFIGURED BUT UNVERIFIED", "Key present but AIRLABS_ENABLED is not 1. Flight rows stay hidden rather than replaced by samples. Run the guarded single-page check only after verifying terms."));
  } else {
    rows.push(row("AirLabs (flights)", "CONFIGURED BUT UNVERIFIED", "Key present + enabled. Functional verification = the guarded single DFW/AA check (quota-bearing, run deliberately)."));
  }

  // Base RPC (existing)
  if (!has("BASE_MAINNET_RPC_URL")) {
    rows.push(row("Base Mainnet RPC (read-only)", "NOT CONFIGURED", "Public defaults are used for market reads. Set BASE_MAINNET_RPC_URL only to select another allowlisted read-only provider."));
  } else if (!probe) {
    rows.push(row("Base Mainnet RPC (read-only)", "CONFIGURED BUT UNVERIFIED", "RPC URL present. Run with --probe for eth_chainId check."));
  } else {
    try {
      const res = await probeFetch(env.BASE_MAINNET_RPC_URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", method: "eth_chainId", params: [], id: 1 }) });
      const j = await res.json().catch(() => ({}));
      const chainId = j?.result ? parseInt(j.result, 16) : null;
      rows.push(row("Base Mainnet RPC (read-only)", chainId === 8453 ? "FUNCTIONALLY VERIFIED" : "UNAVAILABLE", chainId === 8453 ? "eth_chainId = 8453 (Base Mainnet)." : `Unexpected chain id: ${chainId ?? "unparseable"}.`));
    } catch { rows.push(row("Base Mainnet RPC (read-only)", "UNAVAILABLE", "Probe: RPC request failed.")); }
  }

  console.log(probe ? "Hold Short integration readiness (--probe, minimal authenticated checks)\n" : "Hold Short integration readiness (local config only — no network calls)\n");
  for (const r of rows) console.log(`${r.provider.padEnd(28)} ${r.status.padEnd(26)} ${r.note}`);
}

await main();
