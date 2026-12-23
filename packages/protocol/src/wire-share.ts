// Contract for phases 2–4 (sharing, links, tiers, organizations). Extends wire.ts; all paths under /v1, signed in,
// unless noted otherwise. Errors as in wire.ts (ErrorWire, code 'limit' for tier limits → HTTP 402).
// The principle stays: the server sees no content and no titles. Names of organizations and teams are
// sealed (meta, with the space key); it does see email addresses and roles.

import { b64, sodium, utf8 } from './sodium'
import type { PublicIdentityWire, SpaceRole } from './wire'

// =====================================================================
// Phase 2 – Sharing with people
// =====================================================================

/**
 * GET /v1/accounts/lookup?email=<address> → AccountLookup | 404
 * Only accounts with a stored identity. Rate-limited (like auth/email). The client then shows the
 * safety code (safety.ts: safetyCode(own signing+box keys, other signing+box keys)) for comparison outside the app.
 */
export interface AccountLookup { account: string; email: string; identity: PublicIdentityWire }

/**
 * Grant of a space key to a member – signed by the granter so the server cannot slip in
 * foreign spaces. Bytes for the signature: grantBytes() in share.ts:
 *   "alraune-grant-v1\n" + space + "\n" + account + "\n" + role + "\n" + keyVersion + "\n" + BLAKE2b-256(sealedKey)
 * sealedKey = sealForPerson(member's boxPublic, space key of this version).
 */
export interface MemberGrant {
  account: string
  role: SpaceRole
  keyVersion: number
  sealedKey: string
  /** ID (identityId) and signPublic of the granter */
  grantedBy: string
  grantedBySign: string
  sig: string
}

/**
 * POST /v1/spaces { id, kind: 'shared', sealedKey, meta } – as before; meta = sealed name (AAD `<space>/meta`).
 * GET  /v1/spaces → SpaceWire[] extended with SpaceShareInfo (all spaces with membership).
 * GET  /v1/spaces/:space/members → MemberWire[] (every member may read)
 * POST /v1/spaces/:space/members MemberGrant → 201 | 200 (role/key updated). Only owner/admin.
 *      Nobody grants a role above their own; owner only by owner.
 * DELETE /v1/spaces/:space/members/:account → 204. owner/admin, or the member themselves (leaving).
 *      Afterwards an owner/admin MUST change the key (rotate); until then GET …/members reports `rotationDue: true`.
 * POST /v1/spaces/:space/rotate SpaceRotation → 200. Only owner/admin. keyVersion = previous + 1, otherwise 409.
 *      Server atomically replaces all member keys (if a current member is missing → 409) and creates a new content
 *      key for every object (ObjectKeyWire). New log entries then carry the new version.
 */
export interface SpaceShareInfo {
  /** Sealed name (empty for private spaces) */
  meta: string
  /** Who added me (missing for the creator) */
  grant: MemberGrant | null
  memberCount: number
  /** Organization the space belongs to (team and org spaces) */
  org: string | null
}
/**
 * Signing keys of all members of a space, without email addresses (GET /v1/spaces/:space/signers) – so that even a
 * guest can verify signed entries (comments) of other members without seeing the member list.
 */
export interface SignerWire { account: string; role: SpaceRole; identity: Pick<PublicIdentityWire, 'id' | 'signPublic'> | null }
export interface MemberWire {
  account: string
  email: string
  role: SpaceRole
  keyVersion: number
  identity: PublicIdentityWire | null
  grant: MemberGrant | null
  rotationDue: boolean
}
export interface SpaceRotation {
  keyVersion: number
  members: MemberGrant[]
  objects: { id: string; wrappedKey: string }[]
}

/**
 * Objects have one content key per key version. ObjectWire.wrappedKey remains the current version;
 * GET /v1/objects/:id/keys → ObjectKeyWire[] returns all of them (for older entries).
 * LogEntryWire gets `keyVersion` (version of the content key the entry is sealed with).
 * POST /v1/objects/:id/log { entries, keyVersion } – keyVersion must be the current one, otherwise 409 (client refetches).
 */
export interface ObjectKeyWire { object: string; keyVersion: number; wrappedKey: string }

