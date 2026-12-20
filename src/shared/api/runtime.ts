// Live-Artefakte (Stufe 1): Verträge zwischen Seite (Laufzeit-Skript), Oberfläche und Hauptprozess.
// Eine Artefakt-Version mit Manifest (alraune.json neben der Hauptdatei) darf über die Brücke lesende Werkzeuge der
// Connectors des Nutzers aufrufen – nie direkt ins Netz (CSP connect-src 'none'), immer über den Vermittler.

/** Dateiname des Manifests im Versionsordner. */
export const RUNTIME_MANIFEST_FILE = 'alraune.json'

export interface RuntimeMcpServer {
  /** Name des Connectors, wie er in Alraune heißt (z. B. „linear“). */
  server: string
  /** Ersatz, falls kein Connector so heißt: Host der Connector-Adresse, exakt oder mit führendem „*.“ (z. B. „*.atlassian.net“). */
  match?: string
  /** Werkzeuge, die die Seite aufrufen will (nur lesende werden in Stufe 1 ausgeführt). */
  tools: string[]
  /** Schreibende Werkzeuge (Stufe 1: angekündigt, aber gesperrt). */
  write?: string[]
}

export interface RuntimeManifest {
  runtime: 1
  capabilities: {
    mcp?: { servers: RuntimeMcpServer[] }
  }
}

/** Fehlercodes, die die Seite als error.code sieht. */
export type RuntimeErrorCode =
  | 'no_manifest'
  | 'invalid_request'
  | 'not_declared'
  | 'consent_required'
  | 'consent_denied'
  | 'server_not_connected'
  | 'blocked'
  | 'write_not_allowed'
  | 'rate_limited'
  | 'too_large'
  | 'timeout'
  | 'tool_error'
  | 'unavailable'

export type RuntimeRequest =
  | { op: 'listTools'; server?: string }
  /** cache: 'fresh' = immer neu holen; 'only' = nur den gespeicherten Stand (für den ersten Anblick von watchTool). */
  | { op: 'callTool'; server: string; tool: string; input?: Record<string, unknown>; cache?: 'fresh' | 'only' }

export interface RuntimeToolResult {
  content: unknown[]
  structuredContent?: unknown
  isError?: boolean
}

export type RuntimeReply =
  | { ok: true; result: unknown; cachedAt?: string }
  | { ok: false; code: RuntimeErrorCode; message: string; server?: string }

export interface RuntimeServerInfo {
  server: string
  match?: string
  tools: string[]
  write: string[]
  /** Passender Connector im Projekt (Name) oder null = nicht verbunden. */
  connector: string | null
  /** Beschreibung der Werkzeuge laut letzter Prüfung des Connectors (fehlt: unbekannt). */
  descriptions: Record<string, string>
}

export interface RuntimeConsent {
  allow: boolean
  /** Erlaubte Werkzeuge als „server/werkzeug“. */
  tools: string[]
  at: string
  /** Herkunft der Fassungen, für die zugestimmt wurde: 'local' (dieses Gerät, Harness, du) oder 'team:<Autor>'. */
  origins?: string[]
  /** Connector-ID je Server zum Zeitpunkt der Zustimmung – ein anderer Connector verlangt eine neue Zustimmung. */
  connectors?: Record<string, string>
}

export interface RuntimeInfo {
  artifactId: string
  version: number
  checksum: string
  /** Wer diese Version angelegt hat (Harness oder Person), falls bekannt. */
  author: string | null
  servers: RuntimeServerInfo[]
  /** Zustimmung zu genau diesem Manifest, dieser Herkunft und diesen Connectors – oder null = (neu) fragen. */
  consent: RuntimeConsent | null
  /** Warum erneut gefragt wird (es gab schon eine Zustimmung): andere Person hat die Seite geändert, anderer Connector. */
  askAgain: 'author' | 'connector' | null
  /** Fassung kam über den Team-Abgleich von jemand anderem. */
  fromTeam: boolean
}

export interface RuntimeLogEntry {
  at: string
  server: string
  tool: string
  status: 'ok' | 'cache' | RuntimeErrorCode
  ms: number
  bytes: number
}

export interface RuntimeApi {
  /** Fähigkeiten einer Version (null: ohne Manifest). */
  'hub.runtime.info': (artifactId: string, version: number) => RuntimeInfo | null
  /** Aufruf der Seite (die Oberfläche ergänzt Artefakt und Version, der Hauptprozess das Projekt). */
  'hub.runtime.call': (artifactId: string, version: number, req: RuntimeRequest) => RuntimeReply
  /** Zustimmung speichern (je Artefakt und Manifest-Prüfsumme). */
  'hub.runtime.consent': (artifactId: string, version: number, decision: { allow: boolean; tools: string[] }) => RuntimeInfo | null
  /** Alle Zustimmungen eines Artefakts zurücknehmen und seinen Antwort-Speicher leeren. */
  'hub.runtime.revoke': (artifactId: string) => void
  /** Letzte Aufrufe (neueste zuerst). */
  'hub.runtime.log': (artifactId: string) => RuntimeLogEntry[]
}
