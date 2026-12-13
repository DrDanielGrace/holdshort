import { randomUUID } from "node:crypto";
import { envConfigured, envValue } from "./env.ts";
import { recordAudit } from "./database.ts";

/**
 * Sentry monitoring (minimal official-protocol client, no SDK weight).
 * - Sends store-API envelopes to the DSN's pinned host only.
 * - Redacts secrets, credentials, auth headers, wallet-like strings and
 *   query strings before anything leaves the server.
 * - Session replay is never enabled (this client has no replay support).
 * - Monitoring outages never break the product: all failures are swallowed.
 */
export interface ParsedDsn {
  protocol: string;
  publicKey: string;
  host: string;
  projectId: string;
}

export function parseDsn(dsn: string): ParsedDsn | null {
  try {
    const u = new URL(dsn);
    if (u.protocol !== "https:") return null;
    const projectId = u.pathname.split("/").filter(Boolean).pop() ?? "";
    if (!u.username || !projectId) return null;
    return { protocol: "https:", publicKey: u.username, host: u.host, projectId };
  } catch {
    return null;
  }
}

export function sentryConfigured(): boolean {
  return envConfigured("SENTRY_DSN") && parseDsn(envValue("SENTRY_DSN")) !== null;
}

const counters = { sent: 0, dropped: 0, failed: 0 };

export function sentryCounters() {
  return { ...counters, configured: sentryConfigured() };
}

const SECRET_KEY_RE = /(apikey|api_key|token|secret|password|authorization|auth|cookie|dsn|private)/i;

export function redactText(text: string): string {
  return text
    .slice(0, 600)
    .replace(/\b(api_key|apikey|token|secret|password|authorization)\b(\s*[:=]\s*)[^\s&]+/gi, "$1$2<redacted>")
    .replace(/([?&](?:api_key|key|token|secret|password)=)[^&\s]+/gi, "$1<redacted>")
    .replace(/(Bearer\s+)[A-Za-z0-9._\-]+/gi, "$1<redacted>")
    .replace(/\b0x[a-fA-F0-9]{40}\b/g, "<wallet-redacted>")
    .replace(/\b(sk|sess|pk|rk)_[A-Za-z0-9_\-]{8,}/g, "<redacted>")
    .replace(/\s+/g, " ")
    .trim();
}

export function redactValue(key: string, value: unknown, depth = 0): unknown {
  if (depth > 4) return "<truncated>";
  if (SECRET_KEY_RE.test(key)) return "<redacted>";
  if (typeof value === "string") return redactText(value);
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => redactValue(key, v, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 40)) out[k] = redactValue(k, v, depth + 1);
    return out;
  }
  return value;
}

export interface CaptureInput {
  message: string;
  level?: "info" | "warning" | "error";
  tags?: Record<string, string>;
  extra?: Record<string, unknown>;
  source?: "server" | "frontend" | "provider";
  fetchImpl?: typeof fetch;
}

export async function captureEvent(input: CaptureInput): Promise<boolean> {
  const tags: Record<string, string> = {};
  for (const [k, v] of Object.entries(input.tags ?? {})) {
    if (!SECRET_KEY_RE.test(k)) tags[k] = redactText(String(v)).slice(0, 80);
  }
  tags.source = input.source ?? tags.source ?? "server";
  const environment = redactedEnvName();
  tags.environment = tags.environment ?? environment;

  // Always keep a local, sanitised audit trail when Mongo is configured.
  void recordAudit("monitoring_event", { message: redactText(input.message), level: input.level ?? "error", tags }).catch(() => undefined);

  if (!sentryConfigured()) {
    counters.dropped++;
    return false;
  }
  const dsn = parseDsn(envValue("SENTRY_DSN"))!;
  const eventId = randomUUID().replace(/-/g, "");
  const event = {
    event_id: eventId,
    timestamp: new Date().toISOString(),
    platform: input.source === "frontend" ? "javascript" : "other",
    level: input.level ?? "error",
    environment,
    release: redactText(envValue("SENTRY_RELEASE") || "holdshort-dev").slice(0, 80),
    logger: "holdshort",
    message: { formatted: redactText(input.message) },
    tags,
    extra: input.extra ? (redactValue("extra", input.extra) as Record<string, unknown>) : undefined,
  };
  const header = JSON.stringify({ event_id: eventId, dsn: envValue("SENTRY_DSN"), sdk: { name: "holdshort-custom", version: "1.0.0" }, sent_at: new Date().toISOString() });
  const itemHeader = JSON.stringify({ type: "event", length: Buffer.byteLength(JSON.stringify(event)) });
  const body = `${header}\n${itemHeader}\n${JSON.stringify(event)}\n`;
  try {
    const fetchImpl = input.fetchImpl ?? fetch;
    const res = await fetchImpl(`https://${dsn.host}/api/${dsn.projectId}/store/`, {
      method: "POST",
      headers: {
        "content-type": "application/x-sentry-envelope",
        "x-sentry-auth": `Sentry sentry_version=7, sentry_client=holdshort-custom/1.0.0, sentry_key=${dsn.publicKey}`,
      },
      body,
      redirect: "error",
      signal: AbortSignal.timeout(4000),
    });
    if (res.ok) { counters.sent++; return true; }
    counters.failed++;
    return false;
  } catch {
    counters.failed++;
    return false;
  }
}

function redactedEnvName(): string {
  const v = envValue("SENTRY_ENVIRONMENT") || "development";
  return /^[a-z0-9_-]{1,32}$/i.test(v) ? v : "development";
}

/** Slow-endpoint reporting (path template only — never query strings). */
export function reportSlowEndpoint(pathTemplate: string, durationMs: number) {
  if (durationMs < 2000) return;
  void captureEvent({
    message: `Slow endpoint ${pathTemplate} took ${Math.round(durationMs)}ms`,
    level: "warning",
    tags: { kind: "slow_endpoint", endpoint: pathTemplate },
    extra: { durationMs: Math.round(durationMs) },
  }).catch(() => undefined);
}
