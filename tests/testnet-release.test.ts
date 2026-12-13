import { describe, expect, it, vi } from "vitest";
import { decodeFunctionData } from "viem";
import { appendBuilderSuffixOnce, EXPECTED_SUFFIX } from "../src/lib/builderCode.ts";
import { approvalData, practiceOrderData, recheckTestnetOperation, sendTestnetOperation } from "../src/lib/testnetWallet.ts";
import { ERC20_MIN_ABI, PRACTICE_ABI } from "../src/lib/testnetAbi.ts";
import { computeDeploymentApprovalHash } from "../scripts/testnet-practice.ts";

const spender = "0x1111111111111111111111111111111111111111" as const;
const wallet = "0x2222222222222222222222222222222222222222" as const;
const contract = "0x3333333333333333333333333333333333333333" as const;

describe("testnet approval identity", () => {
  const baseline = {
    contract: "HoldShortPractice",
    chainId: 84532,
    deployer: "0x4cbA65db5fDe100a57115d1c09b1978505310388",
    attestor: "0x09157F70Fd42024Cf2F6b3aA924FA036B9b4BF79",
    buyer: "0x3eaAf4A65fdBC664bAcbe7848Cb884bB2aBF5F93",
    constructorArgs: { attestor: "0x09157F70Fd42024Cf2F6b3aA924FA036B9b4BF79", maxPositionUnitsRaw: "100000000" },
    assetId: `0x${"22".repeat(32)}`,
    feeLimits: { maxFeePerGasWei: "10000000", maxPriorityFeePerGasWei: "1000000", maxDeploymentGas: "2200000", maxOperationGas: "500000" },
    bytecodeDigest: "abc",
    reserveRaw: "10000000",
    practice: { quantity: "0.01", maxBuyUsdcRaw: "2000000" },
    operations: ["deploy-or-verify-contract", "fund-exact-reserve-once"],
  };
  it("unchanged immutable inputs produce the same approval hash", () => {
    expect(computeDeploymentApprovalHash({ ...baseline })).toBe(computeDeploymentApprovalHash({ ...baseline }));
  });
  it.each([
    ["chain", { chainId: 8453 }],
    ["deployer", { deployer: wallet }],
    ["attestor", { attestor: wallet }],
    ["constructor", { constructorArgs: { ...baseline.constructorArgs, maxPositionUnitsRaw: "1" } }],
    ["bytecode", { bytecodeDigest: "def" }],
    ["asset", { assetId: `0x${"33".repeat(32)}` }],
    ["fee ceiling", { feeLimits: { ...baseline.feeLimits, maxOperationGas: "1" } }],
    ["reserve", { reserveRaw: "1" }],
    ["spending ceiling", { practice: { ...baseline.practice, maxBuyUsdcRaw: "1" } }],
    ["transaction plan", { operations: ["deploy-or-verify-contract"] }],
  ])("changing %s invalidates approval", (_label, patch) => {
    expect(computeDeploymentApprovalHash({ ...baseline, ...patch })).not.toBe(computeDeploymentApprovalHash(baseline));
  });
});

describe("wallet transaction construction", () => {
  it("exact approval calldata carries builder attribution once and decodes after suffix removal", () => {
    const plain = approvalData(spender, "1450951");
    const attributed = appendBuilderSuffixOnce(plain);
    const suffix = EXPECTED_SUFFIX.slice(2).toLowerCase();
    expect(attributed.toLowerCase().split(suffix).length - 1).toBe(1);
    const stripped = attributed.slice(0, attributed.length - suffix.length) as `0x${string}`;
    const decoded = decodeFunctionData({ abi: ERC20_MIN_ABI, data: stripped });
    expect(decoded.functionName).toBe("approve");
    expect(decoded.args[0]).toBe(spender);
    expect(decoded.args[1]).toBe(1450951n);
  });
  it("practice order calldata preserves the exact signed tuple rather than browser-entered terms", () => {
    const payload = {
      quote: {
        orderId: `0x${"11".repeat(32)}`, wallet, assetId: `0x${"22".repeat(32)}`, side: 1,
        assetUnits: "1000000", usdcAmount: "1450951", referenceChainId: "8453", referenceBlockNumber: "123",
        referenceBlockHash: `0x${"33".repeat(32)}`, quoteNonce: "7", positionGeneration: "0", issuedAt: 10, expiresAt: 40,
      },
      signature: `0x${"44".repeat(65)}`,
    };
    const data = practiceOrderData(payload);
    const decoded = decodeFunctionData({ abi: PRACTICE_ABI, data });
    expect(decoded.functionName).toBe("buy");
    const q = decoded.args[0] as any;
    expect(q.wallet.toLowerCase()).toBe(wallet);
    expect(q.assetUnits).toBe(1000000n);
    expect(q.usdcAmount).toBe(1450951n);
    expect(q.quoteNonce).toBe(7n);
  });

  it.each([
    ["confirmed matching receipt", "0x1", true, "confirmed"],
    ["reverted matching receipt", "0x0", true, "reverted"],
    ["mismatched calldata remains unknown", "0x1", false, "unknown"],
  ])("rechecking an approval hash marks %s conservatively", async (_label, receiptStatus, exactInput, expected) => {
    const data = appendBuilderSuffixOnce(approvalData(contract, "100"));
    const hash = `0x${"aa".repeat(32)}` as const;
    const memory = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => memory.get(k) ?? null,
      setItem: (k: string, v: string) => void memory.set(k, v),
      removeItem: (k: string) => void memory.delete(k),
    });
    vi.stubGlobal("window", {
      ethereum: { request: async ({ method }: any) => {
        if (method === "eth_getTransactionReceipt") return { blockNumber: "0x10", status: receiptStatus };
        if (method === "eth_getTransactionByHash") return { from: wallet, to: contract, input: exactInput ? data : "0x1234" };
        throw new Error(`unexpected ${method}`);
      } },
    });
    const result = await recheckTestnetOperation({ key: "approval-test", kind: "approve-exact", label: "approval", wallet, chainId: 84532, to: contract, data, status: "unknown", hash, createdAt: "", updatedAt: "" });
    expect(result.status).toBe(expected);
    vi.unstubAllGlobals();
  });
  it("a missing approval hash requires exact wallet evidence and never assumes failure", async () => {
    const memory = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => memory.get(k) ?? null,
      setItem: (k: string, v: string) => void memory.set(k, v),
      removeItem: (k: string) => void memory.delete(k),
    });
    vi.stubGlobal("window", { ethereum: { request: async () => null } });
    const data = appendBuilderSuffixOnce(approvalData(contract, "100"));
    const result = await recheckTestnetOperation({ key: "approval-no-hash", kind: "approve-exact", label: "approval", wallet, chainId: 84532, to: contract, data, status: "unknown", createdAt: "", updatedAt: "" });
    expect(result.status).toBe("unknown");
    expect(result.error).toMatch(/paste the exact hash|do not resubmit/i);
    vi.unstubAllGlobals();
  });
  it("an unresolved persisted operation blocks blind replacement before any wallet prompt", async () => {
    const memory = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => memory.get(k) ?? null,
      setItem: (k: string, v: string) => void memory.set(k, v),
      removeItem: (k: string) => void memory.delete(k),
    });
    memory.set("holdshort.testnet.operation.v1", JSON.stringify({ key: "old", status: "unknown", data: "0x1234" }));
    await expect(sendTestnetOperation({ key: "new", kind: "buy", label: "new", wallet, chainId: 84532, to: contract, data: "0x1234" })).rejects.toThrow(/blind resubmission/i);
    vi.unstubAllGlobals();
  });
});
