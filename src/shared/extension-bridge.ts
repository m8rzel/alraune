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
/**
 * ID der Erweiterung im Chrome Web Store, sobald sie dort veröffentlicht ist (der Store vergibt sie; der „key“ aus dem
 * Manifest wird beim Hochladen entfernt). null = noch nicht veröffentlicht. Zusätzlich per ALRAUNE_STORE_EXTENSION_ID setzbar.
 */
export const ALRAUNE_STORE_EXTENSION_ID: string | null = null

/** Versionen wie „0.2.0“ vergleichen: < 0, 0, > 0 */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((x) => parseInt(x, 10) || 0)
  const pb = b.split('.').map((x) => parseInt(x, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0)
  return 0
}

/** Muss die geladene Erweiterung neu geladen werden? (siehe ExtensionStatus.extensionReload) */
export function extensionReloadNeeded(o: { connected: boolean; location: string | null; version: string | null; dataDir: string; shippedVersion: string | null }): ExtensionStatus['extensionReload'] {
  if (!o.connected) return null
  if (o.location && o.location !== o.dataDir) return { reason: 'other-folder', from: o.location }
  if (o.version && o.shippedVersion && compareVersions(o.version, o.shippedVersion) < 0) return { reason: 'outdated', from: null }
  return null
}

/** Chrome-Erweiterungs-IDs bestehen aus 32 Buchstaben a–p. */
export function isExtensionId(id: unknown): id is string {
  return typeof id === 'string' && /^[a-p]{32}$/.test(id)
}

/** Erweiterungen, die den Host starten dürfen: die entpackte (fester Schlüssel) und, falls gesetzt, die aus dem Store. */
export function allowedExtensionIds(storeId: string | null | undefined = ALRAUNE_STORE_EXTENSION_ID): string[] {
  const ids = [ALRAUNE_EXTENSION_ID]
  if (isExtensionId(storeId) && storeId !== ALRAUNE_EXTENSION_ID) ids.push(storeId)
  return ids
}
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
  /** Nur zwischen Host und Alraune: Alraune weist sich aus (proof = HMAC(token, 'app|'+Nonce des Hosts)) */
  | { type: 'auth'; nonce: string; proof: string }

/** Erweiterung → Alraune (der Host setzt bei hello das Token ein; die Erweiterung kennt es nie) */
export type BridgeFromExtension =
  /** Nur zwischen Host und Alraune: Host bittet um Nachweis */
  | { type: 'auth'; nonce: string }
  /**
   * proof = HMAC(token, 'host|'+Nonce von Alraune); token nur noch von älteren Hosts. location = Datenordner, aus dem die
   * geladene Erweiterung stammt (alraune-location.json in ihrer Kopie), um eine Kopie aus einem alten Ordner zu erkennen.
   */
  | { type: 'hello'; token?: string; proof?: string; extensionVersion: string; protocol: number; location?: string }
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
    case 'auth':
      return typeof o.nonce === 'string' && /^[0-9a-f]{32,128}$/.test(o.nonce) ? { type: 'auth', nonce: o.nonce } : null
    case 'hello':
      return typeof o.extensionVersion === 'string' && typeof o.protocol === 'number'
        ? {
            type: 'hello',
            token: typeof o.token === 'string' ? o.token : undefined,
            proof: typeof o.proof === 'string' ? o.proof : undefined,
            extensionVersion: o.extensionVersion.slice(0, 40),
            protocol: o.protocol,
            location: typeof o.location === 'string' ? o.location.slice(0, 1000) : undefined
          }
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
  /**
   * Chrome nutzt nicht die aktuelle Kopie: other-folder = Kopie aus einem anderen (alten) Datenordner, z. B. nach dem
   * Umzug von „leitstand“ nach „Alraune“ (from = jener Ordner); outdated = ältere Version als die der App. In beiden
   * Fällen in chrome://extensions entfernen und aus extensionDir neu laden. null = passt oder nicht verbunden.
   */
  extensionReload: { reason: 'other-folder' | 'outdated'; from: string | null } | null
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
