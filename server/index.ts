import "./env.ts"; // must evaluate before providers read process.env
import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { isAddress } from "viem";
import { getAirport } from "../src/lib/airports.ts";
import type { EvidenceObservation } from "../src/lib/evidence.ts";
import { cache } from "./cache.ts";
import {
  UPSTREAM_STUB,
  airlabsEnabled,
  fetchAdsb,
  fetchAirLabsSchedules,
  fetchMetarTaf,
  fetchNas,
  fetchUpcomingLaunches,
  redactSecrets,
} from "./providers.ts";
import { addActivity, bumpUsage, getStore, loadStore } from "./store.ts";
import { analyticsSummary, trackEvent } from "./analytics.ts";
import { getCollection, getDatabaseStatus, localUsageSnapshot } from "./database.ts";
import { captureEvent, reportSlowEndpoint, sentryConfigured, sentryCounters } from "./sentry.ts";
import { resolveFlightForecast, type FlightLike } from "./forecast.ts";
import { flightIdentityKey } from "../src/lib/flightIdentity.ts";
import { briefingCacheKey, budgetSnapshot, generateBriefing, getCachedBriefing, inflightBriefing, setCachedBriefing, subqConfigured, subqModel, trackInflight, type BriefingOutput } from "./subq.ts";
import { bts } from "./bts.ts";
import {
  getAssetMarketSnapshot,
  getAssetQuote,
  getSpcxcMarketSnapshot,
  getSpcxcQuote,
  marketRegistry,
  parseAssetQuantity,
  parseSpcxcQuantity,
  readAssetBalance,
  readSpcxcBalance,
  verifyHistoricalSwap,
} from "./baseMarket.ts";
import { spacexLaunchWatch } from "./launchWatch.ts";
import { issueTestnetQuote, reconcileTestnetOperation, testnetStatus } from "./testnet.ts";
import { buildResearchProof, canonicalJson, digestCanonicalUtf8, easDigestStatus, simulateEasTimestamp } from "./easProof.ts";
import { readDirectionalSnapshot, startDirectionSampler } from "./direction.ts";
import { confirmPracticeOrder, getPracticeState, issuePracticeQuote, resetPractice, startPractice, startPracticeDecisionSampler } from "./practice.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
loadStore();
// Warm the optional durable budget/analytics connection in the background so the
// first user-facing briefing does not pay database discovery time. Failure is optional.
void getCollection("provider_budgets").catch(() => null);

const PORT = Number(process.env.PORT ?? 8787);
const HOST = process.env.HOST ?? "127.0.0.1";

/* ---------- HTTP plumbing ---------- */
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
].join("; ");

function sendPracticeError(res: ServerResponse, error: unknown, fallback: string): boolean {
  const row = error as any;
  const status = row?.status === 409 || row?.status === 503 ? row.status : 422;
  return sendJson(res, status, {
    error: row instanceof Error ? row.message : fallback,
    code: typeof row?.code === "string" ? row.code : status === 409 ? "IDEMPOTENCY_CONFLICT" : "PRACTICE_REFUSED",
    recovery: status === 409 ? "No mutation was made. Retry only with the original key and identical intent, or start a deliberately new review." : status === 503 ? "Practice storage needs recovery; existing history was not replaced." : "The request was refused before mutation.",
    details: row?.details,
  });
}
function sendJson(res: ServerResponse, status: number, body: unknown): boolean {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-security-policy": CSP,
    "x-content-type-options": "nosniff",
    "cache-control": "no-store",
  });
  res.end(payload);
  return true;
}
function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > 64_000) { reject(new Error("body too large")); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}
function isLoopback(req: IncomingMessage): boolean {
  const ip = req.socket.remoteAddress ?? "";
  return ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
}
function ownerMetricsAuthorised(req: IncomingMessage): boolean {
  if (isLoopback(req) && process.env.NODE_ENV !== "production") return true;
  const expected = process.env.METRICS_OWNER_TOKEN;
  if (!expected) return false;
  return req.headers.authorization === `Bearer ${expected}`;
}
const rate = new Map<string, number[]>();
function rateLimited(ip: string, limit = 240, windowMs = 60_000): boolean {
  const now = Date.now();
  const rows = (rate.get(ip) ?? []).filter((t) => now - t < windowMs);
  rows.push(now);
  rate.set(ip, rows);
  if (rate.size > 2000) {
    for (const [key, row] of rate) if (!row.length || now - row[row.length - 1] > windowMs) rate.delete(key);
  }
  return rows.length > limit;
}
function practiceRequestAuthorised(req: IncomingMessage): boolean {
  const origin = String(req.headers.origin ?? "");
  if (!origin) return process.env.NODE_ENV !== "production" && isLoopback(req);
  try { return new URL(origin).host === String(req.headers.host ?? ""); } catch { return false; }
}
function practiceToken(req: IncomingMessage): string {
  return String(req.headers["x-practice-session"] ?? "");
}

