import { describe, expect, it } from "vitest";
import { parseProviderTimestamp, hhmmOnDate } from "../server/time.ts";
import { resolveFlightForecast, sampleFlightLike } from "../server/forecast.ts";
import { settlePrediction, reconcileOutcomes, type FlightObservation } from "../server/outcomes.ts";
import { normalizeAirLabsFlight } from "../server/providers.ts";

const CHI = "America/Chicago";

describe("D1 timestamp normaliser", () => {
  it("parses AirLabs naive dep_time as origin-local: 2026-09-12 08:05 DFW → 13:05 UTC, bucket 2", () => {
    const p = parseProviderTimestamp("2026-09-12 08:05", { timeZone: CHI });
    expect(p).not.toBeNull();
    expect(p!.utcISO).toBe("2026-09-12T13:05:00.000Z"); // CDT (UTC-5) in September
    expect(p!.hhmm).toBe("0805");
    expect(p!.localDate).toBe("2026-09-12");
    expect(p!.bucket).toBe(2); // 08–12 window
    expect(p!.interpretation).toBe(`origin-local:${CHI}`);
  });

  it("handles winter CST offset correctly", () => {
    const p = parseProviderTimestamp("2026-01-12 08:05", { timeZone: CHI });
    expect(p!.utcISO).toBe("2026-01-12T14:05:00.000Z"); // CST (UTC-6)
  });

  it("prefers unix seconds and explicit-zone instants", () => {
    const unix = parseProviderTimestamp(1797069180, { timeZone: CHI });
    expect(unix!.epochMs).toBe(1797069180000);
    const explicit = parseProviderTimestamp("2026-09-12T08:05:00-05:00", { timeZone: CHI });
    expect(explicit!.utcISO).toBe("2026-09-12T13:05:00.000Z");
    expect(explicit!.interpretation).toBe("explicit-zone");
  });

  it("never guesses: naive without zone, bare HHMM, invalid dates all unknown", () => {
    expect(parseProviderTimestamp("2026-09-12 08:05")).toBeNull();
    expect(parseProviderTimestamp("0805", { timeZone: CHI })).toBeNull();
    expect(parseProviderTimestamp("2026-02-30 08:05", { timeZone: CHI })).toBeNull();
    expect(parseProviderTimestamp("not-a-date", { timeZone: CHI })).toBeNull();
    expect(parseProviderTimestamp(null, { timeZone: CHI })).toBeNull();
  });

  it("DST fold is ambiguous and spring gap does not exist → unknown", () => {
    expect(parseProviderTimestamp("2026-11-01 01:30", { timeZone: CHI })).toBeNull(); // fall-back fold
    expect(parseProviderTimestamp("2026-03-08 02:30", { timeZone: CHI })).toBeNull(); // spring gap
    const afterFold = parseProviderTimestamp("2026-11-01 02:30", { timeZone: CHI });
    expect(afterFold).not.toBeNull();
    expect(afterFold!.utcISO).toBe("2026-11-01T08:30:00.000Z"); // CST after fall-back
  });

  it("midnight boundary and hhmmOnDate", () => {
    const p = hhmmOnDate("0015", "2026-09-13", CHI);
    expect(p!.hhmm).toBe("0015");
    expect(p!.bucket).toBe(0);
    expect(hhmmOnDate("2355", "2026-09-12", CHI)!.bucket).toBe(5);
  });

  it("AirLabs normalisation uses origin zone (never server zone, never truncated digits)", () => {
    const n = normalizeAirLabsFlight({ flight_iata: "AA1234", airline_iata: "AA", dep_iata: "DFW", arr_iata: "ORD", dep_time: "2026-09-12 08:05", status: "scheduled" });
    expect(n!.scheduled?.utcISO).toBe("2026-09-12T13:05:00.000Z");
    expect(n!.scheduled?.hhmm).toBe("0805");
    const noTime = normalizeAirLabsFlight({ flight_iata: "AA567", airline_iata: "AA", dep_iata: "DFW", arr_iata: "LAX", status: "scheduled" });
    expect(noTime!.scheduled).toBeNull(); // never invents 08:00
  });
});

