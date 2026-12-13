import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createPublicClient,
  decodeEventLog,
  formatUnits,
  getAddress,
  http,
  parseUnits,
  type Address,
} from "viem";
import { base } from "viem/chains";
import { cache } from "./cache.ts";
import { fetchCoinbaseCatalogue } from "./providers.ts";

/** Base Mainnet read-only market adapter. No wallet client, signer, approval
 * path or write method exists here. Quotes are eth_call simulations at one
 * pinned block and are never executable or guaranteed fills. */
export const BASE_CHAIN_ID = 8453;
export const USDC_ADDRESS = getAddress("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913");
export const CL_FACTORY_ADDRESS = getAddress("0x9CB220581b91b0C83223012FE69688b92aD07a76");
export const METAQUOTER_ADDRESS = getAddress("0x1dDfeC5058180C207F55BB77D95AcDd0d8227868");
export const SPCXC_ADDRESS = getAddress("0xb2000000000000000000007b9fcbd005511aCBd5");
export const SPCXC_USDC_POOL_ADDRESS = getAddress("0x880dB7Dda4407D99508574E680d067D1164B3cFE");
export const QUOTE_TTL_MS = 30_000;
const MAX_QUOTE_WHOLE_TOKEN = 1000;
const MIN_SQRT_RATIO_PLUS_ONE = 4295128740n;
const MAX_SQRT_RATIO_MINUS_ONE = 1461446703485210103287273052203988822378723970341n;

