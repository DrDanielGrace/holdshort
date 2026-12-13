import { createHash, randomBytes, randomUUID } from "node:crypto";
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { formatUnits } from "viem";
import { getAssetQuote, marketAsset, parseAssetQuantity, revalidateTwoWayQuoteAtBlock } from "./baseMarket.ts";
import { dataDir } from "./paths.ts";

/** Practice ledger v2. Long practice uses virtual cash only. “Test a price
 * drop” is a separate dated exercise: entry uses the real sell estimate and
 * close uses the real same-size buy-back estimate, but it never changes cash,
 * holdings, realized portfolio results, research accuracy or trade history. */
export const PRACTICE_START_CASH_RAW = (10_000n * 1_000_000n).toString();
export const PRACTICE_RULES_VERSION = "practice-v2-long-plus-separated-drop-test";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const practiceFile = join(dataDir(root), "practice-v1.json");

export type PracticeAction = "open-long" | "close-long" | "open-short" | "close-short";
interface QuoteTicket {
  ticketId: string;
  asset: string;
  action: PracticeAction;
  quantity: string;
  quantityRaw: string;
  usdcRaw: string;
  quoteSide: "buy-cost" | "sell-proceeds";
  chainId: number;
  blockNumber: string;
  blockHash: string;
  issuedAt: string;
  expiresAt: string;
  usedAt: string | null;
}
interface LedgerEntry {
  id: string;
  idempotencyKey: string;
  type: PracticeAction | "start" | "reset";
  asset?: string;
  at: string;
  quantity?: string;
  quantityRaw?: string;
  usdcRaw?: string;
  cashAfterRaw?: string;
  realizedPnlRaw?: string;
  exercisePnlRaw?: string;
  blockNumber?: string;
  blockHash?: string;
  ticketId?: string;
  researchCallId?: string | null;
  note?: string;
}
interface LongPosition { quantityRaw: string; costBasisRaw: string }
interface ShortExercisePosition { quantityRaw: string; entryNotionalRaw: string; realizedPnlRaw: string }
interface PortfolioSnapshot {
  cashRaw: string;
  positions: Record<string, LongPosition>;
}
interface DecisionEvaluation {
  evaluatedAt: string;
  blockNumber: string;
  blockHash: string;
  actualValueRaw: string;
  baselineValueRaw: string;
  differenceRaw: string;
  final: boolean;
  reason: string;
}
interface DecisionComparison {
  id: string;
  startedAt: string;
  horizonAt: string;
  endedAt: string | null;
  status: "pending" | "frozen" | "unavailable";
  trigger: string;
  before: PortfolioSnapshot;
  evaluation: DecisionEvaluation | null;
  note: string;
}
interface PracticePeriod {
  periodId: string;
  createdAt: string;
  startingCashRaw: string;
  cashRaw: string;
  positions: Record<string, LongPosition>;
  shortExercises: Record<string, ShortExercisePosition>;
  realizedPnlRaw: string;
  exerciseRealizedPnlRaw: string;
  ledger: LedgerEntry[];
  tickets: QuoteTicket[];
  decisions: DecisionComparison[];
}
interface IdempotencyRecord {
  key: string;
  operation: "order" | "reset";
  fingerprint: string;
  createdAt: string;
  result: {
    periodId: string;
    ledgerEntry: LedgerEntry;
    sourcePeriodId?: string;
    successorPeriodId?: string;
  };
}
interface PracticeSession {
  sessionHash: string;
  activePeriodId: string;
  periods: PracticePeriod[];
  idempotency?: Record<string, IdempotencyRecord>;
}
interface PracticeFile { version: 2; sessions: Record<string, PracticeSession> }

export class IdempotencyConflictError extends Error {
  status = 409;
  code = "IDEMPOTENCY_CONFLICT";
  details: unknown;
  constructor(message: string, details: unknown = {}) {
    super(message);
    this.name = "IdempotencyConflictError";
    this.details = details;
  }
}
export class PracticeStorageError extends Error {
  status = 503;
  code = "PRACTICE_STORAGE_RECOVERY_REQUIRED";
  constructor(message: string) {
    super(message);
    this.name = "PracticeStorageError";
  }
}

