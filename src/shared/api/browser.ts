// IPC-Kanäle und Typen für Phase 3: eingebautes Browser-Fenster und App-Steuerung per Bedienungshilfen (Gerüst).
// Wird in LeitstandApi (src/shared/ipc.ts) eingemischt.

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
  action: 'status'
  trusted: boolean
  platform: string
  missing: string[]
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
  'appControl.status': () => AppControlStatus
  /** Öffnet nur die Systemeinstellungen (Datenschutz → Bedienungshilfen), ändert nichts. */
  'appControl.openSettings': () => void
}