/**
 * Permissions, enforced by the server: viewer only reads; guest/commenter read and write only comment entries
 * (COMMENT_ENTRY_PREFIX); editor writes the log; admin manages members; owner everything.
 * guest has the permissions of commenter, but: only in 'shared' spaces (one project per space; as long as a guest
 * is a member, the space accepts no further project → 409), and GET …/members returns only the owners and
 * the guest themselves. A guest does not need to be a member of the organization.
 */
export const ROLE_RANK: Record<SpaceRole, number> = { viewer: 0, guest: 1, commenter: 1, editor: 2, admin: 3, owner: 4 }

/**
 * Sharing a project: the client creates a 'shared' space and moves the object:
 * POST /v1/objects/:id/move { space, wrappedKey, keyVersion } – only owner/admin of both spaces; the log stays,
 * the content key is rewrapped (content stays readable). Back into the private space likewise.
 */
export interface ObjectMove { space: string; wrappedKey: string; keyVersion: number }
// Response: ObjectWire. 409 'history': the object already has entries of several key versions (after a
// key change) – moving is not possible then (deliberate limit, the app explains it).
// POST …/rotate responds { keyVersion }.

// =====================================================================
// Phase 2 – Links (read-only)
// =====================================================================

/**
 * A link is a sealed snapshot. Key only in the fragment: https://<server>/l/<id>#<key>
 * (32 bytes base64url). The server never sees the key.
 * POST   /v1/links { id, object, body, expiresAt|null } → LinkWire        (body = seal(linkKey, Snapshot, AAD `link/<id>`))
 * PUT    /v1/links/:id { body, expiresAt? } → LinkWire                    (update, same key)
 * PUT    /v1/links/:id { expiresAt|null } → LinkWire                      (only change expiry; expired → 410)
 * GET    /v1/links → LinkWire[]                                           (own)
 * DELETE /v1/links/:id → 204                                              (unreachable immediately)
 * GET    /v1/links/:id/body  WITHOUT sign-in → { body, expiresAt } | 410 (expired) | 404 (deleted/unknown). Rate-limited.
 *        Expired links lose their content immediately on cleanup and disappear entirely 30 days later.
 * GET    /l/:id               WITHOUT sign-in → static web view (server/web/), decrypted in the browser.
 * Links only if the organization policy allows them (allowLinks), otherwise 403.
 * Optionally with a password: body = "p1." + … (share.ts sealLinkWithPassword) instead of "a1.…"; equally opaque to the server.
 */
export interface LinkWire { id: string; object: string; size: number; createdAt: string; updatedAt: string; expiresAt: string | null }

/** Content of the snapshot (JSON, sealed). Texts, docs, board HTML – no paths. */
export interface LinkSnapshot {
  v: 1
  title: string
  createdAt: string
  threads: { id: string; title: string; messages: { role: 'user' | 'assistant'; text: string; at: string }[] }[]
  /** "Share as a copy": only one thread, meant to be taken over into one's own app (the web view highlights this) */
  copy?: true
  /** What the link shows (missing in older links: project, or with copy a thread) */
  scope?: LinkScope
  /** Markdown docs (only if there are any) */
  docs?: LinkDoc[]
  /** Designs: manifest excerpt and board HTML (only if there are any). The web view shows boards only in <iframe sandbox>. */
  designs?: LinkDesign[]
  /** A single artifact (scope 'artifact'): page, Markdown, PDF, image or text file. Older web views do not know it. */
  artifact?: LinkArtifact
}

/** 'artifact': single artifact without design.json (designs stay 'design'); only servers with SERVER_FEATURE_ARTIFACT_LINKS */
export type LinkScope = 'project' | 'thread' | 'doc' | 'design' | 'artifact'

/**
 * Web view (/l/:id) knows links to single artifacts (scope 'artifact': page, Markdown, PDF, image, text) and
 * allows PDF frames from blob: addresses. Older servers do not show such links – the app does not create them there.
 */
export const SERVER_FEATURE_ARTIFACT_LINKS = 'artifact-links'

/**
 * Web view runs scripts of shared pages (scripts: true): in <iframe sandbox="allow-scripts"> on a separate
 * frame page (/l/assets/frame.html, CSP without network), opaque origin, content via postMessage. Older servers keep showing
 * the same links without scripts – nothing breaks.
 */
export const SERVER_FEATURE_LINK_SCRIPTS = 'link-scripts'