describe("D2 forecast integrity", () => {
  const scheduled = parseProviderTimestamp("2026-12-12 18:00", { timeZone: CHI })!;
  const morningNow = parseProviderTimestamp("2026-12-12 08:00", { timeZone: CHI })!.epochMs;

  it("morning request for an evening flight forecasts the 16–20 bucket and is storable", () => {
    const f = resolveFlightForecast(
      { flightNumber: "AA999", operator: "AA", origin: "DFW", destination: "MIA", scheduled, source: "live" },
      morningNow,
    );
    expect(f.bucket).toBe(4);
    expect(f.probabilityLate15).toBeCloseTo(0.4144, 3);
    expect(f.storable).toBe(true);
    expect(f.predictionKey).toContain("AA999|DFW|2026-12-12");
    expect(f.predictionKey).toContain("bts-sep2026-time-bucket-v1");
    expect(f.predictionKey).toMatch(/horizon15m:\d+$/);
    expect(f.forecastHorizonMs).toBeGreaterThan(0);
  });

  it("fixtures are display-only and already-departed flights are never scored fresh", () => {
    const sample = resolveFlightForecast(sampleFlightLike({ flightNumber: "AA1234", operator: "AA", origin: "DFW", destination: "ORD", scheduledDepHHMM: "0805" }, "2026-12-12", CHI), morningNow);
    expect(sample.storable).toBe(false);
    expect(sample.refusalReason).toBe("fixture_do_not_score");
    expect(sample.bucket).toBe(2);
    const departed = resolveFlightForecast(
      { flightNumber: "AA111", operator: "AA", origin: "DFW", destination: "ORD", scheduled: parseProviderTimestamp("2026-12-12 07:00", { timeZone: CHI }), source: "live" },
      morningNow,
    );
    expect(departed.storable).toBe(false);
    expect(departed.refusalReason).toBe("already_departed");
  });

  it("missing schedule stays unknown", () => {
    const f = resolveFlightForecast({ flightNumber: "XX1", operator: "XX", origin: "DFW", destination: "ORD", scheduled: null, source: "live" }, morningNow);
    expect(f.storable).toBe(false);
    expect(f.refusalReason).toBe("missing_schedule");
    expect(f.probabilityLate15).toBeNull();
  });
});

describe("D6 outcome settlement", () => {
  const pred = {
    predictionKey: "AA1234|DFW|2026-12-12|2026-12-12T14:05:00.000Z",
    flightNumber: "AA1234", origin: "DFW", serviceDate: "2026-12-12",
    scheduledISO: "2026-12-12T14:05:00.000Z", probabilityLate15: 0.2, modelVersion: "bts-sep2026-time-bucket-v1",
  };
  const gate = (over: Partial<FlightObservation> = {}): FlightObservation => ({
    id: "o1", operatingLeg: "AA1234", operatingCarrier: "AA", origin: "DFW", destination: "ORD", serviceDate: "2026-12-12", scheduledISO: "2026-12-12T14:05:00.000Z", kind: "gate_departure", gateDepartureISO: "2026-12-12T14:26:00.000Z", ...over,
  });

  it("settles late15 only from an authoritative gate departure", () => {
    const s = settlePrediction(pred, [gate()]);
    expect(s.status).toBe("settled");
    expect(s.status === "settled" && s.late15).toBe(true); // 14:26 vs 14:05 → 21 min
    const onTime = settlePrediction(pred, [gate({ gateDepartureISO: "2026-12-12T14:10:00.000Z" })]);
    expect(onTime.status === "settled" && onTime.late15).toBe(false);
  });

  it("takeoff and estimates never settle; wrong day stays pending", () => {
    expect(settlePrediction(pred, [gate({ kind: "takeoff", id: "t1" })]).status).toBe("pending");
    expect(settlePrediction(pred, [gate({ kind: "estimate", id: "e1" })]).status).toBe("pending");
    expect(settlePrediction(pred, [gate({ serviceDate: "2026-12-13" })]).status).toBe("pending");
    expect(settlePrediction(pred, []).status).toBe("pending");
  });

  it("cancellations tracked separately; duplicate updates deduplicated", async () => {
    expect(settlePrediction(pred, [gate({ kind: "cancellation", status: "cancelled", id: "c1" })]).status).toBe("cancelled");
    const saved: string[] = [];
    const summary = await reconcileOutcomes(
      [pred],
      [gate(), gate()], // duplicate observation id
      new Set(),
      async (key) => { saved.push(key); return true; },
    );
    expect(summary.settled).toBe(1);
    expect(saved).toHaveLength(1);
  });
});

