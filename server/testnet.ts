import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Keystore } from "ox";
import {
  createPublicClient,
  encodeAbiParameters,
  formatUnits,
  getAddress,
  hashTypedData,
  http,
  isAddress,
  keccak256,
  parseAbiParameters,
  parseEventLogs,
  stringToHex,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount, privateKeyToAddress } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import { getAssetQuote, marketAsset, parseAssetQuantity } from "./baseMarket.ts";
import { dataDir } from "./paths.ts";

/** Base Sepolia practice settlement service. The server never holds or uses a
 * user key. It only signs exact server-recomputed reference terms with the
 * isolated incident-verifier test key. User wallets send every transaction. */
export const BASE_SEPOLIA_CHAIN_ID = 84532;
export const OFFICIAL_TEST_USDC = getAddress("0x036CbD53842c5426634e7929541eC2318f3dCF7e");
export const PRACTICE_ASSET_SYMBOL = "SPCXc";
export const PRACTICE_ASSET_ID = keccak256(stringToHex("SPCXc"));
export const MAX_POSITION_UNITS_RAW = 100_000_000n; // 1 SPCXc, 8 decimals
export const TESTNET_DOMAIN_NAME = "HoldShortPractice";
export const TESTNET_DOMAIN_VERSION = "1";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const deploymentDir = process.env.HOLDSHORT_TESTNET_DEPLOYMENT_DIR ?? join(root, "deployments");
const manifestFile = join(deploymentDir, "base-sepolia-practice.json");
const storeFile = join(dataDir(root), "testnet-v1.json");

export { ERC20_MIN_ABI, PRACTICE_ABI } from "../src/lib/testnetAbi.ts";
import { ERC20_MIN_ABI, PRACTICE_ABI } from "../src/lib/testnetAbi.ts";

export interface TestnetManifest {
  version: 1;
  chainId: 84532;
  contractAddress: Address;
  usdcAddress: Address;
  attestor: Address;
  deployer: Address;
  deploymentTxHash: Hex;
  deploymentBlock: string;
  bytecodeDigest: string;
  constructorDigest: string;
  maxPositionUnitsRaw: string;
  seededReserveRaw: string;
  createdAt: string;
}
interface QuoteRecord {
  orderId: Hex;
  wallet: Address;
  assetId: Hex;
  side: 1 | 2;
  quantity: string;
  assetUnitsRaw: string;
  usdcAmountRaw: string;
  referenceChainId: string;
  referenceBlockNumber: string;
  referenceBlockHash: Hex;
  quoteNonce: string;
  positionGeneration: string;
  issuedAt: number;
  expiresAt: number;
  signature: Hex;
  quoteDigest: Hex;
  createdAt: string;
  marketExpiresAt: string;
}
interface TestnetStore {
  version: 1;
  nextNonceByWallet: Record<string, string>;
  quotes: Record<string, QuoteRecord>;
}
function emptyStore(): TestnetStore { return { version: 1, nextNonceByWallet: {}, quotes: {} }; }
function readStore(): TestnetStore {
  if (!existsSync(storeFile)) return emptyStore();
  try {
    const parsed = JSON.parse(readFileSync(storeFile, "utf8")) as TestnetStore;
    if (parsed.version !== 1 || !parsed.nextNonceByWallet || !parsed.quotes) throw new Error("schema invalid");
    return parsed;
  } catch (error) {
    throw new Error(`testnet quote store unreadable; recovery required. ${error instanceof Error ? error.message : ""}`);
  }
}
function writeStore(store: TestnetStore) {
  mkdirSync(dirname(storeFile), { recursive: true });
  const tmp = `${storeFile}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(store, null, 2), { mode: 0o600 });
  renameSync(tmp, storeFile);
}
let chainStore: Promise<unknown> = Promise.resolve();
const testnetLockFile = `${storeFile}.lock`;
function lockPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}
async function acquireTestnetFileLock() {
  mkdirSync(dirname(testnetLockFile), { recursive: true });
  const started = Date.now();
  for (;;) {
    try {
      const fd = openSync(testnetLockFile, "wx");
      writeFileSync(fd, JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }));
      closeSync(fd);
      return;
    } catch (error: any) {
      if (error?.code !== "EEXIST") throw error;
      try {
        const row = JSON.parse(readFileSync(testnetLockFile, "utf8")) as { pid?: number };
        if (row.pid && row.pid !== process.pid && !lockPidAlive(row.pid)) unlinkSync(testnetLockFile);
      } catch { /* corrupted lock remains fail-closed until timeout */ }
      if (Date.now() - started > 20_000) throw new Error("testnet quote store is locked by another writer or stale lock; recovery required");
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
}
async function withTestnetStoreLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = chainStore.catch(() => undefined).then(async () => {
    await acquireTestnetFileLock();
    try { return await fn(); }
    finally { try { unlinkSync(testnetLockFile); } catch { /* already removed by stale-lock recovery is not safe to ignore */ } }
  });
  chainStore = run;
  return run;
}

export function readTestnetManifest(): TestnetManifest | null {
  try {
    if (!existsSync(manifestFile)) return null;
    const parsed = JSON.parse(readFileSync(manifestFile, "utf8")) as TestnetManifest;
    const hex64 = /^[0-9a-f]{64}$/i, hexHash = /^0x[0-9a-f]{64}$/i, digits = /^[0-9]+$/;
    const valid = parsed.version === 1 && parsed.chainId === BASE_SEPOLIA_CHAIN_ID && isAddress(parsed.contractAddress) && isAddress(parsed.usdcAddress) && isAddress(parsed.attestor) && isAddress(parsed.deployer) && parsed.usdcAddress === OFFICIAL_TEST_USDC && hexHash.test(parsed.deploymentTxHash) && digits.test(parsed.deploymentBlock) && hex64.test(parsed.bytecodeDigest) && hex64.test(parsed.constructorDigest) && parsed.maxPositionUnitsRaw === MAX_POSITION_UNITS_RAW.toString() && digits.test(parsed.seededReserveRaw) && typeof parsed.createdAt === "string";
    if (!valid) throw new Error("manifest invalid");
    return parsed;
  } catch (error) {
    if (existsSync(manifestFile)) throw error instanceof Error ? error : new Error("manifest invalid");
    return null;
  }
}
export function writeTestnetManifest(manifest: TestnetManifest) {
  mkdirSync(dirname(manifestFile), { recursive: true });
  const tmp = `${manifestFile}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(manifest, null, 2), { mode: 0o600 });
  renameSync(tmp, manifestFile);
}

