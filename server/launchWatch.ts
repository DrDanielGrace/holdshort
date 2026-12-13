import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fetchUpcomingLaunches, type UpcomingLaunch } from "./providers.ts";
import { dataDir } from "./paths.ts";

/** Dated SpaceX launch observation/comparison. A changed or missing entry is
 * evidence only about the feed entry — never proof of cancellation/failure. */
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const file = join(dataDir(root), "spacex-launch-watch.json");

interface LaunchSnapshot {
  launchId: string;
  missionId: string | null;
  name: string | null;
  providerId: number | null;
  providerName: string | null;
  status: string | null;
  statusId: number | null;
  scheduledUtc: string | null;
  upstreamUpdatedAt: string | null;
  eventTime: string | null;
  eventTimeSource: string | null;
  firstObservedAt: string;
  lastObservedAt: string;
  vehicle: string | null;
}
interface WatchFile { version: 1; snapshots: LaunchSnapshot[] }

function readWatchFile(): WatchFile {
  try {
    if (existsSync(file)) {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as WatchFile;
      if (parsed.version === 1 && Array.isArray(parsed.snapshots)) return parsed;
    }
  } catch { /* corrupt state is treated as no prior comparison, not invented history */ }
  return { version: 1, snapshots: [] };
}

function writeWatchFile(value: WatchFile) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
  renameSync(tmp, file);
}

function snapshotFor(launch: UpcomingLaunch, now: string, prior?: LaunchSnapshot): LaunchSnapshot {
  return {
    launchId: String(launch.id),
    missionId: launch.missionId,
    name: launch.name,
    providerId: launch.providerId,
    providerName: launch.providerName,
    status: launch.status,
    statusId: launch.statusId,
    scheduledUtc: launch.net,
    upstreamUpdatedAt: launch.upstreamUpdatedAt,
    eventTime: launch.eventTime ?? null,
    eventTimeSource: launch.eventTimeSource ?? null,
    firstObservedAt: prior?.firstObservedAt ?? now,
    lastObservedAt: now,
    vehicle: launch.vehicle,
  };
}

export async function spacexLaunchWatch() {
  const fetched = await fetchUpcomingLaunches();
  const now = new Date().toISOString();
  if (fetched.mode !== "live") {
    return {
      mode: "unavailable" as const,
      retrievedAt: fetched.retrievedAt,
      comparisonStatus: "unknown",
      summary: "Launch Library is unavailable, so the current schedule and whether it changed are unknown.",
      warning: "No countdown, cancellation, failure or regulatory conclusion is inferred.",
      launches: [],
    };
  }
  const current = fetched.launches.find((l) => !l.netInPast) ?? fetched.launches[0] ?? null;
  if (!current?.id) {
    return {
      mode: "live" as const,
      retrievedAt: fetched.retrievedAt,
      comparisonStatus: "no-entry",
      summary: "The SpaceX-filtered feed currently has no launch entry. This does not prove cancellation or failure.",
      warning: "Missing entries are unknowns, not incident evidence.",
      launches: [],
    };
  }
  const store = readWatchFile();
  const prior = store.snapshots.find((x) => x.launchId === current.id);
  const snap = snapshotFor(current, now, prior);
  const priorFirst = [...store.snapshots].sort((a, b) => a.firstObservedAt.localeCompare(b.firstObservedAt))[0] ?? null;
  const changes: string[] = [];
  let comparisonStatus = "unchanged";
  if (!prior) {
    comparisonStatus = "first-observation";
    changes.push("First local observation for this launch ID — there is no prior Hold Short comparison yet.");
  } else {
    if (prior.scheduledUtc !== snap.scheduledUtc) changes.push(`Scheduled time changed from ${prior.scheduledUtc ?? "unknown"} to ${snap.scheduledUtc ?? "unknown"}.`);
    if (prior.status !== snap.status || prior.statusId !== snap.statusId) changes.push(`Status changed from ${prior.status ?? "unknown"} to ${snap.status ?? "unknown"}.`);
    if (prior.upstreamUpdatedAt !== snap.upstreamUpdatedAt && !changes.length) changes.push(`Upstream revision updated from ${prior.upstreamUpdatedAt ?? "unknown"} to ${snap.upstreamUpdatedAt ?? "unknown"} without a visible time/status change.`);
    if (changes.length) comparisonStatus = "changed";
  }
  if (priorFirst && priorFirst.launchId !== snap.launchId) {
    changes.push(`The first SpaceX entry is now launch ID ${snap.launchId}; the earliest previously observed first entry was ${priorFirst.launchId}. A replaced entry is not proof that either mission was cancelled.`);
    if (comparisonStatus === "unchanged") comparisonStatus = "entry-replaced";
  }
  const rest = store.snapshots.filter((x) => x.launchId !== snap.launchId);
  writeWatchFile({ version: 1, snapshots: [snap, ...rest].slice(0, 30) });
  return {
    mode: "live" as const,
    source: {
      name: "Launch Library 2.3.0",
      url: "https://ll.thespacedevs.com/2.3.0/launches/upcoming/?limit=10&lsp__id=121",
      providerFilter: "launch_service_provider.id=121 (SpaceX)",
      retrievedAt: fetched.retrievedAt,
    },
    comparisonStatus,
    summary: comparisonStatus === "changed"
      ? "The same launch ID changed in the dated upstream feed."
      : comparisonStatus === "first-observation"
        ? "This is the first dated local observation; whether it changed earlier is unknown."
        : comparisonStatus === "entry-replaced"
          ? "The leading feed entry changed; the reason is unknown."
          : "No time or status change detected since the prior local observation.",
    current: snap,
    prior: prior ?? null,
    changes,
    netInPast: current.netInPast,
    warning: "A missing entry, elapsed countdown or rescheduled window cannot prove cancellation, failure or regulator action. Serious claims require a dated primary source.",
    launches: fetched.launches.slice(0, 5),
  };
}
