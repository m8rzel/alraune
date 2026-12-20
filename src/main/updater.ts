// Updates der Mac-App aus dem Hetzner-Bucket (electron-updater, Anbieter „generic“).
// Die CI legt dort updates/latest-mac.yml und die ZIP der signierten App ab (.github/workflows/release-mac.yml);
// die Adresse steht in electron-builder.yml (publish) und landet beim Paketieren in app-update.yml.
//
// Ablauf: Prüfen kurz nach dem Start und danach alle 30 Minuten, Laden im Hintergrund.
// Ist ein Update kurz nach dem Start fertig geladen und läuft kein Thread, startet die App sofort neu (gewünscht: „App öffnen = neueste Version“).
// Später geladene Updates warten auf „Neu starten“ (Sidebar, Einstellungen) oder werden beim Beenden eingespielt.
import { app } from 'electron'
import type { UpdateState } from '@shared/ipc'
import { emitUi } from './bus'
import { handle } from './ipc/handle'
import { runningCount } from './threads/manager'

const FIRST_CHECK_MS = 5_000
const INTERVAL_MS = 30 * 60_000
/** Bis hierhin nach dem Start installiert ein fertiges Update ohne Rückfrage */
const STARTUP_WINDOW_MS = 3 * 60_000

let state: UpdateState = { status: 'idle', current: app.getVersion() }
let updater: typeof import('electron-updater').autoUpdater | null = null
const startedAt = Date.now()

function set(patch: Partial<UpdateState>): void {
  state = { ...state, ...patch, current: app.getVersion() }
  emitUi({ type: 'update.changed' })
}

async function check(manual: boolean): Promise<UpdateState> {
  if (!updater) return state
  if (state.status === 'downloading' || state.status === 'ready') return state
  set({ status: 'checking', error: undefined })
  try {
    const r = await updater.checkForUpdates()
    // Ladefehler meldet der error-Listener; die Promise selbst darf nicht unbehandelt bleiben
    r?.downloadPromise?.catch(() => {})
  } catch (err) {
    // ohne Netz still bleiben; nur beim Klick auf „Nach Updates suchen“ zeigen
    set({ status: manual ? 'error' : 'idle', error: (err as Error).message, checkedAt: new Date().toISOString() })
  }
  return state
}

function install(): void {
  if (!updater || state.status !== 'ready') return
  // isSilent egal auf macOS; true = App danach wieder öffnen
  updater.quitAndInstall(false, true)
}

export async function initUpdater(opts: { enabled: boolean }): Promise<void> {
  handle('update.state', () => state)
  handle('update.check', () => check(true))
  handle('update.install', () => install())
  if (!opts.enabled || !app.isPackaged) {
    state = { status: 'unsupported', current: app.getVersion() }
    return
  }
  const { autoUpdater } = await import('electron-updater')
  updater = autoUpdater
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
      console.log(`[update] ${i.version} direkt nach dem Start geladen – starte neu`)
      setTimeout(install, 1_500)
    }
  })
  // Prüf-Fehler behandelt check(); hier nur ein abgebrochenes Laden
  autoUpdater.on('error', (err) => state.status === 'downloading' && set({ status: 'error', error: err.message }))
  setTimeout(() => void check(false), FIRST_CHECK_MS)
  setInterval(() => void check(false), INTERVAL_MS).unref()
}
