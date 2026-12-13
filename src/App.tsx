import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { practiceHeaders, practiceSessionToken, sessionHeaders, track } from "./lib/analytics.ts";
import type { TestnetOperation } from "./lib/testnetWallet.ts";
const testnetWalletLib = () => import("./lib/testnetWallet.ts");

type Tab = "desk" | "practice" | "activity";
type OrderAction = "open-long" | "close-long" | "open-short" | "close-short";

async function getJson(path: string, signal?: AbortSignal, headers: Record<string, string> = {}): Promise<any> {
  const res = await fetch(path, { headers: { accept: "application/json", ...headers }, signal });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data?.error ?? `HTTP ${res.status}`), { status: res.status, data });
  return data;
}
async function postJson(path: string, body: unknown, headers: Record<string, string> = {}): Promise<any> {
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json", accept: "application/json", ...headers }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data?.error ?? `HTTP ${res.status}`), { status: res.status, data });
  return data;
}
function usdc(raw: string | null | undefined): string {
  if (raw === null || raw === undefined) return "unknown";
  const n = BigInt(raw);
  const sign = n < 0n ? "-" : "";
  const abs = n < 0n ? -n : n;
  const whole = abs / 1_000_000n;
  const frac = (abs % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  const groupedWhole = Number(whole).toLocaleString("en-US");
  return `${sign}${groupedWhole}${frac ? `.${frac}` : ""} USDC`;
}
function ethAmount(raw: string | null | undefined): string {
  if (!raw) return "unknown";
  const n = BigInt(raw);
  const whole = n / 1_000_000_000_000_000_000n;
  const frac = (n % 1_000_000_000_000_000_000n).toString().padStart(18, "0").slice(0, 6).replace(/0+$/, "");
  return `${whole}${frac ? `.${frac}` : ""} ETH`;
}
const SHORT_ASSET_NAMES: Record<string, string> = {
  SPCXc: "SpaceX", RKLBc: "Rocket Lab", ASTSc: "AST SpaceMobile", PLc: "Planet Labs", FLYc: "Firefly",
  AALc: "American", UALc: "United", LUVc: "Southwest", BAc: "Boeing", ACHRc: "Archer",
  AMZNc: "Amazon", GOOGLc: "Alphabet",
};
function rawUnits(raw: string | null | undefined): string {
  if (!raw) return "0";
  const n = BigInt(raw);
  const whole = n / 100_000_000n;
  const frac = (n % 100_000_000n).toString().padStart(8, "0").replace(/0+$/, "");
  return `${whole}${frac ? `.${frac}` : ""}`;
}
function timeUTC(iso: string | null | undefined): string {
  if (!iso) return "unknown";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return iso;
  return d.toISOString().replace(".000Z", " UTC").replace("T", " ");
}
function timeWAT(iso: string | null | undefined): string {
  if (!iso) return "unknown";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return iso;
  return `${new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", hour: "2-digit", minute: "2-digit", day: "2-digit", month: "short" }).format(d)} WAT`;
}
function ageSeconds(iso: string | null | undefined): string {
  if (!iso) return "unknown age";
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return "future-dated";
  if (ms < 60_000) return `${Math.floor(ms / 1000)}s old`;
  return `${Math.floor(ms / 60_000)}m old`;
}
function idem(): string { return crypto.randomUUID().replace(/-/g, "").slice(0, 32); }
type PendingPracticeIntent = { session: string; kind: "order" | "reset"; key: string; ticketId?: string; action?: string; asset?: string; quantity?: string; createdAt: string };
const PENDING_PRACTICE_KEY = "hs-practice-pending-intent-v1";
function readPendingPracticeIntent(): PendingPracticeIntent | null {
  try {
    const row = JSON.parse(localStorage.getItem(PENDING_PRACTICE_KEY) ?? "null");
    return row && row.session === practiceSessionToken() && typeof row.key === "string" ? row : null;
  } catch { return null; }
}
function writePendingPracticeIntent(row: PendingPracticeIntent | null) {
  try { row ? localStorage.setItem(PENDING_PRACTICE_KEY, JSON.stringify(row)) : localStorage.removeItem(PENDING_PRACTICE_KEY); } catch { /* storage unavailable */ }
}
function useOnlineStatus(): boolean {
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => { window.removeEventListener("online", up); window.removeEventListener("offline", down); };
  }, []);
  return online;
}


type ThemePreference = "dark" | "light" | "system";
function readThemePreference(): ThemePreference {
  try {
    const value = localStorage.getItem("holdshort-theme");
    return value === "light" || value === "system" || value === "dark" ? value : "dark";
  } catch { return "dark"; }
}
function resolvedTheme(preference: ThemePreference): "dark" | "light" {
  if (preference !== "system") return preference;
  try { return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"; } catch { return "dark"; }
}
function useTheme(): [ThemePreference, (next: ThemePreference) => void] {
  const [preference, setPreference] = useState<ThemePreference>(() => readThemePreference());
  useEffect(() => {
    const apply = () => {
      document.documentElement.dataset.themeMode = preference;
      document.documentElement.dataset.theme = resolvedTheme(preference);
    };
    apply();
    try { localStorage.setItem("holdshort-theme", preference); } catch { /* storage unavailable */ }
    if (preference !== "system") return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [preference]);
  return [preference, setPreference];
}

function useNowMs(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const update = () => setNow(Date.now());
    const timer = window.setInterval(update, 1000);
    window.addEventListener("focus", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, []);
  return now;
}

function Ico({ children }: { children: ReactNode }) {
  return <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>;
}
const IconPlane = () => <Ico><path d="M22 2 11 13" /><path d="M22 2 15 22l-4-9-9-4Z" /></Ico>;
const IconPulse = () => <Ico><path d="M22 12h-4l-3 8L9 4l-3 8H2" /></Ico>;
const IconPractice = () => <Ico><path d="M12 3v18" /><path d="M17 7H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" /></Ico>;
const IconClock = () => <Ico><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></Ico>;
const IconWarn = () => <Ico><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" /><path d="M12 9v4M12 17h.01" /></Ico>;
const IconSun = () => <Ico><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></Ico>;
const IconMoon = () => <Ico><path d="M21 12.8A9 9 0 1 1 11.2 3 7 7 0 0 0 21 12.8Z" /></Ico>;
const IconSystem = () => <Ico><rect x="3" y="4" width="18" height="13" rx="2" /><path d="M8 21h8M12 17v4" /></Ico>;
const IconRocket = () => <Ico><path d="M12 2c3.2 2.1 4.7 6.2 4 10.5l-2.7 2.7H10.7L8 12.5C7.3 8.2 8.8 4.1 12 2Z" /><path d="M8.8 13.5 5.5 17l3-.7M15.2 13.5 18.5 17l-3-.7M10.9 15.2 12 19l1.1-3.8" /><circle cx="12" cy="8" r="1.4" /></Ico>;

function Chip({ tone, children }: { tone: "ok" | "warn" | "bad" | "info" | "neutral"; children: ReactNode }) {
  return <span className={`stateChip ${tone}`}>{children}</span>;
}
function signalTone(signal?: string): "ok" | "warn" | "bad" | "info" | "neutral" {
  if (signal === "Bullish watch") return "ok";
  if (signal === "Bearish watch" || signal === "Risk elevated") return "warn";
  if (signal === "Insufficient evidence") return "bad";
  return "neutral";
}
function moneyClass(raw?: string | null) {
  if (!raw) return "neutralText";
  return BigInt(raw) >= 0n ? "positiveText" : "negativeText";
}

function useTestWallet() {
  const [wallet, setWallet] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [walletError, setWalletError] = useState<string | null>(null);
  const [nonUsAttested, setNonUsAttested] = useState(false);
  const pending = useRef(false);
  const disconnect = useCallback(() => {
    setWallet(null);
    setWalletError(null);
  }, []);
  useEffect(() => {
    if (!wallet) return;
    const provider = (window as any).ethereum;
    const invalidate = () => {
      disconnect();
      setWalletError("Wallet or network changed. Reconnect to Base Sepolia.");
    };
    const onAccounts = (accounts: string[]) => {
      if (accounts?.[0]?.toLowerCase() !== wallet.toLowerCase()) invalidate();
    };
    const onChain = (chain: string) => { if (Number(chain) !== 84532) invalidate(); };
    provider?.on?.("accountsChanged", onAccounts);
    provider?.on?.("chainChanged", onChain);
    provider?.on?.("disconnect", invalidate);
    return () => {
      provider?.removeListener?.("accountsChanged", onAccounts);
      provider?.removeListener?.("chainChanged", onChain);
      provider?.removeListener?.("disconnect", invalidate);
    };
  }, [wallet, disconnect]);
  async function connect() {
    if (pending.current || wallet) return;
    if (!nonUsAttested) {
      setWalletError("Confirm you are not a U.S. person before connecting a test wallet.");
      return;
    }
    pending.current = true;
    setConnecting(true);
    setWalletError(null);
    try {
      const {connectInjectedWallet} = await testnetWalletLib();
      const connected = await connectInjectedWallet();
      setWallet(connected.address);
      track("Testnet Wallet Connected", { asset: "SPCXc" });
    } catch (e: any) {
      setWalletError(e?.code === 4001 ? "Connection cancelled. No transaction was sent." :
        !(window as any).ethereum ? "Open this site in a wallet browser or install a browser wallet that supports Base Sepolia." :
        "Could not connect. Select Base Sepolia in your wallet and try again.");
    } finally {
      pending.current = false;
      setConnecting(false);
    }
  }
  return {wallet, connect, disconnect, connecting, walletError, nonUsAttested, setNonUsAttested};
}
type WalletState = ReturnType<typeof useTestWallet>;

export default function App() {
  const account = useTestWallet();
  const online = useOnlineStatus();
  const [theme, setTheme] = useTheme();
  const [tab, setTab] = useState<Tab>(() => {
    const t = new URLSearchParams(window.location.search).get("tab");
    return t === "desk" || t === "activity" ? t : "practice";
  });
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    q.set("tab", tab);
    window.history.replaceState(null, "", `${window.location.pathname}?${q}`);
  }, [tab]);

  return (
    <div className="app">
      <header className="topbar">
        <a
          className="brand"
          href="/?tab=practice"
          aria-label="Hold Short home (Markets)"
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
            e.preventDefault();
            setTab("practice");
            const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
            window.scrollTo({ top: 0, behavior: reduced ? "auto" : "smooth" });
          }}
        >
          <img src="/brand/cg-mark.svg" alt="Creative Grace" />
          <div><div className="cg-name">Creative Grace</div><div className="wordmark">Hold <span>Short</span></div></div>
        </a>
        <nav className="mainNav" aria-label="Primary">
          <button className={tab === "practice" ? "active" : ""} onClick={() => setTab("practice")}>Markets</button>
          <button className={tab === "desk" ? "active" : ""} onClick={() => setTab("desk")}>Desk</button>
          <button className={tab === "activity" ? "active" : ""} onClick={() => setTab("activity")}>Activity</button>
        </nav>
        <div className="statusPills" aria-label="product mode">
          <span className="pill networkPill" title="Base Mainnet market reads; Base Sepolia test settlement only"><span className="dot cobalt" />8453 read · 84532 test</span>
          <button className="themeToggle" aria-label={`Theme preference: ${theme}. Activate to change theme.`} title={`Theme: ${theme}`} onClick={() => setTheme(theme === "dark" ? "light" : theme === "light" ? "system" : "dark")}>
            {theme === "light" ? <IconSun /> : theme === "system" ? <IconSystem /> : <IconMoon />}<span>{theme === "system" ? "System" : theme === "light" ? "Light" : "Dark"}</span>
          </button>
          <button className="walletCta" disabled={account.connecting} onClick={() => {
            setTab("practice");
            if (!account.wallet) void account.connect();
            requestAnimationFrame(() => document.querySelector(".testnetPanel")?.scrollIntoView({block: "nearest"}));
          }}>{account.wallet ? account.wallet.slice(0,6) + "…" + account.wallet.slice(-4) : account.connecting ? "Connecting…" : "Connect wallet ↗"}</button>
        </div>
      </header>
      <div className="jurisdictionBar" role="note">
        <strong>NOT OFFERED TO US PERSONS</strong> · Research &amp; simulation only — no real-money trading.
      </div>
      {!online ? <div className="offlineBanner" role="status">You appear offline. Cached text remains visible; live market, weather and practice checks need reconnection.</div> : null}
      {tab === "desk" ? <Desk goPractice={() => setTab("practice")} wallet={account.wallet} /> : tab === "practice" ? <MarketPractice account={account} goActivity={() => setTab("activity")} /> : <Activity />}
      <nav className="mobileNav" aria-label="Primary mobile">
        <button className={tab === "desk" ? "active" : ""} onClick={() => setTab("desk")}><span className="navIco"><IconPlane /></span>Desk</button>
        <button className={tab === "practice" ? "active" : ""} onClick={() => setTab("practice")}><span className="navIco"><IconPractice /></span>Markets</button>
        <button className={tab === "activity" ? "active" : ""} onClick={() => setTab("activity")}><span className="navIco"><IconPulse /></span>Activity</button>
      </nav>
      <footer className="footer">
        <div>Not available to U.S. persons. Real observations and read-only Base estimates; practice uses virtual money or separately approved Base Sepolia test USDC only. No real-money order, token creation or mainnet write.</div>
        <div className="mono">
          Base Mainnet 8453 read-only · EAS timestamp simulation only · research is not financial advice ·{" "}
          <a href="https://github.com/DrDanielGrace/holdshort" target="_blank" rel="noreferrer">GitHub</a> ·{" "}
          <a href="/docs" target="_blank" rel="noreferrer">Technical Docs</a> ·{" "}
          <a href="https://sepolia.basescan.org/address/0x96e710ac51f2f7f87ce3f1352a9aafdc0c14b306" target="_blank" rel="noreferrer">Base Sepolia Contract</a>
        </div>
      </footer>
    </div>
  );
}

