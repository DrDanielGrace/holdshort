/**
 * Typed evidence record. Every observation carries provenance so a reader can
 * answer "what changed, and why did the agent act or stay idle?" without
 * trusting a screenshot. Times are stored UTC (ISO); display converts to
 * airport-local with date + zone. Live, historical and unavailable modes stay
 * strictly separate; synthetic records are not part of the release product.
 */
export type ObservationMode = "live" | "historical" | "unavailable";
export type Authority = "primary" | "secondary" | "derived";

export interface EvidenceObservation {
  id: string; // stable source ID (unique)
  sourceId: string; // canonical provider/source key
  sourceUrl: string; // public URL, no secrets
  providerEventId: string | null;
  entity: string; // e.g. "SPCXc", "DFW", "Falcon 9"
  eventType: string; // e.g. "regulatory-suspension", "operations-clearance", "weather-observation"
  summary: string;
  publishedAt: string | null; // source-published time (UTC ISO) when available
  effectiveFrom: string | null;
  effectiveTo: string | null;
  retrievedAt: string; // when we retrieved/created this record (UTC ISO)
  expiresAt: string | null;
  unit: string; // units for numeric scope, e.g. "flights", "tokens"
  scope: string;
  coverage: string; // what this source does and does not cover
  mode: ObservationMode;
  authority: Authority;
  vehicle?: string | null;
  incidentType?: string | null;
  scenarioId?: string | null;
}
