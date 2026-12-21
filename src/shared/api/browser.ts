// IPC-Kanäle und Typen für Phase 3: eingebautes Browser-Fenster und App-Steuerung per Bedienungshilfen (Gerüst).
// Wird in LeitstandApi (src/shared/ipc.ts) eingemischt.
import type { BrowserEngine, BrowserEngineInfo } from '../browser-engine'
import type { ExtensionStatus } from '../extension-bridge'

/** Ein Schritt im Browser (eine Werkzeug-Aktion eines Threads). */
export type BrowserAction = 'open' | 'snapshot' | 'click' | 'type' | 'screenshot' | 'back' | 'close' | 'blocked'

export interface BrowserActivityStep {
  action: BrowserAction
  url: string | null
  title: string | null
  /** Kurzer Zusatz, z. B. Beschriftung des geklickten Elements. */
  detail?: string
  at: string
}

/**
 * meta einer Nachricht kind 'activity' mit activity 'browser'.
 * Mehrere aufeinanderfolgende Schritte werden in einer Nachricht zusammengefasst (steps).
 */
export interface BrowserActivityMeta {
  activity: 'browser'
  /** Letzte Aktion (für die Kopfzeile der Karte). */
  action: BrowserAction
  url: string | null
  title: string | null
  /** Kleines Vorschaubild als data:-URL (JPEG), nur bei Screenshots. */
  thumbnail?: string
  /** Schlüssel des Browser-Fensters (Thread-ID oder project:<id>), zum Nach-vorn-Holen. */
  windowKey: string
  steps: BrowserActivityStep[]
}

/** meta einer Nachricht kind 'activity' mit activity 'app' (App-Steuerung per Bedienungshilfen). */
export interface AppControlActivityMeta {
  activity: 'app'
  /** Letzte Aktion; 'status' = nur Statusprüfung (Karte „Berechtigung fehlt“ bzw. „bereit“). */
  action: AppControlAction
  trusted: boolean
  platform: string
  missing: string[]
  /** Gesteuerte App (Anzeigename), bei Aktionen. */
  app?: string | null
  /** Aufeinanderfolgende Schritte derselben App in einer Karte. */
  steps?: AppControlStep[]
}

export type AppControlAction = 'status' | 'list' | 'focus' | 'tree' | 'click' | 'type' | 'blocked'

export interface AppControlStep {
  action: AppControlAction
  /** Kurzer Zusatz, z. B. Element-Pfad und Rolle. */
  detail?: string
  at: string
}

/** Dauerhafte Erlaubnis eines Projekts für eine App. */
export interface AppControlGrant {
  projectId: string
  /** Schlüssel: Bundle-ID (oder Name klein, wenn keine). */
  app: string
  label: string
  createdAt: string
  createdBy: string | null
}

/** Dauerhaft gespeicherte Erlaubnis eines Projekts für eine Website. */
export interface BrowserOriginGrant {
  projectId: string
  /** Website-Schlüssel, z. B. "example.com" oder "localhost:5173". */
  site: string
  createdAt: string
  createdBy: string | null
}

export interface AppControlStatus {
  /** macOS? Sonst gibt es die Bedienungshilfen-Steuerung nicht. */
  supported: boolean
  /** Bedienungshilfen-Berechtigung für Leitstand erteilt (nur abgefragt, nie angefordert). */
  trusted: boolean
  /** Was fehlt, als kurze deutsche Sätze. Leer = bereit (bis auf die noch nicht gebauten Aktionen). */
  missing: string[]
  /** Aktionen sind noch Gerüst. */
  actionsBuilt: boolean
}

export interface BrowserApi {
  /** Holt das Browser-Fenster eines Threads (oder project:<id>) nach vorn. false = keins offen. */
  'browser.focus': (windowKey: string) => boolean
  'browser.grants': (projectId: string) => BrowserOriginGrant[]
  'browser.revokeGrant': (projectId: string, site: string) => void
  /** Browser für die Browser-Werkzeuge (Einstellungen › Rechte › Browser für Tests). */
  'browser.engine': () => BrowserEngineInfo
  /** Wechsel schließt alle offenen Browser-Fenster und -Tabs. */
  'browser.setEngine': (engine: BrowserEngine) => BrowserEngineInfo
  /** Eigenes Test-Chrome laden (Chrome for Testing), falls es fehlt; Fortschritt über browser.engine. */
  'browser.installTestChrome': () => BrowserEngineInfo
  /** Chrome-Modi: eigenes Fenster je Thread statt Tab (gilt für neu geöffnete). */
  'browser.setChromeWindowPerThread': (on: boolean) => BrowserEngineInfo
  /** Minuten ohne Browser-Werkzeug, nach denen das Test-Chrome beendet wird. */
  'browser.setTestChromeIdle': (minutes: number) => BrowserEngineInfo
  /** Cursor und Statusleiste in der gesteuerten Seite an/aus; aus entfernt sie aus offenen Fenstern. */
  'browser.setOverlay': (on: boolean) => BrowserEngineInfo
  /** Öffnet chrome://inspect/#remote-debugging in Chrome. false = Chrome fehlt oder ließ sich nicht öffnen. */
  'browser.openChromeInspect': () => boolean
  /** Chrome-Erweiterung: eingerichtet/verbunden, Ordner zum Laden */
  'browser.extensionStatus': () => ExtensionStatus
  /** Nur auf Klick: Host-Programm + Host-Manifest anlegen, Erweiterung in den Datenordner kopieren */
  'browser.installExtensionHost': () => ExtensionStatus
  'browser.revealExtension': () => boolean
  'browser.openChromeExtensions': () => boolean
  'appControl.status': () => AppControlStatus
  /** Öffnet nur die Systemeinstellungen (Datenschutz → Bedienungshilfen), ändert nichts. */
  'appControl.openSettings': () => void
  /** Dauerhafte App-Erlaubnisse eines Projekts. */
  'appControl.grants': (projectId: string) => AppControlGrant[]
  'appControl.revokeGrant': (projectId: string, app: string) => void
}
