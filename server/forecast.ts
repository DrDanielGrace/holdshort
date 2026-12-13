import { riskFor } from "./bts.ts";
import { hhmmOnDate, type ParsedTimestamp } from "./time.ts";

/**
 * Forecast integrity (D2). A prediction is resolved from a trusted scheduled
 * record (operating leg + service date + scheduled instant), uses the
 * flight's OWN scheduled local 4-hour bucket, and is only storable when it
 * is a live, future, history-backed flight. Fixtures and already-departed
 * flights are display-only and are never scored as fresh predictions.
 * The flight card, the AI briefing facts, and the stored prediction all
 * derive from this single resolver so they cannot disagree.
 */
export const FORECAST_MODEL_VERSION = "bts-sep2026-time-bucket-v1";

export interface FlightLike {
  flightNumber: string;
  operator: string | null;
  origin: string | null;
  destination: string | null;
  scheduled: ParsedTimestamp | null;
  source: "live" | "sample";
  status?: string | null;
  actualGateISO?: string | null;
  actualDepISO?: string | null;
}

export interface FlightForecast {
  flightNumber: string;
  origin: string | null;
  destination: string | null;
  serviceDate: string | null; // origin-local service date
  scheduledLocalHHMM: string | null;
  scheduledUTC: string | null;
  bucket: number | null;
  probabilityLate15: number | null; // P(depart ≥15m late | operated), Sep-2026 historical
  modelVersion: string;
  predictionKey: string | null; // flight | origin | serviceDate | scheduledInstant | model | declared 15-minute forecast horizon bucket
  storable: boolean;
  refusalReason: string | null;
  forecastHorizonMs: number | null;
}

export function resolveFlightForecast(flight: FlightLike, nowMs: number = Date.now()): FlightForecast {
  const base = {
    flightNumber: flight.flightNumber,
    origin: flight.origin,
    destination: flight.destination,
    serviceDate: flight.scheduled?.localDate ?? null,
    scheduledLocalHHMM: flight.scheduled?.localHHMM ?? null,
    scheduledUTC: flight.scheduled?.utcISO ?? null,
    bucket: flight.scheduled?.bucket ?? null,
    probabilityLate15: null as number | null,
    modelVersion: FORECAST_MODEL_VERSION,
    predictionKey: null as string | null,
    storable: false,
    refusalReason: null as string | null,
    forecastHorizonMs: flight.scheduled ? flight.scheduled.epochMs - nowMs : null,
  };

  if (!flight.scheduled || !flight.origin) {
    return { ...base, refusalReason: "missing_schedule" };
  }
  const risk = riskFor(flight.operator ?? "", flight.origin, flight.scheduled.hhmm);
  const probability = risk.available ? risk.probability : null;
  // Declare the forecast horizon in the immutable key. It is quantised to
  // 15 minutes so repeated views inside the same issuance window deduplicate,
  // while a materially later forecast cannot masquerade as the same prediction.
  const horizon15m = Math.max(0, Math.ceil((flight.scheduled.epochMs - nowMs) / 900_000));
  const predictionKey = `${flight.flightNumber}|${flight.origin}|${flight.scheduled.localDate}|${flight.scheduled.utcISO}|${FORECAST_MODEL_VERSION}|horizon15m:${horizon15m}`;

  if (probability === null) return { ...base, probabilityLate15: null, predictionKey, refusalReason: "no_history_group" };
  const status = (flight.status ?? "").toLowerCase();
  if (status === "cancelled" || status === "canceled") {
    return { ...base, probabilityLate15: probability, predictionKey, refusalReason: "known_cancellation_not_new_prediction" };
  }
  if (flight.actualGateISO || flight.actualDepISO || ["departed", "enroute", "en-route", "arrived", "landed"].includes(status)) {
    return { ...base, probabilityLate15: probability, predictionKey, refusalReason: "known_departure_or_outcome_not_new_prediction" };
  }
  if (flight.source === "sample") {
    return { ...base, probabilityLate15: probability, predictionKey, refusalReason: "fixture_do_not_score" };
  }
  if (flight.scheduled.epochMs <= nowMs) {
    return { ...base, probabilityLate15: probability, predictionKey, refusalReason: "already_departed" };
  }
  return { ...base, probabilityLate15: probability, predictionKey, storable: true, refusalReason: null };
}

/** Adapt a labelled sample fixture (date + HHMM + zone) to a FlightLike. */
export function sampleFlightLike(
  f: { flightNumber: string; operator: string; origin: string; destination: string; scheduledDepHHMM: string },
  serviceDateYYYYMMDD: string,
  timeZone: string,
): FlightLike {
  return {
    flightNumber: f.flightNumber,
    operator: f.operator,
    origin: f.origin,
    destination: f.destination,
    scheduled: hhmmOnDate(f.scheduledDepHHMM, serviceDateYYYYMMDD, timeZone),
    source: "sample",
  };
}
