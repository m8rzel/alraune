// Schmale Speicher-Schnittstelle. Zwei Umsetzungen (SQLite, Postgres) teilen dieselbe Logik in sql-store.ts,
// unterscheiden sich nur im Treiber (Sql) und in den Migrationen.
import type { ArtifactRole, ObjectKind, OrgRole, SpaceKind, SpaceRole } from '@alraune/protocol'
import type { BillingStore } from './billing-store'
import type { WebStore } from './web-store'

export interface AccountRow {
  id: string
  email: string
  identity_id: string | null
  box_public: string | null
  sign_public: string | null
  created_at: number
  /** Löschen vorgemerkt am / endgültig gelöscht ab (Migration 13); null = nicht vorgemerkt */
  delete_requested_at?: number | null
  delete_after?: number | null
}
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
export interface SessionLookup extends SessionRow {
  device_account_id: string | null
  device_revoked_at: number | null
  /** Konto zum Löschen vorgemerkt bis (gesperrt für die App); null = nicht vorgemerkt */
  account_delete_after: number | null
}
export interface DeviceRow { id: string; account_id: string; name: string; certificate: string; created_at: number; last_seen_at: number | null; revoked_at: number | null }
export interface MembershipRow {
  id: string
  kind: SpaceKind
  created_at: number
  key_version: number
  role: SpaceRole
  sealed_key: string
  member_key_version: number
  /** verschlossener Name ('' bei privaten Bereichen) */
  meta: string
  rotation_due: number | boolean
  org_id: string | null
  /** MemberGrant als JSON (null beim Ersteller) */
  grant_json: string | null
  member_count: number
}
export interface SpaceRow { id: string; kind: SpaceKind; created_at: number; key_version: number; meta: string; rotation_due: number | boolean; org_id: string | null }
/** Mitglied samt Konto-Angaben (GET /v1/spaces/:space/members) */
export interface MemberRow {
  account_id: string
  email: string
  role: SpaceRole
  key_version: number
  grant_json: string | null
  identity_id: string | null
  box_public: string | null
  sign_public: string | null
}
export interface ObjectKeyRow { object_id: string; key_version: number; wrapped_key: string }
export interface ObjectRightRow { object_id: string; tag: string; account_id: string; role: ArtifactRole }
export interface LinkRow { id: string; account_id: string; object_id: string; body: string; size: number; created_at: number; updated_at: number; expires_at: number | null }
export interface OrgRow { id: string; meta: string; space_id: string; policies: string; recovery_account: string | null; recovery_endorsement?: string | null; created_at: number }
/** Organisation aus Sicht eines Mitglieds */
export interface OrgMembershipRow extends OrgRow { role: OrgRole }
export interface OrgMemberRow {
  account_id: string
  email: string
  role: OrgRole
  identity_id: string | null
  box_public: string | null
  sign_public: string | null
  /** ist schon Mitglied des Org-Bereichs (hat also Schlüssel) */
  in_space: number | boolean
}
export interface InviteRow { id: string; org_id: string; email: string; role: OrgRole; invited_by: string; created_at: number; expires_at: number }
/** Einladung samt Org-Name (verschlossen) und E-Mail des Einladenden */
export interface InviteViewRow extends InviteRow { org_meta: string; invited_by_email: string }
export interface TeamRow { id: string; meta: string; member_count: number }
export type GrantResult = 'created' | 'updated' | 'version' | 'last_owner' | 'not_found'
export interface RotationInput {
  spaceId: string
  keyVersion: number
  members: { accountId: string; role: SpaceRole; sealedKey: string; grantJson: string }[]
  objects: { id: string; wrappedKey: string }[]
}
export interface ObjectRow { id: string; space_id: string; kind: ObjectKind; wrapped_key: string; meta: string; created_at: number; deleted: number | boolean }
export interface LogRow { seq: number; object_id: string; entry_id: string; body: string; device_id: string | null; size: number; at: number; key_version: number }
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
/** Großer Inhalt in Teilen (Chiffrat im Blob-Speicher); stored = Summe der schon hochgeladenen Teile */
export interface BlobRow {
  id: string
  object_id: string
  account_id: string
  size: number
  parts: number
  complete: number | boolean
  created_at: number
  completed_at: number | null
  stored: number
}
export type BlobCreateResult = 'created' | 'exists' | 'conflict' | 'quota'

