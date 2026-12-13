/**
 * Shared provider timestamp normaliser (D1).
 * Rules: prefer verified Unix seconds or explicit-Z/offset instants; parse
 * zone-free local times ONLY against a supplied IANA zone; never fall back
 * to the server timezone; ambiguous DST folds and nonexistent spring-gap
 * times stay unknown (null). Output always carries provenance.
 */
export interface ParsedTimestamp {
  utcISO: string;
  epochMs: number;
  /** YYYY-MM-DD in the origin zone */
  localDate: string;
  /** HHMM in the origin zone, zero-padded */
  hhmm: string;
  /** "08:05" in the origin zone */
  localHHMM: string;
  /** scheduled-local 4-hour BTS bucket (int HHMM // 400) */
  bucket: number;
  interpretation: "unix" | "explicit-zone" | `origin-local:${string}`;
}

function pad(n: number, w = 2): string {
  return String(n).padStart(w, "0");
}

function partsInZone(epochMs: number, timeZone: string): { y: number; mo: number; d: number; h: number; mi: number; s: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(epochMs));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? "NaN");
  return { y: get("year"), mo: get("month"), d: get("day"), h: get("hour") % 24, mi: get("minute"), s: get("second") };
}

function offsetMsAt(epochMs: number, timeZone: string): number {
  const p = partsInZone(epochMs, timeZone);
  const asUTC = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s);
  return asUTC - Math.floor(epochMs / 1000) * 1000;
}

/** Convert naive local parts in `timeZone` to a UTC instant, or null if ambiguous/nonexistent/invalid. */
export function zonedLocalToUtc(
  parts: { y: number; mo: number; d: number; h: number; mi: number; s: number },
  timeZone: string,
): number | null {
  const { y, mo, d, h, mi, s } = parts;
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return null;
  const naiveUtc = Date.UTC(y, mo - 1, d, h, mi, s);
  // Reject overflow dates like Feb 30 (Date.UTC rolls over).
  const check = new Date(naiveUtc);
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;

  const candidates = new Set<number>();
  for (const guess of [naiveUtc, naiveUtc - 12 * 3600_000, naiveUtc + 12 * 3600_000]) {
    const cand = naiveUtc - offsetMsAt(guess, timeZone);
    const rt = partsInZone(cand, timeZone);
    if (rt.y === y && rt.mo === mo && rt.d === d && rt.h === h && rt.mi === mi && rt.s === s) candidates.add(cand);
  }
  if (candidates.size !== 1) return null; // 0 = spring gap, 2 = fall fold ambiguity → unknown
  return [...candidates][0];
}

function finish(epochMs: number, timeZone: string, interpretation: ParsedTimestamp["interpretation"]): ParsedTimestamp | null {
  if (!Number.isFinite(epochMs)) return null;
  const d = new Date(epochMs);
  if (d.getUTCFullYear() < 2000 || d.getUTCFullYear() > 2100) return null;
  let p: ReturnType<typeof partsInZone>;
  try { p = partsInZone(epochMs, timeZone); } catch { return null; }
  const hhmm = `${pad(p.h)}${pad(p.mi)}`;
  return {
    utcISO: d.toISOString(),
    epochMs,
    localDate: `${p.y}-${pad(p.mo)}-${pad(p.d)}`,
    hhmm,
    localHHMM: `${pad(p.h)}:${pad(p.mi)}`,
    bucket: Math.floor((p.h * 100 + p.mi) / 400),
    interpretation,
  };
}

const NAIVE_RE = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/;
const EXPLICIT_ZONE_RE = /(Z|[+-]\d{2}:?\d{2}|GMT|UTC)\s*$/i;
const UNIX_RE = /^\d{10}(\d{3})?$/;

/**
 * Normalise a provider timestamp.
 * - `raw` number or numeric string: Unix seconds (10 digits) or ms (13 digits).
 * - ISO with Z/offset/GMT: explicit instant.
 * - Naive "YYYY-MM-DD HH:MM[:SS]": interpreted ONLY in `timeZone` (required; without it → null).
 * - Bare HHMM (no date): null — an instant cannot be invented from a clock time.
 */
export function parseProviderTimestamp(
  raw: string | number | null | undefined,
  opts: { timeZone?: string | null } = {},
): ParsedTimestamp | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const timeZone = opts.timeZone ?? "UTC";

  if (typeof raw === "number" || (typeof raw === "string" && UNIX_RE.test(raw.trim()))) {
    const n = typeof raw === "number" ? raw : Number(raw.trim());
    if (!Number.isFinite(n)) return null;
    const ms = String(Math.trunc(Math.abs(n))).length > 11 ? n : n * 1000;
    return finish(ms, timeZone, "unix");
  }

  const str = String(raw).trim();
  const naive = str.match(NAIVE_RE);
  if (naive && !EXPLICIT_ZONE_RE.test(str)) {
    if (!opts.timeZone) return null; // never guess the server zone
    const epoch = zonedLocalToUtc(
      { y: Number(naive[1]), mo: Number(naive[2]), d: Number(naive[3]), h: Number(naive[4]), mi: Number(naive[5]), s: Number(naive[6] ?? 0) },
      opts.timeZone,
    );
    return epoch === null ? null : finish(epoch, opts.timeZone, `origin-local:${opts.timeZone}`);
  }
  if (EXPLICIT_ZONE_RE.test(str)) {
    const ms = Date.parse(str);
    return Number.isNaN(ms) ? null : finish(ms, timeZone, "explicit-zone");
  }
  // Date-only or other shapes: unresolvable without a zone/date semantics → unknown.
  return null;
}

/** Parse a bare HHMM into a ParsedTimestamp on a given origin-local service date. */
export function hhmmOnDate(hhmm: string, serviceDateYYYYMMDD: string, timeZone: string): ParsedTimestamp | null {
  const m = hhmm.replace(/[^0-9]/g, "");
  if (!/^\d{4}$/.test(m) || !/^\d{4}-\d{2}-\d{2}$/.test(serviceDateYYYYMMDD)) return null;
  const [y, mo, d] = serviceDateYYYYMMDD.split("-").map(Number);
  const epoch = zonedLocalToUtc({ y, mo, d, h: Number(m.slice(0, 2)), mi: Number(m.slice(2)), s: 0 }, timeZone);
  return epoch === null ? null : finish(epoch, timeZone, `origin-local:${timeZone}`);
}
