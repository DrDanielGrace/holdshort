#!/usr/bin/env node
/**
 * Benchmark: identical cold/warm requests with a counted upstream stub.
 * Start the server first with UPSTREAM_STUB=1 (fresh) for a true cold read:
 *   UPSTREAM_STUB=1 PORT=8787 npx tsx server/index.ts
 *   node scripts/benchmark.mjs
 * Reports p50/p95, errors, and the upstream-call delta from /api/metrics.
 * 100 concurrent readers of DFW must cause at most 1 AWC fetch per window.
 */
const BASE = process.env.BASE_URL ?? "http://127.0.0.1:8787";

async function metrics() {
  const r = await fetch(`${BASE}/api/metrics`);
  if (!r.ok) throw new Error(`metrics HTTP ${r.status} — is the server running with stub mode?`);
  return r.json();
}

function pct(sorted, p) {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
}

async function timed(url) {
  const t0 = performance.now();
  const r = await fetch(url);
  await r.text();
  return { ms: performance.now() - t0, ok: r.ok };
}

const before = await metrics();
const N = 100;
const t0 = performance.now();
const burst = await Promise.all(Array.from({ length: N }, () => timed(`${BASE}/api/desk?airport=DFW`)));
const wallMs = performance.now() - t0;
const after = await metrics();

const warm = [];
for (let i = 0; i < 20; i++) warm.push(await timed(`${BASE}/api/desk?airport=DFW`));

const sort = (a) => a.map((x) => x.ms).sort((x, y) => x - y);
const b = sort(burst);
const w = sort(warm);
const awcDelta = (after.cache.upstreamCalls.awc ?? 0) - (before.cache.upstreamCalls.awc ?? 0);
const report = {
  base: BASE,
  concurrentReaders: N,
  wallMs: Math.round(wallMs),
  burstP50Ms: pct(b, 0.5)?.toFixed(1),
  burstP95Ms: pct(b, 0.95)?.toFixed(1),
  burstErrors: burst.filter((x) => !x.ok).length,
  warmSequentialP95Ms: pct(w, 0.95)?.toFixed(1),
  upstreamAwcDeltaDuringBurst: awcDelta,
  note: awcDelta === 0 ? "cache was already warm before the burst (delta 0 upstream calls)" : "delta counts AWC fetches during the burst; restart with UPSTREAM_STUB=1 for a cold-cache measurement",
  targets: "warm API p95 < 200ms; first usable desk < 2s on the documented local setup",
};
console.log(JSON.stringify(report, null, 2));