/** laufende Firmenkonto-Anmeldung (OIDC); Geheimnisse nur als Hash, nonce/verifier nur bis zum Rücksprung */
export interface OidcFlowRow {
  id: string
  poll_hash: string
  /** Hash des Codes, den die Person auf der Server-Seite eintippt (normalisiert: ohne Bindestrich, groß) */
  user_code_hash: string
  created_at: number
  expires_at: number
  /** nach /start: Bindung an den Browser (Hash des Cookies), state, nonce, PKCE */
  binding_hash: string | null
  state_hash: string | null
  nonce: string | null
  verifier: string | null
  /** nach /callback */
  account_email: string | null
  confirm_hash: string | null
  confirmed: number | boolean
  /** falsch eingetippte Codes */
  attempts: number
  error: string | null
}
export type OidcFlowPatch = Partial<Omit<OidcFlowRow, 'id' | 'poll_hash' | 'user_code_hash' | 'created_at' | 'expires_at' | 'attempts'>>

export interface Store {
  readonly kind: 'sqlite' | 'postgres'
  /** Abos und Webhook-Ereignisse (Phase 3) */
  readonly billing: BillingStore
  /** Konto-Seiten im Web: Browser-Sitzungen, Passkeys, Löschen, Export (Migration 12) */
  readonly web: WebStore
  close(): Promise<void>
  /** Datenbank antwortet (für /readyz) */
  ping(): Promise<void>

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
  createSpace(s: { id: string; kind: SpaceKind; accountId: string; sealedKey: string; now: number; meta?: string; orgId?: string | null }): Promise<'created' | 'exists'>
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
   *  quotaBytes > 0: 'quota', wenn ein Besitzer des Bereichs damit über seiner Grenze läge (nichts wird angehängt).
   *  keyVersion: muss die aktuelle des Bereichs sein ('version'); null/fehlend = aktuelle (Phase-1-Clients) */
  appendLog(
    objectId: string,
    deviceId: string | null,
    entries: { id: string; body: string; size: number }[],
    now: number,
    quotaBytes?: number,
    keyVersion?: number | null,
  ): Promise<number[] | 'quota' | 'version'>
  /**
   * Verdichten (gleichzeitiges Bearbeiten, Yjs): hängt `entry` an und löscht danach die genannten Einträge desselben
   * Objekts – aber nur solche, deren Kennung mit COMPACTABLE_PREFIX beginnt (nie gewöhnliche Datensätze).
   * quotaBytes und keyVersion wie bei appendLog. Liefert die seq des neuen Eintrags und die Zahl gelöschter Einträge.
   */
  compactLog(
    objectId: string,
    deviceId: string | null,
    entry: { id: string; body: string; size: number },
    remove: string[],
    now: number,
    quotaBytes?: number,
    keyVersion?: number | null,
  ): Promise<{ seq: number; removed: number } | 'quota' | 'version'>
  /** Summe der Log-Größen in allen Bereichen, deren Besitzer das Konto ist */
  usageBytes(accountId: string): Promise<number>
  /** Dasselbe aufgeteilt: Log (Projekte, Nachrichten, Docs) und Dateien (Blobs, auch angekündigte) */
  usageDetail(accountId: string): Promise<{ logBytes: number; fileBytes: number }>
  readLog(objectId: string, after: number, limit: number): Promise<LogRow[]>
  /** Einträge aus allen Bereichen, in denen das Konto Mitglied ist */
  feed(accountId: string, after: number, limit: number): Promise<LogRow[]>
  /** Wie viele Einträge nach `after` anstehen (Fortschrittsanzeige der App; nur auf Nachfrage für die erste Seite) */
  countLog(objectId: string, after: number): Promise<number>
  countFeed(accountId: string, after: number): Promise<number>

