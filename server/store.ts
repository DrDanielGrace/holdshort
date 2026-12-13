import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { dataDir } from "./paths.ts";

/**
 * Minimal persistent store (single JSON file, atomic replace).
 * The brief prefers SQLite; Node 20 has no built-in node:sqlite (checked:
 * ERR_UNKNOWN_BUILTIN_MODULE), and adding a native dependency was rejected to
 * keep clean-install reliability. The schema below is deliberately boring
 * (current research/proof activity plus aggregate counters only — never full portfolios) so it
 * can migrate to SQLite later without changing callers. See docs/architecture.md.
 */
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const storePath = join(dataDir(root), "store.json");

export interface ActivityRecord {
  id: string;
  at: string;
  kind: string;
  title: string;
  detail: string;
  state: "settled" | "rejected" | "withheld" | "info" | "unavailable" | "pending" | "stale";
  txHash?: string | null;
  source?: "guest" | "local-dev" | "sepolia";
  chain?: string | null;
  balances?: string | null;
}

export interface StoreShape {
  activity: ActivityRecord[];
  usage: {
    deskRequests: number;
    agentDecisions: number; // historical counter from retired prototype; no new decisions are written
    demoRuns: number; // historical counter only
    demoExecutions: number; // historical counter only
    demoRejections: number; // historical counter only
    guestApiRequests: number;
  };
}

const empty: StoreShape = {
  activity: [],
  usage: { deskRequests: 0, agentDecisions: 0, demoRuns: 0, demoExecutions: 0, demoRejections: 0, guestApiRequests: 0 },
};

let store: StoreShape = empty;

export function loadStore(): StoreShape {
  store = { ...empty, usage: { ...empty.usage } };
  try {
    if (existsSync(storePath)) {
      const parsed = JSON.parse(readFileSync(storePath, "utf8")) as StoreShape;
      store = { ...empty, ...parsed, usage: { ...empty.usage, ...(parsed.usage ?? {}) } };
    }
  } catch {
    store = { ...empty, usage: { ...empty.usage } };
  }
  return store;
}

export function saveStore() {
  mkdirSync(dirname(storePath), { recursive: true });
  const tmp = `${storePath}.tmp`;
  writeFileSync(tmp, JSON.stringify(store, null, 2));
  renameSync(tmp, storePath);
}

export function getStore(): StoreShape {
  return store;
}

export function addActivity(rec: Omit<ActivityRecord, "id" | "at"> & { at?: string }) {
  store.activity.unshift({ ...rec, id: `act-${Date.now()}-${store.activity.length}`, at: rec.at ?? new Date().toISOString() });
  store.activity = store.activity.slice(0, 200);
  saveStore();
}

export function bumpUsage(key: keyof StoreShape["usage"]) {
  store.usage[key]++;
  saveStore();
}
