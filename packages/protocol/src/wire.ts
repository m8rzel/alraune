// Interface between app and server (REST under /v1, live notifications via WebSocket /v1/live).
// The server only sees: accounts (email), public keys, memberships, timestamps, sizes.
// All content, titles included, arrives as an envelope (envelope.ts).

export const PROTOCOL_VERSION = 1
/** oldest protocol version this build (app and server) still speaks. Only raise it once the code really no longer
 *  serves the older version – then old apps report "Please update" instead of silently working incorrectly. */
export const PROTOCOL_MIN = 1

/**
 * Version compatibility app ↔ server. With every request the app sends its protocol version and its app version;
 * the server rejects with 426 (code 'upgrade') if the app is too old (protocol below `protocolMin` or
 * app version below `minApp`). If the server is too old (its `protocol` is below the app's PROTOCOL_MIN), the
 * app detects this via GET /v1/info (checkCompatibility) and reports "Server is older …". If the headers are missing
 * (older apps, web view), the server checks nothing.
 */
export const CLIENT_PROTOCOL_HEADER = 'x-client-protocol'
export const CLIENT_VERSION_HEADER = 'x-client-version'

export interface ServerInfo {
  name: string
  /** highest protocol version of the server */
  protocol: number
  /** oldest protocol version the server still accepts (older servers: missing = same as `protocol`) */
  protocolMin?: number
  /** oldest app version (x.y.z) the server accepts; null/missing = any */
  minApp?: string | null
  /** Hosted service (tiers and limits); always false when self-hosted */
  hosted: boolean
  auth: ('email' | 'oidc' | 'passkey')[]
  /** Capabilities beyond the protocol (e.g. SERVER_FEATURE_STORE_ADMIN); missing = none */
  features?: string[]
}

// ---------- Sign-in ----------
/** POST /v1/auth/email → AuthPending. The server sends a code (in development: server log). */
export interface AuthEmailRequest { email: string }
export interface AuthPending { pending: string; expiresAt: string }
/** POST /v1/auth/verify → AuthSession */
export interface AuthVerifyRequest { pending: string; code: string }
export interface Account { id: string; email: string; identity: PublicIdentityWire | null }
export interface AuthSession { token: string; account: Account }
/**
 * Sign-in via the company identity provider (OpenID Connect, only if /v1/info reports 'oidc'), without a local port:
 * POST /v1/auth/oidc/begin → OidcBegin. The app opens `url` in the system browser and shows `userCode`.
 * After the provider, the browser lands on a confirmation page with the same code; only after "Confirm" there does
 * POST /v1/auth/oidc/poll { poll } return the session (same kind as after the email code). `poll` is secret and
 * can be redeemed only once; the process expires after `expiresAt`.
 */
export interface OidcBegin { url: string; poll: string; userCode: string; expiresAt: string }
export interface OidcPollRequest { poll: string }
export type OidcPollResult = { status: 'pending' } | ({ status: 'done' } & AuthSession)
/** POST /v1/auth/session (signed in) → AuthSession: second sign-in for a device that is currently being paired.
 *  Sessions without a device are valid for 15 minutes (until device registration); bound sessions expire after 180 days.
 *  When a device is removed, its sessions end, as do those it issued that are not yet bound to any device
 *  (a bound one is listed as a device of its own and is removed there individually).
 *  DELETE /v1/auth/session (signed in) → 204: ends the own session (sign out, change of storage location). */

export interface PublicIdentityWire { id: string; boxPublic: string; signPublic: string }
/** PUT /v1/me/identity – can be set only once; the same value again is allowed */

// ---------- Devices ----------
/**
 * POST /v1/devices { certificate, proof } → DeviceWire (201 new, 200 already known); GET /v1/devices → DeviceWire[]; DELETE /v1/devices/:id
 * proof = deviceBindProof(device key, token of the request): binds the sign-in to the device (180 days). Only this way –
 * an X-Device header alone never binds. A known device signs in again after a new sign-in with the same certificate
 * and a fresh proof. Without a valid proof: 403.
 */
export interface DeviceWire { id: string; name: string; certificate: string; createdAt: string; lastSeenAt: string | null }

// ---------- Spaces ----------
export type SpaceKind = 'private' | 'shared' | 'team' | 'org'
/** guest: guest – sees exactly one shared project (only spaces 'shared'), reads and comments like commenter, sees only the owners among the members */
export type SpaceRole = 'owner' | 'admin' | 'editor' | 'commenter' | 'guest' | 'viewer'
/** POST /v1/spaces { id, kind, sealedKey } creates (creator = owner); GET /v1/spaces → SpaceWire[] (own memberships) */
export interface SpaceWire { id: string; kind: SpaceKind; role: SpaceRole; sealedKey: string; keyVersion: number; createdAt: string }

// ---------- Objects and change log ----------
export type ObjectKind = 'project' | 'thread' | 'chat' | 'artifact'
/** POST /v1/spaces/:space/objects { id, kind, wrappedKey, meta } */
export interface ObjectWire {
  id: string
  space: string
  kind: ObjectKind
  /** Content key, sealed with the room key (AAD: object id) */
  wrappedKey: string
  /** Encrypted metadata (title …) */
  meta: string
  createdAt: string
  deleted: boolean
}

/** POST /v1/objects/:id/log { entries, keyVersion? } → { seqs } (without keyVersion the current one applies) */
export interface LogAppend { entries: { id: string; body: string }[]; keyVersion?: number }
export interface LogEntryWire {
  seq: number
  object: string
  id: string
  body: string
  device: string | null
  size: number
  at: string
  /** Version of the content key the entry is sealed with (wire-share.ts) */
  keyVersion: number
}

