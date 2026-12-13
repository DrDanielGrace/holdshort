import { createHash, randomUUID } from "node:crypto";
import { countAnalyticsEvents, databaseConfigured, insertAnalyticsEvent } from "./database.ts";

/**
 * First-party product analytics (D5). Mixpanel delivery was REMOVED entirely
 * (hybrid brief supersedes the earlier Mixpanel requirement): no external
 * analytics vendor, token, or tracking script. Events are allowlisted,
 * sanitised, deduplicated by client insert id, persisted to MongoDB
 * (analytics_events) with a durable local-store fallback, and summarised
 * as SESSIONS — never as verified people.
 * Never collected: wallet addresses, IPs, raw questions, exact balances.
 */
export const ALLOWED_EVENTS = [
  "Guest Session Started",
  "Airport Selected",
  "Flight Searched",
  "Flight Details Viewed",
  "Asset Selected",
  "Intelligence Requested",
  "Intelligence Viewed",
  "Evidence Expanded",
  "Market Quote Viewed",
  "Practice Started",
  "Practice Quote Reviewed",
  "Testnet Wallet Connected",
  "Testnet Quote Reviewed",
  "Practice Order Confirmed",
  "Practice Reset",
  "Research Proof Prepared",
  "Return Visit",
] as const;
export type AnalyticsEventName = (typeof ALLOWED_EVENTS)[number];

const SAFE_STRING_PROPS = ["asset", "feature", "environment", "airport", "screen", "source"] as const;

export interface SanitizedProps {
  asset?: string;
  feature?: string;
  environment?: string;
  airport?: string;
  screen?: string;
  source?: string;
}

export function sanitizeProps(raw: unknown): SanitizedProps {
  if (!raw || typeof raw !== "object") return {};
  const src = raw as Record<string, unknown>;
  const out: SanitizedProps = {};
  for (const key of SAFE_STRING_PROPS) {
    const v = src[key];
    if (typeof v !== "string") continue;
    const trimmed = v.trim().slice(0, 32);
    if (!trimmed) continue;
    if (key === "asset" && !/^[A-Za-z0-9.\-]{1,16}$/.test(trimmed)) continue;
    if (key === "airport" && !/^[A-Z]{3,4}$/.test(trimmed.toUpperCase())) continue;
    out[key] = key === "airport" ? trimmed.toUpperCase() : trimmed;
  }
  return out;
}

export function hashSessionId(sessionId: string): string {
  return createHash("sha256").update(sessionId).digest("hex").slice(0, 24);
}

const BOT_RE = /bot|crawler|spider|playwright|puppeteer|lighthouse|headlesschrome/i;

export interface RequestMetaLike {
  userAgent?: string;
  headers?: Record<string, string | string[] | undefined>;
  isTest?: boolean;
}

export function isExcludedTraffic(meta: RequestMetaLike): boolean {
  if (meta.isTest) return true;
  const ua = meta.userAgent ?? "";
  if (!ua.trim()) return true;
  if (BOT_RE.test(ua)) return true;
  const h = meta.headers ?? {};
  const get = (k: string) => { const v = h[k]; return Array.isArray(v) ? v[0] : v; };
  if (get("x-holdshort-test") === "1") return true;
  if (get("dnt") === "1") return true;
  if (process.env.NODE_ENV === "test") return true;
  return false;
}

/** In-memory mirror for session approximation + fast summaries in tests. */
const counts = new Map<string, number>();
const sessions = new Set<string>();

export interface TrackDeps { insertId?: string; optOut?: boolean }

export async function trackEvent(
  event: string,
  rawProps: unknown,
  sessionId: string | undefined,
  meta: RequestMetaLike,
  deps: TrackDeps = {},
): Promise<{ accepted: boolean; delivered: boolean; reason?: string }> {
  if (!(ALLOWED_EVENTS as readonly string[]).includes(event)) return { accepted: false, delivered: false, reason: "event_not_allowlisted" };
  if (deps.optOut) return { accepted: false, delivered: false, reason: "opted_out" };
  if (isExcludedTraffic(meta)) return { accepted: false, delivered: false, reason: "excluded_traffic" };

  const props = sanitizeProps(rawProps);
  const validSession = sessionId && /^[A-Za-z0-9_-]{8,64}$/.test(sessionId) ? sessionId : null;
  const sessionHash = validSession ? hashSessionId(validSession) : "anonymous";
  const insertKey = `${sessionHash}|${deps.insertId ?? randomUUID()}`;

  const inserted = await insertAnalyticsEvent({ insertKey, event, ...props, sessionHash, day: new Date().toISOString().slice(0, 10) }).catch(() => false);
  if (!inserted) return { accepted: false, delivered: false, reason: "duplicate" };

  counts.set(event, (counts.get(event) ?? 0) + 1);
  if (sessionHash !== "anonymous" && sessions.size < 10000) sessions.add(sessionHash);
  return { accepted: true, delivered: true };
}

export async function analyticsSummary() {
  const persisted = await countAnalyticsEvents().catch(() => ({ counts: {}, uniqueSessionsApprox: 0 }));
  const byEvent: Record<string, number> = { ...Object.fromEntries(counts.entries()) };
  // Persisted counts are authoritative when ahead of the in-memory mirror.
  for (const [k, v] of Object.entries(persisted.counts)) byEvent[k] = Math.max(byEvent[k] ?? 0, v);
  const returning = byEvent["Return Visit"] ?? 0;
  return {
    configured: databaseConfigured(),
    persistence: databaseConfigured() ? "mongodb+local-fallback" : "local-durable",
    events: byEvent,
    uniqueSessionsApprox: Math.max(sessions.size, persisted.uniqueSessionsApprox),
    returningSessionsApprox: returning,
    researchViews: byEvent["Intelligence Viewed"] ?? 0,
    marketQuoteViews: byEvent["Market Quote Viewed"] ?? 0,
    practiceOrdersConfirmed: byEvent["Practice Order Confirmed"] ?? 0,
    researchProofsPrepared: byEvent["Research Proof Prepared"] ?? 0,
    note: "First-party counters only. Sessions are anonymous visits, never verified people; events are product interactions, never blockchain activity. No wallets, IPs, questions or balances are collected.",
  };
}