function RocketIllustration() {
  return (
    <svg className="rocketArt" viewBox="0 0 420 330" aria-hidden="true">
      <circle cx="300" cy="138" r="116" fill="#ffd85f" />
      <path d="M0 290 C70 230 130 255 182 210 C244 156 315 180 420 112 L420 330 L0 330 Z" fill="#9db8ff" opacity=".9" />
      <path d="M0 315 C80 260 150 275 210 232 C280 183 340 214 420 158 L420 330 L0 330 Z" fill="#fff0c8" />
      <path d="M14 250 C120 180 230 135 392 82" fill="none" stroke="rgba(255,255,255,.45)" strokeWidth="1.5" strokeDasharray="4 8" />
      <path d="M35 285 C150 218 260 166 400 120" fill="none" stroke="rgba(255,255,255,.35)" strokeWidth="1" />
      <g transform="translate(252 52) rotate(28)">
        <path d="M35 0 C52 24 56 74 43 124 L27 124 C14 74 18 24 35 0Z" fill="#f7f8ff" stroke="#18224f" strokeWidth="3" />
        <path d="M22 38 L48 38" stroke="#18224f" strokeWidth="6" />
        <path d="M25 72 L45 72" stroke="#4168d6" strokeWidth="5" />
        <path d="M18 103 L7 133 L27 121 Z" fill="#18224f" />
        <path d="M52 103 L63 133 L43 121 Z" fill="#18224f" />
        <path d="M29 124 L35 160 L41 124 Z" fill="#ffcf57" />
        <path d="M32 124 L35 146 L38 124 Z" fill="#ff7d4d" />
      </g>
      <circle cx="45" cy="55" r="2" fill="white" /><circle cx="112" cy="42" r="1.7" fill="white" /><circle cx="384" cy="45" r="2" fill="white" />
      <path d="M92 72 l4 10 10 4 -10 4 -4 10 -4-10 -10-4 10-4z" fill="white" opacity=".95" />
      <path d="M375 98 l3 8 8 3 -8 3 -3 8 -3-8 -8-3 8-3z" fill="white" opacity=".9" />
    </svg>
  );
}
const CHART_RANGES = [
  { id: "15m", label: "15m", ms: 15 * 60_000 },
  { id: "1h", label: "1h", ms: 60 * 60_000 },
  { id: "24h", label: "24h", ms: 24 * 60 * 60_000 },
  { id: "48h", label: "48h", ms: 48 * 60 * 60_000 },
  { id: "7d", label: "7D", ms: 7 * 24 * 60 * 60_000 },
  { id: "1m", label: "1M", ms: 30 * 24 * 60 * 60_000 },
  { id: "all", label: "All", ms: null },
] as const;
type ChartRangeId = (typeof CHART_RANGES)[number]["id"];

