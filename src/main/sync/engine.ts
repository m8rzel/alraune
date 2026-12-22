// Sync core: storage location, sign-in, keys, pairing and syncing of the projects with one's own server.
// "Local only" (default): no connection, no timer, no key dialog. Design: docs/CRYPTO.md.
import { randomBytes } from 'node:crypto'
import {
  b64, certifyDevice, createDeviceKeys, createRecovery, decodeOffer, deriveIdentity, exportIdentity, identityId, importIdentity,
  newKey, open, openJson, openPairing, pairingCode, pairingNonce, privateSpaceOf, recoveryToEntropy, sealForPerson, sealJson, sealPairing,
  seal, startPairing, verifyReveal, wipe, normalizeWords, sodium, deviceBindProof, unb64,
  type Account, type AuthPending, type AuthSession, type DeviceWire, type FeedPage, type Identity, type LiveMessage, type ObjectWire,
  type PairingAnswer, type PairingNonce, type PairingOffer, type PairingSecret, type SpaceWire,
  type LiveShareMessage, type MemberWire, type ObjectKeyWire, type SignerWire, type SpaceShareInfo,
  type OidcBegin, type OidcPollResult, type ServerInfo, COMPACT_MAX_REMOVE,
  ARTIFACT_ALL, ROLE_RANK, artifactEntryId, artifactTag, crdtTagOf, COMPACTABLE_PREFIX, SERVER_FEATURE_STORE_ADMIN, storeAdminEntryId, storeAdminTagOf, type ArtifactRightWire, type ArtifactRole,
  LIVE_CLOSE_DELETION_PENDING,
  commentEntryId, commentTagOf
} from '@protocol'
import { PRODUCT_NAME } from '@shared/brand'
import { sharedContent } from '@shared/attachments'
import type { Repo } from '../db/repo'
import type { StorageMode, StorageSetting, StoreTargetInput, SyncDevice, SyncPhase, SyncProgress, SyncStatus, SyncTransfer } from '@shared/api/sync'
import { SyncProgressTracker } from './progress'
import { serverUnreachable, SyncClient, SyncHttpError, normalizeServerUrl } from './client'
import { authorSigner, verifyAuthorSig, type AuthorSigner } from './author-sig'
import { acceptGrant, canWrite, unwrapContentKey } from './keyring'
import { FileSync } from './files'
import { DesignAssetSync } from './design-assets'
import { applyRecord, collectProject, localHash, recordHash, recordId, recordKey, stampAuthors, type AnyRecord, type SyncRecord, checkOwnAuthor, markUnknownAuthor } from './records'
import { applyComment, canonical, collectComments, commentSigner, isCommentType, stampComments, verifyCommentSig, wellFormed, type CommentSyncRecord } from './comments'
import { vaultGet, vaultSet } from './vault'
import { CollabSync, isCrdtRecord, MAX_UPDATE_BYTES, type Activity, type CrdtRecord, type PendingUpdate } from './collab'
import { listLocal, type DocKey, type StoreIncomingCheck } from './collab-local'
import { checkIncomingStore, stampStoreRecords } from './store-sig'
import { StoreSync, migrationView, readMigration, writeMigration } from './storage/sync'
import { clockHint, defaultClock, normalizeAt, stampAfter, type Clock } from './clock'
import { isNoSpace, noSpaceMessage } from './disk'
import { t } from '@shared/i18n'

const STORAGE_KEY = 'sync.storage'
export const ACCOUNT_KEY = 'sync.account'
const CURSOR_KEY = 'sync.cursor'
const PUSH_CHUNK = 200
/** Account scheduled for deletion: the background sync checks at most this often (cancelling only works in the browser) */
export const DELETION_PENDING_RETRY_MS = 15 * 60_000
/** Raw bytes per request when uploading Yjs changes (server: 16 MiB per request, base64 and envelope included) */
const CRDT_REQUEST_BYTES = 8 * 1024 * 1024

interface StoredAccount { id: string; email: string; server: string; identityId: string | null; deviceId: string | null; lastSyncAt: string | null }
export interface ObjectRow { object_id: string; space_id: string; local_kind: string; local_id: string; wrapped_key: string; active: number; created_at: string }
export interface ObjectMeta { kind: 'project'; localId: string; name: string }
/** Space as the server reports it (phase 2: with grant, organization, sealed name) */
export type SpaceView = SpaceWire & Partial<SpaceShareInfo>
/** Security codes confirmed on the device: account → identifier and signPublic of the person */
export const VERIFIED_KEY = 'share.verified'
export type VerifiedMap = Record<string, { identity: string; signPublic: string }>

export interface SyncEngineDeps {
  repo: Repo
  dataDir: string
  deviceName: string
  /** Have the UI reload (status) */
  emitStatus(): void
  /** Progress of attachment transfers (frequent, own event); if missing, it goes via emitStatus */
  emitTransfers?(): void
  /** Sync of many entries (above the threshold, throttled, see progress.ts); empty: done */
  emitProgress?(items: SyncProgress[]): void
  /** A project's data arrived */
  /** chat: messages of the project chat (without thread) are included */
  emitApplied(projectId: string, threadIds: string[], newProject: boolean, chat?: boolean): void
  /** Address of the hosted cloud, if the service exists yet */
  cloudUrl?: string | null
  /** Open an address in the system browser (Electron: shell.openExternal); if missing, the UI opens it itself */
  openExternal?: (url: string) => Promise<void>
  /** Overview page (index.html) of a jointly edited design */
  designOverview?: (manifest: Record<string, unknown>) => string
  /** Sync clock (tests: device runs fast/slow); default: system time or test switch, see clock.ts */
  now?: Clock
}

/** Per space, pinned issuers of grants (public signing keys, not a secret) */
const GRANT_PINS_KEY = 'sync.grantPins'
/** Projects from whose shared space this account was removed: project ID → time of detection */
const LOST_KEY = 'sync.lostProjects'
/** Comment entries whose doc/design is still missing here (applied again after the next fetch) */
const PENDING_COMMENTS_KEY = 'sync.pendingComments'
const PENDING_COMMENTS_MAX = 2000
/** Entries of unknown signers separately and tighter: made-up identifiers must not displace real waiting ones */
const PENDING_UNKNOWN_KEY = 'sync.pendingCommentsUnknown'
const PENDING_UNKNOWN_MAX = 300
/** Identities known on the device (share.ts, KNOWN_KEYS; here without import, otherwise a cycle engine ↔ share) */
const KNOWN_KEYS = 'sync.knownIdentities'
type Touched = Map<string, { threads: Set<string>; created: boolean; chat?: boolean }>

/** Errors when collecting the company account sign-in after which waiting continues: network gone (0) or server/proxy 5xx */
export function oidcPollTransient(status: number): boolean {
  return status === 0 || (status >= 500 && status <= 599)
}

export class SyncEngine {
  private client: SyncClient | null = null
  private pending: { pending: string; email: string } | null = null
  /** running sign-in via the company identity provider: secret collection code */
  private oidc: { poll: string; expiresAt: number } | null = null
  private recovery: { entropy: Uint8Array; words: string } | null = null
  private pairing: { secret: PairingSecret; offer: PairingOffer; code: string | null; confirmed: boolean } | null = null
  /** Old device during a pairing: sent random number and (after the reveal) the code */
  private inspecting: { offer: PairingOffer; nonce: string; code: string | null } | null = null
  private identity: Identity | null = null
  private spaceCache: { id: string; key: Uint8Array } | null = null
  /** Spaces according to the last GET /v1/spaces */
  private spaceStates = new Map<string, SpaceView>()
  /** Space keys per version (`<space>:<version>`), verified ones only */
  private spaceKeys = new Map<string, Uint8Array>()
  /** Content keys per object and version */
  private keys = new Map<string, Map<number, Uint8Array>>()
  private keyMisses = new Set<string>()
  /** Per-artifact permissions according to the server (per object; non-managers only see their own and '*') */
  private rights = new Map<string, ArtifactRightWire[]>()
  /** Artifact tags (`<object>|<doc>` → tag), fixed per object and doc */
  private tags = new Map<string, string>()
  /** Docs/designs this account may only read/comment on: project → doc → role (for UI and saving, synchronous) */
  private readOnly = new Map<string, Map<DocKey, ArtifactRole>>()
  /** Members per space (signing key, role) for verifying arriving comments; fresh per sync */
  private members = new Map<string, Map<string, { key: Uint8Array | null; role: string }>>()
  /** Spaces whose member list was incomplete at the last load (store: unknown signers only wait then) */
  private incompleteDirs = new Set<string>()
  private liveListeners: ((m: LiveShareMessage) => void)[] = []
  /** Rooms of live pages (sync/room-relay.ts): hello, room.* and room.reset (channel closed) */
  private roomListeners: ((m: Record<string, unknown>) => void)[] = []
  /** Capabilities of the live channel according to hello (older servers: none) */
  private liveFeatures: string[] = []
  private syncListeners: (() => Promise<void>)[] = []
  private error: string | null = null
  /** Account scheduled for deletion (server 403 deletion_pending / live 4403): since when – no live channel, less frequent sync */
  private deletionPendingAt: number | null = null
  private online = false
  private socket: WebSocket | null = null
  private timer: NodeJS.Timeout | null = null
  private pushTimer: NodeJS.Timeout | null = null
  private chain: Promise<unknown> = Promise.resolve()
  private stopped = false

  /** Attachments: upload and download encrypted in parts */
  private readonly files: FileSync
  /** Files of designs (images, fonts …): via the same encrypted path */
  private readonly designAssets: DesignAssetSync

  /** Concurrent editing of docs and designs (Yjs) */
  readonly collab: CollabSync

  /** "Storage only": sync of one's own devices via folder or bucket, without a server */
  readonly store: StoreSync
  /** Progress when syncing many records (display at the project row and in the sync status) */
  readonly progress: SyncProgressTracker
  private lastFocusSync = 0
  /** Sync clock (see clock.ts) */
  readonly now: Clock
  /** Live channel: wait time until the next connection attempt (grows on failures, tests set it smaller) */
  liveRetryMs = { min: 2_000, max: 60_000 }
  private liveFails = 0
  /** Live channel: sign-in rejected (session ended, device revoked) – only retry after a successful sync */
  private liveRejected = false
  private liveRetry: NodeJS.Timeout | null = null

  constructor(private deps: SyncEngineDeps) {
    this.now = deps.now ?? defaultClock()
    this.progress = new SyncProgressTracker((items) => deps.emitProgress?.(items))
    this.collab = new CollabSync({ repo: deps.repo, dataDir: deps.dataDir, overview: deps.designOverview })
    this.files = new FileSync({
      repo: deps.repo,
      dataDir: deps.dataDir,
      api: () => (this.storage().mode === 'storage' ? this.store.blobApi() : this.api()),
      emit: () => (deps.emitTransfers ? deps.emitTransfers() : this.changed()),
      emitMessage: (projectId, threadId) => deps.emitApplied(projectId, threadId ? [threadId] : [], false, !threadId)
    })
    this.designAssets = new DesignAssetSync({ repo: deps.repo, dataDir: deps.dataDir, files: this.files, emitApplied: (projectId) => deps.emitApplied(projectId, [], false) })
    this.store = new StoreSync({
      repo: deps.repo,
      deviceName: deps.deviceName,
      collab: this.collab,
      loadIdentity: () => this.loadIdentity(),
      storeIdentity: async (id) => this.storeIdentity(id, await identityId(id.signPublic)),
      privateSpaceId: () => this.privateSpaceId(),
      currentContentKey: (row) => this.currentContentKey(row),
      collectRecords: (projectId) => this.collectRecords(projectId, false),
      sealRecord: async (o, r, key) => {
        const id = await this.entryId(r, key, o.object_id)
        return { id, body: await sealJson(key, r, `${o.object_id}/${id}`) }
      },
      sealCrdt: (o, rec, update, key) => this.sealCrdt(o, rec, update, key),
      adoptObject: (ob) => this.adoptObject(ob),
      applyEntry: (e, own, touched) => this.applyEntry(e, own, touched),
      materializeCrdt: (touched) => this.materializeCrdt(touched),
      emitTouched: (touched) => this.emitTouched(touched),
      markKnown: (objectId, r) => this.markKnown(objectId, r),
      progress: this.progress,
      projectOf: (objectId) => this.projectOf(objectId),
      stampAt: (objectId, r) => this.stampAt(objectId, r),
      // Attachments and files of designs – before the Yjs entries, so their references are already there when reading
      uploadFiles: async (objectId, projectId) => {
        await this.files.uploadFor(objectId, projectId)
        await this.designAssets
          .prepare(projectId)
          .then(() => this.designAssets.upload(objectId, projectId))
          .catch((e) => console.warn('[sync] Design files not stored:', e instanceof Error ? e.message : e))
      }
    })
  }

  private storeMode(): boolean {
    return this.storage().mode === 'storage'
  }

  /** Transfers of attachments (progress, abort, retry) */
  transfers(opts: { projectId?: string; recent?: boolean } = {}): SyncTransfer[] {
    return this.files.list(opts)
  }
  cancelTransfer(id: string): Promise<boolean> {
    return this.files.cancel(id)
  }
  retryTransfer(id: string): boolean {
    return this.files.retry(id)
  }

  // ---------- State ----------

  storage(): StorageSetting {
    return this.deps.repo.getSetting<StorageSetting>(STORAGE_KEY, { mode: 'local', url: null })
  }

  private account(): StoredAccount | null {
    return this.deps.repo.getSetting<StoredAccount | null>(ACCOUNT_KEY, null)
  }

  private setAccount(a: StoredAccount | null): void {
    if (a) this.deps.repo.setSetting(ACCOUNT_KEY, a)
    else this.deps.repo.deleteSetting(ACCOUNT_KEY)
  }

