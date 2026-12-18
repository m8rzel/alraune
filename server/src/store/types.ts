// Schmale Speicher-Schnittstelle. Zwei Umsetzungen (SQLite, Postgres) teilen dieselbe Logik in sql-store.ts,
// unterscheiden sich nur im Treiber (Sql) und in den Migrationen.
import type { ObjectKind, SpaceKind, SpaceRole } from '@alraune/protocol'

export interface AccountRow { id: string; email: string; identity_id: string | null; box_public: string | null; sign_public: string | null; created_at: number }
export interface PendingRow { id: string; email: string; code_hash: string; expires_at: number; attempts: number }
export interface SessionRow {
  token_hash: string
  account_id: string
  device_id: string | null
  /** Gerät, dessen Sitzung diese per POST /v1/auth/session ausgestellt hat */
  issued_by_device: string | null
  created_at: number
  last_seen_at: number
  expires_at: number
}
/** Sitzung samt Zustand des gebundenen Geräts (null, wenn ungebunden oder das Gerät fehlt) */
export interface SessionLookup extends SessionRow { device_account_id: string | null; device_revoked_at: number | null }
export interface DeviceRow { id: string; account_id: string; name: string; certificate: string; created_at: number; last_seen_at: number | null; revoked_at: number | null }
export interface MembershipRow { id: string; kind: SpaceKind; created_at: number; key_version: number; role: SpaceRole; sealed_key: string; member_key_version: number }
export interface ObjectRow { id: string; space_id: string; kind: ObjectKind; wrapped_key: string; meta: string; created_at: number; deleted: number | boolean }
export interface LogRow { seq: number; object_id: string; entry_id: string; body: string; device_id: string | null; size: number; at: number }
export interface PairingRow {
  id: string
  account_id: string | null
  created_at: number
  expires_at: number
  challenge: string | null
  reveal: string | null
  answer: string | null
  picked_up: number | null
}
export type PairingField = 'challenge' | 'reveal' | 'answer'

export interface Store {
  readonly kind: 'sqlite' | 'postgres'
  close(): Promise<void>

  // Anmeldung
  createPending(p: Omit<PendingRow, 'attempts'>): Promise<void>
  getPending(id: string): Promise<PendingRow | null>
  /** erhöht die Fehlversuche und liefert den neuen Stand */
  bumpPendingAttempts(id: string): Promise<number>
  deletePending(id: string): Promise<void>
  /** Konto zur E-Mail holen oder anlegen */
  ensureAccount(email: string, newId: string, now: number): Promise<AccountRow>
  getAccount(id: string): Promise<AccountRow | null>
  /** Identität einmalig setzen: 'ok' (neu oder gleich), 'conflict' (anderer Wert schon gesetzt) */
  setIdentity(accountId: string, identity: { id: string; boxPublic: string; signPublic: string }): Promise<'ok' | 'conflict'>
  createSession(s: SessionRow): Promise<void>
  getSession(tokenHash: string): Promise<SessionLookup | null>
  touchSession(tokenHash: string, now: number): Promise<void>
  /** bindet eine ungebundene Sitzung an ein Gerät und setzt den neuen Ablauf; false, wenn sie schon gebunden war */
  bindSession(tokenHash: string, deviceId: string, expiresAt: number): Promise<boolean>
  deleteSession(tokenHash: string): Promise<boolean>

  // Geräte
  /** 'created', 'exists' (gleiches Konto, gleiches Gerät) oder 'conflict' (fremdes Konto oder widerrufen) */
  insertDevice(d: DeviceRow): Promise<'created' | 'exists' | 'conflict'>
  getDevice(id: string): Promise<DeviceRow | null>
  listDevices(accountId: string): Promise<DeviceRow[]>
  /** widerruft das Gerät und löscht seine Sitzungen samt der von ihm ausgestellten; null = nicht gefunden, sonst die gelöschten Token-Hashes */
  revokeDevice(accountId: string, id: string, now: number): Promise<string[] | null>
  touchDevice(id: string, now: number): Promise<void>

  // Bereiche
  /** legt Bereich samt Besitzer an; 'exists' wenn die id schon vergeben ist */
  createSpace(s: { id: string; kind: SpaceKind; accountId: string; sealedKey: string; now: number }): Promise<'created' | 'exists'>
  getMembership(spaceId: string, accountId: string): Promise<MembershipRow | null>
  listMemberships(accountId: string): Promise<MembershipRow[]>
  /** Mitglied hinzufügen/ändern (Einladungen folgen; jetzt für Tests und spätere Endpunkte) */
  putMember(m: { spaceId: string; accountId: string; role: SpaceRole; sealedKey: string; keyVersion: number }): Promise<void>
  memberAccounts(spaceId: string): Promise<string[]>

  // Objekte und Log
  /** 'created', 'exists' (gleicher Bereich und Typ – idempotent) oder 'conflict' */
  createObject(o: Omit<ObjectRow, 'deleted'>): Promise<'created' | 'exists' | 'conflict'>
  getObject(id: string): Promise<ObjectRow | null>
  listObjects(spaceId: string): Promise<ObjectRow[]>
  getObjects(ids: string[]): Promise<ObjectRow[]>
  /** hängt idempotent an (gleiche Eintrags-id → bestehende seq) und liefert die seqs in Eingabe-Reihenfolge.
   *  quotaBytes > 0: 'quota', wenn ein Besitzer des Bereichs damit über seiner Grenze läge (nichts wird angehängt) */
  appendLog(objectId: string, deviceId: string | null, entries: { id: string; body: string; size: number }[], now: number, quotaBytes?: number): Promise<number[] | 'quota'>
  /** Summe der Log-Größen in allen Bereichen, deren Besitzer das Konto ist */
  usageBytes(accountId: string): Promise<number>
  readLog(objectId: string, after: number, limit: number): Promise<LogRow[]>
  /** Einträge aus allen Bereichen, in denen das Konto Mitglied ist */
  feed(accountId: string, after: number, limit: number): Promise<LogRow[]>

  // Kopplung
  createPairing(p: { id: string; accountId: string; createdAt: number; expiresAt: number }): Promise<boolean>
  getPairing(id: string): Promise<PairingRow | null>
  /** setzt ein Feld genau einmal und nur in der Reihenfolge challenge → reveal → answer.
   *  'not_found' auch bei fremdem Konto oder Ablauf; 'conflict' wenn schon gesetzt; 'order' wenn der Vorgänger fehlt */
  setPairingField(id: string, accountId: string, field: PairingField, value: string, now: number): Promise<'ok' | 'not_found' | 'conflict' | 'order'>
  /** liefert die Antwort genau einmal und löscht das Angebot (nur für das eigene Konto, nicht abgelaufen) */
  takePairingAnswer(id: string, accountId: string, now: number): Promise<string | null>

  /** Abgelaufenes entfernen (Anmeldecodes, Kopplungen, Sitzungen) */
  cleanup(now: number): Promise<void>
}
