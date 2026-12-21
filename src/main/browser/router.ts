// Verteilt die Browser-Werkzeuge auf den eingestellten Treiber (eingebaut, Chrome mit eigenem Profil, Chrome des
// Nutzers). Ohne Electron, testbar mit Ersatz-Treibern. service.ts sieht nur diesen einen BrowserDriver.
//
// Regeln:
// - Je Fensterschlüssel entscheidet browser_open, welcher Treiber gilt (Einstellung, bei „Netzwerk: ablehnen“ immer
//   eingebaut). Liegt der Schlüssel noch in einem anderen Treiber, wird das alte Fenster dort geschlossen.
// - Wechselt ein Projekt auf „ablehnen“, während ein Chrome-Tab offen ist, wird der Tab beim nächsten Zugriff (und per
//   enforceNetwork) geschlossen.
// - Wechselt die Einstellung, werden alle offenen Fenster und Tabs geschlossen (switchEngine).
import { effectiveBrowserEngine, type BrowserEngine } from '@shared/browser-engine'
import type { BrowserDriver, CaptureResult, PageState, WindowOptions } from './driver'

export interface ShutdownableDriver extends BrowserDriver {
  shutdown?(): Promise<void>
}

interface Owned {
  engine: BrowserEngine
  opts: WindowOptions
  /** Zähler gegen verspätete onClosed eines schon ersetzten Fensters. */
  gen: number
}

const deniedOf = (opts: WindowOptions): boolean => {
  try {
    return !!opts.isNetworkDenied?.()
  } catch {
    return true
  }
}

export class RoutingBrowserDriver implements BrowserDriver {
  private owned = new Map<string, Owned>()
  private gen = 0
  private created = new Map<BrowserEngine, ShutdownableDriver>()

  constructor(
    private factories: Record<BrowserEngine, () => ShutdownableDriver>,
    private setting: () => BrowserEngine
  ) {}

  private driver(engine: BrowserEngine): ShutdownableDriver {
    let d = this.created.get(engine)
    if (!d) this.created.set(engine, (d = this.factories[engine]()))
    return d
  }

  /** Eintrag des Schlüssels; ein Chrome-Tab eines inzwischen „ablehnen“-Projekts wird dabei geschlossen. */
  private current(key: string): { o: Owned; d: ShutdownableDriver } | null {
    const o = this.owned.get(key)
    if (!o) return null
    if (o.engine !== 'builtin' && deniedOf(o.opts)) {
      this.closeOwned(key, o)
      return null
    }
    return { o, d: this.driver(o.engine) }
  }

  private closeOwned(key: string, o: Owned): void {
    this.owned.delete(key)
    try {
      this.driver(o.engine).close(key)
    } finally {
      o.opts.onClosed()
    }
  }

  private need(key: string): ShutdownableDriver {
    const c = this.current(key)
    if (!c) throw new Error('Kein Browser-Fenster offen. Zuerst browser_open aufrufen.')
    return c.d
  }

  /** Welcher Treiber gilt für ein neues open() mit diesen Optionen? */
  engineFor(opts: WindowOptions): BrowserEngine {
    return effectiveBrowserEngine(this.setting(), deniedOf(opts))
  }

  /** Treiber, in dem der Schlüssel gerade offen ist (für Tests und Anzeige). */
  engineOf(key: string): BrowserEngine | null {
    return this.owned.get(key)?.engine ?? null
  }

  async open(opts: WindowOptions, url: string, timeoutMs: number): Promise<PageState> {
    const engine = this.engineFor(opts)
    const prev = this.owned.get(opts.key)
    if (prev && prev.engine !== engine) {
      // altes Fenster im anderen Treiber zu, ohne die Sitzung (Einmal-Erlaubnisse) des neuen Öffnens zu beenden
      this.owned.delete(opts.key)
      this.driver(prev.engine).close(opts.key)
    }
    const gen = ++this.gen
    const entry: Owned = { engine, opts, gen }
    this.owned.set(opts.key, entry)
    const wrapped: WindowOptions = {
      ...opts,
      onClosed: () => {
        const cur = this.owned.get(opts.key)
        if (cur?.gen !== gen) return
        this.owned.delete(opts.key)
        opts.onClosed()
      }
    }
    try {
      return await this.driver(engine).open(wrapped, url, timeoutMs)
    } catch (err) {
      // Fenster kam gar nicht zustande (z. B. Chrome fehlt): Zuordnung nicht stehen lassen
      if (this.owned.get(opts.key)?.gen === gen && !this.driver(engine).has(opts.key)) this.owned.delete(opts.key)
      throw err
    }
  }

  has(key: string): boolean {
    const c = this.current(key)
    if (!c) return false
    if (c.d.has(key)) return true
    this.owned.delete(key)
    return false
  }

  state(key: string): PageState | null {
    const c = this.current(key)
    return c ? c.d.state(key) : null
  }

  async evaluate<T>(key: string, script: string, timeoutMs: number): Promise<T> {
    return this.need(key).evaluate<T>(key, script, timeoutMs)
  }

  async insertText(key: string, text: string): Promise<void> {
    return this.need(key).insertText(key, text)
  }

  async pressEnter(key: string): Promise<void> {
    return this.need(key).pressEnter(key)
  }

  async settle(key: string, timeoutMs: number): Promise<PageState> {
    return this.need(key).settle(key, timeoutMs)
  }

  async goBack(key: string, timeoutMs: number): Promise<PageState | null> {
    return this.need(key).goBack(key, timeoutMs)
  }

  async capture(key: string): Promise<CaptureResult> {
    return this.need(key).capture(key)
  }

  takeBlocked(key: string): string | null {
    const o = this.owned.get(key)
    return o ? this.driver(o.engine).takeBlocked(key) : null
  }

  focus(key: string): boolean {
    const c = this.current(key)
    return c ? c.d.focus(key) : false
  }

  close(key: string): void {
    const o = this.owned.get(key)
    if (o) this.closeOwned(key, o)
  }

  async windowIdOf(key: string): Promise<number | null> {
    const c = this.current(key)
    return c?.d.windowIdOf ? c.d.windowIdOf(key) : null
  }

  tabMarkerOf(key: string): string | null {
    const c = this.current(key)
    return c?.d.tabMarkerOf ? c.d.tabMarkerOf(key) : null
  }

  /** Chrome-Tabs von Projekten, die inzwischen auf „ablehnen“ stehen, schließen. */
  enforceNetwork(): void {
    for (const key of [...this.owned.keys()]) this.current(key)
  }

  /** Einstellung gewechselt: alle offenen Fenster und Tabs schließen, nicht mehr gebrauchte Chrome-Verbindungen trennen. */
  async switchEngine(next: BrowserEngine): Promise<void> {
    for (const [key, o] of [...this.owned]) this.closeOwned(key, o)
    for (const [engine, d] of [...this.created]) {
      if (engine === 'builtin' || engine === next) continue
      this.created.delete(engine)
      await d.shutdown?.().catch(() => {})
    }
  }

  /** App wird beendet: Chrome-Tabs schließen (eigenes Chrome beenden, das des Nutzers nicht). */
  async shutdown(): Promise<void> {
    for (const [engine, d] of [...this.created]) if (engine !== 'builtin') await d.shutdown?.().catch(() => {})
  }
}
