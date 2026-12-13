/**
 * Airport registry and geo/time helpers.
 *
 * Deliberate fix vs SkyBurn (server/aerospace.ts @2d564e2): unknown airports
 * used to default silently to Heathrow. Here `getAirport` returns null for
 * anything unknown and callers must surface "unknown airport" — never guess.
 * Missing weather stays unknown (null), never zero.
 */
export interface Airport {
  code: string; // IATA
  icao: string;
  name: string;
  lat: number;
  lon: number;
  tz: string; // IANA zone for local display
  network: string; // marketing network watched at this airport
  token: string; // watchlist token symbol
}

export const AIRPORTS: Record<string, Airport> = {
  DFW: {
    code: "DFW",
    icao: "KDFW",
    name: "Dallas/Fort Worth International",
    lat: 32.8998,
    lon: -97.0403,
    tz: "America/Chicago",
    network: "AA",
    token: "AALc",
  },
  DAL: {
    code: "DAL",
    icao: "KDAL",
    name: "Dallas Love Field",
    lat: 32.8471,
    lon: -96.8514,
    tz: "America/Chicago",
    network: "WN",
    token: "LUVc",
  },
  LGA: {
    code: "LGA",
    icao: "KLGA",
    name: "New York LaGuardia",
    lat: 40.7794,
    lon: -73.8803,
    tz: "America/New_York",
    network: "DL",
    token: "DALc",
  },
};

export function getAirport(raw: unknown): Airport | null {
  if (typeof raw !== "string") return null;
  const code = raw.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) return null;
  return AIRPORTS[code] ?? null; // unknown stays unknown — never default
}

export function validateCoordinates(lat: unknown, lon: unknown): boolean {
  return (
    typeof lat === "number" &&
    typeof lon === "number" &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180
  );
}

const D2R = Math.PI / 180;
const R2D = 180 / Math.PI;

export function haversineNm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const a =
    Math.sin((D2R * (lat2 - lat1)) / 2) ** 2 +
    Math.cos(D2R * lat1) * Math.cos(D2R * lat2) * Math.sin((D2R * (lon2 - lon1)) / 2) ** 2;
  return 2 * 3440.065 * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function trueBearingDeg(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLo = D2R * (lon2 - lon1);
  const y = Math.sin(dLo) * Math.cos(D2R * lat2);
  const x = Math.cos(D2R * lat1) * Math.sin(D2R * lat2) - Math.sin(D2R * lat1) * Math.cos(D2R * lat2) * Math.cos(dLo);
  return ((R2D * Math.atan2(y, x)) % 360 + 360) % 360;
}

/** Simple equirectangular projection into a 0..100 box for the quiet SVG map. */
export function project(lat: number, lon: number, bounds: { minLat: number; maxLat: number; minLon: number; maxLon: number }): { x: number; y: number } {
  const x = ((lon - bounds.minLon) / (bounds.maxLon - bounds.minLon)) * 100;
  const y = 100 - ((lat - bounds.minLat) / (bounds.maxLat - bounds.minLat)) * 100;
  return { x, y };
}

/** BTS scheduled-local 4-hour bucket: integer HHMM // 400. */
export function bucketForHHMM(hhmm: string | number): number | null {
  if (typeof hhmm === "string" && hhmm.trim() === "") return null;
  const n = typeof hhmm === "number" ? Math.trunc(hhmm) : Number.parseInt(String(hhmm).padStart(4, "0"), 10);
  if (!Number.isFinite(n) || n < 0 || n > 2400) return null;
  return Math.floor(n / 400);
}

export function bucketLabel(bucket: number): string {
  const start = (bucket * 4) % 24;
  const end = (bucket * 4 + 4) % 24;
  return `${String(start).padStart(2, "0")}:00–${String(end).padStart(2, "0")}:00`;
}

/** Display a UTC instant in airport-local time with date and zone. */
export function formatAirportLocalTime(iso: string | null, tz: string): string {
  if (!iso) return "Unknown time";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Unknown time";
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    weekday: "short",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZoneName: "short",
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("weekday")} ${get("day")} ${get("month")}, ${get("hour")}:${get("minute")} ${get("timeZoneName")}`;
}

/**
 * Convert an origin-local HHMM on a service date to a UTC epoch ms using
 * Intl offset math (browser-safe twin of server/time.ts zonedLocalToUtc).
 * Returns null for invalid/ambiguous inputs. Used for sample-flight delay
 * arithmetic from full instants, including overnight estimates.
 */
export function instantFromLocalHHMM(serviceDateISO: string, hhmm: string, timeZone: string): number | null {
  const m = hhmm.replace(/[^0-9]/g, "");
  const dm = serviceDateISO.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!/^\d{4}$/.test(m) || !dm) return null;
  const y = Number(dm[1]), mo = Number(dm[2]), d = Number(dm[3]);
  const h = Number(m.slice(0, 2)), mi = Number(m.slice(2));
  if (h > 23 || mi > 59) return null;
  const naiveUtc = Date.UTC(y, mo - 1, d, h, mi, 0);
  const check = new Date(naiveUtc);
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;
  const partsAt = (ms: number) => {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(new Date(ms));
    const g = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? "NaN");
    return { y: g("year"), mo: g("month"), d: g("day"), h: g("hour") % 24, mi: g("minute"), s: g("second") };
  };
  const offsetAt = (ms: number) => {
    const p = partsAt(ms);
    return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - Math.floor(ms / 1000) * 1000;
  };
  const candidates = new Set<number>();
  for (const guess of [naiveUtc, naiveUtc - 12 * 3600_000, naiveUtc + 12 * 3600_000]) {
    const cand = naiveUtc - offsetAt(guess);
    const rt = partsAt(cand);
    if (rt.y === y && rt.mo === mo && rt.d === d && rt.h === h && rt.mi === mi && rt.s === 0) candidates.add(cand);
  }
  return candidates.size === 1 ? [...candidates][0] : null;
}

export function formatUtc(iso: string | null): string {
  if (!iso) return "Unknown";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "Unknown" : d.toISOString().replace("T", " ").slice(0, 19) + " UTC";
}
