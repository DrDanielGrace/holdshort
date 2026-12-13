#!/usr/bin/env node
/** Release smoke test against the current running server. Uses live read-only
 * market/weather paths where available; never submits transactions. */
const BASE = process.env.BASE_URL ?? "http://127.0.0.1:8787";
let failures = 0;
function check(name, cond, extra = "") {
  console.log(`${cond ? "PASS" : "FAIL"} ${name} ${extra}`);
  if (!cond) failures++;
}
async function get(path) {
  const r = await fetch(`${BASE}${path}`);
  const body = await r.json().catch(() => ({}));
  return { status: r.status, body };
}
async function post(path, body, headers = {}) {
  const r = await fetch(`${BASE}${path}`, { method: "POST", headers: { "content-type": "application/json", origin: BASE, ...headers }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  return { status: r.status, body: data };
}

const health = await get("/api/health");
check("health", health.status === 200 && health.body.ok === true);
const dfw = await get("/api/desk?airport=DFW");
check("desk DFW", dfw.status === 200 && dfw.body.airport?.code === "DFW");
check("desk evidence honestly modelled", (dfw.body.evidence ?? []).every((e) => ["live", "historical", "unavailable"].includes(e.mode)));
const bad = await get("/api/desk?airport=XXX");
check("unknown airport rejected (no substitution)", bad.status === 400);
const flights = await get("/api/flights?airport=DFW");
check("missing flights hidden, no fixture substitution", flights.status === 200 && Array.isArray(flights.body.flights) && flights.body.source !== "synthetic-fixture");
const bts = await get("/api/bts");
check("BTS dated archive available", bts.body.available === true && bts.body.totalRecords === 630177 && bts.body.dateRange?.[0] === "2026-09-01");

for (const path of ["/api/incidents/synthetic", "/api/incidents/faa-2024-starlink-8-6", "/api/protection/config", "/api/demo/report", "/api/demo/run", "/api/sepolia/config", "/api/mainnet/readiness"]) {
  const retired = await get(path);
  check(`retired path unavailable ${path}`, retired.status === 410, `got ${retired.status}`);
}

const registry = await get("/api/market/registry");
const symbols = (registry.body.assets ?? []).map((a) => a.symbol);
check("registry preserves internal quote assets while hiding them from the homepage", ["AAPLc", "MSFTc", "NVDAc", "TSLAc"].every((s) => {
  const a = registry.body.assets?.find((x) => x.symbol === s);
  return a?.enabled === true && a?.homepage === false && a?.displayGroup === "internal";
}));
check("aerospace homepage assets are classified", ["SPCXc", "RKLBc", "ASTSc", "PLc", "FLYc"].every((s) => registry.body.assets?.find((a) => a.symbol === s)?.displayGroup === "space") && ["AALc", "UALc", "LUVc", "BAc", "ACHRc"].every((s) => registry.body.assets?.find((a) => a.symbol === s)?.displayGroup === "aviation"));
check("unverified or incomplete aerospace markets remain watch-only", ["ASTSc", "RKLBc", "PLc", "FLYc", "AALc", "UALc", "LUVc", "BAc", "ACHRc"].every((s) => registry.body.assets?.find((a) => a.symbol === s)?.enabled === false));
check("related companies are explicitly separated", ["AMZNc", "GOOGLc"].every((s) => {
  const a = registry.body.assets?.find((x) => x.symbol === s);
  return a?.displayGroup === "related" && a?.homepage === true && a?.enabled === true;
}));

const quote = await get("/api/market/asset/quote?symbol=SPCXc&amount=0.1");
check("SPCXc exact two-way quote", quote.status === 200 && quote.body.chainId === 8453 && quote.body.quote?.tokenIn === "0.1" && BigInt(quote.body.quote?.usdcOutRaw ?? "0") > 0n && BigInt(quote.body.quote?.buy?.usdcCostRaw ?? "0") >= BigInt(quote.body.quote?.usdcOutRaw ?? "1"));
check("quote pinned block and expiry", Boolean(quote.body.block?.hash) && Date.parse(quote.body.expiresAt) - Date.parse(quote.body.block?.timestampUtc) <= 30_000);
const invalidAmount = await get("/api/market/asset/quote?symbol=SPCXc&amount=abc");
check("invalid amount rejected", invalidAmount.status === 400);
const watchOnly = await get("/api/market/asset/quote?symbol=ASTSc&amount=0.1");
check("watch-only quote refused", watchOnly.status >= 400);

const research = await get("/api/research/spcxc");
check("research rules and denominator present", research.status === 200 && research.body.rulesVersion === "direction-v2-issuance-scored" && typeof research.body.outcomeDenominator === "number");
check("research labels first-observation honestly", ["pre-event", "first-observation", "unavailable"].includes(research.body.assessment?.market?.baselineKind));

const session = `smoke_${crypto.randomUUID().replaceAll("-", "")}`;
const practiceHeaders = { "x-practice-session": session };
const start = await post("/api/practice/start", {}, practiceHeaders);
check("practice explicit start", start.status === 200 && start.body.ok === true && start.body.period?.cashRaw === "10000000000");
const ticketRes = await post("/api/practice/quote", { action: "open-long", quantity: "0.01", asset: "SPCXc" }, practiceHeaders);
check("practice server ticket", ticketRes.status === 200 && ticketRes.body.ticket?.asset === "SPCXc" && ticketRes.body.ticket?.action === "open-long");
if (ticketRes.status === 200) {
  const order = await post("/api/practice/order", { ticketId: ticketRes.body.ticket.ticketId, idempotencyKey: `smoke${Date.now()}` }, practiceHeaders);
  check("practice order confirms exactly once", order.status === 200 && order.body.duplicate === false);
  const replayedTicket = await post("/api/practice/order", { ticketId: ticketRes.body.ticket.ticketId, idempotencyKey: `smoke-other-${Date.now()}` }, practiceHeaders);
  check("used ticket cannot double-fill", replayedTicket.status === 422);
  const state = await get("/api/practice");
  check("practice state requires caller session", state.status === 400);
}

const briefing = await post("/api/intelligence/briefing", { question: "" }, { "x-session-id": session });
check("briefing structured with fallback honesty", briefing.status === 200 && typeof briefing.body.briefing?.headline === "string" && ["subq", "deterministic-fallback", "cache"].includes(briefing.body.source));
const walletQ = await post("/api/intelligence/briefing", { question: "what about 0x1234567890AbcdEF1234567890aBcdef12345678" }, { "x-session-id": session });
check("briefing rejects wallet addresses in questions", walletQ.status === 400);

const proof = await post("/api/proof/prepare", { amount: "0.1" });
check("proof digest simulation-only", proof.status === 200 && /^0x[0-9a-f]{64}$/.test(proof.body.digest ?? "") && ["simulated-only", "already-timestamped"].includes(proof.body.simulation?.status));
if (proof.status === 200) {
  const verify = await post("/api/proof/verify", { canonicalJson: proof.body.canonicalJson, digest: proof.body.digest });
  check("proof exact digest verification", verify.status === 200 && verify.body.matchesProvidedDigest === true);
  const changed = await post("/api/proof/verify", { canonicalJson: `${proof.body.canonicalJson} `, digest: proof.body.digest });
  check("changed proof rejected", changed.status === 422 || changed.body.computedDigest !== proof.body.digest);
}

const analyticsRes = await post("/api/analytics/events", { event: "Airport Selected", props: { airport: "DFW", wallet: "0x1234567890AbcdEF1234567890aBcdef12345678" }, sessionId: session }, { "user-agent": "Mozilla/5.0 SmokeTest" });
const publicMetrics = await get("/api/public-metrics");
check("public metrics are aggregate and privacy-safe", publicMetrics.status === 200 && typeof publicMetrics.body.uniqueSessionsApprox === "number" && publicMetrics.body.realMoneyVolumeUsdc === 0 && !("cache" in publicMetrics.body) && !("subqBudget" in publicMetrics.body));
check("first-party analytics accepts allowlisted event", analyticsRes.status === 202);
const monitorRes = await post("/api/monitoring/event", { message: "smoke frontend error", kind: "frontend_error" });
check("monitoring relay accepts sanitised event", monitorRes.status === 202);

const page = await fetch(`${BASE}/`);
const html = await page.text();
check("frontend shell served", html.includes("Hold Short"));
const assetMatch = html.match(/src="(\/assets\/[^"]+\.js)"/);
if (assetMatch) {
  const asset = await fetch(`${BASE}${assetMatch[1]}`, { headers: { "accept-encoding": "gzip" } });
  const js = Buffer.from(await asset.arrayBuffer()).toString("utf8");
  check("static JavaScript compressed and immutable", asset.status === 200 && asset.headers.get("content-encoding") === "gzip" && String(asset.headers.get("cache-control")).includes("immutable"));
  check("browser bundle has no retired product controls", !/Mock Execution|Protection Rule|synthetic-fixture|sepolia\/config/.test(js));
} else {
  check("static JavaScript compressed and immutable", false, "asset tag missing");
}

console.log(failures === 0 ? "\nALL RELEASE SMOKE CHECKS PASSED" : `\n${failures} RELEASE SMOKE CHECK(S) FAILED`);
process.exit(failures ? 1 : 0);
