import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Attribution } from "ox/erc8021";
import { bucketForHHMM, getAirport, validateCoordinates } from "../src/lib/airports.ts";
import { appendBuilderSuffixOnce, decodeBuilderSuffix, generateBuilderSuffix, EXPECTED_SUFFIX } from "../src/lib/builderCode.ts";
import { SnapshotCache } from "../server/cache.ts";
import { airlabsCacheKey, parseNasXml, redactSecrets } from "../server/providers.ts";
import { riskFor } from "../server/bts.ts";

describe("builder code (ERC-8021)", () => {
  it("generates the exact dashboard suffix", () => {
    expect(generateBuilderSuffix()).toBe(EXPECTED_SUFFIX);
  });
  it("matches ox Attribution.toDataSuffix byte-for-byte", () => {
    expect(Attribution.toDataSuffix({ codes: ["bc_nbogl00z"] })).toBe(EXPECTED_SUFFIX);
  });
  it("round-trips through our decoder and ox", () => {
    const data = `0xdeadbeef${EXPECTED_SUFFIX.slice(2)}`;
    expect(decodeBuilderSuffix(data)).toEqual({ codes: ["bc_nbogl00z"], schemaId: 0 });
    expect(Attribution.fromData(data as `0x${string}`)).toEqual({ codes: ["bc_nbogl00z"], id: 0 });
  });
  it("appends exactly once (no double tagging)", () => {
    const once = appendBuilderSuffixOnce("0x1234");
    const twice = appendBuilderSuffixOnce(once);
    expect(twice).toBe(once);
    expect(once.toLowerCase().split(EXPECTED_SUFFIX.slice(2)).length - 1).toBe(1);
  });
});

describe("airports (SkyBurn Heathrow-default bug fixed)", () => {
  it("returns known airports and null for unknown — never a default", () => {
    expect(getAirport("DFW")?.icao).toBe("KDFW");
    expect(getAirport("dal")?.icao).toBe("KDAL");
    expect(getAirport("XXX")).toBeNull();
    expect(getAirport("LHR")).toBeNull(); // Heathrow is not silently substituted
    expect(getAirport("")).toBeNull();
    expect(getAirport(123)).toBeNull();
    expect(getAirport("DFW!")).toBeNull();
  });
  it("validates coordinates and time zones", () => {
    expect(validateCoordinates(32.8998, -97.0403)).toBe(true);
    expect(validateCoordinates(999, 0)).toBe(false);
    expect(validateCoordinates(null, -97)).toBe(false);
    expect(getAirport("DFW")?.tz).toBe("America/Chicago");
  });
  it("buckets HHMM by integer // 400, including midnight edges", () => {
    expect(bucketForHHMM("0000")).toBe(0);
    expect(bucketForHHMM("0359")).toBe(0);
    expect(bucketForHHMM("0400")).toBe(1);
    expect(bucketForHHMM("0805")).toBe(2);
    expect(bucketForHHMM("2359")).toBe(5);
    expect(bucketForHHMM("2400")).toBe(6);
    expect(bucketForHHMM("")).toBeNull();
  });
});

