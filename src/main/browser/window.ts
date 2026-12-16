// Electron-Teil des eingebauten Browsers: ein eigenes BrowserWindow je Thread (ohne Thread: je Projekt).
// Abgeschottet von der App-Oberfläche: eigene Sitzung (persist:leitstand-browser), kein Preload, kein Node,
// Sandbox an, keine Dialoge, keine Downloads, keine Geräte-/Standort-/Mitteilungs-Rechte.
//
// Warum je Thread und nicht je Projekt: Threads laufen gleichzeitig; teilten sie sich ein Fenster, würden sie sich
// gegenseitig die Seite unter den Füßen wegnavigieren und Refs ungültig machen. Anmeldungen (Cookies) teilen sich
// trotzdem alle über die gemeinsame Sitzung, sodass sich der Nutzer nur einmal anmelden muss.
import { BrowserWindow, session, type Session } from 'electron'
import type { BrowserDriver, CaptureResult, PageState, WindowOptions } from './driver'
import { ISOLATED_WORLD_ID } from './snapshot'

export const BROWSER_PARTITION = 'persist:leitstand-browser'
const SCREENSHOT_WIDTH = 1024
const THUMB_WIDTH = 320

interface Entry {
  win: BrowserWindow
  opts: WindowOptions
  blocked: string | null
}

const windows = new Map<string, Entry>()
let sess: Session | null = null

function browserSession(): Session {
  if (sess) return sess
  const s = session.fromPartition(BROWSER_PARTITION)
  // Keine Kamera, kein Mikrofon, kein Standort, keine Mitteilungen, kein Zwischenablage-Lesen
  s.setPermissionRequestHandler((_wc, _perm, cb) => cb(false))
  s.setPermissionCheckHandler(() => false)
  s.setDevicePermissionHandler(() => false)
  // Keine Downloads ohne den Nutzer
  s.on('will-download', (e) => e.preventDefault())
  // Normales Chrome-Kennzeichen, sonst sperren manche Seiten "Electron" aus
  s.setUserAgent(s.getUserAgent().replace(/\s(Electron|leitstand)\/\S+/gi, ''))
  sess = s
  return s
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

function createEntry(opts: WindowOptions): Entry {
  const win = new BrowserWindow({
    width: 1200,
    height: 860,
    minWidth: 480,
    minHeight: 360,
    show: false,
    title: opts.title,
    backgroundColor: '#FFFFFF',
    webPreferences: {
      session: browserSession(),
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
  const entry: Entry = { win, opts, blocked: null }
  const wc = win.webContents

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
  e.win.show()
  await new Promise((r) => setTimeout(r, 300))
  try {
    return await withTimeout(wc.capturePage(), 10_000, 'Bildschirmfoto')
  } finally {
    if (prev && prev !== e.win && !prev.isDestroyed()) prev.focus()
  }
}

export const electronBrowserDriver: BrowserDriver = {
  async open(opts, url, timeoutMs) {
    let e = windows.get(opts.key)
    if (!e || e.win.isDestroyed()) e = createEntry(opts)
    else e.opts = opts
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
