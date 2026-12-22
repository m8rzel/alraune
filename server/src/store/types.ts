// Narrow storage interface. Two implementations (SQLite, Postgres) share the same logic in sql-store.ts,
// differing only in the driver (Sql) and in the migrations.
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
  /** Deletion scheduled at / permanently deleted from (migration 13); null = not scheduled */
  delete_requested_at?: number | null
  delete_after?: number | null
}
export interface PendingRow { id: string; email: string; code_hash: string; expires_at: number; attempts: number }
export interface SessionRow {
  token_hash: string
  account_id: string
  device_id: string | null
  /** Device whose session issued this one via POST /v1/auth/session */
  issued_by_device: string | null
  created_at: number
  last_seen_at: number
  expires_at: number
}
/** Session including state of the bound device (null if unbound or the device is missing) */
export interface SessionLookup extends SessionRow {
  device_account_id: string | null
  device_revoked_at: number | null
  /** Account scheduled for deletion until (locked for the app); null = not scheduled */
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
  /** sealed name ('' for private spaces) */
  meta: string
  rotation_due: number | boolean
  org_id: string | null
  /** MemberGrant as JSON (null for the creator) */
  grant_json: string | null
  member_count: number
}
export interface SpaceRow { id: string; kind: SpaceKind; created_at: number; key_version: number; meta: string; rotation_due: number | boolean; org_id: string | null }
/** Member including account details (GET /v1/spaces/:space/members) */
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
/** Organization from a member's point of view */
export interface OrgMembershipRow extends OrgRow { role: OrgRole }
export interface OrgMemberRow {
  account_id: string
  email: string
  role: OrgRole
  identity_id: string | null
  box_public: string | null
  sign_public: string | null
  /** is already a member of the org space (thus has keys) */
  in_space: number | boolean
}
export interface InviteRow { id: string; org_id: string; email: string; role: OrgRole; invited_by: string; created_at: number; expires_at: number }
/** Invitation including org name (sealed) and email of the inviter */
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
/** Large content in parts (ciphertext in blob storage); stored = sum of the parts already uploaded */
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

/** pending company account sign-in (OIDC); secrets only as hashes, nonce/verifier only until the return */
export interface OidcFlowRow {
  id: string
  poll_hash: string
  /** Hash of the code the person types on the server page (normalized: without hyphen, uppercase) */
  user_code_hash: string
  created_at: number
  expires_at: number
  /** after /start: binding to the browser (hash of the cookie), state, nonce, PKCE */
  binding_hash: string | null
  state_hash: string | null
  nonce: string | null
  verifier: string | null
  /** after /callback */
  account_email: string | null
  confirm_hash: string | null
  confirmed: number | boolean
  /** mistyped codes */
  attempts: number
  error: string | null
}
export type OidcFlowPatch = Partial<Omit<OidcFlowRow, 'id' | 'poll_hash' | 'user_code_hash' | 'created_at' | 'expires_at' | 'attempts'>>

export interface Store {
  readonly kind: 'sqlite' | 'postgres'
  /** Subscriptions and webhook events (phase 3) */
  readonly billing: BillingStore
  /** Account pages on the web: browser sessions, passkeys, deletion, export (migration 12) */
  readonly web: WebStore
  close(): Promise<void>
  /** Database responds (for /readyz) */
  ping(): Promise<void>

  // Sign-in
  createPending(p: Omit<PendingRow, 'attempts'>): Promise<void>
  getPending(id: string): Promise<PendingRow | null>
  /** increments the failed attempts and returns the new state */
  bumpPendingAttempts(id: string): Promise<number>
  deletePending(id: string): Promise<void>
  /** Get or create account for the email */
  ensureAccount(email: string, newId: string, now: number): Promise<AccountRow>
  getAccount(id: string): Promise<AccountRow | null>
  /** Set identity once: 'ok' (new or equal), 'conflict' (different value already set) */
  setIdentity(accountId: string, identity: { id: string; boxPublic: string; signPublic: string }): Promise<'ok' | 'conflict'>
  createSession(s: SessionRow): Promise<void>
  getSession(tokenHash: string): Promise<SessionLookup | null>
  touchSession(tokenHash: string, now: number): Promise<void>
  /** binds an unbound session to a device and sets the new expiry; false if it was already bound */
  bindSession(tokenHash: string, deviceId: string, expiresAt: number): Promise<boolean>
  deleteSession(tokenHash: string): Promise<boolean>

  // Devices
  /** 'created', 'exists' (same account, same device) or 'conflict' (foreign account or revoked) */
  insertDevice(d: DeviceRow): Promise<'created' | 'exists' | 'conflict'>
  getDevice(id: string): Promise<DeviceRow | null>
  listDevices(accountId: string): Promise<DeviceRow[]>
  /** revokes the device and deletes its sessions including those it issued; null = not found, otherwise the deleted token hashes */
  revokeDevice(accountId: string, id: string, now: number): Promise<string[] | null>
  touchDevice(id: string, now: number): Promise<void>

