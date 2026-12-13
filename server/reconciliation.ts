import { reconcileOutcomes, type FlightObservation, type PredictionRecord } from "./outcomes.ts";
import { airlabsEnabled, fetchAirLabsSchedules, type NormalizedFlight } from "./providers.ts";
import { getOutcomes, getPredictions, recordAudit, recordOutcome } from "./database.ts";

/**
 * Bounded observation-to-prediction reconciliation (D6).
 *
 * AirLabs documents dep_actual only as an "actual departure time"; it does not
 * document whether that means gate departure or wheels-off. Therefore generic
 * dep_actual is never used to settle late15. Only an explicitly gate-named
 * field can settle, while provider cancellations are tracked separately.
 * Unknown or ambiguous outcomes stay pending rather than being scored.
 */
export interface ReconcileRunSummary {
  ok: boolean;
  reason?: string;
  candidates: number;
  providerCalls: number;
  observations: number;
  settled: number;
  cancelled: number;
  pending: number;
}

type ScheduleFetcher = typeof fetchAirLabsSchedules;

export function observationFromNormalizedFlight(f: NormalizedFlight, retrievedAt: string): FlightObservation | null {
  if (!f.flightNumber || !f.scheduled?.localDate || !f.scheduledDepISO) return null;
  const revision = `${(f.status ?? "unknown").toLowerCase()}|${f.actualGateDepISO ?? f.actualDepISO ?? f.estimatedDepISO ?? "no-actual"}`;
  const base = {
    id: `airlabs|${f.flightNumber}|${f.origin ?? "unknown"}|${f.scheduledDepISO}|${revision}`,
    operatingLeg: f.flightNumber,
    operatingCarrier: f.operator,
    origin: f.origin,
    destination: f.destination,
    serviceDate: f.scheduled.localDate,
    scheduledISO: f.scheduledDepISO,
    status: f.status,
    retrievedAt,
    providerSource: "airlabs-schedules",
  };
  const status = (f.status ?? "").toLowerCase();
  if (status === "cancelled" || status === "canceled") return { ...base, kind: "cancellation", status: "cancelled" };
  if (f.actualGateDepISO) return { ...base, kind: "gate_departure", gateDepartureISO: f.actualGateDepISO };
  if (f.estimatedDepISO) return { ...base, kind: "estimate" };
  // Keep a status row so matching/auditing can show that the flight was seen;
  // it still cannot settle without authoritative gate-departure semantics.
  return { ...base, kind: "status" };
}

export interface ReconciliationStorage {
  getPredictions(limit: number): Promise<Array<Record<string, unknown>>>;
  getOutcomes(limit: number): Promise<Record<string, Record<string, unknown>>>;
  saveOutcome(predictionKey: string, outcome: Record<string, unknown>): Promise<boolean>;
}

const defaultStorage: ReconciliationStorage = {
  getPredictions,
  getOutcomes,
  saveOutcome: recordOutcome,
};

export async function reconcileFlightOutcomesOnce(opts: {
  nowMs?: number;
  limit?: number;
  maxProviderCalls?: number;
  fetcher?: ScheduleFetcher;
  storage?: ReconciliationStorage;
  enabled?: boolean;
} = {}): Promise<ReconcileRunSummary> {
  const nowMs = opts.nowMs ?? Date.now();
  const limit = Math.max(1, Math.min(opts.limit ?? 200, 1000));
  const maxProviderCalls = Math.max(0, Math.min(opts.maxProviderCalls ?? 2, 10));
  const enabled = opts.enabled ?? airlabsEnabled();
  if (!enabled) {
    return { ok: false, reason: "airlabs_disabled_or_unauthorised", candidates: 0, providerCalls: 0, observations: 0, settled: 0, cancelled: 0, pending: 0 };
  }

  // One consistent population limit for predictions and outcomes — never
  // compare a 10,000-row prediction denominator to a 1,000-row outcome numerator.
  const storage = opts.storage ?? defaultStorage;
  const [predictions, outcomes] = await Promise.all([storage.getPredictions(limit), storage.getOutcomes(limit)]);
  const settledKeys = new Set(Object.keys(outcomes));
  const candidates = predictions
    .filter((p): p is PredictionRecord & Record<string, unknown> => typeof p.predictionKey === "string" && typeof p.flightNumber === "string")
    .filter((p) => !settledKeys.has(p.predictionKey))
    .filter((p) => {
      const sched = typeof p.scheduledISO === "string" ? Date.parse(p.scheduledISO) : NaN;
      // Reconcile from two hours before schedule (early cancellations) through
      // 36 hours after it. Older unresolved rows remain pending/auditable but
      // do not cause endless provider spending.
      return Number.isFinite(sched) && sched <= nowMs + 2 * 3600_000 && sched >= nowMs - 36 * 3600_000;
    })
    .slice(0, limit);

  if (!candidates.length) {
    return { ok: true, reason: "no_due_candidates", candidates: 0, providerCalls: 0, observations: 0, settled: 0, cancelled: 0, pending: 0 };
  }

  const groups = new Map<string, { origin: string; operator: string | null; count: number }>();
  for (const p of candidates) {
    const origin = typeof p.origin === "string" ? p.origin : null;
    if (!origin) continue;
    const operator = typeof p.operator === "string" ? p.operator : null;
    const key = `${origin}|${operator ?? ""}`;
    const cur = groups.get(key) ?? { origin, operator, count: 0 };
    cur.count++;
    groups.set(key, cur);
  }

  const fetcher = opts.fetcher ?? fetchAirLabsSchedules;
  const observations: FlightObservation[] = [];
  let providerCalls = 0;
  let providerFailure: string | null = null;
  for (const group of [...groups.values()].sort((a, b) => b.count - a.count).slice(0, maxProviderCalls)) {
    const result = await fetcher({ dep_iata: group.origin, ...(group.operator ? { airline_iata: group.operator } : {}) });
    providerCalls++;
    if (result.mode !== "live" && result.mode !== "synthetic-stub") {
      providerFailure = result.error ?? "provider_unavailable";
      continue;
    }
    const retrievedAt = new Date(nowMs).toISOString();
    for (const f of result.flights) {
      const obs = observationFromNormalizedFlight(f, retrievedAt);
      if (obs) observations.push(obs);
    }
  }

  const summary = await reconcileOutcomes(candidates, observations, settledKeys, async (key, outcome) => storage.saveOutcome(key, {
    ...outcome,
    reconciledAt: new Date(nowMs).toISOString(),
    source: "airlabs-schedules",
  }));
  const out = {
    ok: providerCalls > 0 && !providerFailure,
    reason: providerFailure ?? undefined,
    candidates: candidates.length,
    providerCalls,
    observations: observations.length,
    ...summary,
  };
  void recordAudit("flight_outcome_reconciliation", { ...out, at: new Date(nowMs).toISOString() }).catch(() => undefined);
  return out;
}

let loopStarted = false;
export function startOutcomeReconciliationLoop(intervalMs = 15 * 60 * 1000) {
  if (loopStarted) return;
  loopStarted = true;
  const timer = setInterval(() => {
    void reconcileFlightOutcomesOnce().catch(() => undefined);
  }, Math.max(60_000, intervalMs));
  timer.unref?.();
  // Do not fire immediately at process start; scheduled predictions need time
  // to exist, and this avoids surprise provider spend in a crash-loop.
}
