/**
 * Shared snapshot cache with single-flight coalescing.
 * 100 simultaneous readers of the same airport must cause ONE upstream fetch
 * per distinct query per freshness window — in-flight promises are shared,
 * then the resolved value is cached until its TTL expires.
 */
export interface CacheStats {
  hits: number;
  misses: number;
  coalesced: number;
  upstreamCalls: Record<string, number>;
}

export class SnapshotCache {
  private values = new Map<string, { at: number; expiresAt: number; value: unknown }>();
  private accessCount = 0;
  private inflight = new Map<string, Promise<unknown>>();
  stats: CacheStats = { hits: 0, misses: 0, coalesced: 0, upstreamCalls: {} };

  async get<T>(key: string, ttlMs: number, provider: string, fetcher: () => Promise<T>): Promise<T> {
    const now = Date.now();
    const hit = this.values.get(key);
    this.evictExpired(now);
    if (hit && now < hit.expiresAt) {
      this.stats.hits++;
      return hit.value as T;
    }
    if (hit) this.values.delete(key);
    const pending = this.inflight.get(key);
    if (pending) {
      this.stats.coalesced++;
      return pending as Promise<T>;
    }
    this.stats.misses++;
    this.stats.upstreamCalls[provider] = (this.stats.upstreamCalls[provider] ?? 0) + 1;
    const promise = fetcher()
      .then((value) => {
        this.values.set(key, { at: Date.now(), expiresAt: Date.now() + ttlMs, value });
        this.evictOverflow();
        return value;
      })
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, promise);
    return promise;
  }

  delete(key: string) {
    this.values.delete(key);
  }

  private evictExpired(now = Date.now()) {
    this.accessCount++;
    if (this.accessCount % 20 !== 0) return;
    for (const [key, row] of this.values) if (now >= row.expiresAt) this.values.delete(key);
  }

  private evictOverflow() {
    if (this.values.size <= 500) return;
    const rows = [...this.values.entries()].sort((a, b) => a[1].at - b[1].at);
    for (const [key] of rows.slice(0, this.values.size - 500)) this.values.delete(key);
  }

  clear() {
    this.values.clear();
    this.inflight.clear();
  }
}

export const cache = new SnapshotCache();