/**
 * Concurrent editing (Yjs, docs/CRYPTO.md): changes to docs and designs are stored as separate entries in the project's
 * log. Their ID starts with COMPACTABLE_PREFIX – only such entries may be deleted by POST /v1/objects/:id/compact.
 * POST /v1/objects/:id/compact { entry: { id, body }, remove: string[], keyVersion? } → { seq, removed }
 * appends `entry` (the snapshot) and then deletes the named entries of the same object (at most
 * COMPACT_MAX_REMOVE, only IDs with the prefix). Permissions as for appending.
 */
export const COMPACTABLE_PREFIX = 'yjs-'
export const COMPACT_MAX_REMOVE = 5000
export interface LogCompact { entry: { id: string; body: string }; remove: string[]; keyVersion?: number }

/**
 * GET /v1/feed?after=<seq>&limit=<n>[&count=1] – all new entries from all reachable objects, ascending by seq.
 * With count=1 (meant only for the first page) `total` says how many entries after `after` are pending in total –
 * for the progress display; older servers omit it. Likewise GET /v1/objects/:id/log.
 */
export interface FeedPage { entries: LogEntryWire[]; objects: ObjectWire[]; last: number; more: boolean; total?: number }

/** WebSocket /v1/live (token in the first frame {type:'auth', token}): server reports {type:'feed', last} */
/** hello.features: capabilities of the live channel (e.g. SERVER_FEATURE_ROOM_RELAY); older servers: none */
export type LiveMessage = { type: 'feed'; last: number } | { type: 'hello'; account: string; features?: string[] }

/**
 * Rooms of live pages over the live channel (after sign-in; only if hello.features lists SERVER_FEATURE_ROOM_RELAY).
 * The server stores nothing and only sees object and tag (artifactTag(object, 'room:<artifact>/<room>')); body is sealed
 * with the object's content key. It is relayed to all other connections in the same room; the
 * sender (account, connection) is set by the server.
 *  Client → Server: room.join / room.leave {object, tag}; room.send {object, tag, kv, body}
 *  Server → Client: room.msg {object, tag, kv, body, from: {account, conn}}; room.left {conn} (connection closed)
 */
export const SERVER_FEATURE_ROOM_RELAY = 'room-relay'
export const ROOM_BODY_MAX = 24 * 1024
export type RoomClientMessage =
  | { type: 'room.join' | 'room.leave'; object: string; tag: string }
  | { type: 'room.send'; object: string; tag: string; kv: number; body: string }
export type RoomServerMessage =
  | { type: 'room.msg'; object: string; tag: string; kv: number; body: string; from: { account: string; conn: string } }
  | { type: 'room.left'; conn: string }
/** Close code of the live channel: account scheduled for deletion – do not reconnect until a sync works again */
export const LIVE_CLOSE_DELETION_PENDING = 4403

// ---------- Pairing ----------
/**
 * All pairing calls are signed in and only allowed for the same account that created the pairing (otherwise 404).
 * Flow (comparison code only after both sides have committed – commit, then reveal):
 *  1. new device:  POST /v1/pairing { pairingId } (valid for 10 minutes); the offer (QR/text) carries pub and commit = H(nonceN)
 *  2. old device:  PUT  /v1/pairing/:id/challenge { nonce: nonceO }   (can be set once, otherwise 409)
 *  3. new device:  GET  /v1/pairing/:id/challenge → PairingNonce | 404; then PUT /v1/pairing/:id/reveal { nonce: nonceN } (once)
 *  4. old device:  GET  /v1/pairing/:id/reveal → PairingNonce | 404; checks commit, both show the same code
 *  5. old device:  PUT  /v1/pairing/:id/answer { sealed } (once);  new device: GET …/answer → PairingAnswer | 404 (can be fetched once, deleted afterwards)
 * nonce: 32 bytes base64url (43 characters).
 */
export interface PairingNonce { nonce: string }
export interface PairingAnswer { sealed: string }

// ---------- Errors ----------
/** deletion_pending: account scheduled for deletion (grace period) – the app shows the message and does not keep retrying */
export interface ErrorWire {
  error: string
  code?: 'limit' | 'auth' | 'forbidden' | 'not_found' | 'conflict' | 'invalid' | 'expired' | 'upgrade' | 'deletion_pending'
  /** Only with deletion_pending: time of the final deletion (ISO), so the app builds the message in its language */
  deleteAt?: string
  /** Only with deletion_pending: account pages for revoking it (missing without PUBLIC_URL) */
  undoUrl?: string
}

// ---------- Large files (encrypted attachments in parts) ----------
// POST   /v1/objects/:id/blobs          {id, size, parts} → BlobWire (201 new, 200 same announcement: resumption)
// PUT    /v1/blobs/:id/parts/:n         raw bytes (application/octet-stream) → 204
// POST   /v1/blobs/:id/complete         → BlobWire (all parts present, sum = size)
// GET    /v1/blobs/:id                  → BlobWire
// GET    /v1/blobs/:id/parts/:n         → raw bytes (only completed blobs)
// DELETE /v1/blobs/:id                  → 204 (uploading account, owner or admin)
// Writing as with the log: owner/admin/editor of the space the object belongs to; reading: every member.
// The server only sees ciphertext: key, name and checksum of the file are sealed in the message.
/** Extra bytes per part in the app's format (nonce 24 + tag 16): plaintext ≈ size − parts × BLOB_PART_OVERHEAD */
export const BLOB_PART_OVERHEAD = 40
export interface BlobWire {
  id: string
  object: string
  /** announced size of the ciphertext in bytes (sum of all parts) */
  size: number
  parts: number
  complete: boolean
  /** Numbers of the parts already uploaded */
  uploaded: number[]
  createdAt: string
}
