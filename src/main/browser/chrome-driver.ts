// Browser driver via Chrome (Chrome DevTools Protocol), without Electron. Two modes:
// - 'profile': Alraune starts its own test Chrome (Chrome for Testing, a separate program – never the installed
//   Google Chrome) with its own persistent profile (sign-ins stay there). It is shut down once no browser tool has
//   come for a configurable time (idleMs), when the setting changes and when Alraune quits.
// - 'user':    the user's running Chrome: through the Alraune extension if it is connected (Chrome does not ask then),
//   otherwise via remote debugging (Chrome 144+, chrome://inspect/#remote-debugging; Chrome asks on every connection).
//
// Per window key (thread or project:<id>) one tab that Alraune created itself: by default in the background
// in the front Chrome window (without taking focus, the extension puts it into the "Alraune" group), on request
// (windowPerThread) in a window of its own. Other tabs are never touched: no target discovery, no attaching to foreign tabs, on shutdown
// only our own tabs are closed (the user's Chrome keeps running).
//
// Protection rules as in the built-in browser (window.ts):
// - Main page only to allowed addresses (isUrlAllowed), also on redirects: Fetch.requestPaused (Document in the
//   main frame) → otherwise Fetch.failRequest and remember blocked.
// - Subresources via isRequestAllowed (Fetch). Limit: WebSocket and service worker requests bypass the tab's
//   Fetch – that's why projects with "Network: deny" always use the built-in browser (router.ts).
// - Scripts in an isolated world (Page.createIsolatedWorld); the page sees neither variables nor the ref table.
// - No downloads: in our own profile Browser.setDownloadBehavior deny; in the user's Chrome (where that would hit all
//   their downloads) responses of our own tabs with an attachment or a non-displayable type are aborted.
// - No permissions: denied globally in our own profile; in the user's Chrome Alraune cannot answer permission
//   prompts anyway (only the user can), existing grants of the profile apply.
// - JavaScript dialogs are dismissed, file choosers intercepted, new windows of the page (window.open) opened in the
//   same tab if allowed.
import type { ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import type { BrowserDriver, CaptureResult, PageState, WindowOptions } from './driver'
import { CdpConnection, CdpError, type CdpTransport } from './cdp'
import { connectUserChrome, launchProfileChrome } from './chrome-launch'

export type ChromeMode = 'profile' | 'user'

const SCREENSHOT_WIDTH = 1024
const THUMB_WIDTH = 320
const WORLD_NAME = 'alraune-isolated'

/**
 * Only through the extension: chrome.debugger does not attach to new windows of a page, so they cannot be stopped before
 * loading as with remote debugging. This script in the page opens them in the same tab instead – a normal page
 * change that goes through the Fetch check. Named targets that are existing frames stay as they are.
 */
export const SAME_TAB_SCRIPT = `(() => {
  const inPage = (name) => /^_(self|parent|top)$/i.test(name) || (() => { try { return !!name && !/^_blank$/i.test(name) && !!window.frames[name] } catch { return true } })()
  const go = (url) => { try { window.top.location.href = url } catch { location.href = url } }
  const open = window.open
  window.open = function (url, name, ...rest) {
    if (name !== undefined && inPage(String(name))) return open.call(window, url, name, ...rest)
    try {
      const u = new URL(String(url ?? ''), document.baseURI)
      if (url && /^https?:$/.test(u.protocol)) setTimeout(() => go(u.href), 50)
    } catch {}
    return null
  }
  const retarget = (el) => { const t = el && el.target; if (typeof t === 'string' && t && !inPage(t)) el.target = '_top' }
  window.addEventListener('click', (e) => {
    const el = e.composedPath().find((n) => n instanceof Element && n.matches('a[href], area[href]'))
    const base = document.querySelector('base[target]')
    if (base) retarget(base)
    retarget(el)
  }, true)
  window.addEventListener('submit', (e) => {
    retarget(e.target)
    const b = e.submitter
    if (b && b.formTarget && !inPage(b.formTarget)) b.formTarget = '_top'
  }, true)
})()`

/** Permissions denied in our own profile (Browser.setPermission). */
const DENIED_PERMISSIONS = [
  'geolocation',
  'notifications',
  'midi',
  'camera',
  'microphone',
  'clipboard-read',
  'clipboard-write',
  'background-sync',
  'push',
  'screen-wake-lock',
  'idle-detection',
  'storage-access',
  'window-management',
  'local-fonts',
  'display-capture'
]

/** Displayable response types; anything else as the main document would be a download. */
export function isDownloadResponse(headers: { name: string; value: string }[], status: number): boolean {
  if (status >= 300 && status < 400) return false
  const get = (n: string) => headers.find((h) => h.name.toLowerCase() === n)?.value ?? ''
  if (/^\s*attachment/i.test(get('content-disposition'))) return true
  const type = get('content-type').split(';')[0].trim().toLowerCase()
  if (!type) return false
  return !(
    type.startsWith('text/') ||
    type.startsWith('image/') ||
    type.startsWith('video/') ||
    type.startsWith('audio/') ||
    type.includes('html') ||
    type.includes('xml') ||
    type.includes('json') ||
    type === 'application/pdf' ||
    type === 'application/javascript'
  )
}

interface Tab {
  key: string
  opts: WindowOptions
  targetId: string
  sessionId: string
  mainFrameId: string
  blocked: string | null
  url: string
  title: string
  loading: boolean
  /** Isolated world of the current document (per loaderId). */
  world: { loaderId: string; contextId: number } | null
  loaderId: string
  waiters: Set<() => void>
  closed: boolean
  /** Tab mode: ID from the start address (about:blank#alraune-…), for the extension's tab group. */
  marker: string | null
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  return Promise.race([
    p,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${what}: timeout after ${Math.round(ms / 1000)} s`)), ms)
    })
  ]).finally(() => clearTimeout(timer))
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export interface ChromeDriverOptions {
  mode: ChromeMode
  /** Profile folder for 'profile' (persistent, in the app data folder). */
  profileDir?: string
  /** Chrome's default profile folder for 'user' (DevToolsActivePort lives there). */
  userProfileDir?: string
  /** 'user': CDP connection through the extension; null = not available, then remote debugging. */
  extension?: () => Promise<CdpTransport | null>
  /** Additional launch arguments (tests: --headless=new). */
  extraArgs?: string[]
  /** Program for 'profile': the test Chrome (downloads it if needed). Never the installed Google Chrome. */
  chromePath?: () => string | null | Promise<string | null>
  /**
   * true = a separate window per thread; otherwise (default) a background tab in the front window, without taking the
   * focus. If no window is open, Chrome creates one.
   */
  windowPerThread?: () => boolean
  /** 'profile': shut down the test Chrome after this many ms without a tool call (default 10 min). */
  idleMs?: () => number
}

const DEFAULT_IDLE_MS = 10 * 60_000

export class ChromeDriver implements BrowserDriver {
  private conn: CdpConnection | null = null
  private viaExtension = false
  private proc: ChildProcess | null = null
  private connecting: Promise<CdpConnection> | null = null
  private tabs = new Map<string, Tab>()
  private bySession = new Map<string, Tab>()
  private opening = new Map<string, Promise<Tab>>()
  private idleTimer: NodeJS.Timeout | null = null
  /** Counts shutdown(): a start that was running meanwhile discards its Chrome right away. */
  private generation = 0
  private opensInFlight = 0
  /** shutdown() is running: a new start waits until the old Chrome has released the profile. */
  private closing: Promise<void> | null = null

  /** Keys whose tab the user took back with "Cancel" in Chrome's bar: the agent hears about it once. */
  private canceled = new Set<string>()

  constructor(private o: ChromeDriverOptions) {}

  private throwIfCanceled(key: string): void {
    if (this.canceled.delete(key)) throw new Error('The user ended control of this tab in Chrome. Do not open it again on your own; ask the user first.')
  }

  // ── Idle (only our own test Chrome) ────────────────────────────────────

  /** Every tool call postpones the automatic shutdown. */
  private touch(): void {
    if (this.o.mode !== 'profile') return
    if (this.idleTimer) clearTimeout(this.idleTimer)
    const ms = Math.max(1_000, this.o.idleMs?.() ?? DEFAULT_IDLE_MS)
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null
      // Start or page load still running: that is not idle
      if (this.connecting || this.opensInFlight > 0) return this.touch()
      if (this.conn || this.proc) void this.shutdown().catch(() => {})
    }, ms)
    this.idleTimer.unref?.()
  }

  /** Is a test Chrome started by Alraune currently running? (tests, display) */
  running(): boolean {
    return !!this.proc && this.proc.exitCode === null
  }

  // ── Verbindung ────────────────────────────────────────────────────────────

  private async connection(): Promise<CdpConnection> {
    if (this.conn && !this.conn.closed) return this.conn
    if (this.connecting) return this.connecting
    const gen = this.generation
    this.connecting = (async () => {
      let conn: CdpConnection
      if (this.closing) await this.closing
      if (this.o.mode === 'profile') {
        const path = this.o.chromePath ? await this.o.chromePath() : null
        if (!path) throw new Error('The test Chrome (Chrome for Testing) is not set up. Download it in Settings under Permissions › Browser for tests.')
        if (!this.o.profileDir) throw new Error('No profile folder set for Chrome.')
        const launched = await launchProfileChrome(path, this.o.profileDir, this.o.extraArgs ?? [])
        if (gen !== this.generation) {
          // Shut down during the start (idle, setting changed, app quitting): don't leave it running
          await launched.conn.send('Browser.close', {}, undefined, 3_000).catch(() => {})
          launched.conn.close()
          if (launched.proc.exitCode === null) launched.proc.kill()
          throw new Error('The test Chrome was closed while starting. Call browser_open again.')
        }
        conn = launched.conn
        this.proc = launched.proc
        launched.proc.once('exit', () => {
          if (this.proc === launched.proc) this.proc = null
        })
        // Our own profile: no downloads, no permissions – applies to Alraune's whole Chrome instance
        await conn.send('Browser.setDownloadBehavior', { behavior: 'deny' }).catch(() => {})
        for (const name of DENIED_PERMISSIONS)
          await conn.send('Browser.setPermission', { permission: { name }, setting: 'denied' }).catch(() => {})
      } else {
        const transport = (await this.o.extension?.()) ?? null
        this.viaExtension = !!transport
        conn = transport ? new CdpConnection(transport) : await connectUserChrome(this.o.userProfileDir)
      }
      conn.on('Target.detachedFromTarget', (p: { sessionId: string; reason?: string }) => {
        const tab = this.bySession.get(p.sessionId)
        if (!tab) return
        if (p.reason === 'canceled_by_user') this.canceled.add(tab.key)
        this.dropTab(tab)
      })
      this.wireEvents(conn)
      conn.onClose = () => {
        for (const tab of [...this.tabs.values()]) this.dropTab(tab)
        if (this.conn === conn) this.conn = null
      }
      this.conn = conn
      return conn
    })().finally(() => {
      this.connecting = null
    })
    return this.connecting
  }

  private wireEvents(conn: CdpConnection): void {
    const tabOf = (sid: string | undefined) => (sid ? this.bySession.get(sid) : undefined)
    conn.on('Fetch.requestPaused', (p, sid) => {
      const tab = tabOf(sid)
      if (tab) void this.onRequestPaused(conn, tab, p)
    })
    conn.on('Page.frameNavigated', (p, sid) => {
      const tab = tabOf(sid)
      if (!tab || p.frame?.parentId || p.frame?.id !== tab.mainFrameId) return
      tab.url = p.frame.url + (p.frame.urlFragment ?? '')
      tab.loaderId = p.frame.loaderId
      tab.world = null
    })
    conn.on('Page.navigatedWithinDocument', (p, sid) => {
      const tab = tabOf(sid)
      if (tab && p.frameId === tab.mainFrameId) tab.url = p.url
    })
    conn.on('Page.frameStartedLoading', (p, sid) => {
      const tab = tabOf(sid)
      if (tab && p.frameId === tab.mainFrameId) tab.loading = true
    })
    conn.on('Page.frameStoppedLoading', (p, sid) => {
      const tab = tabOf(sid)
      if (tab && p.frameId === tab.mainFrameId) {
        tab.loading = false
        for (const w of [...tab.waiters]) w()
        void this.refreshInfo(tab)
      }
    })
    // No dialogs (like disableDialogs in the built-in browser)
    conn.on('Page.javascriptDialogOpening', (_p, sid) => {
      if (tabOf(sid)) void conn.send('Page.handleJavaScriptDialog', { accept: false }, sid).catch(() => {})
    })
    // New windows of the page: close the (attached while waiting, still empty) window immediately and open the address from
    // Page.windowOpen in our own tab if allowed; otherwise block. That way an unchecked window never loads.
    conn.on('Target.attachedToTarget', (p, sid) => {
      const info = p.targetInfo
      if (!tabOf(sid) || !info) return
      if (info.type === 'page') void conn.send('Target.closeTarget', { targetId: info.targetId }).catch(() => {})
      else void conn.send('Runtime.runIfWaitingForDebugger', {}, p.sessionId).catch(() => {})
    })
    conn.on('Page.windowOpen', (p, sid) => {
      const tab = tabOf(sid)
      const url: string = p.url ?? ''
      if (!tab || !url || url === 'about:blank') return
      let ok = false
      try {
        ok = tab.opts.isUrlAllowed(url)
      } catch {
        ok = false
      }
      // wait briefly: the script that opened the window (click) should get to respond first
      if (ok) setTimeout(() => void conn.send('Page.navigate', { url }, tab.sessionId).catch(() => {}), 50)
      else tab.blocked = url
    })
  }

  private async onRequestPaused(conn: CdpConnection, tab: Tab, p: any): Promise<void> {
    const id: string = p.requestId
    const url: string = p.request?.url ?? ''
    const sid = tab.sessionId
    try {
      // Response stage: only registered for downloads in the user's Chrome
      if (p.responseStatusCode !== undefined || p.responseErrorReason !== undefined) {
        if (p.responseStatusCode !== undefined && isDownloadResponse(p.responseHeaders ?? [], p.responseStatusCode)) {
          await conn.send('Fetch.failRequest', { requestId: id, errorReason: 'BlockedByClient' }, sid)
          return
        }
        await conn.send('Fetch.continueRequest', { requestId: id }, sid)
        return
      }
      const isMainDoc = p.resourceType === 'Document' && (!p.frameId || p.frameId === tab.mainFrameId)
      let ok: boolean
      try {
        ok = (!isMainDoc || url === 'about:blank' || tab.opts.isUrlAllowed(url)) && (tab.opts.isRequestAllowed?.(url) ?? true)
      } catch {
        ok = false
      }
      if (!ok) {
        if (isMainDoc) tab.blocked = url
        // Main page: "Aborted" discards the navigation without an error page, the old page stays (like will-navigate)
        await conn.send('Fetch.failRequest', { requestId: id, errorReason: isMainDoc ? 'Aborted' : 'BlockedByClient' }, sid)
      } else await conn.send('Fetch.continueRequest', { requestId: id }, sid)
    } catch {
      /* tab closed or request already done */
    }
  }

  private dropTab(tab: Tab): void {
    if (tab.closed) return
    tab.closed = true
    if (this.tabs.get(tab.key) === tab) this.tabs.delete(tab.key)
    this.bySession.delete(tab.sessionId)
    for (const w of [...tab.waiters]) w()
    try {
      tab.opts.onClosed()
    } catch {
      /* egal */
    }
  }

  private async refreshInfo(tab: Tab): Promise<void> {
    if (!this.conn || tab.closed) return
    try {
      const r = await this.conn.send<{ targetInfo: { url: string; title: string } }>('Target.getTargetInfo', { targetId: tab.targetId }, undefined, 5_000)
      tab.url = r.targetInfo.url
      tab.title = r.targetInfo.title === r.targetInfo.url ? '' : r.targetInfo.title
    } catch {
      /* Tab zu */
    }
  }

  // ── Tabs ──────────────────────────────────────────────────────────────────

  private async createTab(opts: WindowOptions): Promise<Tab> {
    const conn = await this.connection()
    const ownWindow = this.o.windowPerThread?.() ?? false
    const marker = ownWindow ? null : `alraune-${randomBytes(9).toString('hex')}`
    // background: the user keeps their window and tab in the foreground; newWindow false = tab in the last active window
    const create = (newWindow: boolean) =>
      conn.send<{ targetId: string }>('Target.createTarget', { url: marker ? `about:blank#${marker}` : 'about:blank', newWindow, background: true })
    // No normal window open (e.g. test Chrome just started): then a new window it is
    const { targetId } = await create(ownWindow).catch((err) => {
      if (!ownWindow && err instanceof CdpError && /no browser is open/i.test(err.message)) return create(true)
      throw err
    })
    let sessionId: string
    try {
      ;({ sessionId } = await conn.send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true }))
    } catch (err) {
      await conn.send('Target.closeTarget', { targetId }).catch(() => {})
      throw err
    }
    const tab: Tab = {
      key: opts.key,
      opts,
      targetId,
      sessionId,
      mainFrameId: targetId,
      blocked: null,
      url: 'about:blank',
      title: '',
      loading: false,
      world: null,
      loaderId: '',
      waiters: new Set(),
      closed: false,
      marker
    }
    this.bySession.set(sessionId, tab)
    try {
      const s = (m: string, params: Record<string, unknown> = {}) => conn.send(m, params, sessionId)
      await s('Page.enable')
      const tree = await s('Page.getFrameTree')
      tab.mainFrameId = tree.frameTree.frame.id
      tab.loaderId = tree.frameTree.frame.loaderId
      const patterns: Record<string, unknown>[] = [{ urlPattern: '*', requestStage: 'Request' }]
      if (this.o.mode === 'user')
        patterns.push({ urlPattern: '*', resourceType: 'Document', requestStage: 'Response' }, { urlPattern: '*', resourceType: 'Other', requestStage: 'Response' })
      await s('Fetch.enable', { patterns })
      if (this.viaExtension) await s('Page.addScriptToEvaluateOnNewDocument', { source: SAME_TAB_SCRIPT })
      await s('Page.setInterceptFileChooserDialog', { enabled: true }).catch(() => {})
      // Background tab: treat like a foreground tab (focus events, no freezing), so that loading, clicks,
      // scripts and screenshots work reliably without activating it
      await s('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {})
      await s('Page.setWebLifecycleState', { state: 'active' }).catch(() => {})
      // Attach new windows of the page (waiting) to open them in our own tab instead of freely in Chrome
      await s('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }).catch(() => {})
      await s('Runtime.runIfWaitingForDebugger').catch(() => {})
    } catch (err) {
      this.bySession.delete(sessionId)
      await conn.send('Target.closeTarget', { targetId }).catch(() => {})
      throw err
    }
    this.tabs.set(opts.key, tab)
    return tab
  }

  private getTab(key: string): Tab {
    this.throwIfCanceled(key)
    const t = this.tabs.get(key)
    if (!t || t.closed || !this.conn || this.conn.closed) throw new Error('No browser window open. Call browser_open first.')
    this.touch()
    return t
  }

  private waitStopped(tab: Tab, timeoutMs: number): Promise<void> {
    if (!tab.loading || tab.closed) return Promise.resolve()
    return new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer)
        tab.waiters.delete(done)
        resolve()
      }
      const timer = setTimeout(done, timeoutMs)
      tab.waiters.add(done)
    })
  }

  private async settleTab(tab: Tab, timeoutMs: number, startWaitMs = 700): Promise<PageState> {
    if (!tab.loading) {
      const deadline = Date.now() + startWaitMs
      while (!tab.loading && !tab.closed && Date.now() < deadline) await sleep(50)
    }
    await this.waitStopped(tab, timeoutMs)
    await this.refreshInfo(tab)
    return { url: tab.url, title: tab.title }
  }

  private async load(tab: Tab, url: string, timeoutMs: number): Promise<PageState> {
    const conn = this.conn!
    tab.blocked = null
    const nav = await withTimeout(
      conn.send<{ errorText?: string; loaderId?: string }>('Page.navigate', { url }, tab.sessionId, timeoutMs),
      timeoutMs,
      'Laden'
    )
    if (tab.blocked) throw new Error('Redirect blocked')
    if (nav.errorText && !/ERR_ABORTED/.test(nav.errorText)) throw new Error(nav.errorText)
    tab.loading = true
    await this.waitStopped(tab, timeoutMs)
    if (tab.blocked && (!tab.url || tab.url === 'about:blank')) throw new Error('Redirect blocked')
    await this.refreshInfo(tab)
    return { url: tab.url, title: tab.title }
  }

  private async worldOf(tab: Tab): Promise<number> {
    if (tab.world && tab.world.loaderId === tab.loaderId) return tab.world.contextId
    const r = await this.conn!.send<{ executionContextId: number }>(
      'Page.createIsolatedWorld',
      { frameId: tab.mainFrameId, worldName: WORLD_NAME, grantUniveralAccess: false },
      tab.sessionId
    )
    tab.world = { loaderId: tab.loaderId, contextId: r.executionContextId }
    return r.executionContextId
  }

  private async evalOnce<T>(tab: Tab, script: string, timeoutMs: number): Promise<T> {
    const contextId = await this.worldOf(tab)
    const r = await this.conn!.send<{ result: { value?: T }; exceptionDetails?: { text?: string; exception?: { description?: string } } }>(
      'Runtime.evaluate',
      { expression: script, contextId, returnByValue: true, awaitPromise: true, userGesture: true },
      tab.sessionId,
      timeoutMs
    )
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? 'Script error')
    return r.result.value as T
  }

  // ── BrowserDriver ─────────────────────────────────────────────────────────

  async open(opts: WindowOptions, url: string, timeoutMs: number): Promise<PageState> {
    this.touch()
    this.opensInFlight++
    try {
      return await this.openTab(opts, url, timeoutMs)
    } finally {
      this.opensInFlight--
      this.touch()
    }
  }

  private async openTab(opts: WindowOptions, url: string, timeoutMs: number): Promise<PageState> {
    this.throwIfCanceled(opts.key)
    let tab = this.tabs.get(opts.key)
    if (!tab || tab.closed || !this.conn || this.conn.closed) {
      // parallel open() calls for the same key create only one tab
      let p = this.opening.get(opts.key)
      if (!p) {
        p = this.createTab(opts).finally(() => this.opening.delete(opts.key))
        this.opening.set(opts.key, p)
      }
      tab = await p
    }
    tab.opts = opts
    return this.load(tab, url, timeoutMs)
  }

  has(key: string): boolean {
    const t = this.tabs.get(key)
    return !!t && !t.closed && !!this.conn && !this.conn.closed
  }

  state(key: string): PageState | null {
    return this.has(key) ? { url: this.tabs.get(key)!.url, title: this.tabs.get(key)!.title } : null
  }

  async evaluate<T>(key: string, script: string, timeoutMs: number): Promise<T> {
    const tab = this.getTab(key)
    // If a navigation is running, wait for it first – otherwise the script ends up in the old document
    if (tab.loading) await this.waitStopped(tab, timeoutMs)
    try {
      return await withTimeout(this.evalOnce<T>(tab, script, timeoutMs), timeoutMs, 'Skript')
    } catch (err) {
      // Dokument inzwischen gewechselt: Welt neu anlegen, einmal
      if (!(err instanceof CdpError) || !/Cannot find context|Execution context was destroyed/i.test(err.message)) throw err
      tab.world = null
      return await withTimeout(this.evalOnce<T>(tab, script, timeoutMs), timeoutMs, 'Skript')
    }
  }

  async insertText(key: string, text: string): Promise<void> {
    const tab = this.getTab(key)
    await this.conn!.send('Input.insertText', { text }, tab.sessionId)
  }

  async pressEnter(key: string): Promise<void> {
    const tab = this.getTab(key)
    const base = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 }
    await this.conn!.send('Input.dispatchKeyEvent', { type: 'keyDown', ...base, text: '\r', unmodifiedText: '\r' }, tab.sessionId)
    await this.conn!.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base }, tab.sessionId)
  }

  settle(key: string, timeoutMs: number): Promise<PageState> {
    return this.settleTab(this.getTab(key), timeoutMs)
  }

  async goBack(key: string, timeoutMs: number): Promise<PageState | null> {
    const tab = this.getTab(key)
    const h = await this.conn!.send<{ currentIndex: number; entries: { id: number }[] }>('Page.getNavigationHistory', {}, tab.sessionId)
    if (h.currentIndex <= 0) return null
    await this.conn!.send('Page.navigateToHistoryEntry', { entryId: h.entries[h.currentIndex - 1].id }, tab.sessionId)
    return this.settleTab(tab, timeoutMs, 300)
  }

  async capture(key: string): Promise<CaptureResult> {
    const tab = this.getTab(key)
    const conn = this.conn!
    const m = await conn.send<{ cssVisualViewport: { clientWidth: number; clientHeight: number; pageX: number; pageY: number } }>(
      'Page.getLayoutMetrics',
      {},
      tab.sessionId
    )
    const vp = m.cssVisualViewport
    const w = Math.max(1, Math.round(vp.clientWidth))
    const h = Math.max(1, Math.round(vp.clientHeight))
    const shot = (format: 'png' | 'jpeg', width: number) => {
      const scale = Math.min(1, width / w)
      return withTimeout(
        conn.send<{ data: string }>(
          'Page.captureScreenshot',
          { format, ...(format === 'jpeg' ? { quality: 70 } : {}), clip: { x: vp.pageX, y: vp.pageY, width: w, height: h, scale } },
          tab.sessionId,
          15_000
        ),
        15_000,
        'Bildschirmfoto'
      ).then((r) => ({ data: r.data, width: Math.round(w * scale), height: Math.round(h * scale) }))
    }
    const big = await shot('png', SCREENSHOT_WIDTH)
    if (!big.data) throw new Error('Screenshot is empty (window minimized?)')
    const thumb = await shot('jpeg', THUMB_WIDTH)
    return { pngBase64: big.data, thumbnailDataUrl: `data:image/jpeg;base64,${thumb.data}`, width: big.width, height: big.height }
  }

  takeBlocked(key: string): string | null {
    const t = this.tabs.get(key)
    if (!t) return null
    const b = t.blocked
    t.blocked = null
    return b
  }

  focus(key: string): boolean {
    if (!this.has(key)) return false
    this.touch()
    const tab = this.tabs.get(key)!
    void this.conn!.send('Target.activateTarget', { targetId: tab.targetId }).catch(() => {})
    void this.conn!.send('Page.bringToFront', {}, tab.sessionId).catch(() => {})
    return true
  }

  close(key: string): void {
    const tab = this.tabs.get(key)
    if (!tab) return
    this.tabs.delete(key)
    const conn = this.conn
    if (conn && !conn.closed) void conn.send('Target.closeTarget', { targetId: tab.targetId }).catch(() => {})
    this.dropTab(tab)
  }

  async windowIdOf(key: string): Promise<number | null> {
    if (!this.has(key)) return null
    try {
      const r = await this.conn!.send<{ windowId: number }>('Browser.getWindowForTarget', { targetId: this.tabs.get(key)!.targetId }, undefined, 5_000)
      return typeof r.windowId === 'number' ? r.windowId : null
    } catch {
      return null
    }
  }

  tabMarkerOf(key: string): string | null {
    return this.has(key) ? this.tabs.get(key)!.marker : null
  }

  /** Only the extension reports `active`. A window of its own always has its tab selected, so that says nothing there. */
  async inView(key: string): Promise<boolean> {
    const marker = this.tabMarkerOf(key)
    if (!marker || !this.viaExtension) return false
    try {
      const r = await this.conn!.send<{ targetInfo: { active?: boolean } }>('Target.getTargetInfo', { targetId: this.tabs.get(key)!.targetId }, undefined, 5_000)
      return r.targetInfo.active === true
    } catch {
      return false
    }
  }

  /** Open keys (for switching the setting). */
  keys(): string[] {
    return [...this.tabs.keys()]
  }

  /**
   * Shutdown: close our own tabs. With our own profile also quit the Chrome started by Alraune; the user's Chrome
   * keeps running, only the connection is closed.
   */
  async shutdown(): Promise<void> {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
    // A start still in progress (test Chrome being downloaded or starting) quits its Chrome itself once it is done
    this.generation++
    const conn = this.conn
    const proc = this.proc
    // release right away; an open() during closing waits for closing and then starts a new Chrome
    this.conn = null
    this.proc = null
    let done = () => {}
    const closing = new Promise<void>((r) => (done = r))
    this.closing = closing
    try {
      await this.closeOld(conn, proc)
    } finally {
      if (this.closing === closing) this.closing = null
      done()
    }
  }

  private async closeOld(conn: CdpConnection | null, proc: ChildProcess | null): Promise<void> {
    const tabs = [...this.tabs.values()]
    // Our own Chrome: close it as a whole right away (still goes through even if the app quits right after)
    const browserClose = this.o.mode === 'profile' && conn && !conn.closed ? conn.send('Browser.close', {}, undefined, 3_000).catch(() => {}) : null
    // The user's Chrome: close all our own tabs at once (Electron doesn't wait on will-quit)
    const closing = tabs.map((t) =>
      !browserClose && conn && !conn.closed ? conn.send('Target.closeTarget', { targetId: t.targetId }, undefined, 3_000).catch(() => {}) : Promise.resolve()
    )
    for (const t of tabs) {
      this.tabs.delete(t.key)
      this.dropTab(t)
    }
    await Promise.all(closing)
    if (browserClose) await browserClose
    if (conn && !conn.closed) conn.close()
    if (proc && proc.exitCode === null) {
      await Promise.race([new Promise((r) => proc.once('exit', r)), sleep(3_000)])
      if (proc.exitCode === null) proc.kill()
    }
  }
}
