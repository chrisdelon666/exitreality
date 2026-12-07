// Tiny in-memory TTL cache for Route Handlers. Keeps us inside the
// CoinGecko Onchain API budget and Jupiter (keyless 0.5 RPS / keyed free
// 1 RPS) budget. 60s TTL matches the "fresh enough for a dashboard" bar.
//
// Correctness rule: only complete, healthy results are cached. Transient
// failures and partial coverage are never stored as if they were healthy;
// this also prevents a 429/5xx from poisoning a previously successful key.

export const CACHE_TTL_MS = 60_000;

interface Entry {
  at: number;
  data: unknown;
}

const store = new Map<string, Entry>();

export function cacheGet<T>(key: string): { hit: true; data: T } | { hit: false } {
  const e = store.get(key);
  if (!e) return { hit: false };
  if (Date.now() - e.at > CACHE_TTL_MS) {
    store.delete(key);
    return { hit: false };
  }
  return { hit: true, data: e.data as T };
}

/**
 * Cache a successful result. Returns false (and stores nothing) for empty,
 * nullish, explicit-partial, or error-shaped payloads.
 */
export function cacheSet(
  key: string,
  data: unknown,
  opts: { complete?: boolean } = {}
): boolean {
  if (data == null) return false;
  if (opts.complete === false) return false;
  if (typeof data === "object" && !Array.isArray(data)) {
    const obj = data as Record<string, unknown>;
    if (obj.error) return false;
    if (obj.complete === false) return false;
    if (obj.partial === true) return false;
  }
  store.set(key, { at: Date.now(), data });
  if (store.size > 200) {
    const keys = [...store.keys()].slice(0, store.size - 200);
    for (const k of keys) store.delete(k);
  }
  return true;
}

export function cacheDelete(key: string): void {
  store.delete(key);
}

/** Test-only: clear the process-local cache. */
export function cacheClear(): void {
  store.clear();
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
