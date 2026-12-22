import { app, BrowserWindow, nativeTheme } from 'electron'
import { openExternal } from './external'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { UI_EVENT_CHANNEL } from '@shared/ipc'
import type { UiEvent } from '@shared/types'
import { DATA_FOLDER_NAME, INTERNAL_NAME, PRODUCT_NAME } from '@shared/brand'
import { MIGRATION_MARKER, migrateUserData, type MigrationResult } from './user-data-migration'
import { handleArtifactProtocol, registerArtifactScheme, urlHasRuntimeManifest } from './artifact-protocol'
import { blockRuntimeNavigation } from './runtime/page-script'
import { registerRuntimeIpc } from './runtime/ipc'
import { installAppMenu } from './app-menu'
import { loadLocale } from './locale'
import { t, tn } from '@shared/i18n'
import { appLinkFromArgv, isOpenAppLink, receiveAppLink } from './app-link'
import { addUiSink, addWindowSink, emitUi } from './bus'
import { initContext } from './context'
import { registerBrowserIpc } from './browser/ipc'
import { registerSimulatorIpc } from './simulator/ipc'
import { registerCoordinatorIpc } from './coordinator/ipc'
import { registerHandoffIpc } from './handoff/ipc'
import { registerHubIpc } from './hub/ipc'
import { registerSyncIpc } from './sync/ipc'
import { initUpdater } from './updater'
import { setSyncAppVersion } from './sync/client'
import { registerHarnessLoginIpc } from './harness/login-ipc'
import { stopScheduler } from './hub/scheduler'
import { registerDictationIpc } from './dictation/ipc'
import { registerCoreIpc } from './ipc/core'
import { registerUiIpc } from './ipc/ui'
import { handleAttachmentProtocol, registerAttachmentsIpc } from './ipc/attachments'
import { registerSearchIpc } from './ipc/search'
import { registerLocationsIpc } from './locations/ipc'
import { registerPhase2Ipc } from './permissions/ipc'
import { registerProjectToolsIpc } from './projects/ipc'
import { registerReviewIpc } from './review/ipc'
import { registerGithubIpc } from './github/ipc'
import { registerFilesIpc } from './threads/files-ipc'
import { registerThreadIpc } from './threads/ipc'
import { registerIncognitoIpc } from './incognito/ipc'
import { endAllIncognito, incognitoCount } from './incognito/chat'
import { appWindows, closeHelpers } from './windows'
import { LOGIN_ENV_COMMAND, loginEnv } from './login-env'
import { rememberRunningAtQuit } from './threads/interrupted'
import { discardWarmRuns, hasPendingNewChat, runningCount, stopAllThreads, warmRunCount } from './threads/manager'
import { closeAllPtys } from './threads/pty'
import { closeAllBridgeSessions } from './hub/connector-bridge'

// Sichtbar heißt die App PRODUCT_NAME (Bundle-Name, zuvor „Konrad“ und „Leitstand“). Der App-Name bleibt „leitstand“:
// gleicher Schlüsselbund-Eintrag („leitstand Safe Storage“) wie vor der Umbenennung, sonst wären verschlüsselte Werte
// nicht mehr lesbar. Der Datenordner heißt seit 0.2 DATA_FOLDER_NAME; beim ersten Start wird der alte kopiert
// (user-data-migration.ts). Muss vor allem anderen passieren (DB, Server, Brücke, Sitzungen/Partitionen, Einzel-Instanz-Sperre).
let dataMigration: MigrationResult | null = null
if (app.isPackaged) {
  app.setName(INTERNAL_NAME)
  if (!process.env.LEITSTAND_DATA_DIR) {
    dataMigration = migrateUserData({ appData: app.getPath('appData'), from: INTERNAL_NAME, to: DATA_FOLDER_NAME })
    if (dataMigration.status === 'failed') console.error('[data folder] move failed, the old folder stays in use:', dataMigration.error)
    app.setPath('userData', dataMigration.userData)
  } else app.setPath('userData', join(app.getPath('appData'), INTERNAL_NAME))
} else if (!process.env.LEITSTAND_DATA_DIR && existsSync(join(app.getPath('appData'), DATA_FOLDER_NAME, MIGRATION_MARKER))) {
  // Entwicklung: zieht nicht selbst um (die gepackte App könnte gerade laufen), nimmt aber den umgezogenen Ordner
  app.setPath('userData', join(app.getPath('appData'), DATA_FOLDER_NAME))
}
// Zweite Instanz für Tests/Gerätewechsel: LEITSTAND_DATA_DIR=/pfad npm run dev
const dataDir = process.env.LEITSTAND_DATA_DIR || join(app.getPath('userData'), 'data')
// Prüfhilfe für den Umbenennungs-Test: zeigt, welchen Namen und Datenordner die App nimmt, und endet sofort (öffnet nichts)
if (process.env.LEITSTAND_PRINT_PATHS === '1') {
  process.stdout.write(JSON.stringify({ name: app.getName(), userData: app.getPath('userData'), dataDir, packaged: app.isPackaged }) + '\n')
  app.exit(0)
}
if (process.env.LEITSTAND_DATA_DIR) app.setPath('userData', join(process.env.LEITSTAND_DATA_DIR, 'electron'))

