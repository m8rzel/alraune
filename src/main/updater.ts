// Updates der Mac-App aus dem Hetzner-Bucket (electron-updater, Anbieter „generic“).
// Die CI legt dort updates/latest-mac.yml und die ZIP der signierten App ab (.github/workflows/release-mac.yml);
// die Adresse steht in electron-builder.yml (publish) und landet beim Paketieren in app-update.yml.
//
// Ablauf: Prüfen kurz nach dem Start und danach alle 30 Minuten, Laden im Hintergrund.
// Ist ein Update kurz nach dem Start fertig geladen und läuft kein Thread, startet die App sofort neu (gewünscht: „App öffnen = neueste Version“).
// Später geladene Updates warten auf „Neu starten“ (Sidebar, Einstellungen) oder werden beim Beenden eingespielt.
//
// Wichtig: Der Hauptprozess ist ESM („type“: „module“). electron-updater ist CommonJS und legt autoUpdater als Getter an;
// den erkennt Node beim ESM-Import nicht als benannten Export. `const { autoUpdater } = await import(...)` ergibt daher
// undefined (bis 0.1.16 der Grund, warum gar nichts geprüft wurde) – autoUpdater kommt aus dem default-Export.
import { app } from 'electron'
import type { UpdateState } from '@shared/ipc'
import { emitUi } from './bus'
import { handle } from './ipc/handle'
import { runningCount } from './threads/manager'
import { t as tr } from '@shared/i18n'

type AutoUpdater = typeof import('electron-updater').autoUpdater

const FIRST_CHECK_MS = 5_000
const INTERVAL_MS = 30 * 60_000
/** Bis hierhin nach dem Start installiert ein fertiges Update ohne Rückfrage */
const STARTUP_WINDOW_MS = 3 * 60_000
/** Länger darf eine Prüfung nicht hängen, sonst bleibt „Suche …“ für immer stehen */
export const CHECK_TIMEOUT_MS = 60_000

let state: UpdateState = { status: 'idle', current: app.getVersion() }
let updater: AutoUpdater | null = null
let startedAt = Date.now()
let checking: Promise<UpdateState> | null = null

function set(patch: Partial<UpdateState>): void {
  state = { ...state, ...patch, current: app.getVersion() }
  emitUi({ type: 'update.changed' })
}

/** autoUpdater aus dem Modul holen, egal ob als benannter Export (CJS-Aufruf) oder über default (ESM-Import) */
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
    // Updater ließ sich nicht starten: beim Klick sichtbar machen, statt still nichts zu tun
    if (manual) set({ status: 'error', error: state.error ?? tr('The updater is not active'), checkedAt: new Date().toISOString() })
    return state
  }
  const before = state
  set({ status: 'checking', error: undefined })
  try {
    const r = await withTimeout(updater.checkForUpdates(), CHECK_TIMEOUT_MS)
    if (!r) throw new Error(tr('The updater is not active (no update configuration found)'))
    // Ladefehler meldet der error-Listener; die Promise selbst darf nicht unbehandelt bleiben
    r.downloadPromise?.catch(() => {})
    // Die Listener haben den Zustand meist schon gesetzt; falls nicht, hier nachziehen, damit „Suche …“ nicht stehen bleibt
    if (state.status === 'checking') {
      if (r.isUpdateAvailable) set({ status: 'downloading', version: r.updateInfo.version, percent: 0 })
      else set({ status: 'none', version: undefined, checkedAt: new Date().toISOString() })
    }
  } catch (err) {
    const message = (err as Error)?.message ?? String(err)
    console.warn('[update] check failed:', message)
    // ohne Netz im Hintergrund still bleiben; nur beim Klick auf „Nach Updates suchen“ zeigen
    if (manual) set({ status: 'error', error: message, checkedAt: new Date().toISOString() })
    else set({ status: before.status === 'none' ? 'none' : 'idle', error: undefined })
  }
  return state
}

/** Eine Prüfung zur Zeit; ein Klick während einer laufenden Prüfung wartet und prüft dann selbst (eingetragen über check) */
export function check(manual: boolean): Promise<UpdateState> {
  if (checking) {
    return checking.then(() => (manual && state.status !== 'downloading' && state.status !== 'ready' ? check(true) : state))
  }
  checking = runCheck(manual).finally(() => (checking = null))
  return checking
}

function install(): void {
  if (!updater || state.status !== 'ready') return
  // isSilent egal auf macOS; true = App danach wieder öffnen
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
    // nicht mitten in laufender Arbeit neu starten; dann übernimmt der Hinweis „Neu starten“
    if (Date.now() - startedAt < STARTUP_WINDOW_MS && runningCount() === 0) {
      console.log(`[update] ${i.version} downloaded right after start – restarting`)
      setTimeout(install, 1_500)
    }
  })
  // Prüf-Fehler behandelt check(); hier nur ein abgebrochenes Laden
  autoUpdater.on('error', (err) => {
    if (state.status === 'downloading') set({ status: 'error', error: tr('Download failed: {error}', { error: err.message }) })
  })
}

export async function initUpdater(opts: {
  enabled: boolean
  /** nur für Tests: Ersatz für den Import von electron-updater */
  load?: () => Promise<unknown>
  /** nur für Tests: keine Zeitgeber anlegen */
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
