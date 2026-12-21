// Schnittstelle zwischen App und Server (REST unter /v1, Live-Meldungen per WebSocket /v1/live).
// Der Server sieht nur: Konten (E-Mail), öffentliche Schlüssel, Mitgliedschaften, Zeitpunkte, Größen.
// Alle Inhalte, Titel eingeschlossen, kommen als Hülle (envelope.ts) an.

export const PROTOCOL_VERSION = 1
/** älteste Protokollversion, die dieser Stand (App wie Server) noch spricht. Erst anheben, wenn der Code die ältere
 *  Version wirklich nicht mehr bedient – dann melden alte Apps „Bitte aktualisieren“ statt still falsch zu arbeiten. */
export const PROTOCOL_MIN = 1

/**
 * Versionsverträglichkeit App ↔ Server. Die App schickt bei jeder Anfrage ihre Protokollversion und ihre App-Version
 * mit; der Server lehnt mit 426 (code 'upgrade') ab, wenn die App zu alt ist (Protokoll unter `protocolMin` oder
 * App-Version unter `minApp`). Ist der Server zu alt (sein `protocol` liegt unter PROTOCOL_MIN der App), erkennt die
 * App das an GET /v1/info (checkCompatibility) und meldet „Server ist älter …“. Fehlen die Köpfe (ältere Apps,
 * Web-Ansicht), prüft der Server nichts.
 */
export const CLIENT_PROTOCOL_HEADER = 'x-client-protocol'
export const CLIENT_VERSION_HEADER = 'x-client-version'

export interface ServerInfo {
  name: string
  /** höchste Protokollversion des Servers */
  protocol: number
  /** älteste Protokollversion, die der Server noch annimmt (ältere Server: fehlt = gleich `protocol`) */
  protocolMin?: number
  /** älteste App-Version (x.y.z), die der Server annimmt; null/fehlt = jede */
  minApp?: string | null
  /** Gehosteter Dienst (Stufen und Grenzen); selbst gehostet immer false */
  hosted: boolean
  auth: ('email' | 'oidc' | 'passkey')[]
  /** Fähigkeiten über das Protokoll hinaus (z. B. SERVER_FEATURE_STORE_ADMIN); fehlt = keine */
  features?: string[]
}

// ---------- Anmeldung ----------
/** POST /v1/auth/email → AuthPending. Der Server verschickt einen Code (in der Entwicklung: Server-Log). */
export interface AuthEmailRequest { email: string }
export interface AuthPending { pending: string; expiresAt: string }
/** POST /v1/auth/verify → AuthSession */
export interface AuthVerifyRequest { pending: string; code: string }
export interface Account { id: string; email: string; identity: PublicIdentityWire | null }
export interface AuthSession { token: string; account: Account }
/**
 * Anmeldung über den Firmen-Identitätsanbieter (OpenID Connect, nur wenn /v1/info 'oidc' meldet), ohne lokalen Port:
 * POST /v1/auth/oidc/begin → OidcBegin. Die App öffnet `url` im System-Browser und zeigt `userCode` an.
 * Der Browser landet nach dem Anbieter auf einer Bestätigungsseite mit demselben Code; erst nach „Bestätigen“ dort
 * liefert POST /v1/auth/oidc/poll { poll } die Sitzung (gleiche Art wie nach dem E-Mail-Code). `poll` ist geheim und
 * nur einmal einlösbar; der Vorgang verfällt nach `expiresAt`.
 */
export interface OidcBegin { url: string; poll: string; userCode: string; expiresAt: string }
export interface OidcPollRequest { poll: string }
export type OidcPollResult = { status: 'pending' } | ({ status: 'done' } & AuthSession)
/** POST /v1/auth/session (angemeldet) → AuthSession: zweite Anmeldung für ein Gerät, das gerade gekoppelt wird.
 *  Sitzungen ohne Gerät gelten 15 Minuten (bis zur Geräte-Registrierung); gebundene Sitzungen laufen nach 180 Tagen ab.
 *  Wird ein Gerät entfernt, enden seine Sitzungen und die von ihm ausgestellten, die noch an kein Gerät gebunden sind
 *  (eine gebundene steht als eigenes Gerät in der Liste und wird dort einzeln entfernt).
 *  DELETE /v1/auth/session (angemeldet) → 204: beendet die eigene Sitzung (Abmelden, Wechsel des Speicherorts). */

export interface PublicIdentityWire { id: string; boxPublic: string; signPublic: string }
/** PUT /v1/me/identity – nur einmal setzbar; gleicher Wert erneut ist erlaubt */

