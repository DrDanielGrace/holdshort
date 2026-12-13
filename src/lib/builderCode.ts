/**
 * Creative Grace Builder Code (ERC-8021, schema 0).
 *
 * Pure implementation of the suffix format, byte-identical to ox
 * `Attribution.toDataSuffix({ codes: ["bc_nbogl00z"] })`:
 *   codes (ASCII) || codesLength (1 byte) || schemaId 0 (1 byte) || 0x8021 x8
 * Tests assert exact equality with the dashboard fixture and with ox itself,
 * and round-trip decode. Append once only — never double-tag.
 */
export const BUILDER_CODE = "bc_nbogl00z";
export const EXPECTED_SUFFIX =
  "0x62635f6e626f676c30307a0b0080218021802180218021802180218021";
const ERC_SUFFIX = "80218021802180218021802180218021";

function asciiToHex(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) out += text.charCodeAt(i).toString(16).padStart(2, "0");
  return out;
}

function hexToAscii(hex: string): string {
  let out = "";
  for (let i = 0; i < hex.length; i += 2) out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16));
  return out;
}

export function generateBuilderSuffix(code: string = BUILDER_CODE): string {
  if (!code) throw new Error("builder code is empty");
  const lenHex = code.length.toString(16).padStart(2, "0");
  return `0x${asciiToHex(code)}${lenHex}00${ERC_SUFFIX}`;
}

/** Append the suffix once. If the data already ends with it, return unchanged. */
export function appendBuilderSuffixOnce(data: string): string {
  const suffix = generateBuilderSuffix();
  const clean = data.startsWith("0x") ? data : `0x${data}`;
  return clean.toLowerCase().endsWith(suffix.slice(2)) ? clean : `${clean}${suffix.slice(2)}`;
}

export interface DecodedAttribution {
  codes: string[];
  schemaId: number;
}

/** Round-trip decode of a trailing schema-0 attribution. Returns null if absent/invalid. */
export function decodeBuilderSuffix(data: string): DecodedAttribution | null {
  const clean = (data.startsWith("0x") ? data.slice(2) : data).toLowerCase();
  if (!clean.endsWith(ERC_SUFFIX)) return null;
  const body = clean.slice(0, -ERC_SUFFIX.length);
  if (body.length < 4) return null;
  const schemaId = parseInt(body.slice(-2), 16);
  if (schemaId !== 0) return null;
  const codesLength = parseInt(body.slice(-4, -2), 16);
  const codesHex = body.slice(-4 - codesLength * 2, -4);
  if (codesHex.length !== codesLength * 2) return null;
  const codesString = hexToAscii(codesHex);
  return { codes: codesString ? codesString.split(",") : [], schemaId };
}

export function hasBuilderSuffix(data: string): boolean {
  return decodeBuilderSuffix(data)?.codes.includes(BUILDER_CODE) ?? false;
}