export interface MarketAsset {
  symbol: string;
  name: string;
  tokenAddress: Address;
  poolAddress: Address;
  tickSpacing: number;
  decimals: 8;
  enabled: boolean;
  watchOnlyReason: string | null;
  displayGroup: "space" | "aviation" | "related" | "internal";
  homepage: boolean;
  aerospaceNote: string | null;
}
export const MARKET_ASSETS: MarketAsset[] = [
  { symbol: "SPCXc", name: "Space Exploration Technologies Corp.", tokenAddress: getAddress("0xb2000000000000000000007b9fcbd005511aCBd5"), poolAddress: SPCXC_USDC_POOL_ADDRESS, tickSpacing: 10, decimals: 8, enabled: true, watchOnlyReason: null, displayGroup: "space", homepage: true, aerospaceNote: "Launch and space-systems evidence is asset-specific for SpaceX only." },
  { symbol: "RKLBc", name: "Rocket Lab Corporation", tokenAddress: getAddress("0xb200000000000000000000e8e50cbbb9a3861a3c"), poolAddress: getAddress("0xbd22fe454e744ded505eab1beb291a7457b383ba"), tickSpacing: 10, decimals: 8, enabled: false, watchOnlyReason: "Official issuer catalogue, token contract and factory pool were verified, but the complete two-way 1-token quote failed because the buy-side quote reverted during direct Base verification. Watch only; no price or practice action is shown.", displayGroup: "space", homepage: true, aerospaceNote: "Orbital launch and space systems company." },
  { symbol: "ASTSc", name: "AST SpaceMobile, Inc.", tokenAddress: getAddress("0xb200000000000000000000b1a29cf17a1819288a"), poolAddress: getAddress("0xe501c69fa9254fde5d49596bc836ed0a11e53438"), tickSpacing: 10, decimals: 8, enabled: false, watchOnlyReason: "Official issuer catalogue, token contract and factory pool were verified, but the complete two-way 1-token quote failed because the buy-side quote reverted during direct Base verification. Watch only; no price or practice action is shown.", displayGroup: "space", homepage: true, aerospaceNote: "Space-based cellular broadband company." },
  { symbol: "PLc", name: "Planet Labs PBC", tokenAddress: getAddress("0xb200000000000000000000cb6b2f4e33f0471556"), poolAddress: getAddress("0x0000000000000000000000000000000000000000"), tickSpacing: 10, decimals: 8, enabled: false, watchOnlyReason: "Official issuer catalogue and token contract were verified, but no USDC pool was found in the integrated Base concentrated-liquidity factory at the supported tick spacings checked. Research only; no price is displayed.", displayGroup: "space", homepage: true, aerospaceNote: "Earth-observation satellite company." },
  { symbol: "FLYc", name: "Firefly Aerospace Inc.", tokenAddress: getAddress("0xb2000000000000000000004fc7a0c25178a0d633"), poolAddress: getAddress("0x0000000000000000000000000000000000000000"), tickSpacing: 10, decimals: 8, enabled: false, watchOnlyReason: "Official issuer catalogue and token contract were verified, but no USDC pool was found in the integrated Base concentrated-liquidity factory at the supported tick spacings checked. Research only; no price is displayed.", displayGroup: "space", homepage: true, aerospaceNote: "Launch and lunar services company." },
  { symbol: "AALc", name: "American Airlines Group Inc.", tokenAddress: getAddress("0xb2000000000000000000004feb8d277dd14b08bb"), poolAddress: getAddress("0x0000000000000000000000000000000000000000"), tickSpacing: 10, decimals: 8, enabled: false, watchOnlyReason: "Official issuer catalogue and token contract were verified, but no USDC pool was found in the integrated Base concentrated-liquidity factory at the supported tick spacings checked. Research only; no price is displayed.", displayGroup: "aviation", homepage: true, aerospaceNote: "Airline operator; airport evidence remains separate from company financial evidence." },
  { symbol: "UALc", name: "United Airlines Holdings, Inc.", tokenAddress: getAddress("0xb200000000000000000000cdbf3e786ff34dbe51"), poolAddress: getAddress("0x0000000000000000000000000000000000000000"), tickSpacing: 10, decimals: 8, enabled: false, watchOnlyReason: "Official issuer catalogue and token contract were verified, but no USDC pool was found in the integrated Base concentrated-liquidity factory at the supported tick spacings checked. Research only; no price is displayed.", displayGroup: "aviation", homepage: true, aerospaceNote: "Airline operator; airport evidence remains separate from company financial evidence." },
  { symbol: "LUVc", name: "Southwest Airlines Company", tokenAddress: getAddress("0xb200000000000000000000d5c0393796e92fcab0"), poolAddress: getAddress("0x0000000000000000000000000000000000000000"), tickSpacing: 10, decimals: 8, enabled: false, watchOnlyReason: "Official issuer catalogue and token contract were verified, but no USDC pool was found in the integrated Base concentrated-liquidity factory at the supported tick spacings checked. Research only; no price is displayed.", displayGroup: "aviation", homepage: true, aerospaceNote: "Airline operator; airport evidence remains separate from company financial evidence." },
  { symbol: "BAc", name: "The Boeing Company", tokenAddress: getAddress("0xb200000000000000000000fd10d35a781efb5c2f"), poolAddress: getAddress("0x0000000000000000000000000000000000000000"), tickSpacing: 10, decimals: 8, enabled: false, watchOnlyReason: "Official issuer catalogue and token contract were verified, but no USDC pool was found in the integrated Base concentrated-liquidity factory at the supported tick spacings checked. Research only; no price is displayed.", displayGroup: "aviation", homepage: true, aerospaceNote: "Aircraft manufacturer with space and defence operations." },
  { symbol: "ACHRc", name: "Archer Aviation Inc.", tokenAddress: getAddress("0xb2000000000000000000008a494d531d88cf55d6"), poolAddress: getAddress("0x0000000000000000000000000000000000000000"), tickSpacing: 10, decimals: 8, enabled: false, watchOnlyReason: "Official issuer catalogue and token contract were verified, but no USDC pool was found in the integrated Base concentrated-liquidity factory at the supported tick spacings checked. Research only; no price is displayed.", displayGroup: "aviation", homepage: true, aerospaceNote: "Electric vertical-takeoff aviation company." },
  { symbol: "AMZNc", name: "Amazon.com Inc.", tokenAddress: getAddress("0xb200000000000000000000d9192b6b456483c2e8"), poolAddress: getAddress("0x532e0f46d1e528507fc9454d5847c231f23bddf6"), tickSpacing: 10, decimals: 8, enabled: true, watchOnlyReason: null, displayGroup: "related", homepage: true, aerospaceNote: "Related only through Amazon Leo satellite connectivity. Amazon does not own Blue Origin; no aerospace pure-play or investment signal is implied." },
  { symbol: "GOOGLc", name: "Alphabet Inc.", tokenAddress: getAddress("0xb2000000000000000000002d0ba3164cc74f58b7"), poolAddress: getAddress("0x16c70f04c3080a127486cdf5a4c33c066bbf47c3"), tickSpacing: 10, decimals: 8, enabled: true, watchOnlyReason: null, displayGroup: "related", homepage: true, aerospaceNote: "Related only through Wing aviation and drone delivery. This is broad diversified exposure, not a pure aerospace signal." },
  { symbol: "AAPLc", name: "Apple Inc.", tokenAddress: getAddress("0xb200000000000000000000c2e324d24d7eecd1fb"), poolAddress: getAddress("0xf5fcb9cdafce67d50afef298f88e709d2b946ba6"), tickSpacing: 10, decimals: 8, enabled: true, watchOnlyReason: null, displayGroup: "internal", homepage: false, aerospaceNote: null },
  { symbol: "MSFTc", name: "Microsoft Corporation", tokenAddress: getAddress("0xb200000000000000000000ab99cfa739e253872b"), poolAddress: getAddress("0x2740c0faab738f6e346e545fde02aef9b1a01ee7"), tickSpacing: 10, decimals: 8, enabled: true, watchOnlyReason: null, displayGroup: "internal", homepage: false, aerospaceNote: null },
  { symbol: "NVDAc", name: "NVIDIA Corporation", tokenAddress: getAddress("0xb20000000000000000000078ee7ce2fe4908108c"), poolAddress: getAddress("0xf668e21993f0acd7ab00bb1cfbaed0df28a3c8ec"), tickSpacing: 10, decimals: 8, enabled: true, watchOnlyReason: null, displayGroup: "internal", homepage: false, aerospaceNote: null },
  { symbol: "TSLAc", name: "Tesla Inc.", tokenAddress: getAddress("0xb2000000000000000000001e800a7f5189430cd0"), poolAddress: getAddress("0x7a33000372f3f028f074182ccb9d16cbeefbf920"), tickSpacing: 10, decimals: 8, enabled: true, watchOnlyReason: null, displayGroup: "internal", homepage: false, aerospaceNote: null },
];
export function marketAsset(symbolInput = "SPCXc"): MarketAsset {
  const symbol = symbolInput.trim();
  const asset = MARKET_ASSETS.find((x) => x.symbol.toLowerCase() === symbol.toLowerCase());
  if (!asset) throw new Error("Unsupported asset. Unsupported companies remain research-only.");
  return asset;
}
export function marketRegistry() {
  return MARKET_ASSETS.map((a) => ({
    ...a,
    poolExplorer: /^0x0{40}$/i.test(a.poolAddress) ? null : `https://basescan.org/address/${a.poolAddress}`,
    tokenExplorer: `https://basescan.org/address/${a.tokenAddress}`,
    verificationSource: "Official Coinbase tokenized-stocks catalogue plus direct Base token/factory/pool reads; see evidence/aerospace-market-verification.json for the dated aerospace verification.",
  }));
}

const RPC_ALLOWLIST = [
  { id: "base-rpc.publicnode.com", url: "https://base-rpc.publicnode.com" },
  { id: "mainnet.base.org", url: "https://mainnet.base.org" },
] as const;
function configuredRpcs() {
  const requested = process.env.BASE_MAINNET_RPC_URL;
  const rows = [...RPC_ALLOWLIST];
  if (requested) {
    const index = rows.findIndex((r) => r.url === requested);
    if (index > 0) rows.unshift(rows.splice(index, 1)[0]);
  }
  return rows;
}
type BaseReadClient = any;
const clients = new Map<string, BaseReadClient>();
function clientFor(url: string): BaseReadClient {
  const hit = clients.get(url);
  if (hit) return hit;
  const client = createPublicClient({ chain: base, transport: http(url, { timeout: 10_000 }) });
  clients.set(url, client);
  return client;
}

