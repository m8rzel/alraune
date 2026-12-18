// Einfache Rate-Limits im Speicher (festes Zeitfenster je Schlüssel). Reicht für einen Prozess;
// mehrere Instanzen bräuchten einen gemeinsamen Zähler.
export class RateLimiter {
  private readonly buckets = new Map<string, { count: number; reset: number }>()
  constructor(
    private readonly enabled: boolean,
    private readonly now: () => number = Date.now,
    /** Obergrenze der Schlüssel im Speicher: wer massenhaft neue Schlüssel erzeugt (z. B. erfundene Adressen), soll den
     *  Prozess nicht volllaufen lassen. Darüber fliegen erst abgelaufene, dann die ältesten Einträge. */
    private readonly maxKeys = 200_000,
  ) {}

  get size(): number {
    return this.buckets.size
  }

  /** true = erlaubt */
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

  /** true = Grenze schon erreicht (zählt nicht mit) */
  blocked(key: string, max: number): boolean {
    if (!this.enabled) return false
    const b = this.buckets.get(key)
    return !!b && b.reset > this.now() && b.count >= max
  }

  private evict(): void {
    this.sweep()
    // Map behält die Einfügereihenfolge: vorn stehen die ältesten Schlüssel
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