// ---------- Geräte ----------
/**
 * POST /v1/devices { certificate, proof } → DeviceWire (201 neu, 200 schon bekannt); GET /v1/devices → DeviceWire[]; DELETE /v1/devices/:id
 * proof = deviceBindProof(Geräte-Schlüssel, Token der Anfrage): bindet die Anmeldung an das Gerät (180 Tage). Nur so –
 * ein X-Device-Kopf allein bindet nie. Ein bekanntes Gerät meldet sich nach neuer Anmeldung mit demselben Zertifikat
 * und frischem proof wieder an. Ohne gültigen proof: 403.
 */
export interface DeviceWire { id: string; name: string; certificate: string; createdAt: string; lastSeenAt: string | null }

// ---------- Bereiche (Spaces) ----------
export type SpaceKind = 'private' | 'shared' | 'team' | 'org'
/** guest: Gast – sieht genau ein geteiltes Projekt (nur Bereiche 'shared'), liest und kommentiert wie commenter, sieht von den Mitgliedern nur die Besitzer */
export type SpaceRole = 'owner' | 'admin' | 'editor' | 'commenter' | 'guest' | 'viewer'
/** POST /v1/spaces { id, kind, sealedKey } legt an (Ersteller = owner); GET /v1/spaces → SpaceWire[] (eigene Mitgliedschaften) */
export interface SpaceWire { id: string; kind: SpaceKind; role: SpaceRole; sealedKey: string; keyVersion: number; createdAt: string }

// ---------- Objekte und Änderungs-Log ----------
export type ObjectKind = 'project' | 'thread' | 'chat' | 'artifact'
/** POST /v1/spaces/:space/objects { id, kind, wrappedKey, meta } */
export interface ObjectWire {
  id: string
  space: string
  kind: ObjectKind
  /** Inhalts-Schlüssel, mit dem Raum-Schlüssel verschlossen (AAD: objekt-id) */
  wrappedKey: string
  /** Verschlüsselte Metadaten (Titel …) */
  meta: string
  createdAt: string
  deleted: boolean
}

/** POST /v1/objects/:id/log { entries, keyVersion? } → { seqs } (ohne keyVersion gilt die aktuelle) */
export interface LogAppend { entries: { id: string; body: string }[]; keyVersion?: number }
export interface LogEntryWire {
  seq: number
  object: string
  id: string
  body: string
  device: string | null
  size: number
  at: string
  /** Version des Inhalts-Schlüssels, mit dem der Eintrag verschlossen ist (wire-share.ts) */
  keyVersion: number
}

/**
 * Gleichzeitiges Bearbeiten (Yjs, docs/CRYPTO.md): Änderungen an Docs und Designs liegen als eigene Einträge im Log des
 * Projekts. Ihre Kennung beginnt mit COMPACTABLE_PREFIX – nur solche Einträge darf POST /v1/objects/:id/compact löschen.
 * POST /v1/objects/:id/compact { entry: { id, body }, remove: string[], keyVersion? } → { seq, removed }
 * hängt `entry` (die Momentaufnahme) an und löscht danach die genannten Einträge desselben Objekts (höchstens
 * COMPACT_MAX_REMOVE, nur Kennungen mit dem Präfix). Rechte wie beim Anhängen.
 */
export const COMPACTABLE_PREFIX = 'yjs-'
export const COMPACT_MAX_REMOVE = 5000
export interface LogCompact { entry: { id: string; body: string }; remove: string[]; keyVersion?: number }

/**
 * GET /v1/feed?after=<seq>&limit=<n>[&count=1] – alle neuen Einträge aus allen erreichbaren Objekten, aufsteigend nach seq.
 * Mit count=1 (nur für die erste Seite gedacht) nennt `total`, wie viele Einträge nach `after` insgesamt anstehen –
 * für die Fortschrittsanzeige; ältere Server lassen es weg. Ebenso GET /v1/objects/:id/log.
 */
export interface FeedPage { entries: LogEntryWire[]; objects: ObjectWire[]; last: number; more: boolean; total?: number }

/** WebSocket /v1/live (Token im ersten Frame {type:'auth', token}): Server meldet {type:'feed', last} */
/** hello.features: Fähigkeiten des Live-Kanals (z. B. SERVER_FEATURE_ROOM_RELAY); ältere Server: keine */
export type LiveMessage = { type: 'feed'; last: number } | { type: 'hello'; account: string; features?: string[] }

/**
 * Räume von Live-Seiten über den Live-Kanal (nach der Anmeldung; nur wenn hello.features SERVER_FEATURE_ROOM_RELAY nennt).
 * Der Server speichert nichts und sieht nur Objekt und Marke (artifactTag(objekt, 'room:<artifact>/<raum>')); body ist mit
 * dem Inhalts-Schlüssel des Objekts verschlossen. Weitergereicht wird an alle anderen Verbindungen im selben Raum; den
 * Absender (Konto, Verbindung) setzt der Server.
 *  Client → Server: room.join / room.leave {object, tag}; room.send {object, tag, kv, body}
 *  Server → Client: room.msg {object, tag, kv, body, from: {account, conn}}; room.left {conn} (Verbindung zu)
 */
