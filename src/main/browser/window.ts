// Electron-Teil des eingebauten Browsers: ein eigenes BrowserWindow je Thread (ohne Thread: je Projekt).
// Abgeschottet von der App-Oberfläche: eigene Sitzung (persist:leitstand-browser), kein Preload, kein Node,
// Sandbox an, keine Dialoge, keine Downloads, keine Geräte-/Standort-/Mitteilungs-Rechte.
//
// Warum je Thread und nicht je Projekt: Threads laufen gleichzeitig; teilten sie sich ein Fenster, würden sie sich
// gegenseitig die Seite unter den Füßen wegnavigieren und Refs ungültig machen. Anmeldungen (Cookies) teilen sich
// trotzdem alle über die gemeinsame Sitzung, sodass sich der Nutzer nur einmal anmelden muss.
// Ausnahme „Netzwerk: ablehnen“: solche Fenster laufen in einer eigenen Offline-Sitzung (siehe sessionFor).
import { BrowserWindow, session, type Session } from 'electron'
import type { BrowserDriver, CaptureResult, PageState, WindowOptions } from './driver'
import { decideRequest } from './request-policy'
import type { UiEvent } from '@shared/types'
import { internal } from '../bus'
import { isOfflineRequestAllowed as isOfflineSafe } from './service'
import { ISOLATED_WORLD_ID } from './snapshot'

export const BROWSER_PARTITION = 'persist:leitstand-browser'
/** Sitzung für Projekte mit „Netzwerk: ablehnen“ (nur im Speicher). */
export const OFFLINE_PARTITION = 'leitstand-browser-offline'
/**
 * Proxy der Offline-Sitzung: nicht erreichbar. Loopback (localhost, *.localhost, 127.x, ::1) führt Chromium von sich aus
 * am Proxy vorbei. Zusammen mit der WebRTC-Richtlinie „disable_non_proxied_udp“ muss WebRTC dann auch TCP (TURN über
 * TCP) über diesen Proxy schicken – live geprüft: ohne Proxy baute TURN/TCP trotz Richtlinie eine Verbindung nach draußen auf.
 */
const DEAD_PROXY = 'http://127.0.0.1:1'
const SCREENSHOT_WIDTH = 1024
const THUMB_WIDTH = 320

interface Entry {
  win: BrowserWindow
  opts: WindowOptions
  blocked: string | null
  /** Läuft in der Offline-Sitzung. */
  offline: boolean
  /** Zuletzt gesetzte WebRTC-Richtlinie. */
  webrtc?: WebRtcPolicy
}

type WebRtcPolicy = 'default' | 'disable_non_proxied_udp'

/** Projekt des Fensters steht auf „ablehnen“? Bei Fehler: ja. */
function wantsOffline(opts: WindowOptions): boolean {
  try {
    return !!opts.isNetworkDenied?.()
  } catch {
    return true
  }
}

/**
 * WebRTC (STUN/TURN, ICE) läuft an webRequest vorbei. Bei „Netzwerk: ablehnen“ daher „disable_non_proxied_udp“
 * (kein UDP ohne Proxy; TCP nur über den toten Proxy der Offline-Sitzung). Neu bestimmt beim Anlegen, bei jedem Laden
 * und je Anfrage. Wechselt das Recht auf „ablehnen“, während ein Fenster in der normalen Sitzung offen ist, sperrt die
 * Richtlinie UDP sofort; TURN über TCP erst, wenn browser_open das Fenster in der Offline-Sitzung neu anlegt.
 */
function applyWebRtcPolicy(e: Entry): void {
  if (e.win.isDestroyed()) return
  const want: WebRtcPolicy = e.offline || wantsOffline(e.opts) ? 'disable_non_proxied_udp' : 'default'
  if (e.webrtc === want) return
  e.win.webContents.setWebRTCIPHandlingPolicy(want)
  e.webrtc = want
}

const windows = new Map<string, Entry>()
const sessions = new Map<boolean, { s: Session; ready: Promise<void> }>()