class QuoteDisputeError extends Error {
  constructor(message: string) { super(message); this.name = "QuoteDisputeError"; }
}
class QuoteRejectedError extends Error {
  constructor(message: string) { super(message); this.name = "QuoteRejectedError"; }
}

const FACTORY_ABI = [
  { type: "function", name: "getPool", stateMutability: "view", inputs: [{ type: "address" }, { type: "address" }, { type: "int24" }], outputs: [{ type: "address" }] },
  { type: "function", name: "isPool", stateMutability: "view", inputs: [{ type: "address" }], outputs: [{ type: "bool" }] },
] as const;
const POOL_ABI = [
  { type: "function", name: "factory", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "token0", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "token1", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "tickSpacing", stateMutability: "view", inputs: [], outputs: [{ type: "int24" }] },
  { type: "function", name: "liquidity", stateMutability: "view", inputs: [], outputs: [{ type: "uint128" }] },
  {
    type: "function", name: "slot0", stateMutability: "view", inputs: [], outputs: [
      { type: "uint160" }, { type: "int24" }, { type: "uint16" }, { type: "uint16" }, { type: "uint16" }, { type: "bool" },
    ],
  },
] as const;
const ERC20_METADATA_ABI = [
  { type: "function", name: "symbol", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
  { type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] },
] as const;
export const METAQUOTER_ABI = [
  {
    type: "function", name: "quoteExactInputSingleV3", stateMutability: "nonpayable", inputs: [
      { name: "pool", type: "address" }, { name: "tokenIn", type: "address" }, { name: "amountIn", type: "uint256" }, { name: "sqrtPriceLimitX96", type: "uint160" },
    ], outputs: [
      { name: "amountOut", type: "uint256" }, { name: "sqrtPriceX96After", type: "uint160" }, { name: "initializedTicksCrossed", type: "uint32" },
    ],
  },
  {
    type: "function", name: "quoteExactOutputSingleV3", stateMutability: "nonpayable", inputs: [
      { name: "pool", type: "address" }, { name: "tokenIn", type: "address" }, { name: "amountOut", type: "uint256" }, { name: "sqrtPriceLimitX96", type: "uint160" },
    ], outputs: [
      { name: "amountIn", type: "uint256" }, { name: "sqrtPriceX96After", type: "uint160" }, { name: "initializedTicksCrossed", type: "uint32" },
    ],
  },
] as const;
const SWAP_EVENT_ABI = [
  {
    type: "event", name: "Swap", inputs: [
      { name: "sender", type: "address", indexed: true }, { name: "recipient", type: "address", indexed: true },
      { name: "amount0", type: "int256", indexed: false }, { name: "amount1", type: "int256", indexed: false },
      { name: "sqrtPriceX96", type: "uint160", indexed: false }, { name: "liquidity", type: "uint128", indexed: false }, { name: "tick", type: "int24", indexed: false },
    ],
  },
] as const;
function sameAddress(a: unknown, b: string): boolean {
  return typeof a === "string" && a.toLowerCase() === b.toLowerCase();
}
function evidenceBundle(): any {
  const file = join(dirname(fileURLToPath(import.meta.url)), "base-evidence.json");
  return JSON.parse(readFileSync(file, "utf8"));
}

export function parseAssetQuantity(input: string, assetInput: string | MarketAsset = "SPCXc"): { amount: string; raw: bigint; asset: MarketAsset } {
  const asset = typeof assetInput === "string" ? marketAsset(assetInput) : assetInput;
  const amount = input.trim();
  if (!/^\d{1,4}(?:\.\d{1,8})?$/.test(amount)) throw new Error(`Enter a positive ${asset.symbol} amount with at most 8 decimal places`);
  const numeric = Number(amount);
  if (!Number.isFinite(numeric) || numeric <= 0) throw new Error(`${asset.symbol} amount must be positive`);
  if (numeric > MAX_QUOTE_WHOLE_TOKEN) throw new Error(`${asset.symbol} amount is capped at ${MAX_QUOTE_WHOLE_TOKEN} for this bounded read-only quote`);
  return { amount, raw: parseUnits(amount, asset.decimals), asset };
}
export function parseSpcxcQuantity(input: string) { return parseAssetQuantity(input, "SPCXc"); }

