/**
 * Privacy-safe product analytics (client side).
 * - Events go to OUR server (/api/analytics/events), which allowlists,
 *   sanitises, excludes bots/tests, deduplicates, and persists first-party
 *   counters (MongoDB when configured, durable local store otherwise).
 *   There is NO external analytics vendor.
 * - Only safe props are ever constructed here: asset symbols, feature/screen
 *   names, airport codes, environment. Never wallet addresses, balances,
 *   IPs, or the user's typed questions/search text.
 * - Honours opt-out: localStorage hs-analytics-optout=1, or Do Not Track.
 * - Fire-and-forget: analytics can never block or break the UI.
 */
export type AnalyticsEventName =
  | "Guest Session Started"
  | "Airport Selected"
  | "Flight Searched"
  | "Flight Details Viewed"
  | "Asset Selected"
  | "Intelligence Requested"
  | "Intelligence Viewed"
  | "Evidence Expanded"
  | "Market Quote Viewed"
  | "Practice Started"
  | "Practice Quote Reviewed"
  | "Testnet Wallet Connected"
  | "Testnet Quote Reviewed"
  | "Practice Order Confirmed"
  | "Practice Reset"
  | "Research Proof Prepared"
  | "Return Visit";

interface SafeProps {
  asset?: string;
  feature?: string;
  environment?: string;
  airport?: string;
  screen?: string;
  source?: string;
}

function optedOut(): boolean {
  try {
    if (localStorage.getItem("hs-analytics-optout") === "1") return true;
  } catch { /* storage unavailable */ }
  const dnt = (navigator as Navigator & { doNotTrack?: string }).doNotTrack;
  return dnt === "1" || dnt === "yes";
}

export function sessionId(): string {
  try {
    let id = sessionStorage.getItem("hs-session");
    if (!id) {
      id = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `s-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      sessionStorage.setItem("hs-session", id);
    }
    return id;
  } catch {
    return "anonymous";
  }
}

/** Header sent with briefing/analytics calls so the server can rate-limit per session (not personal data). */
export function sessionHeaders(): Record<string, string> {
  return { "x-session-id": sessionId() };
}

/** Durable anonymous practice bearer token. It is random, contains no personal
 * data and is never sent to analytics/AI. Losing it simply loses access to that
 * anonymous practice period on this browser. */
let memoryPracticeToken: string | null = null;
export function practiceSessionToken(): string {
  try {
    let token = localStorage.getItem("hs-practice-session");
    if (!token || !/^[A-Za-z0-9_-]{24,120}$/.test(token)) {
      const bytes = new Uint8Array(32);
      crypto.getRandomValues(bytes);
      token = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
      localStorage.setItem("hs-practice-session", token);
    }
    return token;
  } catch {
    if (!memoryPracticeToken) memoryPracticeToken = `fallback-${crypto.randomUUID()}`;
    return memoryPracticeToken;
  }
}
export function practiceHeaders(): Record<string, string> {
  return { "x-practice-session": practiceSessionToken() };
}

export function track(event: AnalyticsEventName, props: SafeProps = {}): void {
  if (optedOut()) return;
  try {
    const insertId = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `e-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const body = JSON.stringify({ event, props, sessionId: sessionId(), insertId });
    if (navigator.sendBeacon) {
      navigator.sendBeacon("/api/analytics/events", new Blob([body], { type: "application/json" }));
    } else {
      void fetch("/api/analytics/events", { method: "POST", headers: { "content-type": "application/json" }, body, keepalive: true }).catch(() => undefined);
    }
  } catch { /* never break the product for analytics */ }
}

export function trackSessionStart(): void {
  try {
    const startedKey = "hs-session-started";
    const returnKey = "hs-return-visit";
    if (!sessionStorage.getItem(startedKey)) {
      sessionStorage.setItem(startedKey, "1");
      const mode = (import.meta as unknown as { env?: { MODE?: string } }).env?.MODE;
      track("Guest Session Started", { environment: mode === "production" ? "production" : "development" });
      let seenBefore = false;
      try { seenBefore = localStorage.getItem(returnKey) === "1"; localStorage.setItem(returnKey, "1"); } catch { /* ignore */ }
      if (seenBefore) track("Return Visit", {});
    }
  } catch { /* ignore */ }
}