function emptyFile(): PracticeFile { return { version: 2, sessions: {} }; }
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value as Record<string, unknown>).sort().map((k) => `${JSON.stringify(k)}:${stable((value as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(value);
}
function fingerprint(value: unknown): string { return createHash("sha256").update(stable(value)).digest("hex"); }
function orderFingerprint(ticketId: string, researchCallId: string | null): string {
  return fingerprint({ operation: "order", ticketId, researchCallId });
}
function resetFingerprint(): string { return fingerprint({ operation: "reset" }); }
function ensureIdempotency(session: PracticeSession): Record<string, IdempotencyRecord> {
  if (!session.idempotency || typeof session.idempotency !== "object") session.idempotency = {};
  // Reconstruct pre-fix records so a restart does not make old successful keys reusable.
  for (const period of session.periods) {
    for (const entry of period.ledger ?? []) {
      const key = String(entry.idempotencyKey ?? "");
      if (!key || session.idempotency[key]) continue;
      if (["open-long", "close-long", "open-short", "close-short"].includes(entry.type) && entry.ticketId) {
        session.idempotency[key] = { key, operation: "order", fingerprint: orderFingerprint(entry.ticketId, entry.researchCallId ?? null), createdAt: entry.at, result: { periodId: period.periodId, ledgerEntry: entry } };
      } else if (entry.type === "reset") {
        session.idempotency[key] = { key, operation: "reset", fingerprint: resetFingerprint(), createdAt: entry.at, result: { periodId: period.periodId, ledgerEntry: entry, successorPeriodId: period.periodId } };
      }
    }
  }
  return session.idempotency;
}
function findPeriod(session: PracticeSession, periodId: string | undefined): PracticePeriod | null {
  return periodId ? session.periods.find((p) => p.periodId === periodId) ?? null : null;
}
function migratePeriod(old: any): PracticePeriod {
  const positions: Record<string, LongPosition> = old.positions && typeof old.positions === "object" ? old.positions : {};
  const shorts: Record<string, ShortExercisePosition> = old.shortExercises && typeof old.shortExercises === "object" ? old.shortExercises : {};
  if (!Object.keys(positions).length && BigInt(old.longQtyRaw ?? "0") > 0n) positions.SPCXc = { quantityRaw: old.longQtyRaw, costBasisRaw: old.longCostBasisRaw ?? "0" };
  if (!Object.keys(shorts).length && BigInt(old.shortQtyRaw ?? "0") > 0n) shorts.SPCXc = { quantityRaw: old.shortQtyRaw, entryNotionalRaw: old.shortEntryNotionalRaw ?? "0", realizedPnlRaw: "0" };
  return {
    periodId: String(old.periodId ?? `pp-${randomUUID()}`),
    createdAt: String(old.createdAt ?? new Date().toISOString()),
    startingCashRaw: String(old.startingCashRaw ?? PRACTICE_START_CASH_RAW),
    cashRaw: String(old.cashRaw ?? PRACTICE_START_CASH_RAW),
    positions,
    shortExercises: shorts,
    realizedPnlRaw: String(old.realizedPnlRaw ?? "0"),
    exerciseRealizedPnlRaw: String(old.exerciseRealizedPnlRaw ?? "0"),
    ledger: Array.isArray(old.ledger) ? old.ledger : [],
    tickets: Array.isArray(old.tickets) ? old.tickets : [],
    decisions: Array.isArray(old.decisions) ? old.decisions : [],
  };
}
function readPracticeFile(): PracticeFile {
  if (!existsSync(practiceFile)) return emptyFile();
  let parsed: any;
  try {
    parsed = JSON.parse(readFileSync(practiceFile, "utf8"));
    if (!parsed || parsed.version !== 2 || !parsed.sessions || typeof parsed.sessions !== "object" || Array.isArray(parsed.sessions)) throw new Error("practice schema invalid");
  } catch (error) {
    const backup = `${practiceFile}.unreadable-backup`;
    try { if (!existsSync(backup)) copyFileSync(practiceFile, backup); } catch { /* original remains untouched even if backup fails */ }
    throw new PracticeStorageError(`Practice ledger is unreadable or invalid; recovery required. Original preserved and backup copy attempted. ${error instanceof Error ? error.message : ""}`.trim());
  }
  const sessions: Record<string, PracticeSession> = {};
  for (const [hash, row] of Object.entries<any>(parsed.sessions)) {
    if (!row || !Array.isArray(row.periods)) throw new PracticeStorageError("Practice ledger schema invalid: session periods missing; recovery required");
    const session: PracticeSession = {
      sessionHash: hash,
      activePeriodId: String(row.activePeriodId ?? row.periods[0]?.periodId ?? ""),
      periods: row.periods.map(migratePeriod),
      idempotency: row.idempotency && typeof row.idempotency === "object" ? row.idempotency : {},
    };
    ensureIdempotency(session);
    sessions[hash] = session;
  }
  return { version: 2, sessions };
}
function writePracticeFile(state: PracticeFile) {
  mkdirSync(dirname(practiceFile), { recursive: true });
  const tmp = `${practiceFile}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
  renameSync(tmp, practiceFile);
}
export function practiceSessionHash(token: string): string {
  if (!/^[A-Za-z0-9_-]{24,120}$/.test(token)) throw new Error("missing or malformed practice session");
  return createHash("sha256").update(token).digest("hex");
}
function bi(v: string | undefined | null): bigint { return BigInt(v ?? "0"); }
function qtyToDecimal(raw: bigint): string { return formatUnits(raw, 8); }
function proportional(total: bigint, part: bigint, whole: bigint): bigint {
  return whole === 0n ? 0n : (total * part) / whole;
}
function newPeriod(now = new Date()): PracticePeriod {
  return {
    periodId: `pp-${randomUUID()}`,
    createdAt: now.toISOString(),
    startingCashRaw: PRACTICE_START_CASH_RAW,
    cashRaw: PRACTICE_START_CASH_RAW,
    positions: {},
    shortExercises: {},
    realizedPnlRaw: "0",
    exerciseRealizedPnlRaw: "0",
    ledger: [],
    tickets: [],
    decisions: [],
  };
}
function activePeriod(session: PracticeSession): PracticePeriod | null {
  return session.periods.find((p) => p.periodId === session.activePeriodId) ?? null;
}
function nonZeroPositions(positions: Record<string, LongPosition>) {
  return Object.entries(positions).filter(([, p]) => bi(p.quantityRaw) > 0n);
}
function activePositions(positions: Record<string, LongPosition>) {
  return Object.fromEntries(Object.entries(positions).filter(([, p]) => bi(p.quantityRaw) > 0n));
}
function activeShortExercises(exercises: Record<string, ShortExercisePosition>) {
  return Object.fromEntries(Object.entries(exercises).filter(([, x]) => bi(x.quantityRaw) > 0n));
}
function snapshotPeriod(period: PracticePeriod): PortfolioSnapshot {
  return { cashRaw: period.cashRaw, positions: JSON.parse(JSON.stringify(activePositions(period.positions))) };
}

