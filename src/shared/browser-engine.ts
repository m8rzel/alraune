// Welcher Browser für die Browser-Werkzeuge (browser_open usw.) genutzt wird. Ohne Electron, in Hauptprozess und
// Oberfläche genutzt. Einstellung unter Einstellungen › Rechte › „Browser für Tests“.

/** builtin = eingebautes Fenster; chrome-profile = Chrome mit eigenem Alraune-Profil; chrome-user = laufendes Chrome des Nutzers */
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

export interface BrowserEngineInfo {
  engine: BrowserEngine
  /** Google Chrome gefunden? Ohne Chrome gehen die beiden Chrome-Werte nicht. */
  chromeInstalled: boolean
  /** Cursor und Statusleiste in der gesteuerten Seite anzeigen. */
  overlay: boolean
}

export function normalizeOverlaySetting(v: unknown): boolean {
  return v !== false
}
