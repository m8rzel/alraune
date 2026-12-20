// Live-Artefakte (Stufe 1): Verträge zwischen Seite (Laufzeit-Skript), Oberfläche und Hauptprozess.
// Eine Artefakt-Version mit Manifest (alraune.json neben der Hauptdatei) darf über die Brücke lesende Werkzeuge der
// Connectors des Nutzers aufrufen – nie direkt ins Netz (CSP connect-src 'none'), immer über den Vermittler.
import type { LiveWriteSetting } from '../live-write'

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

/** Stufe für Regeln im Speicher: view < interact < admin; owner = nur wer den Datensatz angelegt hat (oder Admins). */
export type StoreLevel = 'view' | 'interact' | 'admin' | 'owner'
export interface StoreRule {
  read: StoreLevel
  write: StoreLevel
}

export interface RuntimeManifest {
  runtime: 1
  capabilities: {
    mcp?: { servers: RuntimeMcpServer[] }
    /** Gemeinsamer Speicher der Seite; Regeln je Sammlungspfad (IDs als *), z. B. { "aufgaben": {read:'view', write:'interact'} } */
    store?: { rules?: Record<string, StoreRule> }
    /** Dateien speichern (immer mit Speichern-Dialog) */
    downloads?: Record<string, never>
    /** Wer die Seite gerade offen hat: Anwesenheit und kurze Ereignisse, nichts wird gespeichert (Stufe 4) */
    room?: { topics?: Record<string, RoomLevel> }
    /** Kurze, gedächtnislose Antworten über die Harness des Betrachters, ohne Werkzeuge (Stufe 4) */
    ask?: Record<string, never>
    /** Netzzugang über den Vermittler: nur diese https-Adressen (Stufe 5) */
    fetch?: { allow: RuntimeFetchEntry[] }
  }
}

/** Erlaubte Adresse: https://host/pfadpräfix; methods Standard ['GET']; secrets = Platzhalter {{secret:NAME}}, die hier eingesetzt werden dürfen */
export interface RuntimeFetchEntry {
  url: string
  methods?: ('GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE')[]
  secrets?: string[]
}

/** Geheimnis im Tresor des Betrachters (der Wert verlässt den Hauptprozess nie) */
export interface RuntimeSecretView {
  name: string
  /** Hosts, an die der Wert gehen darf */
  hosts: string[]
  updatedAt: string
}

/** Wer ein Ereignis-Thema senden darf: interact = wer die Seite bearbeiten darf (Standard), admin = Besitzer/Admins */
export type RoomLevel = 'interact' | 'admin'

/** Raum-Teilnehmer, wie die Seite ihn sieht */
export interface RoomPeer {
  /** stabil für diese Sitzung der Seite */
  id: string
  /** Konto (user.id()) oder „local“ */
  user: string
  you: boolean
  state: Record<string, unknown>
}

/** Ereignisse vom Hauptprozess an eine Seite (über die Oberfläche) */
export type RuntimePush =
  | { topic: 'room.event'; room: string; event: string; data: unknown; from: { id: string; user: string } }
  | { topic: 'room.peers'; room: string; peers: RoomPeer[] }
  | { topic: 'ask.text'; askId: string; text: string; delta: string }

/** Datensatz im Speicher (so liegt er auch im Yjs-Dokument). */
export interface StoreRecord {
  data: Record<string, unknown>
  /** Wer ihn angelegt hat (user.id()) */
  owner: string
  /** Wer zuletzt geändert hat */
  by: string
  at: string
  /** Grabstein: gelöscht (bleibt stehen, damit Löschen signiert und nachvollziehbar ist; zählt zu den Grenzen) */
  deleted?: true
  /** Signatur von „by“ in geteilten Bereichen (sync/store-sig.ts) */
  sig?: string
}

export interface StoreQuery {
  where: [string, string, unknown][]
  orderBy: [string, 'asc' | 'desc'][]
  limit: number
}

