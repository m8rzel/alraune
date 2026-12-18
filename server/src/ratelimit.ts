// Einfache Rate-Limits im Speicher (festes Zeitfenster je Schlüssel). Reicht für einen Prozess;
// mehrere Instanzen bräuchten einen gemeinsamen Zähler.
export class RateLimiter {
  private readonly buckets = new Map<string, { count: number; reset: number }>()
  constructor(
    private readonly enabled: boolean,
    private readonly now: () => number = Date.now,
  ) {}

  /** true = erlaubt */
  hit(key: string, max: number, windowMs: number): boolean {
    if (!this.enabled) return true
    const t = this.now()
    const b = this.buckets.get(key)
    if (!b || b.reset <= t) {
      this.buckets.set(key, { count: 1, reset: t + windowMs })
      return true
    }
    b.count++
    return b.count <= max
  }

  /** true = Grenze schon erreicht (zählt nicht mit) */
  blocked(key: string, max: number): boolean {
    if (!this.enabled) return false
    const b = this.buckets.get(key)
    return !!b && b.reset > this.now() && b.count >= max
  }

  sweep(): void {
    const t = this.now()
    for (const [k, b] of this.buckets) if (b.reset <= t) this.buckets.delete(k)
  }
}
