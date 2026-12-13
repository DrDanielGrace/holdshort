import { encodeFunctionData, type Address, type Hex } from "viem";
import { baseSepolia } from "viem/chains";
import { appendBuilderSuffixOnce, decodeBuilderSuffix, EXPECTED_SUFFIX } from "./builderCode.ts";
import { ERC20_MIN_ABI, PRACTICE_ABI } from "./testnetAbi.ts";

export const TESTNET_OPERATION_KEY = "holdshort.testnet.operation.v1";
export type OperationStatus = "signing" | "submitted" | "confirmed" | "reverted" | "rejected" | "unknown" | "failed";
export interface TestnetOperation {
  key: string;
  kind: "approve-zero" | "approve-exact" | "buy" | "sell";
  label: string;
  wallet: Address;
  chainId: number;
  to: Address;
  data: Hex;
  orderId?: Hex;
  expectedUsdcRaw?: string;
  status: OperationStatus;
  hash?: Hex;
  error?: string;
  createdAt: string;
  updatedAt: string;
}
type Provider = {
  request: (args: { method: string; params?: unknown[] | Record<string, unknown> }) => Promise<any>;
  on?: (event: string, listener: (...args: any[]) => void) => void;
  removeListener?: (event: string, listener: (...args: any[]) => void) => void;
};
export function injectedProvider(): Provider | null {
  if (typeof window === "undefined") return null;
  const eth = (window as any).ethereum;
  return eth && typeof eth.request === "function" ? eth as Provider : null;
}
export function loadOperation(): TestnetOperation | null {
  try {
    const raw = localStorage.getItem(TESTNET_OPERATION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as TestnetOperation;
    return parsed && typeof parsed.key === "string" && typeof parsed.data === "string" ? parsed : null;
  } catch { return null; }
}
export function saveOperation(op: TestnetOperation) {
  localStorage.setItem(TESTNET_OPERATION_KEY, JSON.stringify({ ...op, updatedAt: new Date().toISOString() }));
}
export function clearOperation() { localStorage.removeItem(TESTNET_OPERATION_KEY); }
function operationTerminal(status: OperationStatus) { return status === "confirmed" || status === "rejected"; }

export async function connectInjectedWallet(): Promise<{ address: Address; chainId: number }> {
  const provider = injectedProvider();
  if (!provider) throw new Error("No injected wallet was found. Use a browser wallet that supports Base Sepolia test networks.");
  const accounts = await provider.request({ method: "eth_requestAccounts" }) as string[];
  if (!accounts?.[0]) throw new Error("Wallet did not return an account");
  const chainHex = await provider.request({ method: "eth_chainId" }) as string;
  const chainId = Number.parseInt(chainHex, 16);
  if (chainId !== baseSepolia.id) {
    try {
      await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: `0x${baseSepolia.id.toString(16)}` }] });
    } catch (error: any) {
      if (error?.code === 4902) {
        await provider.request({ method: "wallet_addEthereumChain", params: [{
          chainId: `0x${baseSepolia.id.toString(16)}`,
          chainName: "Base Sepolia",
          nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
          rpcUrls: ["https://sepolia.base.org"],
          blockExplorerUrls: ["https://sepolia.basescan.org"],
        }] });
      } else throw error;
    }
  }
  const finalChain = Number.parseInt(await provider.request({ method: "eth_chainId" }) as string, 16);
  if (finalChain !== baseSepolia.id) throw new Error(`Wallet is on chain ${finalChain}; Base Sepolia ${baseSepolia.id} is required`);
  const current = await provider.request({ method: "eth_accounts" }) as string[];
  if (!/^0x[0-9a-f]{40}$/i.test(current?.[0] ?? "") || current[0].toLowerCase() !== accounts[0].toLowerCase()) {
    throw new Error("Wallet account changed. Please reconnect.");
  }
  return { address: current[0] as Address, chainId: finalChain };
}

function attributedData(data: Hex): Hex {
  const attributed = appendBuilderSuffixOnce(data) as Hex;
  const decoded = decodeBuilderSuffix(attributed);
  const suffix = EXPECTED_SUFFIX.slice(2).toLowerCase();
  const lower = attributed.toLowerCase();
  const occurrences = lower.split(suffix).length - 1;
  if (!decoded?.codes.includes("bc_nbogl00z") || occurrences !== 1 || !lower.endsWith(suffix)) throw new Error("builder attribution is missing or duplicated; transaction blocked before wallet prompt");
  return attributed;
}
export function approvalData(spender: Address, amountRaw: string): Hex {
  return encodeFunctionData({ abi: ERC20_MIN_ABI, functionName: "approve", args: [spender, BigInt(amountRaw)] });
}
export function practiceQuoteTuple(payload: any) {
  const q = payload.quote;
  return {
    orderId: q.orderId as Hex,
    wallet: q.wallet as Address,
    assetId: q.assetId as Hex,
    side: Number(q.side),
    assetUnits: BigInt(q.assetUnits),
    usdcAmount: BigInt(q.usdcAmount),
    referenceChainId: BigInt(q.referenceChainId),
    referenceBlockNumber: BigInt(q.referenceBlockNumber),
    referenceBlockHash: q.referenceBlockHash as Hex,
    quoteNonce: BigInt(q.quoteNonce),
    positionGeneration: BigInt(q.positionGeneration),
    issuedAt: BigInt(q.issuedAt),
    expiresAt: BigInt(q.expiresAt),
  };
}
export function practiceOrderData(payload: any): Hex {
  const tuple = practiceQuoteTuple(payload);
  return encodeFunctionData({ abi: PRACTICE_ABI, functionName: Number(payload.quote.side) === 1 ? "buy" : "sell", args: [tuple, payload.signature] });
}