  /** Address of the active server or null (Local only / cloud not available yet) */
  serverUrl(): string | null {
    const s = this.storage()
    if (s.mode === 'server') return s.url
    if (s.mode === 'cloud') return this.deps.cloudUrl ?? null
    return null
  }

  phase(): SyncPhase {
    if (this.storeMode()) return this.store.phase()
    const url = this.serverUrl()
    if (!url) return 'off'
    const a = this.account()
    if (!a || a.server !== url || !vaultGet(this.deps.repo, 'token')) return this.pending ? 'code_sent' : 'signed_out'
    if (!a.identityId) return 'needs_setup'
    if (!vaultGet(this.deps.repo, 'identity')) return 'needs_key'
    return 'ready'
  }

  status(): SyncStatus {
    const a = this.account()
    const projects = this.deps.repo.db
      .prepare("SELECT o.local_id AS id, p.name AS name, o.created_at AS since FROM sync_objects o JOIN projects p ON p.id = o.local_id WHERE o.local_kind = 'project' AND o.active = 1 ORDER BY p.name")
      .all() as { id: string; name: string; since: string }[]
    const phase = this.phase()
    const store = this.storeMode()
    return {
      storage: this.storage(),
      phase,
      cloudAvailable: !!this.deps.cloudUrl,
      email: phase === 'off' || store ? null : (a?.email ?? this.pending?.email ?? null),
      identityId: phase === 'ready' && !store ? (a?.identityId ?? null) : null,
      deviceName: this.deps.deviceName,
      online: phase === 'ready' && this.online,
      lastSyncAt: store ? this.store.lastSyncAt() : (a?.lastSyncAt ?? null),
      error: this.error,
      deletionPending: phase === 'ready' && !store && this.deletionPendingAt !== null,
      projects: phase === 'ready' ? projects : [],
      store: store ? this.store.status() : null,
      migration: migrationView(readMigration(this.deps.repo), this.store.hasOld())
    }
  }

  private changed(): void {
    this.deps.emitStatus()
  }

  private fail(e: unknown): never {
    const msg = e instanceof SyncHttpError || e instanceof Error ? e.message : t('Unknown error')
    throw new Error(msg)
  }

  private api(): SyncClient {
    const url = this.serverUrl()
    if (!url) throw new Error(t('No server configured'))
    if (!this.client || this.client.base !== url) {
      this.client = new SyncClient(url)
      this.client.setClock(this.now)
    }
    this.client.setToken(vaultGet(this.deps.repo, 'token'))
    this.client.setDevice(this.account()?.deviceId ?? null)
    return this.client
  }

  /** Run sequentially (sync and setup never at the same time) */
  private serial<T>(job: () => Promise<T>): Promise<T> {
    const run = this.chain.then(job, job)
    this.chain = run.catch(() => undefined)
    return run
  }

  // ---------- Storage location ----------

  async checkServer(raw: string): Promise<string | null> {
    try {
      await new SyncClient(normalizeServerUrl(raw), null, null, 8000).info()
      return null
    } catch (e) {
      return e instanceof Error ? e.message : serverUnreachable()
    }
  }

  async setStorage(next: StorageSetting): Promise<SyncStatus> {
    const mode: StorageMode = (['local', 'storage', 'server', 'cloud'] as const).includes(next.mode) ? next.mode : 'local'
    const s: StorageSetting = mode === 'server' ? { mode: 'server', url: next.url ? normalizeServerUrl(next.url) : null } : { mode, url: null }
    if (s.mode === 'server' && !s.url) throw new Error(t('Please enter the server\'s address'))
    if (s.mode === 'cloud' && !this.deps.cloudUrl) throw new Error(t('{product} Cloud is not available yet', { product: PRODUCT_NAME }))
    if (s.mode === 'server') await new SyncClient(s.url!, null, null, 8000).info().catch((e) => this.fail(e))
    const before = this.serverUrl()
    const prevMode = this.storage().mode
    const nextUrl = s.mode === 'server' ? s.url : s.mode === 'cloud' ? (this.deps.cloudUrl ?? null) : null
    // Switching away from the previous server: end the sign-in there (only on this deliberate action, never at startup)
    if (before && nextUrl !== before) await this.endSession()
    // Move: what was synced so far switches itself on again at the new location; the old location stays unchanged
    if (prevMode !== s.mode) this.noteMigration(prevMode, s.mode)
    this.deps.repo.setSetting(STORAGE_KEY, s)
    // Other server or other storage location: the sign-in no longer applies (data on this device stays complete)
    if (this.serverUrl() !== before || prevMode !== s.mode) this.disconnect()
    this.error = null
    this.start()
    this.changed()
    return this.status()
  }

  /** Before changing the storage location, record which projects were synced so far (and which storage was the old one) */
  private noteMigration(from: StorageMode, to: StorageMode): void {
    const ids = (this.deps.repo.db.prepare("SELECT local_id FROM sync_objects WHERE active = 1 AND local_kind = 'project'").all() as { local_id: string }[]).map((r) => r.local_id)
    const prev = readMigration(this.deps.repo)
    const projects = [...new Set([...(prev && !prev.enabled ? prev.projects : []), ...ids])]
    const old = (from === 'storage' ? this.store.rememberOld() : null) ?? prev?.old ?? null
    if (!projects.length && !old) return writeMigration(this.deps.repo, null)
    // Also across "Local only": the list waits until a new location is ready
    writeMigration(this.deps.repo, { from: prev && !prev.enabled ? prev.from : from, projects, old, enabled: false, at: new Date().toISOString() })
  }

  /** New location ready: switch on the brought-along projects there (once; locally everything is there anyway) */
  private async adoptMigration(): Promise<void> {
    const m = readMigration(this.deps.repo)
    if (!m || m.enabled || this.phase() !== 'ready') return
    writeMigration(this.deps.repo, { ...m, enabled: true })
    for (const id of m.projects) {
      if (!this.deps.repo.db.prepare('SELECT 1 FROM projects WHERE id = ?').get(id)) continue
      await this.setProject(id, true).catch((e) => console.warn('[sync] Move: project not turned on:', e instanceof Error ? e.message : e))
    }
  }

  /** Move: empty the old storage ("Storage only", only on explicit request) */
  async migrationClearOld(): Promise<SyncStatus> {
    await this.store.clearOld(this.storage().mode)
    const m = readMigration(this.deps.repo)
    if (m) writeMigration(this.deps.repo, m.enabled || !m.projects.length ? null : { ...m, old: null })
    this.changed()
    return this.status()
  }

  /** Move: close the note; the old location stays as it is */
  migrationDismiss(): SyncStatus {
    writeMigration(this.deps.repo, null)
    this.store.dropOld()
    this.changed()
    return this.status()
  }

  // ---------- Storage only ----------

  /** Connect a folder or bucket (switches to "Storage only" in the process) */
  async storeConnect(target: StoreTargetInput): Promise<SyncStatus> {
    if (this.storeMode() && this.store.phase() === 'ready') throw new Error(t('This device is already connected to a storage – disconnect first'))
    if (!this.storeMode()) await this.setStorage({ mode: 'storage', url: null })
    await this.store.connect(target)
    this.error = null
    this.changed()
    return this.status()
  }

  storeInterval(sec: number): SyncStatus {
    this.store.setInterval(sec)
    if (this.timer && this.storeMode()) {
      clearInterval(this.timer)
      this.timer = setInterval(() => void this.backgroundSync(), this.store.intervalMs())
    }
    this.changed()
    return this.status()
  }

  /** App comes to the foreground: with "Storage only" read right away (at most every 5 s) */
  focused(): void {
    if (!this.storeMode() || this.phase() !== 'ready' || this.stopped || Date.now() - this.lastFocusSync < 5000) return
    this.lastFocusSync = Date.now()
    void this.syncNow()
  }

  // ---------- Sign-in ----------

  async requestCode(email: string): Promise<void> {
    const e = email.trim()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new Error(t('Please enter a valid email address'))
    const p = await this.api().req<AuthPending>('POST', '/v1/auth/email', { email: e }).catch((x) => this.fail(x))
    this.pending = { pending: p.pending, email: e }
    this.changed()
  }

  async verifyCode(code: string): Promise<SyncStatus> {
    if (!this.pending) throw new Error(t('Please request a code first'))
    const s = await this.api()
      .req<AuthSession>('POST', '/v1/auth/verify', { pending: this.pending.pending, code: code.replace(/\s+/g, '') })
      .catch((x) => this.fail(x))
    this.pending = null
    await this.adoptSession(s)
    return this.status()
  }

  /** Sign-in methods of the configured server ('email', 'oidc' …) */
  async authMethods(): Promise<ServerInfo['auth']> {
    const i = await this.api().info().catch((x) => this.fail(x))
    return Array.isArray(i.auth) ? i.auth : ['email']
  }

  /** "Sign in with company account": create the flow, open the browser. The app shows the code; the person types it in on the
   *  server's page after signing in with the provider – only then does the server hand the session to this device. */
  async oidcStart(): Promise<{ url: string; userCode: string }> {
    const base = this.serverUrl()
    if (!base) throw new Error(t('No server configured'))
    const b = await this.api().req<OidcBegin>('POST', '/v1/auth/oidc/begin').catch((x) => this.fail(x))
    // only open addresses of the configured server – never an arbitrary target a server dictates
    let target: URL
    try {
      target = new URL(b.url)
    } catch {
      throw new Error(t('The server didn\'t return a valid sign-in address'))
    }
    if (target.origin !== new URL(base).origin || !target.pathname.endsWith('/v1/auth/oidc/start'))
      throw new Error(t('The server\'s sign-in address doesn\'t match the configured address (check PUBLIC_URL)'))
    // Expiry by the server's clock, converted to our own: a device clock running fast would otherwise abort immediately
    const exp = Date.parse(b.expiresAt)
    this.oidc = { poll: b.poll, expiresAt: Number.isFinite(exp) ? exp + (this.client?.skewMs ?? 0) : this.now() + 10 * 60_000 }
    if (this.deps.openExternal) await this.deps.openExternal(target.toString())
    return { url: target.toString(), userCode: b.userCode }
  }

  /** Collect (the UI calls this every 2 s): done = signed in; errors end the flow */
  async oidcPoll(): Promise<{ done: boolean }> {
    const o = this.oidc
    if (!o) throw new Error(t('No sign-in with a company account in progress'))
    if (this.now() > o.expiresAt) {
      this.oidc = null
      throw new Error(t('Sign-in expired – please start again{hint}', { hint: clockHint(this.clockSkew()) }))
    }
    let r: OidcPollResult
    try {
      r = await this.api().req<OidcPollResult>('POST', '/v1/auth/oidc/poll', { poll: o.poll })
    } catch (x) {
      // temporarily unreachable (also a restart behind a proxy): keep waiting – the flow lives in the
      // server's database. Everything else (rejected, expired) ends it.
      if (x instanceof SyncHttpError && oidcPollTransient(x.status)) return { done: false }
      this.oidc = null
      this.fail(x)
    }
    if (r.status !== 'done') return { done: false }
    this.oidc = null
    this.pending = null
    await this.adoptSession({ token: r.token, account: r.account })
    return { done: true }
  }

  /** "Cancel": also end the flow on the server, so that a still open browser tab or a passed-on
   *  sign-in link no longer releases anything. If the server is unreachable, the flow expires there by itself. */
  async oidcCancel(): Promise<void> {
    const o = this.oidc
    this.oidc = null
    if (!o || !this.serverUrl()) return
    await this.api()
      .req('POST', '/v1/auth/oidc/cancel', { poll: o.poll })
      .catch((x: unknown) => console.warn('[sync] Cancelling the company account sign-in did not reach the server:', x instanceof Error ? x.message : x))
  }

  private async adoptSession(s: AuthSession): Promise<void> {
    const url = this.serverUrl()!
    const prev = this.account()
    vaultSet(this.deps.repo, 'token', s.token)
    const sameAccount = prev && prev.id === s.account.id && prev.server === url
    this.setAccount({
      id: s.account.id,
      email: s.account.email,
      server: url,
      identityId: s.account.identity?.id ?? null,
      deviceId: sameAccount ? prev.deviceId : null,
      lastSyncAt: sameAccount ? prev.lastSyncAt : null
    })
    if (!sameAccount) {
      this.forgetKeys()
      this.deps.repo.deleteSetting(CURSOR_KEY)
      vaultSet(this.deps.repo, 'spaces', null)
      vaultSet(this.deps.repo, 'links', null)
    }
    // If the matching key is already here (e.g. signing in again), continue right away
    const local = vaultGet(this.deps.repo, 'identity')
    if (local && s.account.identity) {
      const id = await importIdentity(local).catch(() => null)
      if (!id || (await identityId(id.signPublic)) !== s.account.identity.id) vaultSet(this.deps.repo, 'identity', null)
    }
    // Known device after a new sign-in: prove with the device key that the sign-in belongs to it
    if (sameAccount && prev.deviceId) await this.serial(() => this.rebindDevice())
    this.changed()
    if (this.phase() === 'ready') this.start()
  }

  // ---------- Setting up keys ----------

  async createKey(): Promise<{ words: string[] }> {
    if (this.phase() !== 'needs_setup') throw new Error(t('This account already has a key'))
    if (this.recovery) wipe(this.recovery.entropy)
    const r = await createRecovery()
    this.recovery = { entropy: r.entropy, words: r.words }
    return { words: r.words.split(' ') }
  }

  cancelKey(): void {
    if (this.recovery) wipe(this.recovery.entropy)
    this.recovery = null
  }

  /** Words for the recovery kit (only while setup is open) */
  recoveryWords(): string[] | null {
    return this.recovery ? this.recovery.words.split(' ') : null
  }