/**
 * Web view takes the files of a page or design along into the link (LinkFile: own modules, stylesheets, images,
 * fonts, textures, 3D models, JSON …) and lets the page in the frame access them as in the app's preview:
 * relative addresses in HTML, CSS, modules, fetch/XHR, image, audio and video sources point to these files. For this the
 * server accepts larger links (up to LINK_FILES_SNAPSHOT_MAX_BYTES before sealing). Older servers: as before.
 */
export const SERVER_FEATURE_LINK_FILES = 'link-files'
/** Upper limit of the snapshot with files (JSON before sealing); sealed base64 just under ×4/3 */
export const LINK_FILES_SNAPSHOT_MAX_BYTES = 45_000_000
/** Largest sealed snapshot a server with SERVER_FEATURE_LINK_FILES accepts (default MAX_LINK_BYTES) */
export const LINK_FILES_SEALED_MAX_BYTES = 64 * 1024 * 1024

/** File of a page or design in the link: MIME type and content base64 (without data: prefix) */
export interface LinkFile {
  t: string
  d: string
}

/** Kind of content of an artifact link */
export type LinkArtifactType = 'html' | 'markdown' | 'pdf' | 'image' | 'text'

export interface LinkArtifact {
  id: string
  title: string
  type: LinkArtifactType
  /** html: page without scripts, own images and stylesheets embedded. The web view shows it only in <iframe sandbox>. */
  html?: string
  /** markdown, text: the text */
  text?: string
  /** pdf, image: content base64 (without data: prefix) and MIME type */
  data?: string
  mime?: string
  /** File name (for downloading) */
  fileName?: string
  /**
   * html: where the state comes from – 'page' (page without scripts, as it is), 'rendered' (fully rendered preview
   * from the app, state as of renderedAt), 'source' (live or script page without a captured state: source without scripts)
   */
  source?: 'page' | 'rendered' | 'source'
  /** Time of the captured state (source 'rendered') */
  renderedAt?: string
  /** Images that are included only as placeholders because of the limits */
  imagesOmitted?: number
  /**
   * html: scripts are included and should run (the link's "Run scripts" option). The web view then shows the page
   * in <iframe sandbox="allow-scripts"> (SERVER_FEATURE_LINK_SCRIPTS), otherwise as before without scripts.
   */
  scripts?: true
  /** html with scripts: files from the page's folder (path relative to the version folder, "/" as separator) */
  files?: Record<string, LinkFile>
  /** html: path of the page itself in the version folder (e.g. index.html) – base for relative addresses */
  path?: string
  /** Files that were not included because of the limits */
  filesOmitted?: number
}

export interface LinkDoc {
  id: string
  title: string
  /** Markdown text, local paths shortened to the file name */
  markdown: string
  updatedAt: string
}

export interface LinkDesignBoard {
  id: string
  name: string
  group: string | null
  width: number
  height: number
  x?: number
  y?: number
  /** Fills the window as in the app (responsive page) instead of a fixed size */
  fill?: true
  /** Prototype: when playing, clicks go to the page */
  interactive?: true
  /** Board HTML; own images embedded as a data: address or replaced by a placeholder (docs/CRYPTO.md) */
  html: string
  /** With files (LinkDesign.files): path of the board in the version folder (e.g. boards/start.html), HTML unchanged */
  path?: string
}

export interface LinkDesign {
  id: string
  title: string
  mode?: 'slides' | 'canvas' | 'whiteboard'
  boards: LinkDesignBoard[]
  /** Elements of the canvas or whiteboard: notes, headings, shapes (shape like the app's DesignNote; checked again when taken over) */
  notes?: unknown[]
  /** Whiteboard as a finished, script-free page (only for the web view) */
  whiteboard?: string
  /** Images that are included only as placeholders because of the limits */
  imagesOmitted?: number
  /** Boards may run their scripts (like LinkArtifact.scripts) */
  scripts?: true
  /** Files of the design (like LinkArtifact.files), only with scripts */
  files?: Record<string, LinkFile>
  /** Files that were not included because of the limits */
  filesOmitted?: number
}

// =====================================================================
// Phase 3 – Tiers (only for the hosted service, HOSTED=true)
// =====================================================================

