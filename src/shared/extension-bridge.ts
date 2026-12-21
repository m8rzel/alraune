// Protokoll zwischen Alraune und der optionalen Chrome-Erweiterung (extensions/chrome). Ohne Electron, in Hauptprozess,
// Oberfläche und Tests genutzt.
//
// Weg: Erweiterung ⇄ (Native Messaging, stdio) ⇄ Host-Programm (extensions/native-host/alraune-bridge-host.cjs)
//      ⇄ (Unix-Socket im App-Datenordner, nur für den Nutzer lesbar, Kopplungs-Token) ⇄ Alraune.
// Kein offener localhost-Port. Chrome startet den Host nur für die Erweiterung mit ALRAUNE_EXTENSION_ID
// (allowed_origins im Host-Manifest). Die Erweiterung steuert keine Seiten – das bleibt bei Alraunes Treibern.

/** Fest über den öffentlichen Schlüssel „key“ in extensions/chrome/manifest.json (ID = sha256 des Schlüssels, a–p). */
export const ALRAUNE_EXTENSION_ID = 'nekiokkgegjibofmklchepphlejnljjc'
export const NATIVE_HOST_NAME = 'work.alraune.bridge'
/** 2: Tab-Modus (chromeTabMarker/chromeOwnWindow). Erweiterungen mit 1 bekommen bei Tabs keine chromeWindowId. */
export const BRIDGE_PROTOCOL_VERSION = 2
/** Größte Nachricht in beide Richtungen (Native Messaging erlaubt zur Erweiterung 1 MB). */
export const BRIDGE_MAX_MESSAGE = 900_000
/** Längste Nachricht an einen Thread aus der Seitenleiste. */
export const BRIDGE_MAX_TEXT = 4_000

export interface LiveStep {
  action: string
  /** Kurzer Text wie in der Statusleiste („Klickt auf „Weiter““). */
  text: string
  at: string
}

/** Ein Browser-Fenster/Tab, in dem gerade ein Agent arbeitet (oder zuletzt gearbeitet hat). */
export interface LiveBrowserSession {
  /** Fensterschlüssel (Thread-ID oder project:<id>). */
  key: string
  threadId: string | null
  projectId: string
  threadTitle: string
  projectName: string
  /** Anzeigename der Harness („Claude Code“). */
  harness: string | null
  /** Läuft der Thread gerade? */
  running: boolean
  engine: 'builtin' | 'chrome-profile' | 'chrome-user'
  /** Fenster-ID im Chrome (gleich der windowId der Erweiterungs-API), nur bei Chrome-Modi. */
  chromeWindowId: number | null
  /**
   * Nur im Tab-Modus: Kennung, mit der der Tab angelegt wurde (about:blank#alraune-…). Die Erweiterung merkt sich darüber
   * die Tab-ID und legt nur diese Tabs in die Gruppe „Alraune“.
   */
  chromeTabMarker?: string | null
  /** true = eigenes Fenster je Thread: alle Tabs dieses Fensters gehören Alraune. Nur dann gruppiert die Erweiterung das ganze Fenster. */
  chromeOwnWindow?: boolean
  step: string
  url: string | null
  title: string | null
  steps: LiveStep[]
  /** Kleine JPEG-Vorschauen (data:-URLs), neueste zuletzt. */
  thumbnails: string[]
  updatedAt: string
}

/** Alraune → Erweiterung */
export type BridgeToExtension =
  | { type: 'welcome'; app: string; appVersion: string; protocol: number }
  | { type: 'sessions'; sessions: LiveBrowserSession[] }
  | { type: 'result'; id: string; ok: boolean; error?: string }
  /** Nur vom Host: Verbindung zu Alraune steht (app) oder nicht. */
  | { type: 'status'; app: boolean; reason?: string }

/** Erweiterung → Alraune (der Host setzt bei hello das Token ein; die Erweiterung kennt es nie) */
export type BridgeFromExtension =
  | { type: 'hello'; token?: string; extensionVersion: string; protocol: number }
  | { type: 'stop'; id: string; key: string }
  | { type: 'message'; id: string; threadId: string; text: string }
  | { type: 'focus'; id: string; key: string }

/** Prüft eine Nachricht der Erweiterung. null = unbekannt oder ungültig (wird verworfen). */
export function parseFromExtension(v: unknown): BridgeFromExtension | null {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  const str = (x: unknown, max = 200) => typeof x === 'string' && x.length > 0 && x.length <= max
  const id = str(o.id, 64)
  switch (o.type) {
    case 'hello':
      return typeof o.extensionVersion === 'string' && typeof o.protocol === 'number'
        ? { type: 'hello', token: typeof o.token === 'string' ? o.token : undefined, extensionVersion: o.extensionVersion.slice(0, 40), protocol: o.protocol }
        : null
    case 'stop':
    case 'focus':
      return id && str(o.key) ? { type: o.type, id: o.id as string, key: o.key as string } : null
    case 'message':
      return id && str(o.threadId) && str(o.text, BRIDGE_MAX_TEXT) ? { type: 'message', id: o.id as string, threadId: o.threadId as string, text: o.text as string } : null
    default:
      return null
  }
}

/** Erweiterungs-ID aus dem öffentlichen Schlüssel (base64 DER) – wie Chrome sie bildet. */
export async function extensionIdFromKey(keyBase64: string, sha256: (data: Uint8Array) => Promise<Uint8Array> | Uint8Array): Promise<string> {
  const der = Uint8Array.from(atob(keyBase64), (c) => c.charCodeAt(0))
  const hash = await sha256(der)
  let hex = ''
  for (const b of hash.slice(0, 16)) hex += b.toString(16).padStart(2, '0')
  return [...hex].map((h) => String.fromCharCode(97 + parseInt(h, 16))).join('')
}

export interface ExtensionStatus {
  /** Host-Programm und Host-Manifest liegen bereit. */
  hostInstalled: boolean
  /** Eine Erweiterung ist gerade verbunden. */
  connected: boolean
  extensionVersion: string | null
  /** Ordner der entpackten Erweiterung (zum Laden in chrome://extensions). */
  extensionDir: string | null
  lastSeenAt: string | null
}

/**
 * Sitzungen für eine Erweiterung mit diesem Protokoll. Ältere Erweiterungen (1) legen jeden Tab eines Fensters mit
 * chromeWindowId in die Gruppe „Alraune“ – im Tab-Modus wäre das das Fenster des Nutzers. Sie bekommen dort keine Fenster-ID.
 */
export function sessionsForProtocol(sessions: LiveBrowserSession[], protocol: number): LiveBrowserSession[] {
  if (protocol >= 2) return sessions
  return sessions.map((s) => (s.chromeOwnWindow ? s : { ...s, chromeWindowId: null }))
}