/* One global mutation chain protects this process, and a small atomic lock file
 * prevents a second local server process from writing the same guest JSON store.
 * A crash leaves a fail-closed lock until the dead writer can be identified; it
 * is never silently treated as a fresh store. */
let practiceChain: Promise<unknown> = Promise.resolve();
const practiceLockFile = join(dataDir(root), "practice-v1.lock");
function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}
async function acquirePracticeFileLock(): Promise<void> {
  mkdirSync(dirname(practiceLockFile), { recursive: true });
  const started = Date.now();
  for (;;) {
    try {
      const fd = openSync(practiceLockFile, "wx");
      writeFileSync(fd, JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }));
      closeSync(fd);
      return;
    } catch (error: any) {
      if (error?.code !== "EEXIST") throw error;
      try {
        const row = JSON.parse(readFileSync(practiceLockFile, "utf8")) as { pid?: number };
        if (row.pid && row.pid !== process.pid && !pidAlive(row.pid)) unlinkSync(practiceLockFile);
      } catch { /* corrupted lock is treated as busy/recovery-needed, never ignored */ }
      if (Date.now() - started > 20_000) throw new PracticeStorageError("Practice ledger is locked by another writer or a stale lock; recovery required");
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
}
function releasePracticeFileLock() {
  try { unlinkSync(practiceLockFile); } catch { /* another process must never be treated as released */ }
}
async function withPracticeLock<T>(_key: string, fn: () => Promise<T>): Promise<T> {
  const run = practiceChain.catch(() => undefined).then(async () => {
    await acquirePracticeFileLock();
    try { return await fn(); }
    finally { releasePracticeFileLock(); }
  });
  practiceChain = run;
  return run;
}

const SHORT_DISCLOSURE = "Test a price drop is separate from the portfolio. Entry uses the real sell estimate and closing uses the real same-size buy-back estimate. No asset was borrowed; financing, margin, liquidation, network and execution costs are excluded. Open exercise notional is capped against uncommitted virtual cash, so leverage is not supported. It never changes virtual cash, holdings, realized portfolio P&L, rankings, accuracy or actual trade history.";

function publicPeriod(period: PracticePeriod) {
  return {
    periodId: period.periodId,
    createdAt: period.createdAt,
    persistence: "Stored locally on this server in the practice namespace until reset or local data removal. Single-instance fallback; never placed in shared caches or public metrics.",
    startingCashRaw: period.startingCashRaw,
    cashRaw: period.cashRaw,
    cash: formatUnits(BigInt(period.cashRaw), 6),
    positions: activePositions(period.positions),
    shortExercises: activeShortExercises(period.shortExercises),
    realizedPnlRaw: period.realizedPnlRaw,
    realizedPnl: formatUnits(BigInt(period.realizedPnlRaw), 6),
    exerciseRealizedPnlRaw: period.exerciseRealizedPnlRaw,
    exerciseRealizedPnl: formatUnits(BigInt(period.exerciseRealizedPnlRaw), 6),
    ledger: period.ledger.slice(0, 150),
    decisions: period.decisions,
  };
}

async function valueSnapshotAtBlock(snapshot: PortfolioSnapshot, blockNumber: string, blockHash?: string) {
  let total = bi(snapshot.cashRaw);
  const rows: any[] = [];
  for (const [symbol, pos] of nonZeroPositions(snapshot.positions)) {
    const amount = qtyToDecimal(bi(pos.quantityRaw));
    const q = await revalidateTwoWayQuoteAtBlock(amount, blockNumber, blockHash, symbol);
    if (q.sellFullConsumptionUncertain) throw new Error(`sell mark uncertain for ${symbol}`);
    total += BigInt(q.sellUsdcRaw);
    rows.push({ asset: symbol, quantity: amount, sellUsdcRaw: q.sellUsdcRaw });
  }
  return { valueRaw: total.toString(), rows };
}

async function latestPortfolioValue(snapshot: PortfolioSnapshot) {
  const entries = nonZeroPositions(snapshot.positions);
  if (!entries.length) return { available: true as const, valueRaw: snapshot.cashRaw, blockNumber: null, rows: [] };
  const quotes = await Promise.all(entries.map(async ([symbol, pos]) => {
    const amount = qtyToDecimal(bi(pos.quantityRaw));
    const q = await getAssetQuote(symbol, amount);
    return { symbol, amount, q };
  }));
  const block = quotes[0].q.block.number;
  if (!quotes.every((x) => x.q.block.number === block)) return { available: false as const, reason: "fresh asset marks landed on different blocks" };
  let total = bi(snapshot.cashRaw);
  const rows = quotes.map((x) => {
    total += BigInt(x.q.quote.usdcOutRaw ?? "0");
    return { asset: x.symbol, quantity: x.amount, sellUsdcRaw: x.q.quote.usdcOutRaw, blockNumber: x.q.block.number, blockHash: x.q.block.hash };
  });
  return { available: true as const, valueRaw: total.toString(), blockNumber: block, blockHash: quotes[0].q.block.hash, blockTimestampUtc: quotes[0].q.block.timestampUtc, rows };
}