export type Tier = 'free' | 'pro' | 'team' | 'enterprise'
export interface TierLimits {
  /** null = unlimited */
  devices: number | null
  storageBytes: number | null
  /** People who may be shared with (per space) */
  shareMembers: number | null
  links: number | null
  orgs: boolean
  /** Seats per organization (team/enterprise) */
  seats: number | null
  /** largest single file (attachment) in bytes; null = no tier limit (only BLOB_MAX_BYTES, if the operator sets one). Older servers: missing */
  fileBytes?: number | null
}
/**
 * GET  /v1/billing → BillingWire. Self-hosted: { hosted:false, tier:'enterprise', limits: all null/true }.
 * POST /v1/billing/checkout { tier, interval } → { url } (provider's payment page; mock: /billing/mock/<id>)
 * POST /v1/billing/portal → { url } (manage/cancel subscription)
 * POST /v1/billing/webhook WITHOUT sign-in – from the provider; signature checked (mock: HMAC with BILLING_MOCK_SECRET)
 * POST /v1/billing/seats { seats } → BillingWire (change seats of a per-person subscription, billed pro rata)
 * POST /v1/billing/cancel → BillingWire (cancellation at the end of the period);  POST /v1/billing/resume → BillingWire (revoke it)
 * GET  /v1/billing/invoices → InvoiceWire[] (newest first)
 * Grace period: a failed payment keeps the tier until graceUntil, after that free applies (downgraded).
 * Above a limit (e.g. storage after a downgrade) the account is read-only: reading/export works, new writes → 402.
 * Limits are enforced server-side → 402 { code:'limit', error } with plain text ('Free erlaubt 2 Geräte').
 * Prices and limits live in the server configuration (TIERS_JSON), never in the app's code.
 */
export interface BillingWire {
  hosted: boolean
  tier: Tier
  status: 'active' | 'trialing' | 'past_due' | 'canceled' | 'none'
  renewsAt: string | null
  limits: TierLimits
  /**
   * storageBytes = storageLogBytes + storageFileBytes: log (projects, messages, docs) and files (attachments, including
   * announced ones not yet fully uploaded) in spaces owned by the account. Older servers do not provide the
   * split.
   */
  usage: { devices: number; storageBytes: number; storageLogBytes?: number; storageFileBytes?: number; links: number }
  /** Prices in whole currency units (8 = 8 €), null = on request */
  plans: { tier: Tier; name: string; priceMonthly: number | null; priceYearly: number | null; currency: string; limits: TierLimits; perSeat?: boolean }[]
  provider: 'mock' | 'stripe' | 'none'
  // ---- since the payments expansion; older servers do not provide these fields ----
  /** booked period */
  interval?: 'month' | 'year' | null
  /** booked seats (per-person tiers) */
  seats?: number | null
  /** cancelled at the end of the period (renewsAt = end); the tier applies until then */
  cancelAtPeriodEnd?: boolean
  /** Payment failed: the tier continues to apply until this time (ISO) */
  graceUntil?: string | null
  /** Tier was downgraded although a subscription exists: grace period expired or period over after cancellation */
  downgraded?: { from: Tier; reason: 'grace_expired' | 'period_ended' } | null
  /** above a limit: only reading and export, new writes are rejected */
  readOnly?: { storage: boolean; message: string } | null
  /** Discount for yearly payment in percent (display) */
  yearlyDiscountPercent?: number
}

export interface InvoiceWire {
  id: string
  number: string | null
  status: 'paid' | 'open' | 'failed' | 'void'
  /** Amounts in cents */
  amount: number
  tax: number | null
  currency: string
  createdAt: string
  periodStart: string | null
  periodEnd: string | null
  /** Invoice at the provider (Stripe: hosted_invoice_url); mock: null */
  url: string | null
}

// =====================================================================
// Phase 4 – Organizations
// =====================================================================

