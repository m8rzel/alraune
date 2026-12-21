// Browser-Treiber über Chrome (Chrome DevTools Protocol), ohne Electron. Zwei Betriebsarten:
// - 'profile': Alraune startet sein eigenes Test-Chrome (Chrome for Testing, eigenes Programm – nie das installierte
//   Google Chrome) mit eigenem, dauerhaftem Profil (Anmeldungen bleiben dort). Beendet wird es, sobald eine einstellbare
//   Zeit lang kein Browser-Werkzeug mehr kam (idleMs), beim Wechsel der Einstellung und beim Beenden von Alraune.
// - 'user':    Verbindung zum laufenden Chrome des Nutzers (Chrome 144+, chrome://inspect/#remote-debugging).
//
// Je Fensterschlüssel (Thread bzw. project:<id>) ein Tab, den Alraune selbst angelegt hat: standardmäßig im Hintergrund
// im vorderen Chrome-Fenster (ohne Fokus zu nehmen, die Erweiterung legt ihn in die Gruppe „Alraune“), auf Wunsch
// (windowPerThread) in einem eigenen Fenster. Andere Tabs werden nie angefasst: keine Target-Erkennung, keine Anmeldung an fremden Tabs, beim Beenden werden
// nur die eigenen Tabs geschlossen (das Chrome des Nutzers läuft weiter).
//
// Schutzregeln wie im eingebauten Browser (window.ts):
// - Hauptseite nur zu erlaubten Adressen (isUrlAllowed), auch bei Weiterleitungen: Fetch.requestPaused (Document im
//   Hauptrahmen) → sonst Fetch.failRequest und blocked merken.
// - Unterressourcen über isRequestAllowed (Fetch). Grenze: WebSocket und Service-Worker-Anfragen laufen an Fetch des
//   Tabs vorbei – deshalb nutzen Projekte mit „Netzwerk: ablehnen“ immer den eingebauten Browser (router.ts).
// - Skripte in einer isolierten Welt (Page.createIsolatedWorld), die Seite sieht weder Variablen noch Ref-Tabelle.
// - Keine Downloads: im eigenen Profil Browser.setDownloadBehavior deny; im Chrome des Nutzers (wo das alle seine
//   Downloads träfe) werden Antworten der eigenen Tabs mit Anhang bzw. nicht anzeigbarem Typ abgebrochen.
// - Keine Berechtigungen: im eigenen Profil global verweigert; im Chrome des Nutzers kann Alraune Berechtigungs-
//   Abfragen ohnehin nicht beantworten (nur der Nutzer selbst), bestehende Freigaben des Profils gelten.
// - JavaScript-Dialoge werden abgelehnt, Dateiauswahl abgefangen, neue Fenster der Seite (window.open) im selben Tab
//   geöffnet, wenn erlaubt.
import type { ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import type { BrowserDriver, CaptureResult, PageState, WindowOptions } from './driver'
import { CdpConnection, CdpError } from './cdp'
import { connectUserChrome, launchProfileChrome } from './chrome-launch'

export type ChromeMode = 'profile' | 'user'

const SCREENSHOT_WIDTH = 1024
const THUMB_WIDTH = 320
const WORLD_NAME = 'alraune-isolated'

/** Berechtigungen, die im eigenen Profil verweigert werden (Browser.setPermission). */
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

/** Anzeigbare Antworttypen; alles andere als Hauptdokument wäre ein Download. */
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
  /** Isolierte Welt des aktuellen Dokuments (je loaderId). */
  world: { loaderId: string; contextId: number } | null
  loaderId: string
  waiters: Set<() => void>
  closed: boolean
  /** Tab-Modus: Kennung aus der Startadresse (about:blank#alraune-…), für die Tab-Gruppe der Erweiterung. */
  marker: string | null
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  return Promise.race([
    p,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${what}: Zeitüberschreitung nach ${Math.round(ms / 1000)} s`)), ms)
    })
  ]).finally(() => clearTimeout(timer))
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export interface ChromeDriverOptions {
  mode: ChromeMode
  /** Profilordner für 'profile' (dauerhaft, im App-Datenordner). */
  profileDir?: string
  /** Standard-Profilordner von Chrome für 'user' (dort liegt DevToolsActivePort). */
  userProfileDir?: string
  /** Zusätzliche Startargumente (Tests: --headless=new). */
  extraArgs?: string[]
  /** Programm für 'profile': das Test-Chrome (lädt es bei Bedarf). Nie das installierte Google Chrome. */
  chromePath?: () => string | null | Promise<string | null>
  /**
   * true = je Thread ein eigenes Fenster; sonst (Standard) ein Tab im Hintergrund im vorderen Fenster, ohne den Fokus zu
   * nehmen. Ist kein Fenster offen, legt Chrome eins an.
   */
  windowPerThread?: () => boolean
  /** 'profile': nach so vielen ms ohne Werkzeug-Aufruf das Test-Chrome beenden (Standard 10 Min.). */
  idleMs?: () => number
}

const DEFAULT_IDLE_MS = 10 * 60_000

export class ChromeDriver implements BrowserDriver {
  private conn: CdpConnection | null = null
  private proc: ChildProcess | null = null
  private connecting: Promise<CdpConnection> | null = null
  private tabs = new Map<string, Tab>()
  private bySession = new Map<string, Tab>()
  private opening = new Map<string, Promise<Tab>>()
  private idleTimer: NodeJS.Timeout | null = null
  /** Zählt shutdown(): ein Start, der währenddessen lief, verwirft sein Chrome gleich wieder. */
  private generation = 0
  private opensInFlight = 0
  /** Läuft gerade shutdown(): ein neuer Start wartet, bis das alte Chrome das Profil freigegeben hat. */
  private closing: Promise<void> | null = null

  constructor(private o: ChromeDriverOptions) {}

  // ── Leerlauf (nur eigenes Test-Chrome) ────────────────────────────────────

  /** Jeder Werkzeug-Aufruf schiebt das automatische Beenden hinaus. */
  private touch(): void {
    if (this.o.mode !== 'profile') return
    if (this.idleTimer) clearTimeout(this.idleTimer)
    const ms = Math.max(1_000, this.o.idleMs?.() ?? DEFAULT_IDLE_MS)
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null
      // Start oder Seitenaufruf läuft noch: das ist kein Leerlauf
      if (this.connecting || this.opensInFlight > 0) return this.touch()
      if (this.conn || this.proc) void this.shutdown().catch(() => {})
    }, ms)
    this.idleTimer.unref?.()
  }

  /** Läuft gerade ein von Alraune gestartetes Test-Chrome? (Tests, Anzeige) */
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
        if (!path) throw new Error('Das eigene Test-Chrome (Chrome for Testing) ist nicht eingerichtet. In den Einstellungen unter Rechte › Browser für Tests laden.')
        if (!this.o.profileDir) throw new Error('Kein Profilordner für Chrome festgelegt.')
        const launched = await launchProfileChrome(path, this.o.profileDir, this.o.extraArgs ?? [])
        if (gen !== this.generation) {
          // Während des Starts beendet (Leerlauf, Einstellung gewechselt, App endet): nicht stehen lassen
          await launched.conn.send('Browser.close', {}, undefined, 3_000).catch(() => {})
          launched.conn.close()
          if (launched.proc.exitCode === null) launched.proc.kill()
          throw new Error('Das Test-Chrome wurde während des Starts beendet. browser_open erneut aufrufen.')
        }
        conn = launched.conn
        this.proc = launched.proc
        launched.proc.once('exit', () => {
          if (this.proc === launched.proc) this.proc = null
        })
        // Eigenes Profil: keine Downloads, keine Berechtigungen – gilt für die ganze Chrome-Instanz von Alraune
        await conn.send('Browser.setDownloadBehavior', { behavior: 'deny' }).catch(() => {})
        for (const name of DENIED_PERMISSIONS)
          await conn.send('Browser.setPermission', { permission: { name }, setting: 'denied' }).catch(() => {})
      } else {
        conn = await connectUserChrome(this.o.userProfileDir)
      }
      conn.on('Target.detachedFromTarget', (p: { sessionId: string }) => {
        const tab = this.bySession.get(p.sessionId)
        if (tab) this.dropTab(tab)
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
    // Keine Dialoge (wie disableDialogs im eingebauten Browser)
    conn.on('Page.javascriptDialogOpening', (_p, sid) => {
      if (tabOf(sid)) void conn.send('Page.handleJavaScriptDialog', { accept: false }, sid).catch(() => {})
    })
    // Neue Fenster der Seite: das (wartend angehängte, noch leere) Fenster sofort schließen und die Adresse aus
    // Page.windowOpen im eigenen Tab öffnen, wenn erlaubt; sonst blockieren. So lädt nie ein ungeprüftes Fenster.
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
      // kurz warten: das Skript, das das Fenster geöffnet hat (Klick), soll erst noch antworten
      if (ok) setTimeout(() => void conn.send('Page.navigate', { url }, tab.sessionId).catch(() => {}), 50)
      else tab.blocked = url
    })
  }

  private async onRequestPaused(conn: CdpConnection, tab: Tab, p: any): Promise<void> {
    const id: string = p.requestId
    const url: string = p.request?.url ?? ''
    const sid = tab.sessionId
    try {
      // Antwort-Phase: nur für Downloads im Chrome des Nutzers angemeldet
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
        // Hauptseite: „Aborted“ verwirft die Navigation ohne Fehlerseite, die alte Seite bleibt (wie will-navigate)
        await conn.send('Fetch.failRequest', { requestId: id, errorReason: isMainDoc ? 'Aborted' : 'BlockedByClient' }, sid)
      } else await conn.send('Fetch.continueRequest', { requestId: id }, sid)
    } catch {
      /* Tab zu oder Anfrage schon erledigt */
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
    // background: der Nutzer behält Fenster und Tab im Vordergrund; newWindow false = Tab im zuletzt aktiven Fenster
    const create = (newWindow: boolean) =>
      conn.send<{ targetId: string }>('Target.createTarget', { url: marker ? `about:blank#${marker}` : 'about:blank', newWindow, background: true })
    // Kein normales Fenster offen (z. B. Test-Chrome gerade gestartet): dann eben ein neues Fenster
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
      await s('Page.setInterceptFileChooserDialog', { enabled: true }).catch(() => {})
      // Hintergrund-Tab: wie ein Tab im Vordergrund behandeln (Fokus-Ereignisse, keine Einfrierung), damit Laden, Klicks,
      // Skripte und Bildschirmfotos auch ohne Aktivieren zuverlässig laufen
      await s('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {})
      await s('Page.setWebLifecycleState', { state: 'active' }).catch(() => {})
      // Neue Fenster der Seite anhängen (wartend), um sie im eigenen Tab zu öffnen statt frei im Chrome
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
    const t = this.tabs.get(key)
    if (!t || t.closed || !this.conn || this.conn.closed) throw new Error('Kein Browser-Fenster offen. Zuerst browser_open aufrufen.')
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
    if (tab.blocked) throw new Error('Weiterleitung blockiert')
    if (nav.errorText && !/ERR_ABORTED/.test(nav.errorText)) throw new Error(nav.errorText)
    tab.loading = true
    await this.waitStopped(tab, timeoutMs)
    if (tab.blocked && (!tab.url || tab.url === 'about:blank')) throw new Error('Weiterleitung blockiert')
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
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? 'Skriptfehler')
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
    let tab = this.tabs.get(opts.key)
    if (!tab || tab.closed || !this.conn || this.conn.closed) {
      // parallele open() für denselben Key legen nur einen Tab an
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
    // Läuft gerade eine Navigation, erst abwarten – sonst landet das Skript im alten Dokument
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
    if (!big.data) throw new Error('Bildschirmfoto ist leer (Fenster minimiert?)')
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

  /** Offene Schlüssel (für den Wechsel der Einstellung). */
  keys(): string[] {
    return [...this.tabs.keys()]
  }

  /**
   * Beenden: eigene Tabs schließen. Im eigenen Profil auch das von Alraune gestartete Chrome beenden; das Chrome des
   * Nutzers läuft weiter, nur die Verbindung wird getrennt.
   */
  async shutdown(): Promise<void> {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
    // Ein noch laufender Start (Test-Chrome wird geladen oder startet) beendet sein Chrome selbst, sobald er fertig ist
    this.generation++
    const conn = this.conn
    const proc = this.proc
    // gleich lösen; ein open() während des Schließens wartet auf closing und startet dann ein neues Chrome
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
    // Eigenes Chrome: gleich als Ganzes schließen (geht noch durch, auch wenn die App direkt danach endet)
    const browserClose = this.o.mode === 'profile' && conn && !conn.closed ? conn.send('Browser.close', {}, undefined, 3_000).catch(() => {}) : null
    // Chrome des Nutzers: alle eigenen Tabs gleichzeitig schließen (Electron wartet bei will-quit nicht)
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
