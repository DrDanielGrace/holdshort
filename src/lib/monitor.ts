/**
 * Frontend error monitoring bridge.
 * Sends only short, sanitised message strings to our own server endpoint,
 * which redacts again and forwards to Sentry (if configured). Never throws,
 * never blocks rendering, and sends nothing when the server has no DSN
 * (the server simply counts/drops it).
 */
export function installErrorMonitoring(): void {
  if (typeof window === "undefined") return;
  const send = (message: string, kind: string) => {
    try {
      const body = JSON.stringify({ message: message.slice(0, 300), kind });
      if (navigator.sendBeacon) {
        navigator.sendBeacon("/api/monitoring/event", new Blob([body], { type: "application/json" }));
      } else {
        void fetch("/api/monitoring/event", { method: "POST", headers: { "content-type": "application/json" }, body, keepalive: true }).catch(() => undefined);
      }
    } catch { /* monitoring must never break the product */ }
  };
  window.addEventListener("error", (e) => {
    send(e.message || "frontend error", "frontend_error");
  });
  window.addEventListener("unhandledrejection", (e) => {
    const reason = e.reason instanceof Error ? e.reason.message : String(e.reason ?? "unhandled rejection");
    send(reason, "unhandled_rejection");
  });
}
