import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

/** Release restart recovery: direction observations and practice periods must
 * survive a clean server restart; retired demo APIs must stay unavailable. */
const ROOT = process.cwd();
const PORT = 8821;
const TOKEN = "uitest_session_abcdef1234567890";
let child: ChildProcess | null = null;
let isolated = "";

async function waitForHealth(timeoutMs = 20000): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try { if ((await fetch(`http://127.0.0.1:${PORT}/api/health`)).ok) return true; } catch { }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}
function practiceHashForTest(token: string) {
  return createHash("sha256").update(token).digest("hex");
}
async function stop() {
  if (!child?.pid) return;
  try { process.kill(-child.pid, "SIGTERM"); } catch { try { child.kill("SIGTERM"); } catch { } }
  await new Promise((r) => setTimeout(r, 500));
}
afterAll(async () => { await stop(); if (isolated) rmSync(isolated, { recursive: true, force: true }); });

describe("release restart recovery", () => {
  it("recovers persisted direction and practice state without wiping history", async () => {
    isolated = mkdtempSync(join(tmpdir(), "holdshort-restart-release-"));
    for (const file of ["direction-v1.json", "practice-v1.json"]) {
      const src = join(ROOT, "data", file);
      if (existsSync(src)) copyFileSync(src, join(isolated, file));
    }
    const beforeDirection = existsSync(join(isolated, "direction-v1.json")) ? JSON.parse(readFileSync(join(isolated, "direction-v1.json"), "utf8")) : null;
    child = spawn("npx", ["tsx", "server/index.ts"], {
      cwd: ROOT,
      env: { ...process.env, PORT: String(PORT), HOST: "127.0.0.1", HOLDSHORT_DATA_DIR: isolated },
      stdio: "ignore",
      detached: true,
    });
    expect(await waitForHealth()).toBe(true);
    const research = await (await fetch(`http://127.0.0.1:${PORT}/api/research/spcxc`)).json();
    expect(research.rulesVersion).toBe("direction-v2-issuance-scored");
    if (beforeDirection) expect(research.marketTracking.observationCount).toBeGreaterThanOrEqual(beforeDirection.marketObservations.length);
    const practiceRes = await fetch(`http://127.0.0.1:${PORT}/api/practice`, { headers: { "x-practice-session": TOKEN } });
    if (existsSync(join(isolated, "practice-v1.json"))) {
      expect(practiceRes.status).toBe(200);
      const practice = await practiceRes.json();
      expect(practice.started).toBe(true);
      expect(practice.period?.cashRaw).toBeTruthy();
      const persisted = JSON.parse(readFileSync(join(isolated, "practice-v1.json"), "utf8"));
      const hash = practiceHashForTest(TOKEN);
      expect(Array.isArray(persisted.sessions[hash]?.periods)).toBe(true);
    }
    const demo = await fetch(`http://127.0.0.1:${PORT}/api/demo/report`);
    expect(demo.status).toBe(410);
    await stop(); child = null;
    const afterDirection = JSON.parse(readFileSync(join(isolated, "direction-v1.json"), "utf8"));
    if (beforeDirection) expect(afterDirection.marketObservations.length).toBeGreaterThanOrEqual(beforeDirection.marketObservations.length);
  }, 45000);
});
