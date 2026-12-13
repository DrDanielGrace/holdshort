import { randomBytes } from "node:crypto";
import { createPublicClient, encodeFunctionData, getAddress, http, keccak256, stringToHex } from "viem";
import { baseSepolia } from "viem/chains";
import { appendBuilderSuffixOnce, EXPECTED_SUFFIX } from "../src/lib/builderCode.ts";

/** Base Sepolia EAS proof preparation. This module simulates only; it has no
 * signer and never broadcasts. A timestamp proves digest existence at a time,
 * not correctness, ownership or a completed trade. */
export const EAS_SEPOLIA_ADDRESS = getAddress("0x4200000000000000000000000000000000000021");
export const EAS_SEPOLIA_CHAIN_ID = 84532;
const SEPOLIA_RPC_ALLOWLIST = ["https://sepolia.base.org", "https://base-sepolia-rpc.publicnode.com"] as const;

export const EAS_TIMESTAMP_ABI = [
  { type: "function", name: "timestamp", stateMutability: "nonpayable", inputs: [{ name: "data", type: "bytes32" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "getTimestamp", stateMutability: "view", inputs: [{ name: "data", type: "bytes32" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "version", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
] as const;

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value as Record<string, unknown>).sort().map((k) => [k, sortValue((value as Record<string, unknown>)[k])]));
  }
  return value;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

function decimalString(input: string, decimals: number, label: string): string {
  const x = input.trim();
  const re = new RegExp(`^\\d{1,7}(?:\\.\\d{1,${decimals}})?$`);
  if (!re.test(x) || Number(x) <= 0) throw new Error(`${label} must be positive with at most ${decimals} decimal places`);
  return x;
}

function cleanString(v: unknown, max = 300): string | null {
  return typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;
}

export function buildResearchProof({ launch, quote, research, thresholdUsdc, salt }: { launch: any; quote: any; research?: any; thresholdUsdc?: string | null; salt?: string }) {
  if (!quote?.ok || !quote?.quote?.usdcOutRaw) throw new Error("a fresh successful quote is required before freezing proof");
  const threshold = thresholdUsdc?.trim() ? decimalString(thresholdUsdc, 6, "Minimum USDC threshold") : null;
  const proof = {
    schemaVersion: "holdshort-research-proof-v1",
    type: "spcxc-market-watch",
    createdAtUtc: new Date().toISOString(),
    salt: salt ?? randomBytes(16).toString("hex"),
    event: {
      source: cleanString(launch?.source?.name) ?? "Launch Library 2.3.0",
      sourceUrl: cleanString(launch?.source?.url, 500),
      providerFilter: cleanString(launch?.source?.providerFilter, 300),
      launchId: cleanString(launch?.current?.launchId),
      missionId: cleanString(launch?.current?.missionId),
      name: cleanString(launch?.current?.name),
      status: cleanString(launch?.current?.status),
      scheduledUtc: cleanString(launch?.current?.scheduledUtc),
      upstreamUpdatedAt: cleanString(launch?.current?.upstreamUpdatedAt),
      comparisonStatus: cleanString(launch?.comparisonStatus),
      retrievedAt: cleanString(launch?.source?.retrievedAt ?? launch?.retrievedAt),
    },
    market: {
      chainId: String(quote.chainId),
      pool: quote.pool.pool,
      factory: quote.pool.factory,
      metaquoter: quote.metaquoter,
      tokenIn: quote.pool.token1,
      tokenOut: quote.pool.token0,
      blockNumber: quote.block.number,
      blockHash: quote.block.hash,
      blockTimestampUtc: quote.block.timestampUtc,
      inputToken: "SPCXc",
      inputAmount: quote.quote.tokenIn,
      inputAmountRaw: quote.quote.tokenInRaw,
      outputToken: "USDC",
      outputAmount: quote.quote.usdcOut,
      outputAmountRaw: quote.quote.usdcOutRaw,
      sqrtPriceX96After: quote.quote.sqrtPriceX96After,
      initializedTicksCrossed: String(quote.quote.initializedTicksCrossed),
      readAt: quote.readAt,
      expiresAt: quote.expiresAt,
    },
    researchMethodology: research ? {
      rulesVersion: research.rulesVersion ?? null,
      signal: research.assessment?.signal ?? null,
      direction: research.assessment?.direction ?? null,
      assessedAt: research.assessment?.assessedAt ?? null,
      baselineKind: research.assessment?.market?.baselineKind ?? null,
      noiseThresholdBps: research.assessment?.market?.noiseThresholdBps ?? null,
      forecastHorizonMinutes: 60,
      outcomeWindow: "minutes 60-65 after issuance; unavailable if no verified equal-size quote exists",
      scoring: "Directional calls are scored only from their frozen issuance quote. Event-comparison movement is separate.",
    } : null,
    watch: threshold ? { minimumUsdcOut: threshold, comparisonAtSave: compareThreshold(threshold, quote.quote.usdcOut) } : null,
    disclosures: [
      "Research snapshot only; no sale, trade execution, ownership proof or financial advice.",
      "An EAS timestamp later would prove only that this digest existed at that time.",
    ],
  };
  const canonical = canonicalJson(proof);
  const digest = keccak256(stringToHex(canonical));
  return { proof, canonicalJson: canonical, canonicalUtf8Length: Buffer.byteLength(canonical, "utf8"), digest };
}

function compareThreshold(threshold: string, quoted: string | null): "above" | "below" | "equal" | "unknown" {
  if (!quoted) return "unknown";
  const scale = 1_000_000n;
  const parse = (x: string) => {
    const [w, f = ""] = x.split(".");
    return BigInt(w) * scale + BigInt((f + "000000").slice(0, 6));
  };
  const a = parse(quoted);
  const b = parse(threshold);
  return a > b ? "above" : a < b ? "below" : "equal";
}

function sepoliaClient() {
  const configured = process.env.BASE_SEPOLIA_RPC_URL;
  const url: string = configured && (SEPOLIA_RPC_ALLOWLIST as readonly string[]).includes(configured) ? configured : SEPOLIA_RPC_ALLOWLIST[0];
  return { client: createPublicClient({ chain: baseSepolia, transport: http(url, { timeout: 10_000 }) }), rpcId: new URL(url).hostname };
}

export function digestCanonicalUtf8(canonical: string): `0x${string}` {
  return keccak256(stringToHex(canonical));
}

export async function easDigestStatus(digest: `0x${string}`) {
  const { client, rpcId } = sepoliaClient();
  const chainId = await client.getChainId();
  if (chainId !== EAS_SEPOLIA_CHAIN_ID) throw new Error(`wrong chain ${chainId}; EAS proof checks are limited to Base Sepolia ${EAS_SEPOLIA_CHAIN_ID}`);
  const [version, existing] = await Promise.all([
    client.readContract({ address: EAS_SEPOLIA_ADDRESS, abi: EAS_TIMESTAMP_ABI, functionName: "version" }),
    client.readContract({ address: EAS_SEPOLIA_ADDRESS, abi: EAS_TIMESTAMP_ABI, functionName: "getTimestamp", args: [digest] }),
  ]);
  return { chainId, rpcId, eas: EAS_SEPOLIA_ADDRESS, version, digest, existingTimestamp: String(existing), timestamped: BigInt(existing as bigint) !== 0n };
}

export async function simulateEasTimestamp(digest: `0x${string}`) {
  if (!/^0x[0-9a-fA-F]{64}$/.test(digest)) throw new Error("digest must be a bytes32 hex string");
  const { client, rpcId } = sepoliaClient();
  const chainId = await client.getChainId();
  if (chainId !== EAS_SEPOLIA_CHAIN_ID) throw new Error(`wrong chain ${chainId}; EAS proof preparation is limited to Base Sepolia ${EAS_SEPOLIA_CHAIN_ID}`);
  const [version, existing] = await Promise.all([
    client.readContract({ address: EAS_SEPOLIA_ADDRESS, abi: EAS_TIMESTAMP_ABI, functionName: "version" }),
    client.readContract({ address: EAS_SEPOLIA_ADDRESS, abi: EAS_TIMESTAMP_ABI, functionName: "getTimestamp", args: [digest] }),
  ]);
  if (BigInt(existing as bigint) !== 0n) {
    return {
      status: "already-timestamped" as const,
      chainId,
      eas: EAS_SEPOLIA_ADDRESS,
      version,
      digest,
      existingTimestamp: String(existing),
      simulation: null,
      note: "This digest already has an EAS timestamp. No duplicate is needed and nothing was broadcast.",
    };
  }
  const data = encodeFunctionData({ abi: EAS_TIMESTAMP_ABI, functionName: "timestamp", args: [digest] });
  const attributed = appendBuilderSuffixOnce(data) as `0x${string}`;
  const simulation = await client.call({ to: EAS_SEPOLIA_ADDRESS, data: attributed, value: 0n });
  if (!simulation.data || simulation.data === "0x") throw new Error("EAS timestamp simulation returned no data");
  return {
    status: "simulated-only" as const,
    chainId,
    rpcId,
    eas: EAS_SEPOLIA_ADDRESS,
    version,
    digest,
    existingTimestamp: "0",
    simulation: {
      method: "eth_call",
      valueWei: "0",
      to: EAS_SEPOLIA_ADDRESS,
      calldataWithoutBuilderSuffix: data,
      calldataWithBuilderSuffix: attributed,
      builderCodeAppendedExactlyOnce: attributed.toLowerCase().split(EXPECTED_SUFFIX.slice(2).toLowerCase()).length - 1 === 1,
      returnData: simulation.data,
      simulatedTimestamp: String(BigInt(simulation.data)),
    },
    note: "Simulation only. No signature, transaction, saved proof or explorer link exists yet.",
  };
}