function sepoliaRpcUrl() { return process.env.BASE_SEPOLIA_RPC_URL || "https://sepolia.base.org"; }
export function baseSepoliaClient() {
  return createPublicClient({ chain: baseSepolia, transport: http(sepoliaRpcUrl(), { timeout: 12_000 }) });
}

function systemdCredentialAccount(role: "incident-verifier" | "deployer" | "test-owner-a" | "test-owner-b" | "executor") {
  if (role !== "incident-verifier") return null;
  const name = process.env.HOLDSHORT_SEPOLIA_SIGNER_CREDENTIAL;
  if (!name) return null;
  if (!/^[A-Za-z0-9_.-]+$/.test(name)) throw new Error("invalid Sepolia signer credential name");
  const dir = process.env.CREDENTIALS_DIRECTORY;
  if (!dir) throw new Error("Sepolia signer credential configured outside systemd credentials");
  const raw = readFileSync(join(dir, name), "utf8").trim();
  if (!/^0x[0-9a-fA-F]{64}$/.test(raw)) throw new Error("Sepolia signer credential format invalid");
  return privateKeyToAccount(raw as Hex);
}
function keystoreAccount(role: "incident-verifier" | "deployer" | "test-owner-a" | "test-owner-b" | "executor") {
  const systemd = systemdCredentialAccount(role);
  if (systemd) return systemd;
  const home = os.homedir();
  const file = join(home, "Library/Application Support/HoldShort/custody/keystores/base-sepolia", `${role}.json`);
  const bin = join(home, "Library/Application Support/HoldShort/custody/bin/keychain-store");
  if (!existsSync(file) || !existsSync(bin)) throw new Error(`encrypted ${role} test wallet unavailable`);
  const password = execFileSync(bin, ["get", `holdshort-base-sepolia-${role}`, "keystore-unlock"], { encoding: "utf8" });
  const keystore = JSON.parse(readFileSync(file, "utf8"));
  const key = Keystore.toKey(keystore, { password });
  const privateKey = Keystore.decrypt(keystore, key);
  return privateKeyToAccount(privateKey as Hex);
}
export function testRoleAddress(role: "incident-verifier" | "deployer" | "test-owner-a" | "test-owner-b" | "executor") {
  return keystoreAccount(role).address;
}
export function attestorAccount() { return keystoreAccount("incident-verifier"); }
export function testRoleAccount(role: "incident-verifier" | "deployer" | "test-owner-a" | "test-owner-b" | "executor") { return keystoreAccount(role); }