/* ---------- Dated evidence helpers ---------- */
function weatherEvidence(airportCode: string, wx: Awaited<ReturnType<typeof fetchMetarTaf>>): EvidenceObservation[] {
  const airport = getAirport(airportCode);
  const metar = airport ? wx.metar[airport.icao] : null;
  if (!airport || !metar) return [];
  return [{
    id: `awc-metar-${metar.icaoId.toLowerCase()}`,
    sourceId: "aviation-weather-center-metar",
    sourceUrl: "https://aviationweather.gov/data/api/",
    providerEventId: `${metar.icaoId}:${metar.obsTime ?? "unknown"}`,
    entity: airport.code,
    eventType: "weather-observation",
    summary: `METAR ${metar.icaoId}: wind ${metar.windDirDeg ?? "unknown"}° at ${metar.windKt ?? "unknown"} kt${metar.gustKt ? ` gusting ${metar.gustKt} kt` : ""}, visibility ${metar.visibility ?? "unknown"}. Airport weather alone cannot establish that a specific flight is delayed or cancelled.`,
    publishedAt: metar.reportTime,
    effectiveFrom: metar.reportTime,
    effectiveTo: null,
    retrievedAt: wx.retrievedAt,
    expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    unit: "observation",
    scope: `${metar.icaoId} current conditions`,
    coverage: "Current observed airport conditions only. Not a flight-level delay or cancellation confirmation.",
    mode: wx.mode === "live" ? "live" : "unavailable",
    authority: "primary",
  }];
}
function researchEvidence(research: any): EvidenceObservation[] {
  const out: EvidenceObservation[] = [];
  const launch = research?.launch;
  if (launch?.mode === "live" && launch.current) {
    out.push({
      id: `ll2-spacex-${launch.current.launchId}-${launch.current.upstreamUpdatedAt ?? "unknown-revision"}`,
      sourceId: "launch-library-2-3-spacex",
      sourceUrl: launch.source?.url ?? "https://ll.thespacedevs.com/2.3.0/launches/upcoming/",
      providerEventId: launch.current.launchId,
      entity: "SpaceX",
      eventType: "launch-schedule-observation",
      summary: `${launch.current.name ?? "SpaceX launch"} is listed for ${launch.current.scheduledUtc ?? "unknown time"} with structured status ${launch.current.status ?? "unknown"} (${launch.current.statusId ?? "no id"}). ${launch.summary}`,
      publishedAt: launch.current.upstreamUpdatedAt,
      effectiveFrom: launch.current.upstreamUpdatedAt,
      effectiveTo: null,
      retrievedAt: launch.source?.retrievedAt ?? research.generatedAt,
      expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
      unit: "launch entry",
      scope: `Launch Library provider 121 (SpaceX), launch ID ${launch.current.launchId}`,
      coverage: "Dated schedule observation only. Missing entries, schedule movement, holds, success or elapsed countdown do not prove financial impact.",
      mode: "live",
      authority: "secondary",
      vehicle: "Falcon 9",
    });
  }
  const m = research?.fixedMarketObservation;
  if (m?.sell1UsdcRaw) {
    out.push({
      id: `base-spcxc-1-${m.blockNumber}-${m.blockHash.slice(2, 12)}`,
      sourceId: "base-mainnet-aero-metaquoter",
      sourceUrl: `https://basescan.org/block/${m.blockNumber}`,
      providerEventId: `${m.blockNumber}:${m.blockHash}`,
      entity: "SPCXc",
      eventType: "onchain-market-quote",
      summary: `At Base block ${m.blockNumber}, the verified SPCXc/USDC pool estimated a one-token sale at ${m.sell1UsdcRaw} raw USDC and the same-size buy at ${m.buy1UsdcRaw} raw USDC before network fees.`,
      publishedAt: m.blockTimestampUtc,
      effectiveFrom: m.observedAt,
      effectiveTo: null,
      retrievedAt: m.observedAt,
      expiresAt: new Date(Date.parse(m.observedAt) + 30_000).toISOString(),
      unit: "raw token units",
      scope: "Fixed one-SPCXc two-way quote at one pinned Base block",
      coverage: "Read-only estimate, not an executable offer, guaranteed fill or causal evidence.",
      mode: "live",
      authority: "primary",
    });
  }
  return out;
}
function fallbackBriefing(research: any, evidence: EvidenceObservation[], question?: string): BriefingOutput {
  const a = research?.assessment;
  const launch = research?.launch?.current;
  return {
    headline: launch?.name ? `${launch.name}: ${launch.status ?? "status unknown"}` : (a?.signal ?? "SpaceX evidence unavailable"),
    shortSummary: `${question ? `Question: ${question.slice(0, 240)} — ` : ""}${a?.summary ?? "Validated evidence is unavailable."}`,
    operationalSignificance: `${a?.operational?.summary ?? "Operational evidence unavailable."} This is research only: no causal market claim, trade recommendation or execution exists.`,
    affectedEntities: ["SpaceX", "SPCXc"],
    supportingEvidenceIds: evidence.map((e) => e.id).slice(0, 4),
    contradictoryEvidenceIds: [],
    missingInformation: a?.signal === "Insufficient evidence" ? ["Reliable operational or market evidence is missing."] : ["No primary issuer or regulator statement is included in this snapshot."],
    whatCouldChange: a?.invalidates ?? ["A new dated same-mission structured status or primary evidence."],
    nextReview: a?.nextCheck ?? "Check the next dated source revision and fresh quote.",
  };
}