  // Kopplung
  createPairing(p: { id: string; accountId: string; createdAt: number; expiresAt: number }): Promise<boolean>
  getPairing(id: string): Promise<PairingRow | null>
  /** setzt ein Feld genau einmal und nur in der Reihenfolge challenge → reveal → answer.
   *  'not_found' auch bei fremdem Konto oder Ablauf; 'conflict' wenn schon gesetzt; 'order' wenn der Vorgänger fehlt */
  setPairingField(id: string, accountId: string, field: PairingField, value: string, now: number): Promise<'ok' | 'not_found' | 'conflict' | 'order'>
  /** liefert die Antwort genau einmal und löscht das Angebot (nur für das eigene Konto, nicht abgelaufen) */
  takePairingAnswer(id: string, accountId: string, now: number): Promise<string | null>

  // Firmenkonto-Anmeldung (OIDC)
  createOidcFlow(f: Omit<OidcFlowRow, 'binding_hash' | 'state_hash' | 'nonce' | 'verifier' | 'account_email' | 'confirm_hash' | 'confirmed' | 'attempts' | 'error'>): Promise<void>
  /** nur nicht abgelaufene Vorgänge */
  findOidcFlow(by: 'id' | 'poll_hash' | 'state_hash', value: string, now: number): Promise<OidcFlowRow | null>
  /** setzt Felder nur, solange `expect` noch zutrifft (null = Spalte ist leer) und der Vorgang nicht abgelaufen ist; true bei Erfolg */
  updateOidcFlow(id: string, patch: OidcFlowPatch, expect: OidcFlowPatch, now: number): Promise<boolean>
  /** erhöht die Fehlversuche beim Code und liefert den neuen Stand (0 = Vorgang fehlt) */
  bumpOidcAttempts(id: string): Promise<number>
  /** löscht den Vorgang; true nur für den einen Aufrufer, der ihn tatsächlich gelöscht hat */
  deleteOidcFlow(id: string): Promise<boolean>
  countOidcFlows(now: number): Promise<number>


  // Große Dateien (verschlüsselte Anhänge in Teilen)
  /** legt einen Blob an; 'exists' bei gleicher Ankündigung (Wiederaufnahme), 'conflict' sonst.
   *  quotaBytes > 0: 'quota', wenn ein Besitzer des Bereichs mit size über seiner Grenze läge (Log + Blobs) */
  createBlob(b: { id: string; objectId: string; accountId: string; size: number; parts: number; now: number }, quotaBytes?: number): Promise<BlobCreateResult>
  getBlob(id: string): Promise<BlobRow | null>
  /** Nummern der schon hochgeladenen Teile, aufsteigend */
  blobParts(id: string): Promise<number[]>
  /** Teil vermerken (überschreibt einen gleich nummerierten). 'size': Summe der Teile läge über der Ankündigung;
   *  'complete': Blob ist schon abgeschlossen; 'not_found' */
  putBlobPart(id: string, idx: number, size: number): Promise<'ok' | 'size' | 'complete' | 'not_found'>
  /** abschließen, wenn alle Teile da sind und genau size ergeben */
  completeBlob(id: string, now: number): Promise<'ok' | 'missing' | 'size' | 'not_found'>
  /** Verwaltung löschen; liefert die Nummern der Teile (zum Löschen im Blob-Speicher) oder null */
  deleteBlob(id: string): Promise<number[] | null>
  /** nicht abgeschlossene Blobs, die vor `before` angelegt wurden (Aufräumen) */
  staleBlobs(before: number, limit: number): Promise<string[]>

  /** Abgelaufenes entfernen (Anmeldecodes, Kopplungen, Sitzungen, Links, OIDC-Vorgänge) */
  cleanup(now: number): Promise<void>