export type OrgRole = 'owner' | 'admin' | 'member'
/**
 * An organization has its own space (kind 'org') for shared projects and any number of team spaces (kind 'team').
 * POST   /v1/orgs { id, meta, space: { id, sealedKey } } → OrgWire     (creator = owner; tier team/enterprise with the service)
 * GET    /v1/orgs → OrgWire[]
 * GET    /v1/orgs/:org → OrgDetailWire (members, teams, invites, policies)
 * PATCH  /v1/orgs/:org { meta?, policies? } → OrgWire                   (admin+)
 * POST   /v1/orgs/:org/invites { email, role } → InviteWire              (admin+; mail like the sign-in code, log in development)
 * DELETE /v1/orgs/:org/invites/:id → 204
 * GET    /v1/invites → InviteWire[] (to my email address)
 * POST   /v1/invites/:id/accept → OrgWire   – afterwards the member is "waiting for keys" until an admin device
 *        gives them the space keys via MemberGrant (POST /v1/spaces/:space/members) (happens automatically
 *        as soon as an admin device is online; the safety code is shown there if requireSafetyCode).
 * PATCH  /v1/orgs/:org/members/:account { role } → 200 (admin+, owner only by owner; the last owner stays)
 * DELETE /v1/orgs/:org/members/:account → 204   – also removes from all team and org spaces; those spaces are
 *        then rotationDue, an admin device changes the keys.
 * POST   /v1/orgs/:org/teams { space: { id, sealedKey, meta } } → TeamWire;  DELETE /v1/orgs/:org/teams/:space
 * Team members are maintained via the space members (only org members allowed, otherwise 403).
 *
 * Recovery access: a separate identity of the organization (24 words, shown once, print them, as in phase 1)
 * is a member (role admin) of all spaces of the organization. Its account is a pseudo account without email
 * ('org-recovery:<org>').
 * PUT  /v1/orgs/:org/recovery { identity: PublicIdentityWire, endorsement: RecoveryEndorsement } (owner) – the
 *      signature must come from the identity of the requesting owner (endorseRecovery). Members verify it themselves
 *      against the owner key confirmed on their side before giving keys to the recovery identity.
 * POST /v1/orgs/:org/recovery/keys RecoveryProof → RecoveryKeysWire (admin+) – grants to the recovery identity.
 * POST /v1/orgs/:org/recovery/claim RecoveryProof & { grants: MemberGrant[] } → { spaces: string[] } (admin+) – adds
 *      the requesting account to the spaces with self-signed grants. Role at most the one matching the org role.
 * RecoveryProof = { at, sig }: sig = signRecoveryClaim(recovery identity, org, own account, at), at most 5 minutes old.
 * The server only sees sealed keys and signatures in the process.
 */
export interface RecoveryEndorsement {
  /** ID and signPublic of the signing owner */
  by: string
  bySign: string
  sig: string
}
export interface OrgRecoveryWire { identity: PublicIdentityWire; endorsement: RecoveryEndorsement | null }
export interface RecoveryProof { at: number; sig: string }
export interface RecoveryKeysWire { spaces: { space: string; keyVersion: number; grant: MemberGrant | null }[] }
export interface OrgPolicies {
  /** Safety code must be confirmed before an admin device gives keys to new members */
  requireSafetyCode: boolean
  /** Links to the outside allowed */
  allowLinks: boolean
  /** Members may share org projects with people outside */
  allowExternalSharing: boolean
  /**
   * Harnesses the organization's projects may run with (IDs like 'claude-code', 'codex'); null = all.
   * The server only stores and distributes the list (runs happen on the devices) – the app abides by it when starting
   * a run. A rule for cooperative clients, not a lock against modified apps. An empty list is not allowed (400).
   */
  allowedHarnesses: string[] | null
  /**
   * Connectors in live pages (artifacts with alraune.json): 'off' = none, 'read' = read-only tools only (default),
   * 'on' = writing ones too (with confirmation per call), 'auto' = writing ones too without confirmation per call (only the
   * one-time consent per page; the app additionally requires the member's setting). hosts: allowed connector hosts (exact or '*.example.com',
   * at most 50); null = all, local (stdio) connectors are never allowed with a list. Like allowedHarnesses: only
   * stored and distributed, the app abides by it. If the field is missing (older server), 'read' without a list applies.
   */
  artifactConnectors?: ArtifactConnectorPolicy
}
export interface ArtifactConnectorPolicy { mode: 'off' | 'read' | 'on' | 'auto'; hosts: string[] | null }
export const DEFAULT_ARTIFACT_CONNECTORS: ArtifactConnectorPolicy = { mode: 'read', hosts: null }
/** Host in the policy: exact or *.domain (at least two labels after *.) */
export const ARTIFACT_HOST_RE = /^(\*\.)?[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/
/** Check input; null = invalid */
export function parseArtifactConnectors(v: unknown): ArtifactConnectorPolicy | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const o = v as Record<string, unknown>
  if (o.mode !== 'off' && o.mode !== 'read' && o.mode !== 'on' && o.mode !== 'auto') return null
  if (o.hosts === null || o.hosts === undefined) return { mode: o.mode, hosts: null }
  if (!Array.isArray(o.hosts) || o.hosts.length === 0 || o.hosts.length > 50) return null
  const hosts = o.hosts.map((h) => (typeof h === 'string' ? h.trim().toLowerCase() : ''))
  if (!hosts.every((h) => h.length <= 253 && ARTIFACT_HOST_RE.test(h) && !(h.startsWith('*.') && h.split('.').length < 3))) return null
  return { mode: o.mode, hosts: [...new Set(hosts)] }
}
/** policies in the list too, so every member device knows the policies (e.g. allowedHarnesses) */
export interface OrgWire { id: string; meta: string; role: OrgRole; space: string; createdAt: string; tier: Tier; policies: OrgPolicies }
export interface OrgMemberWire { account: string; email: string; role: OrgRole; identity: PublicIdentityWire | null; awaitingKeys: boolean }
export interface InviteWire { id: string; org: string; orgMeta: string; email: string; role: OrgRole; invitedBy: string; createdAt: string; expiresAt: string }
export interface TeamWire { space: string; meta: string; memberCount: number }
export interface OrgDetailWire extends OrgWire {
  members: OrgMemberWire[]
  teams: TeamWire[]
  invites: InviteWire[]
  policies: OrgPolicies
  hasRecovery: boolean
  /** Recovery identity including the owner's signature (null = not set up) */
  recovery: OrgRecoveryWire | null
  seats: { used: number; limit: number | null }
}

