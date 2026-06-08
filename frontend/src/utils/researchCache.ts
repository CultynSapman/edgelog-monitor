/**
 * Module-level FIFO + TTL cache for research candle requests.
 *
 * Rules:
 *   - Entries expire after 12 hours (TTL_MS).
 *   - On every write, expired entries are swept first.
 *   - If the cache is still at maxSize after the sweep, the new entry is NOT
 *     stored — the caller falls back to a live API call.
 *   - Map preserves insertion order, so iteration gives oldest-first (FIFO).
 */

const TTL_MS = 12 * 60 * 60 * 1000  // 12 hours

interface Entry {
  data: unknown
  insertedAt: number
}

// Singleton — shared across all component instances for the page's lifetime.
const store = new Map<string, Entry>()

/** Build a deterministic cache key from the four query params. */
export function buildCacheKey(
  symbol: string,
  frequency: string,
  from: string,
  to: string,
): string {
  return `${symbol}|${frequency}|${from}|${to}`
}

/** Return cached data if present and not expired, otherwise null. */
export function cacheGet(key: string): unknown | null {
  const entry = store.get(key)
  if (!entry) return null
  if (Date.now() - entry.insertedAt > TTL_MS) {
    store.delete(key)
    return null
  }
  return entry.data
}

/**
 * Store a result.  If the cache would exceed maxSize after expiry sweep,
 * the entry is silently dropped (caller uses the result as-is from the API).
 */
export function cacheSet(key: string, data: unknown, maxSize: number): void {
  if (maxSize <= 0) return   // cache disabled

  // 1. Sweep expired entries (oldest first — Map preserves insertion order).
  const now = Date.now()
  for (const [k, v] of store) {
    if (now - v.insertedAt > TTL_MS) store.delete(k)
  }

  // 2. If an entry for this key already exists, remove it so it gets re-inserted
  //    as the newest entry (avoids inflating the count).
  store.delete(key)

  // 3. If still at capacity, don't cache — fall back silently.
  if (store.size >= maxSize) return

  store.set(key, { data, insertedAt: now })
}

/** Number of live (non-expired) entries currently in the cache. */
export function getCacheCount(): number {
  const now = Date.now()
  let live = 0
  for (const v of store.values()) {
    if (now - v.insertedAt <= TTL_MS) live++
  }
  return live
}

/** Wipe the entire cache (e.g. from the settings page). */
export function clearCache(): void {
  store.clear()
}
