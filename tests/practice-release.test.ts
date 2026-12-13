import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { parseUnits } from "viem";
import { revalidateTwoWayQuoteAtBlock } from "../server/baseMarket.ts";

const isolated = mkdtempSync(join(tmpdir(), "holdshort-practice-test-"));
process.env.HOLDSHORT_DATA_DIR = isolated;

vi.mock("../server/baseMarket.ts", () => {
  const asset = (symbol: string) => ({ symbol, decimals: 8, enabled: true, watchOnlyReason: null });
  const parse = (input: string, assetInput: any = "SPCXc") => {
    const a = typeof assetInput === "string" ? asset(assetInput) : assetInput;
    if (!/^\d{1,4}(?:\.\d{1,8})?$/.test(input) || Number(input) <= 0) throw new Error("invalid amount");
    return { amount: input, raw: parseUnits(input, 8), asset: a };
  };
  const quoteFor = (amount: string) => {
    const raw = parseUnits(amount, 8);
    const units6 = raw / 100n; // 1 token = 100 USDC in raw 6-decimal units
    const sell = units6 * 100n;
    const buy = sell + 100_000n; // 0.1 USDC per token spread
    return {
      ok: true,
      chainId: 8453,
      asset: { symbol: "SPCXc" },
      block: { number: "12345", hash: "0xabc", timestampUtc: new Date(Date.now()).toISOString() },
      quote: {
        tokenIn: amount,
        tokenInRaw: raw.toString(),
        usdcOutRaw: sell.toString(),
        buy: { usdcCostRaw: buy.toString() },
      },
      expiresAt: new Date(Date.now() + 20_000).toISOString(),
    };
  };
  return {
    marketAsset: asset,
    parseAssetQuantity: parse,
    getAssetQuote: vi.fn(async (_symbol: string, amount: string) => quoteFor(amount)),
    revalidateTwoWayQuoteAtBlock: vi.fn(async (amount: string) => {
      const q = quoteFor(amount);
      return { sellUsdcRaw: q.quote.usdcOutRaw, buyUsdcRaw: q.quote.buy.usdcCostRaw, sellFullConsumptionUncertain: false, buyFullConsumptionUncertain: false, blockNumber: "12345", blockHash: "0xabc" };
    }),
  };
});

let practice: typeof import("../server/practice.ts");
beforeAll(async () => {
  vi.resetModules();
  practice = await import("../server/practice.ts");
});
afterAll(() => vi.useRealTimers());
const token = (n: string) => `testsession_${n.padEnd(28, "x")}`.slice(0, 40);
async function order(session: string, action: any, quantity: string, key: string) {
  const q = await practice.issuePracticeQuote(session, action, quantity, "SPCXc");
  return practice.confirmPracticeOrder(session, { ticketId: q.ticket.ticketId, idempotencyKey: key });
}