registerArtifactScheme()
adoptLoginShellPath()

/**
 * Aus dem Finder gestartet erbt die App nur einen kargen PATH; die CLIs (claude, codex, gemini, opencode, grok)
 * liegen aber oft in Ordnern, die erst die Login-Shell setzt. Deshalb deren PATH einmal übernehmen, ebenso den Ort des Android SDK.
 */
function adoptLoginShellPath(): void {
  // Linux: aus dem Startmenü gestartet fehlt ebenso, was erst .zshrc/.bashrc setzt; Windows hat keinen Login-Shell-PATH
  if (process.platform === 'win32' || !app.isPackaged) return
  try {
    const shellBin = process.env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash')
    const out = execFileSync(shellBin, ['-ilc', LOGIN_ENV_COMMAND], { encoding: 'utf8', timeout: 5000 })
    Object.assign(process.env, loginEnv(out, process.env))
  } catch (err) {
    console.warn('[start] login shell PATH not readable:', err)
  }
}

/**
 * alraune://link/… (Lese-Links aus der Web-Ansicht): Adresse prüfen, Fenster nach vorn, „Mit mir geteilt“ füllt sie vor.
 * Registriert wird das Schema ausschließlich im Paket (electron-builder `protocols`); hier nie setAsDefaultProtocolClient –
 * sonst lenkte eine Entwicklungs- oder Test-Instanz die Links der installierten App auf sich um.
 * macOS liefert die Adresse per open-url (auch beim Kaltstart, vor whenReady); Windows/Linux als Befehlszeile, bei
 * laufender App an die erste Instanz (second-instance) – die Sperre dafür nur im Paket und nie in einer Test-Instanz.
 */
function installAppLinkHandlers(): void {
  const front = (): void => {
    if (!app.isReady() || IS_TEST_INSTANCE) return
    const win = [...mainWindows].find((w) => !w.isDestroyed())
    if (!win) return void createWindow()
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }
  const deliver = (raw: unknown): void => {
    // alraune://open (Popup der Chrome-Erweiterung): nur nach vorn holen, beim Kaltstart öffnet sich das Fenster ohnehin
    if (isOpenAppLink(raw)) return front()
    receiveAppLink(raw, () => {
      emitUi({ type: 'link.incoming' })
      front()
    })
  }
  app.on('open-url', (e, url) => {
    e.preventDefault()
    deliver(url)
  })
  if (process.platform === 'darwin' || !app.isPackaged || IS_TEST_INSTANCE) return
  if (!app.requestSingleInstanceLock()) {
    app.quit()
    return
  }
  app.on('second-instance', (_e, argv) => {
    const url = appLinkFromArgv(argv)
    if (url) deliver(url)
  })
  const initial = appLinkFromArgv(process.argv)
  if (initial) deliver(initial)
}

function deviceName(): string {
  return process.env.LEITSTAND_DEVICE_NAME || hostname().replace(/\.local$/, '')
}

/** Test-Instanz (LEITSTAND_TEST=1): klar beschriftet, im Hintergrund, ohne Fokus zu stehlen. */
const IS_TEST_INSTANCE = process.env.LEITSTAND_TEST === '1'