/* ---------- Routes ---------- */
async function handleApi(req: IncomingMessage, res: ServerResponse, url: URL) {
  const proxyIp = req.headers["x-hs-client-ip"];
  const ip = process.env.HOLDSHORT_TRUST_PROXY === "1" && isLoopback(req) && typeof proxyIp === "string"
    ? proxyIp : req.socket.remoteAddress ?? "unknown";
  if (rateLimited(ip)) return sendJson(res, 429, { error: "rate limited" });
  const path = url.pathname;

  if (path === "/api/health") {
    return sendJson(res, 200, {
      ok: true,
      service: "holdshort",
      mode: UPSTREAM_STUB ? "stub" : "live-affordances",
      btsImported: Boolean(bts),
      airlabsConfigured: airlabsEnabled(),
      adsbEnabled: process.env.ENABLE_ADSB === "1",
      integrations: { subq: subqConfigured(), mongodb: getDatabaseStatus(), analytics: "first-party", sentry: sentryConfigured(), airlabs: airlabsEnabled() },
      release: "real-data-research-practice",
    });
  }

  if (path === "/api/metrics") {
    if (!ownerMetricsAuthorised(req)) return sendJson(res, 403, { error: "owner-only metrics. Run locally on loopback or use Bearer METRICS_OWNER_TOKEN." });
    return sendJson(res, 200, { cache: cache.stats, usage: getStore().usage, subqBudget: await budgetSnapshot(), providerUsage: localUsageSnapshot(), analytics: await analyticsSummary(), sentry: sentryCounters(), database: getDatabaseStatus() });
  }
  if (path === "/api/public-metrics") {
    const analytics = await analyticsSummary();
    return sendJson(res, 200, {
      generatedAt: new Date().toISOString(),
      measurement: "first-party privacy-safe product counters",
      uniqueSessionsApprox: analytics.uniqueSessionsApprox,
      returningSessionsApprox: analytics.returningSessionsApprox,
      researchViews: analytics.researchViews,
      marketQuoteViews: analytics.marketQuoteViews,
      practiceOrdersConfirmed: analytics.practiceOrdersConfirmed,
      researchProofsPrepared: analytics.researchProofsPrepared,
      realMoneyVolumeUsdc: 0,
      projectTokenHolders: 0,
      note: "Sessions are anonymous visits, never verified people. Product events are not blockchain transactions. No wallets, IPs, typed questions, exact balances or external analytics vendor data are collected. Developer/test traffic is excluded where detectable.",
    });
  }

  if (path === "/api/bts") {
    if (!bts) return sendJson(res, 200, { available: false, reason: "BTS summary not imported. Run: npm run import:bts" });
    return sendJson(res, 200, { available: true, ...bts });
  }

  if (path === "/api/desk") {
    bumpUsage("deskRequests");
    bumpUsage("guestApiRequests");
    const airport = getAirport(url.searchParams.get("airport"));
    if (!airport) return sendJson(res, 400, { error: "unknown airport", detail: "Airport must be a supported code (DFW, DAL, LGA). Unknown airports are rejected — never silently substituted." });
    const [wx, nas, adsb] = await Promise.all([fetchMetarTaf(), fetchNas(), fetchAdsb(airport.lat, airport.lon)]);
    const nasForAirport = nas.programmes.map((p) => ({ typeName: p.typeName, entries: p.airports.filter((a) => a.code === airport.code) })).filter((p) => p.entries.length > 0);
    return sendJson(res, 200, {
      airport,
      watchlistToken: airport.token,
      weather: { mode: wx.mode, retrievedAt: wx.retrievedAt, metar: wx.metar[airport.icao] ?? null, taf: wx.taf[airport.icao] ?? null, error: wx.error ?? null },
      faaNas: { mode: nas.mode, updateTime: nas.updateTime, retrievedAt: nas.retrievedAt, programmesForAirport: nasForAirport, error: nas.error ?? null },
      adsb: { mode: adsb.mode, displayOnly: true, count: adsb.aircraft.length, aircraft: adsb.aircraft, reason: adsb.reason ?? null, note: "Airborne display sample only; missing aircraft never means cancelled." },
      evidence: weatherEvidence(airport.code, wx),
      storyAvailability: "No fictional holdings, sample flights or canned market stories are served.",
    });
  }

  if (path === "/api/flights") {
    const airport = getAirport(url.searchParams.get("airport"));
    if (!airport) return sendJson(res, 400, { error: "unknown airport" });
    if (url.searchParams.get("provider") !== "airlabs") {
      return sendJson(res, 200, { airport: airport.code, source: "unavailable", flights: [], note: "Individual flight rows are hidden unless authorised live provider data validates. No sample flights are substituted." });
    }
    const result = await fetchAirLabsSchedules({ dep_iata: airport.code, airline_iata: airport.network });
    if (result.mode !== "live") {
      return sendJson(res, 200, { airport: airport.code, source: "unavailable", airlabs: { mode: result.mode, status: result.status, error: result.error, fieldsPresent: result.fieldsPresent, rowCount: result.data.length }, flights: [], note: "Live flight data unavailable or unvalidated; no fixture rows are substituted." });
    }
    const enrichedLive = result.flights.map((f: any) => {
      const like: FlightLike = { flightNumber: f.flightNumber, operator: f.operator, origin: f.origin ?? airport.code, destination: f.destination, scheduled: f.scheduled ?? null, source: "live", status: f.status ?? null, actualGateISO: f.actualGateDepISO ?? null, actualDepISO: f.actualDepISO ?? null };
      const forecast = resolveFlightForecast(like);
      return { ...f, flightKey: flightIdentityKey({ flightNumber: f.flightNumber, origin: f.origin ?? airport.code, destination: f.destination, scheduledDepISO: f.scheduledDepISO, source: "live" }), forecast };
    });
    return sendJson(res, 200, { airport: airport.code, source: "live-airlabs", flights: enrichedLive });
  }

  if (path === "/api/launches") {
    const result = await fetchUpcomingLaunches();
    return sendJson(res, 200, { ...result, note: "Mission schedule context only. Schedule movement alone is not financial significance." });
  }

  if (path === "/api/intelligence/briefing" && req.method === "POST") {
    let body: { question?: string } = {};
    try { body = JSON.parse(await readBody(req)) as typeof body; } catch { return sendJson(res, 400, { error: "invalid JSON" }); }
    const question = typeof body.question === "string" ? body.question.trim() : "";
    if (question.length > 240) return sendJson(res, 400, { error: "question is too long (max 240 characters)" });
    if (/0x[a-fA-F0-9]{40}/.test(question) || /bearer\s+\S+/i.test(question)) return sendJson(res, 400, { error: "Questions can't include wallet addresses or credentials." });
    try {
      const research = readDirectionalSnapshot();
      const evidence = researchEvidence(research);
      const facts = { assessment: research.assessment, launch: research.launch?.current ?? null, marketTracking: research.marketTracking, rulesVersion: research.rulesVersion, decision: { verdict: research.assessment.signal, action: "withhold" } };
      const sessionHeader = req.headers["x-session-id"];
      const sessionKey = typeof sessionHeader === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(sessionHeader) ? `s:${sessionHeader}` : `ip:${createHash("sha256").update(ip).digest("hex").slice(0, 12)}`;
      const contentHash = createHash("sha256").update(canonicalJson({ evidence, facts })).digest("hex").slice(0, 40);
      const cacheKey = briefingCacheKey({ evidenceIds: evidence.map((e) => e.id), contentHash, flightKey: "spcxc-current", scenarioMode: "live", question, privateSessionKey: question ? sessionKey : null, model: subqModel() });
      const cached = getCachedBriefing(cacheKey);
      if (cached) return sendJson(res, 200, { briefing: cached, evidence, facts, source: "cache", model: subqModel() });
      let pending = inflightBriefing(cacheKey);
      if (!pending) {
        pending = generateBriefing({ evidence, deterministicFacts: facts, question, sessionKey }).then((result) => result.ok && result.output ? result.output : null);
        trackInflight(cacheKey, pending);
      }
      const generated = await pending;
      const briefing = generated ?? fallbackBriefing(research, evidence, question);
      setCachedBriefing(cacheKey, briefing, Date.now() + 60_000);
      return sendJson(res, 200, { briefing, evidence, facts, source: generated ? "subq" : "deterministic-fallback", model: subqModel() });
    } catch (error) {
      return sendJson(res, 503, { error: "briefing unavailable", detail: redactSecrets(error instanceof Error ? error.message : "unknown").slice(0, 200) });
    }
  }

  if (path === "/api/analytics/events" && req.method === "POST") {
    let body: { event?: string; props?: unknown; sessionId?: string; insertId?: string; optOut?: boolean } = {};
    try { body = JSON.parse(await readBody(req)) as typeof body; } catch { return sendJson(res, 400, { error: "invalid JSON" }); }
    void trackEvent(String(body.event ?? ""), body.props, body.sessionId, { userAgent: req.headers["user-agent"], headers: req.headers as Record<string, string | string[] | undefined> }, { insertId: typeof body.insertId === "string" && body.insertId.length <= 80 ? body.insertId : undefined, optOut: body.optOut === true }).catch(() => undefined);
    return sendJson(res, 202, { accepted: true });
  }
  if (path === "/api/monitoring/event" && req.method === "POST") {
    let body: { message?: string; kind?: string } = {};
    try { body = JSON.parse(await readBody(req)) as typeof body; } catch { return sendJson(res, 400, { error: "invalid JSON" }); }
    void captureEvent({ message: String(body.message ?? "frontend error").slice(0, 300), level: "error", tags: { kind: String(body.kind ?? "frontend_error").slice(0, 60) }, source: "frontend" }).catch(() => undefined);
    return sendJson(res, 202, { accepted: true });
  }

  if (path === "/api/research/spcxc") {
    try { return sendJson(res, 200, readDirectionalSnapshot()); }
    catch (error) { return sendJson(res, 503, { mode: "unavailable", error: "research unavailable", detail: redactSecrets(error instanceof Error ? error.message : "unknown").slice(0, 200) }); }
  }

  if (path === "/api/testnet/status" && req.method === "GET") {
    try { return sendJson(res, 200, await testnetStatus(url.searchParams.get("wallet") ?? undefined)); }
    catch (error) { return sendJson(res, 503, { error: "testnet status unavailable", detail: redactSecrets(error instanceof Error ? error.message : "unknown").slice(0, 200) }); }
  }
  if (path === "/api/testnet/quote" && req.method === "POST") {
    if (!practiceRequestAuthorised(req)) return sendJson(res, 403, { error: "origin rejected" });
    let body: { wallet?: string; side?: string; quantity?: string } = {};
    try { body = JSON.parse(await readBody(req)) as typeof body; } catch { return sendJson(res, 400, { error: "invalid JSON" }); }
    try { return sendJson(res, 200, await issueTestnetQuote(body)); }
    catch (error) { return sendJson(res, 422, { error: redactSecrets(error instanceof Error ? error.message : "testnet quote unavailable").slice(0, 300) }); }
  }
  if (path === "/api/testnet/reconcile" && req.method === "POST") {
    if (!practiceRequestAuthorised(req)) return sendJson(res, 403, { error: "origin rejected" });
    let body: { wallet?: string; orderId?: string; txHash?: string } = {};
    try { body = JSON.parse(await readBody(req)) as typeof body; } catch { return sendJson(res, 400, { error: "invalid JSON" }); }
    try { return sendJson(res, 200, await reconcileTestnetOperation(body)); }
    catch (error) { return sendJson(res, 422, { error: redactSecrets(error instanceof Error ? error.message : "testnet reconciliation unavailable").slice(0, 300) }); }
  }

  if (path === "/api/practice" && req.method === "GET") {
    try { return sendJson(res, 200, await getPracticeState(practiceToken(req))); }
    catch (error) { return sendJson(res, 400, { error: error instanceof Error ? error.message : "practice state unavailable" }); }
  }
  if (path === "/api/practice/start" && req.method === "POST") {
    if (!practiceRequestAuthorised(req)) return sendJson(res, 403, { error: "origin rejected" });
    try { return sendJson(res, 200, await startPractice(practiceToken(req))); }
    catch (error) { return sendJson(res, 400, { error: error instanceof Error ? error.message : "practice start failed" }); }
  }
  if (path === "/api/practice/reset" && req.method === "POST") {
    if (!practiceRequestAuthorised(req)) return sendJson(res, 403, { error: "origin rejected" });
    let body: { idempotencyKey?: string } = {};
    try { body = JSON.parse(await readBody(req)) as typeof body; } catch { return sendJson(res, 400, { error: "invalid JSON" }); }
    try { return sendJson(res, 200, await resetPractice(practiceToken(req), String(body.idempotencyKey ?? ""))); }
    catch (error) { return sendPracticeError(res, error, "practice reset failed"); }
  }
  if (path === "/api/practice/quote" && req.method === "POST") {
    if (!practiceRequestAuthorised(req)) return sendJson(res, 403, { error: "origin rejected" });
    let body: { action?: string; quantity?: string; asset?: string } = {};
    try { body = JSON.parse(await readBody(req)) as typeof body; } catch { return sendJson(res, 400, { error: "invalid JSON" }); }
    try { return sendJson(res, 200, await issuePracticeQuote(practiceToken(req), body.action as any, String(body.quantity ?? ""), String(body.asset ?? "SPCXc"))); }
    catch (error) { return sendJson(res, 422, { error: "Practice quote unavailable or refused. No fallback price was substituted." }); }
  }
  if (path === "/api/practice/order" && req.method === "POST") {
    if (!practiceRequestAuthorised(req)) return sendJson(res, 403, { error: "origin rejected" });
    let body: { ticketId?: string; idempotencyKey?: string; researchCallId?: string | null } = {};
    try { body = JSON.parse(await readBody(req)) as typeof body; } catch { return sendJson(res, 400, { error: "invalid JSON" }); }
    try { return sendJson(res, 200, await confirmPracticeOrder(practiceToken(req), body)); }
    catch (error) { return sendPracticeError(res, error, "Practice order refused. Quote, inventory, cash and ticket validity are rechecked server-side."); }
  }

  if (path === "/api/market/registry") {
    // Registry is requested as soon as the terminal opens. Start the default
    // bounded SPCXc read in parallel; the cache single-flights it with the
    // client's own quote request. This never substitutes stale or fabricated
    // data — expiry and pinned-block validation remain unchanged.
    void getAssetQuote("SPCXc", "1").catch(() => undefined);
    return sendJson(res, 200, { chainId: 8453, assets: marketRegistry(), note: "One allowlisted registry. Enabled means eligible for runtime verification, not guaranteed liquidity or execution." });
  }
  if (path === "/api/market/asset") {
    const symbol = url.searchParams.get("symbol") ?? "SPCXc";
    try { return sendJson(res, 200, await getAssetMarketSnapshot(symbol)); }
    catch { return sendJson(res, 503, { mode: "unavailable", error: "Base market read failed", note: "Market data unavailable — no fallback price or fabricated quote." }); }
  }
  if (path === "/api/market/asset/quote") {
    const symbol = url.searchParams.get("symbol") ?? "SPCXc";
    const amount = url.searchParams.get("amount") ?? "20";
    try { parseAssetQuantity(amount, symbol); return sendJson(res, 200, await getAssetQuote(symbol, amount)); }
    catch (error) { return sendJson(res, error instanceof Error && /amount|positive|decimal|capped|Unsupported|watch-only/i.test(error.message) ? 400 : 503, { error: "Quote unavailable or rejected. No fallback price is substituted." }); }
  }
  if (path === "/api/market/spcxc") {
    try { return sendJson(res, 200, await getSpcxcMarketSnapshot()); }
    catch { return sendJson(res, 503, { mode: "unavailable", error: "Base market read failed" }); }
  }
  if (path === "/api/market/spcxc/quote") {
    const amount = url.searchParams.get("amount") ?? "20";
    try { parseSpcxcQuantity(amount); return sendJson(res, 200, await getSpcxcQuote(amount)); }
    catch { return sendJson(res, 503, { error: "Quote unavailable or rejected. No fallback price is substituted." }); }
  }
  if (path === "/api/market/spcxc/public-swap") {
    try { return sendJson(res, 200, await verifyHistoricalSwap()); }
    catch { return sendJson(res, 503, { error: "independent public swap verification unavailable" }); }
  }
  if (path === "/api/spacex/launch") {
    return sendJson(res, 200, await spacexLaunchWatch());
  }
  if (path === "/api/market/asset/balance") {
    const symbol = url.searchParams.get("symbol") ?? "SPCXc";
    const address = url.searchParams.get("address") ?? "";
    if (!isAddress(address)) return sendJson(res, 400, { error: "valid Base address required" });
    try { return sendJson(res, 200, { ...(await readAssetBalance(symbol, address as `0x${string}`)), privacy: "Read-only single lookup. Address is not stored, cached, sent to AI or included in analytics." }); }
    catch { return sendJson(res, 503, { error: "balance read unavailable" }); }
  }
  if (path === "/api/market/spcxc/balance") {
    const address = url.searchParams.get("address") ?? "";
    if (!isAddress(address)) return sendJson(res, 400, { error: "valid Base address required" });
    try { return sendJson(res, 200, { ...(await readSpcxcBalance(address as `0x${string}`)), privacy: "Read-only single lookup. Address is not stored, cached, sent to AI or included in analytics." }); }
    catch { return sendJson(res, 503, { error: "balance read unavailable" }); }
  }

  if (path === "/api/proof/prepare" && req.method === "POST") {
    let body: { amount?: string; thresholdUsdc?: string | null } = {};
    try { body = JSON.parse(await readBody(req)) as typeof body; } catch { return sendJson(res, 400, { error: "invalid JSON" }); }
    try {
      const amount = body.amount ?? "20";
      const research = readDirectionalSnapshot();
      const [quote] = await Promise.all([getSpcxcQuote(amount)]);
      const proof = buildResearchProof({ launch: research.launch, quote, research, thresholdUsdc: body.thresholdUsdc ?? null });
      const simulation = await simulateEasTimestamp(proof.digest);
      addActivity({ kind: "research-proof-prepared", source: "guest", title: "Research proof digest prepared", detail: `Digest ${proof.digest.slice(0, 18)}… for ${quote.quote.tokenIn} SPCXc at Base block ${quote.block.number}. Simulation only; nothing was broadcast.`, state: "info", chain: "Base Sepolia EAS eth_call simulation (no transaction)" });
      return sendJson(res, 200, { ...proof, simulation, publicNotice: "Everything in canonicalJson is public if timestamped later. It contains no wallet address, practice record, free text question, credential or private analytics.", downloadFilename: `holdshort-research-proof-${proof.digest.slice(2, 12)}.json`, nextStep: "Download and recheck locally. Broadcasting EAS.timestamp is not approved and did not happen." });
    } catch (error) { return sendJson(res, 422, { error: error instanceof Error ? error.message : "proof preparation failed" }); }
  }
  if (path === "/api/proof/verify" && req.method === "POST") {
    let body: { canonicalJson?: string; digest?: string } = {};
    try { body = JSON.parse(await readBody(req)) as typeof body; } catch { return sendJson(res, 400, { error: "invalid JSON" }); }
    const canonical = typeof body.canonicalJson === "string" ? body.canonicalJson : "";
    if (!canonical || canonical.length > 200_000) return sendJson(res, 400, { error: "canonicalJson required" });
    const digest = digestCanonicalUtf8(canonical);
    if (body.digest && body.digest.toLowerCase() !== digest.toLowerCase()) return sendJson(res, 422, { error: "digest mismatch — the exact UTF-8 record was modified", computedDigest: digest });
    try { return sendJson(res, 200, { computedDigest: digest, matchesProvidedDigest: true, eas: await easDigestStatus(digest), note: "Local exact-UTF8 recomputation succeeded. EAS status is a read-only lookup; absence does not invalidate the local file." }); }
    catch { return sendJson(res, 200, { computedDigest: digest, matchesProvidedDigest: true, eas: null, note: "Local digest valid; EAS status lookup unavailable." }); }
  }

  if (path === "/api/activity") {
    const stored = getStore().activity.filter((a) => a.kind.startsWith("research-") || a.kind.startsWith("proof-"));
    return sendJson(res, 200, { activity: stored, legacyMockRecordsHidden: true });
  }

  if (
    path.startsWith("/api/sepolia/") ||
    path.startsWith("/api/demo") ||
    path.startsWith("/api/protection") ||
    path.startsWith("/api/incidents/") ||
    path === "/api/agent/decide" ||
    path === "/api/mainnet/readiness"
  ) {
    return sendJson(res, 410, { disabled: true, error: "Retired mock, Sepolia, synthetic incident and contract-demo paths are not part of this release." });
  }

  if (path.startsWith("/api/")) return sendJson(res, 404, { error: "not found" });
  return null;
}

