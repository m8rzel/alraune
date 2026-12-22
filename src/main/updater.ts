// Updates of the Mac app from the Hetzner bucket (electron-updater, provider "generic").
// CI places updates/latest-mac.yml and the ZIP of the signed app there (.github/workflows/release-mac.yml);
// the address is in electron-builder.yml (publish) and ends up in app-update.yml when packaging.
//
// Flow: check shortly after start and then every 30 minutes, download in the background.
// If an update has finished downloading shortly after start and no thread is running, the app restarts immediately (desired: "opening the app = newest version").
// Updates downloaded later wait for "Restart" (sidebar, settings) or are installed on quit.
//
// Important: the main process is ESM ("type": "module"). electron-updater is CommonJS and defines autoUpdater as a getter;
// Node does not recognize that as a named export on ESM import. `const { autoUpdater } = await import(...)` therefore yields
// undefined (until 0.1.16 the reason why nothing was checked at all) – autoUpdater comes from the default export.
import { app } from 'electron'
import type { UpdateState } from '@shared/ipc'
import { emitUi } from './bus'
import { handle } from './ipc/handle'
import { runningCount } from './threads/manager'
import { t as tr } from '@shared/i18n'

type AutoUpdater = typeof import('electron-updater').autoUpdater

const FIRST_CHECK_MS = 5_000
const INTERVAL_MS = 30 * 60_000
/** Up to this point after start, a downloaded update installs without asking */
const STARTUP_WINDOW_MS = 3 * 60_000
/** A check must not hang longer than this, otherwise "Checking …" stays forever */
export const CHECK_TIMEOUT_MS = 60_000

let state: UpdateState = { status: 'idle', current: app.getVersion() }
let updater: AutoUpdater | null = null
let startedAt = Date.now()
let checking: Promise<UpdateState> | null = null

function set(patch: Partial<UpdateState>): void {
  state = { ...state, ...patch, current: app.getVersion() }
  emitUi({ type: 'update.changed' })
}

/** Get autoUpdater from the module, whether as a named export (CJS call) or via default (ESM import) */
export function pickAutoUpdater(mod: unknown): AutoUpdater | null {
  const m = mod as { autoUpdater?: AutoUpdater; default?: { autoUpdater?: AutoUpdater } } | null
  return m?.autoUpdater ?? m?.default?.autoUpdater ?? null
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(tr('no answer from the update server after {seconds} s', { seconds: Math.round(ms / 1000) }))), ms)
    p.then(
      (v) => (clearTimeout(t), resolve(v)),
      (e) => (clearTimeout(t), reject(e))
    )
  })
}

async function runCheck(manual: boolean): Promise<UpdateState> {
  if (state.status === 'unsupported') return state
  if (state.status === 'downloading' || state.status === 'ready') return state
  if (!updater) {
    // The updater could not be started: make it visible on click instead of silently doing nothing
    if (manual) set({ status: 'error', error: state.error ?? tr('The updater is not active'), checkedAt: new Date().toISOString() })
    return state
  }
  const before = state
  set({ status: 'checking', error: undefined })
  try {
    const r = await withTimeout(updater.checkForUpdates(), CHECK_TIMEOUT_MS)
    if (!r) throw new Error(tr('The updater is not active (no update configuration found)'))
    // The error listener reports download errors; the promise itself must not stay unhandled
    r.downloadPromise?.catch(() => {})
    // The listeners have usually set the state already; if not, catch up here so that "Checking …" does not stay
    if (state.status === 'checking') {
      if (r.isUpdateAvailable) set({ status: 'downloading', version: r.updateInfo.version, percent: 0 })
      else set({ status: 'none', version: undefined, checkedAt: new Date().toISOString() })
    }
  } catch (err) {
    const message = (err as Error)?.message ?? String(err)
    console.warn('[update] check failed:', message)
    // without network stay silent in the background; only show it on a click on "Check for updates"
    if (manual) set({ status: 'error', error: message, checkedAt: new Date().toISOString() })
    else set({ status: before.status === 'none' ? 'none' : 'idle', error: undefined })
  }
  return state
}

/** One check at a time; a click during a running check waits and then checks itself (registered via check) */
export function check(manual: boolean): Promise<UpdateState> {
  if (checking) {
    return checking.then(() => (manual && state.status !== 'downloading' && state.status !== 'ready' ? check(true) : state))
  }
  checking = runCheck(manual).finally(() => (checking = null))
  return checking
}

function install(): void {
  if (!updater || state.status !== 'ready') return
  // isSilent does not matter on macOS; true = reopen the app afterwards
  updater.quitAndInstall(false, true)
}

function wire(autoUpdater: AutoUpdater): void {
  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.allowDowngrade = false
  autoUpdater.logger = { info: (m) => console.log('[update]', m), warn: (m) => console.warn('[update]', m), error: (m) => console.error('[update]', m), debug: () => {} }
  autoUpdater.on('update-available', (i) => set({ status: 'downloading', version: i.version, percent: 0 }))
  autoUpdater.on('update-not-available', () => set({ status: 'none', version: undefined, checkedAt: new Date().toISOString() }))
  autoUpdater.on('download-progress', (p) => set({ status: 'downloading', percent: Math.round(p.percent) }))
  autoUpdater.on('update-downloaded', (i) => {
    set({ status: 'ready', version: i.version, percent: 100, checkedAt: new Date().toISOString() })
    // do not restart in the middle of running work; then the "Restart" hint takes over
    if (Date.now() - startedAt < STARTUP_WINDOW_MS && runningCount() === 0) {
      console.log(`[update] ${i.version} downloaded right after start – restarting`)
      setTimeout(install, 1_500)
    }
  })
  // check() handles check errors; here only an aborted download
  autoUpdater.on('error', (err) => {
    if (state.status === 'downloading') set({ status: 'error', error: tr('Download failed: {error}', { error: err.message }) })
  })
}

export async function initUpdater(opts: {
  enabled: boolean
  /** for tests only: substitute for the import of electron-updater */
  load?: () => Promise<unknown>
  /** for tests only: do not create timers */
  timers?: boolean
}): Promise<void> {
  handle('update.state', () => state)
  handle('update.check', () => check(true))
  handle('update.install', () => install())
  startedAt = Date.now()
  updater = null
  if (!opts.enabled || !app.isPackaged) {
    state = { status: 'unsupported', current: app.getVersion() }
    return
  }
  state = { status: 'idle', current: app.getVersion() }
  try {
    const mod = await (opts.load ?? (() => import('electron-updater')))()
    const autoUpdater = pickAutoUpdater(mod)
    if (!autoUpdater) throw new Error('electron-updater liefert keinen autoUpdater')
    wire(autoUpdater)
    updater = autoUpdater
  } catch (err) {
    const message = (err as Error)?.message ?? String(err)
    console.error('[update] updater could not be started:', message)
    set({ status: 'error', error: tr('The updater could not be started: {error}', { error: message }) })
    return
  }
  if (opts.timers === false) return
  setTimeout(() => void check(false), FIRST_CHECK_MS)
  setInterval(() => void check(false), INTERVAL_MS).unref()
}
