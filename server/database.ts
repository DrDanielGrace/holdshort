import { MongoClient, type Collection, type Db, type Document } from "mongodb";
import { envConfigured, envValue } from "./env.ts";

/**
 * MongoDB Atlas intelligence memory (optional).
 * - Disabled cleanly when MONGODB_URI is absent: every operation resolves
 *   false/null and the local JSON store remains the working fallback.
 * - Never a source of financial authorisation; a Mongo outage must never
 *   break a request path (all operations swallow and report via status).
 * - Duplicate ingestion is prevented with unique dedupe keys.
 */
export const COLLECTIONS = [
  "observations",
  "assessments",
  "flight_predictions",
  "flight_outcomes",
  "provider_usage",
  "audit_events",
  "analytics_events",
] as const;

export interface IndexSpec { collection: string; keys: Record<string, 1 | -1>; options?: { unique?: boolean; expireAfterSeconds?: number } }

export const INDEX_SPECS: IndexSpec[] = [
  { collection: "observations", keys: { dedupeKey: 1 }, options: { unique: true } },
  { collection: "observations", keys: { entity: 1, observedAt: -1 } },
  { collection: "observations", keys: { airport: 1, observedAt: -1 } },
  { collection: "observations", keys: { expiresAt: 1 }, options: { expireAfterSeconds: 0 } },
  { collection: "assessments", keys: { cacheKey: 1 }, options: { unique: true } },
  { collection: "assessments", keys: { createdAt: -1 } },
  { collection: "flight_predictions", keys: { predictionKey: 1 }, options: { unique: true } },
  { collection: "flight_predictions", keys: { flightNumber: 1, predictedAt: -1 } },
  { collection: "flight_predictions", keys: { origin: 1, predictedAt: -1 } },
  { collection: "flight_outcomes", keys: { predictionKey: 1 }, options: { unique: true } },
  { collection: "provider_usage", keys: { day: 1, provider: 1 }, options: { unique: true } },
  { collection: "audit_events", keys: { createdAt: -1 } },
  { collection: "audit_events", keys: { kind: 1, createdAt: -1 } },
  { collection: "analytics_events", keys: { insertKey: 1 }, options: { unique: true } },
  { collection: "analytics_events", keys: { event: 1, recordedAt: -1 } },
  { collection: "analytics_events", keys: { sessionHash: 1, recordedAt: -1 } },
];

export function observationDedupeKey(sourceId: string, providerEventId: string | null, fallbackId: string): string {
  return `${sourceId}|${providerEventId ?? fallbackId}`;
}

let client: MongoClient | null = null;
let db: Db | null = null;
let connecting: Promise<Db | null> | null = null;
let lastFailureAt = 0;
let connected = false;

/** Local aggregate mirror so usage reporting works with or without Mongo. */
export const localUsage = new Map<string, { requests: number; tokens: number }>();

export function databaseConfigured(): boolean {
  return envConfigured("MONGODB_URI");
}

export function getDatabaseStatus(): { configured: boolean; connected: boolean; database: string } {
  return { configured: databaseConfigured(), connected, database: envValue("MONGODB_DATABASE") || "holdshort" };
}

async function initDatabase(): Promise<Db | null> {
  if (!databaseConfigured()) return null;
  if (db && connected) return db;
  // Cooldown after a failure: never hammer an unreachable cluster per-request.
  if (Date.now() - lastFailureAt < 60_000) return null;
  if (connecting) return connecting;
  connecting = (async () => {
    try {
      client = new MongoClient(envValue("MONGODB_URI"), { serverSelectionTimeoutMS: 4000, connectTimeoutMS: 4000 });
      await client.connect();
      const name = envValue("MONGODB_DATABASE") || "holdshort";
      db = client.db(name);
      for (const spec of INDEX_SPECS) {
        await db.collection(spec.collection).createIndex(spec.keys, spec.options ?? {});
      }
      connected = true;
      return db;
    } catch (err) {
      connected = false;
      lastFailureAt = Date.now();
      console.error("[database] unavailable (local store fallback active):", err instanceof Error ? err.message.split("\n")[0] : "error");
      try { await client?.close(true); } catch { /* ignore */ }
      client = null;
      db = null;
      return null;
    } finally {
      connecting = null;
    }
  })();
  return connecting;
}

async function coll(name: string): Promise<Collection<Document> | null> {
  const database = await initDatabase();
  return database ? database.collection(name) : null;
}

function trimDoc(doc: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(doc)) {
    if (typeof v === "string" && v.length > 2000) out[k] = v.slice(0, 2000);
    else if (v !== undefined) out[k] = v;
  }
  return out;
}