/* ---------- Static frontend (production build) ---------- */
const MIME: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".json": "application/json; charset=utf-8", ".woff2": "font/woff2" };
const COMPRESSIBLE = new Set([".html", ".js", ".css", ".svg", ".json"]);
const gzipCache = new Map<string, { size: number; mtimeMs: number; body: Buffer }>();
function gzipFile(file: string): Buffer {
  const st = statSync(file);
  const hit = gzipCache.get(file);
  if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) return hit.body;
  const body = gzipSync(readFileSync(file), { level: 9 });
  gzipCache.set(file, { size: st.size, mtimeMs: st.mtimeMs, body });
  return body;
}
function serveStatic(req: IncomingMessage, res: ServerResponse, url: URL) {
  const dist = join(root, "dist");
  if (!existsSync(dist)) {
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "content-security-policy": CSP });
    res.end("Hold Short API is running. Frontend not built — run: npm run build.\n");
    return;
  }
  if (url.pathname === "/docs" || url.pathname === "/docs/") url.pathname = "/technical.html";
  const rel = normalize(url.pathname).replace(/^(\.\.[/\\])+/, "");
  let file = join(dist, rel === "/" ? "index.html" : rel);
  if (!file.startsWith(dist) || !existsSync(file) || !statSync(file).isFile()) file = join(dist, "index.html");
  const ext = file.slice(file.lastIndexOf("."));
  const acceptEncoding = String(req.headers["accept-encoding"] ?? "");
  const useGzip = COMPRESSIBLE.has(ext) && /(?:^|,)\s*gzip\s*(?:;|,|$)/i.test(acceptEncoding);
  const immutableAsset = rel.startsWith("/assets/") && ext !== ".html";
  const headers: Record<string, string | number> = {
    "content-type": MIME[ext] ?? "application/octet-stream",
    "content-security-policy": CSP,
    "x-content-type-options": "nosniff",
    "cache-control": immutableAsset ? "public, max-age=31536000, immutable" : "no-cache",
    vary: "accept-encoding",
  };
  const body = useGzip ? gzipFile(file) : readFileSync(file);
  if (useGzip) headers["content-encoding"] = "gzip";
  headers["content-length"] = body.length;
  res.writeHead(200, headers);
  res.end(req.method === "HEAD" ? undefined : body);
}

const server = createServer(async (req, res) => {
  const startedAt = Date.now();
  const slowPath = (req.url ?? "").split("?")[0];
  try {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname.startsWith("/api/")) {
      const handled = await handleApi(req, res, url);
      if (handled !== null) return;
    }
    if (req.method === "GET" || req.method === "HEAD") return serveStatic(req, res, url);
    sendJson(res, 405, { error: "method not allowed" });
  } catch (err) {
    void captureEvent({ message: err instanceof Error ? err.message : "server error", level: "error", tags: { kind: "server_error" }, source: "server" }).catch(() => undefined);
    sendJson(res, 500, { error: "internal error", detail: redactSecrets(err instanceof Error ? err.message : "unknown").slice(0, 300) });
  } finally {
    reportSlowEndpoint(slowPath, Date.now() - startedAt);
  }
});

startDirectionSampler(Number(process.env.DIRECTION_SAMPLE_INTERVAL_MS ?? 45_000));
startPracticeDecisionSampler(Number(process.env.PRACTICE_DECISION_INTERVAL_MS ?? 30_000));
server.listen(PORT, HOST, () => {
  console.log(`Hold Short server listening on http://${HOST}:${PORT} (stub=${UPSTREAM_STUB})`);
});