describe("BTS September 2026 reproduction", () => {
  const summary = JSON.parse(readFileSync(join(process.cwd(), "data", "bts-summary.json"), "utf8"));

  it("reconciles record counts and exposure shares", () => {
    expect(summary.totalRecords).toBe(630177);
    expect(summary.distinctDates).toBe(30);
    const aa = summary.groups["AA/DFW"];
    const wn = summary.groups["WN/DAL"];
    expect(aa.originRows).toBe(23048);
    expect(aa.networkScheduleRows).toBe(167474);
    expect(aa.originShare).toBeCloseTo(0.1376, 3);
    expect(wn.originRows).toBe(5282);
    expect(wn.networkScheduleRows).toBe(110610);
    expect(wn.originShare).toBeCloseTo(0.0478, 3);
    expect(aa.cancelled).toBe(97);
    expect(wn.cancelled).toBe(11);
    expect(aa.depDel15Operated).toBe(6588);
    expect(wn.depDel15Operated).toBe(1943);
  });

  it("reproduces audit Brier scores within 0.00001", () => {
    const aa = summary.groups["AA/DFW"];
    const wn = summary.groups["WN/DAL"];
    expect(aa.trainN).toBe(15288);
    expect(aa.testN).toBe(7663);
    expect(Math.abs(aa.brierBaseline - 0.197157)).toBeLessThan(0.00001);
    expect(Math.abs(aa.brierTimeModel - 0.189133)).toBeLessThan(0.00001);
    expect(wn.trainN).toBe(3496);
    expect(wn.testN).toBe(1775);
    expect(Math.abs(wn.brierBaseline - 0.235324)).toBeLessThan(0.00001);
    expect(Math.abs(wn.brierTimeModel - 0.189078)).toBeLessThan(0.00001);
  });

  it("riskFor returns bucket rates and honest unavailability", () => {
    const r = riskFor("AA", "DFW", "0805");
    expect(r.available).toBe(true);
    if (r.available) expect(r.probability).toBeCloseTo(0.2048, 3);
    expect(riskFor("XX", "DFW", "0805").available).toBe(false);
  });
});

describe("providers", () => {
  it("parses FAA NAS XML with exclusions and end/reopen times", () => {
    const xml = `<AIRPORT_STATUS_INFORMATION><Update_Time>Sat Dec 12 10:00:00 2026 GMT</Update_Time>
      <Delay_type><Name>Airport Closures</Name><Airport_Closure_List>
      <Airport><ARPT>DFW</ARPT><Reason>!DFW test closure EXC scheduled ops</Reason><Start>Dec 12 at 08:00 UTC.</Start><Reopen>Dec 12 at 20:00 UTC.</Reopen></Airport>
      </Airport_Closure_List></Delay_type>
      <Delay_type><Name>Ground Delays</Name><Airport_Delay_List>
      <Airport><ARPT>DAL</ARPT><Reason>weather</Reason><Start>Dec 12 at 09:00 UTC.</Start><End_Time>Dec 12 at 22:00 UTC.</End_Time></Airport>
      </Airport_Delay_List></Delay_type></AIRPORT_STATUS_INFORMATION>`;
    const parsed = parseNasXml(xml);
    expect(parsed.updateTime).toContain("Dec 12");
    expect(parsed.programmes).toHaveLength(2);
    expect(parsed.programmes[0].airports[0]).toMatchObject({ code: "DFW", reopen: "Dec 12 at 20:00 UTC." });
    expect(parsed.programmes[1].airports[0].reopen).toContain("22:00");
  });

  it("redacts api_key from any string", () => {
    expect(redactSecrets("https://x/?api_key=SECRET123&dep=DFW")).not.toContain("SECRET123");
    expect(redactSecrets("api_key=SECRET123 failed")).not.toContain("SECRET123");
  });

  it("cache keys never contain credentials", () => {
    expect(airlabsCacheKey({ dep_iata: "DFW", airline_iata: "AA" })).not.toContain("key");
  });

  it("coalesces 100 concurrent identical requests into one upstream fetch", async () => {
    const c = new SnapshotCache();
    let calls = 0;
    const fetcher = async () => { calls++; await new Promise((r) => setTimeout(r, 10)); return { ok: true }; };
    const results = await Promise.all(Array.from({ length: 100 }, () => c.get("k", 60_000, "stub", fetcher)));
    expect(calls).toBe(1);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(c.stats.upstreamCalls.stub).toBe(1);
  });

  it("evicts overflow and expired entries instead of growing without bound", async () => {
    const c = new SnapshotCache();
    for (let i = 0; i < 520; i++) await c.get(`bounded-${i}`, 60_000, "stub", async () => i);
    expect((c as any).values.size).toBeLessThanOrEqual(500);
    for (let i = 0; i < 25; i++) await c.get(`expired-${i}`, -1, "stub", async () => i);
    for (let i = 0; i < 25; i++) await c.get(`sweep-${i}`, 60_000, "stub", async () => i);
    expect((c as any).values.size).toBeLessThanOrEqual(500);
    expect([...(c as any).values.keys()].some((k: string) => k.startsWith("expired-"))).toBe(false);
  });
});