async function readStableMarketMetadata(client: any, blockNumber: bigint, asset: MarketAsset) {
  const chainId = await client.getChainId();
  if (chainId !== BASE_CHAIN_ID) throw new QuoteDisputeError(`wrong chain ${chainId}; market reads are limited to Base Mainnet ${BASE_CHAIN_ID}`);
  const contracts = [
    { address: CL_FACTORY_ADDRESS, abi: FACTORY_ABI, functionName: "getPool", args: [USDC_ADDRESS, asset.tokenAddress, asset.tickSpacing] },
    { address: CL_FACTORY_ADDRESS, abi: FACTORY_ABI, functionName: "isPool", args: [asset.poolAddress] },
    { address: asset.poolAddress, abi: POOL_ABI, functionName: "factory" },
    { address: asset.poolAddress, abi: POOL_ABI, functionName: "token0" },
    { address: asset.poolAddress, abi: POOL_ABI, functionName: "token1" },
    { address: asset.poolAddress, abi: POOL_ABI, functionName: "tickSpacing" },
    { address: asset.tokenAddress, abi: ERC20_METADATA_ABI, functionName: "symbol" },
    { address: asset.tokenAddress, abi: ERC20_METADATA_ABI, functionName: "decimals" },
    { address: USDC_ADDRESS, abi: ERC20_METADATA_ABI, functionName: "symbol" },
    { address: USDC_ADDRESS, abi: ERC20_METADATA_ABI, functionName: "decimals" },
  ] as any[];
  const [rows, tokenCode] = await Promise.all([
    client.multicall({ contracts, blockNumber, allowFailure: false }),
    client.getBytecode({ address: asset.tokenAddress, blockNumber }),
  ]);
  const [poolFromFactory, isPool, poolFactory, token0, token1, tickSpacing, tokenSymbol, tokenDecimals, usdcSymbol, usdcDecimals] = rows as any[];
  const errors: string[] = [];
  if (!sameAddress(poolFromFactory, asset.poolAddress)) errors.push("factory getPool does not resolve to the approved pool");
  if (isPool !== true) errors.push("factory does not recognise the approved pool");
  if (!sameAddress(poolFactory, CL_FACTORY_ADDRESS)) errors.push("pool factory mismatch");
  if (!sameAddress(token0, USDC_ADDRESS)) errors.push("pool token0 is not USDC");
  if (!sameAddress(token1, asset.tokenAddress)) errors.push(`pool token1 is not ${asset.symbol}`);
  if (Number(tickSpacing) !== asset.tickSpacing) errors.push("pool tick spacing mismatch");
  if (tokenSymbol !== asset.symbol || Number(tokenDecimals) !== asset.decimals) errors.push(`${asset.symbol} symbol/decimals mismatch`);
  if (usdcSymbol !== "USDC" || Number(usdcDecimals) !== 6) errors.push("USDC symbol/decimals mismatch");
  if (!tokenCode || tokenCode === "0x") errors.push(`${asset.symbol} has no code at the approved address`);
  if (errors.length) throw new QuoteDisputeError(errors.join("; "));
  return {
    validatedAtBlock: blockNumber.toString(),
    chainId,
    factory: CL_FACTORY_ADDRESS,
    pool: asset.poolAddress,
    token0: USDC_ADDRESS,
    token1: asset.tokenAddress,
    tickSpacing: asset.tickSpacing,
    token0Symbol: usdcSymbol,
    token0Decimals: Number(usdcDecimals),
    token1Symbol: tokenSymbol,
    token1Decimals: Number(tokenDecimals),
    tokenCodeLengthHex: tokenCode ? (tokenCode.length - 2) / 2 : 0,
    tokenCodeNote: tokenCode === "0xef" ? `${asset.symbol} exposes compact/proxy-style code 0xef; ordinary Solidity runtime length is not assumed.` : "non-empty runtime code",
  };
}

async function stableMarketMetadata(client: any, rpcUrl: string, blockNumber: bigint, asset: MarketAsset) {
  let host = "primary";
  try { host = new URL(rpcUrl).hostname; } catch { /* bounded fallback label only */ }
  return cache.get(`market-static:${host}:${asset.symbol}`, 10 * 60 * 1000, "base-rpc", () => readStableMarketMetadata(client, blockNumber, asset));
}

async function readDynamicPoolState(client: any, blockNumber: bigint, asset: MarketAsset) {
  const [liquidity, slot0] = await client.multicall({
    contracts: [
      { address: asset.poolAddress, abi: POOL_ABI, functionName: "liquidity" },
      { address: asset.poolAddress, abi: POOL_ABI, functionName: "slot0" },
    ],
    blockNumber,
    allowFailure: false,
  }) as any[];
  const errors: string[] = [];
  if (BigInt(liquidity) <= 0n) errors.push("pool reports zero active liquidity");
  if (Array.isArray(slot0) && slot0[5] !== true) errors.push("pool slot0 reports locked state");
  if (errors.length) throw new QuoteDisputeError(errors.join("; "));
  return {
    liquidity: BigInt(liquidity).toString(),
    sqrtPriceX96: Array.isArray(slot0) ? BigInt(slot0[0]).toString() : null,
    tick: Array.isArray(slot0) ? Number(slot0[1]) : null,
  };
}

async function verifyChainAndPool(client: any, rpcUrl: string, blockNumber: bigint, asset: MarketAsset) {
  const [stable, dynamic] = await Promise.all([
    stableMarketMetadata(client, rpcUrl, blockNumber, asset),
    readDynamicPoolState(client, blockNumber, asset),
  ]);
  return { ...stable, ...dynamic, dynamicStateBlock: blockNumber.toString() };
}