describe("practice ledger release regressions", () => {
  it("keeps price-drop exercises out of cash, realized portfolio P&L and portfolio totals", async () => {
    const s = token("short");
    await practice.startPractice(s);
    const before = (await practice.getPracticeState(s)) as any;
    await order(s, "open-short", "1", "short-open-1");
    const mid = (await practice.getPracticeState(s)) as any;
    expect(mid.period.cashRaw).toBe(before.period.cashRaw);
    expect(mid.period.realizedPnlRaw).toBe("0");
    await order(s, "close-short", "1", "short-close-1");
    const after = (await practice.getPracticeState(s)) as any;
    expect(after.period.cashRaw).toBe(before.period.cashRaw);
    expect(after.period.realizedPnlRaw).toBe("0");
    expect(after.period.exerciseRealizedPnlRaw).toBe("-100000");
    expect(after.mark.portfolioValueRaw).toBe(before.mark.portfolioValueRaw);
  });

  it("applies weighted average cost, preserves partial-close basis and reconciles full close", async () => {
    const s = token("long");
    await practice.startPractice(s);
    await order(s, "open-long", "1", "long-open-1");
    await order(s, "open-long", "1", "long-open-2");
    await order(s, "close-long", "1", "long-close-1");
    let state = (await practice.getPracticeState(s)) as any;
    expect(state.period.positions.SPCXc.quantityRaw).toBe("100000000");
    expect(state.period.positions.SPCXc.costBasisRaw).toBe("100100000");
    expect(state.period.realizedPnlRaw).toBe("-100000");
    await order(s, "close-long", "1", "long-close-2");
    state = (await practice.getPracticeState(s)) as any;
    expect(state.period.positions.SPCXc).toBeUndefined();
    expect(state.period.realizedPnlRaw).toBe("-200000");
  });

  it("freezes what-if comparisons for actual and unchanged portfolios at the same block", async () => {
    const s = token("whatif");
    await practice.startPractice(s);
    await order(s, "open-long", "1", "whatif-open-1");
    await order(s, "open-long", "1", "whatif-open-2");
    const state = (await practice.getPracticeState(s)) as any;
    const first = state.period.decisions.find((d: any) => d.trigger === "open-long" && d.status === "frozen");
    expect(first).toBeTruthy();
    expect(first.evaluation.blockNumber).toBe("12345");
    expect(first.evaluation.actualValueRaw).toBe("9999900000");
    expect(first.evaluation.baselineValueRaw).toBe("10000000000");
    expect(first.evaluation.differenceRaw).toBe("-100000");
    expect(first.evaluation.final).toBe(true);
  });

  it("caps combined price-drop and long exposure so leverage is not possible", async () => {
    const s = token("leverage");
    await practice.startPractice(s);
    await order(s, "open-short", "60", "leverage-short-60"); // 6,000 USDC notional in the controlled quote
    await expect(practice.issuePracticeQuote(s, "open-short", "50", "SPCXc")).rejects.toThrow(/leverage|uncommitted/);
    await expect(practice.issuePracticeQuote(s, "open-long", "60", "SPCXc")).rejects.toThrow(/uncommitted/);
    await order(s, "open-short", "40", "leverage-short-aapl-40"); // multi-asset aggregate is now exactly 10,000
    await expect(practice.issuePracticeQuote(s, "open-short", "1", "AAPLc")).rejects.toThrow(/leverage|uncommitted/);
    await order(s, "close-short", "40", "leverage-close-aapl-40");
    await order(s, "open-short", "30", "leverage-reopen-30"); // closing released the reserved notional without touching cash
    const state = (await practice.getPracticeState(s)) as any;
    expect(state.period.shortExercises.SPCXc.quantityRaw).toBe(parseUnits("90", 8).toString());
    expect(state.period.shortExercises.AAPLc).toBeUndefined();
    expect(state.period.positions.SPCXc).toBeUndefined();
    expect(state.period.cashRaw).toBe("10000000000");
  });

  it("deduplicates repeated order confirmation by idempotency key", async () => {
    const s = token("dup");
    await practice.startPractice(s);
    const q = await practice.issuePracticeQuote(s, "open-long", "1", "SPCXc");
    const first = await practice.confirmPracticeOrder(s, { ticketId: q.ticket.ticketId, idempotencyKey: "duplicate-key-1" });
    expect(first.duplicate).toBe(false);
    await expect(practice.confirmPracticeOrder(s, { ticketId: q.ticket.ticketId, idempotencyKey: "duplicate-key-2" })).rejects.toThrow(/already used/);
    const state = (await practice.getPracticeState(s)) as any;
    expect(state.period.ledger.filter((l: any) => l.type === "open-long")).toHaveLength(1);
  });

  it("prevents a simultaneous duplicate ticket confirmation from double-filling", async () => {
    const s = token("same-ticket-race");
    await practice.startPractice(s);
    const q = await practice.issuePracticeQuote(s, "open-long", "0.5", "SPCXc");
    const [a, b] = await Promise.allSettled([
      practice.confirmPracticeOrder(s, { ticketId: q.ticket.ticketId, idempotencyKey: "race-key-a" }),
      practice.confirmPracticeOrder(s, { ticketId: q.ticket.ticketId, idempotencyKey: "race-key-b" }),
    ]);
    expect([a.status, b.status].sort()).toEqual(["fulfilled", "rejected"]);
    const state = (await practice.getPracticeState(s)) as any;
    expect(state.period.ledger.filter((l: any) => l.type === "open-long")).toHaveLength(1);
  });

  it("rejects a ticket when its quote expiry passes before confirmation", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-02-01T12:00:00Z"));
    const s = token("expiry");
    await practice.startPractice(s);
    const q = await practice.issuePracticeQuote(s, "open-long", "0.5", "SPCXc");
    vi.setSystemTime(new Date("2026-02-01T12:00:20Z"));
    await expect(practice.confirmPracticeOrder(s, { ticketId: q.ticket.ticketId, idempotencyKey: "expired-key" })).rejects.toThrow(/expired/);
    vi.useRealTimers();
  });



  it("rejects a ticket when expiry passes during asynchronous validation", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-02-01T12:00:00Z"));
    const s = token("expiry-during-validation");
    await practice.startPractice(s);
    const q = await practice.issuePracticeQuote(s, "open-long", "0.5", "SPCXc");
    vi.mocked(revalidateTwoWayQuoteAtBlock).mockImplementationOnce(async () => {
      vi.setSystemTime(new Date("2026-02-01T12:00:21Z"));
      return { sellUsdcRaw: "50000000", buyUsdcRaw: "50100000", sellFullConsumptionUncertain: false, buyFullConsumptionUncertain: false, blockNumber: "12345", blockHash: "0xabc" } as any;
    });
    await expect(practice.confirmPracticeOrder(s, { ticketId: q.ticket.ticketId, idempotencyKey: "expired-in-validation" })).rejects.toThrow(/expired during validation/);
    const state = (await practice.getPracticeState(s)) as any;
    expect(state.period.ledger.filter((l: any) => l.type === "open-long")).toHaveLength(0);
    vi.useRealTimers();
  });

  it("settles due what-if comparisons unattended and marks late marks unavailable", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-02-01T12:00:00Z"));
    const s = token("due");
    await practice.startPractice(s);
    await order(s, "open-long", "1", "due-open-1");
    vi.setSystemTime(new Date("2026-02-01T13:00:01Z"));
    await practice.settleDuePracticeDecisions(new Date());
    let state = (await practice.getPracticeState(s)) as any;
    const timely = state.period.decisions.find((d: any) => d.trigger === "open-long");
    expect(timely.status).toBe("frozen");
    expect(timely.evaluation.blockNumber).toBe("12345");

    const late = token("late");
    await practice.startPractice(late);
    await order(late, "open-long", "1", "late-open-1");
    vi.setSystemTime(new Date("2026-02-01T14:06:01Z"));
    await practice.settleDuePracticeDecisions(new Date());
    state = (await practice.getPracticeState(late)) as any;
    const missed = state.period.decisions.find((d: any) => d.trigger === "open-long");
    expect(missed.status).toBe("unavailable");
    expect(missed.evaluation).toBeNull();
    vi.useRealTimers();
  });

  it("settles a one-hour comparison after a full close using one common pinned block", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-02-02T12:00:00Z"));
    const s = token("full-close-hour");
    await practice.startPractice(s);
    await order(s, "open-long", "1", "full-hour-open");
    vi.setSystemTime(new Date("2026-02-02T12:01:00Z"));
    await order(s, "close-long", "1", "full-hour-close");
    vi.setSystemTime(new Date("2026-02-02T13:01:01Z"));
    await practice.settleDuePracticeDecisions(new Date());
    const state = (await practice.getPracticeState(s)) as any;
    const closeDecision = state.period.decisions.find((d: any) => d.trigger === "close-long");
    expect(closeDecision.status).toBe("frozen");
    expect(closeDecision.evaluation.blockNumber).toBe("12345");
    vi.useRealTimers();
  });

  it("serializes concurrent writes from distinct sessions without losing either history", async () => {
    const sessions = Array.from({ length: 12 }, (_, i) => token(`race-${i}`));
    await Promise.all(sessions.map((s) => practice.startPractice(s)));
    await Promise.all(sessions.map((s, i) => practice.resetPractice(s, `reset-key-${i}`)));
    const raw = JSON.parse(readFileSync(join(isolated, "practice-v1.json"), "utf8"));
    for (const s of sessions) {
      const hash = practice.practiceSessionHash(s);
      expect(raw.sessions[hash]).toBeTruthy();
      expect(raw.sessions[hash].periods.length).toBeGreaterThanOrEqual(2);
    }
  });
});
