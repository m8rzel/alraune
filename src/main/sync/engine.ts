// Sync-Kern: Speicherort, Anmeldung, Schlüssel, Kopplung und Abgleich der Projekte mit dem eigenen Server.
// „Nur lokal“ (Standard): keine Verbindung, kein Timer, kein Schlüssel-Dialog. Aufbau: docs/KRYPTO.md.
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
import { SERVER_UNREACHABLE, SyncClient, SyncHttpError, normalizeServerUrl } from './client'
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
import { isNoSpace, NO_SPACE_MESSAGE } from './disk'

const STORAGE_KEY = 'sync.storage'
export const ACCOUNT_KEY = 'sync.account'
const CURSOR_KEY = 'sync.cursor'
const PUSH_CHUNK = 200
/** Konto zum Löschen vorgemerkt: der Hintergrund-Abgleich fragt höchstens so oft nach (Zurücknehmen geht nur im Browser) */
export const DELETION_PENDING_RETRY_MS = 15 * 60_000
/** Rohbytes je Anfrage beim Hochladen von Yjs-Änderungen (Server: 16 MiB je Anfrage, base64 und Hülle eingerechnet) */
const CRDT_REQUEST_BYTES = 8 * 1024 * 1024

interface StoredAccount { id: string; email: string; server: string; identityId: string | null; deviceId: string | null; lastSyncAt: string | null }
export interface ObjectRow { object_id: string; space_id: string; local_kind: string; local_id: string; wrapped_key: string; active: number; created_at: string }
export interface ObjectMeta { kind: 'project'; localId: string; name: string }
/** Bereich, wie ihn der Server meldet (Phase 2: mit Freigabe, Organisation, verschlossenem Namen) */
export type SpaceView = SpaceWire & Partial<SpaceShareInfo>
/** Am Gerät bestätigte Sicherheitscodes: Konto → Kennung und signPublic der Person */
export const VERIFIED_KEY = 'share.verified'
export type VerifiedMap = Record<string, { identity: string; signPublic: string }>

export interface SyncEngineDeps {
  repo: Repo
  dataDir: string
  deviceName: string
  /** Oberfläche neu laden lassen (Status) */
  emitStatus(): void
  /** Fortschritt von Anhang-Übertragungen (häufig, eigenes Ereignis); fehlt es, geht es über emitStatus */
  emitTransfers?(): void
  /** Abgleich vieler Einträge (über der Schwelle, gedrosselt, siehe progress.ts); leer: fertig */
  emitProgress?(items: SyncProgress[]): void
  /** Daten eines Projekts kamen an */
  /** chat: Nachrichten des Projekt-Chats (ohne Thread) sind dabei */
  emitApplied(projectId: string, threadIds: string[], newProject: boolean, chat?: boolean): void
  /** Adresse der gehosteten Cloud, falls es den Dienst schon gibt */
  cloudUrl?: string | null
  /** Adresse im System-Browser öffnen (Electron: shell.openExternal); fehlt sie, öffnet die Oberfläche selbst */
  openExternal?: (url: string) => Promise<void>
  /** Übersichtsseite (index.html) eines gemeinsam bearbeiteten Designs */
  designOverview?: (manifest: Record<string, unknown>) => string
  /** Uhr des Abgleichs (Tests: Gerät geht vor/nach); Standard: Systemzeit bzw. Testschalter, siehe clock.ts */
  now?: Clock
}

/** Je Bereich festgehaltene Aussteller von Freigaben (öffentliche Signatur-Schlüssel, kein Geheimnis) */
const GRANT_PINS_KEY = 'sync.grantPins'
/** Projekte, aus deren geteiltem Bereich dieses Konto entfernt wurde: Projekt-ID → Zeitpunkt der Erkennung */
const LOST_KEY = 'sync.lostProjects'
/** Kommentar-Einträge, deren Doc/Design hier noch fehlt (werden nach dem nächsten Holen erneut angewendet) */
const PENDING_COMMENTS_KEY = 'sync.pendingComments'
const PENDING_COMMENTS_MAX = 2000
/** Einträge unbekannter Signierer getrennt und knapper: erfundene Kennungen dürfen echte Wartende nicht verdrängen */
const PENDING_UNKNOWN_KEY = 'sync.pendingCommentsUnknown'
const PENDING_UNKNOWN_MAX = 300
/** Auf dem Gerät bekannte Identitäten (share.ts, KNOWN_KEYS; hier ohne Import, sonst Kreis engine ↔ share) */
const KNOWN_KEYS = 'sync.knownIdentities'
type Touched = Map<string, { threads: Set<string>; created: boolean; chat?: boolean }>

/** Fehler beim Abholen der Firmenkonto-Anmeldung, nach denen weiter gewartet wird: Netz weg (0) oder Server/Proxy 5xx */
export function oidcPollTransient(status: number): boolean {
  return status === 0 || (status >= 500 && status <= 599)
}

export class SyncEngine {
  private client: SyncClient | null = null
  private pending: { pending: string; email: string } | null = null
  /** laufende Anmeldung über den Firmen-Identitätsanbieter: geheimer Abholcode */
  private oidc: { poll: string; expiresAt: number } | null = null
  private recovery: { entropy: Uint8Array; words: string } | null = null
  private pairing: { secret: PairingSecret; offer: PairingOffer; code: string | null; confirmed: boolean } | null = null
  /** Altes Gerät während einer Kopplung: gesendete Zufallszahl und (nach dem Aufdecken) der Code */
  private inspecting: { offer: PairingOffer; nonce: string; code: string | null } | null = null
  private identity: Identity | null = null
  private spaceCache: { id: string; key: Uint8Array } | null = null
  /** Bereiche laut letztem GET /v1/spaces */
  private spaceStates = new Map<string, SpaceView>()
  /** Bereichs-Schlüssel je Version (`<bereich>:<version>`), nur geprüfte */
  private spaceKeys = new Map<string, Uint8Array>()
  /** Inhalts-Schlüssel je Objekt und Version */
  private keys = new Map<string, Map<number, Uint8Array>>()
  private keyMisses = new Set<string>()
  /** Rechte je Artefakt laut Server (je Objekt; Nicht-Verwaltende sehen nur eigene und '*') */
  private rights = new Map<string, ArtifactRightWire[]>()
  /** Artefakt-Marken (`<objekt>|<doc>` → Marke), fest je Objekt und Doc */
  private tags = new Map<string, string>()
  /** Docs/Designs, an denen dieses Konto nur lesen/kommentieren darf: Projekt → Doc → Rolle (für Oberfläche und Speichern, synchron) */
  private readOnly = new Map<string, Map<DocKey, ArtifactRole>>()
  /** Mitglieder je Bereich (Signaturschlüssel, Rolle) für die Prüfung eingetroffener Kommentare; je Abgleich neu */
  private members = new Map<string, Map<string, { key: Uint8Array | null; role: string }>>()
  /** Bereiche, deren Mitgliederliste beim letzten Laden unvollständig war (Speicher: unbekannte Signierer warten nur dann) */
  private incompleteDirs = new Set<string>()
  private liveListeners: ((m: LiveShareMessage) => void)[] = []
  /** Räume von Live-Seiten (sync/room-relay.ts): hello, room.* und room.reset (Kanal zu) */
  private roomListeners: ((m: Record<string, unknown>) => void)[] = []
  /** Fähigkeiten des Live-Kanals laut hello (ältere Server: keine) */
  private liveFeatures: string[] = []
  private syncListeners: (() => Promise<void>)[] = []
  private error: string | null = null
  /** Konto zum Löschen vorgemerkt (Server 403 deletion_pending / Live 4403): seit wann – kein Live-Kanal, seltener Abgleich */
  private deletionPendingAt: number | null = null
  private online = false
  private socket: WebSocket | null = null
  private timer: NodeJS.Timeout | null = null
  private pushTimer: NodeJS.Timeout | null = null
  private chain: Promise<unknown> = Promise.resolve()
  private stopped = false

  /** Anhänge: verschlüsselt in Teilen hoch- und herunterladen */
  private readonly files: FileSync
  /** Dateien von Designs (Bilder, Schriften …): über denselben verschlüsselten Weg */
  private readonly designAssets: DesignAssetSync

  /** Gleichzeitiges Bearbeiten von Docs und Designs (Yjs) */
  readonly collab: CollabSync