async function readSellQuoteAt(client: any, blockNumber: bigint, amountInRaw: bigint, asset: MarketAsset) {
  const result = await client.readContract({
    address: METAQUOTER_ADDRESS,
    abi: METAQUOTER_ABI,
    functionName: "quoteExactInputSingleV3",
    args: [asset.poolAddress, asset.tokenAddress, amountInRaw, 0n],
    blockNumber,
  });
  const [amountOut, sqrtPriceX96After, initializedTicksCrossed] = result as readonly [bigint, bigint, number];
  const directionalExtreme = MAX_SQRT_RATIO_MINUS_ONE;
  return {
    amountOutRaw: amountOut,
    sqrtPriceX96After,
    initializedTicksCrossed: Number(initializedTicksCrossed),
    directionalExtreme: directionalExtreme.toString(),
    fullConsumptionUncertain: sqrtPriceX96After >= directionalExtreme,
    zeroForOne: false,
  };
}
async function readBuyQuoteAt(client: any, blockNumber: bigint, amountOutRaw: bigint, asset: MarketAsset) {
  const result = await client.readContract({
    address: METAQUOTER_ADDRESS,
    abi: METAQUOTER_ABI,
    functionName: "quoteExactOutputSingleV3",
    args: [asset.poolAddress, USDC_ADDRESS, amountOutRaw, 0n],
    blockNumber,
  });
  const [amountIn, sqrtPriceX96After, initializedTicksCrossed] = result as readonly [bigint, bigint, number];
  const directionalExtreme = MIN_SQRT_RATIO_PLUS_ONE;
  return {
    amountInRaw: amountIn,
    sqrtPriceX96After,
    initializedTicksCrossed: Number(initializedTicksCrossed),
    directionalExtreme: directionalExtreme.toString(),
    fullConsumptionUncertain: sqrtPriceX96After <= directionalExtreme,
    zeroForOne: true,
  };
}
function publicBuyRows(amount: string, amountOutRaw: bigint, quote: Awaited<ReturnType<typeof readBuyQuoteAt>>) {
  const usdcCost = formatUnits(quote.amountInRaw, 6);
  const rateRaw = quote.amountInRaw * 100_000_000n / amountOutRaw;
  return {
    tokenOut: amount,
    tokenOutRaw: amountOutRaw.toString(),
    usdcCost: quote.fullConsumptionUncertain ? null : usdcCost,
    usdcCostRaw: quote.fullConsumptionUncertain ? null : quote.amountInRaw.toString(),
    effectiveUsdcPerToken: quote.fullConsumptionUncertain ? null : formatUnits(rateRaw, 6),
    sqrtPriceX96After: quote.sqrtPriceX96After.toString(),
    initializedTicksCrossed: quote.initializedTicksCrossed,
    fullConsumptionUncertain: quote.fullConsumptionUncertain,
  };
}
function publicSellRows(amount: string, amountInRaw: bigint, quote: Awaited<ReturnType<typeof readSellQuoteAt>>) {
  const usdcOut = formatUnits(quote.amountOutRaw, 6);
  const rateRaw = quote.amountOutRaw * 100_000_000n / amountInRaw;
  return {
    tokenIn: amount,
    tokenInRaw: amountInRaw.toString(),
    usdcOut: quote.fullConsumptionUncertain ? null : usdcOut,
    usdcOutRaw: quote.fullConsumptionUncertain ? null : quote.amountOutRaw.toString(),
    effectiveUsdcPerToken: quote.fullConsumptionUncertain ? null : formatUnits(rateRaw, 6),
    sqrtPriceX96After: quote.sqrtPriceX96After.toString(),
    initializedTicksCrossed: quote.initializedTicksCrossed,
    fullConsumptionUncertain: quote.fullConsumptionUncertain,
  };
}

export interface QuoteResult {
  ok: true;
  chainId: number;
  asset: { symbol: string; name: string; tokenAddress: Address; poolAddress: Address; decimals: number };
  rpc: { primary: string; crossCheck: string | null; crossCheckStatus: "matched" | "unavailable" };
  block: { number: string; hash: string; timestampUtc: string; ageSecondsAtRead: number };
  pool: Awaited<ReturnType<typeof verifyChainAndPool>>;
  metaquoter: string;
  quote: ReturnType<typeof publicSellRows> & { buy: ReturnType<typeof publicBuyRows>; differenceUsdc: string | null; differenceUsdcRaw: string | null };
  comparison: Array<ReturnType<typeof publicSellRows>>;
  readAt: string;
  expiresAt: string;
  staleAfterSeconds: number;
  warnings: string[];
  source: { poolExplorer: string; tokenExplorer: string; blockExplorer: string; method: "eth_call Metaquoter two-way exact quotes" };
}

export function validateTwoWayQuoteValues(input: { sellUsdcRaw: string | null; buyUsdcRaw: string | null; sellUncertain: boolean; buyUncertain: boolean; blockTimestampSeconds: number; nowMs?: number; enforceFreshness?: boolean }) {
  const nowMs = input.nowMs ?? Date.now();
  const enforceFreshness = input.enforceFreshness ?? true;
  if (input.sellUncertain || input.buyUncertain) throw new QuoteRejectedError("quote reached a directional price boundary; full input/output consumption is uncertain");
  if (!input.sellUsdcRaw || !input.buyUsdcRaw || BigInt(input.sellUsdcRaw) <= 0n || BigInt(input.buyUsdcRaw) <= 0n) throw new QuoteRejectedError("zero or missing quote side");
  if (BigInt(input.buyUsdcRaw) < BigInt(input.sellUsdcRaw)) throw new QuoteRejectedError("crossed quote: buy cost is below same-size sell proceeds");
  const blockMs = input.blockTimestampSeconds * 1000;
  if (blockMs > nowMs + 60_000) throw new QuoteRejectedError("future-dated chain block rejected");
  if (enforceFreshness && blockMs + QUOTE_TTL_MS < nowMs) throw new QuoteRejectedError("quoted block is already outside the 30-second freshness window");
}

export function assertMarketCrosscheckAgreement(input: { chainId: number; primaryBlockHash: string; crossBlockHash?: string | null; token0: unknown; token1: unknown; expectedToken1: string; sellAmountA: bigint; sellAmountB: bigint; sellSqrtA: bigint; sellSqrtB: bigint; buyAmountA: bigint; buyAmountB: bigint; buySqrtA: bigint; buySqrtB: bigint }) {
  if (input.chainId !== BASE_CHAIN_ID) throw new QuoteDisputeError("cross-check RPC is on the wrong chain");
  if (input.crossBlockHash?.toLowerCase() !== input.primaryBlockHash.toLowerCase()) throw new QuoteDisputeError("same block number has inconsistent hashes across RPCs");
  if (!sameAddress(input.token0, USDC_ADDRESS) || !sameAddress(input.token1, input.expectedToken1)) throw new QuoteDisputeError("cross-check pool token pair mismatch");
  if (input.sellAmountA !== input.sellAmountB || input.sellSqrtA !== input.sellSqrtB) throw new QuoteDisputeError("cross-check sell amount mismatch at identical block");
  if (input.buyAmountA !== input.buyAmountB || input.buySqrtA !== input.buySqrtB) throw new QuoteDisputeError("cross-check buy amount mismatch at identical block");
}

