import "../server/env.ts";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import {
  createPublicClient,
  createWalletClient,
  encodeDeployData,
  encodeFunctionData,
  formatUnits,
  getAddress,
  getCreateAddress,
  http,
  keccak256,
  parseEventLogs,
  type Address,
  type Hex,
} from "viem";
import { baseSepolia } from "viem/chains";
import { appendBuilderSuffixOnce, decodeBuilderSuffix, EXPECTED_SUFFIX } from "../src/lib/builderCode.ts";
import {
  BASE_SEPOLIA_CHAIN_ID,
  ERC20_MIN_ABI,
  MAX_POSITION_UNITS_RAW,
  OFFICIAL_TEST_USDC,
  PRACTICE_ABI,
  PRACTICE_ASSET_ID,
  baseSepoliaClient,
  issueTestnetQuote,
  readTestnetManifest,
  testRoleAccount,
  testnetStatus,
  writeTestnetManifest,
} from "../server/testnet.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const artifactFile = join(root, "contracts/out/HoldShortPractice.sol/HoldShortPractice.json");
const deploymentDir = process.env.HOLDSHORT_TESTNET_DEPLOYMENT_DIR ?? join(root, "deployments");
const preflightFile = join(deploymentDir, "base-sepolia-practice-preflight.json");
const operationFile = join(deploymentDir, "base-sepolia-practice-operations.json");
const evidenceFile = process.env.HOLDSHORT_TESTNET_EVIDENCE_FILE ?? join(root, "evidence", "testnet-practice-journey.json");
const RESERVE_RAW = 10_000_000n; // 10 official Circle test USDC
const MAX_BUY_USDC_RAW = 2_000_000n; // hard ceiling around the observed 0.01 SPCXc genuine market cost
const PRACTICE_QUANTITY = "0.01";
const MAX_FEE_PER_GAS_WEI = 10_000_000n; // 0.01 gwei immutable approved ceiling, sized to the funded test wallets
const MAX_PRIORITY_FEE_WEI = 1_000_000n;
const MAX_DEPLOYMENT_GAS = 2_200_000n;
const MAX_OPERATION_GAS = 500_000n;

