/** A loader with its answers shared for `ttlMs`, per key; `clear()` drops them all. */
export interface Cached<K, V> {
  (key: K): Promise<V>
  clear(): void
}

/**
 * Share one answer per key for a few milliseconds instead of asking the
 * database per visitor: every open wall polls the same endpoints. A failed
 * load is forgotten at once, so the next call tries again.
 */
export function cached<K = void, V = unknown>(ttlMs: number, load: (key: K) => Promise<V>): Cached<K, V> {
  const hits = new Map<K, { at: number; value: Promise<V> }>()
  const get = (key: K): Promise<V> => {
    const now = Date.now()
    let hit = hits.get(key)
    if (!hit || now - hit.at > ttlMs) {
      const fresh = { at: now, value: load(key) }
      hits.set(key, fresh)
      fresh.value.catch(() => { if (hits.get(key) === fresh) hits.delete(key) })
      hit = fresh
    }
    return hit.value
  }
  return Object.assign(get, { clear: () => hits.clear() })
}