function rejectInvalidQuote(sell: ReturnType<typeof publicSellRows>, buy: ReturnType<typeof publicBuyRows>, block: any, enforceFreshness = true) {
  validateTwoWayQuoteValues({
    sellUsdcRaw: sell.usdcOutRaw,
    buyUsdcRaw: buy.usdcCostRaw,
    sellUncertain: sell.fullConsumptionUncertain,
    buyUncertain: buy.fullConsumptionUncertain,
    blockTimestampSeconds: Number(block.timestamp),
    enforceFreshness,
  });
}

async function quoteFreshUncached(asset: MarketAsset, amountInput: string): Promise<QuoteResult> {
  if (!asset.enabled) throw new QuoteRejectedError(asset.watchOnlyReason ?? `${asset.symbol} is watch-only`);
  const { amount, raw: amountInRaw } = parseAssetQuantity(amountInput, asset);
  const [primary, secondary] = configuredRpcs();
  const client = clientFor(primary.url);
  const block = await client.getBlock({ blockTag: "latest" });
  const ageSecondsAtRead = Math.max(0, Math.floor(Date.now() / 1000 - Number(block.timestamp)));
  if (!block.hash || !block.number) throw new Error("latest block missing hash/number");
  const warnings: string[] = [];
  // Comparison sizes are intentionally not fetched in the hot path. Request
  // another size through the same independently verified quote route instead.
  const comparison: Array<ReturnType<typeof publicSellRows>> = [];
  const checkClient = secondary ? clientFor(secondary.url) : null;
  const crossPromise = checkClient ? (async () => {
    try {
      const [checkBlock, checkChainId, checkToken0, checkToken1, checkSell, checkBuy] = await Promise.all([
        checkClient.getBlock({ blockNumber: block.number }),
        checkClient.getChainId(),
        checkClient.readContract({ address: asset.poolAddress, abi: POOL_ABI, functionName: "token0", blockNumber: block.number }),
        checkClient.readContract({ address: asset.poolAddress, abi: POOL_ABI, functionName: "token1", blockNumber: block.number }),
        readSellQuoteAt(checkClient, block.number, amountInRaw, asset),
        readBuyQuoteAt(checkClient, block.number, amountInRaw, asset),
      ]);
      return { checkBlock, checkChainId, checkToken0, checkToken1, checkSell, checkBuy };
    } catch (error) {
      if (error instanceof QuoteDisputeError) throw error;
      return null;
    }
  })() : Promise.resolve(null);
  const [pool, sellRaw, buyRaw, cross] = await Promise.all([
    verifyChainAndPool(client, primary.url, block.number, asset),
    readSellQuoteAt(client, block.number, amountInRaw, asset),
    readBuyQuoteAt(client, block.number, amountInRaw, asset),
    crossPromise,
  ]);
  const sellQuote = publicSellRows(amount, amountInRaw, sellRaw);
  const buy = publicBuyRows(amount, amountInRaw, buyRaw);
  rejectInvalidQuote(sellQuote, buy, block);
  const differenceRaw = sellQuote.usdcOutRaw && buy.usdcCostRaw ? (BigInt(buy.usdcCostRaw) - BigInt(sellQuote.usdcOutRaw)).toString() : null;
  const quote = Object.assign(sellQuote, {
    buy,
    differenceUsdc: differenceRaw !== null ? formatUnits(BigInt(differenceRaw), 6) : null,
    differenceUsdcRaw: differenceRaw,
  });
  let crossCheckStatus: QuoteResult["rpc"]["crossCheckStatus"] = "unavailable";
  if (cross) {
    assertMarketCrosscheckAgreement({
      chainId: cross.checkChainId,
      primaryBlockHash: block.hash,
      crossBlockHash: cross.checkBlock.hash,
      token0: cross.checkToken0,
      token1: cross.checkToken1,
      expectedToken1: asset.tokenAddress,
      sellAmountA: BigInt(quote.usdcOutRaw ?? "0"),
      sellAmountB: cross.checkSell.amountOutRaw,
      sellSqrtA: BigInt(quote.sqrtPriceX96After),
      sellSqrtB: cross.checkSell.sqrtPriceX96After,
      buyAmountA: BigInt(quote.buy.usdcCostRaw ?? "0"),
      buyAmountB: cross.checkBuy.amountInRaw,
      buySqrtA: BigInt(quote.buy.sqrtPriceX96After),
      buySqrtB: cross.checkBuy.sqrtPriceX96After,
    });
    crossCheckStatus = "matched";
  } else if (secondary) {
    warnings.push("Second direct RPC cross-check unavailable. Primary pinned-block read is labelled accordingly.");
  }
  const readAt = new Date().toISOString();
  const blockExpiryMs = Math.min(Date.now() + QUOTE_TTL_MS, (Number(block.timestamp) + QUOTE_TTL_MS / 1000) * 1000);
  return {
    ok: true,
    chainId: BASE_CHAIN_ID,
    asset: { symbol: asset.symbol, name: asset.name, tokenAddress: asset.tokenAddress, poolAddress: asset.poolAddress, decimals: asset.decimals },
    rpc: { primary: primary.id, crossCheck: secondary?.id ?? null, crossCheckStatus },
    block: { number: block.number.toString(), hash: block.hash, timestampUtc: new Date(Number(block.timestamp) * 1000).toISOString(), ageSecondsAtRead },
    pool,
    metaquoter: METAQUOTER_ADDRESS,
    quote,
    comparison,
    readAt,
    expiresAt: new Date(blockExpiryMs).toISOString(),
    staleAfterSeconds: QUOTE_TTL_MS / 1000,
    warnings,
    source: {
      poolExplorer: `https://basescan.org/address/${asset.poolAddress}`,
      tokenExplorer: `https://basescan.org/address/${asset.tokenAddress}`,
      blockExplorer: `https://basescan.org/block/${block.number}`,
      method: "eth_call Metaquoter two-way exact quotes",
    },
  };
}

