// Welcher Browser für die Browser-Werkzeuge (browser_open usw.) genutzt wird. Ohne Electron, in Hauptprozess und
// Oberfläche genutzt. Einstellung unter Einstellungen › Rechte › „Browser für Tests“.

/**
 * builtin = eingebautes Fenster; chrome-profile = eigenes Test-Chrome (Chrome for Testing, eigenes Programm mit eigenem
 * Alraune-Profil, nie das installierte Google Chrome); chrome-user = laufendes Chrome des Nutzers
 */
export type BrowserEngine = 'builtin' | 'chrome-profile' | 'chrome-user'

export const BROWSER_ENGINE_SETTING_KEY = 'browser.engine'
/** Cursor und Statusleiste in der gesteuerten Seite anzeigen (Standard an). */
export const BROWSER_OVERLAY_SETTING_KEY = 'browser.overlay'
/** Dort schaltet der Nutzer in Chrome 144+ die Fernsteuerung für „Mein Chrome“ ein. */
export const CHROME_INSPECT_URL = 'chrome://inspect/#remote-debugging'

export function normalizeBrowserEngine(v: unknown): BrowserEngine {
  return v === 'chrome-profile' || v === 'chrome-user' ? v : 'builtin'
}

/**
 * Tatsächlich genutzter Browser. Projekte mit „Netzwerk: ablehnen“ laufen immer im eingebauten Browser: nur dort lässt
 * sich jede Anfrage (auch WebSocket, Service Worker, WebRTC) auf lokale Adressen beschränken.
 */
export function effectiveBrowserEngine(setting: BrowserEngine, networkDenied: boolean): BrowserEngine {
  return networkDenied ? 'builtin' : setting
}

/** Nach so vielen Minuten ohne Browser-Werkzeug beendet Alraune das eigene Test-Chrome (Einstellung). */
export const TEST_CHROME_IDLE_SETTING_KEY = 'browser.testChromeIdleMinutes'
export const TEST_CHROME_IDLE_DEFAULT_MINUTES = 10
export const TEST_CHROME_IDLE_CHOICES = [5, 10, 30, 60] as const

export function normalizeTestChromeIdleMinutes(v: unknown): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN
  if (!Number.isFinite(n)) return TEST_CHROME_IDLE_DEFAULT_MINUTES
  return Math.min(240, Math.max(1, Math.round(n)))
}

/** Chrome-Modi: je Thread ein eigenes Fenster statt eines Tabs im vorderen Fenster (Standard aus = Tab). */
export const CHROME_WINDOW_PER_THREAD_SETTING_KEY = 'browser.chromeWindowPerThread'

/** Stand des eigenen Test-Chrome (Chrome for Testing im Datenordner von Alraune). */
export interface TestChromeStatus {
  state: 'missing' | 'downloading' | 'ready' | 'error' | 'unsupported'
  /** Installierte bzw. gerade geladene Version */
  version?: string
  /** 0..1 während des Ladens */
  progress?: number
  error?: string
}

export interface BrowserEngineInfo {
  engine: BrowserEngine
  /** Google Chrome gefunden? Nur für „Mein Chrome“ nötig. */
  chromeInstalled: boolean
  /** Eigenes Test-Chrome für „Chrome mit Alraune-Profil“ (wird bei Bedarf geladen). */
  testChrome: TestChromeStatus
  /** Minuten ohne Browser-Werkzeug, nach denen das Test-Chrome beendet wird. */
  testChromeIdleMinutes: number
  /** Chrome-Modi: eigenes Fenster je Thread (sonst Tab im vorderen Fenster). */
  chromeWindowPerThread: boolean
  /** Cursor und Statusleiste in der gesteuerten Seite anzeigen. */
  overlay: boolean
}

export function normalizeOverlaySetting(v: unknown): boolean {
  return v !== false
}