function sessionFor(offline: boolean): { s: Session; ready: Promise<void> } {
  const known = sessions.get(offline)
  if (known) return known
  const s = session.fromPartition(offline ? OFFLINE_PARTITION : BROWSER_PARTITION)
  // Keine Kamera, kein Mikrofon, kein Standort, keine Mitteilungen, kein Zwischenablage-Lesen
  s.setPermissionRequestHandler((_wc, _perm, cb) => cb(false))
  s.setPermissionCheckHandler(() => false)
  s.setDevicePermissionHandler(() => false)
  // Keine Downloads ohne den Nutzer
  s.on('will-download', (e) => e.preventDefault())
  // Normales Chrome-Kennzeichen, sonst sperren manche Seiten "Electron" aus
  s.setUserAgent(s.getUserAgent().replace(/\s(Electron|leitstand)\/\S+/gi, ''))
  // Alle Anfragen (auch Bilder, Skripte, fetch, XHR, WebSocket, Unterrahmen) gegen das Fenster prüfen, aus dem sie kommen.
  // Die Sitzung teilen sich mehrere Fenster; zugeordnet wird über webContentsId. Fehler → sperren.
  s.webRequest.onBeforeRequest((details, cb) => {
    let ok = false
    try {
      ok = (!offline || isOfflineSafe(details.url)) && requestAllowed(offline, details.webContentsId, details.url)
    } catch {
      ok = false
    }
    cb({ cancel: !ok })
  })
  const ready = offline
    ? s.setProxy({ proxyRules: DEAD_PROXY, proxyBypassRules: '' }).catch((err: unknown) => {
        // nicht dauerhaft merken: nächster Versuch richtet die Sitzung neu ein
        sessions.delete(offline)
        throw new Error(`Offline-Sitzung für „Netzwerk: ablehnen“ nicht einrichtbar (Proxy): ${err instanceof Error ? err.message : String(err)}`)
      })
    : Promise.resolve()
  const entry = { s, ready }
  sessions.set(offline, entry)
  watchPermissionChanges()
  return entry
}

let watching = false
/**
 * Wechselt ein Projekt auf „Netzwerk: ablehnen“ (savePermissions → project.updated), werden seine Fenster in der
 * normalen Sitzung sofort geschlossen – sonst bliebe dort bis zum nächsten browser_open WebRTC über TCP (TURN) offen.
 */
function watchPermissionChanges(): void {
  if (watching) return
  watching = true
  internal.on('ui', (ev: UiEvent) => {
    if (ev.type !== 'project.updated' || !('projectId' in ev)) return
    for (const e of [...windows.values()])
      if (!e.win.isDestroyed() && !e.offline && e.opts.projectId === ev.projectId && wantsOffline(e.opts)) e.win.destroy() // destroy: beforeunload der Seite darf das Schließen nicht verhindern
  })
}

/**
 * Anfrage aus Fenster `webContentsId` der Sitzung `offline` erlaubt? Zuordnung und Rückfall in request-policy.ts.
 * Rückfall ohne Zuordnung (Service Worker gehören zur Partition) je Sitzung: offline ohnehin nur Lokales (Prüfung im
 * Handler); in der normalen Sitzung nur gesperrt, wenn dort gerade ein Fenster eines „ablehnen“-Projekts offen ist.
 */
function requestAllowed(offline: boolean, webContentsId: number | undefined, url: string): boolean {
  const live = [...windows.values()].filter((e) => !e.win.isDestroyed() && e.offline === offline)
  const owner = live.find((e) => e.win.webContents.id === webContentsId)
  if (owner) applyWebRtcPolicy(owner)
  return decideRequest(
    live.map((e) => ({ webContentsId: e.win.webContents.id, isRequestAllowed: (u: string) => e.opts.isRequestAllowed?.(u) ?? true })),
    webContentsId,
    url,
    () => true
  )
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string, onTimeout?: () => void): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  return Promise.race([
    p,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => {
        onTimeout?.()
        reject(new Error(`${what}: Zeitüberschreitung nach ${Math.round(ms / 1000)} s`))
      }, ms)
    })
  ]).finally(() => clearTimeout(timer))
}

function stateOf(e: Entry): PageState {
  const wc = e.win.webContents
  return { url: wc.getURL(), title: wc.getTitle() }
}

function getEntry(key: string): Entry {
  const e = windows.get(key)
  if (!e || e.win.isDestroyed()) throw new Error('Kein Browser-Fenster offen. Zuerst browser_open aufrufen.')
  return e
}

