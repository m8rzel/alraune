// Sharing, links, subscription and organizations (phases 2–4). Main process: src/main/sync/ (share.ts, orgs.ts, billing.ts),
// UI: src/renderer/src/components/share/. Mixed into LeitstandApi like SyncApi.
// Everything here requires phase 'ready'; otherwise the calls throw "Set up storage and key first".
// Error texts are plain language for humans. Event on changes: { type: 'share.updated' }.
import type { HarnessId, Project } from '../types'
import type { LiveConnectorPolicy } from '../live-write'

/** guest: guest – only this one project, reads and comments, sees only the owners among the members */
export type ShareRole = 'viewer' | 'guest' | 'commenter' | 'editor' | 'admin' | 'owner'

export interface ShareMember {
  account: string
  email: string
  role: ShareRole
  /** Safety code for comparison outside the app (6 groups of 5 digits) */
  safetyCode: string | null
  /** Confirmed here on the device ("Code matches") */
  verified: boolean
  /** Invited/added, but still without a key (waiting for an admin device) */
  awaitingKey: boolean
  self: boolean
}

export interface ProjectShare {
  projectId: string
  /** 'private' = own devices only; 'shared' = with people; 'org' = in an organization */
  scope: 'local' | 'private' | 'shared' | 'org'
  orgId: string | null
  myRole: ShareRole
  members: ShareMember[]
  links: ShareLink[]
  /** Key change after removal is still pending (runs automatically as soon as an authorized device is online) */
  rotationDue: boolean
}

export interface ShareLink {
  id: string
  /** Full address including the key after # – known only on this device (null on other devices) */
  url: string | null
  /** Protected with a password (known only on the creating device; otherwise false) */
  hasPassword: boolean
  createdAt: string
  updatedAt: string
  expiresAt: string | null
  /** Only this thread as a copy (otherwise the whole project); known only on the creating device */
  threadId?: string | null
  threadTitle?: string | null
  /** What the link shows if not the whole project (thread, doc or design); known only on the creating device. title null: deleted in the meantime */
  target?: { kind: LinkTargetKind; id: string; title: string | null } | null
  /** "Link follows the latest version": this device updates it itself on new versions (known only here) */
  follow?: boolean
}

/** Single target of a read link (otherwise the whole project). artifact: single artifact of any kind (designs like design) */
export type LinkTargetKind = 'thread' | 'doc' | 'design' | 'artifact'
export interface LinkTarget {
  kind: LinkTargetKind
  id: string
}
/** Selection in the share dialog: threads, docs and designs of the project */
export interface LinkTargetOption extends LinkTarget {
  title: string
}

/** Fully rendered state of a page from the preview (live or script page), without scripts; at: ISO timestamp */
export interface RenderedPage {
  html: string
  at: string
}

/** Further details when creating: follow = link follows the latest version; rendered = captured state of the preview */
export interface LinkCreateOptions {
  follow?: boolean
  rendered?: RenderedPage | null
  /** "Run scripts": pages without live data and boards run in the link as in the app (on by default) */
  scripts?: boolean
}

/**
 * What a read link of this artifact would show. type null: this kind does not work (reason says why).
 * live: page with scripts or live runtime – the link then shows the state from the open preview.
 */
export interface ArtifactLinkInfo {
  type: 'design' | 'html' | 'markdown' | 'pdf' | 'image' | 'text' | null
  reason: string | null
  live: boolean
  /** Live runtime (alraune.json, data from connectors): state only from the open preview, otherwise source without scripts */
  runtime: boolean
}

/** Result of "Import from link": new local project or a request for the password */
export type LinkImportResult =
  | { status: 'imported'; projectId: string; title: string; threads: number; messages: number; docs?: number; designs?: number }
  | { status: 'password'; wrong: boolean }