async function receipt(provider: Provider, hash: Hex) {
  return provider.request({ method: "eth_getTransactionReceipt", params: [hash] }).catch(() => null);
}
async function transactionOutcome(provider: Provider, op: TestnetOperation, hash: Hex): Promise<"confirmed" | "reverted" | "pending" | "mismatch"> {
  const r = await receipt(provider, hash);
  if (!r?.blockNumber) return "pending";
  const tx = await provider.request({ method: "eth_getTransactionByHash", params: [hash] }).catch(() => null);
  const exact = tx?.input?.toLowerCase() === op.data.toLowerCase() && tx?.from?.toLowerCase() === op.wallet.toLowerCase() && tx?.to?.toLowerCase() === op.to.toLowerCase();
  if (!exact) return "mismatch";
  return r.status === "0x1" ? "confirmed" : "reverted";
}
export async function recheckTestnetOperation(op: TestnetOperation, manualHash?: string): Promise<TestnetOperation> {
  const provider = injectedProvider();
  if (!provider) return { ...op, status: "unknown", error: "No injected wallet RPC is available for recovery checking", updatedAt: new Date().toISOString() };
  const hash = (op.hash ?? (manualHash && /^0x[0-9a-fA-F]{64}$/.test(manualHash) ? manualHash as Hex : undefined));
  if (!hash) return { ...op, status: "unknown", error: "No transaction hash was returned by the wallet. Paste the exact hash from the wallet activity before rechecking; do not resubmit.", updatedAt: new Date().toISOString() };
  const outcome = await transactionOutcome(provider, { ...op, hash }, hash);
  const next: TestnetOperation = { ...op, hash, updatedAt: new Date().toISOString() };
  if (outcome === "confirmed") next.status = "confirmed";
  else if (outcome === "reverted") next.status = "reverted";
  else if (outcome === "mismatch") { next.status = "unknown"; next.error = "Transaction hash exists but sender, recipient or calldata does not exactly match the reviewed operation; manual recovery required."; }
  else { next.status = "unknown"; next.error = "No receipt yet. Unknown is not failure; recheck later and do not resubmit."; }
  saveOperation(next);
  return next;
}
export async function sendTestnetOperation(input: Omit<TestnetOperation, "status" | "createdAt" | "updatedAt" | "data"> & { data: Hex }): Promise<TestnetOperation> {
  const existing = loadOperation();
  if (existing && !operationTerminal(existing.status)) throw new Error("A prior testnet operation is unresolved. Use Recheck before any replacement; blind resubmission is blocked.");
  const provider = injectedProvider();
  if (!provider) throw new Error("No injected wallet was found");
  const { address } = await connectInjectedWallet();
  if (address.toLowerCase() !== input.wallet.toLowerCase()) throw new Error("Connected wallet does not match the signed quote wallet. Switch account and refresh the review.");
  const data = attributedData(input.data);
  let op: TestnetOperation = { ...input, data, status: "signing", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
  saveOperation(op);
  let hash: Hex;
  try {
    hash = await provider.request({ method: "eth_sendTransaction", params: [{ from: input.wallet, to: input.to, data, value: "0x0", chainId: `0x${baseSepolia.id.toString(16)}` }] }) as Hex;
  } catch (error: any) {
    op = { ...op, status: error?.code === 4001 ? "rejected" : "unknown", error: error?.message ?? "wallet signing ended without a transaction hash", updatedAt: new Date().toISOString() };
    saveOperation(op);
    return op;
  }
  op = { ...op, hash, status: "submitted", error: undefined, updatedAt: new Date().toISOString() };
  saveOperation(op);
  const started = Date.now();
  while (Date.now() - started < 90_000) {
    const r = await receipt(provider, hash);
    if (r?.blockNumber) {
      const outcome = await transactionOutcome(provider, op, hash);
      if (outcome === "mismatch") {
        op = { ...op, status: "unknown", error: "mined transaction sender, recipient or calldata did not exactly match the reviewed operation", updatedAt: new Date().toISOString() };
      } else {
        op = { ...op, status: outcome === "pending" ? "unknown" : outcome, updatedAt: new Date().toISOString() };
      }
      saveOperation(op);
      return op;
    }
    await new Promise((resolve) => setTimeout(resolve, 2500));
  }
  op = { ...op, status: "unknown", error: "No receipt after 90 seconds. This is unknown, not failure; use Recheck before any replacement.", updatedAt: new Date().toISOString() };
  saveOperation(op);
  return op;
}
export function operationNeedsRecovery(op: TestnetOperation | null): boolean {
  return Boolean(op && !operationTerminal(op.status));
}