async function settleDecisionAtBlock(decision: DecisionComparison, actual: PortfolioSnapshot, blockNumber: string, blockHash: string, final: boolean, now = new Date()) {
  const [actualValue, baselineValue] = await Promise.all([
    valueSnapshotAtBlock(actual, blockNumber, blockHash),
    valueSnapshotAtBlock(decision.before, blockNumber, blockHash),
  ]);
  const difference = bi(actualValue.valueRaw) - bi(baselineValue.valueRaw);
  decision.evaluation = {
    evaluatedAt: now.toISOString(),
    blockNumber,
    blockHash,
    actualValueRaw: actualValue.valueRaw,
    baselineValueRaw: baselineValue.valueRaw,
    differenceRaw: difference.toString(),
    final,
    reason: final ? "Actual post-decision portfolio versus unchanged pre-decision cash/holdings at the same pinned block and exact remaining sizes." : "Provisional same-block comparison; not frozen yet.",
  };
  if (final) {
    decision.status = "frozen";
    decision.endedAt = now.toISOString();
  }
}

async function settleDueDecision(period: PracticePeriod, now = new Date()) {
  const decision = period.decisions.find((d) => d.status === "pending");
  if (!decision || now.getTime() < Date.parse(decision.horizonAt)) return;
  try {
    const latest = await latestPortfolioValue(snapshotPeriod(period));
    if (!latest.available) throw new Error(latest.reason ?? "same-block portfolio mark unavailable");
    let blockNumber = latest.blockNumber;
    let blockHash = latest.blockHash;
    let blockTimestampUtc = latest.blockTimestampUtc;
    if (!blockNumber || !blockHash) {
      // A fully closed portfolio has no asset rows, but the unchanged baseline
      // may still hold assets. Use one pinned read-only block as the common clock.
      const marker = await getAssetQuote("SPCXc", "1");
      blockNumber = marker.block.number;
      blockHash = marker.block.hash;
      blockTimestampUtc = marker.block.timestampUtc;
    }
    const horizonMs = Date.parse(decision.horizonAt);
    const markMs = blockTimestampUtc ? Date.parse(blockTimestampUtc) : now.getTime();
    if (markMs < horizonMs || markMs > horizonMs + 5 * 60 * 1000) throw new Error("one-hour evaluation mark fell outside the bounded horizon window");
    await settleDecisionAtBlock(decision, snapshotPeriod(period), blockNumber, blockHash, true, now);
  } catch {
    // Temporary quote/RPC failures or a block fractionally before the exact
    // horizon must not burn the outcome. Retry until the bounded window ends.
    if (now.getTime() > Date.parse(decision.horizonAt) + 5 * 60 * 1000) {
      decision.status = "unavailable";
      decision.endedAt = now.toISOString();
      decision.evaluation = null;
    }
  }
}

async function closeActiveDecisionForNextTrade(period: PracticePeriod, blockNumber: string, blockHash: string, now: Date) {
  const decision = period.decisions.find((d) => d.status === "pending");
  if (!decision) return;
  try {
    await settleDecisionAtBlock(decision, snapshotPeriod(period), blockNumber, blockHash, true, now);
  } catch {
    decision.status = "unavailable";
    decision.endedAt = now.toISOString();
    decision.evaluation = null;
  }
}


/** Price the decision that a new trade would close without mutating it. The
 * caller commits the returned replacement only after the quote expiry has been
 * rechecked; an expired ticket therefore cannot partially write a decision. */
async function previewCloseActiveDecisionForNextTrade(period: PracticePeriod, blockNumber: string, blockHash: string, now: Date): Promise<DecisionComparison | null> {
  const decision = period.decisions.find((d) => d.status === "pending");
  if (!decision) return null;
  const preview = JSON.parse(JSON.stringify(decision)) as DecisionComparison;
  try {
    await settleDecisionAtBlock(preview, snapshotPeriod(period), blockNumber, blockHash, true, now);
  } catch {
    preview.status = "unavailable";
    preview.endedAt = now.toISOString();
    preview.evaluation = null;
  }
  return preview;
}

function idempotentReplay(session: PracticeSession, record: IdempotencyRecord) {
  const original = findPeriod(session, record.result.periodId);
  const current = activePeriod(session);
  if (!original) throw new PracticeStorageError("Original idempotent operation result is missing; practice recovery required");
  return {
    ok: true,
    duplicate: true,
    replayed: true,
    ledgerEntry: record.result.ledgerEntry,
    period: publicPeriod(original),
    currentPeriod: current ? publicPeriod(current) : null,
  };
}

