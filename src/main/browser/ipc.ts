// IPC and background services for the browser and accessibility. Called in src/main/index.ts.
import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { app, shell, systemPreferences } from 'electron'
import {
  BROWSER_ENGINE_SETTING_KEY,
  BROWSER_OVERLAY_SETTING_KEY,
  TEST_CHROME_IDLE_SETTING_KEY,
  CHROME_WINDOW_PER_THREAD_SETTING_KEY,
  normalizeBrowserEngine,
  normalizeOverlaySetting,
  normalizeTestChromeIdleMinutes,
  type BrowserEngine,
  type BrowserEngineInfo
} from '@shared/browser-engine'
import type { UiEvent } from '@shared/types'
import { internal } from '../bus'
import { getRepo } from '../context'
import { appControlStatus, listAppGrants, revokeAppGrant, SETTINGS_URL, setTrustCheck } from '../accessibility/app-control'
import { getConnectorSetup } from '../hub/connector-setup-state'
import { handle } from '../ipc/handle'
import { getBrowserDriver, hasBrowserDriver, setBrowserDriver } from './driver'
import { listGrants } from './grants-repo'
import { overlayEnabled, removeOverlays, revokeSite } from './service'
import { electronBrowserDriver } from './window'
import type { CdpTransport } from './cdp'
import { ChromeDriver } from './chrome-driver'
import { CHROME_INSPECT_URL, findChrome } from './chrome-launch'
import { TestChromeInstaller } from './chrome-for-testing'
import { RoutingBrowserDriver } from './router'
import { closeUnneededTabs, ownerOfThread, type TabOwner } from './tab-cleanup'
import { extensionReloadNeeded, isExtensionId, type ExtensionStatus } from '@shared/extension-bridge'
import { createBridgeHandlers, hostInstalled, installNativeHost, readBridgeConfig, refreshNativeHost, startBridgeServer, type BridgeServer } from './extension-bridge'
import { browserHostTargets } from './native-host-targets'
import { listLive, onLiveChange, setLiveField } from './live'
import { sendToThread, stopThread } from '../threads/manager'
import { t } from '@shared/i18n'

const readEngine = (): BrowserEngine => normalizeBrowserEngine(getRepo().getSetting<unknown>(BROWSER_ENGINE_SETTING_KEY, null))
const readWindowPerThread = (): boolean => getRepo().getSetting<unknown>(CHROME_WINDOW_PER_THREAD_SETTING_KEY, false) === true
const readIdleMinutes = (): number => normalizeTestChromeIdleMinutes(getRepo().getSetting<unknown>(TEST_CHROME_IDLE_SETTING_KEY, null))

/**
 * Profile folder of our own test Chrome. New instead of the former "chrome-profile": the old profile comes from the installed
 * Google Chrome (its keychain entry), Chrome for Testing could not read its sign-ins. It is left in place.
 */
const testChromeProfileDir = () => join(app.getPath('userData'), 'test-chrome-profile')

let installer: TestChromeInstaller | null = null
/** In test instances (LEITSTAND_DATA_DIR) userData already points to their own folder (index.ts) */
const testChrome = (): TestChromeInstaller => (installer ??= new TestChromeInstaller({ rootDir: join(app.getPath('userData'), 'chrome-for-testing') }))

const engineInfo = (): BrowserEngineInfo => ({
  engine: readEngine(),
  chromeInstalled: !!findChrome(),
  testChrome: testChrome().status(),
  testChromeIdleMinutes: readIdleMinutes(),
  chromeWindowPerThread: readWindowPerThread(),
  overlay: overlayEnabled()
})

/** Download the test Chrome in the background; the error then shows in the status (settings show it). */
const installInBackground = () => void testChrome().ensure().catch(() => {})