function assertFreshQuote(q: QuoteResult): QuoteResult {
  if (Date.now() >= Date.parse(q.expiresAt)) {
    cache.delete(`${q.asset.symbol}:quote:${q.quote.tokenIn}`);
    throw new QuoteRejectedError("quote expired; refresh required");
  }
  return q;
}
export async function getAssetQuote(symbol: string, amountInput: string): Promise<QuoteResult> {
  const asset = marketAsset(symbol);
  if (!asset.enabled) throw new Error(`${asset.symbol} is watch-only: ${asset.watchOnlyReason ?? "complete verified two-way market access is unavailable"}`);
  const { amount } = parseAssetQuantity(amountInput, asset);
  const q = await cache.get(`${asset.symbol}:quote:${amount}`, 2_000, "base-rpc", () => quoteFreshUncached(asset, amount));
  return assertFreshQuote(q);
}
export async function getSpcxcQuote(amountInput: string): Promise<QuoteResult> { return getAssetQuote("SPCXc", amountInput); }

export async function revalidateTwoWayQuoteAtBlock(amountInput: string, blockNumber: string | bigint, expectedBlockHash?: string, symbol = "SPCXc") {
  const asset = marketAsset(symbol);
  const { raw } = parseAssetQuantity(amountInput, asset);
  const [primary, secondary] = configuredRpcs();
  const client = clientFor(primary.url);
  const bn = BigInt(blockNumber);
  const [block, sell, buy] = await Promise.all([
    client.getBlock({ blockNumber: bn }),
    readSellQuoteAt(client, bn, raw, asset),
    readBuyQuoteAt(client, bn, raw, asset),
  ]);
  if (!block.hash) throw new Error("pinned block hash unavailable");
  if (expectedBlockHash && block.hash.toLowerCase() !== expectedBlockHash.toLowerCase()) throw new QuoteDisputeError("pinned block hash changed; quote ticket is invalid");
  const sellRow = publicSellRows(amountInput, raw, sell);
  const buyRow = publicBuyRows(amountInput, raw, buy);
  rejectInvalidQuote(sellRow, buyRow, block, false);
  if (secondary) {
    const checkClient = clientFor(secondary.url);
    const [checkBlock, checkSell, checkBuy] = await Promise.all([
      checkClient.getBlock({ blockNumber: bn }),
      readSellQuoteAt(checkClient, bn, raw, asset),
      readBuyQuoteAt(checkClient, bn, raw, asset),
    ]);
    assertMarketCrosscheckAgreement({
      chainId: BASE_CHAIN_ID,
      primaryBlockHash: block.hash,
      crossBlockHash: checkBlock.hash,
      token0: USDC_ADDRESS,
      token1: asset.tokenAddress,
      expectedToken1: asset.tokenAddress,
      sellAmountA: sell.amountOutRaw,
      sellAmountB: checkSell.amountOutRaw,
      sellSqrtA: sell.sqrtPriceX96After,
      sellSqrtB: checkSell.sqrtPriceX96After,
      buyAmountA: buy.amountInRaw,
      buyAmountB: checkBuy.amountInRaw,
      buySqrtA: buy.sqrtPriceX96After,
      buySqrtB: checkBuy.sqrtPriceX96After,
    });
  }
  return {
    blockNumber: bn.toString(),
    blockHash: block.hash,
    sellUsdcRaw: sell.amountOutRaw.toString(),
    sellSqrtPriceX96After: sell.sqrtPriceX96After.toString(),
    buyUsdcRaw: buy.amountInRaw.toString(),
    buySqrtPriceX96After: buy.sqrtPriceX96After.toString(),
    sellFullConsumptionUncertain: sell.fullConsumptionUncertain,
    buyFullConsumptionUncertain: buy.fullConsumptionUncertain,
  };
}

export async function verifyHistoricalSwap() {
  const evidence = evidenceBundle();
  const record = evidence.record;
  const [primary] = configuredRpcs();
  const client = clientFor(primary.url);
  const receipt = await client.getTransactionReceipt({ hash: record.transactionHash as `0x${string}` });
  if (receipt.status !== "success") throw new Error("historical swap transaction did not succeed");
  if (receipt.blockNumber !== BigInt(record.block)) throw new Error("historical swap block mismatch");
  const log = receipt.logs[Number(record.logIndex)];
  if (!log) throw new Error("historical swap log missing at recorded index");
  if (!sameAddress(log.address, SPCXC_USDC_POOL_ADDRESS)) throw new Error("historical swap was not emitted by the verified pool");
  const decoded = decodeEventLog({ abi: SWAP_EVENT_ABI, data: log.data, topics: log.topics });
  if (decoded.eventName !== "Swap") throw new Error("historical log is not a pool Swap event");
  const args = decoded.args as any;
  const amount0 = BigInt(args.amount0);
  const amount1 = BigInt(args.amount1);
  if (amount0 >= 0n || amount1 <= 0n) throw new Error("historical log direction is not SPCXc in / USDC out");
  const spcxcIn = formatUnits(amount1, 8);
  const usdcOut = formatUnits(-amount0, 6);
  const matchesFixture = spcxcIn === record.spcxcIn && usdcOut === record.usdcOut;
  return {
    label: "Public market activity · independent of Hold Short",
    transactionHash: record.transactionHash,
    blockNumber: receipt.blockNumber.toString(),
    blockHash: receipt.blockHash,
    utc: record.utc,
    logIndex: Number(record.logIndex),
    emittingPool: getAddress(log.address),
    spcxcIn,
    usdcOut,
    amount0Raw: amount0.toString(),
    amount1Raw: amount1.toString(),
    status: receipt.status,
    matchesRecordedEvidence: matchesFixture,
    explorer: `https://basescan.org/tx/${record.transactionHash}`,
    warning: "Independent third-party public activity. Never counted as Hold Short usage or traction.",
  };
}

