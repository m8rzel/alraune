// Fortschritt beim Abgleich vieler Datensätze (Senden und Holen in Stapeln, Server und „Nur Speicher“). Die Oberfläche
// erfährt davon erst ab einer Schwelle (viele Einträge oder ein Durchgang dauert länger), gedrosselt auf höchstens
// vier Meldungen je Sekunde – ein kleiner Abgleich erzeugt gar kein Ereignis.
import type { SyncProgress } from '@shared/api/sync'

export interface ProgressOptions {
  /** ab so vielen Einträgen sichtbar (gesamt bzw. bisher, wenn die Gesamtzahl unbekannt ist) */
  minEntries: number
  /** … oder wenn ein Durchgang so lange läuft (ms) */
  minMs: number
  /** höchstens eine Meldung je Abstand (ms) */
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
  /** Wartezeit bis zur Zeitschwelle (dann sichtbar, auch ohne weiteren Schritt) */
  wake: unknown
}

export const PROGRESS_DEFAULTS: ProgressOptions = {
  minEntries: 200,
  minMs: 2000,
  intervalMs: 250,
  now: () => Date.now(),
  setTimer: (fn, ms) => {
    const t = setTimeout(fn, ms)
    // Ein offener Fortschritts-Zeitgeber hält den Prozess nicht am Leben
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
  /** zuletzt gemeldet: sichtbare Läufe vorhanden? (nichts → nichts wird nicht erneut gemeldet) */
  private shown = false

  constructor(
    private emit: (items: SyncProgress[]) => void,
    opt: Partial<ProgressOptions> = {}
  ) {
    this.opt = { ...PROGRESS_DEFAULTS, ...opt }
  }

  /** Lauf beginnen (gleicher Schlüssel: ersetzt); total null: Gesamtzahl noch unbekannt */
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

  /** n Einträge erledigt */
  step(key: string, n = 1): void {
    const r = this.runs.get(key)
    if (!r || n <= 0) return
    r.done = r.total === null ? r.done + n : Math.min(r.total, r.done + n)
    this.poke()
  }

  /** Gesamtzahl nachtragen oder erhöhen (z. B. Yjs-Änderungen nach den Datensätzen) */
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

  /** Projekt erst unterwegs bekannt (Holen über alle Projekte, die bisher alle zu einem gehörten) */
  setProject(key: string, projectId: string | null): void {
    const r = this.runs.get(key)
    if (!r || r.projectId === projectId) return
    r.projectId = projectId
    this.poke()
  }

  end(key: string): void {
    if (this.drop(key)) this.poke()
  }

  /** Sichtbare Läufe (über der Schwelle) */
  list(): SyncProgress[] {
    const now = this.opt.now()
    const out: SyncProgress[] = []
    for (const [key, r] of this.runs) {
      if ((r.total ?? r.done) <= this.opt.minEntries && now - r.startedAt < this.opt.minMs) continue
      out.push({ key, projectId: r.projectId, direction: r.direction, done: r.done, total: r.total })
    }
    return out
  }

  /** Alle Läufe beenden (Abmelden, Fehler mitten im Durchgang) */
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

  /** Melden, gedrosselt: sofort, wenn der letzte Abstand um ist, sonst einmal am Ende des Abstands */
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