const QUOTE_TYPES = {
  HoldShortQuote: [
    { name: "orderId", type: "bytes32" }, { name: "wallet", type: "address" }, { name: "assetId", type: "bytes32" }, { name: "side", type: "uint8" },
    { name: "assetUnits", type: "uint256" }, { name: "usdcAmount", type: "uint256" }, { name: "referenceChainId", type: "uint256" }, { name: "referenceBlockNumber", type: "uint256" },
    { name: "referenceBlockHash", type: "bytes32" }, { name: "quoteNonce", type: "uint256" }, { name: "positionGeneration", type: "uint256" }, { name: "issuedAt", type: "uint64" }, { name: "expiresAt", type: "uint64" },
  ],
} as const;

function digestQuoteMessage(message: any, verifyingContract: Address): Hex {
  return hashTypedData({
    domain: { name: TESTNET_DOMAIN_NAME, version: TESTNET_DOMAIN_VERSION, chainId: BASE_SEPOLIA_CHAIN_ID, verifyingContract },
    types: QUOTE_TYPES,
    primaryType: "HoldShortQuote",
    message,
  });
}

async function readContractBasics(client: any, manifest: TestnetManifest, wallet?: Address) {
  const [code, chainId, decimals, reserve, principal, attestor] = await Promise.all([
    client.getCode({ address: manifest.contractAddress }),
    client.getChainId(),
    client.readContract({ address: OFFICIAL_TEST_USDC, abi: ERC20_MIN_ABI, functionName: "decimals" }),
    client.readContract({ address: manifest.contractAddress, abi: PRACTICE_ABI, functionName: "reserveSurplus" }),
    client.readContract({ address: manifest.contractAddress, abi: PRACTICE_ABI, functionName: "totalOpenPrincipal" }),
    client.readContract({ address: manifest.contractAddress, abi: PRACTICE_ABI, functionName: "attestor" }),
  ]);
  if (chainId !== BASE_SEPOLIA_CHAIN_ID) throw new Error(`wrong Sepolia RPC chain ${chainId}`);
  if (!code || code === "0x") throw new Error("practice contract code missing at manifest address");
  if (decimals !== 6) throw new Error("official test USDC decimals mismatch");
  const result: any = { codePresent: true, chainId, reserveSurplusRaw: reserve.toString(), totalOpenPrincipalRaw: principal.toString(), attestor };
  if (wallet) {
    const [generation, position, balance, allowance, eth] = await Promise.all([
      client.readContract({ address: manifest.contractAddress, abi: PRACTICE_ABI, functionName: "positionGenerations", args: [wallet, PRACTICE_ASSET_ID] }),
      client.readContract({ address: manifest.contractAddress, abi: PRACTICE_ABI, functionName: "positions", args: [wallet, PRACTICE_ASSET_ID] }),
      client.readContract({ address: OFFICIAL_TEST_USDC, abi: ERC20_MIN_ABI, functionName: "balanceOf", args: [wallet] }),
      client.readContract({ address: OFFICIAL_TEST_USDC, abi: ERC20_MIN_ABI, functionName: "allowance", args: [wallet, manifest.contractAddress] }),
      client.getBalance({ address: wallet }),
    ]);
    result.wallet = {
      positionGenerationRaw: generation.toString(),
      position: { quantityRaw: position[0].toString(), principalRaw: position[1].toString(), generationRaw: position[2].toString() },
      usdcBalanceRaw: balance.toString(),
      allowanceRaw: allowance.toString(),
      ethWei: eth.toString(),
    };
  }
  return result;
}

