import { AIRPORTS, validateCoordinates } from "../src/lib/airports.ts";
import { parseProviderTimestamp, type ParsedTimestamp } from "./time.ts";
import { cache } from "./cache.ts";
import { databaseConfigured, getCollection } from "./database.ts";
import { dataDir } from "./paths.ts";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Upstream providers. Rules enforced here:
 * - Server-only secrets (AirLabs key never leaves the server, never logged;
 *   URLs are redacted before any log/cache-key use; redirects disabled).
 * - Missing data stays unknown (null), never zero (the SkyBurn weather bug).
 * - Timeouts everywhere; failures degrade to labelled "unavailable".
 */
const UA = "HoldShortPrototype/0.1 (+local demo)";
export const UPSTREAM_STUB = process.env.UPSTREAM_STUB === "1";

async function fetchText(url: string, timeoutMs = 8000): Promise<string> {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { "user-agent": UA } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

async function fetchJson<T>(url: string, timeoutMs = 8000, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { "user-agent": UA }, ...init });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}

/** Redact api_key values from any string before logging/tracing/display. */
export function redactSecrets(text: string): string {
  return text
    .replace(/([?&]api_key=)[^&\s"']+/gi, "$1REDACTED")
    .replace(/api_key[^&\s"']*/gi, "api_key=REDACTED");
}

/* ---------------- Aviation Weather Center (METAR + TAF) ---------------- */

export interface MetarObs {
  icaoId: string;
  obsTime: number | null;
  reportTime: string | null;
  tempC: number | null;
  windDirDeg: number | null;
  windKt: number | null;
  gustKt: number | null;
  visibility: string | null;
  rawOb: string | null;
  flightCategory: string | null;
}

export interface TafForecast {
  icaoId: string;
  issueTime: string | null;
  validFrom: string | null;
  validTo: string | null;
  rawTAF: string | null;
}

const STUB_METAR: Record<string, MetarObs> = {
  KDFW: { icaoId: "KDFW", obsTime: 1797069180, reportTime: "2026-12-12T10:53:00.000Z", tempC: 14, windDirDeg: 170, windKt: 15, gustKt: 22, visibility: "10+", rawOb: "METAR KDFW (stub)", flightCategory: "VFR" },
  KDAL: { icaoId: "KDAL", obsTime: 1797069180, reportTime: "2026-12-12T10:53:00.000Z", tempC: 13, windDirDeg: 160, windKt: 8, gustKt: null, visibility: "10+", rawOb: "METAR KDAL (stub)", flightCategory: "VFR" },
  KLGA: { icaoId: "KLGA", obsTime: 1797069180, reportTime: "2026-12-12T10:52:00.000Z", tempC: 6, windDirDeg: 300, windKt: 12, gustKt: null, visibility: "10+", rawOb: "METAR KLGA (stub)", flightCategory: "VFR" },
};

function numOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

export async function fetchMetarTaf(): Promise<{
  mode: "live" | "synthetic-stub" | "unavailable";
  retrievedAt: string;
  metar: Record<string, MetarObs | null>;
  taf: Record<string, TafForecast | null>;
  error?: string;
}> {
  const ids = "KDFW,KDAL,KLGA";
  return cache.get("awc:metar-taf", 5 * 60 * 1000, "awc", async () => {
    const retrievedAt = new Date().toISOString();
    if (UPSTREAM_STUB) {
      const taf: Record<string, TafForecast | null> = {};
      for (const id of ["KDFW", "KDAL", "KLGA"]) {
        taf[id] = { icaoId: id, issueTime: retrievedAt, validFrom: retrievedAt, validTo: new Date(Date.now() + 24 * 3600e3).toISOString(), rawTAF: `TAF ${id} (stub)` };
      }
      return { mode: "synthetic-stub" as const, retrievedAt, metar: { ...STUB_METAR }, taf };
    }
    try {
      const [metarJson, tafJson] = await Promise.all([
        fetchJson<Array<Record<string, unknown>>>(`https://aviationweather.gov/api/data/metar?ids=${ids}&format=json`),
        fetchJson<Array<Record<string, unknown>>>(`https://aviationweather.gov/api/data/taf?ids=${ids}&format=json`),
      ]);
      const metar: Record<string, MetarObs | null> = { KDFW: null, KDAL: null, KLGA: null };
      for (const row of metarJson) {
        const id = String(row.icaoId ?? "");
        if (!(id in metar)) continue;
        metar[id] = {
          icaoId: id,
          obsTime: numOrNull(row.obsTime),
          reportTime: typeof row.reportTime === "string" ? row.reportTime : null,
          tempC: numOrNull(row.temp),
          windDirDeg: numOrNull(row.wdir),
          windKt: numOrNull(row.wspd),
          gustKt: numOrNull(row.wgst),
          visibility: typeof row.visib === "string" ? row.visib : null,
          rawOb: typeof row.rawOb === "string" ? row.rawOb : null,
          flightCategory: typeof row.fltCat === "string" ? row.fltCat : null,
        };
      }
      const taf: Record<string, TafForecast | null> = { KDFW: null, KDAL: null, KLGA: null };
      for (const row of tafJson) {
        const id = String(row.icaoId ?? "");
        if (!(id in taf)) continue;
        const from = numOrNull(row.validTimeFrom);
        const to = numOrNull(row.validTimeTo);
        taf[id] = {
          icaoId: id,
          issueTime: typeof row.issueTime === "string" ? row.issueTime : null,
          validFrom: from ? new Date(from * 1000).toISOString() : null,
          validTo: to ? new Date(to * 1000).toISOString() : null,
          rawTAF: typeof row.rawTAF === "string" ? row.rawTAF : null,
        };
      }
      return { mode: "live" as const, retrievedAt, metar, taf };
    } catch (err) {
      return {
        mode: "unavailable" as const,
        retrievedAt,
        metar: { KDFW: null, KDAL: null, KLGA: null },
        taf: { KDFW: null, KDAL: null, KLGA: null },
        error: err instanceof Error ? err.message : "fetch failed",
      };
    }
  });
}

/* ---------------- FAA NAS airport status (XML) ---------------- */

export interface NasAirportEntry {
  code: string;
  reason: string | null;
  start: string | null;
  reopen: string | null;
}
export interface NasProgramme {
  typeName: string;
  airports: NasAirportEntry[];
}

function tagText(block: string, tag: string): string | null {
  const m = block.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
  return m ? m[1].replace(/<[^>]+>/g, "").trim() : null;
}

/** Safe regex parsing only — no XML parser resolves external entities. */
export function parseNasXml(xml: string): { updateTime: string | null; programmes: NasProgramme[] } {
  const updateTime = tagText(xml, "Update_Time");
  const programmes: NasProgramme[] = [];
  for (const block of xml.split(/<Delay_type>/).slice(1)) {
    const typeName = tagText(block, "Name") ?? "Unknown programme";
    const airports: NasAirportEntry[] = [];
    for (const m of block.matchAll(/<Airport>([\s\S]*?)<\/Airport>/g)) {
      const inner = m[1];
      const code = tagText(inner, "ARPT");
      if (!code) continue;
      airports.push({
        code,
        reason: tagText(inner, "Reason"),
        start: tagText(inner, "Start"),
        reopen: tagText(inner, "Reopen") ?? tagText(inner, "End_Time"),
      });
    }
    programmes.push({ typeName, airports });
  }
  return { updateTime, programmes };
}

export async function fetchNas(): Promise<{
  mode: "live" | "unavailable";
  retrievedAt: string;
  updateTime: string | null;
  programmes: NasProgramme[];
  error?: string;
}> {
  return cache.get("faa:nas", 60 * 1000, "faa-nas", async () => {
    const retrievedAt = new Date().toISOString();
    if (UPSTREAM_STUB) {
      return { mode: "live" as const, retrievedAt, updateTime: retrievedAt, programmes: [{ typeName: "Ground Stops (stub)", airports: [] }] };
    }
    try {
      const xml = await fetchText("https://nasstatus.faa.gov/api/airport-status-information");
      const parsed = parseNasXml(xml);
      return { mode: "live" as const, retrievedAt, ...parsed };
    } catch (err) {
      return { mode: "unavailable" as const, retrievedAt, updateTime: null, programmes: [], error: err instanceof Error ? err.message : "fetch failed" };
    }
  });
}

/* ---------------- ADS-B (optional, display only) ---------------- */

export async function fetchAdsb(lat: number, lon: number): Promise<{
  mode: "live" | "unavailable";
  displayOnly: true;
  reason?: string;
  aircraft: Array<{ hex: string; callsign: string; altFt: number | null }>;
}> {
  if (process.env.ENABLE_ADSB !== "1") {
    return { mode: "unavailable", displayOnly: true, reason: "ADS-B display feed disabled by default (ENABLE_ADSB unset). Airborne samples say nothing about ground delays or cancellations.", aircraft: [] };
  }
  if (!validateCoordinates(lat, lon)) {
    return { mode: "unavailable", displayOnly: true, reason: "invalid coordinates", aircraft: [] };
  }
  return cache.get(`adsb:${lat},${lon}`, 20 * 1000, "adsb", async () => {
    try {
      const j = await fetchJson<{ ac?: Array<Record<string, unknown>> }>(
        `https://api.adsb.lol/v2/lat/${lat}/lon/${lon}/dist/120`,
        7000,
      );
      const list = (j.ac ?? [])
        .filter((a) => typeof a.alt_baro === "number" && a.alt_baro > 0 && typeof a.hex === "string")
        .slice(0, 25) // airborne only, capped — display context, never a delay signal
        .map((a) => ({ hex: String(a.hex), callsign: String(a.flight ?? "").trim() || "—", altFt: typeof a.alt_baro === "number" ? a.alt_baro : null }));
      return { mode: "live" as const, displayOnly: true as const, aircraft: list };
    } catch {
      return { mode: "unavailable" as const, displayOnly: true as const, reason: "ADS-B feed unavailable", aircraft: [] };
    }
  });
}

/* ---------------- AirLabs (server-only, guarded) ---------------- */

export function airlabsEnabled(): boolean {
  return Boolean(process.env.AIRLABS_API_KEY) && process.env.AIRLABS_ENABLED === "1";
}

/** Cache key deliberately excludes the API key. */
export function airlabsCacheKey(params: Record<string, string>): string {
  return "airlabs:" + Object.entries(params).sort().map(([k, v]) => `${k}=${v}`).join("&");
}

/** Normalised flight shape shared by live AirLabs rows and UI rendering. */
export interface NormalizedFlight {
  flightNumber: string;
  operator: string | null;
  origin: string | null;
  destination: string | null;
  scheduled: ParsedTimestamp | null;
  estimated: ParsedTimestamp | null;
  actual: ParsedTimestamp | null; // provider "actual departure"; gate-vs-takeoff semantics unknown unless explicitly sourced
  actualGate: ParsedTimestamp | null; // only a field explicitly documented/named as gate departure
  scheduledDepISO: string | null;
  scheduledDepRaw: string | null;
  estimatedDepISO: string | null;
  actualDepISO: string | null;
  actualGateDepISO: string | null;
  status: string | null;
  aircraftTail: string | null;
}

function pickStr(row: Record<string, unknown>, keys: string[]): string | null {
  for (const k of keys) {
    const v = row[k];
    if (typeof v === "string" && v.trim()) return v.trim();
    if (typeof v === "number" && Number.isFinite(v)) return String(v);
  }
  return null;
}

/**
 * Normalise one AirLabs schedule row. dep_time is origin-local wall time and
 * is interpreted ONLY against the origin airport's IANA zone (D1) — never
 * the server zone, never truncated digits, never an invented 08:00.
 */
export function normalizeAirLabsFlight(row: Record<string, unknown>): NormalizedFlight | null {
  const flightNumber =
    pickStr(row, ["flight_iata"]) ??
    (() => {
      const iata = pickStr(row, ["airline_iata"]);
      const num = pickStr(row, ["flight_number"]);
      return iata && num ? `${iata}${num}` : null;
    })();
  if (!flightNumber) return null;
  const aircraft = row.aircraft && typeof row.aircraft === "object" ? (row.aircraft as Record<string, unknown>) : null;
  const origin = pickStr(row, ["dep_iata", "origin"]);
  const tz =
    pickStr(row, ["dep_timezone", "dep_tz", "departure_timezone"]) ??
    (origin ? AIRPORTS[origin.toUpperCase()]?.tz ?? null : null);
  const scheduledRaw = pickStr(row, ["dep_time", "dep_sched", "scheduled_dep"]);
  const estimatedRaw = pickStr(row, ["dep_estimated", "dep_time_estimated"]);
  const actualRaw = pickStr(row, ["dep_actual", "actual_dep"]);
  const gateActualRaw = pickStr(row, ["dep_gate_actual", "gate_departure_time", "gateDepartureISO"]);
  const stamp = (localRaw: string | null, tsKey: string, utcKey: string): ParsedTimestamp | null => {
    // Provider Unix seconds and explicit UTC fields are authoritative. Only
    // fall back to airport-local wall time when those stronger fields are absent.
    const ts = row[tsKey];
    if ((typeof ts === "number" && Number.isFinite(ts)) || (typeof ts === "string" && /^\d{10}(\d{3})?$/.test(ts.trim()))) {
      return parseProviderTimestamp(typeof ts === "number" ? ts : ts.trim(), { timeZone: tz });
    }
    const utc = pickStr(row, [utcKey]);
    if (utc) {
      const explicit = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(utc) && !/(Z|[+-]\d{2}:?\d{2}|UTC|GMT)\s*$/i.test(utc)
        ? `${utc.replace(" ", "T")}Z`
        : utc;
      const parsedUtc = parseProviderTimestamp(explicit, { timeZone: tz });
      if (parsedUtc) return parsedUtc;
    }
    return parseProviderTimestamp(localRaw, { timeZone: tz });
  };
  const scheduled = stamp(scheduledRaw, "dep_time_ts", "dep_time_utc");
  const estimated = stamp(estimatedRaw, "dep_estimated_ts", "dep_estimated_utc");
  const actual = stamp(actualRaw, "dep_actual_ts", "dep_actual_utc");
  const actualGate = parseProviderTimestamp(gateActualRaw, { timeZone: tz });
  return {
    flightNumber,
    operator: pickStr(row, ["airline_iata", "airline"]),
    origin,
    destination: pickStr(row, ["arr_iata", "destination"]),
    scheduled,
    estimated,
    actual,
    actualGate,
    scheduledDepISO: scheduled?.utcISO ?? null,
    scheduledDepRaw: scheduledRaw,
    estimatedDepISO: estimated?.utcISO ?? null,
    actualDepISO: actual?.utcISO ?? null,
    actualGateDepISO: actualGate?.utcISO ?? null,
    status: pickStr(row, ["status"]),
    aircraftTail: pickStr(row, ["registration", "tail_number"]) ?? (aircraft ? pickStr(aircraft, ["registration", "tail_number"]) : null),
  };
}

export function normalizeAirLabsRows(rows: unknown[]): NormalizedFlight[] {
  const out: NormalizedFlight[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    if (!r || typeof r !== "object") continue;
    const n = normalizeAirLabsFlight(r as Record<string, unknown>);
    if (!n) continue;
    const key = `${n.flightNumber}|${n.origin}|${n.scheduledDepRaw ?? ""}`; // dedupe codeshares by operating leg
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(n);
  }
  return out;
}

/* AirLabs daily quota state (D3).
   Reservations happen before EVERY outbound attempt, including retries.
   Mongo is the shared production store. The local file store survives dev
   restarts and uses an atomic lock file for cooperating local workers; if a
   configured shared store is unavailable, provider access is refused rather
   than risking quota spend. */
const airlabsQuotaMirror = { day: new Date().toISOString().slice(0, 10), used: 0, cooldownUntil: 0 };
function airlabsDailyQuota(): number {
  const n = Number.parseInt(process.env.AIRLABS_DAILY_QUOTA ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : 50;
}
function quotaDay() { return new Date().toISOString().slice(0, 10); }
function mirrorRoll() {
  const today = quotaDay();
  if (airlabsQuotaMirror.day !== today) { airlabsQuotaMirror.day = today; airlabsQuotaMirror.used = 0; airlabsQuotaMirror.cooldownUntil = 0; }
}
interface AirlabsQuotaFile { day: string; used: number; cooldownUntil: number }
function airlabsQuotaFilePath() { return join(dataDir(join(dirname(fileURLToPath(import.meta.url)), "..")), "airlabs-quota.json"); }
function quotaLockPath() { return `${airlabsQuotaFilePath()}.lock`; }
async function withFileQuotaLock<T>(fn: (state: AirlabsQuotaFile) => { state: AirlabsQuotaFile; result: T }): Promise<T | null> {
  const lock = quotaLockPath();
  const file = airlabsQuotaFilePath();
  const started = Date.now();
  for (;;) {
    try {
      writeFileSync(lock, `${process.pid}|${Date.now()}`, { flag: "wx", mode: 0o600 });
      break;
    } catch {
      try {
        const st = existsSync(lock) ? readFileSync(lock, "utf8") : "";
        if (Date.now() - started > 3000) return null;
        if (st && Date.now() - Number(st.split("|")[1] ?? 0) > 10_000) rmSync(lock, { force: true });
      } catch { /* retry below */ }
      await new Promise((r) => setTimeout(r, 15));
    }
  }
  try {
    let state: AirlabsQuotaFile = { day: quotaDay(), used: 0, cooldownUntil: 0 };
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<AirlabsQuotaFile>;
      if (parsed.day === quotaDay()) state = { day: quotaDay(), used: Number(parsed.used ?? 0), cooldownUntil: Number(parsed.cooldownUntil ?? 0) };
    } catch { /* absent/corrupt starts closed for the new day only */ }
    const out = fn(state);
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    writeFileSync(tmp, JSON.stringify(out.state), { mode: 0o600 });
    renameSync(tmp, file);
    return out.result;
  } catch { return null; } finally {
    try { rmSync(lock, { force: true }); } catch { /* another worker may have replaced a stale lock */ }
  }
}
async function reserveAirLabsQuota(): Promise<boolean> {
  mirrorRoll();
  const limit = airlabsDailyQuota();
  const now = Date.now();
  if (databaseConfigured()) {
    try {
      const budgets = await getCollection("provider_budgets");
      if (!budgets) return false; // shared enforcement unavailable => do not spend provider quota
      const id = `airlabs|${quotaDay()}`;
      const existing: any = await budgets.findOne({ _id: id } as any);
      if (existing && Number(existing.cooldownUntil ?? 0) > now) return false;
      let ok = false;
      if (existing) {
        const upd = await budgets.findOneAndUpdate(
          { _id: id, requestsReserved: { $lt: limit }, $or: [{ cooldownUntil: { $lte: now } }, { cooldownUntil: { $exists: false } }] } as any,
          { $inc: { requestsReserved: 1 }, $set: { updatedAt: new Date(now) } } as any,
          { returnDocument: "after" },
        );
        ok = Boolean(upd);
      } else {
        try { await budgets.insertOne({ _id: id, requestsReserved: 1, cooldownUntil: 0, updatedAt: new Date(now) } as any); ok = true; }
        catch {
          const upd = await budgets.findOneAndUpdate(
            { _id: id, requestsReserved: { $lt: limit }, $or: [{ cooldownUntil: { $lte: now } }, { cooldownUntil: { $exists: false } }] } as any,
            { $inc: { requestsReserved: 1 }, $set: { updatedAt: new Date(now) } } as any,
            { returnDocument: "after" },
          );
          ok = Boolean(upd);
        }
      }
      if (ok) airlabsQuotaMirror.used++;
      return ok;
    } catch { return false; }
  }
  const result = await withFileQuotaLock((state) => {
    if (now < state.cooldownUntil || state.used >= limit) return { state, result: false };
    const next = { ...state, used: state.used + 1 };
    airlabsQuotaMirror.used = next.used;
    airlabsQuotaMirror.cooldownUntil = next.cooldownUntil;
    return { state: next, result: true };
  });
  return result === true;
}
async function setAirLabsCooldown(ms: number) {
  const until = Date.now() + ms;
  airlabsQuotaMirror.cooldownUntil = until;
  if (databaseConfigured()) {
    try {
      const budgets = await getCollection("provider_budgets");
      if (budgets) await budgets.updateOne({ _id: `airlabs|${quotaDay()}` } as any, { $set: { cooldownUntil: until } } as any, { upsert: true });
    } catch { /* mirror still prevents this process; Mongo outage already blocks future reservations */ }
    return;
  }
  await withFileQuotaLock((state) => ({ state: { ...state, cooldownUntil: until }, result: true }));
}
export function airlabsQuotaSnapshot() {
  mirrorRoll();
  return { usedToday: airlabsQuotaMirror.used, dailyLimit: airlabsDailyQuota(), cooldownActive: Date.now() < airlabsQuotaMirror.cooldownUntil };
}

export async function fetchAirLabsSchedules(params: { dep_iata?: string; airline_iata?: string; flight_iata?: string }) {
  const emptyFlights: NormalizedFlight[] = [];
  if (UPSTREAM_STUB) {
    return { mode: "synthetic-stub" as const, error: null as string | null, fieldsPresent: [], status: 200, data: [] as unknown[], flights: emptyFlights, coverage: { partial: false, quota: airlabsQuotaSnapshot() } };
  }
  if (!airlabsEnabled()) {
    return { mode: "unavailable" as const, error: "AirLabs not configured/authorised (AIRLABS_API_KEY server-only + AIRLABS_ENABLED=1 required after entitlements verified)", fieldsPresent: [] as string[], status: 0, data: [] as unknown[], flights: emptyFlights, coverage: { partial: false, quota: airlabsQuotaSnapshot() } };
  }
  const cacheKey = airlabsCacheKey(params);
  return cache.get(cacheKey, 10 * 60 * 1000, "airlabs", async () => {
    const key = process.env.AIRLABS_API_KEY!;
    const qs = new URLSearchParams({ api_key: key, ...params }).toString();
    const url = `https://airlabs.co/api/v9/schedules?${qs}`;
    let attempts = 0;
    let lastStatus = 0;
    while (attempts < 2) {
      attempts++;
      if (!(await reserveAirLabsQuota())) {
        return { mode: "unavailable" as const, error: "quota_budget_or_cooldown", fieldsPresent: [] as string[], status: 429, data: [] as unknown[], flights: emptyFlights, coverage: { partial: false, quota: airlabsQuotaSnapshot() } };
      }
      try {
        const res = await fetch(url, {
          signal: AbortSignal.timeout(8000),
          headers: { "user-agent": UA },
          redirect: "error", // never follow redirects with a key-bearing URL
        });
        lastStatus = res.status;
        if (res.status === 429) {
          const ra = Number(res.headers.get("retry-after") ?? "");
          await setAirLabsCooldown(Number.isFinite(ra) && ra > 0 ? ra * 1000 : 120_000);
          return { mode: "unavailable" as const, error: "provider_rate_limited", fieldsPresent: [] as string[], status: 429, data: [] as unknown[], flights: emptyFlights, coverage: { partial: false, quota: airlabsQuotaSnapshot() } };
        }
        const body = (await res.json().catch(() => null)) as { response?: unknown[]; error?: unknown; status?: unknown } | null;
        // Provider error bodies are rejected even on HTTP 200 (D3).
        if (!res.ok || !body || body.error !== undefined || body.status === false) {
          if (res.status >= 500 && attempts < 2) { await new Promise((r) => setTimeout(r, 400)); continue; }
          return { mode: "unavailable" as const, error: `provider_error_http_${res.status}`, fieldsPresent: [] as string[], status: res.status, data: [] as unknown[], flights: emptyFlights, coverage: { partial: false, quota: airlabsQuotaSnapshot() } };
        }
        const data = Array.isArray(body.response) ? body.response : [];
        const fieldsPresent = data.length && typeof data[0] === "object" && data[0] !== null ? Object.keys(data[0] as object) : [];
        const flights = normalizeAirLabsRows(data);
        return {
          mode: "live" as const,
          error: null as string | null,
          fieldsPresent,
          status: res.status,
          data,
          flights,
          coverage: { partial: data.length >= 49, quota: airlabsQuotaSnapshot() },
        };
      } catch (err) {
        if (attempts < 2) { await new Promise((r) => setTimeout(r, 400)); continue; }
        return { mode: "unavailable" as const, error: redactSecrets(err instanceof Error ? err.message : "fetch failed"), fieldsPresent: [] as string[], status: lastStatus, data: [] as unknown[], flights: emptyFlights, coverage: { partial: false, quota: airlabsQuotaSnapshot() } };
      }
    }
    return { mode: "unavailable" as const, error: "provider_error", fieldsPresent: [] as string[], status: lastStatus, data: [] as unknown[], flights: emptyFlights, coverage: { partial: false, quota: airlabsQuotaSnapshot() } };
  });
}

/* ---------------- Coinbase tokenised-stock catalogue (read-only discovery) ---------------- */

export interface CatalogueToken {
  symbol: string | null;
  address: string | null;
  decimals: number | null;
  multiplier: number | null;
  navPrice: string | null;
  navPriceUpdatedAt: string | null;
  pausedFeatures: string[];
  raw: Record<string, unknown>;
}

export async function fetchCoinbaseCatalogue(): Promise<{ mode: "live" | "unavailable"; retrievedAt: string; tokens: CatalogueToken[]; error?: string }> {
  return cache.get("coinbase:catalogue", 10 * 60 * 1000, "coinbase", async () => {
    const retrievedAt = new Date().toISOString();
    if (UPSTREAM_STUB) return { mode: "unavailable" as const, retrievedAt, tokens: [], error: "stub mode" };
    try {
      // Bounded pagination: the API can omit empty/default fields, so paused
      // features are explicit only when present. Never match by ticker alone.
      const rows: Array<Record<string, unknown>> = [];
      let pageToken: string | null = null;
      for (let page = 0; page < 5; page++) {
        const qs = new URLSearchParams({ page_size: "500" });
        if (pageToken) qs.set("page_token", pageToken);
        const j = await fetchJson<{ tokens?: Array<Record<string, unknown>>; next_page_token?: string }>(
          `https://api.coinbase.com/v1/tokenized-stocks?${qs}`,
          10000,
        );
        rows.push(...(j.tokens ?? []));
        pageToken = typeof j.next_page_token === "string" && j.next_page_token ? j.next_page_token : null;
        if (!pageToken) break;
      }
      const tokens = rows.map((row) => ({
        symbol: typeof row.symbol === "string" ? row.symbol : null,
        address:
          (typeof row.contract_address === "string" && row.contract_address) ||
          (typeof row.contractAddress === "string" && row.contractAddress) ||
          (typeof row.address === "string" && row.address) ||
          null,
        decimals: numOrNull(row.decimals),
        multiplier: numOrNull(row.multiplier),
        navPrice: typeof row.nav_price === "string" || typeof row.nav_price === "number" ? String(row.nav_price) : null,
        navPriceUpdatedAt: typeof row.nav_price_updated_at === "string" ? row.nav_price_updated_at : null,
        pausedFeatures: Array.isArray(row.paused_features) ? row.paused_features.filter((x): x is string => typeof x === "string") : [],
        raw: row,
      }));
      return { mode: "live" as const, retrievedAt, tokens };
    } catch (err) {
      return { mode: "unavailable" as const, retrievedAt, tokens: [], error: err instanceof Error ? err.message : "fetch failed" };
    }
  });
}

/* ---------------- DexScreener pool snapshot (NOT a quote) ---------------- */

export async function fetchDexPools(tokenAddress: string): Promise<{ mode: "live" | "unavailable"; pools: Array<Record<string, unknown>>; retrievedAt: string }> {
  return cache.get(`dex:${tokenAddress.toLowerCase()}`, 60 * 1000, "dexscreener", async () => {
    const retrievedAt = new Date().toISOString();
    try {
      const j = await fetchJson<{ pairs?: Array<Record<string, unknown>> }>(
        `https://api.dexscreener.com/latest/dex/tokens/${tokenAddress}`,
        8000,
      );
      const pools = (j.pairs ?? []).filter((p) => String(p.chainId ?? "").toLowerCase() === "base").slice(0, 5);
      return { mode: "live" as const, pools, retrievedAt };
    } catch {
      return { mode: "unavailable" as const, pools: [], retrievedAt };
    }
  });
}

/* ---------------- Launch Library 2 (missions; live certification deferred) ---------------- */

export interface UpcomingLaunch {
  id: string | null;
  missionId: string | null;
  name: string | null;
  net: string | null;
  status: string | null;
  statusId: number | null;
  vehicle: string | null;
  providerId: number | null;
  providerName: string | null;
  upstreamUpdatedAt: string | null;
  eventTime: string | null;
  eventTimeSource: string | null;
  netInPast: boolean;
}

export async function fetchUpcomingLaunches(): Promise<{
  mode: "live" | "unavailable";
  retrievedAt: string;
  launches: UpcomingLaunch[];
}> {
  return cache.get("ll2:upcoming:spacex", 10 * 60 * 1000, "launch-library", async () => {
    const retrievedAt = new Date().toISOString();
    try {
      // LL2 moved to 2.3.0 (2.2.0 returns 404 — verified 2026-12-12).
      // Provider 121 is SpaceX; filtering upstream keeps the bounded request small.
      const j = await fetchJson<{ results?: Array<Record<string, unknown>> }>(
        "https://ll.thespacedevs.com/2.3.0/launches/upcoming/?limit=10&lsp__id=121",
        8000,
      );
      const now = Date.now();
      const seen = new Set<string>();
      const launches = (j.results ?? []).map((r): UpcomingLaunch => {
        const rocket = (r.rocket ?? {}) as Record<string, unknown>;
        const configuration = (rocket.configuration ?? {}) as Record<string, unknown>;
        const status = (r.status ?? {}) as Record<string, unknown>;
        const provider = (r.launch_service_provider ?? {}) as Record<string, unknown>;
        const mission = (r.mission ?? {}) as Record<string, unknown>;
        const net = typeof r.net === "string" ? r.net : null;
        const statusId = numOrNull(status.id);
        const netInPast = net ? new Date(net).getTime() < now : false;
        // Terminal outcome statuses are reliable event-time candidates only
        // after the launch NET has passed. Pre-launch upstream edits are not
        // treated as the event time itself.
        const terminalOutcome = statusId === 3 || statusId === 4 || statusId === 7 || statusId === 9;
        return {
          id: typeof r.id === "string" ? r.id : null,
          missionId: typeof mission.id === "number" || typeof mission.id === "string" ? String(mission.id) : null,
          name: typeof r.name === "string" ? r.name : null,
          net,
          status: typeof status.name === "string" ? status.name : null,
          statusId,
          vehicle: typeof configuration.full_name === "string" ? configuration.full_name : null,
          providerId: numOrNull(provider.id),
          providerName: typeof provider.name === "string" ? provider.name : null,
          upstreamUpdatedAt: typeof r.last_updated === "string" ? r.last_updated : null,
          eventTime: terminalOutcome && netInPast ? net : null,
          eventTimeSource: terminalOutcome && netInPast ? "Launch Library NET after terminal structured status" : null,
          // The first "upcoming" result may be in the past — flag it, never publish as upcoming.
          netInPast,
        };
      }).filter((l) => {
        if (!l.id || seen.has(l.id)) return false;
        seen.add(l.id);
        return l.providerId === 121;
      });
      return { mode: "live" as const, retrievedAt, launches };
    } catch {
      return { mode: "unavailable" as const, retrievedAt, launches: [] };
    }
  });
}