const ERC20_WRITE_ABI = [
  { type: "function", name: "transfer", stateMutability: "nonpayable", inputs: [{ type: "address" }, { type: "uint256" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "approve", stateMutability: "nonpayable", inputs: [{ type: "address" }, { type: "uint256" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "allowance", stateMutability: "view", inputs: [{ type: "address" }, { type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "event", name: "Transfer", inputs: [{ name: "from", type: "address", indexed: true }, { name: "to", type: "address", indexed: true }, { name: "value", type: "uint256", indexed: false }] },
] as const;

function stable(value: unknown): string {
  if (typeof value === "bigint") return JSON.stringify(value.toString());
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value as any).sort().map((k) => `${JSON.stringify(k)}:${stable((value as any)[k])}`).join(",")}}`;
  return JSON.stringify(value);
}
function sha256(value: unknown) { return createHash("sha256").update(stable(value)).digest("hex"); }
function loadArtifact() {
  const artifact = JSON.parse(readFileSync(artifactFile, "utf8"));
  if (!artifact.bytecode?.object || !artifact.deployedBytecode?.object) throw new Error("compiled HoldShortPractice artifact missing bytecode");
  return artifact;
}
function constructorArgs(attestor: Address) {
  return { attestor, maxPositionUnitsRaw: MAX_POSITION_UNITS_RAW.toString() };
}
function deploymentIdentity() {
  const artifact = loadArtifact();
  const deployer = testRoleAccount("deployer").address;
  const configuredAttestor = process.env.HOLDSHORT_TESTNET_ATTESTOR_ADDRESS;
  if (configuredAttestor && !/^0x[0-9a-fA-F]{40}$/.test(configuredAttestor)) throw new Error("HOLDSHORT_TESTNET_ATTESTOR_ADDRESS is not a valid address");
  const attestor = configuredAttestor ? getAddress(configuredAttestor) : testRoleAccount("incident-verifier").address;
  const buyer = testRoleAccount("test-owner-a").address;
  const args = constructorArgs(attestor);
  const deployData = encodeDeployData({ abi: PRACTICE_ABI as any, bytecode: artifact.bytecode.object as Hex, args: [attestor, MAX_POSITION_UNITS_RAW] });
  const attributedDeployData = appendBuilderSuffixOnce(deployData) as Hex;
  const identity = {
    contract: "HoldShortPractice",
    chainId: BASE_SEPOLIA_CHAIN_ID,
    usdcAddress: OFFICIAL_TEST_USDC,
    deployer,
    attestor,
    buyer,
    constructorArgs: args,
    assetId: PRACTICE_ASSET_ID,
    bytecodeDigest: sha256(artifact.bytecode.object),
    deployedBytecodeDigest: sha256(artifact.deployedBytecode.object),
    sourceDigest: sha256(readFileSync(join(root, "contracts/src/HoldShortPractice.sol"), "utf8")),
    attributedDeployDataDigest: sha256(attributedDeployData),
    attribution: { builderCode: "bc_nbogl00z", suffix: EXPECTED_SUFFIX, exactlyOnce: attributedDeployData.toLowerCase().split(EXPECTED_SUFFIX.slice(2)).length - 1 === 1 && attributedDeployData.toLowerCase().endsWith(EXPECTED_SUFFIX.slice(2)) },
    reserveRaw: RESERVE_RAW.toString(),
    feeLimits: { maxFeePerGasWei: MAX_FEE_PER_GAS_WEI.toString(), maxPriorityFeePerGasWei: MAX_PRIORITY_FEE_WEI.toString(), maxDeploymentGas: MAX_DEPLOYMENT_GAS.toString(), maxOperationGas: MAX_OPERATION_GAS.toString() },
    practice: { assetSymbol: "SPCXc", quantity: PRACTICE_QUANTITY, maxPositionUnitsRaw: MAX_POSITION_UNITS_RAW.toString(), maxBuyUsdcRaw: MAX_BUY_USDC_RAW.toString(), fullCloseOnly: true },
    operations: ["deploy-or-verify-contract", "fund-exact-reserve-once", "approve-exact-test-usdc", "buy-signed-position-once", "sell-full-position-once", "reset-unused-approval"],
  };
  return { ...identity, approvalHash: computeDeploymentApprovalHash(identity) };
}
export function computeDeploymentApprovalHash(identity: Record<string, unknown>): string {
  return sha256(identity);
}

function readOperations(): any { try { return existsSync(operationFile) ? JSON.parse(readFileSync(operationFile, "utf8")) : { version: 1, operations: {} }; } catch { throw new Error("testnet operation journal unreadable; refusing blind retry"); } }
function writeOperations(value: any) {
  mkdirSync(dirname(operationFile), { recursive: true });
  const tmp = `${operationFile}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(value, (_key, v) => typeof v === "bigint" ? v.toString() : v, 2), { mode: 0o600 });
  renameSync(tmp, operationFile);
}
async function journal<T>(key: string, patch: Record<string, unknown>, fn?: () => Promise<T>): Promise<T | void> {
  const journal = readOperations();
  journal.operations[key] = { ...(journal.operations[key] ?? {}), ...patch, updatedAt: new Date().toISOString() };
  writeOperations(journal);
  if (!fn) return;
  const result = await fn();
  const after = readOperations();
  after.operations[key] = { ...(after.operations[key] ?? {}), result, status: "completed", updatedAt: new Date().toISOString() };
  writeOperations(after);
}
export async function sendAttributed(args: {
  publicClient: any;
  walletClient: any;
  account: any;
  key: string;
  to?: Address;
  data: Hex;
  value?: bigint;
}) {
  const { publicClient, walletClient, account, key } = args;
  const attributed = appendBuilderSuffixOnce(args.data) as Hex;
  const decoded = decodeBuilderSuffix(attributed);
  const lower = attributed.toLowerCase();
  const suffix = EXPECTED_SUFFIX.slice(2);
  const occurrences = lower.split(suffix).length - 1;
  if (!decoded || decoded.codes.join(",") !== "bc_nbogl00z" || occurrences !== 1 || !lower.endsWith(suffix)) {
    throw new Error("builder attribution missing or not exactly once");
  }
  const intent = {
    chainId: BASE_SEPOLIA_CHAIN_ID,
    signer: account.address,
    to: args.to ?? null,
    valueRaw: (args.value ?? 0n).toString(),
    attributedDataDigest: sha256(attributed),
  };
  const existing = readOperations().operations?.[key];
  if (existing) {
    for (const [field, value] of Object.entries(intent)) {
      if (existing.intent?.[field] !== value) throw new Error(`${key} journal intent mismatch on ${field}; refusing blind retry`);
    }
    if (existing.status === "success" && existing.hash) {
      const receipt = await publicClient.getTransactionReceipt({ hash: existing.hash });
      if (receipt.status === "success") return { hash: existing.hash as Hex, receipt, attributed, recovered: true };
      throw new Error(`${key} recorded success but receipt no longer confirms it; manual reorg recovery required`);
    }
    if (existing.status === "reverted") throw new Error(`${key} previously reverted as ${existing.hash}; automatic replacement is disabled`);
    if (!existing.hash || existing.nonce === undefined || !existing.gas) throw new Error(`${key} has an incomplete pre-signature journal record; manual recovery required instead of blind retry`);
  }

  const nonce = existing?.nonce !== undefined ? BigInt(existing.nonce) : BigInt(await publicClient.getTransactionCount({ address: account.address, blockTag: "pending" }));
  const signWithGas = async (gas: bigint) => walletClient.signTransaction({
    account,
    chain: baseSepolia,
    to: args.to,
    data: attributed,
    value: args.value ?? 0n,
    nonce: Number(nonce),
    gas,
    maxFeePerGas: MAX_FEE_PER_GAS_WEI,
    maxPriorityFeePerGas: MAX_PRIORITY_FEE_WEI,
  }) as Promise<Hex>;

  let gas: bigint;
  if (existing?.gas) gas = BigInt(existing.gas);
  else {
    const latest = await publicClient.getBlock();
    if ((latest.baseFeePerGas ?? 0n) > MAX_FEE_PER_GAS_WEI) throw new Error("current base fee exceeds approved immutable fee ceiling; transaction blocked before signing");
    const estimatedGas = await publicClient.estimateGas({ account: account.address, to: args.to, data: attributed, value: args.value ?? 0n });
    const gasCap = args.to ? MAX_OPERATION_GAS : MAX_DEPLOYMENT_GAS;
    if (estimatedGas > gasCap) throw new Error(`estimated gas ${estimatedGas} exceeds approved cap ${gasCap}; transaction blocked before signing`);
    gas = (estimatedGas * 125n / 100n) + 5_000n;
    if (gas > gasCap) throw new Error(`buffered gas ${gas} exceeds approved cap ${gasCap}; transaction blocked before signing`);
  }
  const expectedContractAddress = args.to ? null : getCreateAddress({ from: account.address, nonce });
  if (existing?.expectedContractAddress !== undefined && existing.expectedContractAddress !== expectedContractAddress) throw new Error(`${key} expected deployment address mismatch; refusing recovery`);
  const serialized = await signWithGas(gas);
  const hash = keccak256(serialized);
  if (existing?.hash && existing.hash !== hash) throw new Error(`${key} reconstructed transaction hash mismatch; refusing recovery`);
  await journal(key, { status: "signed-before-broadcast", intent, expectedContractAddress, nonce: nonce.toString(), gas: gas.toString(), hash });

  let txSeen: any = null;
  try { txSeen = await publicClient.getTransaction({ hash }); } catch { txSeen = null; }
  let receipt: any = null;
  try { receipt = await publicClient.getTransactionReceipt({ hash }); } catch { receipt = null; }
  if (receipt?.blockNumber) {
    await journal(key, { status: receipt.status, hash, blockNumber: receipt.blockNumber.toString(), gasUsed: receipt.gasUsed.toString() });
    if (receipt.status !== "success") throw new Error(`${key} reverted: ${hash}`);
    return { hash, receipt, attributed, recovered: true };
  }
  if (!txSeen) {
    try {
      const broadcastHash = await walletClient.sendRawTransaction({ serializedTransaction: serialized });
      if (broadcastHash !== hash) throw new Error(`${key} RPC returned unexpected transaction hash`);
    } catch (error: any) {
      const message = String(error?.message ?? error);
      if (!/already known|already imported|nonce too low/i.test(message)) {
        await journal(key, { status: "broadcast-unknown", hash, error: message.slice(0, 300) });
        throw error;
      }
    }
    await journal(key, { status: "submitted", hash });
  }
  receipt = await publicClient.waitForTransactionReceipt({ hash, confirmations: 1, timeout: 120_000 });
  const tx = await publicClient.getTransaction({ hash });
  if (tx.input !== attributed) throw new Error(`submitted calldata mismatch for ${key}`);
  await journal(key, { status: receipt.status, hash, blockNumber: receipt.blockNumber.toString(), gasUsed: receipt.gasUsed.toString() });
  if (receipt.status !== "success") throw new Error(`${key} reverted: ${hash}`);
  return { hash, receipt, attributed };
}

async function assertNetworkAndFunds(publicClient: any, deployer: Address, buyer: Address) {
  const chainId = await publicClient.getChainId();
  if (chainId !== BASE_SEPOLIA_CHAIN_ID) throw new Error(`wrong chain ${chainId}`);
  const [deployerEth, deployerUsdc, buyerEth, buyerUsdc] = await Promise.all([
    publicClient.getBalance({ address: deployer }),
    publicClient.readContract({ address: OFFICIAL_TEST_USDC, abi: ERC20_MIN_ABI, functionName: "balanceOf", args: [deployer] }),
    publicClient.getBalance({ address: buyer }),
    publicClient.readContract({ address: OFFICIAL_TEST_USDC, abi: ERC20_MIN_ABI, functionName: "balanceOf", args: [buyer] }),
  ]);
  if (deployerEth < 20_000_000_000_000n) throw new Error("deployer test ETH below conservative deployment budget");
  if (buyerEth < 3_000_000_000_000n) throw new Error("buyer test ETH below journey budget");
  if (deployerUsdc < RESERVE_RAW) throw new Error("deployer lacks exact test USDC reserve");
  if (buyerUsdc < MAX_BUY_USDC_RAW) throw new Error("buyer lacks enough test USDC for capped practice buy");
  return { deployerEth: deployerEth.toString(), deployerUsdcRaw: deployerUsdc.toString(), buyerEth: buyerEth.toString(), buyerUsdcRaw: buyerUsdc.toString() };
}

export async function preflight() {
  const identity = deploymentIdentity();
  const publicClient = baseSepoliaClient();
  const deployer = testRoleAccount("deployer").address;
  const buyer = testRoleAccount("test-owner-a").address;
  const artifact = loadArtifact();
  const deployData = encodeDeployData({ abi: PRACTICE_ABI as any, bytecode: artifact.bytecode.object as Hex, args: [identity.attestor as Address, MAX_POSITION_UNITS_RAW] });
  const attributedDeployData = appendBuilderSuffixOnce(deployData) as Hex;
  const nonce = await publicClient.getTransactionCount({ address: deployer });
  const predictedAddress = getCreateAddress({ from: deployer, nonce: BigInt(nonce) });
  const funds = await assertNetworkAndFunds(publicClient, deployer, buyer).catch((error) => ({ fundingError: error instanceof Error ? error.message : "unknown" }));
  const existingManifest = readTestnetManifest();
  const existingCode = existingManifest ? await publicClient.getCode({ address: existingManifest.contractAddress }) : null;
  const volatile = {
    checkedAt: new Date().toISOString(),
    deployerNonce: nonce,
    predictedAddress,
    funds,
    existingManifest: existingManifest ? { contractAddress: existingManifest.contractAddress, codePresent: Boolean(existingCode && existingCode !== "0x") } : null,
    note: "Gas and market price are volatile and intentionally outside immutable approval identity. Spending ceilings are immutable. Existing deployed code prevents blind duplicate deployment.",
  };
  const preflight = { version: 1, ...identity, volatile };
  mkdirSync(dirname(preflightFile), { recursive: true });
  writeFileSync(preflightFile, JSON.stringify(preflight, null, 2));
  return preflight;
}

function maskImmutableReferences(bytecode: Hex, references: Record<string, Array<{ start: number; length: number }>>) {
  const bytes = Buffer.from(bytecode.slice(2), "hex");
  for (const locations of Object.values(references ?? {})) for (const loc of locations) bytes.fill(0, loc.start, loc.start + loc.length);
  return `0x${bytes.toString("hex")}` as Hex;
}

async function verifyDeployedContract(publicClient: any, address: Address, artifact: any, identity: any) {
  const [code, attestor, usdc, assetId, maxUnits] = await Promise.all([
    publicClient.getCode({ address }),
    publicClient.readContract({ address, abi: PRACTICE_ABI, functionName: "attestor" }),
    publicClient.readContract({ address, abi: PRACTICE_ABI, functionName: "usdc" }),
    publicClient.readContract({ address, abi: PRACTICE_ABI, functionName: "spcxcAssetId" }),
    publicClient.readContract({ address, abi: PRACTICE_ABI, functionName: "maxPositionUnits" }),
  ]);
  if (!code || code === "0x") throw new Error("contract code missing; refusing settlement path");
  const artifactRuntime = `0x${String(artifact.deployedBytecode.object).replace(/^0x/, "")}` as Hex;
  const maskedActual = maskImmutableReferences(code as Hex, artifact.deployedBytecode.immutableReferences ?? {});
  const maskedExpected = maskImmutableReferences(artifactRuntime, artifact.deployedBytecode.immutableReferences ?? {});
  if (maskedActual.toLowerCase() !== maskedExpected.toLowerCase()) throw new Error(`deployed runtime bytecode does not match freshly compiled artifact: ${keccak256(code as Hex)}`);
  if (attestor !== identity.attestor) throw new Error("existing contract attestor mismatch; refusing deployment");
  if (usdc !== OFFICIAL_TEST_USDC) throw new Error("existing contract USDC token mismatch; refusing deployment");
  if (String(assetId).toLowerCase() !== identity.assetId.toLowerCase()) throw new Error("existing contract asset mismatch; refusing deployment");
  if (maxUnits !== MAX_POSITION_UNITS_RAW) throw new Error("existing contract max-position bound mismatch; refusing deployment");
}

async function deployOrVerify(publicClient: any, deployerAccount: any, deployerWallet: any, identity: any) {
  const artifact = loadArtifact();
  const existing = readTestnetManifest();
  const deploymentRecord = readOperations().operations?.["deploy-contract"];
  if (deploymentRecord?.status === "success") {
    if (!deploymentRecord.hash || deploymentRecord.nonce === undefined || deploymentRecord.intent?.signer !== deployerAccount.address || deploymentRecord.intent?.to !== null || deploymentRecord.intent?.attributedDataDigest !== identity.attributedDeployDataDigest) throw new Error("deployment journal immutable fields mismatch; manual recovery required");
    const journalAddress = (deploymentRecord.expectedContractAddress ?? getCreateAddress({ from: deployerAccount.address, nonce: BigInt(deploymentRecord.nonce) })) as Address;
    const receipt = await publicClient.getTransactionReceipt({ hash: deploymentRecord.hash as Hex });
    if (receipt.status !== "success" || receipt.contractAddress?.toLowerCase() !== journalAddress.toLowerCase()) throw new Error("deployment journal does not match the public receipt; manual recovery required");
    await verifyDeployedContract(publicClient, journalAddress, artifact, identity);
    if (existing && existing.contractAddress.toLowerCase() !== journalAddress.toLowerCase()) throw new Error("deployment manifest and journal disagree; manual recovery required");
    if (!existing) {
      const reserveRecord = readOperations().operations?.["reserve-funding"];
      writeTestnetManifest({
        version: 1,
        chainId: 84532,
        contractAddress: journalAddress,
        usdcAddress: OFFICIAL_TEST_USDC,
        attestor: identity.attestor as Address,
        deployer: deployerAccount.address,
        deploymentTxHash: deploymentRecord.hash as Hex,
        deploymentBlock: deploymentRecord.blockNumber,
        bytecodeDigest: identity.bytecodeDigest,
        constructorDigest: sha256(identity.constructorArgs),
        maxPositionUnitsRaw: MAX_POSITION_UNITS_RAW.toString(),
        seededReserveRaw: reserveRecord?.status === "success" ? RESERVE_RAW.toString() : "0",
        createdAt: new Date().toISOString(),
      });
    }
    return { address: journalAddress, txHash: deploymentRecord.hash as Hex, blockNumber: BigInt(deploymentRecord.blockNumber), reusedExisting: true, recoveredAfterInterruption: !existing };
  }
  if (existing) {
    if (existing.chainId !== 84532 || existing.usdcAddress !== OFFICIAL_TEST_USDC || existing.maxPositionUnitsRaw !== MAX_POSITION_UNITS_RAW.toString() || existing.bytecodeDigest !== identity.bytecodeDigest) throw new Error("deployment manifest immutable fields mismatch; manual recovery required");
    await verifyDeployedContract(publicClient, existing.contractAddress, artifact, identity);
    return { address: existing.contractAddress, txHash: existing.deploymentTxHash, blockNumber: BigInt(existing.deploymentBlock), reusedExisting: true };
  }
  const deployData = encodeDeployData({ abi: PRACTICE_ABI as any, bytecode: artifact.bytecode.object as Hex, args: [identity.attestor as Address, MAX_POSITION_UNITS_RAW] });
  const sent = await sendAttributed({ publicClient, walletClient: deployerWallet, account: deployerAccount, key: "deploy-contract", data: deployData });
  const address = sent.receipt.contractAddress as Address;
  if (!address) throw new Error("deployment receipt missing contract address");
  await verifyDeployedContract(publicClient, address, artifact, identity);
  const manifest = {
    version: 1 as const,
    chainId: 84532 as const,
    contractAddress: address,
    usdcAddress: OFFICIAL_TEST_USDC,
    attestor: identity.attestor as Address,
    deployer: deployerAccount.address,
    deploymentTxHash: sent.hash,
    deploymentBlock: sent.receipt.blockNumber.toString(),
    bytecodeDigest: identity.bytecodeDigest,
    constructorDigest: sha256(identity.constructorArgs),
    maxPositionUnitsRaw: MAX_POSITION_UNITS_RAW.toString(),
    seededReserveRaw: "0",
    createdAt: new Date().toISOString(),
  };
  writeTestnetManifest(manifest);
  return { address, txHash: sent.hash, blockNumber: sent.receipt.blockNumber, reusedExisting: false, recoveredAfterInterruption: Boolean((sent as any).recovered) };
}

async function issueQuoteForJourney(input: { wallet: Address; side: "buy" | "sell"; quantity: string }) {
  const base = process.env.HOLDSHORT_TESTNET_QUOTE_API_BASE?.replace(/\/+$/, "");
  if (!base) return issueTestnetQuote(input);
  const url = new URL("/api/testnet/quote", base);
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", origin: base },
    body: JSON.stringify(input),
  });
  const text = await response.text();
  let row: any = null;
  try { row = JSON.parse(text); } catch { /* handled below */ }
  if (!response.ok) throw new Error(`remote Sepolia quote refused: ${String(row?.error ?? response.status).slice(0, 180)}`);
  const expectedSide = input.side === "buy" ? 1 : 2;
  if (row?.quote?.wallet?.toLowerCase() !== input.wallet.toLowerCase() || Number(row?.quote?.side) !== expectedSide || row?.quantity !== input.quantity || typeof row?.signature !== "string") {
    throw new Error("remote Sepolia quote did not exactly match the requested wallet, side and quantity; refusing transaction construction");
  }
  return row;
}