/** Live channel: additional notifications */
export type LiveShareMessage =
  | { type: 'spaces'; reason: 'member' | 'rotate' | 'move' | 'rights' }
  | { type: 'orgs' }
  | { type: 'billing' }

// =====================================================================
// Permissions per artifact (doc, design, whiteboard) within a shared project
// =====================================================================

/**
 * Docs, designs and whiteboards live as Yjs entries in their project's log (wire.ts, COMPACTABLE_PREFIX). So that the
 * server can lock writing to a single artifact, every Yjs ID carries an artifact tag:
 *   ARTIFACT_ENTRY_PREFIX + tag (22 characters) + hash (22 characters)
 *   tag = base64url(BLAKE2b-128("alraune-artifact-v1\n" + object ID + "\n" + doc))   (doc: 'doc:<id>' | 'design:<id>')
 * The tag is computed without a key (it stays the same across key changes); from it the server learns which
 * entries belong to the same artifact (not to which one: the IDs are random, ~71 bits). The ID is part of the AAD
 * (`<object-id>/<entry-id>`), and recipients check tag == artifactTag(object, doc of the content) – a wrong or
 * missing tag on a restricted artifact is discarded.
 *
 * Permissions are only downward restrictions (never more than the role in the space) and apply only to editor; owner and
 * admin manage them and cannot be restricted. account '*' = all members with write permission (except owner/admin).
 *   GET /v1/objects/:id/rights → ArtifactRightWire[]  (members; whoever does not manage sees only their own and '*')
 *   PUT /v1/objects/:id/rights { tag, account, role: 'viewer' | 'commenter' | null } → ArtifactRightWire[]
 *       only owner/admin; null lifts the restriction
 * When appending (POST …/log) and compacting (POST …/compact) the server rejects entries with a tag on which the
 * account may only read/comment (403). Whoever is restricted on any artifact of the object may not append or compact
 * Yjs entries without a tag (older clients).
 *
 * Reading can NOT be restricted this way: whoever has the project has the content key and can decrypt every
 * artifact. Only a separate space (separate project) or a read link gives an artifact a key of its own.
 */
export const ARTIFACT_ENTRY_PREFIX = 'yjs-a'
export const ARTIFACT_TAG_LEN = 22
export type ArtifactRole = 'viewer' | 'commenter'
export const ARTIFACT_ALL = '*'
export interface ArtifactRightWire { tag: string; account: string; role: ArtifactRole }
const TAG_RE = /^[A-Za-z0-9_-]{22}$/

