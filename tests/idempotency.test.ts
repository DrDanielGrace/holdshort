import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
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

async function setup(label:string) {
  const s=token(label);
  await practice.startPractice(s);
  const q=await practice.issuePracticeQuote(s,"open-long","1","SPCXc");
  const req={ticketId:q.ticket.ticketId,idempotencyKey:"original-key"};
  const a=await practice.confirmPracticeOrder(s,req);
  return {s,req,a};
}
it("same ticket and key return the original order with one ledger effect after restart",async()=>{
  const {s,req,a}=await setup("restart");
  vi.resetModules(); const fresh=await import("../server/practice.ts");
  const b=await fresh.confirmPracticeOrder(s,req);
  expect(b.ledgerEntry.id).toBe(a.ledgerEntry.id);
  expect(b.duplicate).toBe(true);
  const state=await fresh.getPracticeState(s);
  expect(state.period!.ledger.filter((l:any)=>l.type==="open-long")).toHaveLength(1)
});
it("same key and a different ticket must be rejected",async()=>{
  const {s,req}=await setup("mismatch");
  const q=await practice.issuePracticeQuote(s,"open-long","2","SPCXc");
  const accepted=await practice.confirmPracticeOrder(s,{...req,ticketId:q.ticket.ticketId}).then(()=>true,()=>false);
  expect(accepted).toBe(false);
});
it("reset must not report success using a previous order key",async()=>{
  const {s,req}=await setup("action");
  expect(await practice.resetPractice(s,req.idempotencyKey).then(()=>true,()=>false)).toBe(false)
});
it("retry of an earlier reset must identify the original period",async()=>{
  const {s}=await setup("oldreset");
  const a=await practice.resetPractice(s,'reset-original');
  await practice.resetPractice(s,'reset-second');
  const b=await practice.resetPractice(s,'reset-original');
  expect(b.period.periodId===a.period.periodId).toBe(true);
});
it("order must reject if quote expires while valuing the preceding decision",async()=>{
  vi.useFakeTimers();
  try{
    vi.setSystemTime(new Date("2026-02-01T12:00:00Z"));
    const {s}=await setup("lateprice");
    const q=await practice.issuePracticeQuote(s,"open-long","1","SPCXc");
    const fn=vi.mocked(revalidateTwoWayQuoteAtBlock);
    const normal=fn.getMockImplementation()!;
    fn.mockImplementationOnce(normal).mockImplementationOnce(async (...args)=>{
       vi.setSystemTime(new Date("2026-02-01T12:00:21Z"));return normal(...args)
    });
    const accepted=await practice.confirmPracticeOrder(s,{ticketId:q.ticket.ticketId,idempotencyKey:'next-intent'}).then(()=>true,()=>false);
    expect(Date.now()).toBeGreaterThan(Date.parse(q.ticket.expiresAt));
    expect(accepted).toBe(false)
  } finally {vi.useRealTimers()}
});
it("an unreadable ledger cannot be replaced by a fresh account on start",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"hs-corruption-"));
  const file=join(dir,"practice-v1.json");
  const damaged='{"version":2,"sessions":';
  writeFileSync(file,damaged);
  try{
    process.env.HOLDSHORT_DATA_DIR=dir;
    vi.resetModules();
    const fresh=await import("../server/practice.ts");
    const ok=await fresh.startPractice(token("damaged")).then(()=>true,()=>false);
    expect({accepted:ok,preserved:existsSync(file)&&readFileSync(file,"utf8")===damaged}).toEqual({accepted:false,preserved:true});
  } finally {process.env.HOLDSHORT_DATA_DIR=isolated;vi.resetModules()}
});