/** Why a shared project is not yet readable here: the key is missing until someone grants it */
export interface ShareWaiting {
  /** Email of the person who can grant it (null = unknown) */
  by: string | null
  /** 'code' = they must confirm your safety code; 'online' = their device must be online */
  reason: 'code' | 'online'
  /** Safety code between you and them, for comparing on the phone (null = unknown) */
  safetyCode: string | null
}

/** Organization I have joined but whose key I do not have yet */
export interface PendingOrg {
  orgId: string
  role: OrgRole
  waiting: ShareWaiting
}

/** What does not go along when sharing: files and images on this computer (only their name is in the text) */
export interface LocalFilesInfo {
  /** Attachments (files, images) in messages */
  attachments: number
  /** Result files of runs */
  resultFiles: number
}

/** What can be shared individually (without a project, or "Only this piece") */
export type PieceKind = 'artifact' | 'doc' | 'thread'

/**
 * Individually shared piece: lives in a hidden wrapper project (projectId) with its own key, shown at
 * its old place (shownIn: project or 'Ohne Projekt'). The wrapper itself is in no project list.
 */
export interface SharePiece {
  projectId: string
  kind: PieceKind
  itemId: string
  /** Where the piece is shown: project ID or INBOX_PROJECT_ID */
  shownIn: string
  title: string
  /** The wrapper as a project (for views that need a project, e.g. the chat) */
  project: Project
}

/** Whether "Only this piece" currently works; reason explains why not */
export interface PieceOption {
  allowed: boolean
  reason: string | null
  /** Already shared individually in this wrapper */
  projectId: string | null
}

export interface SharedWithMe {
  projectId: string
  name: string
  /** Individually shared piece instead of the whole project */
  piece?: { kind: PieceKind; itemId: string } | null
  from: { email: string; safetyCode: string; verified: boolean } | null
  role: ShareRole
  orgId: string | null
  since: string
  /** New key is still pending (e.g. after a key change) */
  waiting?: ShareWaiting | null
}

/**
 * Share icon on a project row. mine = I share with others, from = someone shared it with me,
 * org = lies in an organization (or one of its teams). Projects without sharing are missing from the list.
 */
export interface ShareBadge {
  kind: 'mine' | 'from' | 'org'
  /** Other people (email), at most a few; never myself or the one from from */
  names: string[]
  /** All other people (for org: members of the space) */
  total: number
  /** Who shared the project with me (kind from) */
  from?: string | null
  /** Name of the organization (kind org; null = key still missing) */
  orgName?: string | null
}

export type Tier = 'free' | 'pro' | 'team' | 'enterprise'
export interface PlanLimits { devices: number | null; storageBytes: number | null; shareMembers: number | null; links: number | null; orgs: boolean; seats: number | null }
export interface BillingInfo {
  /** false = own server: no limits, no subscription page needed */
  hosted: boolean
  tier: Tier
  status: 'active' | 'trialing' | 'past_due' | 'canceled' | 'none'
  renewsAt: string | null
  limits: PlanLimits
  /** storageLogBytes/storageFileBytes: split of the storage (missing on older servers) */
  usage: { devices: number; storageBytes: number; storageLogBytes?: number; storageFileBytes?: number; links: number }
  plans: { tier: Tier; name: string; priceMonthly: number | null; priceYearly: number | null; currency: string; limits: PlanLimits; perSeat?: boolean }[]
  /** 'mock' = mock (development), no money flows */
  provider: 'mock' | 'stripe' | 'none'
  /** The following fields are missing on older servers (then null/false) */
  interval: 'month' | 'year' | null
  seats: number | null
  /** cancelled at the end of the period (renewsAt = last day) */
  cancelAtPeriodEnd: boolean
  /** Payment failed: the tier continues to apply until then */
  graceUntil: string | null
  /** Tier downgraded: grace period expired or period over after cancellation */
  downgraded: { from: Tier; reason: 'grace_expired' | 'period_ended' } | null
  /** above a limit: only reading and export */
  readOnly: { storage: boolean; message: string } | null
  yearlyDiscountPercent: number | null
}

