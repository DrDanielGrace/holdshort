import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchAirLabsSchedules } from "../server/providers.ts";

describe("AirLabs hard quota enforcement (mocked provider only)", () => {
  let dir = "";
  let saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "holdshort-airlabs-quota-"));
    saved = {
      HOLDSHORT_DATA_DIR: process.env.HOLDSHORT_DATA_DIR,
      AIRLABS_API_KEY: process.env.AIRLABS_API_KEY,
      AIRLABS_ENABLED: process.env.AIRLABS_ENABLED,
      AIRLABS_DAILY_QUOTA: process.env.AIRLABS_DAILY_QUOTA,
      MONGODB_URI: process.env.MONGODB_URI,
    };
    process.env.HOLDSHORT_DATA_DIR = dir;
    process.env.AIRLABS_API_KEY = "test-key-not-real";
    process.env.AIRLABS_ENABLED = "1";
    process.env.AIRLABS_DAILY_QUOTA = "1";
    delete process.env.MONGODB_URI;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    rmSync(dir, { recursive: true, force: true });
  });

  it("reserves before the first attempt and persists the reservation across restarts", async () => {
    let calls = 0;
    vi.stubGlobal("fetch", vi.fn(async () => {
      calls++;
      return new Response(JSON.stringify({ response: [] }), { status: 200, headers: { "content-type": "application/json" } });
    }));
    const first = await fetchAirLabsSchedules({ dep_iata: "DFW", airline_iata: "AA" });
    expect(first.mode).toBe("live");
    expect(calls).toBe(1);
    const persisted = JSON.parse(readFileSync(join(dir, "airlabs-quota.json"), "utf8")) as { used: number };
    expect(persisted.used).toBe(1);

    const second = await fetchAirLabsSchedules({ dep_iata: "DAL", airline_iata: "WN" });
    expect(second.mode).toBe("unavailable");
    expect(second.error).toBe("quota_budget_or_cooldown");
    expect(calls).toBe(1); // denied before any outbound attempt
  });
});
