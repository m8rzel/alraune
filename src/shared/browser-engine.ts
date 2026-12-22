// Which browser is used for the browser tools (browser_open etc.). Without Electron, used in the main process and
// the UI. Setting under Settings › Permissions › "Browser for tests".

/**
 * builtin = built-in window; chrome-profile = own test Chrome (Chrome for Testing, a separate program with its own
 * Alraune profile, never the installed Google Chrome); chrome-user = the user's running Chrome
 */
export type BrowserEngine = 'builtin' | 'chrome-profile' | 'chrome-user'

export const BROWSER_ENGINE_SETTING_KEY = 'browser.engine'
/** Show cursor and status bar in the controlled page (on by default). */
export const BROWSER_OVERLAY_SETTING_KEY = 'browser.overlay'
/** That is where the user turns on remote control for "My Chrome" in Chrome 144+. */
export const CHROME_INSPECT_URL = 'chrome://inspect/#remote-debugging'

export function normalizeBrowserEngine(v: unknown): BrowserEngine {
  return v === 'chrome-profile' || v === 'chrome-user' ? v : 'builtin'
}

/**
 * Browser actually used. Projects with "Network: deny" always run in the built-in browser: only there can
 * every request (including WebSocket, service workers, WebRTC) be restricted to local addresses.
 */
export function effectiveBrowserEngine(setting: BrowserEngine, networkDenied: boolean): BrowserEngine {
  return networkDenied ? 'builtin' : setting
}

/** After this many minutes without a browser tool, Alraune quits its own test Chrome (setting). */
export const TEST_CHROME_IDLE_SETTING_KEY = 'browser.testChromeIdleMinutes'
export const TEST_CHROME_IDLE_DEFAULT_MINUTES = 10
export const TEST_CHROME_IDLE_CHOICES = [5, 10, 30, 60] as const

export function normalizeTestChromeIdleMinutes(v: unknown): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN
  if (!Number.isFinite(n)) return TEST_CHROME_IDLE_DEFAULT_MINUTES
  return Math.min(240, Math.max(1, Math.round(n)))
}

/** Chrome modes: one own window per thread instead of a tab in the front window (default off = tab). */
export const CHROME_WINDOW_PER_THREAD_SETTING_KEY = 'browser.chromeWindowPerThread'

/** State of the own test Chrome (Chrome for Testing in Alraune's data folder). */
export interface TestChromeStatus {
  state: 'missing' | 'downloading' | 'ready' | 'error' | 'unsupported'
  /** Installed or currently downloading version */
  version?: string
  /** 0..1 while downloading */
  progress?: number
  error?: string
}

export interface BrowserEngineInfo {
  engine: BrowserEngine
  /** Google Chrome found? Only needed for "My Chrome". */
  chromeInstalled: boolean
  /** Own test Chrome for "Chrome with Alraune profile" (downloaded when needed). */
  testChrome: TestChromeStatus
  /** Minutes without a browser tool after which the test Chrome is quit. */
  testChromeIdleMinutes: number
  /** Chrome modes: own window per thread (otherwise a tab in the front window). */
  chromeWindowPerThread: boolean
  /** Show cursor and status bar in the controlled page. */
  overlay: boolean
}

export function normalizeOverlaySetting(v: unknown): boolean {
  return v !== false
}