function quoteTuple(payload: any) {
  const q = payload.quote;
  return {
    orderId: q.orderId as Hex,
    wallet: q.wallet as Address,
    assetId: q.assetId as Hex,
    side: q.side,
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
async function exactApproval(publicClient: any, buyerWallet: any, buyerAccount: any, spender: Address, desired: bigint, orderId: Hex) {
  const allowance = await publicClient.readContract({ address: OFFICIAL_TEST_USDC, abi: ERC20_WRITE_ABI, functionName: "allowance", args: [buyerAccount.address, spender] });
  if (allowance === desired) return [];
  const txs = [];
  if (allowance !== 0n) {
    const data = encodeFunctionData({ abi: ERC20_WRITE_ABI, functionName: "approve", args: [spender, 0n] });
    txs.push(await sendAttributed({ publicClient, walletClient: buyerWallet, account: buyerAccount, key: `approval-reset-${orderId}`, to: OFFICIAL_TEST_USDC, data }));
  }
  const data = encodeFunctionData({ abi: ERC20_WRITE_ABI, functionName: "approve", args: [spender, desired] });
  txs.push(await sendAttributed({ publicClient, walletClient: buyerWallet, account: buyerAccount, key: `approval-exact-${orderId}`, to: OFFICIAL_TEST_USDC, data }));
  return txs;
}
function verifyTrade(receipt: any, orderId: Hex, expectedSide: number, expectedUsdc: bigint) {
  const logs = parseEventLogs({ abi: [...ERC20_WRITE_ABI, ...PRACTICE_ABI], logs: receipt.logs });
  const trade = logs.find((x: any) => x.eventName === "TradeExecuted" && x.args.orderId.toLowerCase() === orderId.toLowerCase());
  if (!trade) throw new Error("exact TradeExecuted orderId event missing");
  if ((trade as any).args.side !== expectedSide || (trade as any).args.usdcAmount !== expectedUsdc) throw new Error("TradeExecuted terms mismatch");
  const transfer = logs.find((x: any) => x.eventName === "Transfer" && x.args.value === expectedUsdc);
  if (!transfer) throw new Error("exact official test USDC Transfer missing");
  return { trade, transfer };
}

async function journaledTrade(publicClient: any, prefix: "buy-" | "sell-", expectedSide: number, wallet: Address) {
  const entries = Object.entries(readOperations().operations ?? {})
    .filter(([key, op]: any) => key.startsWith(prefix) && op.status === "success" && op.hash)
    .sort((a: any, b: any) => String(a[1].updatedAt).localeCompare(String(b[1].updatedAt)));
  const latest = entries.at(-1) as any;
  if (!latest) return null;
  const [key, op] = latest;
  const orderId = key.slice(prefix.length) as Hex;
  const receipt = await publicClient.getTransactionReceipt({ hash: op.hash });
  if (receipt.status !== "success") throw new Error(`${key} journal success no longer has a successful receipt; manual reorg recovery required`);
  const logs = parseEventLogs({ abi: [...ERC20_WRITE_ABI, ...PRACTICE_ABI], logs: receipt.logs });
  const trade = logs.find((x: any) => x.eventName === "TradeExecuted" && x.args.orderId.toLowerCase() === orderId.toLowerCase()) as any;
  if (!trade || trade.args.side !== expectedSide || String(trade.args.wallet).toLowerCase() !== wallet.toLowerCase()) throw new Error(`${key} journal trade does not match this wallet/side; manual recovery required`);
  const transfer = logs.find((x: any) => x.eventName === "Transfer" && x.args.value === trade.args.usdcAmount);
  if (!transfer) throw new Error(`${key} exact test USDC transfer missing during recovery`);
  return { key, orderId, hash: op.hash as Hex, receipt, trade, transfer, usdcAmount: trade.args.usdcAmount as bigint, assetUnits: trade.args.assetUnits as bigint };
}

async function broadcastJourney(approvedHash: string) {
  const identity = deploymentIdentity();
  if (approvedHash !== identity.approvalHash) throw new Error(`approval hash mismatch. Recomputed current identity ${identity.approvalHash}; refusing broadcast`);
  const publicClient = baseSepoliaClient();
  const deployerAccount = testRoleAccount("deployer");
  const buyerAccount = testRoleAccount("test-owner-a");
  const deployerWallet = createWalletClient({ account: deployerAccount, chain: baseSepolia, transport: http(process.env.BASE_SEPOLIA_RPC_URL || "https://sepolia.base.org") });
  const buyerWallet = createWalletClient({ account: buyerAccount, chain: baseSepolia, transport: http(process.env.BASE_SEPOLIA_RPC_URL || "https://sepolia.base.org") });
  const funds = await assertNetworkAndFunds(publicClient, deployerAccount.address, buyerAccount.address);
  const deployment = await deployOrVerify(publicClient, deployerAccount, deployerWallet, identity);
  const contract = deployment.address;

  const reserveBefore = await publicClient.readContract({ address: contract, abi: PRACTICE_ABI, functionName: "reserveSurplus" });
  let reserveTx: any = null;
  if (reserveBefore < RESERVE_RAW) {
    const needed = RESERVE_RAW - reserveBefore;
    const data = encodeFunctionData({ abi: ERC20_WRITE_ABI, functionName: "transfer", args: [contract, needed] });
    reserveTx = await sendAttributed({ publicClient, walletClient: deployerWallet, account: deployerAccount, key: "reserve-funding", to: OFFICIAL_TEST_USDC, data });
  }
  const reserveAfterFunding = await publicClient.readContract({ address: contract, abi: PRACTICE_ABI, functionName: "reserveSurplus" });
  if (reserveAfterFunding < RESERVE_RAW) throw new Error("reserve below approved minimum after funding");
  const currentManifest = readTestnetManifest();
  if (currentManifest && currentManifest.contractAddress.toLowerCase() === contract.toLowerCase() && currentManifest.seededReserveRaw !== RESERVE_RAW.toString()) {
    writeTestnetManifest({ ...currentManifest, seededReserveRaw: RESERVE_RAW.toString() });
  }

  if (process.env.HOLDSHORT_TESTNET_STOP_AFTER_RESERVE === "1") {
    const staged = {
      version: 1,
      stage: "deployment-and-exact-reserve-only",
      completedAt: new Date().toISOString(),
      chainId: BASE_SEPOLIA_CHAIN_ID,
      approvalHash: identity.approvalHash,
      deployment,
      fundsBefore: funds,
      reserve: { requiredRaw: RESERVE_RAW.toString(), beforeRaw: reserveBefore.toString(), txHash: reserveTx?.hash ?? readOperations().operations?.["reserve-funding"]?.hash ?? null, afterRaw: reserveAfterFunding.toString() },
      note: "Read-only market checks and chain writes up to exact reserve are complete. Configure the public Linux signer with the resulting public manifest, then rerun the same approved hash for the buy/sell journey.",
      noMainnetWrites: true,
      noRealMoney: true,
    };
    mkdirSync(dirname(evidenceFile), { recursive: true });
    writeFileSync(evidenceFile, JSON.stringify(staged, (_key, v) => typeof v === "bigint" ? v.toString() : v, 2));
    return staged;
  }

  const [positionBeforeRaw] = await publicClient.readContract({ address: contract, abi: PRACTICE_ABI, functionName: "positions", args: [buyerAccount.address, PRACTICE_ASSET_ID] }) as any;
  const priorBuy = await journaledTrade(publicClient, "buy-", 1, buyerAccount.address);
  const priorSell = await journaledTrade(publicClient, "sell-", 2, buyerAccount.address);
  let buyQuote: any = null;
  let buyTx: any = null;
  let sellQuote: any = null;
  let sellTx: any = null;
  let recoveredJourney = false;

  if (positionBeforeRaw === 0n && priorBuy && priorSell) {
    // A crash after the final sell must reproduce the original evidence rather
    // than silently performing a second round trip.
    buyTx = { hash: priorBuy.hash, receipt: priorBuy.receipt };
    sellTx = { hash: priorSell.hash, receipt: priorSell.receipt };
    buyQuote = { quote: { orderId: priorBuy.orderId, usdcAmount: priorBuy.usdcAmount.toString() } };
    sellQuote = { quote: { orderId: priorSell.orderId, usdcAmount: priorSell.usdcAmount.toString() } };
    recoveredJourney = true;
  } else {
    if (positionBeforeRaw !== 0n) {
      if (!priorBuy || priorBuy.assetUnits !== positionBeforeRaw) throw new Error("open position exists without a matching journaled buy; manual recovery required instead of a duplicate buy");
      buyTx = { hash: priorBuy.hash, receipt: priorBuy.receipt };
      buyQuote = { quote: { orderId: priorBuy.orderId, usdcAmount: priorBuy.usdcAmount.toString() } };
      recoveredJourney = true;
    } else {
      buyQuote = await issueQuoteForJourney({ wallet: buyerAccount.address, side: "buy", quantity: PRACTICE_QUANTITY });
      if (BigInt(buyQuote.quote.usdcAmount) > MAX_BUY_USDC_RAW) throw new Error("genuine buy quote exceeds immutable approved spending ceiling");
      for (let attempt = 0; attempt < 3; attempt++) {
        await exactApproval(publicClient, buyerWallet, buyerAccount, contract, BigInt(buyQuote.quote.usdcAmount), buyQuote.quote.orderId as Hex);
        buyQuote = await issueQuoteForJourney({ wallet: buyerAccount.address, side: "buy", quantity: PRACTICE_QUANTITY });
        const allowance = await publicClient.readContract({ address: OFFICIAL_TEST_USDC, abi: ERC20_WRITE_ABI, functionName: "allowance", args: [buyerAccount.address, contract] });
        if (allowance === BigInt(buyQuote.quote.usdcAmount)) break;
        if (attempt === 2) throw new Error("exact approval could not be aligned with fresh signed quote");
      }
      const buyTuple = quoteTuple(buyQuote);
      const buyData = encodeFunctionData({ abi: PRACTICE_ABI, functionName: "buy", args: [buyTuple, buyQuote.signature] });
      buyTx = await sendAttributed({ publicClient, walletClient: buyerWallet, account: buyerAccount, key: `buy-${buyQuote.quote.orderId}`, to: contract, data: buyData });
      verifyTrade(buyTx.receipt, buyQuote.quote.orderId, 1, BigInt(buyQuote.quote.usdcAmount));

      const leftoverAllowance = await publicClient.readContract({ address: OFFICIAL_TEST_USDC, abi: ERC20_WRITE_ABI, functionName: "allowance", args: [buyerAccount.address, contract] });
      if (leftoverAllowance !== 0n) {
        const data = encodeFunctionData({ abi: ERC20_WRITE_ABI, functionName: "approve", args: [contract, 0n] });
        await sendAttributed({ publicClient, walletClient: buyerWallet, account: buyerAccount, key: `approval-reset-after-buy-${buyQuote.quote.orderId}`, to: OFFICIAL_TEST_USDC, data });
      }
    }

    sellQuote = await issueQuoteForJourney({ wallet: buyerAccount.address, side: "sell", quantity: PRACTICE_QUANTITY });
    const sellTuple = quoteTuple(sellQuote);
    const sellData = encodeFunctionData({ abi: PRACTICE_ABI, functionName: "sell", args: [sellTuple, sellQuote.signature] });
    sellTx = await sendAttributed({ publicClient, walletClient: buyerWallet, account: buyerAccount, key: `sell-${sellQuote.quote.orderId}`, to: contract, data: sellData });
    verifyTrade(sellTx.receipt, sellQuote.quote.orderId, 2, BigInt(sellQuote.quote.usdcAmount));
  }
  const buyVerified = verifyTrade(buyTx.receipt, buyQuote.quote.orderId, 1, BigInt(buyQuote.quote.usdcAmount));
  const sellVerified = verifyTrade(sellTx.receipt, sellQuote.quote.orderId, 2, BigInt(sellQuote.quote.usdcAmount));

  const finalStatus = await testnetStatus(buyerAccount.address);
  const finalAllowance = await publicClient.readContract({ address: OFFICIAL_TEST_USDC, abi: ERC20_WRITE_ABI, functionName: "allowance", args: [buyerAccount.address, contract] });
  const buyerUsdc = await publicClient.readContract({ address: OFFICIAL_TEST_USDC, abi: ERC20_MIN_ABI, functionName: "balanceOf", args: [buyerAccount.address] });
  const evidence = {
    version: 1,
    completedAt: new Date().toISOString(),
    chainId: BASE_SEPOLIA_CHAIN_ID,
    approvalHash: identity.approvalHash,
    deployment,
    fundsBefore: funds,
    reserve: { requiredRaw: RESERVE_RAW.toString(), beforeRaw: reserveBefore.toString(), txHash: reserveTx?.hash ?? readOperations().operations?.["reserve-funding"]?.hash ?? null, afterRaw: reserveAfterFunding.toString() },
    buy: { orderId: buyQuote.quote.orderId, quantity: PRACTICE_QUANTITY, usdcRaw: buyQuote.quote.usdcAmount, usdc: formatUnits(BigInt(buyQuote.quote.usdcAmount), 6), txHash: buyTx.hash, verifiedEvent: Boolean(buyVerified.trade), verifiedTransfer: Boolean(buyVerified.transfer), explorer: `https://sepolia.basescan.org/tx/${buyTx.hash}` },
    sell: { orderId: sellQuote.quote.orderId, quantity: PRACTICE_QUANTITY, usdcRaw: sellQuote.quote.usdcAmount, usdc: formatUnits(BigInt(sellQuote.quote.usdcAmount), 6), txHash: sellTx.hash, verifiedEvent: Boolean(sellVerified.trade), verifiedTransfer: Boolean(sellVerified.transfer), explorer: `https://sepolia.basescan.org/tx/${sellTx.hash}` },
    final: { status: finalStatus, allowanceRaw: finalAllowance.toString(), buyerUsdcRaw: buyerUsdc.toString(), buyerUsdc: formatUnits(buyerUsdc, 6), positionOpen: BigInt((finalStatus as any).wallet?.position?.quantityRaw ?? "0") !== 0n },
    recoveredJourney,
    attribution: { builderCode: "bc_nbogl00z", expectedSuffix: EXPECTED_SUFFIX, checkedOnEverySubmittedTransaction: true },
    noMainnetWrites: true,
    noRealMoney: true,
  };
  mkdirSync(dirname(evidenceFile), { recursive: true });
  writeFileSync(evidenceFile, JSON.stringify(evidence, (_key, v) => typeof v === "bigint" ? v.toString() : v, 2));
  return evidence;
}

async function main() {
  const command = process.argv[2] ?? "preflight";
  if (command === "preflight") {
    const result = await preflight();
    console.log(JSON.stringify({ approvalHash: result.approvalHash, preflightFile, chainId: result.chainId, contract: result.contract, constructorArgs: result.constructorArgs, reserveRaw: result.reserveRaw, spendingCeilingRaw: result.practice.maxBuyUsdcRaw, volatile: result.volatile }, null, 2));
  } else if (command === "status") {
    console.log(JSON.stringify(await testnetStatus(process.argv[3]), null, 2));
  } else if (command === "journey") {
    const hash = process.argv.find((x) => x.startsWith("--approved-hash="))?.split("=")[1] ?? process.argv[3];
    if (!hash) throw new Error("explicit --approved-hash required; no broadcast by default");
    console.log(JSON.stringify(await broadcastJourney(hash), (_key, v) => typeof v === "bigint" ? v.toString() : v, 2));
  } else {
    throw new Error("usage: tsx scripts/testnet-practice.ts preflight|status|journey --approved-hash=<hash>");
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
