// Electron part of the built-in browser: a separate BrowserWindow per thread (without a thread: per project).
// Sealed off from the app UI: its own session (persist:leitstand-browser), no preload, no Node,
// sandbox on, no dialogs, no downloads, no device/location/notification permissions.
//
// Why per thread and not per project: threads run concurrently; if they shared a window, they would
// navigate the page out from under each other and invalidate refs. Sign-ins (cookies) are still
// shared by all via the common session, so the user only has to sign in once.
// Exception "Network: deny": such windows run in a separate offline session (see sessionFor).
import { BrowserWindow, session, type Session } from 'electron'
import type { BrowserDriver, CaptureResult, PageState, WindowOptions } from './driver'
import { decideRequest } from './request-policy'
import type { UiEvent } from '@shared/types'
import { internal } from '../bus'
import { isOfflineRequestAllowed as isOfflineSafe } from './service'
import { ISOLATED_WORLD_ID } from './snapshot'

export const BROWSER_PARTITION = 'persist:leitstand-browser'
/** Session for projects with "Network: deny" (in memory only). */
export const OFFLINE_PARTITION = 'leitstand-browser-offline'
/**
 * Proxy of the offline session: unreachable. Chromium routes loopback (localhost, *.localhost, 127.x, ::1) past
 * the proxy on its own. Together with the WebRTC policy "disable_non_proxied_udp", WebRTC must then also send TCP (TURN over
 * TCP) through this proxy – verified live: without the proxy, TURN/TCP opened a connection to the outside despite the policy.
 */
const DEAD_PROXY = 'http://127.0.0.1:1'
const SCREENSHOT_WIDTH = 1024
const THUMB_WIDTH = 320

interface Entry {
  win: BrowserWindow
  opts: WindowOptions
  blocked: string | null
  /** Runs in the offline session. */
  offline: boolean
  /** Zuletzt gesetzte WebRTC-Richtlinie. */
  webrtc?: WebRtcPolicy
}

type WebRtcPolicy = 'default' | 'disable_non_proxied_udp'

/** Is the window's project set to "deny"? On error: yes. */
function wantsOffline(opts: WindowOptions): boolean {
  try {
    return !!opts.isNetworkDenied?.()
  } catch {
    return true
  }
}

/**
 * WebRTC (STUN/TURN, ICE) bypasses webRequest. With "Network: deny" therefore "disable_non_proxied_udp"
 * (no UDP without a proxy; TCP only via the dead proxy of the offline session). Determined anew on creation, on every load
 * and per request. If the permission switches to "deny" while a window in the normal session is open, the
 * policy blocks UDP immediately; TURN over TCP only once browser_open recreates the window in the offline session.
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
  // No camera, no microphone, no location, no notifications, no clipboard reading
  s.setPermissionRequestHandler((_wc, _perm, cb) => cb(false))
  s.setPermissionCheckHandler(() => false)
  s.setDevicePermissionHandler(() => false)
  // No downloads without the user
  s.on('will-download', (e) => e.preventDefault())
  // Normal Chrome user agent, otherwise some sites lock out "Electron"
  s.setUserAgent(s.getUserAgent().replace(/\s(Electron|leitstand)\/\S+/gi, ''))
  // Check all requests (including images, scripts, fetch, XHR, WebSocket, subframes) against the window they come from.
  // Several windows share the session; mapping is via webContentsId. Error → block.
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
        // don't remember permanently: the next attempt sets up the session anew
        sessions.delete(offline)
        throw new Error(`Could not set up the offline session for "Network: deny" (proxy): ${err instanceof Error ? err.message : String(err)}`)
      })
    : Promise.resolve()
  const entry = { s, ready }
  sessions.set(offline, entry)
  watchPermissionChanges()
  return entry
}

let watching = false
/**
 * If a project switches to "Network: deny" (savePermissions → project.updated), its windows in the
 * normal session are closed immediately – otherwise WebRTC over TCP (TURN) would stay open there until the next browser_open.
 */
function watchPermissionChanges(): void {
  if (watching) return
  watching = true
  internal.on('ui', (ev: UiEvent) => {
    if (ev.type !== 'project.updated' || !('projectId' in ev)) return
    for (const e of [...windows.values()])
      if (!e.win.isDestroyed() && !e.offline && e.opts.projectId === ev.projectId && wantsOffline(e.opts)) e.win.destroy() // destroy: the page's beforeunload must not prevent closing
  })
}

/**
 * Is a request from window `webContentsId` of session `offline` allowed? Mapping and fallback in request-policy.ts.
 * Fallback without a mapping (service workers belong to the partition) per session: offline only local anyway (check in the
 * handler); in the normal session only blocked if a window of a "deny" project is currently open there.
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
        reject(new Error(`${what}: timeout after ${Math.round(ms / 1000)} s`))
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
  if (!e || e.win.isDestroyed()) throw new Error('No browser window open. Call browser_open first.')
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

  // Only websites with permission in the main page; subframes (ads, embeds) stay untouched.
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
  // New windows: open in the same window if allowed; otherwise block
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
  // Visible, but without stealing the app's focus
  win.showInactive()
  return entry
}

/** Waits for a running navigation to end (or briefly for one to begin). */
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
    // Blocked redirect (no permission): error, service.ts adds the hint. ERR_ABORTED: the page navigated on by itself.
    // Timeout with the page already visible: counts as loaded (slow ads or the like).
    const committed = wc.getURL() && wc.getURL() !== 'about:blank'
    if (e.blocked) throw new Error('Redirect blocked')
    if (/ERR_ABORTED|\(-3\)/.test(msg) && committed) {
      // weiter
    } else if (/Zeitüberschreitung/.test(msg) && committed) {
      // weiter
    } else throw new Error(msg.replace(/^Error invoking remote method[^:]*: /, ''))
  }
  return stateOf(e)
}

/**
 * On macOS capturePage fails with "Current display surface not available" if the window was shown via showInactive
 * while the app has no active window. Then: wait briefly and retry, finally bring the window
 * visibly to the front and give the focus back afterwards.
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
  // Test instance: don't bring to the front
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
    // read only after the await: parallel open() calls for the same key must not create a second window
    let e = windows.get(opts.key)
    // Permission changed since the window was opened → recreate it in the matching session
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
    // If a navigation is running, wait for it first – otherwise the script ends up in the old document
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
    if (img.isEmpty()) throw new Error('Screenshot is empty (window minimized?)')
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
