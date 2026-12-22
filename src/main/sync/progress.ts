// Progress when syncing many records (sending and fetching in batches, server and "Storage only"). The UI
// only learns about it above a threshold (many entries or a pass takes longer), throttled to at most
// four notifications per second – a small sync produces no event at all.
import type { SyncProgress } from '@shared/api/sync'

export interface ProgressOptions {
  /** visible from this many entries on (total, or so far if the total is unknown) */
  minEntries: number
  /** … or when a pass runs this long (ms) */
  minMs: number
  /** at most one notification per interval (ms) */
  intervalMs: number
  now: () => number
  setTimer: (fn: () => void, ms: number) => unknown
  clearTimer: (t: unknown) => void
}

interface Run {
  projectId: string | null
  direction: 'up' | 'down'
  done: number
  total: number | null
  startedAt: number
  /** Wait time until the time threshold (then visible, even without a further step) */
  wake: unknown
}

export const PROGRESS_DEFAULTS: ProgressOptions = {
  minEntries: 200,
  minMs: 2000,
  intervalMs: 250,
  now: () => Date.now(),
  setTimer: (fn, ms) => {
    const t = setTimeout(fn, ms)
    // An open progress timer does not keep the process alive
    ;(t as { unref?: () => void }).unref?.()
    return t
  },
  clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>)
}

export class SyncProgressTracker {
  private runs = new Map<string, Run>()
  private opt: ProgressOptions
  private lastEmit = Number.NEGATIVE_INFINITY
  private timer: unknown = null
  /** last reported: visible runs present? (nothing → nothing is not reported again) */
  private shown = false

  constructor(
    private emit: (items: SyncProgress[]) => void,
    opt: Partial<ProgressOptions> = {}
  ) {
    this.opt = { ...PROGRESS_DEFAULTS, ...opt }
  }

  /** Begin a run (same key: replaces); total null: total still unknown */
  begin(key: string, projectId: string | null, direction: 'up' | 'down', total: number | null): void {
    this.drop(key)
    const run: Run = { projectId, direction, done: 0, total, startedAt: this.opt.now(), wake: null }
    run.wake = this.opt.setTimer(() => {
      run.wake = null
      if (this.runs.get(key) === run) this.poke()
    }, this.opt.minMs)
    this.runs.set(key, run)
    this.poke()
  }

  /** n entries done */
  step(key: string, n = 1): void {
    const r = this.runs.get(key)
    if (!r || n <= 0) return
    r.done = r.total === null ? r.done + n : Math.min(r.total, r.done + n)
    this.poke()
  }

  /** Add or increase the total (e.g. Yjs changes after the records) */
  setTotal(key: string, total: number | null): void {
    const r = this.runs.get(key)
    if (!r) return
    r.total = total === null ? null : Math.max(total, r.done)
    this.poke()
  }

  grow(key: string, n: number): void {
    const r = this.runs.get(key)
    if (!r || n <= 0) return
    if (r.total !== null) r.total += n
    this.poke()
  }

  /** Project only known along the way (fetching across all projects that so far all belonged to one) */
  setProject(key: string, projectId: string | null): void {
    const r = this.runs.get(key)
    if (!r || r.projectId === projectId) return
    r.projectId = projectId
    this.poke()
  }

  end(key: string): void {
    if (this.drop(key)) this.poke()
  }

  /** Visible runs (above the threshold) */
  list(): SyncProgress[] {
    const now = this.opt.now()
    const out: SyncProgress[] = []
    for (const [key, r] of this.runs) {
      if ((r.total ?? r.done) <= this.opt.minEntries && now - r.startedAt < this.opt.minMs) continue
      out.push({ key, projectId: r.projectId, direction: r.direction, done: r.done, total: r.total })
    }
    return out
  }

  /** End all runs (sign out, error in the middle of a pass) */
  clear(): void {
    for (const key of [...this.runs.keys()]) this.drop(key)
    this.poke()
  }

  private drop(key: string): boolean {
    const r = this.runs.get(key)
    if (!r) return false
    if (r.wake !== null) this.opt.clearTimer(r.wake)
    this.runs.delete(key)
    return true
  }

  /** Report, throttled: immediately if the last interval is over, otherwise once at the end of the interval */
  private poke(): void {
    if (this.timer !== null) return
    const wait = this.lastEmit + this.opt.intervalMs - this.opt.now()
    if (wait <= 0) {
      this.flush()
      return
    }
    this.timer = this.opt.setTimer(() => {
      this.timer = null
      this.flush()
    }, wait)
  }

  private flush(): void {
    const items = this.list()
    if (!items.length && !this.shown) return
    this.shown = items.length > 0
    this.lastEmit = this.opt.now()
    this.emit(items)
  }
}
