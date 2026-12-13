/**
 * Outcome settlement (D6). A prediction settles ONLY on an authoritative
 * gate-departure observation for the same operating leg + service date.
 * Takeoff times and estimates never qualify; cancellations are tracked
 * separately; everything else stays pending/unscored. Duplicated updates
 * are deduplicated by observation id.
 */
export interface PredictionRecord {
  predictionKey: string;
  flightNumber: string;
  origin?: string | null;
  serviceDate?: string | null;
  scheduledISO?: string | null;
  probabilityLate15?: number | null;
  modelVersion?: string;
  [k: string]: unknown;
}

export interface FlightObservation {
  id: string;
  operatingLeg: string;
  operatingCarrier?: string | null;
  origin?: string | null;
  destination?: string | null;
  serviceDate: string;
  scheduledISO?: string | null; // schedule version this observation belongs to
  kind: "gate_departure" | "takeoff" | "estimate" | "cancellation" | "status";
  gateDepartureISO?: string | null;
  status?: string | null;
  retrievedAt?: string | null;
  providerSource?: string | null;
}

export type Settlement =
  | { status: "settled"; late15: boolean; gateDepartureISO: string; predictionKey: string }
  | { status: "cancelled"; predictionKey: string }
  | { status: "pending"; predictionKey: string };

export function settlePrediction(prediction: PredictionRecord, observations: FlightObservation[]): Settlement {
  const seen = new Set<string>();
  const matching: FlightObservation[] = [];
  for (const o of observations) {
    if (seen.has(o.id)) continue;
    seen.add(o.id);
    // Settlement identity is exact: operating leg, carrier, airports,
    // origin-local service date, and the immutable schedule version. Missing
    // identity metadata means the observation cannot prove this prediction.
    if (o.operatingLeg !== prediction.flightNumber || o.serviceDate !== prediction.serviceDate) continue;
    if (prediction.operator && o.operatingCarrier !== prediction.operator) continue;
    if (prediction.origin && o.origin !== prediction.origin) continue;
    if (prediction.destination && o.destination !== prediction.destination) continue;
    if (prediction.scheduledISO && o.scheduledISO !== prediction.scheduledISO) continue;
    matching.push(o);
  }
  if (matching.some((o) => o.kind === "cancellation" || (o.status ?? "").toLowerCase() === "cancelled")) {
    return { status: "cancelled", predictionKey: prediction.predictionKey };
  }
  const gate = matching.find((o) => o.kind === "gate_departure" && o.gateDepartureISO);
  if (gate && prediction.scheduledISO) {
    const gateMs = Date.parse(gate.gateDepartureISO as string);
    const schedMs = Date.parse(prediction.scheduledISO);
    if (Number.isFinite(gateMs) && Number.isFinite(schedMs)) {
      return { status: "settled", late15: gateMs >= schedMs + 15 * 60 * 1000, gateDepartureISO: gate.gateDepartureISO as string, predictionKey: prediction.predictionKey };
    }
  }
  return { status: "pending", predictionKey: prediction.predictionKey };
}

export async function reconcileOutcomes(
  predictions: PredictionRecord[],
  observations: FlightObservation[],
  alreadySettledKeys: Set<string>,
  save: (predictionKey: string, outcome: Record<string, unknown>) => Promise<boolean>,
): Promise<{ settled: number; cancelled: number; pending: number }> {
  let settled = 0, cancelled = 0, pending = 0;
  for (const p of predictions) {
    if (alreadySettledKeys.has(p.predictionKey)) continue;
    const s = settlePrediction(p, observations);
    if (s.status === "settled") {
      if (await save(p.predictionKey, { status: "settled", late15: s.late15, gateDepartureISO: s.gateDepartureISO })) settled++;
      else pending++; // not counted as successful unless the durable save succeeded
    } else if (s.status === "cancelled") {
      if (await save(p.predictionKey, { status: "cancelled" })) cancelled++;
      else pending++;
    } else pending++;
  }
  return { settled, cancelled, pending };
}
