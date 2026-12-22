// Simple in-memory rate limits (fixed time window per key). Enough for one process;
// multiple instances would need a shared counter.
export class RateLimiter {
  private readonly buckets = new Map<string, { count: number; reset: number }>()
  constructor(
    private readonly enabled: boolean,
    private readonly now: () => number = Date.now,
    /** Upper bound of keys in memory: whoever creates new keys en masse (e.g. made-up addresses) should not be able to
     *  fill up the process. Beyond it, expired entries are evicted first, then the oldest. */
    private readonly maxKeys = 200_000,
  ) {}

  get size(): number {
    return this.buckets.size
  }

  /** true = allowed */
  hit(key: string, max: number, windowMs: number): boolean {
    if (!this.enabled) return true
    const t = this.now()
    const b = this.buckets.get(key)
    if (!b || b.reset <= t) {
      if (!b && this.buckets.size >= this.maxKeys) this.evict()
      this.buckets.set(key, { count: 1, reset: t + windowMs })
      return true
    }
    b.count++
    return b.count <= max
  }

  /** true = limit already reached (does not count) */
  blocked(key: string, max: number): boolean {
    if (!this.enabled) return false
    const b = this.buckets.get(key)
    return !!b && b.reset > this.now() && b.count >= max
  }

  private evict(): void {
    this.sweep()
    // Map keeps insertion order: the oldest keys are at the front
    const over = this.buckets.size - this.maxKeys + 1
    if (over <= 0) return
    let n = 0
    for (const k of this.buckets.keys()) {
      if (n++ >= Math.max(over, Math.ceil(this.maxKeys / 10))) break
      this.buckets.delete(k)
    }
  }

  sweep(): void {
    const t = this.now()
    for (const [k, b] of this.buckets) if (b.reset <= t) this.buckets.delete(k)
  }
}