export async function verifyHistoricalQuoteRegression() {
  const evidence = evidenceBundle();
  const [primary] = configuredRpcs();
  const client = clientFor(primary.url);
  const blockNumber = BigInt(evidence.block);
  const amount = parseUnits("20", 8);
  const q = await readSellQuoteAt(client, blockNumber, amount, marketAsset("SPCXc"));
  const actual = q.amountOutRaw.toString();
  const expected = evidence.quotes.find((x: any) => x.spcxc === 20)?.rawResult?.[0];
  return {
    blockNumber: evidence.block.toString(),
    expectedUsdcRaw: String(expected),
    actualUsdcRaw: actual,
    matchesRecordedEvidence: actual === String(expected),
    note: "Historical regression read only. Production quotes are recalculated at runtime and never use this as a fallback.",
  };
}
export async function verifyTwoWayHistoricalRegression() {
  const [primary] = configuredRpcs();
  const client = clientFor(primary.url);
  const blockNumber = 69532995n;
  const expectedHash = "0x2cfea32ed088c7d9875dd38a4c6a34e7037b5dd9e4b74e1f23e831fa6eac54ae";
  const block = await client.getBlock({ blockNumber });
  const amount = parseUnits("20", 8);
  const asset = marketAsset("SPCXc");
  const [sell, buy] = await Promise.all([readSellQuoteAt(client, blockNumber, amount, asset), readBuyQuoteAt(client, blockNumber, amount, asset)]);
  return {
    blockNumber: blockNumber.toString(),
    expectedBlockHash: expectedHash,
    actualBlockHash: block.hash,
    blockHashMatches: block.hash?.toLowerCase() === expectedHash,
    sell: { expectedUsdcRaw: "2891269551", actualUsdcRaw: sell.amountOutRaw.toString(), matchesRecordedEvidence: sell.amountOutRaw.toString() === "2891269551" },
    buy: { expectedUsdcRaw: "2892540857", actualUsdcRaw: buy.amountInRaw.toString(), matchesRecordedEvidence: buy.amountInRaw.toString() === "2892540857" },
    note: "Dated two-way regression only. Current production quotes are never derived from these values.",
  };
}

export async function getAssetMarketSnapshot(symbol = "SPCXc") {
  const asset = marketAsset(symbol);
  if (!asset.enabled) {
    return { mode: "watch-only" as const, chainId: BASE_CHAIN_ID, generatedAt: new Date().toISOString(), asset, reason: asset.watchOnlyReason, disclosure: "Research/watch only. No practice order is enabled for this asset." };
  }
  return cache.get(`${asset.symbol}:market-snapshot`, 10_000, "base-rpc", async () => {
    const [quote20, catalogue] = await Promise.all([getAssetQuote(asset.symbol, "20"), fetchCoinbaseCatalogue()]);
    const token = catalogue.tokens.find((t) => t.symbol === asset.symbol && t.address?.toLowerCase() === asset.tokenAddress.toLowerCase());
    const navAgeSeconds = token?.navPriceUpdatedAt ? Math.max(0, Math.floor((Date.now() - Date.parse(token.navPriceUpdatedAt)) / 1000)) : null;
    const warnings = [...quote20.warnings];
    if (!token) warnings.push("Coinbase catalogue row unavailable or mismatched; pause state cannot be independently confirmed.");
    return {
      mode: "live" as const,
      chainId: BASE_CHAIN_ID,
      generatedAt: new Date().toISOString(),
      asset: {
        symbol: asset.symbol,
        name: asset.name,
        address: asset.tokenAddress,
        poolAddress: asset.poolAddress,
        decimals: asset.decimals,
        catalogueMatchedByAddress: Boolean(token),
        catalogueMode: catalogue.mode,
        catalogueRetrievedAt: catalogue.retrievedAt,
        multiplier: token?.multiplier ?? null,
        pausedFeatures: token?.pausedFeatures ?? [],
        pausedFeaturesKnown: Array.isArray((token?.raw as any)?.paused_features),
        navPrice: token?.navPrice ?? null,
        navPriceUpdatedAt: token?.navPriceUpdatedAt ?? null,
        navAgeSeconds,
        navStale: navAgeSeconds === null ? true : navAgeSeconds > 6 * 3600,
        adjustedUnitsNote: "Raw token units use 8 decimals. Coinbase multiplier/reference value are issuer metadata; NAV is reference-only and never used as the trading quote.",
      },
      quote20,
      warnings,
      disclosure: "Read-only market intelligence. One allowlisted pool, eth_call estimate before network fees. No best-price, execution, ownership, eligibility or guaranteed-fill claim.",
    };
  });
}
export async function getSpcxcMarketSnapshot() { return getAssetMarketSnapshot("SPCXc"); }

export async function readAssetBalance(symbol: string, address: Address) {
  const asset = marketAsset(symbol);
  const [primary] = configuredRpcs();
  const client = clientFor(primary.url);
  if ((await client.getChainId()) !== BASE_CHAIN_ID) throw new Error("wrong chain");
  const [balance, decimals, tokenSymbol] = await Promise.all([
    client.readContract({ address: asset.tokenAddress, abi: [...ERC20_METADATA_ABI, { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ type: "address" }], outputs: [{ type: "uint256" }] }] as any, functionName: "balanceOf", args: [address] }),
    client.readContract({ address: asset.tokenAddress, abi: ERC20_METADATA_ABI, functionName: "decimals" }),
    client.readContract({ address: asset.tokenAddress, abi: ERC20_METADATA_ABI, functionName: "symbol" }),
  ]);
  return { address, symbol: tokenSymbol, rawUnits: String(balance), units: formatUnits(BigInt(balance as bigint), Number(decimals)), decimals: Number(decimals) };
}
export async function readSpcxcBalance(address: Address) { return readAssetBalance("SPCXc", address); }