export const SERVER_FEATURE_ROOM_RELAY = 'room-relay'
export const ROOM_BODY_MAX = 24 * 1024
export type RoomClientMessage =
  | { type: 'room.join' | 'room.leave'; object: string; tag: string }
  | { type: 'room.send'; object: string; tag: string; kv: number; body: string }
export type RoomServerMessage =
  | { type: 'room.msg'; object: string; tag: string; kv: number; body: string; from: { account: string; conn: string } }
  | { type: 'room.left'; conn: string }
/** Schließcode des Live-Kanals: Konto zum Löschen vorgemerkt – nicht neu verbinden, bis ein Abgleich wieder klappt */
export const LIVE_CLOSE_DELETION_PENDING = 4403

// ---------- Kopplung ----------
/**
 * Alle Kopplungs-Aufrufe sind angemeldet und nur für dasselbe Konto erlaubt, das die Kopplung angelegt hat (sonst 404).
 * Ablauf (Vergleichscode erst nach beidseitiger Festlegung – Commit, dann Aufdecken):
 *  1. neues Gerät:  POST /v1/pairing { pairingId } (10 Minuten gültig); das Angebot (QR/Text) trägt pub und commit = H(nonceN)
 *  2. altes Gerät:  PUT  /v1/pairing/:id/challenge { nonce: nonceO }   (einmal setzbar, sonst 409)
 *  3. neues Gerät:  GET  /v1/pairing/:id/challenge → PairingNonce | 404; dann PUT /v1/pairing/:id/reveal { nonce: nonceN } (einmal)
 *  4. altes Gerät:  GET  /v1/pairing/:id/reveal → PairingNonce | 404; prüft commit, beide zeigen denselben Code
 *  5. altes Gerät:  PUT  /v1/pairing/:id/answer { sealed } (einmal);  neues Gerät: GET …/answer → PairingAnswer | 404 (einmal abholbar, danach gelöscht)
 * nonce: 32 Byte base64url (43 Zeichen).
 */
export interface PairingNonce { nonce: string }
export interface PairingAnswer { sealed: string }

// ---------- Fehler ----------
/** deletion_pending: Konto zum Löschen vorgemerkt (Karenzzeit) – die App zeigt die Meldung und versucht es nicht dauernd neu */
export interface ErrorWire {
  error: string
  code?: 'limit' | 'auth' | 'forbidden' | 'not_found' | 'conflict' | 'invalid' | 'expired' | 'upgrade' | 'deletion_pending'
  /** Nur bei deletion_pending: Zeitpunkt der endgültigen Löschung (ISO), damit die App die Meldung in ihrer Sprache baut */
  deleteAt?: string
  /** Nur bei deletion_pending: Konto-Seiten zum Zurücknehmen (fehlt ohne PUBLIC_URL) */
  undoUrl?: string
}

// ---------- Große Dateien (verschlüsselte Anhänge in Teilen) ----------
// POST   /v1/objects/:id/blobs          {id, size, parts} → BlobWire (201 neu, 200 gleiche Ankündigung: Wiederaufnahme)
// PUT    /v1/blobs/:id/parts/:n         Rohbytes (application/octet-stream) → 204
// POST   /v1/blobs/:id/complete         → BlobWire (alle Teile da, Summe = size)
// GET    /v1/blobs/:id                  → BlobWire
// GET    /v1/blobs/:id/parts/:n         → Rohbytes (nur abgeschlossene Blobs)
// DELETE /v1/blobs/:id                  → 204 (hochladendes Konto, owner oder admin)
// Schreiben wie beim Log: owner/admin/editor des Bereichs, dem das Objekt gehört; Lesen: jedes Mitglied.
// Der Server sieht nur Chiffrat: Schlüssel, Name und Prüfsumme der Datei stehen verschlossen in der Nachricht.
/** Mehrbytes je Teil im Format der App (Nonce 24 + Prüfwert 16): Klartext ≈ size − parts × BLOB_PART_OVERHEAD */
export const BLOB_PART_OVERHEAD = 40
export interface BlobWire {
  id: string
  object: string
  /** angekündigte Größe des Chiffrats in Byte (Summe aller Teile) */
  size: number
  parts: number
  complete: boolean
  /** Nummern der schon hochgeladenen Teile */
  uploaded: number[]
  createdAt: string
}
