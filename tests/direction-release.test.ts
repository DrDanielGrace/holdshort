import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

process.env.HOLDSHORT_DATA_DIR = mkdtempSync(join(tmpdir(), "holdshort-direction-test-"));

const quoteMock = vi.fn();
const launchMock = vi.fn();
vi.mock("../server/baseMarket.ts", async () => {
  const actual = await vi.importActual<any>("../server/baseMarket.ts");
  return { ...actual, getSpcxcQuote: (...args: any[]) => quoteMock(...args) };
});
vi.mock("../server/launchWatch.ts", () => ({ spacexLaunchWatch: (...args: any[]) => launchMock(...args) }));

let direction: typeof import("../server/direction.ts");
const t0 = Date.parse("2026-03-01T12:00:00.000Z");
const minute = (n: number) => new Date(t0 + n * 60_000).toISOString();
function setMinute(n: number) { vi.setSystemTime(t0 + n * 60_000); }
function quoteAt(price: number, minuteNo: number) {
  const sell = Math.round(price * 1_000_000);
  const buy = Math.round(price * 1_000_000 * 1.0005);
  return {
    ok: true,
    chainId: 8453,
    asset: { symbol: "SPCXc", decimals: 8 },
    block: { number: String(1000 + minuteNo), hash: `0x${String(1000 + minuteNo).padStart(64, "0")}`, timestampUtc: minute(minuteNo) },
    quote: { tokenIn: "1", tokenInRaw: "100000000", usdcOutRaw: String(sell), buy: { usdcCostRaw: String(buy) } },
    expiresAt: new Date(t0 + minuteNo * 60_000 + 30_000).toISOString(),
  };
}
function launchAt(id: string, statusId: number, status: string, minuteNo: number, scheduledMinute = 180) {
  return {
    mode: "live",
    comparisonStatus: "unchanged",
    summary: `${status} observation`,
    current: {
      launchId: id,
      missionId: `m-${id}`,
      name: `Falcon 9 test ${id}`,
      status,
      statusId,
      scheduledUtc: minute(scheduledMinute),
      upstreamUpdatedAt: minute(minuteNo),
      eventTime: minute(minuteNo),
      eventTimeSource: "controlled test",
    },
    source: { name: "Launch Library 2.3.0", url: "https://ll.example", providerFilter: "lsp 121", retrievedAt: minute(minuteNo) },
  };
}

beforeAll(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  direction = await import("../server/direction.ts");
  quoteMock.mockImplementation(async (_amount: string) => quoteAt(100, 0));
});
afterAll(() => vi.useRealTimers());