export function registerBrowserIpc(): void {
  const router = new RoutingBrowserDriver(
    {
      builtin: () => electronBrowserDriver,
      'chrome-profile': () =>
        new ChromeDriver({
          mode: 'profile',
          profileDir: testChromeProfileDir(),
          chromePath: () => testChrome().ensure(),
          idleMs: () => readIdleMinutes() * 60_000,
          windowPerThread: readWindowPerThread
        }),
      'chrome-user': () => new ChromeDriver({ mode: 'user', windowPerThread: readWindowPerThread, extension: extensionTransport })
    },
    // Setup chats for connectors use the browser chosen when they were started
    (key) => getConnectorSetup(key)?.browser ?? readEngine()
  )
  setBrowserDriver(router)
  // Project switched to "Network: deny" → close its Chrome tabs (only the built-in browser afterwards)
  internal.on('ui', (ev: UiEvent) => {
    if (ev.type === 'project.updated') router.enforceNetwork()
  })
  startTabCleanup(router)
  // On quit only close our own tabs; always quit our own test Chrome (if need be via kill in chrome-launch.ts),
  // not the user's Chrome
  app.on('will-quit', () => void router.shutdown())
  handle('browser.engine', () => engineInfo())
  handle('browser.setEngine', async (v) => {
    const next = normalizeBrowserEngine(v)
    if (next !== readEngine()) {
      getRepo().setSetting(BROWSER_ENGINE_SETTING_KEY, next)
      await router.switchEngine(next)
    }
    if (next === 'chrome-profile') installInBackground()
    return engineInfo()
  })
  handle('browser.installTestChrome', () => {
    installInBackground()
    return engineInfo()
  })
  handle('browser.setChromeWindowPerThread', (v) => {
    getRepo().setSetting(CHROME_WINDOW_PER_THREAD_SETTING_KEY, v === true)
    return engineInfo()
  })
  handle('browser.setTestChromeIdle', (v) => {
    getRepo().setSetting(TEST_CHROME_IDLE_SETTING_KEY, normalizeTestChromeIdleMinutes(v))
    return engineInfo()
  })
  handle('browser.setOverlay', async (v) => {
    const on = normalizeOverlaySetting(v)
    getRepo().setSetting(BROWSER_OVERLAY_SETTING_KEY, on)
    if (!on) await removeOverlays()
    return engineInfo()
  })
  // Only on the user's click: opens chrome://inspect/#remote-debugging in Chrome (they turn on remote control themselves there)
  handle('browser.openChromeInspect', async () => {
    const chrome = findChrome()
    if (!chrome) return false
    if (process.platform === 'darwin')
      return await new Promise<boolean>((resolve) => execFile('open', ['-a', 'Google Chrome', CHROME_INSPECT_URL], (err) => resolve(!err)))
    return await new Promise<boolean>((resolve) => execFile(chrome, [CHROME_INSPECT_URL], (err) => resolve(!err)))
  })
  registerExtensionBridge()

  // false = do NOT prompt, only check. No dialog, no change to the system settings.
  setTrustCheck(() => (process.platform === 'darwin' ? systemPreferences.isTrustedAccessibilityClient(false) : false))

  handle('browser.focus', (windowKey) => (hasBrowserDriver() ? getBrowserDriver().focus(String(windowKey)) : false))
  handle('browser.grants', (projectId) => listGrants(projectId))
  handle('browser.revokeGrant', (projectId, site) => revokeSite(projectId, site))
  handle('appControl.status', () => appControlStatus())
  handle('appControl.grants', (projectId) => listAppGrants(projectId))
  handle('appControl.revokeGrant', (projectId, app) => revokeAppGrant(projectId, app))
  // Only on the user's click: opens the "Accessibility" page in the system settings, changes nothing
  handle('appControl.openSettings', async () => {
    if (process.platform === 'darwin') await shell.openExternal(SETTINGS_URL)
  })
}

/** Whose tab is it? Keys as in windowKeyOf (service.ts): thread ID or project:<id>. */
function tabOwner(key: string): TabOwner {
  const repo = getRepo()
  const thread = key.startsWith('project:') ? null : repo.getThread(key)
  const project = repo.getProject(thread ? thread.projectId : key.replace(/^project:/, ''))
  if (!project || project.archived) return 'gone'
  if (!thread) return key.startsWith('project:') ? 'resting' : 'gone'
  const owner = ownerOfThread(thread.status)
  // Setup chats for connectors: the user signs in and creates keys in the tab themselves
  return owner === 'resting' && getConnectorSetup(key) ? 'waiting' : owner
}