  // Spaces
  /** creates space including owner; 'exists' if the id is already taken */
  createSpace(s: { id: string; kind: SpaceKind; accountId: string; sealedKey: string; now: number; meta?: string; orgId?: string | null }): Promise<'created' | 'exists'>
  getMembership(spaceId: string, accountId: string): Promise<MembershipRow | null>
  listMemberships(accountId: string): Promise<MembershipRow[]>
  /** Add/change member (invitations follow; for now for tests and later endpoints) */
  putMember(m: { spaceId: string; accountId: string; role: SpaceRole; sealedKey: string; keyVersion: number }): Promise<void>
  memberAccounts(spaceId: string): Promise<string[]>

  // Objects and log
  /** 'created', 'exists' (same space and type – idempotent) or 'conflict' */
  createObject(o: Omit<ObjectRow, 'deleted'>): Promise<'created' | 'exists' | 'conflict'>
  getObject(id: string): Promise<ObjectRow | null>
  listObjects(spaceId: string): Promise<ObjectRow[]>
  getObjects(ids: string[]): Promise<ObjectRow[]>
  /** appends idempotently (same entry id → existing seq) and returns the seqs in input order.
   *  quotaBytes > 0: 'quota' if an owner of the space would thereby be over their limit (nothing is appended).
   *  keyVersion: must be the space's current one ('version'); null/missing = current (phase 1 clients) */
  appendLog(
    objectId: string,
    deviceId: string | null,
    entries: { id: string; body: string; size: number }[],
    now: number,
    quotaBytes?: number,
    keyVersion?: number | null,
  ): Promise<number[] | 'quota' | 'version'>
  /**
   * Compact (concurrent editing, Yjs): appends `entry` and then deletes the named entries of the same
   * object – but only those whose identifier starts with COMPACTABLE_PREFIX (never ordinary records).
   * quotaBytes and keyVersion as with appendLog. Returns the seq of the new entry and the number of deleted entries.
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
  /** Sum of log sizes in all spaces whose owner the account is */
  usageBytes(accountId: string): Promise<number>
  /** The same broken down: log (projects, messages, docs) and files (blobs, including announced ones) */
  usageDetail(accountId: string): Promise<{ logBytes: number; fileBytes: number }>
  readLog(objectId: string, after: number, limit: number): Promise<LogRow[]>
  /** Entries from all spaces in which the account is a member */
  feed(accountId: string, after: number, limit: number): Promise<LogRow[]>
  /** How many entries are pending after `after` (the app's progress indicator; only on request for the first page) */
  countLog(objectId: string, after: number): Promise<number>
  countFeed(accountId: string, after: number): Promise<number>

  // Pairing
  createPairing(p: { id: string; accountId: string; createdAt: number; expiresAt: number }): Promise<boolean>
  getPairing(id: string): Promise<PairingRow | null>
  /** sets a field exactly once and only in the order challenge → reveal → answer.
   *  'not_found' also for a foreign account or expiry; 'conflict' if already set; 'order' if the predecessor is missing */
  setPairingField(id: string, accountId: string, field: PairingField, value: string, now: number): Promise<'ok' | 'not_found' | 'conflict' | 'order'>
  /** returns the answer exactly once and deletes the offer (only for the own account, not expired) */
  takePairingAnswer(id: string, accountId: string, now: number): Promise<string | null>

  // Company account sign-in (OIDC)
  createOidcFlow(f: Omit<OidcFlowRow, 'binding_hash' | 'state_hash' | 'nonce' | 'verifier' | 'account_email' | 'confirm_hash' | 'confirmed' | 'attempts' | 'error'>): Promise<void>
  /** only non-expired flows */
  findOidcFlow(by: 'id' | 'poll_hash' | 'state_hash', value: string, now: number): Promise<OidcFlowRow | null>
  /** sets fields only as long as `expect` still holds (null = column is empty) and the flow has not expired; true on success */
  updateOidcFlow(id: string, patch: OidcFlowPatch, expect: OidcFlowPatch, now: number): Promise<boolean>
  /** increments the failed code attempts and returns the new state (0 = flow missing) */
  bumpOidcAttempts(id: string): Promise<number>
  /** deletes the flow; true only for the one caller that actually deleted it */
  deleteOidcFlow(id: string): Promise<boolean>
  countOidcFlows(now: number): Promise<number>


  // Large files (encrypted attachments in parts)
  /** creates a blob; 'exists' for the same announcement (resumption), 'conflict' otherwise.
   *  quotaBytes > 0: 'quota' if an owner of the space would be over their limit with size (log + blobs) */
  createBlob(b: { id: string; objectId: string; accountId: string; size: number; parts: number; now: number }, quotaBytes?: number): Promise<BlobCreateResult>
  getBlob(id: string): Promise<BlobRow | null>
  /** Numbers of the parts already uploaded, ascending */
  blobParts(id: string): Promise<number[]>
  /** Record part (overwrites one with the same number). 'size': sum of the parts would exceed the announcement;
   *  'complete': blob is already completed; 'not_found' */
  putBlobPart(id: string, idx: number, size: number): Promise<'ok' | 'size' | 'complete' | 'not_found'>
  /** complete if all parts are there and add up to exactly size */
  completeBlob(id: string, now: number): Promise<'ok' | 'missing' | 'size' | 'not_found'>
  /** Delete management; returns the numbers of the parts (for deletion in blob storage) or null */
  deleteBlob(id: string): Promise<number[] | null>
  /** incomplete blobs created before `before` (cleanup) */
  staleBlobs(before: number, limit: number): Promise<string[]>