  async confirmKey(check: Record<number, string>): Promise<SyncStatus> {
    const r = this.recovery
    if (!r) throw new Error(t('Please create the key again'))
    const words = r.words.split(' ')
    const idx = Object.keys(check).map(Number)
    if (idx.length < 3 || idx.some((i) => !(i >= 0 && i < 24) || normalizeWords(check[i] ?? '') !== words[i])) throw new Error(t('The words don\'t match – please compare again'))
    return this.serial(async () => {
      try {
        const id = await deriveIdentity(r.entropy)
        // Storage only: create the storage and register this device – no server, no account
        if (this.storeMode()) {
          await this.store.create(id)
          this.changed()
          this.start()
          return this.status()
        }
        const pub = { id: await identityId(id.signPublic), boxPublic: b64(id.boxPublic), signPublic: b64(id.signPublic) }
        await this.api().req('PUT', '/v1/me/identity', pub).catch((x) => this.fail(x))
        this.storeIdentity(id, pub.id)
        // Private space: identifier and key derived from the personal key (the server only gets it sealed)
        await this.privateSpace()
        await this.registerDevice(id)
      } finally {
        // The recovery key is not left lying around anywhere – not even if a step fails
        wipe(r.entropy)
        this.recovery = null
      }
      this.changed()
      this.start()
      return this.status()
    })
  }

  async restore(words: string): Promise<SyncStatus> {
    if (this.phase() !== 'needs_key') throw new Error(t('This device doesn\'t need a key right now'))
    const entropy = recoveryToEntropy(words)
    return this.serial(async () => {
      const id = await deriveIdentity(entropy)
      wipe(entropy)
      if (this.storeMode()) {
        await this.store.restore(id)
        this.changed()
        this.start()
        return this.status()
      }
      const pid = await identityId(id.signPublic)
      const me = await this.api().req<Account>('GET', '/v1/me').catch((x) => this.fail(x))
      if (!me.identity || me.identity.id !== pid) throw new Error(t('These words don\'t belong to this account'))
      this.storeIdentity(id, pid)
      await this.registerDevice(id)
      this.changed()
      this.start()
      return this.status()
    })
  }

  private storeIdentity(id: Identity, pid: string): void {
    vaultSet(this.deps.repo, 'identity', exportIdentity(id))
    this.identity = id
    const a = this.account()
    if (a) this.setAccount({ ...a, identityId: pid })
  }

  private async loadIdentity(): Promise<Identity> {
    if (this.identity) return this.identity
    const raw = vaultGet(this.deps.repo, 'identity')
    if (!raw) throw new Error(t('There is no key on this device'))
    this.identity = await importIdentity(raw)
    return this.identity
  }

  private async rebindDevice(): Promise<void> {
    const raw = vaultGet(this.deps.repo, 'device')
    const a = this.account()
    const dev = raw ? (JSON.parse(raw) as { id: string; signSecret: string; certificate?: string }) : null
    if (dev?.certificate && a?.deviceId === dev.id) {
      const secret = unb64(dev.signSecret)
      const proof = await deviceBindProof(secret, vaultGet(this.deps.repo, 'token') ?? '')
      wipe(secret)
      try {
        await this.api().req('POST', '/v1/devices', { certificate: dev.certificate, proof })
        return
      } catch (e) {
        // Only sign in again if the server rejects the device; network or server errors: keep the device, retry later
        if (!(e instanceof SyncHttpError && [401, 403, 409].includes(e.status))) this.fail(e)
      }
    }
    // Device revoked or unknown: sign in as a new device as soon as the key is there
    vaultSet(this.deps.repo, 'device', null)
    if (a) this.setAccount({ ...a, deviceId: null })
    const local = vaultGet(this.deps.repo, 'identity')
    if (local) await this.registerDevice(await importIdentity(local))
  }

  private async registerDevice(id: Identity): Promise<void> {
    const dev = await createDeviceKeys()
    const cert = await certifyDevice(id, dev.signPublic, this.deps.deviceName)
    const proof = await deviceBindProof(dev.signSecret, vaultGet(this.deps.repo, 'token') ?? '')
    const d = await this.api().req<DeviceWire>('POST', '/v1/devices', { certificate: JSON.stringify(cert), proof }).catch((x) => this.fail(x))
    vaultSet(this.deps.repo, 'device', JSON.stringify({ id: d.id, signPublic: b64(dev.signPublic), signSecret: b64(dev.signSecret), certificate: JSON.stringify(cert) }))
    wipe(dev.signSecret)
    const a = this.account()
    if (a) this.setAccount({ ...a, deviceId: d.id })
  }

  // ---------- Pairing ----------

  async pairStart(): Promise<{ text: string }> {
    if (this.phase() !== 'needs_key') throw new Error(t('This device is already set up'))
    if (this.storeMode()) return { text: await this.store.pairStart() }
    const p = await startPairing(this.serverUrl()!)
    await this.api().req('POST', '/v1/pairing', { pairingId: p.offer.pairingId }).catch((x) => this.fail(x))
    this.pairCancel()
    this.pairing = { secret: p.secret, offer: p.offer, code: null, confirmed: false }
    return { text: p.text }
  }

  /** New device: the human has compared the code on both devices */
  pairConfirm(): boolean {
    if (this.storeMode()) return this.store.pairConfirm()
    if (!this.pairing?.code) throw new Error(t('No code to compare yet'))
    this.pairing.confirmed = true
    return true
  }

  pairCancel(): void {
    if (this.pairing) wipe(this.pairing.secret.secretKey, this.pairing.secret.nonce)
    this.pairing = null
    this.store.pairCancel()
  }

  /** New device: first wait for the old device's random number and reveal own (→ code), then the response */
  async pairPoll(): Promise<{ done: boolean; code: string | null }> {
    if (this.storeMode()) {
      const r = await this.serial(() => this.store.pairPoll())
      if (r.done) {
        this.changed()
        this.start()
      }
      return r
    }
    const p = this.pairing
    if (!p) return { done: false, code: null }
    const notYet = (e: unknown): boolean => e instanceof SyncHttpError && e.status === 404
    if (!p.code) {
      let ch: PairingNonce
      try {
        ch = await this.api().req<PairingNonce>('GET', `/v1/pairing/${p.offer.pairingId}/challenge`)
      } catch (e) {
        if (notYet(e)) return { done: false, code: null }
        this.fail(e)
      }
      await this.api()
        .req('PUT', `/v1/pairing/${p.offer.pairingId}/reveal`, { nonce: b64(p.secret.nonce) })
        .catch((e) => (e instanceof SyncHttpError && e.status === 409 ? undefined : this.fail(e)))
      p.code = await pairingCode(p.offer, b64(p.secret.nonce), ch.nonce)
      return { done: false, code: p.code }
    }
    // Here too the human confirms the code before a response is accepted (otherwise a server could slip in its own)
    if (!p.confirmed) return { done: false, code: p.code }
    let ans: PairingAnswer
    try {
      ans = await this.api().req<PairingAnswer>('GET', `/v1/pairing/${p.offer.pairingId}/answer`)
    } catch (e) {
      if (notYet(e)) return { done: false, code: p.code }
      this.fail(e)
    }
    const payload = await openPairing(p.secret, ans.sealed).catch(() => this.fail(new Error(t('The other device\'s answer could not be opened'))))
    this.pairCancel()
    const id = await importIdentity(payload.identity).catch(() => this.fail(new Error(t('The key from the other device is damaged'))))
    const pid = await identityId(id.signPublic)
    const a = this.account()
    if (a && (a.id !== payload.account.id || (a.identityId && a.identityId !== pid))) throw new Error(t('The other device belongs to a different account'))
    vaultSet(this.deps.repo, 'token', payload.token)
    this.setAccount({ id: payload.account.id, email: payload.account.email, server: this.serverUrl()!, identityId: pid, deviceId: null, lastSyncAt: null })
    this.storeIdentity(id, pid)
    await this.serial(() => this.registerDevice(id))
    this.changed()
    this.start()
    return { done: true, code: null }
  }

  /** Old device: send random number, then wait for the reveal; code only afterwards (null = not yet) */
  async pairInspect(text: string): Promise<{ code: string | null; server: string }> {
    if (this.phase() !== 'ready') throw new Error(t('This device isn\'t set up yet'))
    if (this.storeMode()) return this.store.pairInspect(text)
    const o = decodeOffer(text)
    if (o.server !== this.serverUrl()) throw new Error(t('The other device uses a different server'))
    let ins = this.inspecting
    if (!ins || ins.offer.pairingId !== o.pairingId || ins.offer.commit !== o.commit) {
      const nonce = await pairingNonce()
      await this.api()
        .req('PUT', `/v1/pairing/${o.pairingId}/challenge`, { nonce })
        .catch((e) => this.fail(e instanceof SyncHttpError && e.status === 409 ? new Error(t('This pairing has already been started – please start again on the new device')) : e))
      ins = this.inspecting = { offer: o, nonce, code: null }
    }
    if (ins.code) return { code: ins.code, server: o.server }
    let rev: PairingNonce
    try {
      rev = await this.api().req<PairingNonce>('GET', `/v1/pairing/${o.pairingId}/reveal`)
    } catch (e) {
      if (e instanceof SyncHttpError && e.status === 404) return { code: null, server: o.server }
      this.fail(e)
    }
    if (!(await verifyReveal(o, rev.nonce))) {
      this.inspecting = null
      throw new Error(t('The pairing was modified on the way – please don\'t approve it and start again on the new device'))
    }
    ins.code = await pairingCode(o, rev.nonce, ins.nonce)
    return { code: ins.code, server: o.server }
  }

  async pairApprove(text: string): Promise<boolean> {
    if (this.phase() !== 'ready') throw new Error(t('This device isn\'t set up yet'))
    if (this.storeMode()) return this.store.pairApprove(text)
    const o = decodeOffer(text)
    if (o.server !== this.serverUrl()) throw new Error(t('The other device uses a different server'))
    const ins = this.inspecting
    if (!ins || ins.offer.pairingId !== o.pairingId || ins.offer.commit !== o.commit || !ins.code) throw new Error(t('Compare the codes on both devices first'))
    this.inspecting = null
    const id = await this.loadIdentity()
    const s = await this.api().req<AuthSession>('POST', '/v1/auth/session', {}).catch((x) => this.fail(x))
    const sealed = await sealPairing(o, { identity: exportIdentity(id), token: s.token, account: { id: s.account.id, email: s.account.email } })
    await this.api().req('PUT', `/v1/pairing/${o.pairingId}/answer`, { sealed }).catch((x) => this.fail(x))
    return true
  }

  // ---------- Devices ----------

  async devices(): Promise<SyncDevice[]> {
    if (this.storeMode()) return this.store.devices().catch((x) => this.fail(x))
    const list = await this.api().req<DeviceWire[]>('GET', '/v1/devices').catch((x) => this.fail(x))
    const own = this.account()?.deviceId
    return list.map((d) => ({ id: d.id, name: d.name, createdAt: d.createdAt, lastSeenAt: d.lastSeenAt, current: d.id === own }))
  }

  async removeDevice(id: string): Promise<boolean> {
    if (this.storeMode()) {
      await this.store.removeDevice(id).catch((x) => this.fail(x))
      this.changed()
      return true
    }
    if (id === this.account()?.deviceId) throw new Error(t('Sign this device out with “Sign out”'))
    await this.api().req('DELETE', `/v1/devices/${encodeURIComponent(id)}`).catch((x) => this.fail(x))
    this.changed()
    return true
  }

  async signOut(): Promise<SyncStatus> {
    // Storage only: only this device disconnects; the storage and the other devices stay unchanged
    if (this.storeMode()) {
      this.disconnect()
      this.changed()
      return this.status()
    }
    const own = this.account()?.deviceId
    if (own && this.phase() === 'ready') await this.api().req('DELETE', `/v1/devices/${encodeURIComponent(own)}`).catch(() => undefined)
    await this.endSession()
    this.disconnect()
    this.changed()
    return this.status()
  }

  /** End the sign-in on the server (a few seconds at most; offline it stays there until it expires) */
  private async endSession(): Promise<void> {
    if (!vaultGet(this.deps.repo, 'token')) return
    await Promise.race([this.api().req('DELETE', '/v1/auth/session').catch(() => undefined), new Promise((r) => setTimeout(r, 4000))])
  }

  /** Disconnect this device's connection and secrets; projects, threads and messages stay complete */
  private disconnect(): void {
    this.stop()
    for (const k of ['token', 'identity', 'device', 'spaces', 'links'] as const) vaultSet(this.deps.repo, k, null)
    this.setAccount(null)
    this.deps.repo.deleteSetting(CURSOR_KEY)
    this.deps.repo.db.prepare('DELETE FROM sync_objects').run()
    this.deps.repo.db.prepare('DELETE FROM sync_pushed').run()
    this.collab.forget()
    this.store.forget()
    this.pending = null
    this.oidc = null
    // The block of a cloud account scheduled for deletion does not apply to the next storage location (e.g. "Storage only")
    this.deletionPendingAt = null
    this.deps.repo.deleteSetting(PENDING_COMMENTS_KEY)
    this.deps.repo.deleteSetting(PENDING_UNKNOWN_KEY)
    this.cancelKey()
    this.pairCancel()
    this.forgetKeys()
  }

  private forgetKeys(): void {
    if (this.identity) wipe(this.identity.boxSecret, this.identity.signSecret)
    this.identity = null
    if (this.spaceCache) wipe(this.spaceCache.key)
    this.spaceCache = null
    for (const k of this.spaceKeys.values()) wipe(k)
    this.spaceKeys.clear()
    this.spaceStates.clear()
    for (const m of this.keys.values()) for (const k of m.values()) wipe(k)
    this.keys.clear()
    this.keyMisses.clear()
  }

  // ---------- Spaces and objects ----------

