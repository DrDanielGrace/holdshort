import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getSpcxcQuote, type QuoteResult } from "./baseMarket.ts";
import { spacexLaunchWatch } from "./launchWatch.ts";
import { dataDir } from "./paths.ts";

/** Conservative directional rules v2. Key correctness properties:
 * - event comparison and forward-call scoring use separate frozen baselines;
 * - forecasts are scored only from the fresh quote at issuance;
 * - schedule movement/TBD/TBC/hold/success alone never creates direction;
 * - only structured Launch Library failure statuses can create risk evidence;
 * - outcomes use the first equal-size verified quote in minutes 60–65;
 * - invalid legacy scores are excluded transparently, never silently rewritten. */
export const DIRECTION_RULES_VERSION = "direction-v2-issuance-scored";
export const MIN_DIRECTION_MOVE_BPS = 35;
export const GAP_BUFFER_BPS = 10;
export const DIRECTION_HORIZON_MS = 60 * 60 * 1000;
export const OUTCOME_WINDOW_MS = 5 * 60 * 1000;
const MAX_MARKET_OBS = 2000;
const MAX_EVENT_OBS = 500;

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const storeFile = join(dataDir(root), "direction-v1.json");

export interface MarketObservation {
  id: string;
  asset: "SPCXc";
  observedAt: string;
  blockNumber: string;
  blockHash: string;
  blockTimestampUtc: string;
  blockTimestampMs: number;
  sell1UsdcRaw: string;
  buy1UsdcRaw: string;
  gapUsdcRaw: string;
  gapBps: number;
}
export interface OperationalObservation {
  id: string;
  observedAt: string;
  launchId: string;
  missionId: string | null;
  revision: string;
  previousRevision: string | null;
  name: string | null;
  status: string | null;
  statusId: number | null;
  scheduledUtc: string | null;
  upstreamUpdatedAt: string | null;
  eventTime: string | null;
  eventTimeReliable: boolean;
  changeKind: "first-observation" | "revision" | "time-change" | "status-change" | "entry-replaced" | "unchanged-check";
  summary: string;
  sourceUrl: string;
}
export interface DirectionalCall {
  callId: string;
  asset: "SPCXc";
  rulesVersion: string;
  scoreVersion: "issuance-v2" | "invalid-legacy";
  direction: "bullish" | "bearish";
  eventRevision: string;
  eventLaunchId: string;
  evidenceDigest: string;
  issuedAt: string;
  horizonAt: string;
  evaluateUntil: string;
  eventBaselineObservationId: string | null;
  eventBaselineSell1UsdcRaw: string | null;
  eventBaselineBlock: string | null;
  eventBaselineBlockHash: string | null;
  eventBaselineKind: "pre-event" | "first-observation" | "unavailable";
  issuanceObservationId: string;
  issuanceSell1UsdcRaw: string;
  issuanceBlock: string;
  issuanceBlockHash: string;
  neutralBandBps: number;
  status: "pending" | "hit" | "miss" | "flat" | "unavailable";
  evaluation: null | {
    evaluatedAt: string;
    observationId: string;
    blockNumber: string;
    blockHash: string;
    finalSell1UsdcRaw: string;
    movementFromIssuanceBps: number;
    eventComparisonMovementBps: number | null;
    reason: string;
  };
}
interface DirectionStore {
  version: 2;
  marketObservations: MarketObservation[];
  operationalObservations: OperationalObservation[];
  calls: DirectionalCall[];
}
interface LoadedStore { store: DirectionStore; recoveryWarning: string | null }