/** Ergebnis für die Seite */
export interface StoreDoc {
  id: string
  path: string
  data: Record<string, unknown>
  owner: string
  updatedAt: string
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
  | 'forbidden'
  /** schreibendes Werkzeug: die Oberfläche fragt mit Vorschau der Eingabe und ruft dann erneut auf */
  | 'confirm_required'
  /** Fähigkeit hier nicht verfügbar (keine passende Harness, Org-Richtlinie, Gast) – die Seite blendet die Funktion aus */
  | 'not_granted'
  | 'cancelled'
  /** sample.json: die Antwort war kein gültiges JSON */
  | 'invalid_json'
  /** fetch: Geheimnis fehlt im Tresor oder ist für diesen Host nicht freigegeben */
  | 'secret_missing'

export type RuntimeRequest =
  | { op: 'listTools'; server?: string }
  /**
   * cache: 'fresh' = immer neu holen; 'only' = nur den gespeicherten Stand (für den ersten Anblick von watchTool);
   * 'watch' = wie fresh, aus watchTool – der Aufruf wird (verschlüsselt) gemerkt, damit geplantes Auffrischen ihn wiederholen kann.
   */
  | { op: 'callTool'; server: string; tool: string; input?: Record<string, unknown>; cache?: 'fresh' | 'only' | 'watch' }
  | { op: 'store.get'; path: string }
  | { op: 'store.query'; collection: string; query?: unknown }
  | { op: 'store.set'; path: string; data: Record<string, unknown>; merge?: boolean }
  | { op: 'store.add'; collection: string; data: Record<string, unknown> }
  | { op: 'store.delete'; path: string }
  /** data: Text oder Bytes; höchstens 25 MB */
  | { op: 'download'; filename: string; data: string | Uint8Array; mimeType?: string }
  /** Raum betreten (name '' = Raum der Seite); instance = diese Seiten-Instanz (die Oberfläche setzt sie) */
  | { op: 'room.join'; instance: string; room: string }
  | { op: 'room.leave'; instance: string; room: string }
  | { op: 'room.emit'; instance: string; room: string; event: string; data: unknown }
  | { op: 'room.presence'; instance: string; room: string; state: Record<string, unknown> }
  /** Kurze Antwort; askId vergibt die Seite (für Abbruch und Zwischenstände) */
  | { op: 'ask'; instance: string; askId: string; messages: AskMessage[]; system?: string }
  | { op: 'ask.cancel'; instance: string; askId: string }
  | { op: 'ask.limits' }
  /** Netz: Adresse aus der Liste; Platzhalter {{secret:NAME}} nur in Headern und Körper (nie in der Adresse) setzt der Vermittler ein */
  | { op: 'fetch'; url: string; method: string; headers?: Record<string, string>; body?: string }

export interface AskMessage {
  role: 'user' | 'assistant'
  content: string
}

export interface RuntimeToolResult {
  content: unknown[]
  structuredContent?: unknown
  isError?: boolean
}

export type RuntimeReply =
  | { ok: true; result: unknown; cachedAt?: string }
  | {
      ok: false
      code: RuntimeErrorCode
      message: string
      server?: string
      /** Connector ist da, aber in diesem Projekt aus */ inactive?: true
      /** ask: Teilantwort bis zum Abbruch */ text?: string
      /** confirm_required: was die Oberfläche zur Bestätigung zeigt und zurückgibt (fetch) */ confirm?: Omit<RuntimeWriteDecision, 'always'>
    }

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
  /** Kurze Antworten über die eigene Harness erlaubt (Fähigkeit ask) */
  ask?: boolean
  at: string
  /** Herkunft der Fassungen, für die zugestimmt wurde: 'local' (dieses Gerät, Harness, du) oder 'team:<Autor>'. */
  origins?: string[]
  /** Connector-ID je Server zum Zeitpunkt der Zustimmung – ein anderer Connector verlangt eine neue Zustimmung. */
  connectors?: Record<string, string>
  /** Wer zugestimmt hat (user.id()); eine andere Person auf diesem Gerät wird selbst gefragt. */
  account?: string
  /** Älterer Stand („immer erlauben“ je Werkzeug): wirkt nur noch, wenn Ändern ohne Nachfrage erlaubt ist (autoWrite in RuntimeInfo). */
  alwaysWrite?: string[]
  /** Häkchen „Änderungen dieser Seite ohne Nachfrage erlauben“: erlaubte schreibende Werkzeuge und Methoden laufen ohne Bestätigung je Aufruf – solange Einstellung und Org-Richtlinie es zulassen */
  autoWrite?: boolean
  /** Geplantes Auffrischen (ausdrücklich eingeschaltet): beobachtete lesende Aufrufe alle everyMin Minuten, auch ohne offene Seite */
  refresh?: { everyMin: number }
  /** Hosts, die die Seite über fetch erreichen darf (Zustimmung je Host) */
  hosts?: string[]
}

/** Entscheidung im Zustimmungsdialog; autoWrite = „Änderungen dieser Seite ohne Nachfrage erlauben“ */
export interface RuntimeConsentDecision {
  allow: boolean
  tools: string[]
  ask?: boolean
  hosts?: string[]
  autoWrite?: boolean
}