/** Tag of an artifact (see above) */
export async function artifactTag(objectId: string, doc: string): Promise<string> {
  const s = await sodium()
  return b64(s.crypto_generichash(16, utf8(`alraune-artifact-v1\n${objectId}\n${doc}`), null))
}
/** Yjs ID with tag */
export function artifactEntryId(tag: string, hash: string): string {
  return ARTIFACT_ENTRY_PREFIX + tag + hash
}
/** Tag from an entry ID; null for IDs without a tag (older clients, ordinary records) */
export function artifactTagOf(entryId: string): string | null {
  if (!entryId.startsWith(ARTIFACT_ENTRY_PREFIX) || entryId.length !== ARTIFACT_ENTRY_PREFIX.length + 2 * ARTIFACT_TAG_LEN) return null
  const tag = entryId.slice(ARTIFACT_ENTRY_PREFIX.length, ARTIFACT_ENTRY_PREFIX.length + ARTIFACT_TAG_LEN)
  return TAG_RE.test(tag) ? tag : null
}
export const isArtifactTag = (v: unknown): v is string => typeof v === 'string' && TAG_RE.test(v)

/**
 * Storage of live pages, writable only by admins (`storeadmin:<artifact>`): own prefix, otherwise as above
 *   STORE_ADMIN_ENTRY_PREFIX + tag + hash   (tag = artifactTag(object, 'storeadmin:<artifact>'))
 * The server accepts such entries (appending and compacting) only from owner/admin; artifact permissions apply to the tag
 * as with yjs-a. Clients send the prefix only if the server reports SERVER_FEATURE_STORE_ADMIN (ServerInfo.features).
 */
export const STORE_ADMIN_ENTRY_PREFIX = 'yjs-s'
export const SERVER_FEATURE_STORE_ADMIN = 'store-admin-entries'
export function storeAdminEntryId(tag: string, hash: string): string {
  return STORE_ADMIN_ENTRY_PREFIX + tag + hash
}
/** Tag of an admin storage ID; null for all others */
export function storeAdminTagOf(entryId: string): string | null {
  if (!entryId.startsWith(STORE_ADMIN_ENTRY_PREFIX) || entryId.length !== STORE_ADMIN_ENTRY_PREFIX.length + 2 * ARTIFACT_TAG_LEN) return null
  const tag = entryId.slice(STORE_ADMIN_ENTRY_PREFIX.length, STORE_ADMIN_ENTRY_PREFIX.length + ARTIFACT_TAG_LEN)
  return TAG_RE.test(tag) ? tag : null
}
/** Tag of a Yjs ID, whatever the prefix (yjs-a or yjs-s); null without a tag */
export const crdtTagOf = (entryId: string): string | null => artifactTagOf(entryId) ?? storeAdminTagOf(entryId)

// =====================================================================
// Comments on docs, designs and whiteboards
// =====================================================================

/**
 * Comments (including replies, resolved status and deletion note) live as ordinary records in their project's log,
 * but with their own ID, so the server can enforce "comment only" without seeing content:
 *   COMMENT_ENTRY_PREFIX + tag (22 characters, the same artifact tag as with Yjs) + hash (22 characters)
 * The server accepts such entries from owner/admin/editor and from commenter/guest of the space – unless the account
 * (or '*') is restricted to 'viewer' on this tag. 'commenter' on the tag only blocks Yjs entries.
 * Project readers (viewer) write nothing at all; commenter/guest only comment entries.
 * Recipients check: comment records are valid only under this ID with the tag of their doc/design, and under
 * this ID only a comment record is valid (otherwise a commenter could write e.g. messages or Yjs).
 * Comments carry non-compactable IDs: POST …/compact never deletes them.
 */
export const COMMENT_ENTRY_PREFIX = 'cmt-a'
/** Comment ID with tag */
export function commentEntryId(tag: string, hash: string): string {
  return COMMENT_ENTRY_PREFIX + tag + hash
}
/** Tag from a comment ID; null for all other IDs */
export function commentTagOf(entryId: string): string | null {
  if (!entryId.startsWith(COMMENT_ENTRY_PREFIX) || entryId.length !== COMMENT_ENTRY_PREFIX.length + 2 * ARTIFACT_TAG_LEN) return null
  const tag = entryId.slice(COMMENT_ENTRY_PREFIX.length, COMMENT_ENTRY_PREFIX.length + ARTIFACT_TAG_LEN)
  return TAG_RE.test(tag) ? tag : null
}