export interface BillingInvoice {
  id: string
  number: string | null
  status: 'paid' | 'open' | 'failed' | 'void'
  /** Cents */
  amount: number
  tax: number | null
  currency: string
  createdAt: string
  periodStart: string | null
  periodEnd: string | null
  url: string | null
}

export type OrgRole = 'owner' | 'admin' | 'member'
/** locked: the organization's key is still missing (name and projects only after approval by an admin) */
export interface OrgSummary { id: string; name: string; role: OrgRole; tier: Tier; memberCount: number; locked: boolean }
export interface OrgPolicies {
  requireSafetyCode: boolean
  allowLinks: boolean
  allowExternalSharing: boolean
  /** Allowed harnesses for the organization's projects; null = all */
  allowedHarnesses: HarnessId[] | null
  /** Connectors in live pages: off, read-only (default), on (with confirmation), auto (without asking); hosts null = all */
  artifactConnectors: LiveConnectorPolicy
}
export interface OrgMember { account: string; email: string; role: OrgRole; safetyCode: string | null; verified: boolean; awaitingKeys: boolean; self: boolean }
export interface OrgTeam { id: string; name: string; memberCount: number; members: { account: string; email: string }[] }
export interface OrgInvite { id: string; email: string; role: OrgRole; createdAt: string; expiresAt: string }
/** One part of the split recovery words: index number (1–255) and 24 words belong together */
export interface OrgRecoveryPart {
  tag: number
  words: string[]
}

export interface OrgDetail extends OrgSummary {
  members: OrgMember[]
  teams: OrgTeam[]
  invites: OrgInvite[]
  policies: OrgPolicies
  hasRecovery: boolean
  /** Why this device gives no keys to the recovery identity (missing or invalid signature of the owner); null = fine */
  recoveryProblem: string | null
  seats: { used: number; limit: number | null }
  /** Projects in the organization's space */
  projects: { id: string; name: string; teamId: string | null }[]
}
/** orgName is null before accepting: the name is sealed with the organization's key */
export interface IncomingInvite { id: string; orgName: string | null; role: OrgRole; invitedBy: string; expiresAt: string }

/**
 * Permissions on a single doc, design or whiteboard of a shared project (only downward restrictions).
 * Only editing is enforced (the server does not accept changes). Reading cannot be restricted within a
 * project – all members have the same key.
 */
export type ArtifactRole = 'viewer' | 'commenter'
/** doc:<hub_docs.id> or design:<artifacts.id> (designs and whiteboards) */
export type ArtifactKey = `doc:${string}` | `design:${string}`
export interface ArtifactRightsMember {
  account: string
  email: string
  role: ShareRole
  /** Restriction on this artifact (null = as in the project) */
  restricted: ArtifactRole | null
  /** owner/admin: manage and cannot be restricted; reader roles do not write anyway */
  exempt: boolean
  self: boolean
}
export interface ArtifactRights {
  projectId: string
  artifact: ArtifactKey
  /** false: project is not shared with people (local only or own devices only) */
  shared: boolean
  canManage: boolean
  myRole: ShareRole
  /** Own restriction (null = unrestricted) */
  mine: ArtifactRole | null
  /** Restriction for all members with write permission (except owners and admins) */
  everyone: ArtifactRole | null
  members: ArtifactRightsMember[]
}