/** Antwort der Oberfläche auf „Dieser Aufruf ändert Daten“ */
export interface RuntimeWriteDecision {
  server: string
  tool: string
  input: Record<string, unknown>
  /** Änderungen dieser Seite (dieser Fassung des Manifests) künftig ohne Nachfrage – nur, wenn autoWrite erlaubt ist */
  always?: boolean
}

export interface RuntimeInfo {
  artifactId: string
  version: number
  checksum: string
  /** Wer diese Version angelegt hat (Harness oder Person), falls bekannt. */
  author: string | null
  servers: RuntimeServerInfo[]
  /** Ändern ohne Nachfrage ist hier erlaubt (eigene Einstellung und ggf. Org-Richtlinie); dann bietet die Zustimmung das Häkchen an */
  autoWrite: boolean
  /** Zustimmung zu genau diesem Manifest, dieser Herkunft und diesen Connectors – oder null = (neu) fragen. */
  consent: RuntimeConsent | null
  /** Warum erneut gefragt wird (es gab schon eine Zustimmung): andere Person hat die Seite geändert, anderer Connector. */
  askAgain: 'author' | 'connector' | 'account' | null
  /** Fassung kam über den Team-Abgleich von jemand anderem. */
  fromTeam: boolean
  /** Speicher erklärt (Regeln je Sammlung) */
  store: { rules: Record<string, StoreRule> } | null
  downloads: boolean
  room: { topics: Record<string, RoomLevel> } | null
  /** ask erklärt; harness = womit geantwortet würde (null: hier keine passende Harness) */
  ask: { harness: string | null; reason: string | null } | null
  /** fetch erklärt: je Host Pfade, Methoden, Geheimnisse; missing = Geheimnisse, die im Tresor für den Host fehlen */
  fetch: { host: string; paths: string[]; methods: string[]; secrets: string[]; missing: string[] }[] | null
  /** Geplantes Auffrischen: wie viele Aufrufe die Seite beobachtet (watchTool), eingeschaltet in consent.refresh */
  watched: number
  /** user.id() in der Seite: Konto im Abgleich, sonst „local“ */
  userId: string
}

export interface RuntimeLogEntry {
  at: string
  server: string
  tool: string
  status: 'ok' | 'write' | 'cache' | 'cancelled' | RuntimeErrorCode
  ms: number
  bytes: number
}

export interface RuntimeApi {
  /** Fähigkeiten einer Version (null: ohne Manifest). */
  'hub.runtime.info': (artifactId: string, version: number) => RuntimeInfo | null
  /** Aufruf der Seite (die Oberfläche ergänzt Artefakt und Version, der Hauptprozess das Projekt). */
  'hub.runtime.call': (artifactId: string, version: number, req: RuntimeRequest) => RuntimeReply
  /** Zustimmung speichern (je Artefakt und Manifest-Prüfsumme). */
  'hub.runtime.consent': (artifactId: string, version: number, decision: RuntimeConsentDecision) => RuntimeInfo | null
  /** Seiten-Instanz geschlossen (Kanal weg): Räume verlassen, laufende Antworten abbrechen */
  'hub.runtime.closeInstance': (instance: string) => void
  /** Schreibenden Aufruf freigeben (einmal, oder künftig ohne Nachfrage, wenn erlaubt); danach ruft die Oberfläche erneut auf. */
  'hub.runtime.confirmWrite': (artifactId: string, version: number, decision: RuntimeWriteDecision) => void
  /** Alle Zustimmungen eines Artefakts zurücknehmen und seinen Antwort-Speicher leeren. */
  'hub.runtime.revoke': (artifactId: string) => void
  /** Letzte Aufrufe (neueste zuerst). */
  'hub.runtime.log': (artifactId: string) => RuntimeLogEntry[]
  /** Geplantes Auffrischen ein (everyMin, mindestens 15) oder aus (null); braucht eine Zustimmung mit allow */
  'hub.runtime.setRefresh': (artifactId: string, version: number, everyMin: number | null) => RuntimeInfo | null
  /** Einstellungen › Live-Seiten: Änderungen jedes Mal bestätigen (Standard) oder ohne Nachfrage erlauben */
  'hub.runtime.writeSetting': () => LiveWriteSetting
  'hub.runtime.setWriteSetting': (v: LiveWriteSetting) => LiveWriteSetting
  /** Tresor „Geheimnisse für Live-Seiten“: nur Namen und Hosts, nie Werte */
  'hub.runtime.secrets.list': () => RuntimeSecretView[]
  /** Anlegen/ändern; value leer = Wert behalten (nur Hosts ändern) */
  'hub.runtime.secrets.save': (input: { name: string; value?: string; hosts: string[] }) => RuntimeSecretView[]
  'hub.runtime.secrets.remove': (name: string) => RuntimeSecretView[]
}