function createEntry(opts: WindowOptions, offline: boolean): Entry {
  const win = new BrowserWindow({
    width: 1200,
    height: 860,
    minWidth: 480,
    minHeight: 360,
    show: false,
    title: opts.title,
    backgroundColor: '#FFFFFF',
    webPreferences: {
      session: sessionFor(offline).s,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
      disableDialogs: true,
      navigateOnDragDrop: false,
      spellcheck: false
    }
  })
  const entry: Entry = { win, opts, blocked: null, offline }
  const wc = win.webContents
  applyWebRtcPolicy(entry)
  wc.on('did-start-navigation', () => applyWebRtcPolicy(entry))

  // Nur Websites mit Erlaubnis in der Hauptseite; Unterrahmen (Werbung, Einbettungen) bleiben unberührt.
  wc.on('will-navigate', (ev) => {
    if (ev.isMainFrame && !entry.opts.isUrlAllowed(ev.url)) {
      ev.preventDefault()
      entry.blocked = ev.url
    }
  })
  wc.on('will-redirect', (ev) => {
    if (ev.isMainFrame && !entry.opts.isUrlAllowed(ev.url)) {
      ev.preventDefault()
      entry.blocked = ev.url
    }
  })
  // Neue Fenster: im selben Fenster öffnen, wenn erlaubt; sonst blockieren
  wc.setWindowOpenHandler(({ url }) => {
    if (entry.opts.isUrlAllowed(url)) void wc.loadURL(url).catch(() => {})
    else entry.blocked = url
    return { action: 'deny' }
  })
  wc.on('page-title-updated', (ev, title) => {
    ev.preventDefault()
    if (!win.isDestroyed()) win.setTitle(title ? `${entry.opts.title} — ${title}` : entry.opts.title)
  })
  win.on('closed', () => {
    if (windows.get(opts.key) === entry) windows.delete(opts.key)
    entry.opts.onClosed()
  })
  windows.set(opts.key, entry)
  // Sichtbar, aber ohne der App den Fokus zu stehlen
  win.showInactive()
  return entry
}

/** Wartet auf das Ende einer laufenden Navigation (oder kurz, ob eine beginnt). */
function settleEntry(e: Entry, timeoutMs: number, startWaitMs = 700): Promise<PageState> {
  const wc = e.win.webContents
  return new Promise<PageState>((resolve) => {
    let done = false
    const finish = () => {
      if (done) return
      done = true
      clearTimeout(startTimer)
      clearTimeout(hardTimer)
      wc.off('did-stop-loading', finish)
      wc.off('did-start-loading', started)
      resolve(e.win.isDestroyed() ? { url: '', title: '' } : stateOf(e))
    }
    const started = () => clearTimeout(startTimer)
    const startTimer = setTimeout(() => {
      if (!wc.isLoading()) finish()
    }, startWaitMs)
    const hardTimer = setTimeout(finish, timeoutMs)
    wc.on('did-stop-loading', finish)
    wc.on('did-start-loading', started)
    if (wc.isLoading()) clearTimeout(startTimer)
  })
}

async function load(e: Entry, url: string, timeoutMs: number): Promise<PageState> {
  const wc = e.win.webContents
  e.blocked = null
  try {
    await withTimeout(wc.loadURL(url), timeoutMs, 'Laden', () => wc.stop())
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    // Blockierte Weiterleitung (keine Erlaubnis): Fehler, den Hinweis ergänzt service.ts. ERR_ABORTED: Seite hat selbst weiternavigiert.
    // Zeitüberschreitung mit schon sichtbarer Seite: gilt als geladen (langsame Werbung o. Ä.).
    const committed = wc.getURL() && wc.getURL() !== 'about:blank'
    if (e.blocked) throw new Error('Weiterleitung blockiert')
    if (/ERR_ABORTED|\(-3\)/.test(msg) && committed) {
      // weiter
    } else if (/Zeitüberschreitung/.test(msg) && committed) {
      // weiter
    } else throw new Error(msg.replace(/^Error invoking remote method[^:]*: /, ''))
  }
  return stateOf(e)
}

/**
 * capturePage scheitert unter macOS mit „Current display surface not available“, wenn das Fenster per showInactive
 * gezeigt wurde, während die App kein aktives Fenster hat. Dann: kurz warten und erneut, zuletzt das Fenster
 * sichtbar nach vorn holen und den Fokus danach zurückgeben.
 */