describe("D6 production reconciliation pipeline (isolated provider fixtures)", () => {
  it("settles only explicit gate departures, keeps generic dep_actual pending, and tracks cancellation", async () => {
    const { reconcileFlightOutcomesOnce } = await import("../server/reconciliation.ts");
    const { normalizeAirLabsFlight } = await import("../server/providers.ts");
    const baseRow = {
      airline_iata: "AA", flight_iata: "AA1234", dep_iata: "DFW", arr_iata: "ORD",
      dep_time: "2026-12-12 08:05", dep_time_utc: "2026-12-12T14:05:00Z",
    };
    const scheduledISO = "2026-12-12T14:05:00.000Z";
    const mkPred = (key: string, flightNumber: string) => ({
      predictionKey: key, flightNumber, operator: "AA", origin: "DFW", destination: "ORD",
      serviceDate: "2026-12-12", scheduledISO,
    });
    const predictions = [mkPred("gate", "AA1234"), mkPred("generic-actual", "AA1235"), mkPred("cancelled", "AA1236"), mkPred("wrong-schedule", "AA1234")];
    predictions[3].scheduledISO = "2026-12-12T15:05:00.000Z";
    const flights = [
      normalizeAirLabsFlight({ ...baseRow, gate_departure_time: "2026-12-12 08:26" }),
      normalizeAirLabsFlight({ ...baseRow, flight_iata: "AA1235", dep_actual: "2026-12-12 08:26" }),
      normalizeAirLabsFlight({ ...baseRow, flight_iata: "AA1236", status: "cancelled" }),
    ].filter(Boolean);
    const saved = new Map<string, Record<string, unknown>>();
    const fetcher = (async () => ({ mode: "live", error: null, fieldsPresent: [], status: 200, data: [], flights, coverage: { partial: false, quota: {} } })) as any;
    const storage = {
      getPredictions: async () => predictions,
      getOutcomes: async () => ({}),
      saveOutcome: async (key: string, outcome: Record<string, unknown>) => { if (saved.has(key)) return false; saved.set(key, outcome); return true; },
    };
    const summary = await reconcileFlightOutcomesOnce({ enabled: true, fetcher, storage, nowMs: Date.parse("2026-12-12T15:00:00.000Z") });
    expect(summary.providerCalls).toBe(1);
    expect(saved.get("gate")).toMatchObject({ status: "settled", late15: true });
    expect(saved.get("cancelled")).toMatchObject({ status: "cancelled" });
    expect(saved.has("wrong-schedule")).toBe(false);
    expect(summary.settled + summary.cancelled).toBe(2);

    const genericOnly = [normalizeAirLabsFlight({ ...baseRow, dep_actual: "2026-12-12 08:26" })].filter(Boolean);
    const saved2 = new Map<string, Record<string, unknown>>();
    const summary2 = await reconcileFlightOutcomesOnce({
      enabled: true,
      fetcher: (async () => ({ mode: "live", error: null, fieldsPresent: [], status: 200, data: [], flights: genericOnly, coverage: { partial: false, quota: {} } })) as any,
      storage: { ...storage, saveOutcome: async (key: string, outcome: Record<string, unknown>) => { saved2.set(key, outcome); return true; } },
      nowMs: Date.parse("2026-12-12T15:00:00.000Z"),
    });
    expect(summary2.settled).toBe(0);
    expect(saved2.size).toBe(0); // dep_actual is not documented as gate departure
  });

  it("uses provider Unix/UTC schedule fields before airport-local wall time", async () => {
    const { normalizeAirLabsFlight } = await import("../server/providers.ts");
    const unix = Math.floor(Date.parse("2026-12-12T20:05:00.000Z") / 1000);
    const n = normalizeAirLabsFlight({ airline_iata: "AA", flight_iata: "AA1", dep_iata: "DFW", arr_iata: "ORD", dep_time: "2026-12-12 08:05", dep_time_ts: unix });
    expect(n!.scheduled!.utcISO).toBe("2026-12-12T20:05:00.000Z");
    expect(n!.scheduled!.interpretation).toBe("unix");
  });

  it("a failed durable save is not counted as a successful settlement", async () => {
    const pred = { predictionKey: "p", flightNumber: "AA100", serviceDate: "2026-12-12", scheduledISO: "2026-12-12T15:00:00.000Z" };
    const obs = [{ id: "o", operatingLeg: "AA100", serviceDate: "2026-12-12", scheduledISO: "2026-12-12T15:00:00.000Z", kind: "gate_departure" as const, gateDepartureISO: "2026-12-12T15:20:00.000Z" }];
    const summary = await reconcileOutcomes([pred], obs, new Set(), async () => false);
    expect(summary).toEqual({ settled: 0, cancelled: 0, pending: 1 });
  });
});

describe("D2 known outcomes and stable selection identity", () => {
  it("refuses cancelled or already-departed provider rows even when schedule time is still future", () => {
    const future = parseProviderTimestamp("2026-12-12 18:00", { timeZone: CHI })!;
    const now = parseProviderTimestamp("2026-12-12 08:00", { timeZone: CHI })!.epochMs;
    const base = { flightNumber: "AA999", operator: "AA", origin: "DFW", destination: "MIA", scheduled: future, source: "live" as const };
    expect(resolveFlightForecast({ ...base, status: "cancelled" }, now).refusalReason).toBe("known_cancellation_not_new_prediction");
    expect(resolveFlightForecast({ ...base, status: "departed" }, now).refusalReason).toBe("known_departure_or_outcome_not_new_prediction");
    expect(resolveFlightForecast({ ...base, actualDepISO: "2026-12-12T13:00:00.000Z" }, now).refusalReason).toBe("known_departure_or_outcome_not_new_prediction");
  });

  it("flight identity includes route, schedule version and mode rather than bare number", async () => {
    const { flightIdentityKey } = await import("../src/lib/flightIdentity.ts");
    const a = flightIdentityKey({ flightNumber: "AA100", origin: "DFW", destination: "ORD", scheduledISO: "2026-12-12T14:00:00.000Z", source: "live" });
    const rescheduled = flightIdentityKey({ flightNumber: "AA100", origin: "DFW", destination: "ORD", scheduledISO: "2026-12-12T15:00:00.000Z", source: "live" });
    const sample = flightIdentityKey({ flightNumber: "AA100", origin: "DFW", destination: "ORD", scheduledISO: "2026-12-12T14:00:00.000Z", source: "sample" });
    expect(a).not.toBe(rescheduled);
    expect(a).not.toBe(sample);
    expect(a).toContain("AA100|DFW|ORD|2026-12-12T14:00:00.000Z|live");
  });
});