async function markPeriod(period: PracticePeriod) {
  const positions: any[] = [];
  let total = bi(period.cashRaw);
  let complete = true;
  await Promise.all(nonZeroPositions(period.positions).map(async ([symbol, pos]) => {
    try {
      const qty = bi(pos.quantityRaw);
      const amount = qtyToDecimal(qty);
      const q = await getAssetQuote(symbol, amount);
      const proceeds = BigInt(q.quote.usdcOutRaw ?? "0");
      positions.push({
        asset: symbol,
        quantity: amount,
        quantityRaw: pos.quantityRaw,
        costBasisRaw: pos.costBasisRaw,
        blockNumber: q.block.number,
        sellProceedsRaw: proceeds.toString(),
        sellProceeds: formatUnits(proceeds, 6),
        unrealizedPnlRaw: (proceeds - bi(pos.costBasisRaw)).toString(),
        unrealizedPnl: formatUnits(proceeds - bi(pos.costBasisRaw), 6),
        expiresAt: q.expiresAt,
      });
    } catch (error) {
      complete = false;
      positions.push({ asset: symbol, quantityRaw: pos.quantityRaw, unavailable: true, reason: "fresh full-size sell estimate unavailable; value is unknown, not zero" });
    }
  }));
  for (const row of positions) if (!row.unavailable) total += bi(row.sellProceedsRaw);
  const exercises: any[] = [];
  await Promise.all(Object.entries(period.shortExercises).filter(([, x]) => bi(x.quantityRaw) > 0n).map(async ([symbol, pos]) => {
    try {
      const qty = bi(pos.quantityRaw);
      const amount = qtyToDecimal(qty);
      const q = await getAssetQuote(symbol, amount);
      const closeCost = BigInt(q.quote.buy.usdcCostRaw ?? "0");
      const pnl = bi(pos.entryNotionalRaw) - closeCost;
      exercises.push({ asset: symbol, quantity: amount, quantityRaw: pos.quantityRaw, entryNotionalRaw: pos.entryNotionalRaw, closeCostRaw: closeCost.toString(), closeCost: formatUnits(closeCost, 6), exercisePnlRaw: pnl.toString(), exercisePnl: formatUnits(pnl, 6), blockNumber: q.block.number, expiresAt: q.expiresAt });
    } catch {
      exercises.push({ asset: symbol, quantityRaw: pos.quantityRaw, unavailable: true, reason: "fresh same-size buy-back estimate unavailable; exercise value is unknown, not zero" });
    }
  }));
  return {
    available: complete,
    incomplete: !complete,
    markedAt: new Date().toISOString(),
    positions,
    shortExercises: exercises,
    portfolioValueRaw: complete ? total.toString() : null,
    portfolioValue: complete ? formatUnits(total, 6) : null,
    totalReturnRaw: complete ? (total - bi(period.startingCashRaw)).toString() : null,
    totalReturn: complete ? formatUnits(total - bi(period.startingCashRaw), 6) : null,
    note: "Portfolio value includes virtual cash plus open long practice holdings only. Price-drop exercises are shown separately and excluded by design.",
  };
}

/** Evaluate all due one-hour comparisons without a page visit. Late or missing
 * marks become unavailable rather than being mislabelled as one-hour outcomes. */
export async function settleDuePracticeDecisions(now = new Date()) {
  return withPracticeLock("all", async () => {
    const file = readPracticeFile();
    let changed = false;
    for (const session of Object.values(file.sessions)) {
      for (const period of session.periods) {
        const before = period.decisions.map((d) => `${d.id}:${d.status}`).join("|");
        await settleDueDecision(period, now);
        if (period.decisions.map((d) => `${d.id}:${d.status}`).join("|") !== before) changed = true;
      }
    }
    if (changed) writePracticeFile(file);
    return { settledScanAt: now.toISOString(), changed };
  });
}

let practiceDecisionSampler: NodeJS.Timeout | null = null;
let practiceDecisionSampling = false;
export function startPracticeDecisionSampler(intervalMs = 30_000) {
  if (practiceDecisionSampler) return { started: false, reason: "already running" };
  const tick = async () => {
    if (practiceDecisionSampling) return;
    practiceDecisionSampling = true;
    try { await settleDuePracticeDecisions(new Date()); } catch { /* next tick retries */ }
    finally { practiceDecisionSampling = false; }
  };
  practiceDecisionSampler = setInterval(tick, intervalMs);
  practiceDecisionSampler.unref();
  return { started: true, intervalMs };
}
export function stopPracticeDecisionSampler() {
  if (practiceDecisionSampler) clearInterval(practiceDecisionSampler);
  practiceDecisionSampler = null;
}

export async function getPracticeState(sessionToken: string) {
  const hash = practiceSessionHash(sessionToken);
  return withPracticeLock(hash, async () => {
    const file = readPracticeFile();
    const session = file.sessions[hash];
    const period = session ? activePeriod(session) : null;
    if (!session || !period) return { started: false as const, rulesVersion: PRACTICE_RULES_VERSION };
    await settleDueDecision(period);
    writePracticeFile(file);
    const marked = await markPeriod(period).catch((error) => ({ available: false as const, incomplete: true, error: "market marks unavailable", positions: [], shortExercises: [] }));
    return { started: true as const, rulesVersion: PRACTICE_RULES_VERSION, period: publicPeriod(period), mark: marked, shortSimulationDisclosure: SHORT_DISCLOSURE };
  });
}