/** Idempotent observation ingest (provider terms permitting — caller decides what to persist). */
export async function upsertObservation(doc: Record<string, unknown>): Promise<boolean> {
  const c = await coll("observations");
  if (!c || typeof doc.dedupeKey !== "string") return false;
  try {
    await c.updateOne({ dedupeKey: doc.dedupeKey }, { $setOnInsert: trimDoc(doc) }, { upsert: true });
    return true;
  } catch { return false; }
}

export async function recordAudit(kind: string, meta: Record<string, unknown> = {}): Promise<boolean> {
  const c = await coll("audit_events");
  if (!c) return false;
  try {
    await c.insertOne(trimDoc({ kind, createdAt: new Date(), ...meta }));
    return true;
  } catch { return false; }
}

/** Record a prediction BEFORE its outcome exists (preserves model + timestamps). */
export async function recordPrediction(doc: Record<string, unknown>): Promise<boolean> {
  const c = await coll("flight_predictions");
  if (!c) {
    if (typeof doc.predictionKey !== "string") return false;
    const local = loadLocalStore();
    if (local.predictions.some((x) => x.predictionKey === doc.predictionKey)) return false;
    local.predictions.push(trimDoc({ predictedAt: new Date().toISOString(), ...doc }));
    saveLocalStore();
    return true;
  }
  if (typeof doc.predictionKey !== "string") return false;
  try {
    const existing = await c.findOne({ predictionKey: doc.predictionKey }, { projection: { _id: 1 } });
    if (existing) return false; // already recorded — predictions are immutable here
    await c.insertOne(trimDoc({ predictedAt: new Date(), ...doc }));
    return true;
  } catch { return false; }
}

export async function recordOutcome(predictionKey: string, outcome: Record<string, unknown>): Promise<boolean> {
  const c = await coll("flight_outcomes");
  if (!c) {
    const local = loadLocalStore();
    if (local.outcomes[predictionKey]) return false;
    local.outcomes[predictionKey] = trimDoc({ predictionKey, recordedAt: new Date().toISOString(), ...outcome });
    saveLocalStore();
    return true;
  }
  try {
    await c.updateOne({ predictionKey }, { $setOnInsert: trimDoc({ predictionKey, recordedAt: new Date(), ...outcome }) }, { upsert: true });
    return true;
  } catch { return false; }
}

export async function getAssessment(cacheKey: string): Promise<Record<string, unknown> | null> {
  const c = await coll("assessments");
  if (!c) return null;
  try {
    const doc = await c.findOne({ cacheKey });
    if (!doc) return null;
    const exp = (doc as unknown as Record<string, unknown>).expiresAt;
    const expMs = exp instanceof Date ? exp.getTime() : typeof exp === "string" ? Date.parse(exp) : NaN;
    if (!Number.isFinite(expMs) || expMs <= Date.now()) return null; // stale assessments are never served (D7)
    return doc as unknown as Record<string, unknown>;
  } catch { return null; }
}

export async function recordAssessment(cacheKey: string, briefing: Record<string, unknown>, expiresAt?: Date): Promise<boolean> {
  const c = await coll("assessments");
  if (!c) return false;
  try {
    await c.updateOne(
      { cacheKey },
      {
        $set: trimDoc({ briefing, expiresAt: expiresAt ?? new Date(Date.now() + 10 * 60 * 1000), updatedAt: new Date() }),
        $setOnInsert: { cacheKey, createdAt: new Date() },
      },
      { upsert: true },
    );
    return true;
  } catch { return false; }
}

/** Aggregate provider usage (also mirrored locally for /api/metrics). */
export async function incrementProviderUsage(provider: string, requests: number, tokens: number): Promise<void> {
  const day = new Date().toISOString().slice(0, 10);
  const key = `${day}|${provider}`;
  const local = localUsage.get(key) ?? { requests: 0, tokens: 0 };
  local.requests += requests;
  local.tokens += tokens;
  localUsage.set(key, local);

  const c = await coll("provider_usage");
  if (!c) return;
  try {
    await c.updateOne(
      { day, provider },
      { $inc: { requests, tokens }, $set: { updatedAt: new Date() } },
      { upsert: true },
    );
  } catch { /* local mirror already updated */ }
}

export function localUsageSnapshot(): Record<string, { requests: number; tokens: number }> {
  return Object.fromEntries(localUsage.entries());
}

/* ---------- Local durable fallback (single-instance dev) ---------- */
import { existsSync as _existsSync, readFileSync as _readFileSync, renameSync as _renameSync, writeFileSync as _writeFileSync } from "node:fs";
import { dirname as _dirname, join as _join } from "node:path";
import { fileURLToPath as _fileURLToPath } from "node:url";
import { dataDir as _dataDir } from "./paths.ts";

const _root = _join(_dirname(_fileURLToPath(import.meta.url)), "..");
const LOCAL_STORE_PATH = _join(_dataDir(_root), "local-store.json");