export async function testnetStatus(walletInput?: string) {
  const manifest = readTestnetManifest();
  // Reading public balances must work on hosts without a signing key.
  const wallet = walletInput && isAddress(walletInput) ? getAddress(walletInput) : undefined;
  const client = baseSepoliaClient();
  if (!manifest) {
    let walletStatus: any;
    if (wallet) {
      try {
        const [balance, eth] = await Promise.all([
          client.readContract({ address: OFFICIAL_TEST_USDC, abi: ERC20_MIN_ABI, functionName: "balanceOf", args: [wallet] }),
          client.getBalance({ address: wallet }),
        ]);
        walletStatus = { usdcBalanceRaw: balance.toString(), ethWei: eth.toString(), allowanceRaw: "0", positionGenerationRaw: "0", position: { quantityRaw: "0", principalRaw: "0", generationRaw: "0" } };
      } catch (error) {
        walletStatus = { error: "Wallet balances unavailable. Please retry." };
      }
    }
    return { configured: false, chainId: BASE_SEPOLIA_CHAIN_ID, usdcAddress: OFFICIAL_TEST_USDC, attestor: null, asset: { symbol: PRACTICE_ASSET_SYMBOL, assetId: PRACTICE_ASSET_ID }, wallet: walletStatus, message: "Practice contract is not deployed yet. Public writes remain disabled." };
  }
  const expectedAttestor = getAddress(manifest.attestor);
  const basics = await readContractBasics(client, manifest, wallet);
  return {
    configured: true,
    chainId: BASE_SEPOLIA_CHAIN_ID,
    contractAddress: manifest.contractAddress,
    usdcAddress: OFFICIAL_TEST_USDC,
    attestor: basics.attestor,
    expectedAttestor,
    attestorMatches: getAddress(basics.attestor) === expectedAttestor,
    asset: { symbol: PRACTICE_ASSET_SYMBOL, assetId: PRACTICE_ASSET_ID, maxPositionUnitsRaw: manifest.maxPositionUnitsRaw },
    reserveSurplusRaw: basics.reserveSurplusRaw,
    totalOpenPrincipalRaw: basics.totalOpenPrincipalRaw,
    deployment: { txHash: manifest.deploymentTxHash, block: manifest.deploymentBlock, explorer: `https://sepolia.basescan.org/tx/${manifest.deploymentTxHash}` },
    wallet: basics.wallet,
    note: "Positions are contract records only, never shares or transferable stock tokens. Server signs only reference prices; the connected wallet signs every testnet transaction.",
  };
}