function ensurePeriod(file: PracticeFile, hash: string) {
  let session = file.sessions[hash];
  if (!session) {
    const period = newPeriod();
    period.ledger.push({ id: `le-${randomUUID()}`, idempotencyKey: `start-${period.periodId}`, type: "start", at: period.createdAt, cashAfterRaw: period.cashRaw, note: "Virtual 10,000 USDC practice period started; no assets held" });
    session = { sessionHash: hash, activePeriodId: period.periodId, periods: [period] };
    file.sessions[hash] = session;
  }
  const period = activePeriod(session);
  if (!period) throw new Error("active practice period missing");
  return { session, period };
}

export async function startPractice(sessionToken: string) {
  const hash = practiceSessionHash(sessionToken);
  return withPracticeLock(hash, async () => {
    const file = readPracticeFile();
    const existing = file.sessions[hash];
    if (existing && activePeriod(existing)) return { ok: true, alreadyStarted: true, period: publicPeriod(activePeriod(existing)!) };
    const { period } = ensurePeriod(file, hash);
    writePracticeFile(file);
    return { ok: true, alreadyStarted: false, period: publicPeriod(period) };
  });
}
function duplicateKey(file: PracticeFile, hash: string, idempotencyKey: string) {
  const session = file.sessions[hash];
  if (!session) return null;
  for (const p of session.periods) {
    const hit = p.ledger.find((l) => l.idempotencyKey === idempotencyKey);
    if (hit) return hit;
  }
  return null;
}
export async function resetPractice(sessionToken: string, idempotencyKey: string) {
  const hash = practiceSessionHash(sessionToken);
  if (!/^[A-Za-z0-9_-]{8,100}$/.test(idempotencyKey)) throw new Error("valid idempotency key required");
  return withPracticeLock(hash, async () => {
    const file = readPracticeFile();
    const session = file.sessions[hash];
    if (!session) throw new Error("practice account has not started");
    const records = ensureIdempotency(session);
    const keyFingerprint = resetFingerprint();
    const existing = records[idempotencyKey];
    const current = activePeriod(session);
    if (existing) {
      if (existing.operation !== "reset" || existing.fingerprint !== keyFingerprint) {
        throw new IdempotencyConflictError("idempotency key was already used for a different practice operation or payload", { keyOperation: existing.operation });
      }
      const original = findPeriod(session, existing.result.successorPeriodId ?? existing.result.periodId);
      if (!original) throw new PracticeStorageError("Original reset result is missing; practice recovery required");
      return { ok: true, duplicate: true, period: publicPeriod(original), currentPeriod: current ? publicPeriod(current) : null, replayed: true };
    }
    if (!current) throw new Error("active practice period missing");

    // Different keys in concurrent tabs must not fork one source period into two
    // empty successor periods. Reuse the first committed successor for that source.
    const priorSuccessor = Object.values(records).find((r) => r.operation === "reset" && r.result.sourcePeriodId === current.periodId && findPeriod(session, r.result.successorPeriodId));
    if (priorSuccessor) {
      const successor = findPeriod(session, priorSuccessor.result.successorPeriodId)!;
      return { ok: true, duplicate: true, successorReused: true, period: publicPeriod(successor), currentPeriod: publicPeriod(activePeriod(session) ?? successor), replayed: true };
    }

    const period = newPeriod();
    const entry: LedgerEntry = { id: `le-${randomUUID()}`, idempotencyKey, type: "reset", at: period.createdAt, cashAfterRaw: period.cashRaw, note: "New practice period; prior periods are preserved and agent outcomes are unchanged" };
    period.ledger.push(entry);
    session.periods.unshift(period);
    session.activePeriodId = period.periodId;
    records[idempotencyKey] = {
      key: idempotencyKey,
      operation: "reset",
      fingerprint: keyFingerprint,
      createdAt: period.createdAt,
      result: { periodId: period.periodId, ledgerEntry: entry, sourcePeriodId: current.periodId, successorPeriodId: period.periodId },
    };
    writePracticeFile(file);
    return { ok: true, duplicate: false, period: publicPeriod(period), currentPeriod: publicPeriod(period) };
  });
}

function actionQuoteSide(action: PracticeAction): "buy-cost" | "sell-proceeds" {
  return action === "open-long" || action === "close-short" ? "buy-cost" : "sell-proceeds";
}
export async function issuePracticeQuote(sessionToken: string, action: PracticeAction, quantityInput: string, symbol = "SPCXc") {
  const hash = practiceSessionHash(sessionToken);
  if (!["open-long", "close-long", "open-short", "close-short"].includes(action)) throw new Error("unknown practice action");
  const asset = marketAsset(symbol);
  if (!asset.enabled) throw new Error(`${asset.symbol} is watch-only. Practice orders are disabled because a complete verified two-way quote is unavailable.`);
  const parsed = parseAssetQuantity(quantityInput, asset);
  return withPracticeLock(hash, async () => {
    const file = readPracticeFile();
    const session = file.sessions[hash];
    const period = session ? activePeriod(session) : null;
    if (!session || !period) throw new Error("start the practice portfolio first");
    const quote = await getAssetQuote(asset.symbol, parsed.amount);
    const side = actionQuoteSide(action);
    const usdcRaw = side === "buy-cost" ? quote.quote.buy.usdcCostRaw : quote.quote.usdcOutRaw;
    if (!usdcRaw) throw new Error("quote side unavailable");
    validateOrderAgainstPeriod(period, asset.symbol, action, parsed.raw, BigInt(usdcRaw));
    const ticket: QuoteTicket = {
      ticketId: `qt-${randomBytes(16).toString("hex")}`,
      asset: asset.symbol,
      action,
      quantity: parsed.amount,
      quantityRaw: parsed.raw.toString(),
      usdcRaw,
      quoteSide: side,
      chainId: quote.chainId,
      blockNumber: quote.block.number,
      blockHash: quote.block.hash,
      issuedAt: new Date().toISOString(),
      expiresAt: quote.expiresAt,
      usedAt: null,
    };
    period.tickets.unshift(ticket);
    period.tickets = period.tickets.slice(0, 40);
    writePracticeFile(file);
    return {
      ok: true,
      ticket,
      market: quote,
      confirmBefore: ticket.expiresAt,
      disclosure: action.includes("short") ? SHORT_DISCLOSURE : "Practice long uses the same-block exact-size buy estimate for entry and sell estimate for closing. Network fees, ordering and execution are excluded.",
    };
  });
}