/** Close Chrome tabs agents no longer need: every minute and shortly after a thread or project changes. */
function startTabCleanup(router: RoutingBrowserDriver): void {
  let busy = false
  let soon: NodeJS.Timeout | null = null
  const run = async () => {
    if (busy) return
    busy = true
    try {
      await closeUnneededTabs({ keys: () => router.chromeKeys(), owner: tabOwner, inView: (k) => router.inView(k), close: (k) => router.close(k) })
    } catch (err) {
      console.warn('[browser] Tab cleanup failed:', err instanceof Error ? err.message : err)
    } finally {
      busy = false
    }
  }
  const timer = setInterval(() => void run(), 60_000)
  timer.unref()
  internal.on('ui', (ev: UiEvent) => {
    if (soon || (ev.type !== 'thread.updated' && ev.type !== 'projects.changed')) return
    soon = setTimeout(() => {
      soon = null
      void run()
    }, 1_000)
    soon.unref()
  })
  app.on('will-quit', () => clearInterval(timer))
}

// ---------- Chrome-Erweiterung (extension-bridge.ts) ----------

const extensionsRoot = () => (app.isPackaged ? join(process.resourcesPath, 'extensions') : join(app.getAppPath(), 'extensions'))
let shippedVersion: string | null | undefined
/** Version of the extension this app ships (extensions/chrome/manifest.json) */
function shippedExtensionVersion(): string | null {
  if (shippedVersion === undefined) {
    try {
      shippedVersion = (JSON.parse(readFileSync(join(extensionsRoot(), 'chrome', 'manifest.json'), 'utf8')) as { version?: string }).version ?? null
    } catch {
      shippedVersion = null
    }
  }
  return shippedVersion
}
const hostSource = () => join(extensionsRoot(), 'native-host', 'alraune-bridge-host.cjs')

const isTestInstance = () => process.env.LEITSTAND_TEST === '1' || !!process.env.LEITSTAND_DATA_DIR

/**
 * NativeMessagingHosts folders for the host manifest (macOS/Linux): Alraune's own test Chrome and – only in the
 * real app – every installed Chromium browser (Chrome including Beta/Dev/Canary, Chromium, Edge, Brave, Vivaldi, Arc;
 * Google Chrome always). Test instances never write into real browsers (LEITSTAND_NATIVE_HOST_DIRS for test runs).
 */
function nativeHostDirs(): string[] {
  const own = join(testChromeProfileDir(), 'NativeMessagingHosts')
  const extra = (process.env.LEITSTAND_NATIVE_HOST_DIRS ?? '').split(delimiter).filter(Boolean)
  if (isTestInstance() || process.platform === 'win32') return [own, ...extra]
  const browsers = browserHostTargets(process.platform === 'darwin' ? 'darwin' : 'linux', homedir())
    .filter((t, i) => t.dir && (i === 0 || existsSync(dirname(t.dir))))
    .map((t) => t.dir as string)
  return [own, ...browsers, ...extra]
}

/** Everything setup, refresh and status need. Windows: registry instead of folders (never in test instances). */
function hostOptions(dataDir: string) {
  const storeId = process.env.ALRAUNE_STORE_EXTENSION_ID
  return {
    dataDir,
    execPath: process.execPath,
    hostSource: hostSource(),
    extensionSource: join(extensionsRoot(), 'chrome'),
    hostDirs: nativeHostDirs(),
    registryKeys: process.platform === 'win32' && !isTestInstance() ? browserHostTargets('win32', homedir()).map((t) => t.registryKey as string) : [],
    storeExtensionId: isExtensionId(storeId) ? storeId : undefined
  }
}