async function captureWithFallback(e: Entry): Promise<Electron.NativeImage> {
  const wc = e.win.webContents
  try {
    return await withTimeout(wc.capturePage(), 10_000, 'Bildschirmfoto')
  } catch (err) {
    if (!/display surface/i.test(err instanceof Error ? err.message : String(err))) throw err
  }
  await new Promise((r) => setTimeout(r, 400))
  try {
    return await withTimeout(wc.capturePage(), 10_000, 'Bildschirmfoto')
  } catch (err) {
    if (!/display surface/i.test(err instanceof Error ? err.message : String(err))) throw err
  }
  const prev = BrowserWindow.getFocusedWindow()
  // Test-Instanz: nicht nach vorn holen
  if (process.env.LEITSTAND_TEST === '1') e.win.showInactive()
  else e.win.show()
  await new Promise((r) => setTimeout(r, 300))
  try {
    return await withTimeout(wc.capturePage(), 10_000, 'Bildschirmfoto')
  } finally {
    if (prev && prev !== e.win && !prev.isDestroyed()) prev.focus()
  }
}

export const electronBrowserDriver: BrowserDriver = {
  async open(opts, url, timeoutMs) {
    const offline = wantsOffline(opts)
    await sessionFor(offline).ready
    // erst nach dem await lesen: parallele open() für denselben Key sollen kein zweites Fenster anlegen
    let e = windows.get(opts.key)
    // Recht geändert, seit das Fenster offen ist → in der passenden Sitzung neu anlegen
    if (e && !e.win.isDestroyed() && e.offline !== offline) {
      const old = e
      windows.delete(opts.key)
      old.opts = { ...old.opts, onClosed: () => {} }
      old.win.destroy()
      e = undefined
    }
    if (!e || e.win.isDestroyed()) e = createEntry(opts, offline)
    else e.opts = opts
    applyWebRtcPolicy(e)
    return load(e, url, timeoutMs)
  },
  has(key) {
    const e = windows.get(key)
    return !!e && !e.win.isDestroyed()
  },
  state(key) {
    const e = windows.get(key)
    return e && !e.win.isDestroyed() ? stateOf(e) : null
  },
  async evaluate<T>(key: string, script: string, timeoutMs: number): Promise<T> {
    const e = getEntry(key)
    // Läuft gerade eine Navigation, erst abwarten – sonst landet das Skript im alten Dokument
    if (e.win.webContents.isLoading()) await settleEntry(e, timeoutMs, 0)
    return (await withTimeout(e.win.webContents.executeJavaScriptInIsolatedWorld(ISOLATED_WORLD_ID, [{ code: script }], true), timeoutMs, 'Skript')) as T
  },
  async insertText(key, text) {
    await getEntry(key).win.webContents.insertText(text)
  },
  async pressEnter(key) {
    const wc = getEntry(key).win.webContents
    wc.sendInputEvent({ type: 'keyDown', keyCode: 'Return' })
    wc.sendInputEvent({ type: 'char', keyCode: '\r' })
    wc.sendInputEvent({ type: 'keyUp', keyCode: 'Return' })
  },
  settle(key, timeoutMs) {
    return settleEntry(getEntry(key), timeoutMs)
  },
  async goBack(key, timeoutMs) {
    const e = getEntry(key)
    const h = e.win.webContents.navigationHistory
    if (!h.canGoBack()) return null
    h.goBack()
    return settleEntry(e, timeoutMs, 300)
  },
  async capture(key): Promise<CaptureResult> {
    const e = getEntry(key)
    const img = await captureWithFallback(e)
    if (img.isEmpty()) throw new Error('Bildschirmfoto ist leer (Fenster minimiert?)')
    const size = img.getSize()
    const big = size.width > SCREENSHOT_WIDTH ? img.resize({ width: SCREENSHOT_WIDTH, quality: 'good' }) : img
    const thumb = img.resize({ width: THUMB_WIDTH, quality: 'good' })
    const out = big.getSize()
    return {
      pngBase64: big.toPNG().toString('base64'),
      thumbnailDataUrl: `data:image/jpeg;base64,${thumb.toJPEG(70).toString('base64')}`,
      width: out.width,
      height: out.height
    }
  },
  takeBlocked(key) {
    const e = windows.get(key)
    if (!e) return null
    const b = e.blocked
    e.blocked = null
    return b
  },
  focus(key) {
    const e = windows.get(key)
    if (!e || e.win.isDestroyed()) return false
    if (e.win.isMinimized()) e.win.restore()
    e.win.show()
    e.win.focus()
    return true
  },
  close(key) {
    const e = windows.get(key)
    if (e && !e.win.isDestroyed()) e.win.close()
    windows.delete(key)
  }
}