export interface ShareApi {
  // ---- Phase 2: people ----
  /** Sharing state of a project (local: scope 'local') */
  'share.get': (projectId: string) => ProjectShare
  /** Look up a person by email → safety code for comparison before sharing; null = no account with a key */
  'share.lookup': (email: string) => { email: string; safetyCode: string } | null
  /** Share a project with a person (turns private → shared, if needed) */
  /** confirmedCode: the safety code just compared; if it no longer matches the identity, nothing is shared */
  'share.add': (projectId: string, email: string, role: ShareRole, confirmedCode?: string) => ProjectShare
  'share.setRole': (projectId: string, account: string, role: ShareRole) => ProjectShare
  /** Remove a person; the key is changed afterwards (old content they already had stays with them) */
  'share.remove': (projectId: string, account: string) => ProjectShare
  /** Mark the safety code as compared */
  /** shownCode: the displayed, compared code */
  'share.verify': (account: string, shownCode: string) => boolean
  /** Leave a shared project (stays local as a copy, no longer synced) */
  'share.leave': (projectId: string) => boolean
  'share.withMe': () => SharedWithMe[]
  // ---- Individual pieces (without a project, or "Only this piece") ----
  /** All individually shared pieces on this device (own and received) */
  'share.pieces': () => SharePiece[]
  /** Does "Only this piece" work for this piece? */
  'share.pieceOption': (kind: PieceKind, itemId: string) => PieceOption
  /** Puts the piece into its own wrapper (or returns the existing one) → projectId of the wrapper to share with */
  'share.pieceStart': (kind: PieceKind, itemId: string) => { projectId: string }
  /** Dissolve a never-synced wrapper: piece back to its place. false = already shared/synced, stays */
  'share.pieceRelease': (projectId: string) => boolean
  /** Share icons of all synced projects (project ID → kind); empty without an account. Cached, no fetch per row */
  'share.badges': () => Record<string, ShareBadge>
  /** Organizations whose key is still missing (joining waits for approval by an admin device) */
  'share.waiting': () => PendingOrg[]
  /** How many files on this computer do not go along when sharing (threadId: only this thread) */
  'share.localFiles': (projectId: string, threadId?: string | null) => LocalFilesInfo
  /** Harnesses the organization does not allow in this project, with a note (empty = no restriction) */
  'share.blockedHarnesses': (projectId: string) => Partial<Record<HarnessId, string>>
  /** Since when this project is no longer shared (this account was removed; the local copy stays); null = not affected */
  'share.lostAccess': (projectId: string) => string | null
  /** Hide the "no longer shared" note: keep the project as an ordinary local project */
  'share.keepLocal': (projectId: string) => boolean
  /** Permissions on a doc/design/whiteboard (managers see all members, others only themselves) */
  'share.artifactRights': (projectId: string, artifact: ArtifactKey) => ArtifactRights
  /** account: account or '*' (everyone with write permission except owners/admins); role null = as in the project. Owners/admins only */
  'share.setArtifactRight': (projectId: string, artifact: ArtifactKey, account: string, role: ArtifactRole | null) => ArtifactRights
  /** Without network, state of the last sync: may I edit this artifact here? (for editors) */
  'share.artifactAccess': (projectId: string, artifact: ArtifactKey) => { restricted: ArtifactRole | null }
  // ---- Phase 2: Links ----
  /**
   * Create a read link (snapshot); expiresInDays null = without expiry; target: null = whole project, text = only this thread
   * as a copy (older call), otherwise { kind, id } for a thread, a doc or a design; password optional (at least 8 characters)
   */
  'share.linkCreate': (projectId: string, expiresInDays: number | null, target?: string | LinkTarget | null, password?: string | null, options?: LinkCreateOptions | null) => ShareLink
  /** What a link of this project can show (threads, docs, designs) */
  'share.linkTargets': (projectId: string) => LinkTargetOption[]
  /** Re-upload the snapshot (same address); rendered: captured state of the preview (live and script pages) */
  'share.linkRefresh': (linkId: string, rendered?: RenderedPage | null) => ShareLink
  /** What a read link of this artifact would show (for the link button in the artifact header) */
  'share.artifactLinkInfo': (artifactId: string) => ArtifactLinkInfo
  /** Live page with "Link follows the latest version": is an update due (at most every 15 minutes)? */
  'share.linkFollowDue': (artifactId: string) => boolean
  /** Captured state of a live page: update following links if due and changed. Result: number of updated links */
  'share.linkFollowRendered': (artifactId: string, rendered: RenderedPage) => number
  'share.linkDelete': (linkId: string) => boolean
  /** Change the expiry of an own link (days from now; null = without expiry). Expired links cannot be extended. */
  'share.linkSetExpiry': (linkId: string, expiresInDays: number | null) => ShareLink
  /** Import a link (also from a foreign server, without an account) as an own, independent project; password for password links */
  'share.linkImport': (url: string, password?: string | null) => LinkImportResult
  /** Fetch once an address that arrived via alraune://link/… (checked, https/http); it is only imported after confirmation */
  'share.takeIncomingLink': () => string | null
  // ---- Phase 3: subscription ----
  'billing.get': () => BillingInfo
  /** Opens the payment page in the browser; with the mock directly on the local test page */
  'billing.checkout': (tier: Tier, interval: 'month' | 'year', seats?: number) => { url: string }
  'billing.portal': () => { url: string }
  'billing.invoices': () => BillingInvoice[]
  /** Change seats (per-person tiers), billed pro rata */
  'billing.setSeats': (seats: number) => BillingInfo
  /** Set (true) or revoke (false) cancellation at the end of the period */
  'billing.cancelAtPeriodEnd': (cancel: boolean) => BillingInfo
  /** Open an invoice at the payment provider in the browser */
  'billing.openInvoice': (url: string) => void
  /** Open the server's account pages in the browser, already signed in (one-time link, 2 minutes); section e.g. 'abo' */
  'billing.account': (section?: string | null) => { url: string }
  // ---- Phase 4: organizations ----
  'org.list': () => OrgSummary[]
  'org.get': (orgId: string) => OrgDetail
  'org.create': (name: string) => OrgSummary
  'org.rename': (orgId: string, name: string) => OrgSummary
  'org.setPolicies': (orgId: string, p: OrgPolicies) => OrgDetail
  'org.invite': (orgId: string, email: string, role: OrgRole) => OrgDetail
  'org.cancelInvite': (orgId: string, inviteId: string) => OrgDetail
  'org.invites': () => IncomingInvite[]
  'org.accept': (inviteId: string) => OrgSummary
  'org.setRole': (orgId: string, account: string, role: OrgRole) => OrgDetail
  /** Remove a member: from all teams and spaces, then key change */
  'org.removeMember': (orgId: string, account: string) => OrgDetail
  'org.leave': (orgId: string) => boolean
  'org.createTeam': (orgId: string, name: string) => OrgDetail
  'org.deleteTeam': (orgId: string, teamId: string) => OrgDetail
  'org.setTeamMember': (orgId: string, teamId: string, account: string, on: boolean) => OrgDetail
  /** Move a project into the organization (optionally into a team); null = back into the private space */
  'org.moveProject': (projectId: string, orgId: string | null, teamId: string | null) => ProjectShare
  /** Set up recovery access: 24 words, shown exactly once */
  'org.createRecovery': (orgId: string) => { words: string[] }
  /** Verification at three positions; part = part 0–2 if split (otherwise the 24 words) */
  'org.confirmRecovery': (orgId: string, check: Record<number, string>, part?: number | null) => OrgDetail
  /** During setup: split into 3 parts, 2 are enough (Shamir, library shamir-secret-sharing) */
  'org.splitRecovery': (orgId: string) => { parts: OrgRecoveryPart[] }
  /** Kit as a PDF via the save dialog; part null = the 24 words. false = cancelled */
  'org.saveRecoveryPdf': (orgId: string, part: number | null) => boolean
  /** Reassemble the recovery access from at least 2 parts (checked against the stored recovery identity) and take over access to the organization's spaces */
  'org.restoreRecovery': (orgId: string, parts: { tag: number; words: string }[]) => { words: string[]; regained: { spaces: number; projects: number } }
  /** Like org.restoreRecovery, but with the 24 recovery words in one piece (recovery access kept unsplit) */
  'org.restoreRecoveryWords': (orgId: string, words: string) => { words: string[]; regained: { spaces: number; projects: number } }
}