function formatDurationShort(ms: number): string {
  const mins = Math.max(1, Math.round(ms / 60_000));
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 48) return remMins ? `${hours}h ${remMins}m` : `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

function MarketLineChart({ series, showHeaderRangeStats = false }: { series: any[]; showHeaderRangeStats?: boolean }) {
  const [hover, setHover] = useState<number | null>(null);
  const [range, setRange] = useState<ChartRangeId>("all");
  const points = useMemo(() => {
    if (!Array.isArray(series)) return [];
    return series
      .map((row) => ({
        row,
        t: Date.parse(row.blockTimestampUtc ?? row.observedAt ?? ""),
        v: Number(BigInt(row.sell1UsdcRaw)) / 1e6,
      }))
      .filter((p) => Number.isFinite(p.t) && Number.isFinite(p.v))
      .sort((a, b) => a.t - b.t);
  }, [series]);

  if (points.length < 2) return <div className="chartEmpty">Insufficient verified observations for a chart yet.</div>;
  const activeRange = CHART_RANGES.find((r) => r.id === range) ?? CHART_RANGES[CHART_RANGES.length - 1];
  const latestT = points[points.length - 1].t;
  const earliestT = points[0].t;
  const totalSpanMs = Math.max(0, latestT - earliestT);
  const filtered = activeRange.ms ? points.filter((p) => p.t >= latestT - activeRange.ms) : points;
  const visible = filtered.length >= 2 ? filtered : points;
  const vStart = visible[0].t;
  const vEnd = visible[visible.length - 1].t;
  const vSpan = Math.max(1, vEnd - vStart);
  const windowCovered = !activeRange.ms || totalSpanMs >= activeRange.ms * 0.85;
  const pctChange = visible[0].v > 0 && windowCovered ? ((visible[visible.length - 1].v - visible[0].v) / visible[0].v) * 100 : null;

  const min = Math.min(...visible.map((p) => p.v));
  const max = Math.max(...visible.map((p) => p.v));
  const span = Math.max(max - min, 0.000001);
  const w = 620, h = 320, pad = 22;
  const coords = visible.map((p) => ({
    x: pad + ((p.t - vStart) * (w - pad * 2)) / vSpan,
    y: h - pad - ((p.v - min) * (h - pad * 2)) / span,
    v: p.v,
    row: p.row,
  }));
  const pts = coords.map((p) => `${p.x},${p.y}`).join(" ");
  const active = hover === null ? null : coords[Math.min(hover, coords.length - 1)];
  const fmt = (v: number) => v >= 100 ? v.toFixed(2) : v >= 1 ? v.toFixed(3) : v.toFixed(5);
  const updateHover = (event: React.MouseEvent<SVGRectElement>) => {
    const rect = event.currentTarget.ownerSVGElement?.getBoundingClientRect();
    if (!rect) return;
    const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    const targetX = ratio * w;
    let best = 0;
    let bestDist = Infinity;
    for (let i = 0; i < coords.length; i++) {
      const d = Math.abs(coords[i].x - targetX);
      if (d < bestDist) { bestDist = d; best = i; }
    }
    setHover(best);
  };
  return (
    <div className="marketChartWrap">
      <div className="chartRangeBar" role="group" aria-label="Chart timeframe">
        <div className="chartRangePills">
          {CHART_RANGES.map((r) => (
            <button key={r.id} type="button" className={range === r.id ? "active" : ""} onClick={() => { setRange(r.id); setHover(null); }}>{r.label}</button>
          ))}
        </div>
        <div className="chartCoverage">
          {showHeaderRangeStats && pctChange !== null ? <em className={pctChange >= 0 ? "up" : "down"}>{`${pctChange >= 0 ? "+" : ""}${pctChange.toFixed(3)}%`}</em> : null}
          <span>{windowCovered ? `${visible.length} pts · ${formatDurationShort(vEnd - vStart)} span` : `Only ${formatDurationShort(totalSpanMs)} recorded`}</span>
        </div>
      </div>
      <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="img" aria-label="Verified fixed-size SPCXc sell quote observations">
        {[0.2, 0.5, 0.8].map((y) => <line key={y} x1="0" x2={w} y1={h * y} y2={h * y} stroke="var(--chart-grid)" strokeDasharray="4 5" />)}
        <text x="6" y="18" fill="var(--chart-muted)" fontSize="11" fontFamily="var(--font-mono)">{fmt(max)}</text>
        <text x="6" y={h - 7} fill="var(--chart-muted)" fontSize="11" fontFamily="var(--font-mono)">{fmt(min)}</text>
        <polyline points={pts} fill="none" stroke="var(--chart-line)" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
        {active ? <g><line x1={active.x} x2={active.x} y1="10" y2={h - 12} stroke="var(--chart-grid)" /><circle cx={active.x} cy={active.y} r="5" fill="var(--gold)" stroke="var(--chart-bg)" strokeWidth="2" /></g> : null}
        <circle cx={coords.at(-1)?.x} cy={coords.at(-1)?.y} r="4" fill="var(--gold)" />
        <rect x="0" y="0" width={w} height={h} fill="transparent" onMouseMove={updateHover} onMouseLeave={() => setHover(null)} />
      </svg>
      {active ? <div className="chartTooltip" style={{ left: `${(active.x / w) * 100}%`, top: `${(active.y / h) * 100}%` }}>{fmt(active.v)} USDC · {timeUTC(active.row.blockTimestampUtc).slice(11, 19)}</div> : null}
      <div className="chartTimes"><span>{timeUTC(visible[0].row.blockTimestampUtc).slice(11, 19)} UTC</span><span>verified fixed-size sell observations · {timeUTC(visible[visible.length - 1].row.blockTimestampUtc).slice(11, 19)} UTC</span></div>
    </div>
  );
}
function TradeDialog({ open, onClose, title, badge, children, footer }: { open: boolean; onClose: () => void; title: string; badge: string; children: ReactNode; footer: ReactNode }) {
  const ref = useRef<HTMLDialogElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    else if (!open && el.open) el.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      className="tradeDialog"
      aria-modal="true"
      aria-labelledby="trade-dialog-title"
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onClick={(e) => { if (e.target === ref.current) onClose(); }}
    >
      <div className="tradeDialogCard">
        <div className="tradeDialogHead">
          <div>
            <span className="tradeDialogBadge">{badge}</span>
            <h2 id="trade-dialog-title">{title}</h2>
          </div>
          <button type="button" className="btnSmall" aria-label="Close confirmation" onClick={onClose}>✕</button>
        </div>
        <div className="tradeDialogBody">{children}</div>
        <div className="tradeDialogFoot">{footer}</div>
      </div>
    </dialog>
  );
}
function BtsBars({ group }: { group: any }) {
  const buckets = group?.buckets?.filter((b: any) => b.used) ?? [];
  if (!buckets.length) return <div className="chartEmpty light">Historical bucket detail unavailable.</div>;
  return <div className="btsBars">{buckets.map((b: any) => {
    const pct = Math.round((b.trainRate ?? 0) * 100);
    return <div className="btsBar" key={b.bucket}><span>{pct}%</span><div style={{ height: `${Math.max(18, pct * 1.55)}px` }} /><small>{b.label ?? `${b.bucket * 4}h`}</small></div>;
  })}</div>;
}

function Desk({ goPractice, wallet }: { goPractice: () => void; wallet: string | null }) {
  const [research, setResearch] = useState<any>(null);
  const [desk, setDesk] = useState<any>(null);
  const [bts, setBts] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [briefing, setBriefing] = useState<any>(null);
  const [briefingOpen, setBriefingOpen] = useState(false);
  const [briefingKey, setBriefingKey] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const briefingRef = useRef<HTMLElement | null>(null);
  const briefingSeq = useRef(0);
  const registryRef = useRef<any[]>([]);
  const seq = useRef(0);
  const abort = useRef<AbortController | null>(null);
  const load = useCallback(async () => {
    const n = ++seq.current;
    abort.current?.abort();
    const ctrl = new AbortController();
    abort.current = ctrl;
    setLoading(true); setError(null);
    getJson("/api/research/spcxc", ctrl.signal)
      .then((value) => { if (n === seq.current) setResearch(value); })
      .catch(() => { if (n === seq.current) setError("Research evidence unavailable"); })
      .finally(() => { if (n === seq.current) setLoading(false); });
    getJson("/api/desk?airport=DFW", ctrl.signal)
      .then((value) => { if (n === seq.current) setDesk(value); })
      .catch(() => undefined);
    getJson("/api/bts", ctrl.signal)
      .then((value) => { if (n === seq.current) setBts(value); })
      .catch(() => undefined);
  }, []);
  useEffect(() => { void load(); return () => abort.current?.abort(); }, [load]);
  useEffect(() => {
    if (document.hidden) return;
    const t = window.setInterval(() => { if (!document.hidden) void load(); }, 60_000);
    return () => window.clearInterval(t);
  }, [load]);
  const a = research?.assessment;
  const launch = research?.launch;
  const cur = launch?.current;
  const market = research?.fixedMarketObservation;
  const tracking = research?.marketTracking;
  const movement = tracking?.historicalMovementSinceFirstObservationBps;
  const btsGroup = bts?.groups?.["AA/DFW"];
  const eventKey = `${cur?.missionId ?? cur?.name ?? "none"}:${cur?.scheduledUtc ?? ""}:${cur?.lastObservedAt ?? ""}`;
  async function askHoldShort(forceRefresh = false) {
    if (!forceRefresh && briefingOpen) {
      setBriefingOpen(false);
      return;
    }
    setBriefingOpen(true);
    requestAnimationFrame(() => {
      const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
      briefingRef.current?.scrollIntoView({ block: "nearest", behavior: reduced ? "auto" : "smooth" });
    });
    if (!forceRefresh && briefing && !briefing.error && briefingKey === eventKey) return;
    if (asking) return;
    const n = ++briefingSeq.current;
    setAsking(true);
    try {
      const r = await postJson("/api/intelligence/briefing", { question: "" }, sessionHeaders());
      if (n !== briefingSeq.current) return;
      setBriefing(r);
      setBriefingKey(eventKey);
      track("Intelligence Viewed", { asset: "SPCXc" });
    } catch (e) {
      if (n !== briefingSeq.current) return;
      setBriefing({ error: e instanceof Error ? e.message : "Briefing unavailable" });
    } finally { if (n === briefingSeq.current) setAsking(false); }
  }
  const launchTitle = cur?.name?.includes("Falcon 9") ? "Falcon 9" : (cur?.name?.split("|")[0]?.trim() ?? "SpaceX launch");
  const launchState = cur?.status === "Go for Launch" ? "scheduled" : (cur?.status ? cur.status.toLowerCase() : "status unknown");
  const isFallbackBriefing = briefing?.source && !String(briefing.source).toLowerCase().includes("ai") && !String(briefing.source).toLowerCase().includes("openai");
  return (
    <main>
      <div className="deskVisualGrid">
        <div className="launchCol">
          <section className="launchHero">
            <div className="heroCopy">
              <div className="heroPill"><span>SPCXc</span><i>/</i><span>Next launch</span></div>
              <h1>{launchTitle}<br />{launchState}</h1>
              <p>{cur ? `${timeUTC(cur.scheduledUtc).replace(" UTC", " UTC")}` : loading ? "Loading verified launch evidence…" : "Launch evidence unavailable"}</p>
              <button className="heroButton" aria-expanded={briefingOpen} onClick={() => void askHoldShort(false)}>
                {asking ? "Checking evidence…" : briefingOpen ? "Hide briefing" : "See briefing ↗"}
              </button>
            </div>
            <RocketIllustration />
          </section>

          {briefingOpen ? (
            <section className="briefingCard" ref={briefingRef} aria-live="polite" aria-labelledby="falcon9-briefing-title">
              <div className="briefingHead">
                <div>
                  <span className="briefingKicker">Falcon 9 briefing</span>
                  <h2 id="falcon9-briefing-title">{asking ? "Checking Falcon 9 evidence…" : (briefing?.briefing?.headline ?? "Briefing unavailable")}</h2>
                </div>
                <div className="briefingActions">
                  <span className="badge">{asking ? "Loading" : isFallbackBriefing ? "Rules-based fallback" : (briefing?.source ?? "unavailable")}</span>
                  <button type="button" className="btnSmall" disabled={asking} onClick={() => void askHoldShort(true)}>Refresh</button>
                  <button type="button" className="btnSmall" onClick={() => setBriefingOpen(false)}>Hide</button>
                </div>
              </div>
              {asking ? (
                <p className="small muted">Reading latest SpaceX launch record and verified Base market quote…</p>
              ) : (
                <>
                  <p className="briefingSummary">{briefing?.briefing?.shortSummary ?? briefing?.error ?? "No briefing summary returned."}</p>
                  {briefing?.briefing?.operationalSignificance ? <p className="small muted"><strong>Why it matters:</strong> {briefing.briefing.operationalSignificance}</p> : null}
                  {cur?.lastObservedAt ? <div className="briefingMeta">Source: Launch Library · Observed {timeUTC(cur.lastObservedAt)}</div> : null}
                </>
              )}
            </section>
          ) : null}
        </div>

        <section className="airportCard">
          <div className="cardLabel"><span className="planeGlyph">✦</span> Airport watch <span className="airportCode">DFW</span></div>
          <h2>Dallas Fort Worth</h2>
          <p>American departures delayed 15+ min</p>
          <BtsBars group={btsGroup} />
          <div className="chartCaption">Local hours · BTS training sample · Sep 2026</div>
          {desk?.weather?.metar ? <div className="airportLive"><strong>{desk.weather.metar.flightCategory}</strong> current METAR · wind {desk.weather.metar.windDirDeg}°/{desk.weather.metar.windKt} kt</div> : <div className="airportLive">Live airport weather unavailable.</div>}
        </section>

        <section className="marketVisualCard">
          <div className="marketTop"><strong>SpaceX <span>SPCXc</span></strong><div><span>Base Mainnet</span><b>1 SPCXc</b></div></div>
          <div className="marketPriceRow">
            <div><strong className="marketPrice">{market ? usdc(market.sell1UsdcRaw).replace(" USDC", "") : "—"}</strong><span>USDC</span></div>
            <em className={movement >= 0 ? "up" : "down"}>{typeof movement === "number" ? `${movement >= 0 ? "+" : ""}${(movement / 100).toFixed(3)}%` : "unknown"}</em>
          </div>
          <div className="marketSub">Sell quote for 1 · Base Mainnet · sampled verified blocks</div>
          <MarketLineChart series={research?.marketSeries ?? []} />
        </section>

        <section className="practiceVisualCard">
          <div className="testnetLabels"><span>{wallet ? "Wallet connected" : "Virtual + Testnet"}</span><span>{wallet ? `${wallet.slice(0, 6)}…${wallet.slice(-4)}` : "Base Sepolia"}</span></div>
          <h2>Practice buy</h2>
          <div className="fractionCard"><strong>0.01</strong><span>SPCXc</span><small>Fractional position</small></div>
          <p>{wallet ? "Your Base Sepolia wallet is connected. Open Markets to review quotes, guest virtual practice, or testnet readiness." : "Test a decision with virtual USDC or check your Base Sepolia test wallet in Markets."}</p>
          <button className="tradeButton" onClick={goPractice}>{wallet ? "Open Markets ↗" : "Open Markets & Trade ↗"}</button>
        </section>
      </div>

      <div className="gridDesk" style={{ marginTop: 16 }}>
        <section className="panel" id="evidence">
          <h2>Current operational finding</h2>
          <div className="badgeRow" style={{ marginBottom: 10 }}>
            <Chip tone={signalTone(a?.signal)}>{a?.signal ?? (loading ? "Loading evidence" : "Unavailable")}</Chip>
            <span className="badge hist">Experimental SpaceX downside watch</span>
          </div>
          <p className="support">{a?.summary ?? "Watching the upcoming SpaceX schedule and real market evidence. Missing evidence stays unknown; this is not complete launch-failure detection."}</p>
          {cur ? (
            <>
              <div className="factRows" style={{ marginTop: 12 }}>
                <div className="factRow"><span className="k">Mission</span><span className="v">{cur.name}</span></div>
                <div className="factRow"><span className="k">Current status</span><span className="v">{cur.status ?? "unknown"}</span></div>
                <div className="factRow"><span className="k">Scheduled</span><span className="v">{timeUTC(cur.scheduledUtc)}<span className="sub">{timeWAT(cur.scheduledUtc)}</span></span></div>
              </div>
              <div className="proofSteps" style={{ marginTop: 12 }}>
                <div className="proofStep"><div className="pTitle">Plain-language reading</div><p className="small">{a?.summary}</p></div>
                <div className="proofStep"><div className="pTitle">Next watch condition</div><p className="small">{a?.nextCheck}</p></div>
                <div className="proofStep"><div className="pTitle">What would cancel it</div><p className="small">{(a?.invalidates ?? []).join(" ") || "No invalidation condition loaded."}</p></div>
                <div className="proofStep"><div className="pTitle">Important limitation</div><p className="small">{(a?.contraryEvidence ?? []).join(" ") || "No contrary evidence loaded."} This release watches the upcoming schedule entry; it does not claim complete launch-failure detection.</p></div>
              </div>
              <details style={{ marginTop: 12 }}><summary>Technical evidence details</summary>
                <div className="factRows" style={{ marginTop: 10 }}>
                  <div className="factRow"><span className="k">Launch ID</span><span className="v mono">{cur.launchId}</span></div>
                  <div className="factRow"><span className="k">Status ID</span><span className="v mono">{cur.statusId ?? "unknown"}</span></div>
                  <div className="factRow"><span className="k">Rules</span><span className="v mono">{research?.rulesVersion ?? "unknown"}</span></div>
                  <div className="factRow"><span className="k">Source revision</span><span className="v">{timeUTC(cur.upstreamUpdatedAt)}<span className="sub">{ageSeconds(cur.upstreamUpdatedAt)}</span></span></div>
                  <div className="factRow"><span className="k">Observed locally</span><span className="v">{timeUTC(cur.lastObservedAt)}<span className="sub">{launch?.source?.name}</span></span></div>
                </div>
                <p className="small muted" style={{ marginTop: 12 }}>{launch?.summary} {launch?.warning}</p>
                <pre className="evidencePre">{JSON.stringify({ current: launch?.current, prior: launch?.prior, changes: launch?.changes }, null, 2)}</pre>
              </details>
            </>
          ) : <div className="unavailBox" style={{ marginTop: 12 }}><strong>Launch evidence unavailable.</strong><p>Missing evidence is an unknown, not an all-clear or an incident.</p></div>}
        </section>

        <div className="stack">
          <section className="panel">
            <h2>Market observation baseline</h2>
            {market ? <>
              <div className="factRows">
                <div className="factRow"><span className="k">Observed 1 SPCXc sell</span><span className="v num">{usdc(market.sell1UsdcRaw)}</span></div>
                <div className="factRow"><span className="k">Same-size buy</span><span className="v num">{usdc(market.buy1UsdcRaw)}</span></div>
                <div className="factRow"><span className="k">Gap</span><span className="v num">{market.gapBps?.toFixed?.(2) ?? "—"} bp</span></div>
                <div className="factRow"><span className="k">Block</span><span className="v num">{market.blockNumber}<span className="sub">{timeUTC(market.blockTimestampUtc)}</span></span></div>
              </div>
              <p className="small muted">{research?.marketTracking?.note}</p>
            </> : <div className="unavailBox">No verified fixed-size market observation yet.</div>}
          </section>
          <section className="panel">
            <h2>Airport evidence detail · DFW</h2>
            {desk?.weather?.metar ? <div className="factRows">
              <div className="factRow"><span className="k">METAR</span><span className="v">{desk.weather.metar.flightCategory}<span className="sub">{timeUTC(desk.weather.metar.reportTime)}</span></span></div>
              <div className="factRow"><span className="k">Wind</span><span className="v">{desk.weather.metar.windDirDeg}° / {desk.weather.metar.windKt} kt{desk.weather.metar.gustKt ? ` gusting ${desk.weather.metar.gustKt}` : ""}</span></div>
              <div className="factRow"><span className="k">FAA programmes</span><span className="v">{desk.faaNas?.programmesForAirport?.length ?? 0}<span className="sub">live airport-level feed</span></span></div>
            </div> : <div className="unavailBox">Live airport weather unavailable.</div>}
            {btsGroup ? <p className="small muted" style={{ marginTop: 10 }}>Historical BTS pattern: {(btsGroup.trainBaseRate * 100).toFixed(1)}% of operated September 2026 AA/DFW departures were 15+ minutes late. This is dated history, not a live prediction.</p> : null}
            <details style={{ marginTop: 10 }}><summary>Raw METAR</summary><pre className="evidencePre">{desk?.weather?.metar?.rawOb ?? "unavailable"}</pre></details>
          </section>
        </div>
      </div>

      <section className="panel">
        <h2>Research record</h2>
        <div className="factRows">
          <div className="factRow"><span className="k">Calls</span><span className="v">{research?.outcomeDenominator ?? 0}<span className="sub">pending {research?.outcomeCounts?.pending ?? 0} · hit {research?.outcomeCounts?.hit ?? 0} · miss {research?.outcomeCounts?.miss ?? 0} · flat {research?.outcomeCounts?.flat ?? 0} · unavailable {research?.outcomeCounts?.unavailable ?? 0}</span></span></div>
          <div className="factRow"><span className="k">Invalid legacy scores</span><span className="v">{research?.invalidLegacyCallCount ?? 0}</span></div>
        </div>
        <p className="small muted">{research?.accountabilityNote} {error}</p>
        {error ? <div className="actionRow"><button className="btnSmall" onClick={() => void load()}>Retry evidence</button></div> : null}
      </section>
    </main>
  );
}

function MarketPractice({ account, goActivity }: { account: WalletState; goActivity: () => void }) {
  const [registry, setRegistry] = useState<any[]>([]);
  const [asset, setAsset] = useState("SPCXc");
  const [amount, setAmount] = useState("1");
  const [quote, setQuote] = useState<any>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [practice, setPractice] = useState<any>(null);
  const [research, setResearch] = useState<any>(null);
  const [pendingIntent, setPendingIntentState] = useState<PendingPracticeIntent | null>(() => readPendingPracticeIntent());
  const [ticketReview, setTicketReview] = useState<any>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const registryRef = useRef<any[]>([]);
  const seq = useRef(0);
  const ticketSeq = useRef(0);
  const confirmInFlight = useRef(false);
  const resetInFlight = useRef(false);
  const abort = useRef<AbortController | null>(null);
  const requestRef = useRef({ asset, amount });
  requestRef.current = { asset, amount: amount.trim() };
  const nowMs = useNowMs();

  useEffect(() => { void getJson("/api/market/registry").then((r) => { registryRef.current = r.assets ?? []; setRegistry(r.assets ?? []); }).catch(() => setRegistry([])); }, []);
  useEffect(() => { void getJson("/api/research/spcxc").then(setResearch).catch(() => setResearch(null)); }, []);
  const selected = registry.find((a) => a.symbol === asset);
  const watchGroups = useMemo(() => {
    const visible = registry.filter((a) => a.homepage !== false && a.displayGroup !== "internal");
    const groups = [
      ["space", "Space"],
      ["aviation", "Aviation"],
      ["related", "Related companies"],
    ] as const;
    return groups.map(([key, label]) => ({ key, label, items: visible.filter((a) => a.displayGroup === key) })).filter((g) => g.items.length);
  }, [registry]);

  const loadPractice = useCallback(async () => {
    try { setPractice(await getJson("/api/practice", undefined, practiceHeaders())); } catch { setPractice(null); }
  }, []);
  const setPendingIntent = useCallback((row: PendingPracticeIntent | null) => {
    writePendingPracticeIntent(row);
    setPendingIntentState(row);
  }, []);
  const invalidateMarketInput = useCallback(() => {
    seq.current += 1;
    ticketSeq.current += 1;
    abort.current?.abort();
    abort.current = null;
    setQuote(null);
    setQuoteError(null);
    setTicketReview(null);
    setBusy(null);
  }, []);
  const changeAsset = useCallback((symbol: string) => {
    if (symbol === requestRef.current.asset) return;
    invalidateMarketInput();
    setAsset(symbol);
  }, [invalidateMarketInput]);
  const changeAmount = useCallback((value: string) => {
    if (value === requestRef.current.amount) return;
    invalidateMarketInput();
    setAmount(value);
  }, [invalidateMarketInput]);
  const loadQuote = useCallback(async () => {
    abort.current?.abort();
    const ctrl = new AbortController(); abort.current = ctrl;
    const n = ++seq.current;
    const requestedAsset = asset;
    const requestedAmount = amount.trim();
    setQuoteError(null); setTicketReview(null);
    try {
      const selectedRow = registryRef.current.find((a) => a.symbol === requestedAsset);
      if (selectedRow && !selectedRow.enabled) {
        if (n === seq.current) { setQuote(null); setQuoteError(null); }
        return;
      }
      const q = await getJson(`/api/market/asset/quote?symbol=${encodeURIComponent(requestedAsset)}&amount=${encodeURIComponent(requestedAmount)}`, ctrl.signal);
      const current = requestRef.current;
      if (n !== seq.current || current.asset !== requestedAsset || current.amount !== requestedAmount || q?.asset?.symbol !== requestedAsset || q?.quote?.tokenIn !== requestedAmount) return;
      setQuote(q); track("Market Quote Viewed", { asset: requestedAsset });
    } catch (e) {
      if (n !== seq.current || (e instanceof DOMException && e.name === "AbortError")) return;
      setQuote(null); setQuoteError(e instanceof Error ? e.message : "Quote unavailable");
    }
  }, [asset, amount]);
  useEffect(() => { const t = window.setTimeout(() => void loadQuote(), 450); return () => window.clearTimeout(t); }, [loadQuote]);
  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => { void loadPractice(); }, [loadPractice]);

  async function start() {
    setBusy("start"); setNotice(null);
    try { await postJson("/api/practice/start", {}, practiceHeaders()); track("Practice Started", {}); await loadPractice(); }
    catch (e) { setNotice(e instanceof Error ? e.message : "Could not start practice"); }
    finally { setBusy(null); }
  }
  async function review(action: OrderAction) {
    const requestedAsset = asset;
    const requestedAmount = amount.trim();
    const generation = ++ticketSeq.current;
    setBusy(action); setNotice(null);
    try {
      const r = await postJson("/api/practice/quote", { action, quantity: requestedAmount, asset: requestedAsset }, practiceHeaders());
      const current = requestRef.current;
      if (generation !== ticketSeq.current || current.asset !== requestedAsset || current.amount !== requestedAmount) return;
      if (r?.ticket?.asset !== requestedAsset || r?.ticket?.quantity !== requestedAmount) {
        setNotice("The returned practice ticket did not match the current asset and quantity, so it was not shown.");
        return;
      }
      setTicketReview({ ...r, clientKey: idem() }); track("Practice Quote Reviewed", { asset: requestedAsset });
    } catch (e) {
      if (generation === ticketSeq.current) setNotice(e instanceof Error ? e.message : "Could not create practice ticket");
    }
    finally { if (generation === ticketSeq.current) setBusy(null); }
  }
  async function confirm() {
    if (!ticketReview?.ticket || confirmInFlight.current) return;
    if (Date.now() >= Date.parse(ticketReview.ticket.expiresAt)) {
      setNotice("This quote expired before confirmation. Refresh the quote and review a new ticket.");
      return;
    }
    confirmInFlight.current = true;
    setBusy("confirm"); setNotice(null); setSavedNotice(null);
    const prior = readPendingPracticeIntent();
    if (prior && (prior.kind !== "order" || prior.ticketId !== ticketReview.ticket.ticketId)) {
      setNotice("A previous practice action is unresolved. Recheck it before starting a different action; nothing new was submitted.");
      confirmInFlight.current = false; setBusy(null);
      return;
    }
    const key = prior?.kind === "order" && prior.ticketId === ticketReview.ticket.ticketId ? prior.key : ticketReview.clientKey;
    setPendingIntent({ session: practiceSessionToken(), kind: "order", key, ticketId: ticketReview.ticket.ticketId, action: ticketReview.action, asset: ticketReview.ticket.asset, quantity: ticketReview.ticket.quantity, createdAt: new Date().toISOString() });
    try {
      const result = await postJson("/api/practice/order", { ticketId: ticketReview.ticket.ticketId, idempotencyKey: key, researchCallId: null }, practiceHeaders());
      const confirmedAction = ticketReview.action;
      setPendingIntent(null);
      setTicketReview(null); track("Practice Order Confirmed", { asset });
      await loadPractice(); await loadQuote();
      if (result?.duplicate) {
        setNotice("Practice order was already recorded once; the original result was recovered.");
      } else if (confirmedAction === "open-long") {
        setSavedNotice("Virtual buy saved");
      } else if (confirmedAction === "close-long") {
        setSavedNotice("Virtual sell saved");
      } else {
        setSavedNotice("Virtual drop test saved");
      }
    } catch (e: any) {
      if (typeof e?.status === "number" && e.status < 500 && e.status !== 409) setPendingIntent(null);
      setNotice(e instanceof Error ? `${e.message}${(e as any)?.status ? "" : " Network outcome is unresolved; retrying will reuse the same intent key."}` : "Practice order refused");
    }
    finally { confirmInFlight.current = false; setBusy(null); }
  }
  async function reset() {
    if (resetInFlight.current || !window.confirm("Start a new virtual practice period? Prior periods stay in local history.")) return;
    resetInFlight.current = true;
    setBusy("reset");
    const prior = readPendingPracticeIntent();
    if (prior && prior.kind !== "reset") {
      setNotice("A previous practice order is unresolved. Recheck it before starting a new period; nothing new was submitted.");
      resetInFlight.current = false; setBusy(null);
      return;
    }
    const key = prior?.kind === "reset" ? prior.key : idem();
    setPendingIntent({ session: practiceSessionToken(), kind: "reset", key, createdAt: new Date().toISOString() });
    try {
      await postJson("/api/practice/reset", { idempotencyKey: key }, practiceHeaders());
      setPendingIntent(null);
      track("Practice Reset", {}); await loadPractice();
    } catch (e: any) {
      if (typeof e?.status === "number" && e.status < 500 && e.status !== 409) setPendingIntent(null);
      setNotice(e instanceof Error ? `${e.message}${(e as any)?.status ? "" : " Network outcome is unresolved; retrying will reuse the same reset key."}` : "Reset failed");
    }
    finally { resetInFlight.current = false; setBusy(null); }
  }

  useEffect(() => {
    if (!pendingIntent || !practice?.started) return;
    const ledger = practice.period?.ledger ?? [];
    const recovered = pendingIntent.kind === "order"
      ? ledger.some((row: any) => row.ticketId === pendingIntent.ticketId)
      : ledger.some((row: any) => row.type === "reset" && row.idempotencyKey === pendingIntent.key);
    if (recovered) setPendingIntent(null);
  }, [practice, pendingIntent, setPendingIntent]);
  async function recoverPendingIntent() {
    if (!pendingIntent || busy !== null) return;
    setBusy("recover"); setNotice(null);
    try {
      const result = pendingIntent.kind === "order"
        ? await postJson("/api/practice/order", { ticketId: pendingIntent.ticketId, idempotencyKey: pendingIntent.key, researchCallId: null }, practiceHeaders())
        : await postJson("/api/practice/reset", { idempotencyKey: pendingIntent.key }, practiceHeaders());
      setPendingIntent(null);
      await loadPractice();
      setNotice(result?.duplicate ? "Previous practice action was already recorded once; the original result was recovered." : "Previous practice action recovered successfully.");
    } catch (e: any) {
      if (typeof e?.status === "number" && e.status < 500 && e.status !== 409) setPendingIntent(null);
      setNotice(e instanceof Error ? `${e.message}${(e as any)?.status ? "" : " Still unresolved; the same intent key is preserved."}` : "Recovery check failed");
    } finally { setBusy(null); }
  }

  const started = Boolean(practice?.started);
  const pos = practice?.period?.positions?.[asset];
  const exercise = practice?.period?.shortExercises?.[asset];
  const canSell = pos && BigInt(pos.quantityRaw ?? "0") >= BigInt(quote?.quote?.tokenInRaw ?? "0") && BigInt(pos.quantityRaw ?? "0") > 0n;
  const canCloseDrop = exercise && BigInt(exercise.quantityRaw ?? "0") >= BigInt(quote?.quote?.tokenInRaw ?? "0") && BigInt(exercise.quantityRaw ?? "0") > 0n;
  const normalizedAmount = amount.trim();
  const quoteMatchesRequest = Boolean(quote && quote.asset?.symbol === asset && quote.quote?.tokenIn === normalizedAmount);
  const quoteRemainingMs = quoteMatchesRequest ? Date.parse(quote.expiresAt) - nowMs : 0;
  const quoteLive = Boolean(quoteMatchesRequest && quoteRemainingMs > 0);
  const ticket = ticketReview?.ticket ?? null;
  const ticketMatchesRequest = Boolean(ticket && ticket.asset === asset && ticket.quantity === normalizedAmount);
  const ticketLive = Boolean(ticketMatchesRequest && Date.parse(ticket?.expiresAt ?? "") > nowMs);
  const chartSeries = asset === "SPCXc" ? (research?.marketSeries ?? []) : [];
  const launchCurrent = research?.launch?.current;
  const assessment = research?.assessment;
  return (
    <main className="terminalMain">
      <div className="terminalShell">
        <aside className="terminalPanel watchlistPanel" aria-label="Asset watchlist">
          <div className="terminalPanelHead"><strong>Watchlist</strong><span>Base stocks</span></div>
          <div className="watchlistRows" role="radiogroup" aria-label="Aerospace practice asset">
            {watchGroups.map((group) => <div className="watchGroup" key={group.key}>
              <div className="watchGroupLabel">{group.label}</div>
              <div className="watchGroupItems">
                {group.items.map((a) => <button key={a.symbol} className={`assetBtn watchRow ${asset === a.symbol ? "active" : ""} ${!a.enabled ? "watch" : ""}`} onClick={() => changeAsset(a.symbol)} aria-pressed={asset === a.symbol} title={a.aerospaceNote ?? a.name}>
                  <span className="watchMain"><strong>{a.symbol}</strong><small>{SHORT_ASSET_NAMES[a.symbol] ?? a.name}</small></span>
                  <span className={`watchState ${a.enabled ? "enabled" : ""}`}>{a.enabled ? "Trade" : "Watch"}</span>
                </button>)}
              </div>
            </div>)}
          </div>
        </aside>

        <section className="terminalPanel terminalChart" aria-label="Selected asset chart and quote">
          <div className="chartHeader">
            <div className="assetIdentity">
              <div className="assetIcon" aria-hidden="true">{asset === "SPCXc" ? <IconRocket /> : <IconPulse />}</div>
              <div><h2>Market estimate</h2><strong>{asset}</strong><span>{selected?.name ?? "Loading asset registry"}</span></div>
            </div>
            <div className="quoteTicker" aria-live="polite">
              {quoteMatchesRequest && quoteLive ? <span className="quoteCountdown">usable {Math.max(0, Math.ceil(quoteRemainingMs / 1000))}s</span> : <span>{selected && !selected.enabled ? "Watch only — no verified two-way quote" : quoteError ? "Quote unavailable" : quoteMatchesRequest && !quoteLive ? "Quote expired" : "Loading verified quote"}</span>}
            </div>
          </div>

          <div className="dominantChart">
            {asset === "SPCXc" ? <MarketLineChart series={chartSeries} showHeaderRangeStats /> : <div className="chartEmpty">{selected && !selected.enabled ? `${asset} is retained for specialist research only. Verified token metadata exists, but no complete two-way market quote passed validation, so no price is displayed.` : `Verified historical chart series is currently available for SPCXc only. The exact ${asset} quote below is still validated fresh; no fallback series is substituted.`}</div>}
          </div>

          <div className="evidenceStrip">
            <div className="evidenceItem"><span className="evidenceIco"><IconPlane /></span><div><small>Aerospace evidence</small><strong>{asset === "SPCXc" ? (launchCurrent?.status ?? "Launch evidence unavailable") : selected?.displayGroup === "related" ? "Related exposure only" : "Research only"}</strong></div></div>
            <div className="evidenceItem"><span className="evidenceIco"><IconWarn /></span><div><small>Assessment</small><strong>{asset === "SPCXc" ? (assessment?.signal ?? "Loading") : "No company signal"}</strong></div></div>
            <details className="evidenceDetails"><summary>Evidence details</summary><p>{asset === "SPCXc" ? `${launchCurrent?.name ?? "No current launch"} · ${assessment?.summary ?? "Evidence unavailable"}` : selected?.aerospaceNote ?? "No asset-specific aerospace evidence is available."}</p></details>
          </div>

          {selected && !selected.enabled ? <div className="unavailBox"><strong>{selected.symbol} watch-only.</strong><p>{selected.watchOnlyReason}</p></div> : null}
          {quoteError ? <div className="unavailBox"><strong>Quote unavailable.</strong><p>{quoteError}</p><div className="actionRow"><button className="btnSmall" onClick={() => void loadQuote()}>Retry quote</button></div></div> : quoteMatchesRequest && quoteLive ? <>
            <div className="quoteSummary" aria-label="Verified two-way quote summary">
              <div><span>Buy {quote.quote.tokenIn} {quote.asset.symbol}</span><strong className="num">{usdc(quote.quote.buy.usdcCostRaw)}</strong></div>
              <div><span>Sell {quote.quote.tokenIn} {quote.asset.symbol}</span><strong className="num">{usdc(quote.quote.usdcOutRaw)}</strong></div>
              <div><span>Gap before network fees</span><strong className="num">{usdc(quote.quote.differenceUsdcRaw)}</strong></div>
            </div>
            <div className="positionTape">
              <span>Held <b className="num">{rawUnits(pos?.quantityRaw)} {asset}</b></span>
              <span>Cash <b className="num">{started ? usdc(practice.period.cashRaw) : "practice not started"}</b></span>
              <span>Portfolio <b className="num">{started ? (practice.mark?.portfolioValue ?? "unknown") : "—"}</b></span>
            </div>
            <details className="quoteEvidence"><summary>Block, pool and expiry evidence · usable {Math.max(0, Math.ceil(quoteRemainingMs / 1000))}s</summary>
              <div className="factRows" style={{ marginTop: 10 }}>
                <div className="factRow"><span className="k">Block</span><span className="v num">{quote.block.number}<span className="sub">{ageSeconds(quote.readAt)} · usable for {Math.max(0, Math.ceil(quoteRemainingMs / 1000))}s</span></span></div>
                <div className="factRow"><span className="k">Cross-check</span><span className="v">{quote.rpc.crossCheckStatus}<span className="sub">{quote.rpc.primary}</span></span></div>
                <div className="factRow"><span className="k">Pool</span><span className="v"><a href={quote.source.poolExplorer} target="_blank" rel="noreferrer">verified pool</a><span className="sub"><a href={quote.source.tokenExplorer} target="_blank" rel="noreferrer">token contract</a></span></span></div>
              </div>
              {quote.warnings?.length ? <p className="small muted">{quote.warnings.join(" ")}</p> : null}
              <p className="small muted">Estimates before network fees from one pool; not guaranteed fills or execution offers. Reference NAV is never mixed into these values.</p>
            </details>
          </> : quoteMatchesRequest && !quoteLive ? <div className="unavailBox"><strong>Quote expired.</strong><p>Market estimates are only usable for 30 seconds. Refresh before reviewing a practice order.</p><div className="actionRow"><button className="btnSmall" onClick={() => void loadQuote()}>Refresh quote</button></div></div> : !quoteError && selected?.enabled !== false ? <div className="unavailBox">Loading verified quote for {normalizedAmount || "the entered amount"} {asset}…</div> : null}
        </section>

        <aside className="tradeRail">
          <TestnetPracticePanel key={account.wallet ?? "offline"} account={account} />
          <section className="panel practicePanel tradeTicket">
            <div className="terminalPanelHead"><strong>Practice trade</strong><span>virtual money</span></div>
            <label className="inputLabel">Quantity ({asset})
              <input inputMode="decimal" value={amount} onChange={(e) => changeAmount(e.target.value)} aria-label={`Quantity in ${asset}`} disabled={selected?.enabled === false} />
            </label>
            {!started ? <>
              <p className="support">{selected?.enabled === false ? `${asset} is watch-only. Select SPCXc, Amazon or Alphabet for a verified practice quote.` : "Start with exactly 10,000 virtual USDC and zero assets. Practice starts only when you choose it."}</p>
              <button className="btnPrimary" disabled={busy === "start" || selected?.enabled === false} onClick={start}>{busy === "start" ? "Starting…" : "Start virtual practice"}</button>
            </> : <>
              <div className="ticketStats">
                <div><span>Cash</span><strong className="num">{usdc(practice.period.cashRaw)}</strong></div>
                <div><span>Portfolio</span><strong className="num">{practice.mark?.portfolioValue ?? "unknown"}</strong></div>
                <div><span>Held {asset}</span><strong className="num">{rawUnits(pos?.quantityRaw)}</strong></div>
              </div>
              {pendingIntent ? <div className="unavailBox"><strong>Previous practice action needs checking.</strong><p>Unknown does not mean success or failure. Recheck it once with the original intent key before starting a different action.</p><div className="actionRow"><button className="btnSmall" disabled={busy !== null} onClick={() => void recoverPendingIntent()}>{busy === "recover" ? "Checking…" : "Recheck previous action"}</button></div></div> : null}
              <div className="actionGrid practiceActions">
                <button className="btnPrimary" disabled={!quoteLive || busy !== null || Boolean(pendingIntent)} onClick={() => review("open-long")}>Review practice buy</button>
                <button className="btnGhost" disabled={!quoteLive || !canSell || busy !== null || Boolean(pendingIntent)} onClick={() => review("close-long")}>Sell held units</button>
                <button className="btnGhost" disabled={!quoteLive || busy !== null || Boolean(pendingIntent)} onClick={() => review("open-short")}>Test a price drop</button>
                <button className="btnGhost" disabled={!quoteLive || !canCloseDrop || busy !== null || Boolean(pendingIntent)} onClick={() => review("close-short")}>Close drop test</button>
              </div>
              {exercise && BigInt(exercise.quantityRaw ?? "0") > 0n ? <p className="small muted">Open price-drop exercise: {rawUnits(exercise.quantityRaw)} {asset}. Separate from cash and holdings.</p> : null}
              <TradeDialog
                open={Boolean(ticketReview)}
                onClose={() => setTicketReview(null)}
                badge="Virtual practice · No wallet transaction"
                title={ticketReview?.action === "open-long" ? "Confirm virtual buy" : ticketReview?.action === "close-long" ? "Confirm virtual sell" : "Confirm virtual drop test"}
                footer={
                  <>
                    <button className="btnPrimary" disabled={!ticketLive || busy === "confirm"} onClick={confirm}>
                      {busy === "confirm" ? "Confirming…" : ticketReview?.action === "open-long" ? "Confirm virtual buy" : ticketReview?.action === "close-long" ? "Confirm virtual sell" : "Confirm virtual drop test"}
                    </button>
                    <button className="btnGhost" type="button" onClick={() => setTicketReview(null)}>Cancel</button>
                    {!ticketLive ? <button className="btnSmall" type="button" onClick={() => { setTicketReview(null); void loadQuote(); }}>Refresh quote</button> : null}
                  </>
                }
              >
                {ticketReview ? <>
                  <div className="factRows">
                    <div className="factRow"><span className="k">Asset &amp; quantity</span><span className="v">{ticketReview.ticket.quantity} {ticketReview.ticket.asset}</span></div>
                    <div className="factRow"><span className="k">Action</span><span className="v">{ticketReview.ticket.action}</span></div>
                    <div className="factRow"><span className="k">{ticketReview.ticket.quoteSide === "buy-cost" ? "Estimated virtual cost" : "Estimated virtual proceeds"}</span><span className="v num">{usdc(ticketReview.ticket.usdcRaw)}</span></div>
                    <div className="factRow"><span className="k">Pinned Base block</span><span className="v num">{ticketReview.ticket.blockNumber}</span></div>
                    <div className="factRow"><span className="k">Expires</span><span className="v">{timeUTC(ticketReview.ticket.expiresAt)}</span></div>
                  </div>
                  <p className="small muted">{ticketReview.disclosure}</p>
                  {!ticketLive ? <div className="unavailBox"><strong>{ticketMatchesRequest ? "Ticket expired." : "Ticket no longer matches the current selection."}</strong><p>Refresh the quote and review a new ticket. Nothing was submitted.</p></div> : null}
                </> : null}
              </TradeDialog>
              <button className="btnSmall" style={{ marginTop: 12 }} disabled={busy === "reset" || Boolean(pendingIntent)} onClick={reset}>Start new practice period</button>
            </>}
            {savedNotice ? <div className="receiptBox" role="status"><strong>{savedNotice}</strong> · <button type="button" className="btnInlineLink" onClick={goActivity}>View Activity ↗</button></div> : null}
            {notice ? <p className="noticeLine">{notice}</p> : null}
          </section>
        </aside>
      </div>
      <div className="mobileTradeDock" aria-label="Quick practice actions">
        {!started ? <button className="btnPrimary" disabled={busy === "start" || selected?.enabled === false} onClick={start}>{busy === "start" ? "Starting…" : selected?.enabled === false ? "Watch only" : "Start practice"}</button> : <>
          <button className="btnPrimary" disabled={!quoteLive || busy !== null || Boolean(pendingIntent)} onClick={() => review("open-long")}>Buy</button>
          <button className="btnGhost" disabled={!quoteLive || !canSell || busy !== null || Boolean(pendingIntent)} onClick={() => review("close-long")}>Sell</button>
        </>}
      </div>
      <section className="panel slimDisclosure">
        <details><summary>How the price-drop exercise works</summary><p className="support">{practice?.shortSimulationDisclosure ?? "Entry uses the real sell estimate and closing uses the real buy-back estimate. It is separate from portfolio cash and performance; financing, margin, liquidation and network costs are excluded."}</p></details>
      </section>
    </main>
  );
}

function TestnetPracticePanel({account}: {account: WalletState}) {
  const {wallet, connect, connecting, walletError, disconnect, nonUsAttested, setNonUsAttested} = account;
  const [status, setStatus] = useState<any>(null);
  const [signed, setSigned] = useState<any>(null);
  const [operation, setOperation] = useState<TestnetOperation | null>(null);
  const [reconciliation, setReconciliation] = useState<any>(null);
  const [manualHash, setManualHash] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const nowMs = useNowMs();

  const loadStatus = useCallback(async (address = wallet) => {
    if (!address) return;
    try { setStatus(await getJson(`/api/testnet/status?wallet=${encodeURIComponent(address)}`)); }
    catch (e) { setStatus({ configured: false, error: e instanceof Error ? e.message : "status unavailable" }); }
  }, [wallet]);
  useEffect(() => { if (wallet) void loadStatus(wallet); }, [wallet, loadStatus]);
  useEffect(() => {
    let alive = true;
    void testnetWalletLib().then((lib) => { if (alive) setOperation(lib.loadOperation()); });
    return () => { alive = false; };
  }, []);


  async function review(side: "buy" | "sell") {
    if (!wallet) return;
    const quantity = side === "buy" ? "0.01" : rawUnits(status?.wallet?.position?.quantityRaw);
    setBusy(`review-${side}`); setNotice(null); setSigned(null); setReconciliation(null);
    try {
      const r = await postJson("/api/testnet/quote", { wallet, side, quantity }, practiceHeaders());
      if (r?.quote?.wallet?.toLowerCase() !== wallet.toLowerCase()) throw new Error("signed quote wallet mismatch");
      setSigned(r);
      track("Testnet Quote Reviewed", { asset: "SPCXc" });
    } catch (e) { setNotice(e instanceof Error ? e.message : "Signed testnet quote unavailable"); }
    finally { setBusy(null); }
  }
  async function reconcile(op = operation) {
    if (!op || !wallet) return null;
    setBusy("recheck");
    try {
      if (!op.orderId) {
        const { recheckTestnetOperation } = await testnetWalletLib();
        const checked = await recheckTestnetOperation(op, manualHash || undefined);
        setOperation(checked);
        if (checked.status === "confirmed") { setNotice("Approval transaction confirmed independently. Refresh the signed review before continuing."); setManualHash(""); }
        else setNotice(checked.error ?? "Approval remains unresolved; do not resubmit.");
        await loadStatus();
        return null;
      }
      const r = await postJson("/api/testnet/reconcile", { wallet, orderId: op.orderId, txHash: op.hash ?? manualHash }, practiceHeaders());
      setReconciliation(r);
      if (r.confirmed && op.status !== "confirmed") {
        const next = { ...op, hash: (op.hash ?? manualHash) as `0x${string}` | undefined, status: "confirmed" as const, updatedAt: new Date().toISOString() };
        (await testnetWalletLib()).saveOperation(next); setOperation(next);
      }
      await loadStatus();
      return r;
    } catch (e) { setNotice(e instanceof Error ? e.message : "Recovery check unavailable"); return null; }
    finally { setBusy(null); }
  }
  async function runApproval(amountRaw: string, zero: boolean) {
    if (!wallet || !status?.contractAddress) return;
    setBusy(zero ? "approve-reset" : "approve-exact"); setNotice(null);
    const { approvalData, sendTestnetOperation } = await testnetWalletLib();
    const op = await sendTestnetOperation({
      key: `${zero ? "approve-zero" : "approve-exact"}-${signed?.quote?.orderId ?? `${status.contractAddress}-${amountRaw}`}`,
      kind: zero ? "approve-zero" : "approve-exact",
      label: zero ? "Reset stale test USDC approval" : "Approve exact test USDC cost",
      wallet: wallet as `0x${string}`,
      chainId: 84532,
      to: status.usdcAddress,
      data: approvalData(status.contractAddress, zero ? "0" : amountRaw),
    });
    setOperation(op);
    if (op.status === "confirmed") {
      setSigned(null);
      setNotice("Approval confirmed. For safety, the price review was invalidated; refresh the signed review before buying.");
      await loadStatus();
    } else if (op.status !== "rejected") setNotice(op.error ?? "Approval is unresolved. Use Recheck before any replacement.");
    setBusy(null);
  }
  async function sendOrder() {
    if (!wallet || !signed?.quote) return;
    if (Date.now() >= signed.quote.expiresAt * 1000) {
      setSigned(null);
      setNotice("The signed testnet quote expired before submission. Refresh and review a new one; nothing was sent.");
      return;
    }
    const side = Number(signed.quote.side);
    setBusy(side === 1 ? "buy" : "sell"); setNotice(null);
    const { practiceOrderData, sendTestnetOperation } = await testnetWalletLib();
    const op = await sendTestnetOperation({
      key: `${side === 1 ? "buy" : "sell"}-${signed.quote.orderId}`,
      kind: side === 1 ? "buy" : "sell",
      label: side === 1 ? "Open SPCXc testnet practice position" : "Close SPCXc testnet practice position",
      wallet: wallet as `0x${string}`,
      chainId: 84532,
      to: signed.contractAddress,
      data: practiceOrderData(signed),
      orderId: signed.quote.orderId,
      expectedUsdcRaw: signed.quote.usdcAmount,
    });
    setOperation(op);
    if (op.status === "confirmed") {
      const r = await reconcile(op);
      if (r?.confirmed) {
        (await testnetWalletLib()).clearOperation(); setOperation(null); setSigned(null);
        setNotice(side === 1 ? "Buy confirmed on Base Sepolia. Review a fresh sell quote when ready." : "Sell confirmed on Base Sepolia. Position is closed.");
      } else setNotice("Transaction mined, but independent event verification is incomplete. Use Recheck; do not resubmit.");
    } else if (op.status === "rejected") setNotice("Wallet rejected the request. No transaction was sent; review a fresh quote before trying again.");
    else setNotice(op.error ?? "Transaction outcome is unresolved. Use Recheck before any replacement.");
    await loadStatus();
    setBusy(null);
  }

  const unresolved = Boolean(operation && operation.status !== "confirmed" && operation.status !== "rejected");
  const signedLive = Boolean(signed && signed.quote.expiresAt * 1000 > nowMs);
  const signedSeconds = signed ? Math.max(0, Math.ceil((signed.quote.expiresAt * 1000 - nowMs) / 1000)) : 0;
  const positionQtyRaw = status?.wallet?.position?.quantityRaw ?? "0";
  const positionOpen = BigInt(positionQtyRaw) > 0n;
  const allowanceRaw = status?.wallet?.allowanceRaw ?? "0";
  const desiredRaw = signed?.quote?.usdcAmount ?? "0";
  const approvalExact = Boolean(signed?.quote?.side === 1 && allowanceRaw === desiredRaw);
  const approvalMismatch = Boolean(signed?.quote?.side === 1 && allowanceRaw !== desiredRaw && BigInt(allowanceRaw) !== 0n);
  const configured = Boolean(status?.configured);
  return (
    <section className="panel testnetPanel">
      <div className="badgeRow"><span className="badge">Test only</span><span className="badge sim">No real money</span></div>
      <h2>Base Sepolia · Test USDC</h2>
      <p className="support">This optional test uses Circle test USDC on Base Sepolia. The server signs only a reference price. Your wallet signs every transaction. Nothing here is a share, token claim or real-money order.</p>
      {walletError && <p role="status" className="noticeLine">{walletError}</p>}
      {!wallet ? <>
        <label className="attestCheck">
          <input type="checkbox" checked={nonUsAttested} onChange={(e) => setNonUsAttested(e.target.checked)} />
          <span>I confirm I am not a U.S. person and am not located in the U.S.</span>
        </label>
        <button className="btnPrimary" disabled={connecting || !nonUsAttested} onClick={connect}>{connecting ? "Connecting…" : "Connect test wallet"}</button>
      </> : <>
        <div className="factRows">
          <div className="factRow"><span className="k">Wallet</span><span className="v mono">{wallet.slice(0, 8)}…{wallet.slice(-6)}</span></div>
          <div className="actionRow"><button className="btnSmall" onClick={() => void loadStatus()}>Refresh balances</button><button className="btnSmall" onClick={disconnect}>Disconnect</button></div>
          <div className="factRow"><span className="k">Contract</span><span className="v">{configured ? <span className="mono">{status.contractAddress.slice(0, 8)}…{status.contractAddress.slice(-6)}</span> : !status ? "Checking…" : status.error ? "Unavailable" : "not deployed"}</span></div>
          <div className="factRow"><span className="k">Test USDC</span><span className="v num">{status?.wallet?.usdcBalanceRaw !== undefined ? usdc(status.wallet.usdcBalanceRaw) : "unknown"}</span></div>
          <div className="factRow"><span className="k">Test ETH</span><span className="v num">{status?.wallet?.ethWei !== undefined ? ethAmount(status.wallet.ethWei) : "unknown"}</span></div>
          <div className="factRow"><span className="k">Position</span><span className="v num">{rawUnits(positionQtyRaw)} SPCXc</span></div>
        </div>
        {!status ? <p role="status">Reading Base Sepolia…</p> : !configured ? <div className="unavailBox"><strong>{status.error ? "Status unavailable" : "Wallet connected · Trading pending"}</strong><p>{status?.message ?? status?.error ?? "The practice contract has not been deployed. No public write is available."}</p></div> : <>
          {operation && operation.status !== "confirmed" && operation.status !== "rejected" ? <div className="unavailBox"><strong>Transaction outcome unresolved.</strong><p>{operation.error ?? `${operation.label} is ${operation.status}.`} Unknown does not mean success or failure. Recheck the order id, receipt, allowance, balance and position before any replacement.</p>{!operation.hash ? <label className="small muted">Exact transaction hash from wallet activity<input value={manualHash} onChange={(e) => setManualHash(e.target.value.trim())} placeholder="0x…" spellCheck={false} /></label> : null}<div className="actionRow"><button className="btnSmall" disabled={busy === "recheck"} onClick={() => void reconcile()}>{busy === "recheck" ? "Rechecking…" : "Recheck once"}</button></div></div> : null}
          {operation?.status === "rejected" ? <div className="unavailBox"><strong>Wallet request rejected.</strong><p>No transaction was sent. Start again only with a fresh signed review.</p><div className="actionRow"><button className="btnSmall" onClick={() => void testnetWalletLib().then((lib) => { lib.clearOperation(); setOperation(null); })}>Clear rejected record</button></div></div> : null}
          {!signed ? <div className="actionGrid">
            <button className="btnPrimary" disabled={unresolved || positionOpen || busy !== null} onClick={() => void review("buy")}>{busy === "review-buy" ? "Preparing…" : "Review testnet buy"}</button>
            <button className="btnGhost" disabled={unresolved || !positionOpen || busy !== null} onClick={() => void review("sell")}>{busy === "review-sell" ? "Preparing…" : "Review full sell"}</button>
          </div> : null}
          <TradeDialog
            open={Boolean(signed)}
            onClose={() => setSigned(null)}
            badge="Base Sepolia · Test USDC wallet transaction"
            title={signed?.quote?.side === 1 ? "Confirm Base Sepolia buy" : "Confirm Base Sepolia full sell"}
            footer={signed ? <>
              {signed.quote.side === 1 && approvalMismatch ? <button className="btnGhost" disabled={!signedLive || unresolved || busy !== null} onClick={() => void runApproval("0", true)}>{busy === "approve-reset" ? "Resetting…" : "Reset stale approval"}</button> : null}
              {signed.quote.side === 1 && !approvalExact ? <button className="btnPrimary" disabled={!signedLive || unresolved || busy !== null || approvalMismatch} onClick={() => void runApproval(desiredRaw, false)}>{busy === "approve-exact" ? "Approving…" : `Approve exact ${usdc(desiredRaw)}`}</button> : null}
              <button className="btnPrimary" disabled={!signedLive || unresolved || busy !== null || (signed.quote.side === 1 && !approvalExact)} onClick={sendOrder}>{busy === "buy" || busy === "sell" ? "Waiting for wallet…" : signed.quote.side === 1 ? "Send buy on Base Sepolia" : "Send sell on Base Sepolia"}</button>
              <button className="btnGhost" type="button" onClick={() => setSigned(null)}>Cancel</button>
              {!signedLive ? <button className="btnSmall" type="button" onClick={() => void review(signed.quote.side === 1 ? "buy" : "sell")}>Refresh signed review</button> : null}
            </> : null}
          >
            {signed ? <>
              <div className="factRows">
                <div className="factRow"><span className="k">Quantity</span><span className="v">{signed.quantity} SPCXc</span></div>
                <div className="factRow"><span className="k">{signed.quote.side === 1 ? "Exact test USDC cost" : "Exact test USDC proceeds"}</span><span className="v num">{usdc(signed.quote.usdcAmount)}</span></div>
                <div className="factRow"><span className="k">Reference block</span><span className="v num">{signed.quote.referenceBlockNumber}</span></div>
                <div className="factRow"><span className="k">Expires</span><span className="v">{signedSeconds}s</span></div>
                <div className="factRow"><span className="k">Order id</span><span className="v mono">{signed.quote.orderId.slice(0, 12)}…</span></div>
              </div>
              <p className="small muted">{signed.disclosure}</p>
              {!signedLive ? <div className="unavailBox"><strong>Signed quote expired.</strong><p>Nothing was submitted. Refresh and review new signed terms.</p></div> : null}
            </> : null}
          </TradeDialog>
          {reconciliation?.event ? <div className="receiptBox"><strong>Confirmed independently.</strong><p>Order {reconciliation.orderId.slice(0, 12)}… matched the exact TradeExecuted event and test USDC transfer.</p><a href={reconciliation.event.explorer} target="_blank" rel="noreferrer">View Base Sepolia receipt</a></div> : null}
        </>}
      </>}
      {notice ? <p className="noticeLine">{notice}</p> : null}
    </section>
  );
}

function Activity() {
  const [practice, setPractice] = useState<any>(null);
  const [research, setResearch] = useState<any>(null);
  const [swap, setSwap] = useState<any>(null);
  const [proof, setProof] = useState<any>(null);
  const [proofBusy, setProofBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    const ctrl = new AbortController();
    (async () => {
      const [p, r, s] = await Promise.allSettled([
        getJson("/api/practice", ctrl.signal, practiceHeaders()),
        getJson("/api/research/spcxc", ctrl.signal),
        getJson("/api/market/spcxc/public-swap", ctrl.signal),
      ]);
      if (!alive) return;
      if (p.status === "fulfilled") setPractice(p.value);
      if (r.status === "fulfilled") setResearch(r.value);
      if (s.status === "fulfilled") setSwap(s.value);
      if (p.status === "rejected" && r.status === "rejected") setError("Activity unavailable");
    })();
    return () => { alive = false; ctrl.abort(); };
  }, []);
  async function prepareProof() {
    setProofBusy(true);
    try {
      const r = await postJson("/api/proof/prepare", { amount: "1" });
      setProof(r);
      const blob = new Blob([r.canonicalJson], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = r.downloadFilename ?? "holdshort-research-proof.json";
      a.click();
      URL.revokeObjectURL(a.href);
      track("Research Proof Prepared", { asset: "SPCXc" });
    } catch (e) { setProof({ error: e instanceof Error ? e.message : "Proof preparation failed" }); }
    finally { setProofBusy(false); }
  }
  const decisions = practice?.period?.decisions ?? [];
  const ledger = practice?.period?.ledger ?? [];
  const calls = research?.validCalls ?? [];
  return (
    <main>
      <section className="intelCard">
        <div className="kicker">Activity · honest record</div>
        <h1 className="headline">What if I had done nothing?</h1>
        <p className="support">Each portfolio decision compares actual virtual cash and holdings with keeping the exact pre-decision portfolio at the same evaluation block. Missing data is pending or unavailable, never zero.</p>
      </section>
      <div className="gridDesk" style={{ marginTop: 16 }}>
        <section className="panel">
          <h2>Decision comparisons</h2>
          {!practice?.started ? <div className="unavailBox">Practice has not started in this browser.</div> : decisions.length ? <div className="feedList">
            {decisions.map((d: any) => <div className="feedItem" key={d.id}>
              <div className="fHead"><span className="fIcon"><IconClock /></span><span className="fTitle">{d.trigger} · {d.status}</span><span className="fTime">{timeUTC(d.startedAt)}</span></div>
              {d.evaluation ? <div className="fBody">
                <span className={moneyClass(d.evaluation.differenceRaw)}>{usdc(d.evaluation.differenceRaw)}</span> versus doing nothing at block <span className="mono">{d.evaluation.blockNumber}</span>.<br />
                Actual {usdc(d.evaluation.actualValueRaw)} · unchanged {usdc(d.evaluation.baselineValueRaw)}
              </div> : <div className="fBody">Pending until the next portfolio decision or {timeUTC(d.horizonAt)}, whichever is first.</div>}
              <details><summary>Method</summary><p className="small muted">{d.note} {d.evaluation?.reason ?? ""}</p></details>
            </div>)}
          </div> : <div className="unavailBox">No portfolio decisions yet. Your first practice buy or sale will start the comparison.</div>}
        </section>
        <section className="panel">
          <h2>My practice trades</h2>
          {ledger.length ? <div className="feedList">{ledger.filter((l: any) => ["open-long", "close-long", "open-short", "close-short"].includes(l.type)).slice(0, 20).map((l: any) => <div className="feedItem" key={l.id}>
            <div className="fHead"><span className="fTitle">{l.type} · {l.quantity} {l.asset}</span><span className="fTime">{timeUTC(l.at)}</span></div>
            <div className="fBody">{l.type.includes("short") ? `Exercise reference ${usdc(l.usdcRaw)} · exercise P&L ${usdc(l.exercisePnlRaw)}` : `Estimate ${usdc(l.usdcRaw)} · cash after ${usdc(l.cashAfterRaw)}`}<br /><span className="small muted">pinned block {l.blockNumber} · no blockchain receipt</span></div>
          </div>)}</div> : <div className="unavailBox">No practice orders yet.</div>}
        </section>
      </div>
      <div className="gridDesk" style={{ marginTop: 16 }}>
        <section className="panel">
          <h2>Research calls</h2>
          <p className="small muted">Denominator {research?.outcomeDenominator ?? 0}: pending {research?.outcomeCounts?.pending ?? 0}, hit {research?.outcomeCounts?.hit ?? 0}, miss {research?.outcomeCounts?.miss ?? 0}, flat {research?.outcomeCounts?.flat ?? 0}, unavailable {research?.outcomeCounts?.unavailable ?? 0}. Invalid legacy scores: {research?.invalidLegacyCallCount ?? 0}.</p>
          {calls.length ? <div className="feedList">{calls.slice(0, 20).map((c: any) => <div className="feedItem" key={c.callId}>
            <div className="fHead"><Chip tone={c.status === "hit" ? "ok" : c.status === "miss" ? "bad" : c.status === "pending" ? "info" : "neutral"}>{c.status}</Chip><span className="fTitle">{c.direction} · issued {timeUTC(c.issuedAt)}</span></div>
            <div className="fBody">Issuance {usdc(c.issuanceSell1UsdcRaw)} at block {c.issuanceBlock}. Horizon {timeUTC(c.horizonAt)}. {c.evaluation?.reason ?? "Pending evaluation."}</div>
          </div>)}</div> : <div className="unavailBox">No qualifying research calls yet. No accuracy claim is made.</div>}
        </section>
        <section className="panel">
          <h2>Independent public market activity</h2>
          {swap ? <div className="feedItem">
            <div className="fHead"><span className="fTitle">Third-party SPCXc swap · independent of Hold Short</span><span className="fTime">{timeUTC(swap.utc)}</span></div>
            <div className="fBody">{swap.spcxcIn} SPCXc in / {swap.usdcOut} USDC out at block {swap.blockNumber}. <a href={swap.explorer} target="_blank" rel="noreferrer">View public transaction</a><br /><span className="small muted">{swap.warning}</span></div>
          </div> : <div className="unavailBox">Historical independent swap verification unavailable.</div>}
          <p className="small muted" style={{ marginTop: 12 }}>Practice activity, internal tests and this third-party swap are never counted as onchain usage or traction.</p>
        </section>
      </div>
      <section className="panel" style={{ marginTop: 16 }}>
        <h2>Research proof</h2>
        <p className="support">Download a canonical public research snapshot and check its exact UTF-8 digest locally. The optional EAS call is simulation-only: no signature, transaction or public timestamp exists.</p>
        <div className="actionRow"><button className="btnGhost" disabled={proofBusy} onClick={() => void prepareProof()}>{proofBusy ? "Preparing…" : "Download proof digest"}</button></div>
        {proof ? <div className="proofStep" style={{ marginTop: 12 }}>
          <div className="pTitle">Digest status <span className="badge">{proof.simulation?.status ?? "unavailable"}</span></div>
          <div className="hashLine"><code>{proof.digest ?? proof.error}</code></div>
          <p className="small muted">{proof.simulation?.note ?? proof.nextStep ?? ""}</p>
        </div> : null}
      </section>
      {error ? <p className="noticeLine">{error}</p> : null}
    </main>
  );
}