describe("directional release regressions", () => {
  it("does not turn a seven-hour TBD schedule move or later success into a persistent directional warning", async () => {
    const id = "schedule-noise-test";
    setMinute(0); launchMock.mockResolvedValue(launchAt(id, 2, "To Be Determined", 0, 180)); quoteMock.mockImplementation(async () => quoteAt(100, 0));
    await direction.observeDirectionalSnapshot();
    setMinute(1); launchMock.mockResolvedValue(launchAt(id, 2, "To Be Determined", 1, 600)); quoteMock.mockImplementation(async () => quoteAt(95, 1));
    await direction.observeDirectionalSnapshot();
    setMinute(10); quoteMock.mockImplementation(async () => quoteAt(90, 10));
    const noise = await direction.observeDirectionalSnapshot();
    expect(noise.assessment.signal).not.toMatch(/Bullish|Bearish/);
    expect(noise.calls.every((c: any) => c.event?.launchId !== id)).toBe(true);
    setMinute(11); launchMock.mockResolvedValue(launchAt(id, 3, "Launch Successful", 11, 600));
    const success = await direction.observeDirectionalSnapshot();
    expect(success.assessment.signal).not.toMatch(/Bullish|Bearish/);
    expect(success.calls.every((c: any) => c.event?.launchId !== id)).toBe(true);
  });

  it("supersedes an active failure warning when the same mission later reports success", async () => {
    const id = "success-supersession-test";
    setMinute(140); launchMock.mockResolvedValue(launchAt(id, 1, "Go for Launch", 140)); quoteMock.mockImplementation(async () => quoteAt(100, 140));
    await direction.observeDirectionalSnapshot();
    setMinute(141); launchMock.mockResolvedValue(launchAt(id, 4, "Launch Failure", 141)); quoteMock.mockImplementation(async () => quoteAt(95, 141));
    await direction.observeDirectionalSnapshot();
    setMinute(146); quoteMock.mockImplementation(async () => quoteAt(90, 146));
    const bearish = await direction.observeDirectionalSnapshot();
    expect(bearish.assessment.signal).toBe("Bearish watch");
    expect(bearish.calls.some((c: any) => c.eventLaunchId === id && c.status === "pending")).toBe(true);
    setMinute(147); launchMock.mockResolvedValue(launchAt(id, 3, "Launch Successful", 147)); quoteMock.mockImplementation(async () => quoteAt(91, 147));
    const resolved = await direction.observeDirectionalSnapshot();
    expect(resolved.assessment.signal).not.toMatch(/Bearish|Bullish/);
    expect(resolved.assessment.operational.resolvedEventIds.length).toBeGreaterThan(0);
    expect(resolved.calls.some((c: any) => c.eventLaunchId === id)).toBe(true); // history is preserved, not silently erased
  });

  it("scores a bearish call only from its frozen issuance quote, not older event comparison history", async () => {
    const id = "issuance-scoring-test";
    setMinute(160); launchMock.mockResolvedValue(launchAt(id, 1, "Go for Launch", 160)); quoteMock.mockImplementation(async () => quoteAt(100, 160));
    await direction.observeDirectionalSnapshot();
    setMinute(161); launchMock.mockResolvedValue(launchAt(id, 4, "Launch Failure", 161)); quoteMock.mockImplementation(async () => quoteAt(95, 161));
    await direction.observeDirectionalSnapshot();
    setMinute(170); quoteMock.mockImplementation(async () => quoteAt(90, 170));
    const issued = await direction.observeDirectionalSnapshot();
    const call = issued.calls.find((c: any) => c.eventLaunchId === id && c.status === "pending");
    expect(call).toBeTruthy();
    expect(call.direction).toBe("bearish");
    expect(call.issuanceSell1UsdcRaw).toBe("90000000");
    // First eligible outcome observation arrives exactly at minute 60 after issuance.
    setMinute(230); quoteMock.mockImplementation(async () => quoteAt(94, 230));
    await direction.observeDirectionalSnapshot();
    // A later read outside the window must not replace the earlier eligible outcome.
    setMinute(241); quoteMock.mockImplementation(async () => quoteAt(80, 241));
    const later = await direction.observeDirectionalSnapshot();
    const scored = later.calls.find((c: any) => c.id === call.id);
    expect(scored.status).toBe("miss");
    expect(scored.evaluation.observationId).toBe("m1-1230-0000000000");
    expect(scored.evaluation.movementFromIssuanceBps).toBeGreaterThan(0); // price rose 90 → 94 after a bearish call
    expect(scored.eventBaselineSell1UsdcRaw).toBe("100000000");
    expect(scored.rulesVersion).toBe("direction-v2-issuance-scored");
  });

  it("ignores future-dated observations for assessment and outcome evaluation", () => {
    const now = new Date("2026-01-01T01:06:00Z");
    const futureObs = {
      id: "future", asset: "SPCXc", observedAt: "2026-01-01T02:00:00Z", blockNumber: "99", blockHash: "0x99", blockTimestampUtc: "2026-01-01T02:00:00Z", blockTimestampMs: Date.parse("2026-01-01T02:00:00Z"), sell1UsdcRaw: "80000000", buy1UsdcRaw: "80040000", gapUsdcRaw: "40000", gapBps: 5,
    } as any;
    const assessed = direction.assessDirection({ version: 2, operationalObservations: [], marketObservations: [futureObs], calls: [] }, now);
    expect(assessed.signal).toBe("Insufficient evidence");
    const evaluated = direction.evaluateCalls({ version: 2, operationalObservations: [], marketObservations: [futureObs], calls: [{
      callId: "future-test", asset: "SPCXc", rulesVersion: "direction-v2-issuance-scored", scoreVersion: "issuance-v2", direction: "bearish", eventRevision: "r", eventLaunchId: "l", evidenceDigest: "d", issuedAt: "2026-01-01T00:00:00Z", horizonAt: "2026-01-01T01:00:00Z", evaluateUntil: "2026-01-01T01:05:00Z", eventBaselineObservationId: null, eventBaselineSell1UsdcRaw: null, eventBaselineBlock: null, eventBaselineBlockHash: null, eventBaselineKind: "unavailable", issuanceObservationId: "i", issuanceSell1UsdcRaw: "90000000", issuanceBlock: "0", issuanceBlockHash: "0x0", neutralBandBps: 35, status: "pending", evaluation: null,
    } as any] }, now);
    expect(evaluated.calls[0].status).toBe("unavailable");
    expect(evaluated.calls[0].evaluation?.reason).toMatch(/No verified equal-size quote/);
  });

  it("uses the exact neutral band boundary and handles bullish reversals", async () => {
    const id = "boundary-test";
    setMinute(260); launchMock.mockResolvedValue(launchAt(id, 1, "Go for Launch", 260)); quoteMock.mockImplementation(async () => quoteAt(100, 260));
    await direction.observeDirectionalSnapshot();
    setMinute(261); launchMock.mockResolvedValue(launchAt(id, 4, "Launch Failure", 261)); quoteMock.mockImplementation(async () => quoteAt(95, 261));
    await direction.observeDirectionalSnapshot();
    setMinute(266); quoteMock.mockImplementation(async () => quoteAt(90, 266));
    const issued = await direction.observeDirectionalSnapshot();
    const call = issued.calls.find((c: any) => c.eventLaunchId === id && c.status === "pending");
    expect(call.direction).toBe("bearish");
    const scoreControlled = (sellRaw: string, directionName: "bullish" | "bearish") => direction.evaluateCalls({
      version: 2,
      operationalObservations: [],
      marketObservations: [{
        id: "outcome-test", asset: "SPCXc", observedAt: "2026-01-01T01:01:00Z", blockNumber: "1", blockHash: "0x1", blockTimestampUtc: "2026-01-01T01:01:00Z", blockTimestampMs: Date.parse("2026-01-01T01:01:00Z"), sell1UsdcRaw: sellRaw, buy1UsdcRaw: sellRaw, gapUsdcRaw: "0", gapBps: 0,
      } as any],
      calls: [{
        callId: "controlled", asset: "SPCXc", rulesVersion: "direction-v2-issuance-scored", scoreVersion: "issuance-v2", direction: directionName, eventRevision: "r", eventLaunchId: "l", evidenceDigest: "d", issuedAt: "2026-01-01T00:00:00Z", horizonAt: "2026-01-01T01:00:00Z", evaluateUntil: "2026-01-01T01:05:00Z", eventBaselineObservationId: null, eventBaselineSell1UsdcRaw: null, eventBaselineBlock: null, eventBaselineBlockHash: null, eventBaselineKind: "unavailable", issuanceObservationId: "i", issuanceSell1UsdcRaw: "90000000", issuanceBlock: "0", issuanceBlockHash: "0x0", neutralBandBps: 35, status: "pending", evaluation: null,
      } as any],
    }, new Date("2026-01-01T01:06:00Z")).calls[0];
    expect(scoreControlled("89968500", "bearish").status).toBe("flat"); // exactly 35 bps below 90m is neutral
    expect(scoreControlled("94000000", "bearish").status).toBe("miss");
    expect(scoreControlled("90315000", "bullish").status).toBe("flat");
  });

  it("does not import pre-observation market history when the event time is unreliable", () => {
    const obs = (id: string, minuteNo: number, price: number) => ({
      id, asset: "SPCXc", observedAt: minute(minuteNo), blockNumber: String(2000 + minuteNo), blockHash: `0x${id}`, blockTimestampUtc: minute(minuteNo), blockTimestampMs: t0 + minuteNo * 60_000,
      sell1UsdcRaw: String(Math.round(price * 1_000_000)), buy1UsdcRaw: String(Math.round(price * 1_000_500)), gapUsdcRaw: String(Math.round(price * 500)), gapBps: 5,
    }) as any;
    const op = {
      id: "unreliable-event", observedAt: minute(5), launchId: "unreliable-launch", missionId: "m-unreliable", revision: "r1", previousRevision: null,
      name: "Unreliable timing launch", status: "Launch Failure", statusId: 4, scheduledUtc: minute(5), upstreamUpdatedAt: minute(5), eventTime: null, eventTimeReliable: false,
      changeKind: "status-change", summary: "controlled failure without reliable event time", sourceUrl: "https://example.invalid",
    } as any;
    const assessed = direction.assessDirection({ version: 2, operationalObservations: [op], marketObservations: [obs("old-global", 0, 100), obs("first-tracking", 5, 95), obs("later-tracking", 10, 96)], calls: [] }, new Date(t0 + 10 * 60_000));
    expect(assessed.market.baseline?.id).toBe("first-tracking");
    expect(assessed.market.baselineKind).toBe("first-observation");
    expect(assessed.signal).not.toBe("Bearish watch");
  });

  it("keeps fresh routine launch and market evidence available without inventing direction", () => {
    const market = {
      id: "routine-market", asset: "SPCXc", observedAt: minute(20), blockNumber: "2020", blockHash: "0x2020", blockTimestampUtc: minute(20), blockTimestampMs: t0 + 20 * 60_000,
      sell1UsdcRaw: "100000000", buy1UsdcRaw: "100050000", gapUsdcRaw: "50000", gapBps: 5,
    } as any;
    const op = {
      id: "fresh-routine-op", observedAt: minute(19), launchId: "routine-launch", missionId: "m-routine", revision: "r1", previousRevision: null,
      name: "Routine launch", status: "Go for Launch", statusId: 1, scheduledUtc: minute(180), upstreamUpdatedAt: minute(19), eventTime: null, eventTimeReliable: false,
      changeKind: "first-observation", summary: "fresh controlled routine row", sourceUrl: "https://example.invalid",
    } as any;
    const assessed = direction.assessDirection({ version: 2, operationalObservations: [op], marketObservations: [market], calls: [] }, new Date(t0 + 20 * 60_000));
    expect(assessed.operational.state).toBe("routine");
    expect(assessed.signal).toBe("No material change");
    expect(assessed.direction).toBeNull();
  });



  it("clears a bearish current watch after recovery while requiring sustained or delayed confirmation", () => {
    const obs = (id: string, minuteNo: number, price: number) => ({
      id, asset: "SPCXc", observedAt: minute(minuteNo), blockNumber: String(3000 + minuteNo), blockHash: `0x${id}`, blockTimestampUtc: minute(minuteNo), blockTimestampMs: t0 + minuteNo * 60_000,
      sell1UsdcRaw: String(Math.round(price * 1_000_000)), buy1UsdcRaw: String(Math.round(price * 1_000_500)), gapUsdcRaw: String(Math.round(price * 500)), gapBps: 5,
    }) as any;
    const op = {
      id: "watch-event", observedAt: minute(5), launchId: "watch-launch", missionId: "m-watch", revision: "r1", previousRevision: null,
      name: "Watch launch", status: "Launch Failure", statusId: 4, scheduledUtc: minute(5), upstreamUpdatedAt: minute(5), eventTime: minute(5), eventTimeReliable: false,
      changeKind: "status-change", summary: "controlled failure with unreliable clock", sourceUrl: "https://example.invalid",
    } as any;
    const baseRows = [obs("baseline-100", 5, 100)];
    const storeFor = (rows: any[], minuteNo: number, calls: any[] = []) => ({ version: 2, operationalObservations: [op], marketObservations: [...baseRows, ...rows], calls });

    const sustained = direction.assessDirection(storeFor([obs("drop-95", 10, 95), obs("drop-94", 15, 94)], 15) as any, new Date(t0 + 15 * 60_000));
    expect(sustained.signal).toBe("Bearish watch");

    const frozenCall = { callId: "frozen-original", status: "pending", direction: "bearish" } as any;
    const recoveredStore = storeFor([obs("drop-95", 10, 95), obs("drop-94", 15, 94), obs("recovery-103", 20, 103)], 20, [frozenCall]) as any;
    const recovered = direction.assessDirection(recoveredStore, new Date(t0 + 20 * 60_000));
    expect(recovered.signal).not.toBe("Bearish watch");
    expect(recovered.direction).toBeNull();
    expect(recoveredStore.calls[0]).toBe(frozenCall);

    const delayed = direction.assessDirection(storeFor([obs("flat-first", 10, 100), obs("delayed-95", 15, 95), obs("delayed-94", 20, 94)], 20) as any, new Date(t0 + 20 * 60_000));
    expect(delayed.signal).toBe("Bearish watch");

    const reversal = direction.assessDirection(storeFor([obs("reverse-95", 10, 95), obs("reverse-103", 15, 103)], 15) as any, new Date(t0 + 15 * 60_000));
    expect(reversal.signal).not.toBe("Bearish watch");
    expect(reversal.market.postEventObservationsUsed).toEqual(["reverse-95", "reverse-103"]);
  });

  it("treats stale launch evidence as unknown rather than neutral", () => {
    const market = {
      id: "fresh-market", asset: "SPCXc", observedAt: minute(20), blockNumber: "2020", blockHash: "0x2020", blockTimestampUtc: minute(20), blockTimestampMs: t0 + 20 * 60_000,
      sell1UsdcRaw: "100000000", buy1UsdcRaw: "100050000", gapUsdcRaw: "50000", gapBps: 5,
    } as any;
    const op = {
      id: "stale-op", observedAt: minute(0), launchId: "stale-launch", missionId: "m-stale", revision: "r1", previousRevision: null,
      name: "Stale launch", status: "To Be Determined", statusId: 2, scheduledUtc: minute(180), upstreamUpdatedAt: minute(0), eventTime: null, eventTimeReliable: false,
      changeKind: "first-observation", summary: "stale controlled row", sourceUrl: "https://example.invalid",
    } as any;
    const assessed = direction.assessDirection({ version: 2, operationalObservations: [op], marketObservations: [market], calls: [] }, new Date(t0 + 20 * 60_000));
    expect(assessed.operational.state).toBe("unavailable");
    expect(assessed.signal).toBe("Insufficient evidence");
  });
});