function openExerciseNotional(period: PracticePeriod): bigint {
  return Object.values(period.shortExercises).reduce((sum, x) => sum + (bi(x.quantityRaw) > 0n ? bi(x.entryNotionalRaw) : 0n), 0n);
}

function validateOrderAgainstPeriod(period: PracticePeriod, asset: string, action: PracticeAction, qty: bigint, usdc: bigint) {
  const long = period.positions[asset] ?? { quantityRaw: "0", costBasisRaw: "0" };
  const exercise = period.shortExercises[asset] ?? { quantityRaw: "0", entryNotionalRaw: "0", realizedPnlRaw: "0" };
  const uncommittedCash = bi(period.cashRaw) - openExerciseNotional(period);
  if (action === "open-long" && uncommittedCash < usdc) throw new Error("insufficient uncommitted virtual cash for this practice buy; open price-drop exposure is reserved");
  if (action === "close-long" && bi(long.quantityRaw) < qty) throw new Error(`insufficient ${asset} practice quantity for this sale`);
  if (action === "open-short" && uncommittedCash < usdc) throw new Error("price-drop exercise notional exceeds uncommitted virtual cash; leverage is not supported");
  if (action === "close-short" && bi(exercise.quantityRaw) < qty) throw new Error(`insufficient open ${asset} price-drop quantity to close`);
}

