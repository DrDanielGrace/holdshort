import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Minimal .env.local loader (project-specific, gitignored).
 * - Values already present in process.env win (shell/CI provisioning first).
 * - No expansion, no logging of values. Unparseable lines are skipped.
 */
const root = join(dirname(fileURLToPath(import.meta.url)), "..");

export function loadLocalEnv(): void {
  const path = process.env.HOLDSHORT_ENV_FILE ? join(process.env.HOLDSHORT_ENV_FILE) : join(root, ".env.local");
  if (!existsSync(path)) return;
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return;
  }
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    if (process.env[key] !== undefined && process.env[key] !== "") continue;
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}

/** Presence check only (never returns the value for display/logging). */
export function envValue(name: string): string {
  return process.env[name] ?? "";
}
export function envConfigured(name: string): boolean {
  return envValue(name).trim().length > 0;
}

// Auto-load on import (import this module FIRST in the server entrypoint).
loadLocalEnv();