export async function issueTestnetQuote(input: { wallet?: string; side?: string; quantity?: string }) {
  const manifest = readTestnetManifest();
  if (!manifest) throw new Error("practice contract is not deployed; signed testnet quotes unavailable");
  if (!input.wallet || !isAddress(input.wallet)) throw new Error("valid connected wallet required");
  const wallet = getAddress(input.wallet);
  const side = input.side === "buy" ? 1 : input.side === "sell" ? 2 : 0;
  if (!side) throw new Error("side must be buy or sell");
  const asset = marketAsset(PRACTICE_ASSET_SYMBOL);
  const parsed = parseAssetQuantity(input.quantity ?? "0.01", asset);
  const assetUnits = BigInt(parsed.raw);
  if (assetUnits <= 0n || assetUnits > BigInt(manifest.maxPositionUnitsRaw)) throw new Error("quantity outside practice bounds");

  return withTestnetStoreLock(async () => {
    const client = baseSepoliaClient();
    const basics = await readContractBasics(client, manifest, wallet);
    if (!basics.attestorMatches && getAddress(basics.attestor) !== attestorAccount().address) throw new Error("deployed attestor does not match isolated quote signer");
    const generation = BigInt(basics.wallet.positionGenerationRaw);
    const positionQty = BigInt(basics.wallet.position.quantityRaw);
    if (side === 1 && positionQty !== 0n) throw new Error("position already open; this release supports one open position and full close");
    if (side === 2 && positionQty !== assetUnits) throw new Error("sell quantity must exactly match the open position in this release");

    const wallSeconds = Math.floor(Date.now() / 1000);
    const sepoliaBlock = await client.getBlock();
    const nowSeconds = Number(sepoliaBlock.timestamp);
    const store = readStore();
    const reusable = Object.values(store.quotes)
      .filter((q) => q.wallet === wallet && q.side === side && q.assetId === PRACTICE_ASSET_ID && q.assetUnitsRaw === assetUnits.toString() && q.positionGeneration === generation.toString() && q.expiresAt > nowSeconds + 2)
      .sort((a, b) => b.expiresAt - a.expiresAt)[0];
    if (reusable) {
      const [orderUsed, nonceUsed] = await Promise.all([
        client.readContract({ address: manifest.contractAddress, abi: PRACTICE_ABI, functionName: "usedOrderIds", args: [wallet, reusable.orderId] }),
        client.readContract({ address: manifest.contractAddress, abi: PRACTICE_ABI, functionName: "usedQuoteNonces", args: [wallet, BigInt(reusable.quoteNonce)] }),
      ]);
      if (!orderUsed && !nonceUsed) return publicTestnetQuote(reusable, manifest, "existing unexpired review returned; no second independently usable nonce created");
    }

    const market = await getAssetQuote(PRACTICE_ASSET_SYMBOL, parsed.amount);
    const usdcAmountRaw = side === 1 ? market.quote.buy.usdcCostRaw : market.quote.usdcOutRaw;
    if (!usdcAmountRaw) throw new Error("required exact quote side unavailable");
    const marketExpirySeconds = Math.floor(Date.parse(market.expiresAt) / 1000);
    if (marketExpirySeconds <= wallSeconds + 4) throw new Error("quote expires too soon for wallet review; refresh required");
    const expiresAt = Math.min(marketExpirySeconds, nowSeconds + 25);

    const nonce = BigInt(store.nextNonceByWallet[wallet.toLowerCase()] ?? "1");
    const baseTerms = {
      wallet,
      assetId: PRACTICE_ASSET_ID as Hex,
      side,
      assetUnits: assetUnits.toString(),
      usdcAmount: usdcAmountRaw,
      referenceChainId: "8453",
      referenceBlockNumber: market.block.number,
      referenceBlockHash: market.block.hash as Hex,
      quoteNonce: nonce.toString(),
      positionGeneration: generation.toString(),
    };
    const orderId = keccak256(encodeAbiParameters(parseAbiParameters("address,bytes32,uint8,uint256,uint256,uint256,uint256,bytes32,uint256,uint256"), [
      wallet, PRACTICE_ASSET_ID as Hex, side, assetUnits, BigInt(usdcAmountRaw), 8453n, BigInt(market.block.number), market.block.hash as Hex, nonce, generation,
    ]));
    const message = {
      orderId,
      wallet,
      assetId: PRACTICE_ASSET_ID as Hex,
      side,
      assetUnits,
      usdcAmount: BigInt(usdcAmountRaw),
      referenceChainId: 8453n,
      referenceBlockNumber: BigInt(market.block.number),
      referenceBlockHash: market.block.hash as Hex,
      quoteNonce: nonce,
      positionGeneration: generation,
      issuedAt: BigInt(nowSeconds),
      expiresAt: BigInt(expiresAt),
    };
    const account = attestorAccount();
    const signature = await account.signTypedData({
      domain: { name: TESTNET_DOMAIN_NAME, version: TESTNET_DOMAIN_VERSION, chainId: BASE_SEPOLIA_CHAIN_ID, verifyingContract: manifest.contractAddress },
      types: QUOTE_TYPES,
      primaryType: "HoldShortQuote",
      message,
    });
    const record: QuoteRecord = {
      ...baseTerms,
      assetUnitsRaw: baseTerms.assetUnits,
      usdcAmountRaw: baseTerms.usdcAmount,
      orderId,
      side,
      quantity: parsed.amount,
      issuedAt: nowSeconds,
      expiresAt,
      signature,
      quoteDigest: digestQuoteMessage(message, manifest.contractAddress),
      createdAt: new Date().toISOString(),
      marketExpiresAt: market.expiresAt,
    };
    store.quotes[orderId] = record;
    store.nextNonceByWallet[wallet.toLowerCase()] = (nonce + 1n).toString();
    const keys = Object.keys(store.quotes);
    if (keys.length > 500) for (const key of keys.slice(0, keys.length - 500)) delete store.quotes[key];
    writeStore(store);
    return publicTestnetQuote(record, manifest, "new signed review created");
  });
}

function publicTestnetQuote(record: QuoteRecord, manifest: TestnetManifest, note: string) {
  return {
    ok: true,
    chainId: BASE_SEPOLIA_CHAIN_ID,
    contractAddress: manifest.contractAddress,
    usdcAddress: OFFICIAL_TEST_USDC,
    asset: { symbol: PRACTICE_ASSET_SYMBOL, assetId: PRACTICE_ASSET_ID, decimals: 8 },
    quote: {
      orderId: record.orderId,
      wallet: record.wallet,
      assetId: record.assetId,
      side: record.side,
      assetUnits: record.assetUnitsRaw,
      usdcAmount: record.usdcAmountRaw,
      referenceChainId: record.referenceChainId,
      referenceBlockNumber: record.referenceBlockNumber,
      referenceBlockHash: record.referenceBlockHash,
      quoteNonce: record.quoteNonce,
      positionGeneration: record.positionGeneration,
      issuedAt: record.issuedAt,
      expiresAt: record.expiresAt,
    },
    signature: record.signature,
    quantity: record.quantity,
    usdcAmount: formatUnits(BigInt(record.usdcAmountRaw), 6),
    expiresAtIso: new Date(record.expiresAt * 1000).toISOString(),
    quoteDigest: record.quoteDigest,
    domain: { name: TESTNET_DOMAIN_NAME, version: TESTNET_DOMAIN_VERSION, chainId: BASE_SEPOLIA_CHAIN_ID, verifyingContract: manifest.contractAddress },
    types: QUOTE_TYPES,
    disclosure: "Server-signed reference price only. The connected wallet chooses whether to send exact test USDC approval/buy/sell transactions on Base Sepolia. This is not an executable stock order and creates no share or token claim.",
    note,
  };
}