  private async privateSpace(): Promise<{ id: string; key: Uint8Array }> {
    if (this.spaceCache) return this.spaceCache
    const id = await this.loadIdentity()
    const own = await privateSpaceOf(id)
    // Storage only: no server, the space is purely derived
    if (this.storeMode()) return (this.spaceCache = own)
    // What the server delivers as key does not count: only whether the derived space has already been created there
    const spaces = await this.refreshSpaces()
    if (!spaces.some((x) => x.id === own.id && x.kind === 'private')) {
      await this.api().req('POST', '/v1/spaces', { id: own.id, kind: 'private', sealedKey: await sealForPerson(id.boxPublic, own.key) }).catch((x) => this.fail(x))
      this.spaceStates.set(own.id, { id: own.id, kind: 'private', role: 'owner', sealedKey: '', keyVersion: 1, createdAt: new Date().toISOString() })
    }
    this.spaceCache = own
    return own
  }

  /** Refetch spaces (role, version, grant); public for sharing and organizations */
  async refreshSpaces(): Promise<SpaceView[]> {
    const list = await this.api().req<SpaceView[]>('GET', '/v1/spaces')
    this.spaceStates.clear()
    for (const sp of list) this.spaceStates.set(sp.id, sp)
    return list
  }

  space(spaceId: string): SpaceView | null {
    return this.spaceStates.get(spaceId) ?? null
  }

  spaceList(): SpaceView[] {
    return [...this.spaceStates.values()]
  }

  async privateSpaceId(): Promise<string> {
    return (await this.privateSpace()).id
  }

  /** Confirmed security codes (account → person) */
  verified(): VerifiedMap {
    return this.deps.repo.getSetting<VerifiedMap>(VERIFIED_KEY, {})
  }

  /** Pinned issuers of grants of a space (signPublic) – people whose keys this device has accepted there */
  grantPins(spaceId: string): string[] {
    return this.deps.repo.getSetting<Record<string, string[]>>(GRANT_PINS_KEY, {})[spaceId] ?? []
  }

  /** Is the space key of this version already here (cache or vault)? */
  hasSpaceKey(spaceId: string, version: number): boolean {
    return this.spaceKeys.has(`${spaceId}:${version}`) || this.storedSpaceKey(spaceId, version) !== null
  }

  /** Remember a verified space key (created ourselves, rotated or accepted via a valid grant) */
  rememberSpaceKey(spaceId: string, version: number, key: Uint8Array): void {
    this.spaceKeys.set(`${spaceId}:${version}`, key)
    const raw = vaultGet(this.deps.repo, 'spaces')
    const all = (raw ? JSON.parse(raw) : {}) as Record<string, Record<string, string>>
    all[spaceId] = { ...(all[spaceId] ?? {}), [String(version)]: b64(key) }
    vaultSet(this.deps.repo, 'spaces', JSON.stringify(all))
  }

  private storedSpaceKey(spaceId: string, version: number): Uint8Array | null {
    const raw = vaultGet(this.deps.repo, 'spaces')
    if (!raw) return null
    try {
      const k = (JSON.parse(raw) as Record<string, Record<string, string>>)[spaceId]?.[String(version)]
      return k ? unb64(k) : null
    } catch {
      return null
    }
  }

  /**
   * Space key: the private one is derived; foreign ones only with a verified, signed grant (keyring.acceptGrant)
   * or if this device created it itself or has verified it before. version missing = current.
   */
  async spaceKey(spaceId: string, version?: number): Promise<Uint8Array> {
    const p = await this.privateSpace()
    if (p.id === spaceId) return p.key
    // Storage only knows only its own private space (there is no sharing there)
    if (this.storeMode()) throw new Error(t('Unknown space'))
    let st = this.spaceStates.get(spaceId)
    if (!st) st = (await this.refreshSpaces()).find((x) => x.id === spaceId)
    const v = version ?? st?.keyVersion
    if (v === undefined) throw new Error(t('Unknown space'))
    const hit = this.spaceKeys.get(`${spaceId}:${v}`) ?? this.storedSpaceKey(spaceId, v)
    if (hit) {
      this.spaceKeys.set(`${spaceId}:${v}`, hit)
      return hit
    }
    if (!st || v !== st.keyVersion || !st.grant) throw new Error(t('There is no key for this space here'))
    const me = await this.loadIdentity()
    const a = this.account()!
    const verified = new Map(Object.values(this.verified()).map((x) => [x.identity, x.signPublic]))
    const pins = this.deps.repo.getSetting<Record<string, string[]>>(GRANT_PINS_KEY, {})
    const pinned = pins[spaceId] ? new Set(pins[spaceId]) : null
    const key = await acceptGrant(me, a.id, st, st.grant, { self: a.identityId ?? '', verified, pinned })
    if (!key) {
      throw new Error(
        pinned
          ? t('New key from a person who isn\'t confirmed here – compare their safety code first')
          : t('The access grant for this space is not validly signed')
      )
    }
    // Pin the issuer: future key changes only from them or confirmed people
    if (!pinned?.has(st.grant.grantedBySign)) this.deps.repo.setSetting(GRANT_PINS_KEY, { ...pins, [spaceId]: [...(pins[spaceId] ?? []), st.grant.grantedBySign] })
    this.rememberSpaceKey(spaceId, v, key)
    return key
  }

  private keyMap(objectId: string): Map<number, Uint8Array> {
    let m = this.keys.get(objectId)
    if (!m) this.keys.set(objectId, (m = new Map()))
    return m
  }

  /** Remember an object's content key for a version (including carried-along predecessors) */
  setContentKey(objectId: string, version: number, key: Uint8Array, prev: Record<number, Uint8Array> = {}): void {
    // Own copies: dropContentKeys wipes what lies here – never a field the caller still uses
    const m = this.keyMap(objectId)
    m.get(version)?.fill(0)
    m.set(version, key.slice())
    for (const [v, k] of Object.entries(prev)) if (!m.has(Number(v))) m.set(Number(v), k.slice())
  }

  /** Resend everything (after a fresh content key): messages, threads, project and the whole state of the docs/designs */
  resendAll(objectId: string): void {
    this.deps.repo.db.prepare('DELETE FROM sync_pushed WHERE object_id = ?').run(objectId)
    this.collab.reseed(objectId)
  }

  /** Discard object keys (refetch after moving or key change) */
  dropContentKeys(objectId: string): void {
    for (const k of this.keys.get(objectId)?.values() ?? []) wipe(k)
    this.keys.delete(objectId)
    for (const m of [...this.keyMisses]) if (m.startsWith(objectId + ':')) this.keyMisses.delete(m)
  }

  /** Current version of a space (private without versions: 1) */
  spaceVersion(spaceId: string): number {
    return this.spaceStates.get(spaceId)?.keyVersion ?? 1
  }

  /** All known content keys of an object; fetches missing ones (current envelope, then /keys) */
  async contentKeys(row: ObjectRow, want?: number): Promise<Map<number, Uint8Array>> {
    const m = this.keyMap(row.object_id)
    const cur = this.spaceVersion(row.space_id)
    if (!m.has(cur)) {
      try {
        const b = await unwrapContentKey(await this.spaceKey(row.space_id), row.object_id, row.wrapped_key)
        this.setContentKey(row.object_id, cur, b.key, b.prev)
      } catch {
        /* envelope does not (or no longer) match the current version: via /keys */
      }
    }
    const miss = `${row.object_id}:${want ?? cur}:${cur}`
    if (((want !== undefined && !m.has(want)) || !m.has(cur)) && !this.keyMisses.has(miss) && !this.storeMode()) {
      // Ask at most once per object and version (otherwise one request per unreadable entry)
      this.keyMisses.add(miss)
      const list = await this.api()
        .req<ObjectKeyWire[]>('GET', `/v1/objects/${encodeURIComponent(row.object_id)}/keys`)
        .catch(() => [] as ObjectKeyWire[])
      for (const kw of list.sort((x, y) => y.keyVersion - x.keyVersion)) {
        if (m.has(kw.keyVersion)) continue
        try {
          const b = await unwrapContentKey(await this.spaceKey(row.space_id, kw.keyVersion), row.object_id, kw.wrappedKey)
          this.setContentKey(row.object_id, kw.keyVersion, b.key, b.prev)
          if (kw.keyVersion === cur && kw.wrappedKey !== row.wrapped_key) {
            this.deps.repo.db.prepare('UPDATE sync_objects SET wrapped_key = ? WHERE object_id = ?').run(kw.wrappedKey, row.object_id)
            row.wrapped_key = kw.wrappedKey
          }
        } catch {
          /* older version without space key: may be contained as a predecessor in the newer one */
        }
      }
    }
    if (!m.size) throw new Error(t('No content key for this object'))
    return m
  }

  /** Current content key including version (for writing) */
  async currentContentKey(row: ObjectRow): Promise<{ key: Uint8Array; version: number }> {
    const version = this.spaceVersion(row.space_id)
    const k = (await this.contentKeys(row, version)).get(version)
    if (!k) throw new Error(t('The current content key is missing'))
    return { key: k, version }
  }

  objectRow(projectId: string): ObjectRow | null {
    return (this.deps.repo.db.prepare("SELECT * FROM sync_objects WHERE local_kind = 'project' AND local_id = ?").get(projectId) as ObjectRow | undefined) ?? null
  }

  objectRowsIn(spaceId: string): ObjectRow[] {
    return this.deps.repo.db.prepare('SELECT * FROM sync_objects WHERE space_id = ?').all(spaceId) as ObjectRow[]
  }

  /** Object has moved into another space or has a new envelope */
  moveObjectRow(objectId: string, spaceId: string, wrappedKey: string): void {
    this.deps.repo.db.prepare('UPDATE sync_objects SET space_id = ?, wrapped_key = ?, active = 1 WHERE object_id = ?').run(spaceId, wrappedKey, objectId)
  }

  /** Since when this project is no longer shared (account removed from the space); null = not affected */
  lostAccess(projectId: string): string | null {
    return this.deps.repo.getSetting<Record<string, string>>(LOST_KEY, {})[projectId] ?? null
  }

  private setLost(projectId: string, at: string | null): void {
    const all = { ...this.deps.repo.getSetting<Record<string, string>>(LOST_KEY, {}) }
    if (at) all[projectId] = at
    else delete all[projectId]
    this.deps.repo.setSetting(LOST_KEY, all)
  }

  /** Shared space no longer reachable: the project stays local, is no longer synced and is marked */
  private markLost(o: Pick<ObjectRow, 'object_id' | 'local_kind' | 'local_id'>): void {
    this.deps.repo.db.prepare('UPDATE sync_objects SET active = 0 WHERE object_id = ?').run(o.object_id)
    this.dropContentKeys(o.object_id)
    if (o.local_kind === 'project' && !this.lostAccess(o.local_id)) this.setLost(o.local_id, new Date().toISOString())
  }

  /**
   * "Keep as own project": remove the mark and dissolve the mapping to the old space. Afterwards it is an
   * ordinary local project (syncing again creates it anew in the own space).
   */
  async keepLocal(projectId: string): Promise<boolean> {
    if (!this.lostAccess(projectId)) return false
    await this.serial(async () => {
      const row = this.objectRow(projectId)
      if (row && !row.active) this.forgetObject(row.object_id)
      this.setLost(projectId, null)
    })
    this.changed()
    return true
  }

  /** Dissolve the mapping (leaving): the project stays local as a copy, is no longer synced */
  forgetObject(objectId: string): void {
    this.deps.repo.db.prepare('DELETE FROM sync_objects WHERE object_id = ?').run(objectId)
    this.deps.repo.db.prepare('DELETE FROM sync_pushed WHERE object_id = ?').run(objectId)
    this.collab.forget(objectId)
    this.dropContentKeys(objectId)
  }

  /** For sharing/organizations: signed-in account with personal key */
  async me(): Promise<{ account: string; email: string; identityId: string; identity: Identity }> {
    if (this.phase() !== 'ready') throw new Error(t('Set up storage and key first'))
    const a = this.account()!
    return { account: a.id, email: a.email, identityId: a.identityId ?? '', identity: await this.loadIdentity() }
  }

  /** HTTP access for the services (only if set up) */
  http(): SyncClient {
    if (this.phase() !== 'ready') throw new Error(t('Set up storage and key first'))
    return this.api()
  }

  /** Run sequentially with the sync */
  run<T>(job: () => Promise<T>): Promise<T> {
    return this.serial(job)
  }

  /** Live notifications about spaces, organizations and subscription */
  onLive(fn: (m: LiveShareMessage) => void): void {
    this.liveListeners.push(fn)
  }

  /** Room messages of the live channel (and hello/room.reset for reconnecting or abort) */
  onLiveRoom(fn: (m: Record<string, unknown>) => void): void {
    this.roomListeners.push(fn)
  }

  /** Can the live channel do that right now (open and reported by the server)? */
  liveHas(feature: string): boolean {
    return !!this.socket && this.socket.readyState === 1 && this.liveFeatures.includes(feature)
  }

  /** Message via the live channel; false = not connected */
  liveSend(m: object): boolean {
    const ws = this.socket
    if (!ws || ws.readyState !== 1) return false
    ws.send(JSON.stringify(m))
    return true
  }

  /** Object and current content key of a synced project (null: not synced) */
  async roomContext(projectId: string): Promise<{ objectId: string; key: Uint8Array; version: number } | null> {
    const row = this.objectRow(projectId)
    if (!row?.active) return null
    const { key, version } = await this.currentContentKey(row)
    return { objectId: row.object_id, key, version }
  }

  /** Content key of a specific version (receiving) */
  async roomKey(objectId: string, version: number): Promise<Uint8Array | null> {
    const row = this.deps.repo.db.prepare('SELECT * FROM sync_objects WHERE object_id = ?').get(objectId) as ObjectRow | undefined
    if (!row) return null
    return (await this.contentKeys(row, version).catch(() => new Map<number, Uint8Array>())).get(version) ?? null
  }