let server: BridgeServer | null = null
/** After a start of Alraune or Chrome the extension needs a moment to report (host retries every 2 s). */
const EXTENSION_WAIT_MS = 4_000

/** "My Chrome" through the extension. null = not set up, not connected or too old: then remote debugging. */
async function extensionTransport(): Promise<CdpTransport | null> {
  const deadline = Date.now() + EXTENSION_WAIT_MS
  while (server && !server.clients() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 200))
  return server?.openControl() ?? null
}

function registerExtensionBridge(): void {
  const dataDir = app.getPath('userData')
  let pending: NodeJS.Timeout | null = null
  const broadcastSoon = () => {
    if (!server || pending) return
    pending = setTimeout(() => {
      pending = null
      server?.broadcast()
    }, 150)
  }
  const start = async () => {
    const config = readBridgeConfig(dataDir)
    if (!config || server) return
    try {
      server = await startBridgeServer({
        config,
        appName: app.getName(),
        appVersion: app.getVersion(),
        handlers: createBridgeHandlers({
          listLive,
          getThread: (id) => getRepo().getThread(id),
          stopThread: (id) => stopThread(id, { reason: t('Stopped in the Chrome extension') }),
          sendToThread: (id, text) => sendToThread(id, text, { from: 'user' }),
          closeWindow: (key) => {
            if (hasBrowserDriver() && getBrowserDriver().has(key)) getBrowserDriver().close(key)
          },
          focusWindow: (key) => (hasBrowserDriver() ? getBrowserDriver().focus(key) : false)
        })
      })
    } catch (err) {
      console.warn('[extension-bridge] Start failed:', err instanceof Error ? err.message : err)
    }
  }
  onLiveChange(broadcastSoon)
  internal.on('ui', (ev: UiEvent) => {
    if (ev.type === 'thread.updated' && listLive().some((s) => s.threadId === ev.threadId)) {
      const t = getRepo().getThread(ev.threadId)
      for (const s of listLive()) if (s.threadId === ev.threadId && t) setLiveField(s.key, { running: t.status === 'running', threadTitle: t.title || s.threadTitle })
    }
  })
  app.on('will-quit', () => void server?.close())
  if (readBridgeConfig(dataDir)) {
    // Was set up earlier: silently bring pairing, extension, host program, start script and host manifests up to the state
    // of this app (update, app moved/renamed, dev ↔ packaged, new data folder after the move).
    try {
      refreshNativeHost(hostOptions(dataDir))
    } catch {
      /* alte Kopie bleibt */
    }
    void start()
  }

  const status = (): ExtensionStatus => {
    const dir = join(dataDir, 'chrome-extension')
    return {
      hostInstalled: hostInstalled(dataDir, nativeHostDirs()),
      connected: (server?.clients() ?? 0) > 0,
      canControl: server?.canControl() ?? false,
      extensionVersion: server?.extensionVersion() ?? null,
      extensionDir: existsSync(join(dir, 'manifest.json')) ? dir : null,
      extensionReload: extensionReloadNeeded({
        connected: (server?.clients() ?? 0) > 0,
        location: server?.extensionLocation() ?? null,
        version: server?.extensionVersion() ?? null,
        dataDir,
        shippedVersion: shippedExtensionVersion()
      }),
      lastSeenAt: server?.lastSeenAt() ?? null
    }
  }
  handle('browser.extensionStatus', () => status())
  // Only on the user's click
  handle('browser.installExtensionHost', async () => {
    installNativeHost(hostOptions(dataDir))
    await start()
    return status()
  })
  handle('browser.revealExtension', () => {
    const dir = status().extensionDir
    if (dir) shell.showItemInFolder(join(dir, 'manifest.json'))
    return !!dir
  })
  handle('browser.openChromeExtensions', async () => {
    if (!findChrome()) return false
    if (process.platform === 'darwin')
      return await new Promise<boolean>((resolve) => execFile('open', ['-a', 'Google Chrome', 'chrome://extensions'], (err) => resolve(!err)))
    return false
  })
}