export async function reconcileTestnetOperation(input: { wallet?: string; orderId?: string; txHash?: string }) {
  const manifest = readTestnetManifest();
  if (!manifest) throw new Error("practice contract is not deployed");
  if (!input.wallet || !isAddress(input.wallet)) throw new Error("valid wallet required");
  if (!input.orderId || !/^0x[0-9a-fA-F]{64}$/.test(input.orderId)) throw new Error("valid order id required");
  const wallet = getAddress(input.wallet);
  const orderId = input.orderId as Hex;
  const client = baseSepoliaClient();
  const [used, basics, logs] = await Promise.all([
    client.readContract({ address: manifest.contractAddress, abi: PRACTICE_ABI, functionName: "usedOrderIds", args: [wallet, orderId] }),
    readContractBasics(client, manifest, wallet),
    client.getLogs({ address: manifest.contractAddress, event: PRACTICE_ABI.find((x) => x.type === "event" && x.name === "TradeExecuted") as any, args: { orderId }, fromBlock: BigInt(manifest.deploymentBlock), toBlock: "latest" }),
  ]);
  let receipt: any = null;
  let transferMatch = false;
  if (input.txHash && /^0x[0-9a-fA-F]{64}$/.test(input.txHash)) {
    try {
      receipt = await client.getTransactionReceipt({ hash: input.txHash as Hex });
      const parsed = parseEventLogs({ abi: [...ERC20_MIN_ABI, ...PRACTICE_ABI], logs: receipt.logs });
      const wantedSide = (logs as any[])[0]?.args?.side ?? null;
      transferMatch = parsed.some((log: any) => log.eventName === "Transfer" && BigInt(log.args.value) === BigInt((logs as any[])[0]?.args?.usdcAmount ?? 0) && (
        wantedSide === 1
          ? getAddress(log.args.from) === wallet && getAddress(log.args.to) === getAddress(manifest.contractAddress)
          : getAddress(log.args.from) === getAddress(manifest.contractAddress) && getAddress(log.args.to) === wallet
      ));
    } catch { receipt = null; }
  }
  const event = (logs as any[]).at(-1);
  return {
    ok: true,
    orderId,
    consumed: Boolean(used),
    confirmed: Boolean(used && event),
    event: event ? { transactionHash: event.transactionHash, blockNumber: event.blockNumber.toString(), logIndex: event.logIndex, side: event.args.side, assetUnitsRaw: event.args.assetUnits.toString(), usdcAmountRaw: event.args.usdcAmount.toString(), quoteDigest: event.args.quoteDigest, explorer: `https://sepolia.basescan.org/tx/${event.transactionHash}` } : null,
    receipt: receipt ? { transactionHash: receipt.transactionHash, status: receipt.status, blockNumber: receipt.blockNumber.toString(), transferMatch } : null,
    wallet: basics.wallet,
    reserveSurplusRaw: basics.reserveSurplusRaw,
    totalOpenPrincipalRaw: basics.totalOpenPrincipalRaw,
    recoveryRule: "Unknown means neither success nor failure. Recheck events, receipt, allowance, balance and position before any replacement; never resubmit blindly.",
  };
}

export function testnetArtifactDigest(bytecode: string, constructorArgs: unknown): string {
  return createHash("sha256").update(stableDigestInput({ bytecode, constructorArgs })).digest("hex");
}
function stableDigestInput(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableDigestInput).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value as any).sort().map((k) => `${JSON.stringify(k)}:${stableDigestInput((value as any)[k])}`).join(",")}}`;
  return JSON.stringify(value);
}