/** Hauptfenster (mit Oberfläche); ⌘W fragt nur dort die Oberfläche, andere Fenster schließen direkt. */
const mainWindows = new Set<BrowserWindow>()
installAppLinkHandlers()

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1000,
    minHeight: 640,
    show: false,
    title: IS_TEST_INSTANCE ? `${PRODUCT_NAME} Test` : PRODUCT_NAME,
    // macOS: Ampel mittig in der 48 px hohen Titelleiste; rechts daneben Umschalter, Zurück/Vor, Projekt (TitleBar.tsx).
    // Windows/Linux: normaler Fensterrahmen mit den Knöpfen des Systems, Menüleiste erst mit Alt.
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 16, y: 18 } }
      : { autoHideMenuBar: true }),
    backgroundColor: '#FFFFFF',
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: false,
      nodeIntegration: false,
      // Chromiums PDF-Betrachter für die Anhang-Vorschau (iframe auf leitstand-attachment://)
      plugins: true
    }
  })
  if (IS_TEST_INSTANCE) {
    // Titel aus index.html nicht übernehmen; Fenster ohne Aktivierung zeigen
    win.on('page-title-updated', (e) => e.preventDefault())
    win.once('ready-to-show', () => win.showInactive())
  } else win.once('ready-to-show', () => win.show())
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void openExternal(url)
    return { action: 'deny' }
  })
  // Live-Artefakte: eine Seite mit Manifest darf ihren Rahmen nicht nach außen oder auf ein anderes Artefakt lenken
  win.webContents.on('will-frame-navigate', (e) => {
    if (e.isMainFrame) return
    const from = e.frame?.url
    if (from && blockRuntimeNavigation(from, e.url, urlHasRuntimeManifest(from))) e.preventDefault()
  })
  const off = addUiSink((e) => {
    if (!win.isDestroyed()) win.webContents.send(UI_EVENT_CHANNEL, e)
  })
  const offWin = addWindowSink((e) => {
    if (!win.isDestroyed()) win.webContents.send(UI_EVENT_CHANNEL, e)
  })
  mainWindows.add(win)
  // Nur an dieses Fenster: Vollbild (Titelleiste rückt ohne Ampel nach links), Wischgeste und Maustasten Zurück/Vor
  const toWin = (e: UiEvent) => !win.isDestroyed() && win.webContents.send(UI_EVENT_CHANNEL, e)
  win.on('enter-full-screen', () => toWin({ type: 'window.fullscreen', on: true }))
  win.on('leave-full-screen', () => toWin({ type: 'window.fullscreen', on: false }))
  win.webContents.on('did-finish-load', () => win.isFullScreen() && toWin({ type: 'window.fullscreen', on: true }))
  win.on('swipe', (_e, dir) => (dir === 'left' || dir === 'right') && toWin({ type: 'nav.step', dir: dir === 'right' ? -1 : 1 }))
  win.on('app-command', (_e, cmd) => (cmd === 'browser-backward' || cmd === 'browser-forward') && toWin({ type: 'nav.step', dir: cmd === 'browser-backward' ? -1 : 1 }))
  win.on('closed', () => {
    off()
    offWin()
    mainWindows.delete(win)
    // Letztes Fenster zu (macOS: App läuft weiter): Inkognito-Chats sind damit verlassen
    if (![...mainWindows].some((w) => !w.isDestroyed())) void endAllIncognito()
    // Windows/Linux: ein verstecktes Hilfsfenster hielte sonst window-all-closed und damit das Beenden auf
    if (process.platform !== 'darwin' && !appWindows().length) closeHelpers()
  })
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else win.loadFile(join(__dirname, '../renderer/index.html'))
  return win
}

