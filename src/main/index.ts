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
import { installContextMenu } from './context-menu'
import { loadLocale } from './locale'
import { t, tn } from '@shared/i18n'
import { appLinkFromArgv, isOpenAppLink, receiveAppLink } from './app-link'
import { addUiSink, addWindowSink, emitUi } from './bus'
import { initContext } from './context'
import { installKillShims } from './permissions/kill-guard'
import { registerBrowserIpc } from './browser/ipc'
import { registerSimulatorIpc } from './simulator/ipc'
import { registerCoordinatorIpc } from './coordinator/ipc'
import { registerRunaIpc } from './runa/ipc'
import { registerHandoffIpc } from './handoff/ipc'
import { registerHubIpc } from './hub/ipc'
import { registerSyncIpc } from './sync/ipc'
import { initUpdater } from './updater'
import { setSyncAppVersion } from './sync/client'
import { registerHarnessAccountsIpc } from './harness/accounts-ipc'
import { registerHarnessLoginIpc } from './harness/login-ipc'
import { stopScheduler } from './hub/scheduler'
import { registerDictationIpc } from './dictation/ipc'
import { registerBuddyIpc } from './buddy/ipc'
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
import { waitingForConnection } from './threads/reconnect'
import { closeAllPtys } from './threads/pty'
import { closeAllBridgeSessions } from './hub/connector-bridge'

// Visibly the app is called PRODUCT_NAME (bundle name, previously "Konrad" and "Leitstand"). The app name stays "leitstand":
// the same keychain entry ("leitstand Safe Storage") as before the rename, otherwise encrypted values would
// no longer be readable. Since 0.2 the data folder is called DATA_FOLDER_NAME; on first start the old one is copied
// (user-data-migration.ts). Must happen before everything else (DB, server, bridge, sessions/partitions, single-instance lock).
let dataMigration: MigrationResult | null = null
if (app.isPackaged) {
  app.setName(INTERNAL_NAME)
  if (!process.env.LEITSTAND_DATA_DIR) {
    dataMigration = migrateUserData({ appData: app.getPath('appData'), from: INTERNAL_NAME, to: DATA_FOLDER_NAME })
    if (dataMigration.status === 'failed') console.error('[data folder] move failed, the old folder stays in use:', dataMigration.error)
    app.setPath('userData', dataMigration.userData)
  } else app.setPath('userData', join(app.getPath('appData'), INTERNAL_NAME))
} else if (!process.env.LEITSTAND_DATA_DIR && existsSync(join(app.getPath('appData'), DATA_FOLDER_NAME, MIGRATION_MARKER))) {
  // Development: does not migrate by itself (the packaged app might be running right now), but takes the migrated folder
  app.setPath('userData', join(app.getPath('appData'), DATA_FOLDER_NAME))
}
// Second instance for tests/device switch: LEITSTAND_DATA_DIR=/path npm run dev
const dataDir = process.env.LEITSTAND_DATA_DIR || join(app.getPath('userData'), 'data')
// Check helper for the rename test: shows which name and data folder the app uses, and exits immediately (opens nothing)
if (process.env.LEITSTAND_PRINT_PATHS === '1') {
  process.stdout.write(JSON.stringify({ name: app.getName(), userData: app.getPath('userData'), dataDir, packaged: app.isPackaged }) + '\n')
  app.exit(0)
}
if (process.env.LEITSTAND_DATA_DIR) app.setPath('userData', join(process.env.LEITSTAND_DATA_DIR, 'electron'))

registerArtifactScheme()
adoptLoginShellPath()

/**
 * Launched from Finder, the app only inherits a sparse PATH; but the CLIs (claude, codex, gemini, opencode, grok)
 * often live in folders that only the login shell sets. Hence adopt its PATH once, as well as the location of the Android SDK.
 */
function adoptLoginShellPath(): void {
  // Linux: launched from the start menu, what only .zshrc/.bashrc sets is missing too; Windows has no login shell PATH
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
 * alraune://link/… (read links from the web view): check the address, bring the window to the front, "Shared with me" pre-fills it.
 * The scheme is registered exclusively in the package (electron-builder `protocols`); never setAsDefaultProtocolClient here –
 * otherwise a development or test instance would redirect the installed app's links to itself.
 * macOS delivers the address via open-url (also on cold start, before whenReady); Windows/Linux as a command line, with
 * the app running to the first instance (second-instance) – the lock for that only in the package and never in a test instance.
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
    // alraune://open (popup of the Chrome extension): only bring to the front, on cold start the window opens anyway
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

/** Test instance (LEITSTAND_TEST=1): clearly labeled, in the background, without stealing focus. */
const IS_TEST_INSTANCE = process.env.LEITSTAND_TEST === '1'

/** Main window (with UI); ⌘W only asks the UI there, other windows close directly. */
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
    // macOS: traffic lights centered in the 48 px high title bar; to the right of them toggle, back/forward, project (TitleBar.tsx).
    // Windows/Linux: normal window frame with the system's buttons, menu bar only with Alt.
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 16, y: 18 } }
      : { autoHideMenuBar: true }),
    backgroundColor: '#FFFFFF',
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: false,
      nodeIntegration: false,
      // Chromium's PDF viewer for the attachment preview (iframe on leitstand-attachment://)
      plugins: true
    }
  })
  if (IS_TEST_INSTANCE) {
    // Do not adopt the title from index.html; show the window without activation
    win.on('page-title-updated', (e) => e.preventDefault())
    win.once('ready-to-show', () => win.showInactive())
  } else win.once('ready-to-show', () => win.show())
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void openExternal(url)
    return { action: 'deny' }
  })
  installContextMenu(win)
  // Live artifacts: a page with a manifest must not redirect its frame outward or to another artifact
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
  // Only for this window: full screen (title bar moves left without traffic lights), swipe gesture and mouse buttons back/forward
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
    // Last window closed (macOS: app keeps running): incognito chats are thereby left
    if (![...mainWindows].some((w) => !w.isDestroyed())) void endAllIncognito()
    // Windows/Linux: otherwise a hidden helper window would hold up window-all-closed and thus quitting
    if (process.platform !== 'darwin' && !appWindows().length) closeHelpers()
  })
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else win.loadFile(join(__dirname, '../renderer/index.html'))
  return win
}

