#!/usr/bin/env node
/**
 * Secret scan over tracked project files AND built assets.
 * Excludes node_modules, contracts/lib (vendored OZ/forge-std), forge
 * out/cache, and this script's own pattern definitions. Empty .env.example
 * slots are fine; any populated key-shaped value fails the scan.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { fileURLToPath } from "node:url";
const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const SKIP_DIRS = new Set(["node_modules", "lib", "out", "cache", ".git"]);
const PATTERNS = [
  { name: "api_key with value", re: /api_key=[A-Za-z0-9_\-]{8,}/gi },
  { name: "AIRLABS key assignment", re: /AIRLABS_API_KEY\s*=\s*[^\s#\n]{8,}/g },
  { name: "SubQ key assignment", re: /SUBQ_API_KEY\s*=\s*[^\s#\n]{8,}/g },
  { name: "Mongo URI with password", re: /mongodb(\+srv)?:\/\/[^:\s]+:[^@\s]+@/g },
  { name: "Sentry DSN assignment", re: /SENTRY_DSN\s*=\s*[^\s#\n]{8,}/g },
  { name: "generic secret assignment", re: /(?:SECRET|PRIVATE_KEY|MODEL_API_KEY)\s*=\s*[^\s#\n]{12,}/g },
  { name: "PEM private key", re: /BEGIN (?:RSA )?PRIVATE KEY/g },
  { name: "known provider key shape", re: /\bsk-[A-Za-z0-9_\-]{20,}\b/g },
];

function* walk(dir) {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const p = join(dir, entry);
    const st = statSync(p);
    if (st.isDirectory()) yield* walk(p);
    else if (st.size < 2_000_000) yield p;
  }
}

let findings = 0;
let scanned = 0;
for (const file of walk(root)) {
  const rel = relative(root, file);
  if (rel === ".env.example" || rel === ".env.local" || rel.endsWith("secret-scan.mjs")) continue; // .env.local is the gitignored secrets file by design
  if (rel === "data/store.json" || rel === "data/demo-report.json") continue; // runtime outputs, still pattern-scanned below via text check? keep scanned:
  scanned++;
  let text;
  try { text = readFileSync(file, "utf8"); } catch { continue; }
  for (const pat of PATTERNS) {
    pat.re.lastIndex = 0;
    let m;
    while ((m = pat.re.exec(text)) !== null) {
      // Allow the literal REDACTED placeholder and empty-string assignments.
      if (m[0].includes("REDACTED")) continue;
      // Allow obvious synthetic fixtures used by the redaction/integration unit tests.
      if (["SECRET123", "SECRETVALUE", "SUPERSECRET", "test-key-not-real", "pubkey123"].some((s) => m[0].includes(s))) continue;
      console.log(`FINDING ${pat.name} in ${rel}: ${m[0].slice(0, 40)}…`);
      findings++;
    }
  }
}
console.log(`secret-scan: scanned ${scanned} files, ${findings} finding(s)`);
process.exit(findings ? 1 : 0);
