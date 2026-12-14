export interface RateLimitResult {
  allowed: boolean
  retryAfterSeconds: number
}

export function createSlidingWindowRateLimiter(options: {
  maxRequests: number
  windowMs: number
  maxEntries?: number
}) {
  const hits = new Map<string, number[]>()
  const maxEntries = options.maxEntries ?? 10_000

  return {
    check(key: string, now = Date.now()): RateLimitResult {
      const cutoff = now - options.windowMs
      const list = (hits.get(key) ?? []).filter(ts => ts > cutoff)

      if (list.length >= options.maxRequests) {
        const oldest = list[0]!
        const retryAfterSeconds = Math.max(1, Math.ceil((oldest + options.windowMs - now) / 1000))
        hits.set(key, list)
        return { allowed: false, retryAfterSeconds }
      }

      list.push(now)
      hits.set(key, list)

      if (hits.size > maxEntries) {
        const targetSize = Math.floor(maxEntries * 0.8)
        for (const [entryKey, timestamps] of hits) {
          const valid = timestamps.filter(ts => ts > cutoff)
          if (valid.length === 0)
            hits.delete(entryKey)
          else
            hits.set(entryKey, valid)
          if (hits.size <= targetSize)
            break
        }
        if (hits.size > maxEntries) {
          for (const entryKey of hits.keys()) {
            hits.delete(entryKey)
            if (hits.size <= targetSize)
              break
          }
        }
      }

      return { allowed: true, retryAfterSeconds: 0 }
    },
  }
}

export type SlidingWindowRateLimiter = ReturnType<typeof createSlidingWindowRateLimiter>
