import { describe, expect, it } from "vitest";
import { assertMarketCrosscheckAgreement, MARKET_ASSETS, validateTwoWayQuoteValues } from "../server/baseMarket.ts";

const base = {
  chainId: 8453,
  primaryBlockHash: "0xaaa",
  crossBlockHash: "0xaaa",
  token0: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  token1: "0xb2000000000000000000007b9fcbd005511aCBd5",
  expectedToken1: "0xb2000000000000000000007b9fcbd005511aCBd5",
  sellAmountA: 100n,
  sellAmountB: 100n,
  sellSqrtA: 5n,
  sellSqrtB: 5n,
  buyAmountA: 101n,
  buyAmountB: 101n,
  buySqrtA: 4n,
  buySqrtB: 4n,
};

describe("market quote fail-closed regressions", () => {
  it("classifies the specialist homepage without discarding internal quote infrastructure", () => {
    const bySymbol = new Map(MARKET_ASSETS.map((a) => [a.symbol, a]));
    expect(["SPCXc", "RKLBc", "ASTSc", "PLc", "FLYc"].every((s) => bySymbol.get(s)?.displayGroup === "space" && bySymbol.get(s)?.homepage)).toBe(true);
    expect(["AALc", "UALc", "LUVc", "BAc", "ACHRc"].every((s) => bySymbol.get(s)?.displayGroup === "aviation" && bySymbol.get(s)?.homepage)).toBe(true);
    expect(bySymbol.get("AMZNc")?.displayGroup).toBe("related");
    expect(bySymbol.get("AMZNc")?.aerospaceNote).toMatch(/does not own Blue Origin/);
    expect(bySymbol.get("GOOGLc")?.displayGroup).toBe("related");
    expect(["AAPLc", "MSFTc", "NVDAc", "TSLAc"].every((s) => bySymbol.get(s)?.displayGroup === "internal" && bySymbol.get(s)?.homepage === false && bySymbol.get(s)?.enabled === true)).toBe(true);
    expect(["RKLBc", "ASTSc", "PLc", "FLYc", "AALc", "UALc", "LUVc", "BAc", "ACHRc"].every((s) => bySymbol.get(s)?.enabled === false)).toBe(true);
  });

  it("accepts exact same-block same-route agreement", () => {
    expect(() => assertMarketCrosscheckAgreement(base)).not.toThrow();
  });
  it("blocks conflicting block hashes rather than treating them as provider outage", () => {
    expect(() => assertMarketCrosscheckAgreement({ ...base, crossBlockHash: "0xbbb" })).toThrow(/inconsistent hashes/);
  });
  it("blocks conflicting amounts, wrong chain and wrong pair", () => {
    expect(() => assertMarketCrosscheckAgreement({ ...base, sellAmountB: 99n })).toThrow(/sell amount mismatch/);
    expect(() => assertMarketCrosscheckAgreement({ ...base, buyAmountB: 102n })).toThrow(/buy amount mismatch/);
    expect(() => assertMarketCrosscheckAgreement({ ...base, chainId: 1 })).toThrow(/wrong chain/);
    expect(() => assertMarketCrosscheckAgreement({ ...base, token1: base.token0 })).toThrow(/pair mismatch/);
  });
  it("rejects crossed, zero, future-dated and expired quotes", () => {
    const now = Date.parse("2026-01-01T00:00:00Z");
    const sec = Math.floor(now / 1000);
    expect(() => validateTwoWayQuoteValues({ sellUsdcRaw: "101", buyUsdcRaw: "100", sellUncertain: false, buyUncertain: false, blockTimestampSeconds: sec, nowMs: now })).toThrow(/crossed/);
    expect(() => validateTwoWayQuoteValues({ sellUsdcRaw: "0", buyUsdcRaw: "100", sellUncertain: false, buyUncertain: false, blockTimestampSeconds: sec, nowMs: now })).toThrow(/zero/);
    expect(() => validateTwoWayQuoteValues({ sellUsdcRaw: "100", buyUsdcRaw: "101", sellUncertain: false, buyUncertain: false, blockTimestampSeconds: sec + 120, nowMs: now })).toThrow(/future/);
    expect(() => validateTwoWayQuoteValues({ sellUsdcRaw: "100", buyUsdcRaw: "101", sellUncertain: false, buyUncertain: false, blockTimestampSeconds: sec - 31, nowMs: now })).toThrow(/freshness/);
    expect(() => validateTwoWayQuoteValues({ sellUsdcRaw: "100", buyUsdcRaw: "101", sellUncertain: false, buyUncertain: false, blockTimestampSeconds: sec - 31, nowMs: now, enforceFreshness: false })).not.toThrow();
  });
});