  /** An account's level on a page: role in the space, lowered by restrictions on the artifact (view/interact/admin) */
  async roomLevelOf(objectId: string, account: string, designDoc: DocKey): Promise<'view' | 'interact' | 'admin'> {
    const row = this.deps.repo.db.prepare('SELECT * FROM sync_objects WHERE object_id = ?').get(objectId) as ObjectRow | undefined
    if (!row) return 'view'
    const role = (await this.memberDir(row.space_id).catch(() => new Map<string, { role: string }>())).get(account)?.role
    // private space: own devices only
    if (!role) return account === this.account()?.id ? 'admin' : 'view'
    if (role === 'owner' || role === 'admin') return 'admin'
    if (role !== 'editor') return 'view'
    const tag = await this.tagFor(objectId, designDoc)
    const restricted = (this.rights.get(objectId) ?? []).some((r) => r.tag === tag && (r.account === account || r.account === ARTIFACT_ALL))
    return restricted ? 'view' : 'interact'
  }

  /** After every successful sync (e.g. key changes, grants to waiting members) */
  onSynced(fn: () => Promise<void>): void {
    this.syncListeners.push(fn)
  }

  /** Switch a project on for syncing, if not done yet, and return its mapping */
  async ensureObject(projectId: string): Promise<ObjectRow> {
    const row = this.objectRow(projectId)
    if (!row || !row.active) await this.setProject(projectId, true)
    const r = this.objectRow(projectId)
    if (!r) throw new Error(t('Project couldn\'t be synced'))
    return r
  }

  async setProject(projectId: string, on: boolean): Promise<SyncStatus> {
    if (this.phase() !== 'ready') throw new Error(t('Set up the storage location first'))
    const db = this.deps.repo.db
    const row = db.prepare("SELECT * FROM sync_objects WHERE local_kind = 'project' AND local_id = ?").get(projectId) as ObjectRow | undefined
    if (!on) {
      // Off: this device no longer syncs; nothing is deleted, neither here nor on other devices
      if (row) db.prepare('UPDATE sync_objects SET active = 0 WHERE object_id = ?').run(row.object_id)
      this.changed()
      return this.status()
    }
    let reactivated = false
    if (row) {
      reactivated = !row.active
      db.prepare('UPDATE sync_objects SET active = 1 WHERE object_id = ?').run(row.object_id)
    } else {
      const p = db.prepare('SELECT name FROM projects WHERE id = ?').get(projectId) as { name: string } | undefined
      if (!p) throw new Error(t('Project not found'))
      await this.serial(async () => {
        // Double click: the second call finds the row of the first
        if (db.prepare("SELECT 1 FROM sync_objects WHERE local_kind = 'project' AND local_id = ?").get(projectId)) return
        const space = await this.privateSpace()
        const objectId = 'obj_' + b64(randomBytes(12))
        const key = await newKey()
        const wrappedKey = await seal(space.key, key, `${objectId}/key`)
        const meta = await sealJson(key, { kind: 'project', localId: projectId, name: p.name } satisfies ObjectMeta, `${objectId}/meta`)
        // Storage only: announced with the next own segment
        if (!this.storeMode()) await this.api().req('POST', `/v1/spaces/${space.id}/objects`, { id: objectId, kind: 'project', wrappedKey, meta }).catch((x) => this.fail(x))
        this.setContentKey(objectId, this.spaceVersion(space.id), key)
        db.prepare("INSERT INTO sync_objects (object_id, space_id, local_kind, local_id, wrapped_key, active, created_at) VALUES (?, ?, 'project', ?, ?, 1, ?)").run(
          objectId, space.id, projectId, wrappedKey, new Date().toISOString()
        )
        // Wrapper of an individually shared piece: from now on never silently dissolve (pieces.ts releaseStale), even if the
        // sync object goes missing later (signing out, server change)
        db.prepare('UPDATE share_pieces SET local = 0 WHERE project_id = ?').run(projectId)
      })
    }
    this.changed()
    // Switched on again: what came in the meantime was skipped – load the history before docs and
    // designs are created anew (otherwise a second, independent Yjs state would arise)
    if (reactivated && row) {
      if (this.storeMode()) this.store.rereadAll()
      else {
        const own = this.account()?.deviceId ?? null
        await this.serial(() => this.backfillObject(row.object_id, own)).catch(() => undefined)
      }
    }
    await this.syncNow().catch(() => undefined)
    return this.status()
  }

  // ---------- Sync ----------

  async syncNow(): Promise<SyncStatus> {
    if (this.phase() !== 'ready') return this.status()
    await this.serial(async () => {
      try {
        if (this.storeMode()) {
          await this.store.sync()
          await this.downloadFiles()
          this.error = null
          this.online = true
          return
        }
        // Spaces (roles, key versions) fresh; whoever's space is no longer reachable is no longer synced
        await this.refreshSpaces()
        this.members.clear()
        const priv = await this.privateSpace()
        this.deactivateLost(priv.id)
        await this.refreshRights(priv.id)
        // Fetch first, then send: a change from the other device arrives before the own (older) version overtakes it
        await this.pull()
        await this.push()
        // Fetch attachments of received messages; errors there do not disturb the rest of the sync (the next pass retries)
        await this.downloadFiles()
        this.error = null
        this.online = true
        const a = this.account()
        if (a) this.setAccount({ ...a, lastSyncAt: new Date().toISOString() })
        // Live channel was rejected (e.g. new sign-in): reconnect
        if (this.liveRejected && !this.stopped) {
          this.liveRejected = false
          this.connectLive()
        }
        // Deletion was cancelled: reopen the live channel
        if (this.deletionPendingAt !== null) {
          this.deletionPendingAt = null
          if (!this.stopped) this.connectLive()
        }
      } catch (e) {
        this.online = false
        if (e instanceof SyncHttpError && e.code === 'deletion_pending') this.markDeletionPending()
        // Only show messages from the server; raw texts from crypto or the database go into the log
        if (isNoSpace(e)) {
          // Disk full (database, attachments, storage folder): nothing is half taken over, the next sync continues
          console.warn('[sync] No space:', e instanceof Error ? e.message : e)
          this.error = noSpaceMessage()
        } else if (e instanceof SyncHttpError) this.error = e.status === 401 ? t('Sign-in expired – please sign in again{hint}', { hint: clockHint(this.clockSkew()) }) : e.message
        else if (this.storeMode()) {
          console.warn('[sync] Sync via storage failed:', e instanceof Error ? e.message : e)
          // Show the storage's own plain-text messages (credentials, bucket, permissions, clock), otherwise the general case
          this.error =
            e instanceof Error && (/Zugriff|Bucket|Zugangsdaten|Ordner|Uhr/.test(e.message) || /\b(access|bucket|credentials|folder|clock)\b/i.test(e.message))
              ? t('Sync failed – {reason}', { reason: e.message })
              : t('Sync failed – the storage is not reachable right now')
        } else {
          console.warn('[sync] Sync failed:', e instanceof Error ? e.message : e)
          this.error = t('Sync failed – the server is not reachable or the data doesn\'t match')
        }
      }
    })
    // Move: switch on brought-along projects at the new location
    if (!this.error) await this.adoptMigration()
    // Maintenance for sharing/organizations (key changes, grants) – errors there do not disturb the sync
    if (!this.error && !this.storeMode()) {
      for (const fn of this.syncListeners) {
        await fn().catch((e) => console.warn('[sync] Wartung fehlgeschlagen:', e instanceof Error ? e.message : e))
      }
    }
    this.changed()
    return this.status()
  }

  /** Spaces in which this account is no longer a member: projects stay local but are no longer synced */
  private deactivateLost(privateId: string): void {
    const rows = this.deps.repo.db.prepare('SELECT object_id, space_id, local_kind, local_id FROM sync_objects WHERE active = 1').all() as ObjectRow[]
    for (const r of rows) {
      if (r.space_id === privateId || this.spaceStates.has(r.space_id)) continue
      this.markLost(r)
    }
  }

  /** 404 when syncing a shared object: if the space is really gone (spaces freshly fetched), it counts as removed */
  private async lostDuringSync(o: ObjectRow, e: unknown): Promise<boolean> {
    if (!(e instanceof SyncHttpError) || e.status !== 404) return false
    await this.refreshSpaces()
    if (this.spaceStates.has(o.space_id)) return false
    this.markLost(o)
    return true
  }

  private async downloadFiles(): Promise<void> {
    const rows = this.deps.repo.db.prepare("SELECT local_id FROM sync_objects WHERE active = 1 AND local_kind = 'project'").all() as { local_id: string }[]
    for (const r of rows) {
      await this.files.downloadFor(r.local_id).catch((e) => {
        if ((e instanceof SyncHttpError && e.status === 401) || isNoSpace(e)) throw e
        console.warn('[sync] Attachments not fetched:', e instanceof Error ? e.message : e)
      })
      await this.designAssets.download(r.local_id).catch((e) => {
        if ((e instanceof SyncHttpError && e.status === 401) || isNoSpace(e)) throw e
        console.warn('[sync] Design files not fetched:', e instanceof Error ? e.message : e)
      })
    }
  }

  /** Entry ID hashed keyed with the content key: the server cannot confirm any guess about contents */
  private async entryId(r: AnyRecord, key: Uint8Array, objectId?: string): Promise<string> {
    const s = await sodium()
    const hash = b64(s.crypto_generichash(16, recordKey(r), key))
    // Comments: own ID with the tag of their doc/design (the server enforces "Comment only"/"Read only" on it)
    if (isCommentType(r.t)) {
      if (!objectId) throw new Error('Comment without object')
      return commentEntryId(await this.tagFor(objectId, (r as CommentSyncRecord).v.doc), hash)
    }
    return hash
  }

  /** Records of a project including comments on synced docs/designs (sending, also "Storage only") */
  collectRecords(projectId: string, shared: boolean): AnyRecord[] {
    const docs = new Set(listLocal(this.deps.repo, this.deps.dataDir, projectId).map((l) => l.key))
    return [...collectProject(this.deps.repo, projectId, shared), ...collectComments(this.deps.repo, projectId, docs)]
  }

  private async push(): Promise<void> {
    const db = this.deps.repo.db
    const rows = db.prepare("SELECT * FROM sync_objects WHERE active = 1 AND local_kind = 'project'").all() as ObjectRow[]
    const a = this.account()
    const priv = (await this.privateSpace()).id
    // Sign author info (identity key); only needed if there are shared projects
    let signer: AuthorSigner | undefined
    let cSigner: ReturnType<typeof commentSigner> | undefined
    if (a && rows.some((o) => o.space_id !== priv)) {
      const id = await this.loadIdentity()
      signer = authorSigner(await sodium(), a.id, id.signSecret, id.signPublic)
      cSigner = commentSigner(await sodium(), a.id, a.email, id.signSecret)
    }
    for (const o of rows) {
      const sp = this.spaceStates.get(o.space_id)
      // viewer only reads: no send attempts; commenter/guest only send comments (the server accepts nothing else)
      const full = o.space_id === priv || canWrite(sp?.role)
      if (!full && sp?.role !== 'commenter' && sp?.role !== 'guest') continue
      // Comments in shared spaces: stamp and sign the author (status/deletion: whoever set it)
      if (o.space_id !== priv && cSigner) stampComments(this.deps.repo, o.local_id, cSigner)
      // Store of live pages: sign own entries before they go into the Yjs document (only whoever may write)
      if (o.space_id !== priv && a && full) {
        const id = await this.loadIdentity()
        stampStoreRecords(await sodium(), this.deps.repo, o.local_id, a.id, id.signSecret)
      }
      if (!full) {
        await this.pushComments(o)
        continue
      }
      // Shared spaces: every message carries its author (other people do not see it as their own)
      if (o.space_id !== priv && a) {
        // Only own, never synced messages: what came from others is already in sync_pushed
        const seen = new Set((db.prepare("SELECT record_id FROM sync_pushed WHERE object_id = ? AND record_id LIKE 'message:%'").all(o.object_id) as { record_id: string }[]).map((r) => r.record_id.slice(8)))
        stampAuthors(this.deps.repo, o.local_id, { account: a.id, email: a.email }, (id) => !seen.has(id), signer)
      }
      // Upload attached files first: only afterwards does the message carry the references (meta.files) and go out with them
      await this.files.uploadFor(o.object_id, o.local_id).catch((e) => {
        if (e instanceof SyncHttpError && e.status === 401) throw e
        console.warn('[sync] Attachments not uploaded:', e instanceof Error ? e.message : e)
      })
      const known = new Map(
        (db.prepare('SELECT record_id, hash, at FROM sync_pushed WHERE object_id = ?').all(o.object_id) as { record_id: string; hash: string; at: string }[]).map((r) => [r.record_id, r])
      )
      // Only what the server does not have in this version yet (new, changed, fully streamed, renamed)
      const locked = this.lockedDocs(o.local_id)
      const records = this.collectRecords(o.local_id, o.space_id !== priv)
        .filter((r) => known.get(recordId(r))?.hash !== recordHash(r))
        // "Read only" on an artifact: the server would not accept comments on it (the whole batch would get a 403)
        .filter((r) => !isCommentType(r.t) || locked.get((r as CommentSyncRecord).v.doc) !== 'viewer')
      // Timestamp of this version: with competing changes the last uploaded one wins everywhere; never before the
      // version already known here (clock runs slow: the own change must not be discarded as older)
      const now = this.now()
      for (const r of records) r.at = stampAfter(now, known.get(recordId(r))?.at)
      const pkey = `up:${o.object_id}`
      this.progress.begin(pkey, o.local_id, 'up', records.length)
      try {
        for (let i = 0; i < records.length; i += PUSH_CHUNK) {
          const part = records.slice(i, i + PUSH_CHUNK)
          await this.appendLog(o, part)
          for (const r of part) this.markKnown(o.object_id, r)
          this.progress.step(pkey, part.length)
        }
        // Capture and upload design files: only afterwards does the Yjs content know their references (if another device fetches
        // earlier, it waits for completion on the server)
        await this.designAssets
          .prepare(o.local_id)
          .then(() => this.designAssets.upload(o.object_id, o.local_id))
          .catch((e) => {
            if (e instanceof SyncHttpError && e.status === 401) throw e
            console.warn('[sync] Design files not uploaded:', e instanceof Error ? e.message : e)
          })
        // Docs and designs: new local changes as Yjs updates, then compact if needed
        this.collab.ingestProject(o.object_id, o.local_id, false, this.lockedDocs(o.local_id))
        await this.pushCrdt(o, a?.email ?? null, pkey)
        await this.compactCrdt(o)
      } catch (e) {
        // Removed since the spaces were fetched: no longer sync this project, continue with the others
        if (o.space_id !== priv && (await this.lostDuringSync(o, e))) continue
        throw e
      } finally {
        this.progress.end(pkey)
      }
    }
  }