function emptyStore(): DirectionStore { return { version: 2, marketObservations: [], operationalObservations: [], calls: [] }; }
function loadStore(): LoadedStore {
  if (!existsSync(storeFile)) return { store: emptyStore(), recoveryWarning: null };
  try {
    const raw = readFileSync(storeFile, "utf8");
    const parsed = JSON.parse(raw) as any;
    if (!Array.isArray(parsed.marketObservations) || !Array.isArray(parsed.operationalObservations) || !Array.isArray(parsed.calls)) throw new Error("shape invalid");
    const calls = parsed.calls.map((c: any): DirectionalCall => {
      if (c.issuanceSell1UsdcRaw && c.issuanceObservationId) return { ...c, asset: c.asset ?? "SPCXc", scoreVersion: c.scoreVersion ?? "issuance-v2" };
      return {
        ...c,
        asset: c.asset ?? "SPCXc",
        scoreVersion: "invalid-legacy",
        eventBaselineObservationId: c.baselineObservationId ?? c.eventBaselineObservationId ?? null,
        eventBaselineSell1UsdcRaw: c.baselineSell1UsdcRaw ?? c.eventBaselineSell1UsdcRaw ?? null,
        eventBaselineBlock: c.baselineBlock ?? c.eventBaselineBlock ?? null,
        eventBaselineBlockHash: c.eventBaselineBlockHash ?? null,
        eventBaselineKind: "unavailable",
        issuanceObservationId: c.issuanceObservationId ?? "",
        issuanceSell1UsdcRaw: c.issuanceSell1UsdcRaw ?? "",
        issuanceBlock: c.issuanceBlock ?? "",
        issuanceBlockHash: c.issuanceBlockHash ?? "",
        eventLaunchId: c.eventLaunchId ?? "",
        status: c.status === "pending" ? "unavailable" : c.status,
        evaluation: c.evaluation ?? { evaluatedAt: new Date().toISOString(), observationId: "", blockNumber: "", blockHash: "", finalSell1UsdcRaw: "", movementFromIssuanceBps: 0, eventComparisonMovementBps: null, reason: "Legacy record lacked a frozen issuance quote, so its score is invalid and excluded." },
      };
    });
    return { store: { version: 2, marketObservations: parsed.marketObservations, operationalObservations: parsed.operationalObservations, calls }, recoveryWarning: null };
  } catch (error) {
    const quarantine = `${storeFile}.corrupt-${Date.now()}`;
    try { renameSync(storeFile, quarantine); } catch { /* keep warning even if quarantine fails */ }
    return { store: emptyStore(), recoveryWarning: `Direction store was unreadable and was not used as evidence; original quarantined. ${error instanceof Error ? error.message : ""}` };
  }
}
function writeStore(store: DirectionStore) {
  mkdirSync(dirname(storeFile), { recursive: true });
  const tmp = `${storeFile}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(store, null, 2), { mode: 0o600 });
  renameSync(tmp, storeFile);
}
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value as Record<string, unknown>).sort().map((k) => `${JSON.stringify(k)}:${stable((value as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(value);
}
function digest(value: unknown): string { return createHash("sha256").update(stable(value)).digest("hex"); }
function bps(move: bigint, base: bigint): number { return base === 0n ? 0 : Number((move * 1_000_000n) / base) / 100; }
export function movementBps(currentRaw: string, baselineRaw: string): number { return bps(BigInt(currentRaw) - BigInt(baselineRaw), BigInt(baselineRaw)); }
export function directionalNoiseThresholdBps(gapBps: number): number {
  return Math.max(MIN_DIRECTION_MOVE_BPS, Math.ceil(gapBps) + GAP_BUFFER_BPS);
}
function blockMs(iso: string): number { return Date.parse(iso); }

function observationFromQuote(q: QuoteResult, now = new Date()): MarketObservation {
  const sell = BigInt(q.quote.usdcOutRaw ?? "0");
  const buy = BigInt(q.quote.buy.usdcCostRaw ?? "0");
  const gap = buy - sell;
  return {
    id: `m1-${q.block.number}-${q.block.hash.slice(2, 12)}`,
    asset: "SPCXc",
    observedAt: now.toISOString(),
    blockNumber: q.block.number,
    blockHash: q.block.hash,
    blockTimestampUtc: q.block.timestampUtc,
    blockTimestampMs: blockMs(q.block.timestampUtc),
    sell1UsdcRaw: sell.toString(),
    buy1UsdcRaw: buy.toString(),
    gapUsdcRaw: gap.toString(),
    gapBps: sell > 0n ? bps(gap, sell) : 0,
  };
}

function operationalObservation(launch: any, now = new Date()): OperationalObservation | null {
  if (launch.mode !== "live" || !launch.current?.launchId) return null;
  const cur = launch.current;
  const prior = launch.prior;
  const revision = `${cur.upstreamUpdatedAt ?? "unknown"}|${cur.scheduledUtc ?? "unknown"}|${cur.statusId ?? "unknown"}|${cur.status ?? "unknown"}`;
  const previousRevision = prior ? `${prior.upstreamUpdatedAt ?? "unknown"}|${prior.scheduledUtc ?? "unknown"}|${prior.statusId ?? "unknown"}|${prior.status ?? "unknown"}` : null;
  let kind: OperationalObservation["changeKind"] = "unchanged-check";
  if (!prior) kind = "first-observation";
  else if (prior.statusId !== cur.statusId || prior.status !== cur.status) kind = "status-change";
  else if (prior.scheduledUtc !== cur.scheduledUtc) kind = "time-change";
  else if (revision !== previousRevision) kind = "revision";
  if (launch.comparisonStatus === "entry-replaced") kind = "entry-replaced";
  const revisionHash = createHash("sha256").update(revision).digest("hex").slice(0, 12);
  const confirmationBucket = kind === "unchanged-check" ? `-${Math.floor(now.getTime() / (10 * 60 * 1000))}` : "";
  return {
    id: `op-${cur.launchId}-${revisionHash}${confirmationBucket}`,
    observedAt: now.toISOString(),
    launchId: cur.launchId,
    missionId: cur.missionId ?? null,
    revision,
    previousRevision,
    name: cur.name ?? null,
    status: cur.status ?? null,
    statusId: cur.statusId ?? null,
    scheduledUtc: cur.scheduledUtc ?? null,
    upstreamUpdatedAt: cur.upstreamUpdatedAt ?? null,
    eventTime: typeof cur.eventTime === "string" ? cur.eventTime : null,
    eventTimeReliable: typeof cur.eventTime === "string" && Number.isFinite(Date.parse(cur.eventTime)) && !/NET/i.test(String(cur.eventTimeSource ?? "")),
    changeKind: kind,
    summary: `${cur.name ?? "SpaceX launch"} · structured status ${cur.status ?? "unknown"} (${cur.statusId ?? "no id"}) · scheduled ${cur.scheduledUtc ?? "unknown"}. ${launch.summary}`,
    sourceUrl: launch.source?.url ?? "https://ll.thespacedevs.com/2.3.0/launches/upcoming/",
  };
}

function statusRank(id: number | null): "failure" | "success" | "in-progress" | "planning" | "unknown" {
  if (id === 4 || id === 7) return "failure";
  if (id === 3 || id === 9) return "success";
  if (id === 5 || id === 6) return "in-progress";
  if (id === 1 || id === 2 || id === 8) return "planning";
  return "unknown";
}

export function classifyOperational(events: OperationalObservation[], now = new Date()): {
  state: "unavailable" | "routine" | "material-negative" | "material-positive";
  summary: string;
  materialEvent: OperationalObservation | null;
  activeEvent: OperationalObservation | null;
  resolvedEventIds: string[];
} {
  if (!events.length) return { state: "unavailable", summary: "No verified launch observation is available.", materialEvent: null, activeEvent: null, resolvedEventIds: [] };
  const newest = [...events].sort((a, b) => a.observedAt.localeCompare(b.observedAt)).at(-1)!;
  if (now.getTime() - Date.parse(newest.observedAt) > 15 * 60 * 1000) {
    return { state: "unavailable", summary: "Launch evidence is stale or unconfirmed, so operational evidence is unknown rather than neutral.", materialEvent: null, activeEvent: null, resolvedEventIds: [] };
  }
  const byLaunch = new Map<string, OperationalObservation[]>();
  for (const e of events) byLaunch.set(e.launchId, [...(byLaunch.get(e.launchId) ?? []), e]);
  const resolved: string[] = [];
  let active: OperationalObservation | null = null;
  for (const [launchId, rows] of byLaunch) {
    const ordered = rows.sort((a, b) => a.observedAt.localeCompare(b.observedAt));
    const latest = ordered.at(-1)!;
    const failure = ordered.find((e) => statusRank(e.statusId) === "failure") ?? null;
    if (!failure) continue;
    // Same-mission success/deployment or a return to normal planning supersedes
    // the failure evidence. Older unresolved failure evidence expires after 24h.
    if (statusRank(latest.statusId) === "success" || (latest.observedAt > failure.observedAt && statusRank(latest.statusId) === "planning")) {
      resolved.push(launchId);
      continue;
    }
    if (now.getTime() - Date.parse(failure.observedAt) > 24 * 3600 * 1000) {
      resolved.push(launchId);
      continue;
    }
    if (!active || failure.observedAt > active.observedAt) active = failure;
  }
  if (active) {
    return {
      state: "material-negative",
      summary: `Structured Launch Library status for mission ${active.missionId ?? "unknown"} is ${active.status} (${active.statusId}). This is operational evidence, not proof of financial impact.`,
      materialEvent: active,
      activeEvent: active,
      resolvedEventIds: resolved,
    };
  }
  return { state: "routine", summary: "No active structured launch failure/partial-failure evidence. Schedule movement, TBD/TBC wording, hold, success and countdown elapsed are not treated as financial significance.", materialEvent: null, activeEvent: null, resolvedEventIds: resolved };
}

export interface Assessment {
  rulesVersion: string;
  asset: "SPCXc";
  signal: "Bullish watch" | "Bearish watch" | "Risk elevated" | "No material change" | "Insufficient evidence";
  direction: "bullish" | "bearish" | null;
  assessedAt: string;
  summary: string;
  operational: ReturnType<typeof classifyOperational>;
  market: {
    baselineKind: "pre-event" | "first-observation" | "unavailable";
    baseline: MarketObservation | null;
    latest: MarketObservation | null;
    eventComparisonMovementBps: number | null;
    postEventObservationsUsed: string[];
    noiseThresholdBps: number | null;
    dataAgeSeconds: number | null;
    historicalMovementSinceFirstObservationBps: number | null;
  };
  contraryEvidence: string[];
  invalidates: string[];
  nextCheck: string;
  thresholdsExperimental: true;
}

function distinctPostEventObservations(marketObs: MarketObservation[], eventObservedAt: string): MarketObservation[] {
  const eventMs = Date.parse(eventObservedAt);
  return marketObs
    .filter((o) => o.blockTimestampMs >= eventMs)
    .sort((a, b) => a.blockTimestampMs - b.blockTimestampMs);
}

function trackingObservationsAfter(marketObs: MarketObservation[], eventObservedAt: string): MarketObservation[] {
  const eventMs = Date.parse(eventObservedAt);
  return marketObs
    .filter((o) => Date.parse(o.observedAt) >= eventMs)
    .sort((a, b) => a.blockTimestampMs - b.blockTimestampMs);
}

/** Independent confirmations are at least five minutes apart from each other.
 * Direction uses the trailing same-direction run, so an early neutral sample
 * does not permanently block a later move and a recovery immediately breaks
 * the current watch. Frozen historical calls are never rewritten by this. */
function independentConfirmations(observations: MarketObservation[]): MarketObservation[] {
  const chosen: MarketObservation[] = [];
  for (const obs of observations) {
    const prior = chosen.at(-1);
    if (!prior || (obs.blockNumber !== prior.blockNumber && obs.blockTimestampMs - prior.blockTimestampMs >= 5 * 60 * 1000)) chosen.push(obs);
  }
  return chosen;
}
function trailingDirectionalCount(moves: number[], direction: "bullish" | "bearish", threshold: number): number {
  let count = 0;
  for (let i = moves.length - 1; i >= 0; i--) {
    const ok = direction === "bearish" ? moves[i] < -threshold : moves[i] > threshold;
    if (!ok) break;
    count++;
  }
  return count;
}

export function assessDirection(store: DirectionStore, now = new Date()): Assessment {
  const upperBound = now.getTime() + 60_000;
  const operational = classifyOperational(store.operationalObservations.filter((e) => Date.parse(e.observedAt) <= upperBound), now);
  const marketObs = [...store.marketObservations].filter((o) => o.asset === "SPCXc" && o.blockTimestampMs <= upperBound && Date.parse(o.observedAt) <= upperBound).sort((a, b) => a.blockTimestampMs - b.blockTimestampMs);
  const latest = marketObs.at(-1) ?? null;
  const event = operational.activeEvent;
  // last_updated is only a feed revision. A reliable exact event time can use
  // the newest verified block strictly before it. Otherwise track only from the
  // first locally observed quote; never import older market movement into that baseline.
  const reliableEventClock = event?.eventTimeReliable && event.eventTime ? event.eventTime : null;
  const eventClock = reliableEventClock ?? event?.observedAt ?? null;
  const preEvent = reliableEventClock && event?.eventTime
    ? [...marketObs].filter((o) => o.blockTimestampMs < Date.parse(event.eventTime!)).at(-1) ?? null
    : null;
  const post = event && eventClock
    ? (reliableEventClock ? distinctPostEventObservations(marketObs, eventClock) : trackingObservationsAfter(marketObs, eventClock))
    : [];
  const baseline = event ? (preEvent ?? post[0] ?? null) : (marketObs[0] ?? null);
  const confirmationObservations = independentConfirmations(preEvent ? post : post.slice(1));
  const threshold = latest ? directionalNoiseThresholdBps(latest.gapBps) : null;
  const moves = baseline ? confirmationObservations.map((o) => movementBps(o.sell1UsdcRaw, baseline.sell1UsdcRaw)) : [];
  const marketIsFresh = latest ? now.getTime() - Date.parse(latest.observedAt) <= 15 * 60 * 1000 : false;
  const usableThreshold = threshold ?? MIN_DIRECTION_MOVE_BPS;
  const bearishMarket = marketIsFresh && trailingDirectionalCount(moves, "bearish", usableThreshold) >= 2;
  const bullishMarket = marketIsFresh && trailingDirectionalCount(moves, "bullish", usableThreshold) >= 2;
  const market = {
    baselineKind: baseline ? (preEvent ? "pre-event" as const : "first-observation" as const) : "unavailable" as const,
    baseline,
    latest,
    eventComparisonMovementBps: baseline && latest ? movementBps(latest.sell1UsdcRaw, baseline.sell1UsdcRaw) : null,
    postEventObservationsUsed: confirmationObservations.map((o) => o.id),
    noiseThresholdBps: threshold,
    dataAgeSeconds: latest ? Math.max(0, Math.floor((now.getTime() - Date.parse(latest.observedAt)) / 1000)) : null,
    historicalMovementSinceFirstObservationBps: baseline && latest ? movementBps(latest.sell1UsdcRaw, baseline.sell1UsdcRaw) : null,
  };
  const common = {
    rulesVersion: DIRECTION_RULES_VERSION,
    asset: "SPCXc" as const,
    assessedAt: now.toISOString(),
    operational,
    market,
    nextCheck: "Check the next dated same-launch structured status and the next fresh 1 SPCXc two-way quote. Serious financial claims require dated primary issuer/regulator evidence.",
    thresholdsExperimental: true as const,
  };
  if (!baseline || !latest || operational.state === "unavailable" || !marketIsFresh) {
    return { ...common, signal: "Insufficient evidence", direction: null, summary: "Reliable fresh launch or market evidence is missing, so no directional assessment is made.", contraryEvidence: ["Missing or stale evidence is an unknown, not a neutral or positive fact."], invalidates: ["Availability of verified fresh operational and market evidence"] };
  }
  if (!event) {
    return { ...common, signal: "No material change", direction: null, summary: `${operational.summary} Historical market movement is shown separately and is not a forward forecast.`, contraryEvidence: ["A quiet schedule feed does not prove business performance; it only means no qualifying adverse structure was detected."], invalidates: ["A new structured launch failure/partial failure or dated primary evidence of financial significance"] };
  }
  const marketText = confirmationObservations.length < 2
    ? "The market has not yet produced two independent confirmations at least five minutes apart."
    : `Independent post-event observations moved ${moves.map((m) => `${m.toFixed(1)}bp`).join(" and ")} versus the ${preEvent ? "pre-event" : "first-observation"} baseline; noise threshold ${threshold}bp. The latest eligible observation must still support the watch.`;
  if (bearishMarket) {
    return { ...common, signal: "Bearish watch", direction: "bearish", summary: `${operational.summary} ${marketText}`, contraryEvidence: ["Launch failure evidence does not prove causality or the size/duration of any market reaction."], invalidates: [`A same-launch success/deployment or resolved structured status`, `A fresh 1 SPCXc sell quote returning within ±${threshold}bp of the event-comparison baseline`] };
  }
  return { ...common, signal: "Risk elevated", direction: null, summary: `${operational.summary} Market evidence is inconclusive: ${marketText}`, contraryEvidence: [bullishMarket ? "Post-event market movement is positive, not confirmatory." : "The market has not confirmed the operational concern beyond the measured quote gap."], invalidates: ["A same-launch success/deployment or resolved structured status", "Two consistent post-event observations beyond the noise band"] };
}

function issueCallIfNeeded(store: DirectionStore, assessment: Assessment): DirectionStore {
  if (!assessment.direction || !assessment.operational.activeEvent || !assessment.market.latest || !assessment.market.baseline) return store;
  const issuance = assessment.market.latest;
  const event = assessment.operational.activeEvent;
  const evidenceDigest = digest({ event, market: assessment.market, rules: DIRECTION_RULES_VERSION });
  const key = `${DIRECTION_RULES_VERSION}|SPCXc|${assessment.direction}|${event.launchId}|${event.revision}`;
  const callId = `call-${createHash("sha256").update(key).digest("hex").slice(0, 20)}`;
  if (store.calls.some((c) => c.callId === callId)) return store;
  const horizon = Date.parse(assessment.assessedAt) + DIRECTION_HORIZON_MS;
  const call: DirectionalCall = {
    callId,
    asset: "SPCXc",
    rulesVersion: DIRECTION_RULES_VERSION,
    scoreVersion: "issuance-v2",
    direction: assessment.direction,
    eventRevision: event.revision,
    eventLaunchId: event.launchId,
    evidenceDigest,
    issuedAt: assessment.assessedAt,
    horizonAt: new Date(horizon).toISOString(),
    evaluateUntil: new Date(horizon + OUTCOME_WINDOW_MS).toISOString(),
    eventBaselineObservationId: assessment.market.baseline.id,
    eventBaselineSell1UsdcRaw: assessment.market.baseline.sell1UsdcRaw,
    eventBaselineBlock: assessment.market.baseline.blockNumber,
    eventBaselineBlockHash: assessment.market.baseline.blockHash,
    eventBaselineKind: assessment.market.baselineKind,
    issuanceObservationId: issuance.id,
    issuanceSell1UsdcRaw: issuance.sell1UsdcRaw,
    issuanceBlock: issuance.blockNumber,
    issuanceBlockHash: issuance.blockHash,
    neutralBandBps: assessment.market.noiseThresholdBps ?? directionalNoiseThresholdBps(issuance.gapBps),
    status: "pending",
    evaluation: null,
  };
  return { ...store, calls: [call, ...store.calls] };
}

export function evaluateCalls(store: DirectionStore, now = new Date()): DirectionStore {
  let changed = false;
  const calls = store.calls.map((call) => {
    if (call.status !== "pending" || call.scoreVersion !== "issuance-v2" || !call.issuanceSell1UsdcRaw) return call;
    const nowMs = now.getTime();
    const horizonMs = Date.parse(call.horizonAt);
    const untilMs = Date.parse(call.evaluateUntil);
    if (nowMs < horizonMs) return call;
    const windowObs = store.marketObservations
      .filter((o) => o.asset === call.asset && Date.parse(o.observedAt) >= horizonMs && Date.parse(o.observedAt) <= untilMs && Date.parse(o.observedAt) <= nowMs)
      .sort((a, b) => Date.parse(a.observedAt) - Date.parse(b.observedAt))[0];
    if (!windowObs) {
      if (nowMs <= untilMs) return call;
      changed = true;
      return { ...call, status: "unavailable" as const, evaluation: { evaluatedAt: now.toISOString(), observationId: "", blockNumber: "", blockHash: "", finalSell1UsdcRaw: "", movementFromIssuanceBps: 0, eventComparisonMovementBps: null, reason: "No verified equal-size quote was sampled inside minutes 60–65 after issuance." } };
    }
    changed = true;
    const move = movementBps(windowObs.sell1UsdcRaw, call.issuanceSell1UsdcRaw);
    const eventMove = call.eventBaselineSell1UsdcRaw ? movementBps(windowObs.sell1UsdcRaw, call.eventBaselineSell1UsdcRaw) : null;
    const band = call.neutralBandBps;
    const status = Math.abs(move) <= band ? "flat" as const : call.direction === "bullish" ? (move > band ? "hit" as const : "miss" as const) : (move < -band ? "hit" as const : "miss" as const);
    return { ...call, status, evaluation: { evaluatedAt: now.toISOString(), observationId: windowObs.id, blockNumber: windowObs.blockNumber, blockHash: windowObs.blockHash, finalSell1UsdcRaw: windowObs.sell1UsdcRaw, movementFromIssuanceBps: move, eventComparisonMovementBps: eventMove, reason: `Scored from the frozen issuance quote: ${move.toFixed(1)}bp versus issuance, neutral band ±${band}bp. Event-comparison movement is reported separately and never used for scoring.` } };
  });
  return changed ? { ...store, calls } : store;
}

let directionChain: Promise<unknown> = Promise.resolve();
async function withDirectionLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = directionChain.catch(() => undefined).then(fn);
  directionChain = run;
  return run;
}

async function observeUncaught(now = new Date()) {
  const [quote, launch] = await Promise.all([getSpcxcQuote("1"), spacexLaunchWatch()]);
  const loaded = loadStore();
  let store = loaded.store;
  const market = observationFromQuote(quote, now);
  if (!store.marketObservations.some((x) => x.id === market.id)) {
    store = { ...store, marketObservations: [...store.marketObservations, market].slice(-MAX_MARKET_OBS) };
  }
  const op = operationalObservation(launch, now);
  if (op && !store.operationalObservations.some((x) => x.id === op.id)) {
    store = { ...store, operationalObservations: [...store.operationalObservations, op].slice(-MAX_EVENT_OBS) };
  }
  store = evaluateCalls(store, now);
  const beforeIssue = assessDirection(store, now);
  store = issueCallIfNeeded(store, beforeIssue);
  store = evaluateCalls(store, now);
  const assessment = assessDirection(store, now);
  writeStore(store);
  const validCalls = store.calls.filter((c) => c.scoreVersion === "issuance-v2");
  const invalidCalls = store.calls.filter((c) => c.scoreVersion !== "issuance-v2");
  const counts = { pending: 0, hit: 0, miss: 0, flat: 0, unavailable: 0 };
  for (const c of validCalls) counts[c.status]++;
  return {
    mode: "live" as const,
    generatedAt: now.toISOString(),
    rulesVersion: DIRECTION_RULES_VERSION,
    assessment,
    launch,
    fixedMarketObservation: market,
    marketTracking: {
      baseline: assessment.market.baseline,
      latest: assessment.market.latest,
      observationCount: store.marketObservations.length,
      eventComparisonMovementBps: assessment.market.eventComparisonMovementBps,
      historicalMovementSinceFirstObservationBps: assessment.market.historicalMovementSinceFirstObservationBps,
      noiseThresholdBps: assessment.market.noiseThresholdBps,
      note: "Fixed 1 SPCXc sell quotes across distinct verified blocks. First observation is never called a pre-event price; forward scores use a separate issuance quote.",
    },
    marketSeries: [...store.marketObservations].sort((a, b) => a.blockTimestampMs - b.blockTimestampMs).slice(-96).map((o) => ({ observedAt: o.observedAt, blockNumber: o.blockNumber, blockTimestampUtc: o.blockTimestampUtc, sell1UsdcRaw: o.sell1UsdcRaw, buy1UsdcRaw: o.buy1UsdcRaw })),
    eventHistory: [...store.operationalObservations].slice(-30).reverse(),
    calls: store.calls,
    validCalls,
    invalidLegacyCallCount: invalidCalls.length,
    outcomeCounts: counts,
    outcomeDenominator: validCalls.length,
    outcomeNote: "Only issuance-v2 calls are scored. Pending, hit, miss, flat and unavailable are distinct; unavailable means the minutes 60–65 quote window was missed.",
    recoveryWarning: loaded.recoveryWarning,
    accountabilityNote: "Every locked directional call is shown, including misses. Too few completed calls means no accuracy claim.",
  };
}

/** Read-only snapshot for UI/proof requests. It never samples providers, never
 * creates observations and never resets ages. The server sampler owns writes. */
export function readDirectionalSnapshot(now = new Date()) {
  const loaded = loadStore();
  const store = loaded.store;
  const latestEvent = [...store.operationalObservations].sort((a, b) => b.observedAt.localeCompare(a.observedAt))[0] ?? null;
  const launch = latestEvent ? {
    mode: "live" as const,
    comparisonStatus: latestEvent.changeKind,
    summary: latestEvent.summary,
    current: {
      launchId: latestEvent.launchId,
      missionId: latestEvent.missionId,
      name: latestEvent.name,
      status: latestEvent.status,
      statusId: latestEvent.statusId,
      scheduledUtc: latestEvent.scheduledUtc,
      upstreamUpdatedAt: latestEvent.upstreamUpdatedAt,
      lastObservedAt: latestEvent.observedAt,
      eventTime: latestEvent.eventTime,
    },
    source: { name: "Launch Library 2.3.0", url: latestEvent.sourceUrl, providerFilter: "launch_service_provider.id=121 (SpaceX)", retrievedAt: latestEvent.observedAt },
    warning: "Stored sampler observation. Missing entries, elapsed countdown or rescheduled windows are unknowns, not incident evidence.",
  } : { mode: "unavailable" as const, comparisonStatus: "unknown", summary: "No sampled launch observation is available yet.", current: null, warning: "The independent sampler has not completed its first observation." };
  const assessment = assessDirection(store, now);
  const validCalls = store.calls.filter((c) => c.scoreVersion === "issuance-v2");
  const invalidCalls = store.calls.filter((c) => c.scoreVersion !== "issuance-v2");
  const counts = { pending: 0, hit: 0, miss: 0, flat: 0, unavailable: 0 };
  for (const c of validCalls) counts[c.status]++;
  return {
    mode: "live" as const,
    generatedAt: now.toISOString(),
    rulesVersion: DIRECTION_RULES_VERSION,
    assessment,
    launch,
    fixedMarketObservation: assessment.market.latest,
    marketTracking: {
      baseline: assessment.market.baseline,
      latest: assessment.market.latest,
      observationCount: store.marketObservations.length,
      eventComparisonMovementBps: assessment.market.eventComparisonMovementBps,
      historicalMovementSinceFirstObservationBps: assessment.market.historicalMovementSinceFirstObservationBps,
      noiseThresholdBps: assessment.market.noiseThresholdBps,
      note: "Fixed 1 SPCXc sell quotes across distinct verified blocks. First observation is never called a pre-event price; forward scores use a separate issuance quote.",
    },
    marketSeries: [...store.marketObservations].sort((a, b) => a.blockTimestampMs - b.blockTimestampMs).slice(-96).map((o) => ({ observedAt: o.observedAt, blockNumber: o.blockNumber, blockTimestampUtc: o.blockTimestampUtc, sell1UsdcRaw: o.sell1UsdcRaw, buy1UsdcRaw: o.buy1UsdcRaw })),
    eventHistory: [...store.operationalObservations].slice(-30).reverse(),
    calls: store.calls,
    validCalls,
    invalidLegacyCallCount: invalidCalls.length,
    outcomeCounts: counts,
    outcomeDenominator: validCalls.length,
    outcomeNote: "Only issuance-v2 calls are scored. Pending, hit, miss, flat and unavailable are distinct; unavailable means the minutes 60–65 quote window was missed.",
    recoveryWarning: loaded.recoveryWarning,
    accountabilityNote: "Every locked directional call is shown, including misses. Too few completed calls means no accuracy claim.",
  };
}

export function observeDirectionalSnapshot(now = new Date()) {
  return withDirectionLock(() => observeUncaught(now));
}

let sampler: NodeJS.Timeout | null = null;
let sampling = false;
export function startDirectionSampler(intervalMs = 45_000) {
  if (sampler) return { started: false, reason: "already running" };
  const tick = async () => {
    if (sampling) return;
    sampling = true;
    try { await observeDirectionalSnapshot(new Date()); } catch { /* sampler errors are isolated; next tick retries */ }
    finally { sampling = false; }
  };
  void tick();
  sampler = setInterval(tick, intervalMs);
  sampler.unref();
  return { started: true, intervalMs };
}
export function stopDirectionSampler() {
  if (sampler) clearInterval(sampler);
  sampler = null;
}

export function directionStoreForTests(): DirectionStore { return emptyStore(); }