interface LocalStoreShape {
  predictions: Array<Record<string, unknown>>;
  outcomes: Record<string, Record<string, unknown>>;
  analytics: Array<Record<string, unknown>>;
}
let _localCache: LocalStoreShape | null = null;

function loadLocalStore(): LocalStoreShape {
  if (_localCache) return _localCache;
  try {
    if (_existsSync(LOCAL_STORE_PATH)) {
      const parsed = JSON.parse(_readFileSync(LOCAL_STORE_PATH, "utf8")) as Partial<LocalStoreShape>;
      _localCache = { predictions: parsed.predictions ?? [], outcomes: parsed.outcomes ?? {}, analytics: parsed.analytics ?? [] };
      return _localCache;
    }
  } catch { /* fall through to empty */ }
  _localCache = { predictions: [], outcomes: {}, analytics: [] };
  return _localCache;
}

function saveLocalStore() {
  if (!_localCache) return;
  try {
    const tmp = `${LOCAL_STORE_PATH}.tmp`;
    _writeFileSync(tmp, JSON.stringify(_localCache));
    _renameSync(tmp, LOCAL_STORE_PATH);
  } catch { /* local durability is best-effort */ }
}

/* ---------- Predictions / outcomes (Mongo primary, local fallback) ---------- */

export async function getPredictions(limit = 200): Promise<Array<Record<string, unknown>>> {
  const c = await coll("flight_predictions");
  if (c) {
    try {
      return (await c.find({}).sort({ predictedAt: -1 }).limit(limit).toArray()) as unknown as Array<Record<string, unknown>>;
    } catch { /* fall through to local */ }
  }
  return [...loadLocalStore().predictions].slice(-limit).reverse();
}

export async function getOutcomes(limit = 10000): Promise<Record<string, Record<string, unknown>>> {
  const c = await coll("flight_outcomes");
  if (c) {
    try {
      const docs = await c.find({}).limit(limit).toArray();
      const out: Record<string, Record<string, unknown>> = {};
      for (const d of docs as unknown as Array<Record<string, unknown>>) {
        if (typeof d.predictionKey === "string") out[d.predictionKey] = d;
      }
      return out;
    } catch { /* fall through */ }
  }
  return { ...loadLocalStore().outcomes };
}

export async function countPredictions(): Promise<{ recorded: number; settled: number; cancelled: number; pending: number }> {
  const preds = await getPredictions(10000);
  const outcomes = await getOutcomes(10000);
  let settled = 0, cancelled = 0;
  for (const p of preds) {
    const o = outcomes[String(p.predictionKey)];
    if (o?.status === "settled") settled++;
    else if (o?.status === "cancelled") cancelled++;
  }
  return { recorded: preds.length, settled, cancelled, pending: Math.max(0, preds.length - settled - cancelled) };
}


/* ---------- First-party analytics events (D5) ---------- */

export async function insertAnalyticsEvent(doc: Record<string, unknown>): Promise<boolean> {
  const insertKey = doc.insertKey;
  if (typeof insertKey !== "string" || !insertKey) return false;
  const c = await coll("analytics_events");
  if (c) {
    try {
      const r = await c.updateOne({ insertKey }, { $setOnInsert: trimDoc({ ...doc, recordedAt: new Date() }) }, { upsert: true });
      return Boolean(r.upsertedCount > 0 || r.modifiedCount > 0 || r.matchedCount > 0);
    } catch { /* fall through to local */ }
  }
  const local = loadLocalStore();
  if (local.analytics.some((a) => a.insertKey === insertKey)) return false; // duplicate delivery
  local.analytics.push(trimDoc({ ...doc, recordedAt: new Date().toISOString() }));
  if (local.analytics.length > 5000) local.analytics = local.analytics.slice(-5000);
  saveLocalStore();
  return true;
}

export async function countAnalyticsEvents(): Promise<{ counts: Record<string, number>; uniqueSessionsApprox: number }> {
  const c = await coll("analytics_events");
  if (c) {
    try {
      const grouped = await c.aggregate([{ $group: { _id: "$event", n: { $sum: 1 } } }]).toArray();
      const counts: Record<string, number> = {};
      for (const g of grouped as Array<{ _id: string; n: number }>) counts[String(g._id)] = g.n;
      const sessions = await c.distinct("sessionHash");
      return { counts, uniqueSessionsApprox: sessions.length };
    } catch { /* fall through */ }
  }
  const local = loadLocalStore();
  const counts: Record<string, number> = {};
  const seen = new Set<string>();
  for (const a of local.analytics) {
    counts[String(a.event)] = (counts[String(a.event)] ?? 0) + 1;
    if (typeof a.sessionHash === "string") seen.add(a.sessionHash);
  }
  return { counts, uniqueSessionsApprox: seen.size };
}

/** Raw collection access for the durable budget store (null when Mongo unavailable). */
export async function getCollection(name: string) {
  return coll(name);
}