  /** Only send comments (role commenter/guest in the space) */
  private async pushComments(o: ObjectRow): Promise<void> {
    const db = this.deps.repo.db
    const known = new Map((db.prepare("SELECT record_id, hash, at FROM sync_pushed WHERE object_id = ? AND record_id LIKE 'comment%'").all(o.object_id) as { record_id: string; hash: string; at: string }[]).map((r) => [r.record_id, r]))
    const locked = this.lockedDocs(o.local_id)
    const docs = new Set(listLocal(this.deps.repo, this.deps.dataDir, o.local_id).map((l) => l.key))
    const records = collectComments(this.deps.repo, o.local_id, docs).filter((r) => known.get(recordId(r))?.hash !== recordHash(r) && locked.get(r.v.doc) !== 'viewer')
    const now = this.now()
    for (const r of records) r.at = stampAfter(now, known.get(recordId(r))?.at)
    try {
      for (let i = 0; i < records.length; i += PUSH_CHUNK) {
        const part = records.slice(i, i + PUSH_CHUNK)
        await this.appendLog(o, part)
        for (const r of part) this.markKnown(o.object_id, r)
      }
    } catch (e) {
      if (await this.lostDuringSync(o, e)) return
      throw e
    }
  }

  /**
   * Entry ID for Yjs entries: compactable (prefix), with artifact tag (per-artifact permissions, wire-share.ts), the
   * rest hashed keyed like for records
   */
  private async crdtEntryId(objectId: string, doc: DocKey, update: Uint8Array, key: Uint8Array): Promise<string> {
    const s = await sodium()
    const input = new Uint8Array([...new TextEncoder().encode(`${doc}\n`), ...update])
    const tag = await this.tagFor(objectId, doc)
    const hash = b64(s.crypto_generichash(16, input, key))
    // Admin store of live pages: own prefix the server only accepts from owner/admin – only if it knows it
    return doc.startsWith('storeadmin:') && (await this.serverHasFeature(SERVER_FEATURE_STORE_ADMIN)) ? storeAdminEntryId(tag, hash) : artifactEntryId(tag, hash)
  }

  /** Own role in the space: owner or admin; private space: always; role still unknown: no (better not send than a 403) */
  private isSpaceAdmin(spaceId: string): boolean {
    if (spaceId === this.spaceCache?.id) return true
    const role = this.spaceStates.get(spaceId)?.role
    return role === 'owner' || role === 'admin'
  }

  /** Server capabilities (ServerInfo.features), cached for 10 min; unreachable = none */
  private features: { at: number; url: string; list: string[] } | null = null
  /** Like serverHasFeature, but null if the server is currently not responding (instead of "it can't") */
  async serverFeature(f: string): Promise<boolean | null> {
    if (await this.serverHasFeature(f)) return true
    return this.features && this.features.url === (this.serverUrl() ?? '') ? false : null
  }

  private async serverHasFeature(f: string): Promise<boolean> {
    const url = this.serverUrl() ?? ''
    if (!this.features || this.features.url !== url || Date.now() - this.features.at > 10 * 60_000) {
      const info = await this.api()
        .info()
        .catch(() => null)
      // only remember responses: an error should not mean "the server can't" for 10 min
      if (!info) return false
      this.features = { at: Date.now(), url, list: Array.isArray(info.features) ? info.features.filter((x): x is string => typeof x === 'string') : [] }
    }
    return this.features.list.includes(f)
  }

  private async sealCrdt(o: ObjectRow, rec: CrdtRecord, update: Uint8Array, key: Uint8Array): Promise<{ id: string; body: string }> {
    const id = await this.crdtEntryId(o.object_id, rec.v.doc, update, key)
    return { id, body: await sealJson(key, rec, `${o.object_id}/${id}`) }
  }

  /** Upload the outbox of Yjs changes (in parts by size) */
  private async pushCrdt(o: ObjectRow, by: string | null, pkey?: string): Promise<void> {
    const items: PendingUpdate[] = []
    const locked = this.lockedDocs(o.local_id)
    for (const p of this.collab.outbox(o.object_id)) {
      // Only read/comment on this artifact: stays in the outbox (the server would not accept it) until the restriction is lifted
      if (locked.has(p.doc)) continue
      if (p.update.length <= MAX_UPDATE_BYTES) items.push(p)
      else {
        console.warn(`[sync] Change to ${p.doc} is too large for one entry (${p.update.length} bytes) – not uploaded`)
        this.collab.drop(p.rowid)
      }
    }
    if (pkey) this.progress.grow(pkey, items.length)
    while (items.length) {
      const part: PendingUpdate[] = []
      let size = 0
      while (items.length && part.length < PUSH_CHUNK && (part.length === 0 || size + items[0].update.length <= CRDT_REQUEST_BYTES)) {
        const p = items.shift()!
        part.push(p)
        size += p.update.length
      }
      const res = await this.appendSealed(o, (key) =>
        Promise.all(part.map((p) => this.sealCrdt(o, { t: 'crdt', v: { project_id: o.local_id, doc: p.doc, u: b64(p.update), ...(by ? { by } : {}) } }, p.update, key)))
      )
      this.collab.sent(o.object_id, part.map((p, i) => ({ rowid: p.rowid, doc: p.doc, entryId: res.entries[i].id, seq: res.seqs[i] })))
      if (pkey) this.progress.step(pkey, part.length)
    }
  }

  /** Many entries of a doc: append a snapshot and have the contained entries deleted */
  private async compactCrdt(o: ObjectRow): Promise<void> {
    const locked = this.lockedDocs(o.local_id)
    for (const c of this.collab.compactable(o.object_id, COMPACT_MAX_REMOVE)) {
      if (c.snapshot.length > MAX_UPDATE_BYTES || locked.has(c.doc)) continue
      // Restricted in this project: the server rejects history from before the artifact tags when compacting
      // (rights.ts) – this device leaves such docs to owners/admins instead of getting a 403 every round
      // (the admin store lock for non-admins does not count as a restriction – the server does not check it that way)
      if ([...locked.keys()].some((k) => !k.startsWith('storeadmin:')) && c.remove.some((id) => id.startsWith(COMPACTABLE_PREFIX) && crdtTagOf(id) === null)) continue
      // Admin store (yjs-s) is only compacted by owners/admins – the server rejects it otherwise
      if ((c.doc.startsWith('storeadmin:') || c.remove.some((id) => storeAdminTagOf(id) !== null)) && !this.isSpaceAdmin(o.space_id)) continue
      const rec: CrdtRecord = { t: 'crdt', v: { project_id: o.local_id, doc: c.doc, u: b64(c.snapshot), snap: true } }
      try {
        for (let attempt = 0; ; attempt++) {
          const { key, version } = await this.currentContentKey(o)
          const entry = await this.sealCrdt(o, rec, c.snapshot, key)
          try {
            const r = await this.api().req<{ seq: number; removed: number }>('POST', `/v1/objects/${o.object_id}/compact`, { entry, remove: c.remove, keyVersion: version })
            this.collab.compacted(o.object_id, c.doc, c.remove, { entryId: entry.id, seq: r.seq })
            break
          } catch (e) {
            if (attempt > 0 || !(e instanceof SyncHttpError && e.status === 409)) throw e
            await this.refreshSpaces()
            this.dropContentKeys(o.object_id)
          }
        }
      } catch (e) {
        // Older server without compaction (404) or limit reached: the log keeps growing, the sync keeps running
        console.warn('[sync] Compaction skipped:', e instanceof Error ? e.message : e)
        return
      }
    }
  }

  /** Who is currently changing docs/designs of a project elsewhere (for the UI) */
  collabActivity(projectId: string): Activity[] {
    return this.collab.activity(projectId)
  }

  /** Append entries with the current content key; 409 (key changed) → refetch and retry once */
  private async appendLog(o: ObjectRow, part: AnyRecord[]): Promise<void> {
    await this.appendSealed(o, (key) =>
      Promise.all(
        part.map(async (r) => {
          const id = await this.entryId(r, key, o.object_id)
          return { id, body: await sealJson(key, r, `${o.object_id}/${id}`) }
        })
      )
    )
  }

  private async appendSealed(o: ObjectRow, make: (key: Uint8Array) => Promise<{ id: string; body: string }[]>): Promise<{ entries: { id: string; body: string }[]; seqs: number[] }> {
    for (let attempt = 0; ; attempt++) {
      const { key, version } = await this.currentContentKey(o)
      const entries = await make(key)
      try {
        const r = await this.api().req<{ seqs: number[] }>('POST', `/v1/objects/${o.object_id}/log`, { entries, keyVersion: version })
        return { entries, seqs: r.seqs }
      } catch (e) {
        if (attempt > 0 || !(e instanceof SyncHttpError && e.status === 409)) throw e
        await this.refreshSpaces()
        this.dropContentKeys(o.object_id)
        const fresh = this.deps.repo.db.prepare('SELECT * FROM sync_objects WHERE object_id = ?').get(o.object_id) as ObjectRow | undefined
        if (fresh) Object.assign(o, fresh)
      }
    }
  }

  private markKnown(objectId: string, r: AnyRecord): void {
    this.deps.repo.db
      .prepare('INSERT INTO sync_pushed (object_id, record_id, hash, at) VALUES (?, ?, ?, ?) ON CONFLICT(object_id, record_id) DO UPDATE SET hash = excluded.hash, at = excluded.at')
      .run(objectId, recordId(r), recordHash(r), normalizeAt(r.at, this.now()))
  }

  /** Timestamp for a new own version ("Storage only"): never before the one known here (see clock.ts) */
  private stampAt(objectId: string, r: AnyRecord): string {
    const kn = this.deps.repo.db.prepare('SELECT at FROM sync_pushed WHERE object_id = ? AND record_id = ?').get(objectId, recordId(r)) as { at: string } | undefined
    return stampAfter(this.now(), kn?.at)
  }

  /** Deviation of the own clock from the server (ms, positive: device runs fast); null: not known yet */
  clockSkew(): number | null {
    return this.client?.skewMs ?? null
  }

  /** Now by the server's clock (expirations the server checks: links); without a server our own clock */
  serverNow(): number {
    return this.now() - (this.clockSkew() ?? 0)
  }

  private hasUnsentChange(objectId: string, r: AnyRecord, shared: boolean): boolean {
    const mine = localHash(this.deps.repo, r, shared)
    if (mine === null || mine === recordHash(r)) return false
    const kn = this.deps.repo.db.prepare('SELECT hash FROM sync_pushed WHERE object_id = ? AND record_id = ?').get(objectId, recordId(r)) as { hash: string } | undefined
    return !!kn && kn.hash !== mine
  }

  /** Is the fetched version newer than the one this device last uploaded or fetched? (equally old: fixed order via the checksum) */
  private isNewer(objectId: string, r: AnyRecord): boolean {
    const kn = this.deps.repo.db.prepare('SELECT hash, at FROM sync_pushed WHERE object_id = ? AND record_id = ?').get(objectId, recordId(r)) as { hash: string; at: string } | undefined
    if (!kn) return true
    const at = normalizeAt(r.at, this.now())
    return at > kn.at || (at === kn.at && recordHash(r) > kn.hash)
  }

  private async pull(): Promise<void> {
    const own = this.account()?.deviceId ?? null
    // Newly taken over or moved objects: their older history may lie before the own feed position
    const backfill = new Set<string>()
    // Own doc/design changes not yet taken over go into the Yjs document first: arriving changes are then
    // merged with them instead of overwriting them when writing the new version
    const active = this.deps.repo.db.prepare("SELECT * FROM sync_objects WHERE active = 1 AND local_kind = 'project'").all() as ObjectRow[]
    for (const o of active) this.collab.ingestProject(o.object_id, o.local_id, true, this.lockedDocs(o.local_id))
    // Progress: the server states the total on request with the first page; if everything fetched belongs to one project,
    // the sidebar shows it at that project's row
    const pkey = 'down:feed'
    const objects = new Set<string>()
    try {
      for (let guard = 0; guard < 1000; guard++) {
        const after = this.deps.repo.getSetting<number>(CURSOR_KEY, 0)
        const page = await this.api().req<FeedPage>('GET', `/v1/feed?after=${after}&limit=500${guard === 0 ? '&count=1' : ''}`)
        for (const ob of page.objects) if (await this.adoptObject(ob)) backfill.add(ob.id)
        // own entries (just sent ourselves) do not determine which project the display hangs on
        for (const e of page.entries) if (!own || e.device !== own) objects.add(e.object)
        const pid = objects.size === 1 ? this.projectOf([...objects][0]) : null
        if (guard === 0) this.progress.begin(pkey, pid, 'down', typeof page.total === 'number' ? page.total : null)
        else this.progress.setProject(pkey, pid)
        const touched: Touched = new Map()
        for (const e of page.entries) await this.applyEntry(e, own, touched)
        await this.materializeCrdt(touched)
        this.deps.repo.setSetting(CURSOR_KEY, page.last)
        this.emitTouched(touched)
        this.progress.step(pkey, page.entries.length)
        if (!page.more) break
      }
      // Backfill: if an object's history already came via the feed (new account), backfilling only reads it
      // once more for comparison – then the feed's display keeps running instead of starting from scratch with a second run
      for (const id of backfill) await this.backfillObject(id, own, objects.has(id))
    } finally {
      this.progress.end(pkey)
    }
  }