  // Teilen (Phase 2)
  findAccountByEmail(email: string): Promise<AccountRow | null>
  getSpace(id: string): Promise<SpaceRow | null>
  listMembers(spaceId: string): Promise<MemberRow[]>
  /** Freigabe eintragen (neu oder Rolle/Schlüssel ändern). 'version': keyVersion ist nicht die aktuelle des Bereichs;
   *  'last_owner': damit gäbe es keinen owner mehr */
  grantMember(m: { spaceId: string; accountId: string; role: SpaceRole; sealedKey: string; keyVersion: number; grantJson: string }): Promise<GrantResult>
  /** entfernt ein Mitglied, setzt rotation_due und löscht seine Links auf Objekte des Bereichs */
  removeMember(spaceId: string, accountId: string): Promise<'ok' | 'not_found' | 'last_owner'>
  /** Schlüsselwechsel atomar: 'version' (nicht bisherige + 1), 'members'/'objects' (Liste passt nicht zum Bestand) */
  rotateSpace(r: RotationInput): Promise<'ok' | 'version' | 'members' | 'objects'>
  getObjectKeys(objectId: string): Promise<ObjectKeyRow[]>
  /** Objekt in einen anderen Bereich: 'version' (keyVersion ≠ Ziel), 'history' (Einträge unter älteren Schlüsseln) */
  moveObject(m: { objectId: string; toSpace: string; wrappedKey: string; keyVersion: number; purgeLog?: { accountId: string } }): Promise<'ok' | 'version' | 'history' | 'not_found'>
  /** Rechte je Artefakt eines Objekts (Einschränkungen; account '*' = alle Schreibberechtigten außer owner/admin) */
  listObjectRights(objectId: string): Promise<ObjectRightRow[]>
  /** setzen (role) oder aufheben (null) */
  setObjectRight(objectId: string, tag: string, accountId: string, role: ArtifactRole | null): Promise<void>

  // Links
  createLink(l: LinkRow): Promise<'created' | 'conflict'>
  getLink(id: string): Promise<LinkRow | null>
  listLinks(accountId: string): Promise<LinkRow[]>
  updateLink(id: string, accountId: string, body: string, size: number, expiresAt: number | null | undefined, now: number): Promise<boolean>
  /** nur den Ablauf ändern (Inhalt bleibt) */
  setLinkExpiry(id: string, accountId: string, expiresAt: number | null): Promise<boolean>
  deleteLink(id: string, accountId: string): Promise<boolean>
  /** öffentlicher Abruf: nur solange der Ersteller noch Mitglied ist; samt Richtlinien der Organisation (JSON oder null),
   *  seiner heutigen Rolle im Bereich und der Organisation (für die Rechteprüfung im Aufrufer) */
  publicLink(id: string): Promise<{ body: string; expires_at: number | null; policies: string | null; account_id: string; role: SpaceRole; org_id: string | null } | null>

  // Organisationen (Phase 4)
  createOrg(o: { id: string; meta: string; spaceId: string; sealedKey: string; accountId: string; policies: string; now: number }): Promise<'created' | 'exists'>
  getOrg(id: string): Promise<OrgRow | null>
  listOrgs(accountId: string): Promise<OrgMembershipRow[]>
  getOrgRole(orgId: string, accountId: string): Promise<OrgRole | null>
  listOrgMembers(orgId: string): Promise<OrgMemberRow[]>
  countOrgMembers(orgId: string): Promise<number>
  orgOwners(orgId: string): Promise<string[]>
  updateOrg(id: string, patch: { meta?: string; policies?: string }): Promise<void>
  setOrgMemberRole(orgId: string, accountId: string, role: OrgRole): Promise<'ok' | 'not_found' | 'last_owner'>
  /** entfernt aus der Organisation und allen ihren Bereichen; liefert die betroffenen Bereiche */
  removeOrgMember(orgId: string, accountId: string): Promise<string[] | 'not_found' | 'last_owner'>
  createInvite(i: InviteRow): Promise<void>
  getInvite(id: string): Promise<InviteRow | null>
  listOrgInvites(orgId: string, now: number): Promise<InviteViewRow[]>
  listInvitesForEmail(email: string, now: number): Promise<InviteViewRow[]>
  deleteInvite(id: string): Promise<boolean>
  /** Einladung annehmen: Org-Mitglied werden, Einladung löschen; false, wenn sie nicht mehr da ist */
  acceptInvite(id: string, accountId: string, now: number): Promise<boolean>
  createTeam(t: { orgId: string; spaceId: string; sealedKey: string; meta: string; accountId: string; now: number }): Promise<'created' | 'exists'>
  listTeams(orgId: string): Promise<TeamRow[]>
  deleteTeam(orgId: string, spaceId: string): Promise<'ok' | 'not_found' | 'not_empty'>
  /** Notfall-Identität samt Signatur des Besitzers setzen/ersetzen; liefert die Bereiche, aus denen eine ersetzte Identität entfernt wurde */
  setRecovery(orgId: string, identity: { id: string; boxPublic: string; signPublic: string }, endorsement: string, now: number): Promise<{ accountId: string; removedFrom: string[] }>
}