app.whenReady().then(async () => {
  setSyncAppVersion(app.getVersion())
  // Ungepackt (Entwicklung) zeigt das Dock sonst das Electron-Symbol. Fehlt das Bild (z. B. nur out/ kopiert),
  // darf das den Start nie aufhalten – ein Fehler hier bräche sonst den ganzen whenReady-Block ab.
  const devIcon = join(__dirname, '../../build/icon.png')
  if (!app.isPackaged && !IS_TEST_INSTANCE && process.platform === 'darwin' && existsSync(devIcon)) {
    try {
      app.dock?.setIcon(devIcon)
    } catch (err) {
      console.warn('[app] Dock-Symbol:', (err as Error).message)
    }
  }
  // Test-Instanz: kein Dock-Symbol, holt die App nicht in den Vordergrund
  if (IS_TEST_INSTANCE && process.platform === 'darwin') app.setActivationPolicy('accessory')
  nativeTheme.themeSource = 'light'
  initContext({ dataDir, deviceName: deviceName() })
  // Language before anything shows text (menus, notifications, agent prompts); the UI pushes changes via ui.setLocale
  loadLocale()
  // After loadLocale so the dialog is in the app language
  if (dataMigration?.status === 'failed' && !dataMigration.gaveUp) {
    const retry = dataMigration.attemptsLeft
      ? tn(dataMigration.attemptsLeft, 'The move will be tried again at the next start ({count} more time).', 'The move will be tried again at the next start ({count} more times).')
      : t('The move will not be tried automatically anymore.')
    const detail = `${dataMigration.error ?? ''}\n\n${t('{product} keeps using the previous folder {path}.', { product: PRODUCT_NAME, path: dataMigration.userData })} ${retry}`
    void import('electron').then(({ dialog }) => dialog.showMessageBox({ type: 'warning', message: t('The data folder could not be moved'), detail }))
  }
  handleArtifactProtocol()
  handleAttachmentProtocol()
  registerCoreIpc()
  registerThreadIpc()
  registerIncognitoIpc()
  registerFilesIpc()
  registerCoordinatorIpc()
  registerHandoffIpc()
  registerPhase2Ipc()
  registerBrowserIpc()
  registerSimulatorIpc()
  registerLocationsIpc()
  registerHubIpc()
  registerRuntimeIpc()
  registerGithubIpc()
  registerHarnessLoginIpc()
  registerUiIpc()
  registerAttachmentsIpc()
  registerSearchIpc()
  registerReviewIpc()
  registerProjectToolsIpc()
  registerDictationIpc()
  registerSyncIpc()
  // Linux: nur das AppImage spielt Updates selbst ein; die .deb (ohne APPIMAGE) aktualisiert man mit der neuen .deb
  const selfUpdating = process.platform !== 'linux' || !!process.env.APPIMAGE
  initUpdater({ enabled: !IS_TEST_INSTANCE && selfUpdating }).catch((err) => console.error('[update]', err))
  // Module mit Hintergrunddiensten hängen sich über startServices ein (siehe services/startup.ts)
  const { startServices } = await import('./services/startup')
  await startServices()
  installAppMenu((w) => mainWindows.has(w), () => {
    // „Über …“ auch ohne offenes Fenster: erst ein Hauptfenster zeigen (oder anlegen), dann den Dialog öffnen
    const open = [...mainWindows].find((w) => !w.isDestroyed())
    const win = open ?? createWindow()
    if (open) open.show()
    if (open && !win.webContents.isLoading()) return Promise.resolve()
    // Warten, bis die Oberfläche lauscht; bei Ladefehler oder geschlossenem Fenster nicht ewig hängen bleiben
    return new Promise<void>((resolve) => {
      win.webContents.once('did-finish-load', () => setTimeout(resolve, 300))
      win.webContents.once('did-fail-load', () => resolve())
      win.once('closed', () => resolve())
    })
  })
  createWindow()
  installQuitHook()
  app.on('activate', () => {
    if (appWindows().length === 0) createWindow()
  })
})

/** Beim Beenden Terminals schließen und laufende Threads sauber anhalten (sie lassen sich mit --resume fortsetzen). */
function installQuitHook(): void {
  let quitting = false
  app.on('before-quit', (e) => {
    closeAllPtys()
    stopScheduler()
    // Von Leitstand gestartete stdio-Connectors (und SSE-Verbindungen) beenden
    closeAllBridgeSessions()
    // Auch ohne warme Prozesse: ein vorbereiteter Worktree eines nie gesendeten Chats wird noch weggeräumt
    if (quitting || (runningCount() === 0 && warmRunCount() === 0 && !hasPendingNewChat() && incognitoCount() === 0)) return
    quitting = true
    e.preventDefault()
    // Inkognito-Chats verlassen: Lauf beenden, Sitzungsdateien der Harness und Arbeitsordner löschen
    const incognito = endAllIncognito()
    // Vorgewärmte Harness-Prozesse beenden (samt Temp-Konfiguration), auch wenn gerade nichts läuft
    const warm = discardWarmRuns()
    if (runningCount() === 0) return void Promise.all([warm, incognito]).finally(() => app.quit())
    // Für den Hinweis nach dem Neustart: welche Threads liefen gerade
    rememberRunningAtQuit()
    void Promise.all([warm, incognito, stopAllThreads()]).finally(() => app.quit())
  })
}

app.on('window-all-closed', () => {
  // macOS: App bleibt aktiv, laufende Threads arbeiten weiter.
  if (process.platform !== 'darwin') app.quit()
})