  /** Local project for a synced object (null: unknown or not a project) */
  private projectOf(objectId: string): string | null {
    const r = this.deps.repo.db.prepare("SELECT local_id FROM sync_objects WHERE object_id = ? AND local_kind = 'project'").get(objectId) as { local_id: string } | undefined
    return r?.local_id ?? null
  }

  /** Write arrived Yjs states locally as a new version (also catching up if the project is only here now) */
  private async materializeCrdt(touched: Touched): Promise<void> {
    const rows = this.deps.repo.db.prepare("SELECT * FROM sync_objects WHERE active = 1 AND local_kind = 'project'").all() as ObjectRow[]
    const priv = (await this.privateSpace()).id
    for (const o of rows) {
      // Store of live pages in shared spaces: verify signature, role and owner (sync/store-sig.ts)
      let storeCheck: StoreIncomingCheck | undefined
      if (o.space_id !== priv && this.collab.hasDirtyStore(o.object_id)) {
        const dir = await this.memberDir(o.space_id)
        const s = await sodium()
        const me = this.account()?.id ?? null
        const complete = !this.incompleteDirs.has(o.space_id)
        storeCheck = (artifactId, scope, path, rule, next, prev) =>
          checkIncomingStore(s, { projectId: o.local_id, artifactId, scope, path, rule, me, complete }, next, prev, (a) => dir.get(a))
      }
      if (!this.collab.materialize(o.object_id, o.local_id, storeCheck)) continue
      if (!touched.has(o.local_id)) touched.set(o.local_id, { threads: new Set<string>(), created: false })
    }
    await this.retryComments(touched)
  }

  /** Backfill the whole history of an object (applyEntry skips known versions) */
  private async backfillObject(objectId: string, own: string | null, quiet = false): Promise<void> {
    let after = 0
    // quiet: no own progress run (the key stays unknown, steps go nowhere)
    const pkey = quiet ? `down:quiet:${objectId}` : `down:${objectId}`
    try {
      for (let guard = 0; guard < 1000; guard++) {
        const page = await this.api().req<{ entries: FeedPage['entries']; last: number; more: boolean; total?: number }>(
          'GET', `/v1/objects/${encodeURIComponent(objectId)}/log?after=${after}&limit=500${guard === 0 && !quiet ? '&count=1' : ''}`
        )
        if (guard === 0 && !quiet) this.progress.begin(pkey, this.projectOf(objectId), 'down', typeof page.total === 'number' ? page.total : null)
        const touched: Touched = new Map()
        for (const e of page.entries) await this.applyEntry(e, own, touched)
        await this.materializeCrdt(touched)
        this.emitTouched(touched)
        // The project often only comes into being with the first entries
        this.progress.setProject(pkey, this.projectOf(objectId))
        this.progress.step(pkey, page.entries.length)
        after = page.last
        if (!page.more) break
      }
    } finally {
      this.progress.end(pkey)
    }
  }

  private emitTouched(touched: Touched): void {
    for (const [pid, t] of touched) this.deps.emitApplied(pid, [...t.threads], t.created, !!t.chat)
  }

  private async applyEntry(e: FeedPage['entries'][number], own: string | null, touched: Touched): Promise<'orphan' | void> {
    if (own && e.device === own) return
    const row = this.deps.repo.db.prepare('SELECT * FROM sync_objects WHERE object_id = ?').get(e.object) as ObjectRow | undefined
    if (!row || !row.active) return
    const rec = await this.openEntry(row, e)
    if (!rec) return // modified, foreign or without key: skip instead of applying
    // Comment ID (tag the server checks for "Comment only") ⇔ comment record: under this ID
    // nothing else counts (otherwise a commenter would write messages or Yjs), comments only count under it
    const ctag = commentTagOf(e.id)
    const isComment = isCommentType((rec as { t?: unknown }).t)
    if (ctag !== null || isComment) {
      if (ctag === null || !isComment || !wellFormed(rec)) return
      const c = canonical(rec as unknown as CommentSyncRecord)
      if (ctag !== (await this.tagFor(row.object_id, c.v.doc))) return
      await this.applyCommentEntry(row, c, e, touched)
      return
    }
    // Docs and designs: merge the Yjs change (written after the page, see materializeCrdt)
    if (isCrdtRecord(rec)) {
      // The tag must match the artifact in the content: otherwise a restricted member would write under the tag of a
      // free artifact into a locked one. The server does not accept entries without a tag (older clients, older history) from
      // restricted accounts – they stay valid so that backfilling after a restriction loses nothing.
      const tag = crdtTagOf(e.id)
      const doc = (rec as unknown as CrdtRecord).v.doc
      if (tag !== null && tag !== (await this.tagFor(row.object_id, doc))) return
      // yjs-s only carries the admin store (otherwise the server's check could be used for other docs)
      if (storeAdminTagOf(e.id) !== null && !String(doc).startsWith('storeadmin:')) return
      this.collab.receive(row.object_id, row.local_id, e, rec, true)
      return
    }
    if ((rec as { t?: unknown }).t === 'crdt') return
    if (rec.t !== 'project' && rec.v.project_id !== row.local_id) return
    if (rec.t === 'project' && rec.v.id !== row.local_id) return
    // Older version (e.g. a rename already overtaken here): do not roll back
    if (!this.isNewer(row.object_id, rec)) return
    // There is an own, not yet uploaded change here: it stays and goes out on the next send with a newer timestamp
    if (this.hasUnsentChange(row.object_id, rec, row.space_id !== (await this.privateSpace()).id)) return
    // Only from the private space (nobody but me writes there) does a wrapper's origin count (pieces.ts shownIn);
    // shared wrappers also appear under "No project" on my other devices
    const ownSpace = rec.t === 'project' && row.space_id === (await this.privateSpace()).id
    const res = applyRecord(this.deps.repo, this.deps.dataDir, rec, { ownSpace })
    // Project/thread still missing (comes with backfilling or from another device's log): do not remember as known,
    // otherwise the version counts as overtaken
    if (res.orphan) return 'orphan'
    // A fetched version counts as known: it is not sent back as an echo
    this.markKnown(row.object_id, rec)
    if (!res.changed) return
    // Shared and without author (honest devices always stamp): only mark locally as "unknown", so the message
    // neither appears as own nor goes into a harness transcript as the user's instruction (does not go along: no META_KEY)
    if (rec.t === 'message' && row.space_id !== (await this.privateSpace()).id) {
      markUnknownAuthor(this.deps.repo, rec.v.id)
      // If it carries the own account, the own signature must match (otherwise forged or modified by others)
      const acc = this.deps.repo.getSetting<{ id: string } | null>(ACCOUNT_KEY, null)
      if (acc) {
        const s = await sodium()
        const pub = (await this.loadIdentity()).signPublic
        checkOwnAuthor(this.deps.repo, rec.v.id, acc.id, (m, sig) => verifyAuthorSig(s, pub, m.id, m.project_id, acc.id, sharedContent(m.kind, m.content), sig))
      }
    }
    const t = touched.get(res.projectId) ?? { threads: new Set<string>(), created: false }
    if (res.threadId) t.threads.add(res.threadId)
    else if (rec.t === 'message') t.chat = true
    if (rec.t === 'project') t.created = true
    touched.set(res.projectId, t)
  }

  // ---------- Comments ----------

  /** Take over an arriving comment record (tag is verified); if the doc/design is still missing, retry later */
  private async applyCommentEntry(row: ObjectRow, c: CommentSyncRecord, e: FeedPage['entries'][number], touched: Touched): Promise<void> {
    if (c.v.project_id !== row.local_id) return
    if (!this.isNewer(row.object_id, c)) return
    const priv = (await this.privateSpace()).id
    if (this.hasUnsentChange(row.object_id, c, row.space_id !== priv)) return
    const shared = row.space_id !== priv
    const dir = shared ? await this.memberDir(row.space_id) : new Map<string, { key: Uint8Array | null; role: string }>()
    const s = await sodium()
    const res = applyComment(this.deps.repo, row.local_id, c, {
      shared,
      keyOf: (account) => dir.get(account)?.key ?? null,
      isModerator: (account) => {
        const r = dir.get(account)?.role
        return r === 'owner' || r === 'admin'
      },
      verify: (key, r) => verifyCommentSig(s, key, r)
    })
    if (res.orphan) {
      this.keepPendingComment(e, res.unknownSigner === true)
      return
    }
    if (res.rejected) {
      console.warn(`[sync] Comment discarded (${res.rejected})`)
      return
    }
    this.markKnown(row.object_id, c)
    if (!res.changed) return
    const t = touched.get(row.local_id) ?? { threads: new Set<string>(), created: false }
    touched.set(row.local_id, t)
  }

  /** Comments whose doc/design (or comment) is still missing: keep as an entry (bounded, survives restart) */
  private keepPendingComment(e: FeedPage['entries'][number], unknownSigner = false): void {
    const key = unknownSigner ? PENDING_UNKNOWN_KEY : PENDING_COMMENTS_KEY
    const list = this.deps.repo.getSetting<FeedPage['entries']>(key, [])
    if (list.some((x) => x.object === e.object && x.id === e.id)) return
    this.deps.repo.setSetting(key, [...list, e].slice(-(unknownSigner ? PENDING_UNKNOWN_MAX : PENDING_COMMENTS_MAX)))
  }

  private async retryComments(touched: Touched): Promise<void> {
    // Remember the origin: if it aborts, the rest goes back into its own list (separation stays)
    const list = [
      ...this.deps.repo.getSetting<FeedPage['entries']>(PENDING_COMMENTS_KEY, []).map((e) => ({ e, unknown: false })),
      ...this.deps.repo.getSetting<FeedPage['entries']>(PENDING_UNKNOWN_KEY, []).map((e) => ({ e, unknown: true }))
    ]
    if (!list.length) return
    this.deps.repo.setSetting(PENDING_COMMENTS_KEY, [])
    this.deps.repo.setSetting(PENDING_UNKNOWN_KEY, [])
    // applyEntry stores again what is still missing (device: null – own entries were already excluded the first time).
    // If it aborts (e.g. 401), the not yet attempted rest goes back into the list.
    let i = 0
    try {
      for (; i < list.length; i++) await this.applyEntry(list[i].e, null, touched)
    } catch (e) {
      for (const rest of list.slice(i)) this.keepPendingComment(rest.e, rest.unknown)
      throw e
    }
  }

  /** Members of a space: signing key (confirmed → known on the device → member list) and role */
  private async memberDir(spaceId: string): Promise<Map<string, { key: Uint8Array | null; role: string }>> {
    const hit = this.members.get(spaceId)
    if (hit) return hit
    const dir = new Map<string, { key: Uint8Array | null; role: string }>()
    const me = this.account()
    const verified = this.verified()
    const known = this.deps.repo.getSetting<Record<string, { signPublic: string }>>(KNOWN_KEYS, {})
    const parse = (k: string | undefined): Uint8Array | null => {
      if (!k) return null
      try {
        return unb64(k)
      } catch {
        return null
      }
    }
    let list: MemberWire[] = []
    let complete = true
    try {
      list = await this.api().req<MemberWire[]>('GET', `/v1/spaces/${encodeURIComponent(spaceId)}/members`)
    } catch (e) {
      if (e instanceof SyncHttpError && e.status === 401) throw e
      // Unreachable: this time without a list (unknown signers get parked); remembered only until the next sync
      complete = false
    }
    // Guests only see owners and themselves in the member list: keys of the others from the list without email addresses
    if (complete && this.spaceStates.get(spaceId)?.role === 'guest') {
      try {
        const signers = await this.api().req<SignerWire[]>('GET', `/v1/spaces/${encodeURIComponent(spaceId)}/signers`)
        const seen = new Set(list.map((m) => m.account))
        for (const g of signers) {
          if (seen.has(g.account)) continue
          // boxPublic is not needed here (only verifying signatures)
          const identity = g.identity ? { ...g.identity, boxPublic: '' } : null
          list.push({ account: g.account, email: '', role: g.role, keyVersion: 0, identity, grant: null, rotationDue: false })
        }
      } catch (e) {
        if (e instanceof SyncHttpError && e.status === 401) throw e
        complete = false
      }
    }
    for (const m of list) {
      let key = parse(verified[m.account]?.signPublic ?? known[m.account]?.signPublic)
      // From the list only identities whose identifier matches the key
      if (!key && m.identity && (await identityId(unb64(m.identity.signPublic)).catch(() => '')) === m.identity.id) key = parse(m.identity.signPublic)
      dir.set(m.account, { key, role: m.role })
    }
    if (me) dir.set(me.id, { key: (await this.loadIdentity()).signPublic, role: this.spaceStates.get(spaceId)?.role ?? dir.get(me.id)?.role ?? '' })
    // Remember even if incomplete – otherwise every parked entry would ask again; members.clear() at the start of every sync asks again
    if (!complete) console.warn('[sync] Member list incomplete – comments from unknown signers are waiting')
    if (complete) this.incompleteDirs.delete(spaceId)
    else this.incompleteDirs.add(spaceId)
    this.members.set(spaceId, dir)
    return dir
  }

