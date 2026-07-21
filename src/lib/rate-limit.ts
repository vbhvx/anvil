import { DomainError } from './errors'

/** In-process sliding window (weighted previous window). Approximate by design; a shared store would replace it in production. */
const buckets = new Map<string, { count: number; start: number; prev: number }>()

export function rateLimit(scope: string, id: string, limit: number, windowSeconds: number, now = Date.now()) {
  const key = `${scope}:${id}`
  const win = windowSeconds * 1000
  let b = buckets.get(key)
  if (!b) { b = { count: 0, start: now, prev: 0 }; buckets.set(key, b) }
  if (now - b.start >= win) {
    b.prev = now - b.start >= 2 * win ? 0 : b.count
    b.count = 0
    b.start = now - ((now - b.start) % win)
  }
  b.count++
  const elapsed = (now - b.start) / win
  const weighted = b.count + b.prev * (1 - elapsed)
  if (buckets.size > 50_000) for (const [k, v] of buckets) if (now - v.start > 2 * win) buckets.delete(k)
  return { allowed: weighted <= limit, remaining: Math.max(0, Math.floor(limit - weighted)), resetSeconds: Math.max(1, Math.ceil(windowSeconds * (1 - elapsed))) }
}

export function enforceRateLimit(scope: string, id: string, limit: number, windowSeconds: number) {
  const r = rateLimit(scope, id, limit, windowSeconds)
  if (!r.allowed) throw new DomainError('RATE_LIMITED', 'Too many requests. Try again shortly.', { retry_after: r.resetSeconds })
  return r
}

export function _resetRateLimits() { buckets.clear() }