export async function confirmPracticeOrder(sessionToken: string, input: { ticketId?: string; idempotencyKey?: string; researchCallId?: string | null }) {
  const hash = practiceSessionHash(sessionToken);
  const idempotencyKey = String(input.idempotencyKey ?? "");
  if (!/^[A-Za-z0-9_-]{8,100}$/.test(idempotencyKey)) throw new Error("valid idempotency key required");
  const ticketId = String(input.ticketId ?? "");
  const researchCallId = input.researchCallId ?? null;
  const requestFingerprint = orderFingerprint(ticketId, researchCallId);
  return withPracticeLock(hash, async () => {
    const file = readPracticeFile();
    const session = file.sessions[hash];
    if (!session) throw new Error("start the practice portfolio first");
    const records = ensureIdempotency(session);

    // Replay is checked before active-period, ticket-expiry and ticket-used
    // validation. A retry must reproduce the original committed result even if
    // state later moved on or the process restarted.
    const existing = records[idempotencyKey];
    if (existing) {
      if (existing.operation !== "order" || existing.fingerprint !== requestFingerprint) {
        throw new IdempotencyConflictError("idempotency key was already used for a different practice operation or payload", {
          keyOperation: existing.operation,
          expectedFingerprint: existing.fingerprint,
        });
      }
      return idempotentReplay(session, existing);
    }

    const period = activePeriod(session);
    if (!period) throw new Error("active practice period missing");
    const ticket = period.tickets.find((t) => t.ticketId === ticketId);
    if (!ticket) throw new Error("quote ticket not found for this practice session");
    if (ticket.usedAt) throw new Error("quote ticket already used");
    if (Date.now() >= Date.parse(ticket.expiresAt)) throw new Error("quote expired; refresh and confirm again");
    const recheck = await revalidateTwoWayQuoteAtBlock(ticket.quantity, ticket.blockNumber, ticket.blockHash, ticket.asset);
    if (recheck.sellFullConsumptionUncertain || recheck.buyFullConsumptionUncertain) throw new Error("pinned quote consumption uncertain; order refused");
    const expected = ticket.quoteSide === "buy-cost" ? recheck.buyUsdcRaw : recheck.sellUsdcRaw;
    if (expected !== ticket.usdcRaw) throw new Error("quote ticket does not revalidate exactly; order refused");
    // Network validation can consume the final seconds of a ticket. Recheck the
    // immutable expiry after that await and before any portfolio mutation.
    if (Date.now() >= Date.parse(ticket.expiresAt)) throw new Error("quote expired during validation; refresh and confirm again");
    const asset = ticket.asset;
    const qty = BigInt(ticket.quantityRaw);
    const usdc = BigInt(ticket.usdcRaw);
    validateOrderAgainstPeriod(period, asset, ticket.action, qty, usdc);
    const now = new Date();
    let realized = 0n;
    let exercisePnl = 0n;
    const isPortfolioDecision = ticket.action === "open-long" || ticket.action === "close-long";
    const decisionPreview = isPortfolioDecision ? await previewCloseActiveDecisionForNextTrade(period, ticket.blockNumber, ticket.blockHash, now) : null;
    // Decision valuation is the final asynchronous validation. Absolutely no
    // ticket, decision, cash, position or ledger write may happen if expiry was
    // reached while that valuation was in flight.
    if (Date.now() >= Date.parse(ticket.expiresAt)) throw new Error("quote expired during validation; refresh and confirm again");
    if (decisionPreview) {
      const index = period.decisions.findIndex((d) => d.id === decisionPreview.id);
      if (index >= 0) period.decisions[index] = decisionPreview;
    }
    const beforeSnapshot = snapshotPeriod(period);
    if (ticket.action === "open-long") {
      const pos = period.positions[asset] ?? { quantityRaw: "0", costBasisRaw: "0" };
      period.cashRaw = (bi(period.cashRaw) - usdc).toString();
      pos.quantityRaw = (bi(pos.quantityRaw) + qty).toString();
      pos.costBasisRaw = (bi(pos.costBasisRaw) + usdc).toString();
      period.positions[asset] = pos;
    } else if (ticket.action === "close-long") {
      const pos = period.positions[asset] ?? { quantityRaw: "0", costBasisRaw: "0" };
      const beforeQty = bi(pos.quantityRaw);
      const costBefore = bi(pos.costBasisRaw);
      const costOut = beforeQty === qty ? costBefore : proportional(costBefore, qty, beforeQty);
      realized = usdc - costOut;
      period.cashRaw = (bi(period.cashRaw) + usdc).toString();
      pos.quantityRaw = (beforeQty - qty).toString();
      pos.costBasisRaw = (costBefore - costOut).toString();
      if (bi(pos.quantityRaw) === 0n) delete period.positions[asset];
      else period.positions[asset] = pos;
      period.realizedPnlRaw = (bi(period.realizedPnlRaw) + realized).toString();
    } else if (ticket.action === "open-short") {
      const ex = period.shortExercises[asset] ?? { quantityRaw: "0", entryNotionalRaw: "0", realizedPnlRaw: "0" };
      ex.quantityRaw = (bi(ex.quantityRaw) + qty).toString();
      ex.entryNotionalRaw = (bi(ex.entryNotionalRaw) + usdc).toString();
      period.shortExercises[asset] = ex;
    } else if (ticket.action === "close-short") {
      const ex = period.shortExercises[asset] ?? { quantityRaw: "0", entryNotionalRaw: "0", realizedPnlRaw: "0" };
      const beforeQty = bi(ex.quantityRaw);
      const notionalBefore = bi(ex.entryNotionalRaw);
      const notionalOut = beforeQty === qty ? notionalBefore : proportional(notionalBefore, qty, beforeQty);
      exercisePnl = notionalOut - usdc;
      ex.quantityRaw = (beforeQty - qty).toString();
      ex.entryNotionalRaw = (notionalBefore - notionalOut).toString();
      ex.realizedPnlRaw = (bi(ex.realizedPnlRaw) + exercisePnl).toString();
      if (bi(ex.quantityRaw) === 0n) delete period.shortExercises[asset];
      else period.shortExercises[asset] = ex;
      period.exerciseRealizedPnlRaw = (bi(period.exerciseRealizedPnlRaw) + exercisePnl).toString();
    }
    ticket.usedAt = now.toISOString();
    if (isPortfolioDecision) {
      period.decisions.unshift({
        id: `dc-${randomUUID()}`,
        startedAt: now.toISOString(),
        horizonAt: new Date(now.getTime() + 60 * 60 * 1000).toISOString(),
        endedAt: null,
        status: "pending",
        trigger: ticket.action,
        before: beforeSnapshot,
        evaluation: null,
        note: "What if I had done nothing? Compares the post-decision portfolio with retaining exact pre-decision cash and holdings at the same evaluation block. Ends at the next portfolio decision or one hour, whichever is first.",
      });
    }
    const entry: LedgerEntry = {
      id: `le-${randomUUID()}`,
      idempotencyKey,
      type: ticket.action,
      asset,
      at: now.toISOString(),
      quantity: ticket.quantity,
      quantityRaw: ticket.quantityRaw,
      usdcRaw: ticket.usdcRaw,
      cashAfterRaw: period.cashRaw,
      realizedPnlRaw: realized.toString(),
      exercisePnlRaw: exercisePnl.toString(),
      blockNumber: ticket.blockNumber,
      blockHash: ticket.blockHash,
      ticketId: ticket.ticketId,
      researchCallId,
      note: ticket.action.includes("short") ? "Separate price-drop exercise; portfolio cash/holdings/realized P&L unchanged" : "Practice long using exact-size real market estimate",
    };
    period.ledger.unshift(entry);
    records[idempotencyKey] = {
      key: idempotencyKey,
      operation: "order",
      fingerprint: requestFingerprint,
      createdAt: now.toISOString(),
      result: { periodId: period.periodId, ledgerEntry: entry },
    };
    writePracticeFile(file);
    const marked = await markPeriod(period).catch(() => null);
    return { ok: true, duplicate: false, ledgerEntry: entry, period: publicPeriod(period), currentPeriod: publicPeriod(period), mark: marked };
  });
}