  /** For the UI/main process: own account in this project (shared only) and whether it may moderate */
  commentAuthority(projectId: string): { me: string | null; moderator: boolean; guest?: boolean } {
    const row = this.objectRow(projectId)
    const a = this.account()
    if (!row || !row.active || !a) return { me: null, moderator: true }
    const role = this.spaceStates.get(row.space_id)?.role
    // Private space: own devices, everything is own
    if (!role || row.space_id === this.spaceCache?.id) return { me: a.id, moderator: true }
    return { me: a.id, moderator: ROLE_RANK[role] >= ROLE_RANK.admin, ...(role === 'guest' ? { guest: true } : {}) }
  }

  /** Open an entry with the content key of its version (without version info or unknown: try all known ones) */
  private async openEntry(row: ObjectRow, e: FeedPage['entries'][number] & { keyVersion?: number }): Promise<SyncRecord | null> {
    let keys: Map<number, Uint8Array>
    try {
      keys = await this.contentKeys(row, typeof e.keyVersion === 'number' ? e.keyVersion : undefined)
    } catch {
      return null
    }
    const first = typeof e.keyVersion === 'number' ? keys.get(e.keyVersion) : undefined
    const order = first ? [first, ...[...keys.values()].filter((k) => k !== first)] : [...keys.values()].reverse()
    for (const k of order) {
      try {
        return await openJson<SyncRecord>(k, e.body, `${e.object}/${e.id}`)
      } catch {
        /* next key */
      }
    }
    return null
  }

  /** Take over an object from another device or another person (create the mapping or update it after moving) */
  private async adoptObject(ob: ObjectWire): Promise<boolean> {
    const db = this.deps.repo.db
    if (ob.deleted || ob.kind !== 'project') return false
    const existing = db.prepare('SELECT * FROM sync_objects WHERE object_id = ?').get(ob.id) as ObjectRow | undefined
    if (existing) {
      // Re-added after removal: the same space is reachable and its key matches → sync again
      if (!existing.active && existing.space_id === ob.space && this.lostAccess(existing.local_id)) {
        try {
          wipe((await unwrapContentKey(await this.spaceKey(ob.space), ob.id, ob.wrappedKey)).key)
        } catch {
          return false
        }
        db.prepare('UPDATE sync_objects SET wrapped_key = ?, active = 1 WHERE object_id = ?').run(ob.wrappedKey, ob.id)
        this.dropContentKeys(ob.id)
        this.setLost(existing.local_id, null)
        return true
      }
      // Moved (private → shared, into an organization) or rewrapped: update the mapping if the space is verified
      if (existing.space_id !== ob.space || existing.wrapped_key !== ob.wrappedKey) {
        let incoming: Uint8Array
        try {
          incoming = (await unwrapContentKey(await this.spaceKey(ob.space), ob.id, ob.wrappedKey)).key
        } catch {
          return false
        }
        // From the own private space only if the content key stays the same (that is how an own device moves):
        // only whoever knows the private content key can move – a member of a foreign space together with
        // the server cannot pull a private project into their space
        if (existing.space_id !== ob.space && existing.space_id === (await this.privateSpace()).id) {
          const cur = await this.currentContentKey(existing).then((x) => x.key).catch(() => null)
          const same = !!cur && cur.length === incoming.length && Buffer.from(cur).equals(Buffer.from(incoming))
          wipe(incoming)
          if (!same) return false
        } else wipe(incoming)
        const moved = existing.space_id !== ob.space
        db.prepare('UPDATE sync_objects SET space_id = ?, wrapped_key = ? WHERE object_id = ?').run(ob.space, ob.wrappedKey, ob.id)
        this.dropContentKeys(ob.id)
        return moved
      }
      return false
    }
    // Own (derived) private space, or a foreign one only with a validly signed grant (spaceKey verifies)
    let meta: ObjectMeta
    try {
      const b = await unwrapContentKey(await this.spaceKey(ob.space), ob.id, ob.wrappedKey)
      this.setContentKey(ob.id, this.spaceVersion(ob.space), b.key, b.prev)
      meta = await openJson<ObjectMeta>(b.key, ob.meta, `${ob.id}/meta`)
    } catch {
      return false
    }
    if (meta.kind !== 'project' || !/^[A-Za-z0-9_-]{1,80}$/.test(meta.localId)) return false
    // A project with the same ID already has a mapping here (e.g. after signing in again): do not duplicate
    if (db.prepare("SELECT 1 FROM sync_objects WHERE local_kind = 'project' AND local_id = ?").get(meta.localId)) return false
    // A foreign space must never lay itself over an already existing local project (e.g. continued privately after
    // "Leave"): otherwise the next sync would load its content into the foreign space
    if (ob.space !== (await this.privateSpace()).id && db.prepare('SELECT 1 FROM projects WHERE id = ?').get(meta.localId)) return false
    db.prepare("INSERT INTO sync_objects (object_id, space_id, local_kind, local_id, wrapped_key, active, created_at) VALUES (?, ?, 'project', ?, ?, 1, ?)").run(
      ob.id, ob.space, meta.localId, ob.wrappedKey, new Date().toISOString()
    )
    return true
  }

  // ---------- Permissions per artifact ----------

  /** Tag of a doc/design in an object (wire-share.ts, artifactTag) */
  async tagFor(objectId: string, doc: DocKey): Promise<string> {
    const k = `${objectId}|${doc}`
    let t = this.tags.get(k)
    if (!t) {
      t = await artifactTag(objectId, doc)
      this.tags.set(k, t)
    }
    return t
  }

  /** Per-artifact permissions of an object fresh from the server (older servers without the route: none) */
  async fetchRights(objectId: string): Promise<ArtifactRightWire[]> {
    try {
      const list = await this.api().req<ArtifactRightWire[]>('GET', `/v1/objects/${encodeURIComponent(objectId)}/rights`)
      this.rights.set(objectId, list)
      return list
    } catch (e) {
      if (e instanceof SyncHttpError && e.status === 404) {
        this.rights.set(objectId, [])
        return []
      }
      throw e
    }
  }

  /** This account's restriction on a tag (null = the space's role applies); owner/admin are never restricted */
  restrictionFor(objectId: string, spaceRole: string | undefined, tag: string): ArtifactRole | null {
    if (!spaceRole || ROLE_RANK[spaceRole as keyof typeof ROLE_RANK] >= ROLE_RANK.admin) return null
    const me = this.account()?.id
    const hits = (this.rights.get(objectId) ?? []).filter((r) => r.tag === tag && (r.account === me || r.account === ARTIFACT_ALL))
    if (!hits.length) return null
    return hits.some((r) => r.role === 'viewer') ? 'viewer' : 'commenter'
  }

  /** Fetch permissions of all shared objects and redetermine the read-only docs/designs */
  private async refreshRights(privateId: string): Promise<void> {
    const rows = this.deps.repo.db.prepare("SELECT * FROM sync_objects WHERE active = 1 AND local_kind = 'project'").all() as ObjectRow[]
    const next = new Map<string, Map<DocKey, ArtifactRole>>()
    for (const o of rows) {
      if (o.space_id === privateId) continue
      const role = this.spaceStates.get(o.space_id)?.role
      await this.fetchRights(o.object_id).catch((e) => {
        if (e instanceof SyncHttpError && e.status === 401) throw e
        // unreachable: keep the previous state
      })
      // Role in the whole space: viewer only reads, commenter/guest only comment – then applies to every doc/design
      // (restrictions on single artifacts can only lower it further: "Read only" also blocks comments)
      const spaceLock: ArtifactRole | null = !role || canWrite(role) ? null : role === 'viewer' ? 'viewer' : 'commenter'
      if (!role) continue
      const locked = new Map<DocKey, ArtifactRole>()
      for (const l of listLocal(this.deps.repo, this.deps.dataDir, o.local_id)) {
        const r = this.restrictionFor(o.object_id, role, await this.tagFor(o.object_id, l.key))
        const eff = r === 'viewer' || spaceLock === 'viewer' ? 'viewer' : (r ?? spaceLock)
        if (eff) locked.set(l.key, eff)
        // A page's store: also before there are local entries (listLocal only knows it then) – with the role in the space
        if (spaceLock && l.key.startsWith('design:')) {
          const id = l.key.slice('design:'.length)
          for (const k of [`store:${id}`, `storeadmin:${id}`] as DocKey[]) if (!locked.has(k)) locked.set(k, spaceLock)
        }
        // Admin store: only owners/admins send it (the server does not accept yjs-s otherwise)
        if (l.key.startsWith('design:') && !this.isSpaceAdmin(o.space_id)) {
          const k = `storeadmin:${l.key.slice('design:'.length)}` as DocKey
          if (!locked.has(k)) locked.set(k, 'commenter')
        }
      }
      if (locked.size) next.set(o.local_id, locked)
    }
    this.readOnly = next
  }

  /** Docs/designs of a project this account may not change (state of the last sync) */
  lockedDocs(projectId: string): Map<DocKey, ArtifactRole> {
    return this.readOnly.get(projectId) ?? new Map()
  }

  // ---------- Background ----------

  /** A local event affects a project: upload soon if it is synced */
  touched(projectId: string): void {
    if (this.phase() !== 'ready' || this.stopped) return
    const on = this.deps.repo.db.prepare("SELECT 1 FROM sync_objects WHERE local_kind = 'project' AND local_id = ? AND active = 1").get(projectId)
    if (!on) return
    if (this.pushTimer) clearTimeout(this.pushTimer)
    this.pushTimer = setTimeout(() => void this.backgroundSync(), 1500)
  }

  /** Start syncing in the background (only if set up); with "Local only" nothing happens */
  start(): void {
    this.stopped = false
    if (this.phase() !== 'ready') return
    // Storage only: no live channel – read regularly (interval adjustable), plus on app focus and after own changes
    if (!this.timer) this.timer = setInterval(() => void this.backgroundSync(), this.storeMode() ? this.store.intervalMs() : 60_000)
    if (!this.storeMode()) this.connectLive()
    void this.syncNow()
  }

  /** Sync from the timer: with an account scheduled for deletion only every DELETION_PENDING_RETRY_MS (no constant fire on 403) */
  private backgroundSync(): Promise<SyncStatus> | void {
    if (this.deletionPendingAt !== null && Date.now() - this.deletionPendingAt < DELETION_PENDING_RETRY_MS) return
    return this.syncNow()
  }

  stop(): void {
    this.stopped = true
    if (this.timer) clearInterval(this.timer)
    if (this.pushTimer) clearTimeout(this.pushTimer)
    if (this.liveRetry) clearTimeout(this.liveRetry)
    this.timer = this.pushTimer = this.liveRetry = null
    this.socket?.close()
    this.socket = null
    this.online = false
  }

  /** Server reports: account scheduled for deletion – close the live channel, throttle the background sync (until a sync works again) */
  private markDeletionPending(): void {
    this.deletionPendingAt = Date.now()
    const ws = this.socket
    this.socket = null
    ws?.close()
  }

  private connectLive(): void {
    if (this.socket || typeof WebSocket === 'undefined' || this.deletionPendingAt !== null || this.liveRejected) return
    if (this.liveRetry) clearTimeout(this.liveRetry)
    this.liveRetry = null
    const url = this.serverUrl()
    const token = vaultGet(this.deps.repo, 'token')
    if (!url || !token) return
    const ws = new WebSocket(url.replace(/^http/, 'ws') + '/v1/live')
    this.socket = ws
    const reconnect = this.liveFails > 0
    ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', token }))
    ws.onmessage = (ev) => {
      let m: LiveMessage
      try {
        m = JSON.parse(String(ev.data)) as LiveMessage
      } catch {
        return
      }
      const raw = m as unknown as Record<string, unknown>
      if (m.type === 'hello' || (typeof raw.type === 'string' && raw.type.startsWith('room.'))) {
        if (m.type === 'hello') this.liveFeatures = Array.isArray(raw.features) ? raw.features.filter((f): f is string => typeof f === 'string') : []
        for (const fn of this.roomListeners) fn(raw)
      }
      if (m.type === 'hello') {
        this.liveFails = 0
        // Reconnected (server restarted, network back): fetch right away what came in the meantime
        if (reconnect) void this.syncNow()
      }
      if (m.type === 'feed' && m.last > this.deps.repo.getSetting<number>(CURSOR_KEY, 0)) void this.syncNow()
      const sm = m as unknown as LiveShareMessage
      if (sm.type === 'spaces' || sm.type === 'orgs' || sm.type === 'billing') {
        // Members, key changes, moving: refetch spaces (during the sync) and nudge the UI
        if (sm.type !== 'billing') void this.syncNow()
        for (const fn of this.liveListeners) fn(sm)
      }
    }
    ws.onclose = (ev) => {
      if (this.socket === ws) this.socket = null
      this.liveFeatures = []
      for (const fn of this.roomListeners) fn({ type: 'room.reset' })
      // Account scheduled for deletion: do not reconnect; a sync fetches the message with the date from the server
      if (ev?.code === LIVE_CLOSE_DELETION_PENDING) {
        if (this.deletionPendingAt === null) {
          this.deletionPendingAt = Date.now()
          void this.syncNow()
        }
        return
      }
      if (this.stopped || this.phase() !== 'ready') return
      // Sign-in rejected (session ended, device revoked): no endless attempts with the same sign-in – only
      // again once a sync works (which reports expired sign-ins in the settings)
      if (ev?.code === 4401) {
        this.liveRejected = true
        return
      }
      // Reconnect with growing interval (server restarting, network gone); the per-minute sync keeps running independently
      this.liveFails++
      const base = Math.min(this.liveRetryMs.max, this.liveRetryMs.min * 2 ** Math.min(10, this.liveFails - 1))
      this.liveRetry = setTimeout(() => this.connectLive(), Math.round(base * (0.8 + Math.random() * 0.4)))
      this.liveRetry.unref?.()
    }
    ws.onerror = () => undefined
  }
}