app.whenReady().then(async () => {
  setSyncAppVersion(app.getVersion())
  // Unpackaged (development), the dock would otherwise show the Electron icon. If the image is missing (e.g. only out/ copied),
  // that must never hold up the start – an error here would otherwise abort the whole whenReady block.
  const devIcon = join(__dirname, '../../build/icon.png')
  if (!app.isPackaged && !IS_TEST_INSTANCE && process.platform === 'darwin' && existsSync(devIcon)) {
    try {
      app.dock?.setIcon(devIcon)
    } catch (err) {
      console.warn('[app] Dock-Symbol:', (err as Error).message)
    }
  }
  // Test instance: no dock icon, does not bring the app to the foreground
  if (IS_TEST_INSTANCE && process.platform === 'darwin') app.setActivationPolicy('accessory')
  nativeTheme.themeSource = 'light'
  initContext({ dataDir, deviceName: deviceName() })
  installKillShims(dataDir)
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
  registerRunaIpc()
  registerHandoffIpc()
  registerPhase2Ipc()
  registerBrowserIpc()
  registerSimulatorIpc()
  registerLocationsIpc()
  registerHubIpc()
  registerRuntimeIpc()
  registerGithubIpc()
  registerHarnessLoginIpc()
  registerHarnessAccountsIpc()
  registerUiIpc()
  registerAttachmentsIpc()
  registerSearchIpc()
  registerReviewIpc()
  registerProjectToolsIpc()
  registerDictationIpc()
  registerBuddyIpc()
  registerSyncIpc()
  // Linux: only the AppImage installs updates itself; the .deb (without APPIMAGE) is updated with the new .deb
  const selfUpdating = process.platform !== 'linux' || !!process.env.APPIMAGE
  initUpdater({ enabled: !IS_TEST_INSTANCE && selfUpdating }).catch((err) => console.error('[update]', err))
  // Modules with background services hook in via startServices (see services/startup.ts)
  const { startServices } = await import('./services/startup')
  await startServices()
  installAppMenu((w) => mainWindows.has(w), () => {
    // "About …" even without an open window: first show (or create) a main window, then open the dialog
    const open = [...mainWindows].find((w) => !w.isDestroyed())
    const win = open ?? createWindow()
    if (open) open.show()
    if (open && !win.webContents.isLoading()) return Promise.resolve()
    // Wait until the UI is listening; do not hang forever on a load error or closed window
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

/** On quit, close terminals and stop running threads cleanly (they can be continued with --resume). */
function installQuitHook(): void {
  let quitting = false
  app.on('before-quit', (e) => {
    closeAllPtys()
    stopScheduler()
    // End stdio connectors (and SSE connections) started by Leitstand
    closeAllBridgeSessions()
    // Even without warm processes: a prepared worktree of a never-sent chat is still cleaned up
    // Nothing runs, but threads wait for the internet: they continue after the restart
    if (!quitting && runningCount() === 0 && waitingForConnection().length) rememberRunningAtQuit()
    if (quitting || (runningCount() === 0 && warmRunCount() === 0 && !hasPendingNewChat() && incognitoCount() === 0)) return
    quitting = true
    e.preventDefault()
    // Leave incognito chats: end the run, delete the harness's session files and working folders
    const incognito = endAllIncognito()
    // End pre-warmed harness processes (including temp configuration), even if nothing is running right now
    const warm = discardWarmRuns()
    if (runningCount() === 0) return void Promise.all([warm, incognito]).finally(() => app.quit())
    // For the hint after the restart: which threads were running
    rememberRunningAtQuit()
    void Promise.all([warm, incognito, stopAllThreads()]).finally(() => app.quit())
  })
}

app.on('window-all-closed', () => {
  // macOS: the app stays active, running threads keep working.
  if (process.platform !== 'darwin') app.quit()
})
