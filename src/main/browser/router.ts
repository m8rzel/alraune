// Distributes the browser tools to the configured driver (built-in, Chrome with its own profile, the user's
// Chrome). Without Electron, testable with substitute drivers. service.ts only sees this one BrowserDriver.
//
// Rules:
// - Per window key, browser_open decides which driver applies (setting; with "Network: deny" always
//   built-in). If the key is still in another driver, the old window there is closed.
// - If a project switches to "deny" while a Chrome tab is open, the tab is closed on the next access (and via
//   enforceNetwork).
// - If the setting changes, all open windows and tabs are closed (switchEngine).
import { effectiveBrowserEngine, type BrowserEngine } from '@shared/browser-engine'
import type { BrowserDriver, CaptureResult, PageState, WindowOptions } from './driver'

export interface ShutdownableDriver extends BrowserDriver {
  shutdown?(): Promise<void>
}

interface Owned {
  engine: BrowserEngine
  opts: WindowOptions
  /** Counter against late onClosed of an already replaced window. */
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
    private setting: (key: string) => BrowserEngine
  ) {}

  private driver(engine: BrowserEngine): ShutdownableDriver {
    let d = this.created.get(engine)
    if (!d) this.created.set(engine, (d = this.factories[engine]()))
    return d
  }

  /** The key's entry; a Chrome tab of a project that has meanwhile switched to "deny" is closed in the process. */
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
    if (!c) throw new Error('No browser window open. Call browser_open first.')
    return c.d
  }

  /** Which driver applies to a new open() with these options? */
  engineFor(opts: WindowOptions): BrowserEngine {
    return effectiveBrowserEngine(this.setting(opts.key), deniedOf(opts))
  }

  /** Driver in which the key is currently open (for tests and display). */
  engineOf(key: string): BrowserEngine | null {
    return this.owned.get(key)?.engine ?? null
  }

  async open(opts: WindowOptions, url: string, timeoutMs: number): Promise<PageState> {
    const engine = this.engineFor(opts)
    const prev = this.owned.get(opts.key)
    if (prev && prev.engine !== engine) {
      // close the old window in the other driver without ending the session (one-time permissions) of the new open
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
      // Window never came about (e.g. Chrome missing): don't leave the mapping in place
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

  async inView(key: string): Promise<boolean> {
    const c = this.current(key)
    return c?.d.inView ? c.d.inView(key) : false
  }

  /** Keys currently open in Chrome (not the built-in browser). */
  chromeKeys(): string[] {
    return [...this.owned].filter(([key, o]) => o.engine !== 'builtin' && this.driver(o.engine).has(key)).map(([key]) => key)
  }

  /** Close Chrome tabs of projects that are now set to "deny". */
  enforceNetwork(): void {
    for (const key of [...this.owned.keys()]) this.current(key)
  }

  /** Setting changed: close all open windows and tabs, disconnect Chrome connections no longer needed. */
  async switchEngine(next: BrowserEngine): Promise<void> {
    for (const [key, o] of [...this.owned]) this.closeOwned(key, o)
    for (const [engine, d] of [...this.created]) {
      if (engine === 'builtin' || engine === next) continue
      this.created.delete(engine)
      await d.shutdown?.().catch(() => {})
    }
  }

  /** App is quitting: close Chrome tabs (quit our own Chrome, not the user's). */
  async shutdown(): Promise<void> {
    for (const [engine, d] of [...this.created]) if (engine !== 'builtin') await d.shutdown?.().catch(() => {})
  }
}
