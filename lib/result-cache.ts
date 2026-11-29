/**
 * Small in-memory TTL + LRU cache for identify responses, so repeat shares of
 * the same TikTok don't spend trace.moe quota or Claude credit again.
 * Lost on restart / Render spin-down — that's fine for a cache.
 */
export class TtlCache<V> {
  private store = new Map<string, { value: V; expiresAt: number }>();

  constructor(
    private readonly maxEntries: number,
    private readonly ttlMs: number,
    private readonly now: () => number = Date.now
  ) {}

  get(key: string): V | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= this.now()) {
      this.store.delete(key);
      return undefined;
    }
    // refresh LRU position
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  set(key: string, value: V): void {
    this.store.delete(key);
    this.store.set(key, { value, expiresAt: this.now() + this.ttlMs });
    while (this.store.size > this.maxEntries) {
      const oldest = this.store.keys().next().value;
      if (oldest === undefined) break;
      this.store.delete(oldest);
    }
  }

  get size(): number {
    return this.store.size;
  }

  clear(): void {
    this.store.clear();
  }
}

/** Cache key: normalized URL (no query/hash, lowercase host) + sorted exclusions. */
export function identifyCacheKey(url: string, excludeMalIds: number[]): string {
  let normalized = url.trim();
  try {
    const u = new URL(normalized);
    normalized = `${u.hostname.toLowerCase()}${u.pathname.replace(/\/+$/, "")}`;
  } catch {
    /* keep raw */
  }
  const ex = [...new Set(excludeMalIds)].sort((a, b) => a - b).join(",");
  return `${normalized}|${ex}`;
}