  /** „Nur Speicher“: Abgleich der eigenen Geräte über Ordner oder Bucket, ohne Server */
  readonly store: StoreSync
  /** Fortschritt beim Abgleich vieler Datensätze (Anzeige an der Projektzeile und im Sync-Status) */
  readonly progress: SyncProgressTracker
  private lastFocusSync = 0
  /** Uhr des Abgleichs (siehe clock.ts) */
  readonly now: Clock
  /** Live-Kanal: Wartezeit bis zum nächsten Verbindungsversuch (wächst bei Fehlschlägen, Tests setzen kleiner) */
  liveRetryMs = { min: 2_000, max: 60_000 }
  private liveFails = 0
  /** Live-Kanal: Anmeldung abgelehnt (Sitzung beendet, Gerät widerrufen) – erst nach erfolgreichem Abgleich neu versuchen */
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
      // Anhänge und Dateien von Designs – vor den Yjs-Einträgen, damit deren Verweise beim Lesen schon da sind
      uploadFiles: async (objectId, projectId) => {
        await this.files.uploadFor(objectId, projectId)
        await this.designAssets
          .prepare(projectId)
          .then(() => this.designAssets.upload(objectId, projectId))
          .catch((e) => console.warn('[sync] Dateien von Designs nicht abgelegt:', e instanceof Error ? e.message : e))
      }
    })
  }

  private storeMode(): boolean {
    return this.storage().mode === 'storage'
  }

  /** Übertragungen von Anhängen (Fortschritt, Abbruch, Wiederholen) */
  transfers(opts: { projectId?: string; recent?: boolean } = {}): SyncTransfer[] {
    return this.files.list(opts)
  }
  cancelTransfer(id: string): Promise<boolean> {
    return this.files.cancel(id)
  }
  retryTransfer(id: string): boolean {
    return this.files.retry(id)
  }

  // ---------- Zustand ----------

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

  /** Adresse des aktiven Servers oder null (Nur lokal / Cloud noch nicht verfügbar) */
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
    const msg = e instanceof SyncHttpError || e instanceof Error ? e.message : 'Unbekannter Fehler'
    throw new Error(msg)
  }

  private api(): SyncClient {
    const url = this.serverUrl()
    if (!url) throw new Error('Kein Server eingestellt')
    if (!this.client || this.client.base !== url) {
      this.client = new SyncClient(url)
      this.client.setClock(this.now)
    }
    this.client.setToken(vaultGet(this.deps.repo, 'token'))
    this.client.setDevice(this.account()?.deviceId ?? null)
    return this.client
  }

  /** Nacheinander ausführen (Abgleich und Einrichten nie gleichzeitig) */
  private serial<T>(job: () => Promise<T>): Promise<T> {
    const run = this.chain.then(job, job)
    this.chain = run.catch(() => undefined)
    return run
  }

  // ---------- Speicherort ----------

  async checkServer(raw: string): Promise<string | null> {
    try {
      await new SyncClient(normalizeServerUrl(raw), null, null, 8000).info()
      return null
    } catch (e) {
      return e instanceof Error ? e.message : SERVER_UNREACHABLE
    }
  }

  async setStorage(next: StorageSetting): Promise<SyncStatus> {
    const mode: StorageMode = (['local', 'storage', 'server', 'cloud'] as const).includes(next.mode) ? next.mode : 'local'
    const s: StorageSetting = mode === 'server' ? { mode: 'server', url: next.url ? normalizeServerUrl(next.url) : null } : { mode, url: null }
    if (s.mode === 'server' && !s.url) throw new Error('Bitte die Adresse des Servers eintragen')
    if (s.mode === 'cloud' && !this.deps.cloudUrl) throw new Error(`${PRODUCT_NAME} Cloud ist noch nicht verfügbar`)
    if (s.mode === 'server') await new SyncClient(s.url!, null, null, 8000).info().catch((e) => this.fail(e))
    const before = this.serverUrl()
    const prevMode = this.storage().mode
    const nextUrl = s.mode === 'server' ? s.url : s.mode === 'cloud' ? (this.deps.cloudUrl ?? null) : null
    // Wechsel weg vom bisherigen Server: dort die Anmeldung beenden (nur bei dieser bewussten Aktion, nie beim Start)
    if (before && nextUrl !== before) await this.endSession()
    // Umzug: was bisher abgeglichen wurde, schaltet sich am neuen Ort von selbst wieder ein; der alte Ort bleibt unverändert
    if (prevMode !== s.mode) this.noteMigration(prevMode, s.mode)
    this.deps.repo.setSetting(STORAGE_KEY, s)
    // Anderer Server oder anderer Speicherort: Anmeldung gilt nicht mehr (Daten auf diesem Gerät bleiben vollständig)
    if (this.serverUrl() !== before || prevMode !== s.mode) this.disconnect()
    this.error = null
    this.start()
    this.changed()
    return this.status()
  }

  /** Vor einem Wechsel des Speicherorts festhalten, welche Projekte bisher abgeglichen wurden (und welcher Speicher der alte war) */
  private noteMigration(from: StorageMode, to: StorageMode): void {
    const ids = (this.deps.repo.db.prepare("SELECT local_id FROM sync_objects WHERE active = 1 AND local_kind = 'project'").all() as { local_id: string }[]).map((r) => r.local_id)
    const prev = readMigration(this.deps.repo)
    const projects = [...new Set([...(prev && !prev.enabled ? prev.projects : []), ...ids])]
    const old = (from === 'storage' ? this.store.rememberOld() : null) ?? prev?.old ?? null
    if (!projects.length && !old) return writeMigration(this.deps.repo, null)
    // Auch über „Nur lokal“ hinweg: die Liste wartet, bis ein neuer Ort bereit ist
    writeMigration(this.deps.repo, { from: prev && !prev.enabled ? prev.from : from, projects, old, enabled: false, at: new Date().toISOString() })
  }

  /** Neuer Ort bereit: die mitgebrachten Projekte dort einschalten (einmal; lokal ist ohnehin alles da) */
  private async adoptMigration(): Promise<void> {
    const m = readMigration(this.deps.repo)
    if (!m || m.enabled || this.phase() !== 'ready') return
    writeMigration(this.deps.repo, { ...m, enabled: true })
    for (const id of m.projects) {
      if (!this.deps.repo.db.prepare('SELECT 1 FROM projects WHERE id = ?').get(id)) continue
      await this.setProject(id, true).catch((e) => console.warn('[sync] Umzug: Projekt nicht eingeschaltet:', e instanceof Error ? e.message : e))
    }
  }

  /** Umzug: alten Speicher leeren („Nur Speicher“, nur auf ausdrücklichen Wunsch) */
  async migrationClearOld(): Promise<SyncStatus> {
    await this.store.clearOld(this.storage().mode)
    const m = readMigration(this.deps.repo)
    if (m) writeMigration(this.deps.repo, m.enabled || !m.projects.length ? null : { ...m, old: null })
    this.changed()
    return this.status()
  }

  /** Umzug: Hinweis schließen; der alte Ort bleibt, wie er ist */
  migrationDismiss(): SyncStatus {
    writeMigration(this.deps.repo, null)
    this.store.dropOld()
    this.changed()
    return this.status()
  }

  // ---------- Nur Speicher ----------

  /** Ordner oder Bucket verbinden (stellt dabei auf „Nur Speicher“ um) */
  async storeConnect(t: StoreTargetInput): Promise<SyncStatus> {
    if (this.storeMode() && this.store.phase() === 'ready') throw new Error('Dieses Gerät ist schon mit einem Speicher verbunden – erst trennen')
    if (!this.storeMode()) await this.setStorage({ mode: 'storage', url: null })
    await this.store.connect(t)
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

  /** App kommt in den Vordergrund: bei „Nur Speicher“ gleich lesen (höchstens alle 5 s) */
  focused(): void {
    if (!this.storeMode() || this.phase() !== 'ready' || this.stopped || Date.now() - this.lastFocusSync < 5000) return
    this.lastFocusSync = Date.now()
    void this.syncNow()
  }

  // ---------- Anmeldung ----------

  async requestCode(email: string): Promise<void> {
    const e = email.trim()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new Error('Bitte eine gültige E-Mail-Adresse eintragen')
    const p = await this.api().req<AuthPending>('POST', '/v1/auth/email', { email: e }).catch((x) => this.fail(x))
    this.pending = { pending: p.pending, email: e }
    this.changed()
  }

  async verifyCode(code: string): Promise<SyncStatus> {
    if (!this.pending) throw new Error('Bitte zuerst einen Code anfordern')
    const s = await this.api()
      .req<AuthSession>('POST', '/v1/auth/verify', { pending: this.pending.pending, code: code.replace(/\s+/g, '') })
      .catch((x) => this.fail(x))
    this.pending = null
    await this.adoptSession(s)
    return this.status()
  }

  /** Anmeldewege des eingestellten Servers ('email', 'oidc' …) */
  async authMethods(): Promise<ServerInfo['auth']> {
    const i = await this.api().info().catch((x) => this.fail(x))
    return Array.isArray(i.auth) ? i.auth : ['email']
  }

  /** „Mit Firmenkonto anmelden“: Vorgang anlegen, Browser öffnen. Die App zeigt den Code; die Person tippt ihn nach der
   *  Anmeldung beim Anbieter auf der Seite des Servers ein – nur dann gibt der Server die Sitzung an dieses Gerät. */
  async oidcStart(): Promise<{ url: string; userCode: string }> {
    const base = this.serverUrl()
    if (!base) throw new Error('Kein Server eingestellt')
    const b = await this.api().req<OidcBegin>('POST', '/v1/auth/oidc/begin').catch((x) => this.fail(x))
    // nur Adressen des eingestellten Servers öffnen – nie ein beliebiges Ziel, das ein Server vorgibt
    let target: URL
    try {
      target = new URL(b.url)
    } catch {
      throw new Error('Der Server liefert keine gültige Anmeldeadresse')
    }
    if (target.origin !== new URL(base).origin || !target.pathname.endsWith('/v1/auth/oidc/start'))
      throw new Error('Die Anmeldeadresse des Servers passt nicht zur eingestellten Adresse (PUBLIC_URL prüfen)')
    // Ablauf nach der Uhr des Servers, umgerechnet auf die eigene: eine vorgehende Geräte-Uhr bricht sonst sofort ab
    const exp = Date.parse(b.expiresAt)
    this.oidc = { poll: b.poll, expiresAt: Number.isFinite(exp) ? exp + (this.client?.skewMs ?? 0) : this.now() + 10 * 60_000 }
    if (this.deps.openExternal) await this.deps.openExternal(target.toString())
    return { url: target.toString(), userCode: b.userCode }
  }

  /** Abholen (die Oberfläche ruft das alle 2 s): done = angemeldet; Fehler beenden den Vorgang */
  async oidcPoll(): Promise<{ done: boolean }> {
    const o = this.oidc
    if (!o) throw new Error('Keine Anmeldung über das Firmenkonto offen')
    if (this.now() > o.expiresAt) {
      this.oidc = null
      throw new Error(`Anmeldung abgelaufen – bitte neu starten${clockHint(this.clockSkew())}`)
    }
    let r: OidcPollResult
    try {
      r = await this.api().req<OidcPollResult>('POST', '/v1/auth/oidc/poll', { poll: o.poll })
    } catch (x) {
      // vorübergehend nicht erreichbar (auch Neustart hinter einem Proxy): weiter warten – der Vorgang liegt in der
      // Datenbank des Servers. Alles andere (abgelehnt, abgelaufen) beendet ihn.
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

  /** „Abbrechen“: Vorgang auch auf dem Server beenden, damit ein noch offener Browser-Tab oder ein weitergegebener
   *  Anmeldelink nichts mehr freigibt. Ist der Server nicht erreichbar, verfällt der Vorgang dort von selbst. */
  async oidcCancel(): Promise<void> {
    const o = this.oidc
    this.oidc = null
    if (!o || !this.serverUrl()) return
    await this.api()
      .req('POST', '/v1/auth/oidc/cancel', { poll: o.poll })
      .catch((x: unknown) => console.warn('[sync] Abbruch der Firmenkonto-Anmeldung nicht beim Server angekommen:', x instanceof Error ? x.message : x))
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
    // Liegt hier schon der passende Schlüssel (z. B. erneute Anmeldung), gleich weiter
    const local = vaultGet(this.deps.repo, 'identity')
    if (local && s.account.identity) {
      const id = await importIdentity(local).catch(() => null)
      if (!id || (await identityId(id.signPublic)) !== s.account.identity.id) vaultSet(this.deps.repo, 'identity', null)
    }
    // Bekanntes Gerät nach neuer Anmeldung: mit Geräte-Schlüssel nachweisen, dass die Anmeldung zu ihm gehört
    if (sameAccount && prev.deviceId) await this.serial(() => this.rebindDevice())
    this.changed()
    if (this.phase() === 'ready') this.start()
  }

  // ---------- Schlüssel einrichten ----------

  async createKey(): Promise<{ words: string[] }> {
    if (this.phase() !== 'needs_setup') throw new Error('Für dieses Konto gibt es schon einen Schlüssel')
    if (this.recovery) wipe(this.recovery.entropy)
    const r = await createRecovery()
    this.recovery = { entropy: r.entropy, words: r.words }
    return { words: r.words.split(' ') }
  }

  cancelKey(): void {
    if (this.recovery) wipe(this.recovery.entropy)
    this.recovery = null
  }

  /** Wörter für das Wiederherstellungs-Kit (nur solange das Einrichten offen ist) */
  recoveryWords(): string[] | null {
    return this.recovery ? this.recovery.words.split(' ') : null
  }

  async confirmKey(check: Record<number, string>): Promise<SyncStatus> {
    const r = this.recovery
    if (!r) throw new Error('Bitte den Schlüssel neu erzeugen')
    const words = r.words.split(' ')
    const idx = Object.keys(check).map(Number)
    if (idx.length < 3 || idx.some((i) => !(i >= 0 && i < 24) || normalizeWords(check[i] ?? '') !== words[i])) throw new Error('Die Wörter stimmen nicht – bitte noch einmal vergleichen')
    return this.serial(async () => {
      try {
        const id = await deriveIdentity(r.entropy)
        // Nur Speicher: Speicher anlegen und dieses Gerät eintragen – kein Server, kein Konto
        if (this.storeMode()) {
          await this.store.create(id)
          this.changed()
          this.start()
          return this.status()
        }
        const pub = { id: await identityId(id.signPublic), boxPublic: b64(id.boxPublic), signPublic: b64(id.signPublic) }
        await this.api().req('PUT', '/v1/me/identity', pub).catch((x) => this.fail(x))
        this.storeIdentity(id, pub.id)
        // Privater Bereich: Kennung und Schlüssel aus dem Personen-Schlüssel abgeleitet (der Server bekommt ihn nur verschlossen)
        await this.privateSpace()
        await this.registerDevice(id)
      } finally {
        // Der Wiederherstellungs-Schlüssel bleibt nirgends liegen – auch nicht, wenn ein Schritt scheitert
        wipe(r.entropy)
        this.recovery = null
      }
      this.changed()
      this.start()
      return this.status()
    })
  }

  async restore(words: string): Promise<SyncStatus> {
    if (this.phase() !== 'needs_key') throw new Error('Dieses Gerät braucht gerade keinen Schlüssel')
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
      if (!me.identity || me.identity.id !== pid) throw new Error('Diese Wörter gehören nicht zu diesem Konto')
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
    if (!raw) throw new Error('Auf diesem Gerät liegt kein Schlüssel')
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
        // Nur wenn der Server das Gerät ablehnt, neu anmelden; Netz- oder Serverfehler: Gerät behalten, später erneut
        if (!(e instanceof SyncHttpError && [401, 403, 409].includes(e.status))) this.fail(e)
      }
    }
    // Gerät widerrufen oder unbekannt: als neues Gerät anmelden, sobald der Schlüssel da ist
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

  // ---------- Kopplung ----------

  async pairStart(): Promise<{ text: string }> {
    if (this.phase() !== 'needs_key') throw new Error('Dieses Gerät ist schon eingerichtet')
    if (this.storeMode()) return { text: await this.store.pairStart() }
    const p = await startPairing(this.serverUrl()!)
    await this.api().req('POST', '/v1/pairing', { pairingId: p.offer.pairingId }).catch((x) => this.fail(x))
    this.pairCancel()
    this.pairing = { secret: p.secret, offer: p.offer, code: null, confirmed: false }
    return { text: p.text }
  }

  /** Neues Gerät: Mensch hat den Code auf beiden Geräten verglichen */
  pairConfirm(): boolean {
    if (this.storeMode()) return this.store.pairConfirm()
    if (!this.pairing?.code) throw new Error('Noch kein Code zum Vergleichen')
    this.pairing.confirmed = true
    return true
  }

  pairCancel(): void {
    if (this.pairing) wipe(this.pairing.secret.secretKey, this.pairing.secret.nonce)
    this.pairing = null
    this.store.pairCancel()
  }

  /** Neues Gerät: erst Zufallszahl des alten Geräts abwarten und eigene aufdecken (→ Code), dann die Antwort */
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
    // Auch hier bestätigt der Mensch den Code, bevor eine Antwort übernommen wird (sonst könnte ein Server eine eigene unterschieben)
    if (!p.confirmed) return { done: false, code: p.code }
    let ans: PairingAnswer
    try {
      ans = await this.api().req<PairingAnswer>('GET', `/v1/pairing/${p.offer.pairingId}/answer`)
    } catch (e) {
      if (notYet(e)) return { done: false, code: p.code }
      this.fail(e)
    }
    const payload = await openPairing(p.secret, ans.sealed).catch(() => this.fail(new Error('Antwort des anderen Geräts ließ sich nicht öffnen')))
    this.pairCancel()
    const id = await importIdentity(payload.identity).catch(() => this.fail(new Error('Der Schlüssel vom anderen Gerät ist beschädigt')))
    const pid = await identityId(id.signPublic)
    const a = this.account()
    if (a && (a.id !== payload.account.id || (a.identityId && a.identityId !== pid))) throw new Error('Das andere Gerät gehört zu einem anderen Konto')
    vaultSet(this.deps.repo, 'token', payload.token)
    this.setAccount({ id: payload.account.id, email: payload.account.email, server: this.serverUrl()!, identityId: pid, deviceId: null, lastSyncAt: null })
    this.storeIdentity(id, pid)
    await this.serial(() => this.registerDevice(id))
    this.changed()
    this.start()
    return { done: true, code: null }
  }

  /** Altes Gerät: Zufallszahl schicken, dann auf das Aufdecken warten; Code erst danach (null = noch nicht) */
  async pairInspect(text: string): Promise<{ code: string | null; server: string }> {
    if (this.phase() !== 'ready') throw new Error('Dieses Gerät ist noch nicht eingerichtet')
    if (this.storeMode()) return this.store.pairInspect(text)
    const o = decodeOffer(text)
    if (o.server !== this.serverUrl()) throw new Error('Das andere Gerät nutzt einen anderen Server')
    let ins = this.inspecting
    if (!ins || ins.offer.pairingId !== o.pairingId || ins.offer.commit !== o.commit) {
      const nonce = await pairingNonce()
      await this.api()
        .req('PUT', `/v1/pairing/${o.pairingId}/challenge`, { nonce })
        .catch((e) => this.fail(e instanceof SyncHttpError && e.status === 409 ? new Error('Diese Kopplung wurde schon begonnen – auf dem neuen Gerät bitte neu starten') : e))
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
      throw new Error('Die Kopplung wurde unterwegs verändert – bitte nicht freigeben und auf dem neuen Gerät neu starten')
    }
    ins.code = await pairingCode(o, rev.nonce, ins.nonce)
    return { code: ins.code, server: o.server }
  }

  async pairApprove(text: string): Promise<boolean> {
    if (this.phase() !== 'ready') throw new Error('Dieses Gerät ist noch nicht eingerichtet')
    if (this.storeMode()) return this.store.pairApprove(text)
    const o = decodeOffer(text)
    if (o.server !== this.serverUrl()) throw new Error('Das andere Gerät nutzt einen anderen Server')
    const ins = this.inspecting
    if (!ins || ins.offer.pairingId !== o.pairingId || ins.offer.commit !== o.commit || !ins.code) throw new Error('Erst die Codes auf beiden Geräten vergleichen')
    this.inspecting = null
    const id = await this.loadIdentity()
    const s = await this.api().req<AuthSession>('POST', '/v1/auth/session', {}).catch((x) => this.fail(x))
    const sealed = await sealPairing(o, { identity: exportIdentity(id), token: s.token, account: { id: s.account.id, email: s.account.email } })
    await this.api().req('PUT', `/v1/pairing/${o.pairingId}/answer`, { sealed }).catch((x) => this.fail(x))
    return true
  }

  // ---------- Geräte ----------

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
    if (id === this.account()?.deviceId) throw new Error('Dieses Gerät meldest du über „Abmelden“ ab')
    await this.api().req('DELETE', `/v1/devices/${encodeURIComponent(id)}`).catch((x) => this.fail(x))
    this.changed()
    return true
  }

  async signOut(): Promise<SyncStatus> {
    // Nur Speicher: nur dieses Gerät löst sich; der Speicher und die anderen Geräte bleiben unverändert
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

  /** Anmeldung auf dem Server beenden (höchstens ein paar Sekunden; offline bleibt sie dort bis zum Ablauf) */
  private async endSession(): Promise<void> {
    if (!vaultGet(this.deps.repo, 'token')) return
    await Promise.race([this.api().req('DELETE', '/v1/auth/session').catch(() => undefined), new Promise((r) => setTimeout(r, 4000))])
  }

  /** Verbindung und Geheimnisse dieses Geräts lösen; Projekte, Threads und Nachrichten bleiben vollständig */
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
    // Sperre eines vorgemerkten Cloud-Kontos gilt nicht für den nächsten Speicherort (etwa „Nur Speicher“)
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

  // ---------- Bereiche und Objekte ----------

  private async privateSpace(): Promise<{ id: string; key: Uint8Array }> {
    if (this.spaceCache) return this.spaceCache
    const id = await this.loadIdentity()
    const own = await privateSpaceOf(id)
    // Nur Speicher: kein Server, der Bereich ist rein abgeleitet
    if (this.storeMode()) return (this.spaceCache = own)
    // Was der Server als Schlüssel liefert, zählt nicht: nur ob der abgeleitete Bereich dort schon angelegt ist
    const spaces = await this.refreshSpaces()
    if (!spaces.some((x) => x.id === own.id && x.kind === 'private')) {
      await this.api().req('POST', '/v1/spaces', { id: own.id, kind: 'private', sealedKey: await sealForPerson(id.boxPublic, own.key) }).catch((x) => this.fail(x))
      this.spaceStates.set(own.id, { id: own.id, kind: 'private', role: 'owner', sealedKey: '', keyVersion: 1, createdAt: new Date().toISOString() })
    }
    this.spaceCache = own
    return own
  }

  /** Bereiche neu holen (Rolle, Version, Freigabe); für Teilen und Organisationen öffentlich */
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

  /** Bestätigte Sicherheitscodes (Konto → Person) */
  verified(): VerifiedMap {
    return this.deps.repo.getSetting<VerifiedMap>(VERIFIED_KEY, {})
  }

  /** Festgehaltene Aussteller von Freigaben eines Bereichs (signPublic) – Personen, deren Schlüssel dieses Gerät dort angenommen hat */
  grantPins(spaceId: string): string[] {
    return this.deps.repo.getSetting<Record<string, string[]>>(GRANT_PINS_KEY, {})[spaceId] ?? []
  }

  /** Liegt der Bereichs-Schlüssel dieser Version hier schon (Zwischenspeicher oder Tresor)? */
  hasSpaceKey(spaceId: string, version: number): boolean {
    return this.spaceKeys.has(`${spaceId}:${version}`) || this.storedSpaceKey(spaceId, version) !== null
  }

  /** Geprüften Bereichs-Schlüssel merken (selbst erzeugt, gewechselt oder per gültiger Freigabe angenommen) */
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
   * Bereichs-Schlüssel: der private wird abgeleitet; fremde nur mit geprüfter, signierter Freigabe (keyring.acceptGrant)
   * oder wenn dieses Gerät ihn selbst erzeugt bzw. schon einmal geprüft hat. version fehlt = aktuelle.
   */
  async spaceKey(spaceId: string, version?: number): Promise<Uint8Array> {
    const p = await this.privateSpace()
    if (p.id === spaceId) return p.key
    // Nur Speicher kennt nur den eigenen privaten Bereich (Teilen gibt es dort nicht)
    if (this.storeMode()) throw new Error('Unbekannter Bereich')
    let st = this.spaceStates.get(spaceId)
    if (!st) st = (await this.refreshSpaces()).find((x) => x.id === spaceId)
    const v = version ?? st?.keyVersion
    if (v === undefined) throw new Error('Unbekannter Bereich')
    const hit = this.spaceKeys.get(`${spaceId}:${v}`) ?? this.storedSpaceKey(spaceId, v)
    if (hit) {
      this.spaceKeys.set(`${spaceId}:${v}`, hit)
      return hit
    }
    if (!st || v !== st.keyVersion || !st.grant) throw new Error('Für diesen Bereich liegt hier kein Schlüssel')
    const me = await this.loadIdentity()
    const a = this.account()!
    const verified = new Map(Object.values(this.verified()).map((x) => [x.identity, x.signPublic]))
    const pins = this.deps.repo.getSetting<Record<string, string[]>>(GRANT_PINS_KEY, {})
    const pinned = pins[spaceId] ? new Set(pins[spaceId]) : null
    const key = await acceptGrant(me, a.id, st, st.grant, { self: a.identityId ?? '', verified, pinned })
    if (!key) {
      throw new Error(
        pinned
          ? 'Neuer Schlüssel von einer Person, die hier nicht bestätigt ist – erst ihren Sicherheitscode vergleichen'
          : 'Die Freigabe für diesen Bereich ist nicht gültig signiert'
      )
    }
    // Aussteller festhalten: künftige Schlüsselwechsel nur von ihm oder bestätigten Personen
    if (!pinned?.has(st.grant.grantedBySign)) this.deps.repo.setSetting(GRANT_PINS_KEY, { ...pins, [spaceId]: [...(pins[spaceId] ?? []), st.grant.grantedBySign] })
    this.rememberSpaceKey(spaceId, v, key)
    return key
  }

  private keyMap(objectId: string): Map<number, Uint8Array> {
    let m = this.keys.get(objectId)
    if (!m) this.keys.set(objectId, (m = new Map()))
    return m
  }

  /** Inhalts-Schlüssel eines Objekts für eine Version merken (samt mitgetragener Vorgänger) */
  setContentKey(objectId: string, version: number, key: Uint8Array, prev: Record<number, Uint8Array> = {}): void {
    // Eigene Kopien: dropContentKeys wischt, was hier liegt – nie ein Feld, das der Aufrufer noch benutzt
    const m = this.keyMap(objectId)
    m.get(version)?.fill(0)
    m.set(version, key.slice())
    for (const [v, k] of Object.entries(prev)) if (!m.has(Number(v))) m.set(Number(v), k.slice())
  }

  /** Alles neu senden (nach frischem Inhalts-Schlüssel): Nachrichten, Threads, Projekt und den ganzen Stand der Docs/Designs */
  resendAll(objectId: string): void {
    this.deps.repo.db.prepare('DELETE FROM sync_pushed WHERE object_id = ?').run(objectId)
    this.collab.reseed(objectId)
  }

  /** Objekt-Schlüssel verwerfen (nach Verschieben oder Schlüsselwechsel neu holen) */
  dropContentKeys(objectId: string): void {
    for (const k of this.keys.get(objectId)?.values() ?? []) wipe(k)
    this.keys.delete(objectId)
    for (const m of [...this.keyMisses]) if (m.startsWith(objectId + ':')) this.keyMisses.delete(m)
  }

  /** Aktuelle Version eines Bereichs (privat ohne Versionen: 1) */
  spaceVersion(spaceId: string): number {
    return this.spaceStates.get(spaceId)?.keyVersion ?? 1
  }

  /** Alle bekannten Inhalts-Schlüssel eines Objekts; holt fehlende (aktuelle Hülle, dann /keys) */
  async contentKeys(row: ObjectRow, want?: number): Promise<Map<number, Uint8Array>> {
    const m = this.keyMap(row.object_id)
    const cur = this.spaceVersion(row.space_id)
    if (!m.has(cur)) {
      try {
        const b = await unwrapContentKey(await this.spaceKey(row.space_id), row.object_id, row.wrapped_key)
        this.setContentKey(row.object_id, cur, b.key, b.prev)
      } catch {
        /* Hülle passt nicht (mehr) zur aktuellen Version: über /keys */
      }
    }
    const miss = `${row.object_id}:${want ?? cur}:${cur}`
    if (((want !== undefined && !m.has(want)) || !m.has(cur)) && !this.keyMisses.has(miss) && !this.storeMode()) {
      // Je Objekt und Version höchstens einmal nachfragen (sonst eine Anfrage je unlesbarem Eintrag)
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
          /* ältere Version ohne Bereichs-Schlüssel: steckt ggf. als Vorgänger im neueren */
        }
      }
    }
    if (!m.size) throw new Error('Kein Inhalts-Schlüssel für dieses Objekt')
    return m
  }

  /** Aktueller Inhalts-Schlüssel samt Version (zum Schreiben) */
  async currentContentKey(row: ObjectRow): Promise<{ key: Uint8Array; version: number }> {
    const version = this.spaceVersion(row.space_id)
    const k = (await this.contentKeys(row, version)).get(version)
    if (!k) throw new Error('Der aktuelle Inhalts-Schlüssel fehlt')
    return { key: k, version }
  }

  objectRow(projectId: string): ObjectRow | null {
    return (this.deps.repo.db.prepare("SELECT * FROM sync_objects WHERE local_kind = 'project' AND local_id = ?").get(projectId) as ObjectRow | undefined) ?? null
  }

  objectRowsIn(spaceId: string): ObjectRow[] {
    return this.deps.repo.db.prepare('SELECT * FROM sync_objects WHERE space_id = ?').all(spaceId) as ObjectRow[]
  }

  /** Objekt ist in einen anderen Bereich gewandert bzw. hat eine neue Hülle */
  moveObjectRow(objectId: string, spaceId: string, wrappedKey: string): void {
    this.deps.repo.db.prepare('UPDATE sync_objects SET space_id = ?, wrapped_key = ?, active = 1 WHERE object_id = ?').run(spaceId, wrappedKey, objectId)
  }

  /** Seit wann dieses Projekt nicht mehr geteilt ist (Konto aus dem Bereich entfernt); null = nicht betroffen */
  lostAccess(projectId: string): string | null {
    return this.deps.repo.getSetting<Record<string, string>>(LOST_KEY, {})[projectId] ?? null
  }

  private setLost(projectId: string, at: string | null): void {
    const all = { ...this.deps.repo.getSetting<Record<string, string>>(LOST_KEY, {}) }
    if (at) all[projectId] = at
    else delete all[projectId]
    this.deps.repo.setSetting(LOST_KEY, all)
  }

  /** Geteilter Bereich nicht mehr erreichbar: Projekt bleibt lokal, wird nicht mehr abgeglichen und gekennzeichnet */
  private markLost(o: Pick<ObjectRow, 'object_id' | 'local_kind' | 'local_id'>): void {
    this.deps.repo.db.prepare('UPDATE sync_objects SET active = 0 WHERE object_id = ?').run(o.object_id)
    this.dropContentKeys(o.object_id)
    if (o.local_kind === 'project' && !this.lostAccess(o.local_id)) this.setLost(o.local_id, new Date().toISOString())
  }

  /**
   * „Als eigenes Projekt behalten“: Kennzeichnung weg und Zuordnung zum alten Bereich lösen. Danach ist es ein
   * gewöhnliches lokales Projekt (wieder abgleichen legt es neu im eigenen Bereich an).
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

  /** Zuordnung lösen (Verlassen): Projekt bleibt lokal als Kopie, wird nicht mehr abgeglichen */
  forgetObject(objectId: string): void {
    this.deps.repo.db.prepare('DELETE FROM sync_objects WHERE object_id = ?').run(objectId)
    this.deps.repo.db.prepare('DELETE FROM sync_pushed WHERE object_id = ?').run(objectId)
    this.collab.forget(objectId)
    this.dropContentKeys(objectId)
  }

  /** Für Teilen/Organisationen: angemeldetes Konto mit Personen-Schlüssel */
  async me(): Promise<{ account: string; email: string; identityId: string; identity: Identity }> {
    if (this.phase() !== 'ready') throw new Error('Erst Speicherort und Schlüssel einrichten')
    const a = this.account()!
    return { account: a.id, email: a.email, identityId: a.identityId ?? '', identity: await this.loadIdentity() }
  }

  /** HTTP-Zugang für die Dienste (nur wenn eingerichtet) */
  http(): SyncClient {
    if (this.phase() !== 'ready') throw new Error('Erst Speicherort und Schlüssel einrichten')
    return this.api()
  }

  /** Nacheinander mit dem Abgleich ausführen */
  run<T>(job: () => Promise<T>): Promise<T> {
    return this.serial(job)
  }

  /** Live-Meldungen zu Bereichen, Organisationen und Abo */
  onLive(fn: (m: LiveShareMessage) => void): void {
    this.liveListeners.push(fn)
  }

  /** Raum-Nachrichten des Live-Kanals (und hello/room.reset für Neuverbinden bzw. Abbruch) */
  onLiveRoom(fn: (m: Record<string, unknown>) => void): void {
    this.roomListeners.push(fn)
  }

  /** Kann der Live-Kanal das gerade (offen und vom Server gemeldet)? */
  liveHas(feature: string): boolean {
    return !!this.socket && this.socket.readyState === 1 && this.liveFeatures.includes(feature)
  }

  /** Nachricht über den Live-Kanal; false = nicht verbunden */
  liveSend(m: object): boolean {
    const ws = this.socket
    if (!ws || ws.readyState !== 1) return false
    ws.send(JSON.stringify(m))
    return true
  }

  /** Objekt und aktueller Inhalts-Schlüssel eines abgeglichenen Projekts (null: nicht abgeglichen) */
  async roomContext(projectId: string): Promise<{ objectId: string; key: Uint8Array; version: number } | null> {
    const row = this.objectRow(projectId)
    if (!row?.active) return null
    const { key, version } = await this.currentContentKey(row)
    return { objectId: row.object_id, key, version }
  }

  /** Inhalts-Schlüssel einer bestimmten Version (Empfang) */
  async roomKey(objectId: string, version: number): Promise<Uint8Array | null> {
    const row = this.deps.repo.db.prepare('SELECT * FROM sync_objects WHERE object_id = ?').get(objectId) as ObjectRow | undefined
    if (!row) return null
    return (await this.contentKeys(row, version).catch(() => new Map<number, Uint8Array>())).get(version) ?? null
  }

  /** Stufe eines Kontos an einer Seite: Rolle im Bereich, gesenkt durch Einschränkungen am Artefakt (view/interact/admin) */
  async roomLevelOf(objectId: string, account: string, designDoc: DocKey): Promise<'view' | 'interact' | 'admin'> {
    const row = this.deps.repo.db.prepare('SELECT * FROM sync_objects WHERE object_id = ?').get(objectId) as ObjectRow | undefined
    if (!row) return 'view'
    const role = (await this.memberDir(row.space_id).catch(() => new Map<string, { role: string }>())).get(account)?.role
    // privater Bereich: nur eigene Geräte
    if (!role) return account === this.account()?.id ? 'admin' : 'view'
    if (role === 'owner' || role === 'admin') return 'admin'
    if (role !== 'editor') return 'view'
    const tag = await this.tagFor(objectId, designDoc)
    const restricted = (this.rights.get(objectId) ?? []).some((r) => r.tag === tag && (r.account === account || r.account === ARTIFACT_ALL))
    return restricted ? 'view' : 'interact'
  }

  /** Nach jedem erfolgreichen Abgleich (z. B. Schlüsselwechsel, Freigaben an wartende Mitglieder) */
  onSynced(fn: () => Promise<void>): void {
    this.syncListeners.push(fn)
  }

  /** Projekt für den Abgleich einschalten, falls noch nicht geschehen, und seine Zuordnung liefern */
  async ensureObject(projectId: string): Promise<ObjectRow> {
    const row = this.objectRow(projectId)
    if (!row || !row.active) await this.setProject(projectId, true)
    const r = this.objectRow(projectId)
    if (!r) throw new Error('Projekt konnte nicht abgeglichen werden')
    return r
  }

  async setProject(projectId: string, on: boolean): Promise<SyncStatus> {
    if (this.phase() !== 'ready') throw new Error('Erst den Speicherort einrichten')
    const db = this.deps.repo.db
    const row = db.prepare("SELECT * FROM sync_objects WHERE local_kind = 'project' AND local_id = ?").get(projectId) as ObjectRow | undefined
    if (!on) {
      // Aus: dieses Gerät gleicht nicht mehr ab; nichts wird gelöscht, weder hier noch auf anderen Geräten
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
      if (!p) throw new Error('Projekt nicht gefunden')
      await this.serial(async () => {
        // Doppelklick: der zweite Aufruf findet die Zeile des ersten
        if (db.prepare("SELECT 1 FROM sync_objects WHERE local_kind = 'project' AND local_id = ?").get(projectId)) return
        const space = await this.privateSpace()
        const objectId = 'obj_' + b64(randomBytes(12))
        const key = await newKey()
        const wrappedKey = await seal(space.key, key, `${objectId}/key`)
        const meta = await sealJson(key, { kind: 'project', localId: projectId, name: p.name } satisfies ObjectMeta, `${objectId}/meta`)
        // Nur Speicher: angekündigt wird mit dem nächsten eigenen Segment
        if (!this.storeMode()) await this.api().req('POST', `/v1/spaces/${space.id}/objects`, { id: objectId, kind: 'project', wrappedKey, meta }).catch((x) => this.fail(x))
        this.setContentKey(objectId, this.spaceVersion(space.id), key)
        db.prepare("INSERT INTO sync_objects (object_id, space_id, local_kind, local_id, wrapped_key, active, created_at) VALUES (?, ?, 'project', ?, ?, 1, ?)").run(
          objectId, space.id, projectId, wrappedKey, new Date().toISOString()
        )
        // Hülle eines einzeln geteilten Stücks: ab jetzt nie mehr still auflösen (pieces.ts releaseStale), auch wenn das
        // Sync-Objekt später fehlt (Abmelden, Serverwechsel)
        db.prepare('UPDATE share_pieces SET local = 0 WHERE project_id = ?').run(projectId)
      })
    }
    this.changed()
    // Wieder eingeschaltet: was in der Zwischenzeit kam, wurde übersprungen – Geschichte nachladen, bevor Docs und
    // Designs neu angelegt werden (sonst entstünde ein zweiter, unabhängiger Yjs-Stand)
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

  // ---------- Abgleich ----------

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
        // Bereiche (Rollen, Schlüssel-Versionen) frisch; wessen Bereich nicht mehr erreichbar ist, wird nicht mehr abgeglichen
        await this.refreshSpaces()
        this.members.clear()
        const priv = await this.privateSpace()
        this.deactivateLost(priv.id)
        await this.refreshRights(priv.id)
        // Erst holen, dann senden: eine Änderung vom anderen Gerät kommt an, bevor die eigene (ältere) Fassung sie überholt
        await this.pull()
        await this.push()
        // Anhänge empfangener Nachrichten holen; Fehler dabei stören den übrigen Abgleich nicht (nächster Durchlauf versucht es neu)
        await this.downloadFiles()
        this.error = null
        this.online = true
        const a = this.account()
        if (a) this.setAccount({ ...a, lastSyncAt: new Date().toISOString() })
        // Live-Kanal war abgelehnt (z. B. neue Anmeldung): wieder verbinden
        if (this.liveRejected && !this.stopped) {
          this.liveRejected = false
          this.connectLive()
        }
        // Löschen wurde zurückgenommen: Live-Kanal wieder öffnen
        if (this.deletionPendingAt !== null) {
          this.deletionPendingAt = null
          if (!this.stopped) this.connectLive()
        }
      } catch (e) {
        this.online = false
        if (e instanceof SyncHttpError && e.code === 'deletion_pending') this.markDeletionPending()
        // Nur Meldungen des Servers zeigen; Rohtexte aus Krypto oder Datenbank gehen ins Log
        if (isNoSpace(e)) {
          // Platte voll (Datenbank, Anhänge, Speicher-Ordner): nichts ist halb übernommen, der nächste Abgleich macht weiter
          console.warn('[sync] Kein Platz:', e instanceof Error ? e.message : e)
          this.error = NO_SPACE_MESSAGE
        } else if (e instanceof SyncHttpError) this.error = e.status === 401 ? `Anmeldung abgelaufen – bitte neu anmelden${clockHint(this.clockSkew())}` : e.message
        else if (this.storeMode()) {
          console.warn('[sync] Abgleich über den Speicher fehlgeschlagen:', e instanceof Error ? e.message : e)
          // Eigene Klartext-Meldungen des Speichers (Zugangsdaten, Bucket, Rechte, Uhr) zeigen, sonst der allgemeine Fall
          this.error = e instanceof Error && /Zugriff|Bucket|Zugangsdaten|Ordner|Uhr/.test(e.message) ? `Abgleich fehlgeschlagen – ${e.message}` : 'Abgleich fehlgeschlagen – der Speicher ist gerade nicht erreichbar'
        } else {
          console.warn('[sync] Abgleich fehlgeschlagen:', e instanceof Error ? e.message : e)
          this.error = 'Abgleich fehlgeschlagen – der Server ist nicht erreichbar oder die Daten passen nicht'
        }
      }
    })
    // Umzug: mitgebrachte Projekte am neuen Ort einschalten
    if (!this.error) await this.adoptMigration()
    // Wartung für Teilen/Organisationen (Schlüsselwechsel, Freigaben) – Fehler dort stören den Abgleich nicht
    if (!this.error && !this.storeMode()) {
      for (const fn of this.syncListeners) {
        await fn().catch((e) => console.warn('[sync] Wartung fehlgeschlagen:', e instanceof Error ? e.message : e))
      }
    }
    this.changed()
    return this.status()
  }

  /** Bereiche, in denen dieses Konto nicht mehr Mitglied ist: Projekte bleiben lokal, werden aber nicht mehr abgeglichen */
  private deactivateLost(privateId: string): void {
    const rows = this.deps.repo.db.prepare('SELECT object_id, space_id, local_kind, local_id FROM sync_objects WHERE active = 1').all() as ObjectRow[]
    for (const r of rows) {
      if (r.space_id === privateId || this.spaceStates.has(r.space_id)) continue
      this.markLost(r)
    }
  }

  /** 404 beim Abgleich eines geteilten Objekts: ist der Bereich wirklich weg (Bereiche frisch geholt), gilt es als entfernt */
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
        console.warn('[sync] Anhänge nicht geholt:', e instanceof Error ? e.message : e)
      })
      await this.designAssets.download(r.local_id).catch((e) => {
        if ((e instanceof SyncHttpError && e.status === 401) || isNoSpace(e)) throw e
        console.warn('[sync] Dateien von Designs nicht geholt:', e instanceof Error ? e.message : e)
      })
    }
  }

  /** Eintrags-Kennung mit dem Inhalts-Schlüssel verschlüsselt gehasht: der Server kann keine Vermutung über Inhalte bestätigen */
  private async entryId(r: AnyRecord, key: Uint8Array, objectId?: string): Promise<string> {
    const s = await sodium()
    const hash = b64(s.crypto_generichash(16, recordKey(r), key))
    // Kommentare: eigene Kennung mit der Marke ihres Docs/Designs (der Server setzt „Nur kommentieren“/„Nur lesen“ daran durch)
    if (isCommentType(r.t)) {
      if (!objectId) throw new Error('Kommentar ohne Objekt')
      return commentEntryId(await this.tagFor(objectId, (r as CommentSyncRecord).v.doc), hash)
    }
    return hash
  }

  /** Datensätze eines Projekts samt Kommentaren an abgeglichenen Docs/Designs (Senden, auch „Nur Speicher“) */
  collectRecords(projectId: string, shared: boolean): AnyRecord[] {
    const docs = new Set(listLocal(this.deps.repo, this.deps.dataDir, projectId).map((l) => l.key))
    return [...collectProject(this.deps.repo, projectId, shared), ...collectComments(this.deps.repo, projectId, docs)]
  }

  private async push(): Promise<void> {
    const db = this.deps.repo.db
    const rows = db.prepare("SELECT * FROM sync_objects WHERE active = 1 AND local_kind = 'project'").all() as ObjectRow[]
    const a = this.account()
    const priv = (await this.privateSpace()).id
    // Autorenangaben signieren (Identitäts-Schlüssel); nur nötig, wenn es geteilte Projekte gibt
    let signer: AuthorSigner | undefined
    let cSigner: ReturnType<typeof commentSigner> | undefined
    if (a && rows.some((o) => o.space_id !== priv)) {
      const id = await this.loadIdentity()
      signer = authorSigner(await sodium(), a.id, id.signSecret, id.signPublic)
      cSigner = commentSigner(await sodium(), a.id, a.email, id.signSecret)
    }
    for (const o of rows) {
      const sp = this.spaceStates.get(o.space_id)
      // viewer liest nur: keine Sendeversuche; commenter/guest senden nur Kommentare (der Server nimmt nichts anderes an)
      const full = o.space_id === priv || canWrite(sp?.role)
      if (!full && sp?.role !== 'commenter' && sp?.role !== 'guest') continue
      // Kommentare in geteilten Bereichen: Autor stempeln und signieren (Status/Löschen: wer es gesetzt hat)
      if (o.space_id !== priv && cSigner) stampComments(this.deps.repo, o.local_id, cSigner)
      // Speicher von Live-Seiten: eigene Einträge signieren, bevor sie ins Yjs-Dokument gehen (nur wer schreiben darf)
      if (o.space_id !== priv && a && full) {
        const id = await this.loadIdentity()
        stampStoreRecords(await sodium(), this.deps.repo, o.local_id, a.id, id.signSecret)
      }
      if (!full) {
        await this.pushComments(o)
        continue
      }
      // Geteilte Bereiche: jede Nachricht trägt ihren Autor (andere Personen sehen sie nicht als eigene)
      if (o.space_id !== priv && a) {
        // Nur eigene, noch nie abgeglichene Nachrichten: was von anderen kam, steht schon in sync_pushed
        const seen = new Set((db.prepare("SELECT record_id FROM sync_pushed WHERE object_id = ? AND record_id LIKE 'message:%'").all(o.object_id) as { record_id: string }[]).map((r) => r.record_id.slice(8)))
        stampAuthors(this.deps.repo, o.local_id, { account: a.id, email: a.email }, (id) => !seen.has(id), signer)
      }
      // Angehängte Dateien zuerst hochladen: erst danach trägt die Nachricht die Verweise (meta.files) und geht damit hinaus
      await this.files.uploadFor(o.object_id, o.local_id).catch((e) => {
        if (e instanceof SyncHttpError && e.status === 401) throw e
        console.warn('[sync] Anhänge nicht hochgeladen:', e instanceof Error ? e.message : e)
      })
      const known = new Map(
        (db.prepare('SELECT record_id, hash, at FROM sync_pushed WHERE object_id = ?').all(o.object_id) as { record_id: string; hash: string; at: string }[]).map((r) => [r.record_id, r])
      )
      // Nur, was der Server in dieser Fassung noch nicht hat (neu, geändert, fertig gestreamt, umbenannt)
      const locked = this.lockedDocs(o.local_id)
      const records = this.collectRecords(o.local_id, o.space_id !== priv)
        .filter((r) => known.get(recordId(r))?.hash !== recordHash(r))
        // „Nur lesen“ an einem Artefakt: Kommentare dazu nähme der Server nicht an (der ganze Stapel bekäme 403)
        .filter((r) => !isCommentType(r.t) || locked.get((r as CommentSyncRecord).v.doc) !== 'viewer')
      // Zeitpunkt dieser Fassung: bei konkurrierenden Änderungen gewinnt überall die zuletzt hochgeladene; nie vor der
      // Fassung, die hier schon bekannt ist (Uhr geht nach: die eigene Änderung darf nicht als älter verworfen werden)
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
        // Dateien der Designs erfassen und hochladen: erst danach kennt der Yjs-Inhalt ihre Verweise (holt ein anderes Gerät
        // früher, wartet es auf den Abschluss beim Server)
        await this.designAssets
          .prepare(o.local_id)
          .then(() => this.designAssets.upload(o.object_id, o.local_id))
          .catch((e) => {
            if (e instanceof SyncHttpError && e.status === 401) throw e
            console.warn('[sync] Dateien von Designs nicht hochgeladen:', e instanceof Error ? e.message : e)
          })
        // Docs und Designs: neue lokale Änderungen als Yjs-Updates, danach ggf. verdichten
        this.collab.ingestProject(o.object_id, o.local_id, false, this.lockedDocs(o.local_id))
        await this.pushCrdt(o, a?.email ?? null, pkey)
        await this.compactCrdt(o)
      } catch (e) {
        // Seit dem Holen der Bereiche entfernt: dieses Projekt nicht mehr abgleichen, die übrigen weiter
        if (o.space_id !== priv && (await this.lostDuringSync(o, e))) continue
        throw e
      } finally {
        this.progress.end(pkey)
      }
    }
  }

  /** Nur Kommentare senden (Rolle commenter/guest im Bereich) */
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
   * Eintrags-Kennung für Yjs-Einträge: verdichtbar (Präfix), mit Artefakt-Marke (Rechte je Artefakt, wire-share.ts), der
   * Rest wie bei Datensätzen verschlüsselt gehasht
   */
  private async crdtEntryId(objectId: string, doc: DocKey, update: Uint8Array, key: Uint8Array): Promise<string> {
    const s = await sodium()
    const input = new Uint8Array([...new TextEncoder().encode(`${doc}\n`), ...update])
    const tag = await this.tagFor(objectId, doc)
    const hash = b64(s.crypto_generichash(16, input, key))
    // Admin-Speicher von Live-Seiten: eigenes Präfix, das der Server nur von owner/admin annimmt – nur, wenn er es kennt
    return doc.startsWith('storeadmin:') && (await this.serverHasFeature(SERVER_FEATURE_STORE_ADMIN)) ? storeAdminEntryId(tag, hash) : artifactEntryId(tag, hash)
  }

  /** Eigene Rolle im Bereich: owner oder admin; privater Bereich: immer; Rolle noch unbekannt: nein (lieber nicht senden als ein 403) */
  private isSpaceAdmin(spaceId: string): boolean {
    if (spaceId === this.spaceCache?.id) return true
    const role = this.spaceStates.get(spaceId)?.role
    return role === 'owner' || role === 'admin'
  }

  /** Fähigkeiten des Servers (ServerInfo.features), 10 min zwischengespeichert; nicht erreichbar = keine */
  private features: { at: number; url: string; list: string[] } | null = null
  /** Wie serverHasFeature, aber null, wenn der Server gerade nicht antwortet (statt „kann er nicht“) */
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
      // nur Antworten merken: ein Fehler soll nicht 10 min lang „kann der Server nicht“ bedeuten
      if (!info) return false
      this.features = { at: Date.now(), url, list: Array.isArray(info.features) ? info.features.filter((x): x is string => typeof x === 'string') : [] }
    }
    return this.features.list.includes(f)
  }

  private async sealCrdt(o: ObjectRow, rec: CrdtRecord, update: Uint8Array, key: Uint8Array): Promise<{ id: string; body: string }> {
    const id = await this.crdtEntryId(o.object_id, rec.v.doc, update, key)
    return { id, body: await sealJson(key, rec, `${o.object_id}/${id}`) }
  }

  /** Ausgang der Yjs-Änderungen hochladen (in Teilen nach Größe) */
  private async pushCrdt(o: ObjectRow, by: string | null, pkey?: string): Promise<void> {
    const items: PendingUpdate[] = []
    const locked = this.lockedDocs(o.local_id)
    for (const p of this.collab.outbox(o.object_id)) {
      // Nur lesen/kommentieren an diesem Artefakt: bleibt im Ausgang (der Server nähme es nicht an), bis die Einschränkung fällt
      if (locked.has(p.doc)) continue
      if (p.update.length <= MAX_UPDATE_BYTES) items.push(p)
      else {
        console.warn(`[sync] Änderung an ${p.doc} ist zu groß für einen Eintrag (${p.update.length} Byte) – nicht hochgeladen`)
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

  /** Viele Einträge eines Docs: Momentaufnahme anhängen und die enthaltenen Einträge löschen lassen */
  private async compactCrdt(o: ObjectRow): Promise<void> {
    const locked = this.lockedDocs(o.local_id)
    for (const c of this.collab.compactable(o.object_id, COMPACT_MAX_REMOVE)) {
      if (c.snapshot.length > MAX_UPDATE_BYTES || locked.has(c.doc)) continue
      // Eingeschränkt in diesem Projekt: Verlauf von vor den Artefakt-Marken lehnt der Server beim Verdichten ab
      // (rights.ts) – solche Docs überlässt dieses Gerät Besitzern/Admins, statt jede Runde ein 403 zu holen
      // (die Sperre des Admin-Speichers für Nicht-Admins zählt nicht als Einschränkung – der Server prüft das nicht so)
      if ([...locked.keys()].some((k) => !k.startsWith('storeadmin:')) && c.remove.some((id) => id.startsWith(COMPACTABLE_PREFIX) && crdtTagOf(id) === null)) continue
      // Admin-Speicher (yjs-s) verdichten nur Besitzer/Admins – der Server lehnt es sonst ab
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
        // Älterer Server ohne Verdichten (404) oder Grenze erreicht: das Log wächst weiter, der Abgleich läuft
        console.warn('[sync] Verdichten übersprungen:', e instanceof Error ? e.message : e)
        return
      }
    }
  }

  /** Wer gerade anderswo an Docs/Designs eines Projekts ändert (für die Oberfläche) */
  collabActivity(projectId: string): Activity[] {
    return this.collab.activity(projectId)
  }

  /** Einträge mit dem aktuellen Inhalts-Schlüssel anhängen; 409 (Schlüssel gewechselt) → neu holen und einmal wiederholen */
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

  /** Zeitpunkt für eine neue eigene Fassung („Nur Speicher“): nie vor der hier bekannten (siehe clock.ts) */
  private stampAt(objectId: string, r: AnyRecord): string {
    const kn = this.deps.repo.db.prepare('SELECT at FROM sync_pushed WHERE object_id = ? AND record_id = ?').get(objectId, recordId(r)) as { at: string } | undefined
    return stampAfter(this.now(), kn?.at)
  }

  /** Abweichung der eigenen Uhr zum Server (ms, positiv: Gerät geht vor); null: noch nicht bekannt */
  clockSkew(): number | null {
    return this.client?.skewMs ?? null
  }

  /** Jetzt nach der Uhr des Servers (Abläufe, die der Server prüft: Links); ohne Server die eigene Uhr */
  serverNow(): number {
    return this.now() - (this.clockSkew() ?? 0)
  }

  private hasUnsentChange(objectId: string, r: AnyRecord, shared: boolean): boolean {
    const mine = localHash(this.deps.repo, r, shared)
    if (mine === null || mine === recordHash(r)) return false
    const kn = this.deps.repo.db.prepare('SELECT hash FROM sync_pushed WHERE object_id = ? AND record_id = ?').get(objectId, recordId(r)) as { hash: string } | undefined
    return !!kn && kn.hash !== mine
  }

  /** Ist die geholte Fassung jünger als die, die dieses Gerät zuletzt hochgeladen oder geholt hat? (gleich alt: feste Reihenfolge über die Prüfsumme) */
  private isNewer(objectId: string, r: AnyRecord): boolean {
    const kn = this.deps.repo.db.prepare('SELECT hash, at FROM sync_pushed WHERE object_id = ? AND record_id = ?').get(objectId, recordId(r)) as { hash: string; at: string } | undefined
    if (!kn) return true
    const at = normalizeAt(r.at, this.now())
    return at > kn.at || (at === kn.at && recordHash(r) > kn.hash)
  }

  private async pull(): Promise<void> {
    const own = this.account()?.deviceId ?? null
    // Neu übernommene oder verschobene Objekte: ihre ältere Geschichte liegt ggf. vor dem eigenen Feed-Stand
    const backfill = new Set<string>()
    // Eigene, noch nicht übernommene Änderungen an Docs/Designs zuerst ins Yjs-Dokument: eintreffende Änderungen werden
    // dann mit ihnen zusammengeführt statt sie beim Schreiben der neuen Version zu überdecken
    const active = this.deps.repo.db.prepare("SELECT * FROM sync_objects WHERE active = 1 AND local_kind = 'project'").all() as ObjectRow[]
    for (const o of active) this.collab.ingestProject(o.object_id, o.local_id, true, this.lockedDocs(o.local_id))
    // Fortschritt: Gesamtzahl nennt der Server auf Nachfrage mit der ersten Seite; gehört alles Geholte zu einem Projekt,
    // zeigt die Seitenleiste es an dessen Zeile
    const pkey = 'down:feed'
    const objects = new Set<string>()
    try {
      for (let guard = 0; guard < 1000; guard++) {
        const after = this.deps.repo.getSetting<number>(CURSOR_KEY, 0)
        const page = await this.api().req<FeedPage>('GET', `/v1/feed?after=${after}&limit=500${guard === 0 ? '&count=1' : ''}`)
        for (const ob of page.objects) if (await this.adoptObject(ob)) backfill.add(ob.id)
        // eigene Einträge (gerade selbst gesendet) bestimmen nicht, an welchem Projekt die Anzeige hängt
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
      // Nachladen: kam die Geschichte eines Objekts schon über den Feed (neues Konto), liest das Nachladen sie nur noch
      // einmal gegen – dann läuft die Anzeige des Feeds weiter, statt mit einem zweiten Lauf von vorn zu beginnen
      for (const id of backfill) await this.backfillObject(id, own, objects.has(id))
    } finally {
      this.progress.end(pkey)
    }
  }

  /** Lokales Projekt zu einem abgeglichenen Objekt (null: unbekannt oder kein Projekt) */
  private projectOf(objectId: string): string | null {
    const r = this.deps.repo.db.prepare("SELECT local_id FROM sync_objects WHERE object_id = ? AND local_kind = 'project'").get(objectId) as { local_id: string } | undefined
    return r?.local_id ?? null
  }

  /** Eingetroffene Yjs-Stände lokal als neue Version schreiben (auch nachgeholt, wenn das Projekt erst jetzt da ist) */
  private async materializeCrdt(touched: Touched): Promise<void> {
    const rows = this.deps.repo.db.prepare("SELECT * FROM sync_objects WHERE active = 1 AND local_kind = 'project'").all() as ObjectRow[]
    const priv = (await this.privateSpace()).id
    for (const o of rows) {
      // Speicher von Live-Seiten in geteilten Bereichen: Signatur, Rolle und owner prüfen (sync/store-sig.ts)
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

  /** Ganze Geschichte eines Objekts nachladen (bekannte Fassungen überspringt applyEntry) */
  private async backfillObject(objectId: string, own: string | null, quiet = false): Promise<void> {
    let after = 0
    // quiet: kein eigener Fortschritts-Lauf (der Schlüssel bleibt unbekannt, Schritte gehen ins Leere)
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
        // Das Projekt entsteht oft erst mit den ersten Einträgen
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
    if (!rec) return // verändert, fremd oder ohne Schlüssel: überspringen statt anwenden
    // Kommentar-Kennung (Marke, die der Server für „Nur kommentieren“ prüft) ⇔ Kommentar-Datensatz: unter dieser Kennung
    // gilt nichts anderes (sonst schriebe ein Kommentierender Nachrichten oder Yjs), Kommentare gelten nur unter ihr
    const ctag = commentTagOf(e.id)
    const isComment = isCommentType((rec as { t?: unknown }).t)
    if (ctag !== null || isComment) {
      if (ctag === null || !isComment || !wellFormed(rec)) return
      const c = canonical(rec as unknown as CommentSyncRecord)
      if (ctag !== (await this.tagFor(row.object_id, c.v.doc))) return
      await this.applyCommentEntry(row, c, e, touched)
      return
    }
    // Docs und Designs: Yjs-Änderung zusammenführen (geschrieben wird nach der Seite, siehe materializeCrdt)
    if (isCrdtRecord(rec)) {
      // Die Marke muss zum Artefakt im Inhalt passen: sonst schriebe ein eingeschränktes Mitglied unter der Marke eines
      // freien Artefakts in ein gesperrtes. Einträge ohne Marke (ältere Clients, ältere Geschichte) nimmt der Server von
      // eingeschränkten Konten nicht an – sie bleiben gültig, damit Nachladen nach einer Einschränkung nichts verliert.
      const tag = crdtTagOf(e.id)
      const doc = (rec as unknown as CrdtRecord).v.doc
      if (tag !== null && tag !== (await this.tagFor(row.object_id, doc))) return
      // yjs-s trägt nur den Admin-Speicher (sonst ließe sich die Prüfung des Servers für andere Docs nutzen)
      if (storeAdminTagOf(e.id) !== null && !String(doc).startsWith('storeadmin:')) return
      this.collab.receive(row.object_id, row.local_id, e, rec, true)
      return
    }
    if ((rec as { t?: unknown }).t === 'crdt') return
    if (rec.t !== 'project' && rec.v.project_id !== row.local_id) return
    if (rec.t === 'project' && rec.v.id !== row.local_id) return
    // Ältere Fassung (z. B. eine Umbenennung, die hier schon überholt ist): nicht zurückdrehen
    if (!this.isNewer(row.object_id, rec)) return
    // Hier gibt es eine eigene, noch nicht hochgeladene Änderung: sie bleibt und geht beim nächsten Senden mit neuerem Zeitpunkt hinaus
    if (this.hasUnsentChange(row.object_id, rec, row.space_id !== (await this.privateSpace()).id)) return
    // Nur aus dem privaten Bereich (dort schreibt niemand außer mir) gilt die Herkunft einer Hülle (pieces.ts shownIn);
    // geteilte Hüllen stehen auch auf meinen anderen Geräten unter „Ohne Projekt“
    const ownSpace = rec.t === 'project' && row.space_id === (await this.privateSpace()).id
    const res = applyRecord(this.deps.repo, this.deps.dataDir, rec, { ownSpace })
    // Projekt/Thread fehlt noch (kommt beim Nachladen bzw. aus dem Log eines anderen Geräts): nicht als bekannt merken,
    // sonst gilt die Fassung als überholt
    if (res.orphan) return 'orphan'
    // Geholte Fassung gilt als bekannt: wird nicht als Echo zurückgeschickt
    this.markKnown(row.object_id, rec)
    if (!res.changed) return
    // Geteilt und ohne Autor (ehrliche Geräte stempeln immer): nur lokal als „unbekannt“ markieren, damit die Nachricht
    // weder als eigene erscheint noch als Anweisung des Nutzers in einen Harness-Verlauf geht (geht nicht mit: kein META_KEY)
    if (rec.t === 'message' && row.space_id !== (await this.privateSpace()).id) {
      markUnknownAuthor(this.deps.repo, rec.v.id)
      // Trägt sie das eigene Konto, muss die eigene Signatur passen (sonst gefälscht oder von anderen verändert)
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

  // ---------- Kommentare ----------

  /** Eingetroffenen Kommentar-Datensatz übernehmen (Marke ist geprüft); fehlt Doc/Design noch, später erneut versuchen */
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
      console.warn(`[sync] Kommentar verworfen (${res.rejected})`)
      return
    }
    this.markKnown(row.object_id, c)
    if (!res.changed) return
    const t = touched.get(row.local_id) ?? { threads: new Set<string>(), created: false }
    touched.set(row.local_id, t)
  }

  /** Kommentare, deren Doc/Design (oder Kommentar) noch fehlt: als Eintrag aufheben (begrenzt, übersteht Neustart) */
  private keepPendingComment(e: FeedPage['entries'][number], unknownSigner = false): void {
    const key = unknownSigner ? PENDING_UNKNOWN_KEY : PENDING_COMMENTS_KEY
    const list = this.deps.repo.getSetting<FeedPage['entries']>(key, [])
    if (list.some((x) => x.object === e.object && x.id === e.id)) return
    this.deps.repo.setSetting(key, [...list, e].slice(-(unknownSigner ? PENDING_UNKNOWN_MAX : PENDING_COMMENTS_MAX)))
  }

  private async retryComments(touched: Touched): Promise<void> {
    // Herkunft merken: bricht es ab, geht der Rest in seine eigene Liste zurück (Trennung bleibt)
    const list = [
      ...this.deps.repo.getSetting<FeedPage['entries']>(PENDING_COMMENTS_KEY, []).map((e) => ({ e, unknown: false })),
      ...this.deps.repo.getSetting<FeedPage['entries']>(PENDING_UNKNOWN_KEY, []).map((e) => ({ e, unknown: true }))
    ]
    if (!list.length) return
    this.deps.repo.setSetting(PENDING_COMMENTS_KEY, [])
    this.deps.repo.setSetting(PENDING_UNKNOWN_KEY, [])
    // applyEntry legt, was weiter fehlt, wieder ab (Gerät: null – eigene Einträge waren schon beim ersten Mal ausgeschlossen).
    // Bricht es ab (etwa 401), kommt der noch nicht versuchte Rest zurück in die Liste.
    let i = 0
    try {
      for (; i < list.length; i++) await this.applyEntry(list[i].e, null, touched)
    } catch (e) {
      for (const rest of list.slice(i)) this.keepPendingComment(rest.e, rest.unknown)
      throw e
    }
  }

  /** Mitglieder eines Bereichs: Signaturschlüssel (bestätigt → auf dem Gerät bekannt → Mitgliederliste) und Rolle */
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
      // Nicht erreichbar: diesmal ohne Liste (unbekannte Signierer werden geparkt); gemerkt nur bis zum nächsten Abgleich
      complete = false
    }
    // Gäste sehen in der Mitgliederliste nur Besitzer und sich selbst: Schlüssel der übrigen aus der Liste ohne E-Mail-Adressen
    if (complete && this.spaceStates.get(spaceId)?.role === 'guest') {
      try {
        const signers = await this.api().req<SignerWire[]>('GET', `/v1/spaces/${encodeURIComponent(spaceId)}/signers`)
        const seen = new Set(list.map((m) => m.account))
        for (const g of signers) {
          if (seen.has(g.account)) continue
          // boxPublic wird hier nicht gebraucht (nur Signaturen prüfen)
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
      // Aus der Liste nur Identitäten, deren Kennung zum Schlüssel passt
      if (!key && m.identity && (await identityId(unb64(m.identity.signPublic)).catch(() => '')) === m.identity.id) key = parse(m.identity.signPublic)
      dir.set(m.account, { key, role: m.role })
    }
    if (me) dir.set(me.id, { key: (await this.loadIdentity()).signPublic, role: this.spaceStates.get(spaceId)?.role ?? dir.get(me.id)?.role ?? '' })
    // Auch unvollständig merken – sonst fragte jeder geparkte Eintrag neu; members.clear() zu Beginn jedes Abgleichs fragt wieder
    if (!complete) console.warn('[sync] Mitgliederliste unvollständig – Kommentare unbekannter Signierer warten')
    if (complete) this.incompleteDirs.delete(spaceId)
    else this.incompleteDirs.add(spaceId)
    this.members.set(spaceId, dir)
    return dir
  }

  /** Für die Oberfläche/den Hauptprozess: eigenes Konto in diesem Projekt (nur geteilt) und ob es moderieren darf */
  commentAuthority(projectId: string): { me: string | null; moderator: boolean; guest?: boolean } {
    const row = this.objectRow(projectId)
    const a = this.account()
    if (!row || !row.active || !a) return { me: null, moderator: true }
    const role = this.spaceStates.get(row.space_id)?.role
    // Privater Bereich: eigene Geräte, alles eigene
    if (!role || row.space_id === this.spaceCache?.id) return { me: a.id, moderator: true }
    return { me: a.id, moderator: ROLE_RANK[role] >= ROLE_RANK.admin, ...(role === 'guest' ? { guest: true } : {}) }
  }

  /** Eintrag mit dem Inhalts-Schlüssel seiner Version öffnen (ohne Versionsangabe bzw. unbekannt: alle bekannten probieren) */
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
        /* nächster Schlüssel */
      }
    }
    return null
  }

  /** Objekt von einem anderen Gerät oder einer anderen Person übernehmen (Zuordnung anlegen bzw. nach Verschieben nachführen) */
  private async adoptObject(ob: ObjectWire): Promise<boolean> {
    const db = this.deps.repo.db
    if (ob.deleted || ob.kind !== 'project') return false
    const existing = db.prepare('SELECT * FROM sync_objects WHERE object_id = ?').get(ob.id) as ObjectRow | undefined
    if (existing) {
      // Nach dem Entfernen wieder aufgenommen: derselbe Bereich ist erreichbar und sein Schlüssel passt → wieder abgleichen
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
      // Verschoben (privat → geteilt, in eine Organisation) oder neu gewickelt: Zuordnung nachführen, wenn der Bereich geprüft ist
      if (existing.space_id !== ob.space || existing.wrapped_key !== ob.wrappedKey) {
        let incoming: Uint8Array
        try {
          incoming = (await unwrapContentKey(await this.spaceKey(ob.space), ob.id, ob.wrappedKey)).key
        } catch {
          return false
        }
        // Aus dem eigenen privaten Bereich nur, wenn der Inhalts-Schlüssel derselbe bleibt (so verschiebt ein eigenes Gerät):
        // nur wer den privaten Inhalts-Schlüssel kennt, kann umziehen – ein Mitglied eines fremden Bereichs zusammen mit
        // dem Server kann kein privates Projekt in seinen Bereich ziehen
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
    // Eigener (abgeleiteter) privater Bereich, oder ein fremder nur mit gültig signierter Freigabe (spaceKey prüft)
    let meta: ObjectMeta
    try {
      const b = await unwrapContentKey(await this.spaceKey(ob.space), ob.id, ob.wrappedKey)
      this.setContentKey(ob.id, this.spaceVersion(ob.space), b.key, b.prev)
      meta = await openJson<ObjectMeta>(b.key, ob.meta, `${ob.id}/meta`)
    } catch {
      return false
    }
    if (meta.kind !== 'project' || !/^[A-Za-z0-9_-]{1,80}$/.test(meta.localId)) return false
    // Ein Projekt mit derselben Kennung hat hier schon eine Zuordnung (z. B. nach erneutem Anmelden): nicht doppeln
    if (db.prepare("SELECT 1 FROM sync_objects WHERE local_kind = 'project' AND local_id = ?").get(meta.localId)) return false
    // Fremder Bereich darf sich nie auf ein schon vorhandenes lokales Projekt legen (z. B. nach „Verlassen“ privat
    // weitergeführt): sonst lüde der nächste Abgleich dessen Inhalt in den fremden Bereich
    if (ob.space !== (await this.privateSpace()).id && db.prepare('SELECT 1 FROM projects WHERE id = ?').get(meta.localId)) return false
    db.prepare("INSERT INTO sync_objects (object_id, space_id, local_kind, local_id, wrapped_key, active, created_at) VALUES (?, ?, 'project', ?, ?, 1, ?)").run(
      ob.id, ob.space, meta.localId, ob.wrappedKey, new Date().toISOString()
    )
    return true
  }

  // ---------- Rechte je Artefakt ----------

  /** Marke eines Docs/Designs in einem Objekt (wire-share.ts, artifactTag) */
  async tagFor(objectId: string, doc: DocKey): Promise<string> {
    const k = `${objectId}|${doc}`
    let t = this.tags.get(k)
    if (!t) {
      t = await artifactTag(objectId, doc)
      this.tags.set(k, t)
    }
    return t
  }

  /** Rechte je Artefakt eines Objekts frisch vom Server (ältere Server ohne die Route: keine) */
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

  /** Einschränkung dieses Kontos an einer Marke (null = Rolle des Bereichs gilt); owner/admin sind nie eingeschränkt */
  restrictionFor(objectId: string, spaceRole: string | undefined, tag: string): ArtifactRole | null {
    if (!spaceRole || ROLE_RANK[spaceRole as keyof typeof ROLE_RANK] >= ROLE_RANK.admin) return null
    const me = this.account()?.id
    const hits = (this.rights.get(objectId) ?? []).filter((r) => r.tag === tag && (r.account === me || r.account === ARTIFACT_ALL))
    if (!hits.length) return null
    return hits.some((r) => r.role === 'viewer') ? 'viewer' : 'commenter'
  }

  /** Rechte aller geteilten Objekte holen und die schreibgeschützten Docs/Designs neu bestimmen */
  private async refreshRights(privateId: string): Promise<void> {
    const rows = this.deps.repo.db.prepare("SELECT * FROM sync_objects WHERE active = 1 AND local_kind = 'project'").all() as ObjectRow[]
    const next = new Map<string, Map<DocKey, ArtifactRole>>()
    for (const o of rows) {
      if (o.space_id === privateId) continue
      const role = this.spaceStates.get(o.space_id)?.role
      await this.fetchRights(o.object_id).catch((e) => {
        if (e instanceof SyncHttpError && e.status === 401) throw e
        // nicht erreichbar: bisherigen Stand behalten
      })
      // Rolle im ganzen Bereich: viewer liest nur, commenter/guest kommentieren nur – gilt dann für jedes Doc/Design
      // (Einschränkungen einzelner Artefakte können es nur weiter senken: „Nur lesen“ sperrt auch Kommentare)
      const spaceLock: ArtifactRole | null = !role || canWrite(role) ? null : role === 'viewer' ? 'viewer' : 'commenter'
      if (!role) continue
      const locked = new Map<DocKey, ArtifactRole>()
      for (const l of listLocal(this.deps.repo, this.deps.dataDir, o.local_id)) {
        const r = this.restrictionFor(o.object_id, role, await this.tagFor(o.object_id, l.key))
        const eff = r === 'viewer' || spaceLock === 'viewer' ? 'viewer' : (r ?? spaceLock)
        if (eff) locked.set(l.key, eff)
        // Speicher einer Seite: auch bevor es lokal Einträge gibt (listLocal kennt ihn erst dann) – mit der Rolle im Bereich
        if (spaceLock && l.key.startsWith('design:')) {
          const id = l.key.slice('design:'.length)
          for (const k of [`store:${id}`, `storeadmin:${id}`] as DocKey[]) if (!locked.has(k)) locked.set(k, spaceLock)
        }
        // Admin-Speicher: nur Besitzer/Admins senden ihn (der Server nimmt yjs-s sonst nicht an)
        if (l.key.startsWith('design:') && !this.isSpaceAdmin(o.space_id)) {
          const k = `storeadmin:${l.key.slice('design:'.length)}` as DocKey
          if (!locked.has(k)) locked.set(k, 'commenter')
        }
      }
      if (locked.size) next.set(o.local_id, locked)
    }
    this.readOnly = next
  }

  /** Docs/Designs eines Projekts, die dieses Konto nicht ändern darf (Stand des letzten Abgleichs) */
  lockedDocs(projectId: string): Map<DocKey, ArtifactRole> {
    return this.readOnly.get(projectId) ?? new Map()
  }

  // ---------- Hintergrund ----------

  /** Ein lokales Ereignis betrifft ein Projekt: bald hochladen, wenn es abgeglichen wird */
  touched(projectId: string): void {
    if (this.phase() !== 'ready' || this.stopped) return
    const on = this.deps.repo.db.prepare("SELECT 1 FROM sync_objects WHERE local_kind = 'project' AND local_id = ? AND active = 1").get(projectId)
    if (!on) return
    if (this.pushTimer) clearTimeout(this.pushTimer)
    this.pushTimer = setTimeout(() => void this.backgroundSync(), 1500)
  }

  /** Abgleich im Hintergrund starten (nur wenn eingerichtet); bei „Nur lokal“ passiert nichts */
  start(): void {
    this.stopped = false
    if (this.phase() !== 'ready') return
    // Nur Speicher: kein Live-Kanal – regelmäßig lesen (Abstand einstellbar), dazu bei App-Fokus und nach eigenen Änderungen
    if (!this.timer) this.timer = setInterval(() => void this.backgroundSync(), this.storeMode() ? this.store.intervalMs() : 60_000)
    if (!this.storeMode()) this.connectLive()
    void this.syncNow()
  }

  /** Abgleich aus dem Takt: bei vorgemerktem Konto nur alle DELETION_PENDING_RETRY_MS (kein Dauerfeuer auf 403) */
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

  /** Server meldet: Konto zum Löschen vorgemerkt – Live-Kanal zu, Hintergrund-Abgleich drosseln (bis ein Abgleich wieder klappt) */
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
        // Wieder verbunden (Server neu gestartet, Netz zurück): was in der Zwischenzeit kam, gleich holen
        if (reconnect) void this.syncNow()
      }
      if (m.type === 'feed' && m.last > this.deps.repo.getSetting<number>(CURSOR_KEY, 0)) void this.syncNow()
      const sm = m as unknown as LiveShareMessage
      if (sm.type === 'spaces' || sm.type === 'orgs' || sm.type === 'billing') {
        // Mitglieder, Schlüsselwechsel, Verschieben: Bereiche neu holen (beim Abgleich) und die Oberfläche anstoßen
        if (sm.type !== 'billing') void this.syncNow()
        for (const fn of this.liveListeners) fn(sm)
      }
    }
    ws.onclose = (ev) => {
      if (this.socket === ws) this.socket = null
      this.liveFeatures = []
      for (const fn of this.roomListeners) fn({ type: 'room.reset' })
      // Konto zum Löschen vorgemerkt: nicht neu verbinden; ein Abgleich holt die Meldung mit Datum vom Server
      if (ev?.code === LIVE_CLOSE_DELETION_PENDING) {
        if (this.deletionPendingAt === null) {
          this.deletionPendingAt = Date.now()
          void this.syncNow()
        }
        return
      }
      if (this.stopped || this.phase() !== 'ready') return
      // Anmeldung abgelehnt (Sitzung beendet, Gerät widerrufen): kein Dauerversuch mit derselben Anmeldung – erst
      // wieder, wenn ein Abgleich klappt (der meldet abgelaufene Anmeldungen in den Einstellungen)
      if (ev?.code === 4401) {
        this.liveRejected = true
        return
      }
      // Neu verbinden mit wachsendem Abstand (Server startet neu, Netz weg); der Minuten-Abgleich läuft unabhängig weiter
      this.liveFails++
      const base = Math.min(this.liveRetryMs.max, this.liveRetryMs.min * 2 ** Math.min(10, this.liveFails - 1))
      this.liveRetry = setTimeout(() => this.connectLive(), Math.round(base * (0.8 + Math.random() * 0.4)))
      this.liveRetry.unref?.()
    }
    ws.onerror = () => undefined
  }
}