  /** Remove expired items (sign-in codes, pairings, sessions, links, OIDC flows) */
  cleanup(now: number): Promise<void>

  // Sharing (phase 2)
  findAccountByEmail(email: string): Promise<AccountRow | null>
  getSpace(id: string): Promise<SpaceRow | null>
  listMembers(spaceId: string): Promise<MemberRow[]>
  /** Enter grant (new or change role/key). 'version': keyVersion is not the space's current one;
   *  'last_owner': there would be no owner left */
  grantMember(m: { spaceId: string; accountId: string; role: SpaceRole; sealedKey: string; keyVersion: number; grantJson: string }): Promise<GrantResult>
  /** removes a member, sets rotation_due and deletes their links to objects of the space */
  removeMember(spaceId: string, accountId: string): Promise<'ok' | 'not_found' | 'last_owner'>
  /** Key rotation atomically: 'version' (not previous + 1), 'members'/'objects' (list does not match the existing state) */
  rotateSpace(r: RotationInput): Promise<'ok' | 'version' | 'members' | 'objects'>
  getObjectKeys(objectId: string): Promise<ObjectKeyRow[]>
  /** Object into another space: 'version' (keyVersion ≠ target), 'history' (entries under older keys) */
  moveObject(m: { objectId: string; toSpace: string; wrappedKey: string; keyVersion: number; purgeLog?: { accountId: string } }): Promise<'ok' | 'version' | 'history' | 'not_found'>
  /** Permissions per artifact of an object (restrictions; account '*' = all with write access except owner/admin) */
  listObjectRights(objectId: string): Promise<ObjectRightRow[]>
  /** set (role) or remove (null) */
  setObjectRight(objectId: string, tag: string, accountId: string, role: ArtifactRole | null): Promise<void>

  // Links
  createLink(l: LinkRow): Promise<'created' | 'conflict'>
  getLink(id: string): Promise<LinkRow | null>
  listLinks(accountId: string): Promise<LinkRow[]>
  updateLink(id: string, accountId: string, body: string, size: number, expiresAt: number | null | undefined, now: number): Promise<boolean>
  /** only change the expiry (content stays) */
  setLinkExpiry(id: string, accountId: string, expiresAt: number | null): Promise<boolean>
  deleteLink(id: string, accountId: string): Promise<boolean>
  /** public fetch: only as long as the creator is still a member; including the organization's policies (JSON or null),
   *  their current role in the space and the organization (for the permission check in the caller) */
  publicLink(id: string): Promise<{ body: string; expires_at: number | null; policies: string | null; account_id: string; role: SpaceRole; org_id: string | null } | null>

  // Organizations (phase 4)
  createOrg(o: { id: string; meta: string; spaceId: string; sealedKey: string; accountId: string; policies: string; now: number }): Promise<'created' | 'exists'>
  getOrg(id: string): Promise<OrgRow | null>
  listOrgs(accountId: string): Promise<OrgMembershipRow[]>
  getOrgRole(orgId: string, accountId: string): Promise<OrgRole | null>
  listOrgMembers(orgId: string): Promise<OrgMemberRow[]>
  countOrgMembers(orgId: string): Promise<number>
  orgOwners(orgId: string): Promise<string[]>
  updateOrg(id: string, patch: { meta?: string; policies?: string }): Promise<void>
  setOrgMemberRole(orgId: string, accountId: string, role: OrgRole): Promise<'ok' | 'not_found' | 'last_owner'>
  /** removes from the organization and all its spaces; returns the affected spaces */
  removeOrgMember(orgId: string, accountId: string): Promise<string[] | 'not_found' | 'last_owner'>
  createInvite(i: InviteRow): Promise<void>
  getInvite(id: string): Promise<InviteRow | null>
  listOrgInvites(orgId: string, now: number): Promise<InviteViewRow[]>
  listInvitesForEmail(email: string, now: number): Promise<InviteViewRow[]>
  deleteInvite(id: string): Promise<boolean>
  /** Accept invitation: become org member, delete invitation; false if it is no longer there */
  acceptInvite(id: string, accountId: string, now: number): Promise<boolean>
  createTeam(t: { orgId: string; spaceId: string; sealedKey: string; meta: string; accountId: string; now: number }): Promise<'created' | 'exists'>
  listTeams(orgId: string): Promise<TeamRow[]>
  deleteTeam(orgId: string, spaceId: string): Promise<'ok' | 'not_found' | 'not_empty'>
  /** Set/replace emergency identity including the owner's signature; returns the spaces from which a replaced identity was removed */
  setRecovery(orgId: string, identity: { id: string; boxPublic: string; signPublic: string }, endorsement: string, now: number): Promise<{ accountId: string; removedFrom: string[] }>
}
