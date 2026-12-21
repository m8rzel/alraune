// „Nur Speicher“: Abgleich der eigenen Geräte über einen gemeinsamen Ordner oder Bucket, ohne Server.
// Jedes Gerät hängt seine Änderungen als verschlüsselte, signierte Segmente an sein eigenes Log (store.ts, format.ts)
// und liest die Logs der anderen eigenen Geräte. Inhalt der Segmente: dieselben verschlossenen Einträge wie beim Server
// (Projekte, Threads, Nachrichten, Yjs-Änderungen; Inhalts-Schlüssel je Projekt) – zusammengeführt wird mit dem
// vorhandenen Verfahren der SyncEngine (applyEntry, adoptObject, Yjs). Aufbau und Grenzen: docs/CRYPTO.md.
import { randomBytes } from 'node:crypto'
import {
  b64, certifyDevice, createDeviceKeys, privateSpaceOf, sealJson, unb64, wipe,
  type FeedPage, type Identity, type ObjectWire
} from '@protocol'
import type { StorageMode, StoreStatus, StoreTarget, StoreTargetInput, SyncDevice, StorageMigration } from '@shared/api/sync'
import { PRODUCT_NAME } from '@shared/brand'
import type { Repo } from '../../db/repo'
import { SyncHttpError } from '../client'
import type { CrdtRecord } from '../collab'
import { MAX_UPDATE_BYTES, type CollabSync } from '../collab'
import type { BlobApi } from '../files'
import { recordHash, recordId, type AnyRecord } from '../records'
import { vaultGet, vaultSet } from '../vault'
import { folderBackend, type StoreBackend } from './backend'
import { STORE_DIR, deviceIdOf, storeCheckOf, storeKeyOf, type ChainPos } from './format'
import { pairCleanup, DeviceStore, START, type LocalDevice, type Peer, type PeerStatus } from './store'
import { normalizeS3Target, s3Backend } from './s3'
import {
  storePairApprove, storePairInspect, storePairPoll, storePairStart, storePairWipe, type NewDevicePairing, type OldDeviceInspect
} from './pairing'
import { isAbsolute, normalize } from 'node:path'
import { statSync } from 'node:fs'
import type { SyncProgressTracker } from '../progress'
import { t } from '@shared/i18n'

const STATE_KEY = 'sync.store'
/** Einträge, deren Projekt/Thread noch fehlt (anderes Gerät noch nicht gelesen): später erneut anwenden */
const PARKED_KEY = 'sync.store.parked'
const PARKED_MAX = 2000
export const MIGRATE_KEY = 'sync.migrate'
export const DEFAULT_INTERVAL_SEC = 60
/** Höchstens so viel verschlossener Text je Segment (Zeichen) bzw. so viele Einträge */
const SEG_MAX_CHARS = 4 * 1024 * 1024
const SEG_MAX_ENTRIES = 500
/** Wie lange fehlende Segmente still abgewartet werden, bevor ein Hinweis erscheint */
const PENDING_WARN_MS = 15 * 60_000

type Touched = Map<string, { threads: Set<string>; created: boolean }>
type ObjectRow = { object_id: string; space_id: string; local_kind: string; local_id: string; wrapped_key: string; active: number; created_at: string }

export interface StoreEntryWire { object: string; id: string; body: string; keyVersion: number }
/** Inhalt eines Segments bzw. einer Momentaufnahme (verschlüsselt mit dem Speicher-Schlüssel) */
export interface StorePayload { objects: ObjectWire[]; entries: StoreEntryWire[] }
type ParkedEntry = StoreEntryWire & { dev: string }

interface StoreState {
  target: StoreTarget | null
  storeId: string | null
  deviceId: string | null
  head: ChainPos
  snap: ChainPos | null
  sinceSnap: number
  read: Record<string, ChainPos>
  announced: string[]
  intervalSec: number
  lastSyncAt: string | null
  warnings: string[]
  pendingSince: Record<string, string>
  otherDevices: number
  /** Segment geschrieben, Manifest gerade im Schreiben (harter Abbruch dazwischen: beim nächsten Abgleich übernehmen) */
  appending?: ChainPos | null
}

interface StoreSecrets {
  /** S3: geheimer Zugangsschlüssel */
  secret?: string
  device?: { id: string; signPublic: string; signSecret: string }
  /** Alter Speicher nach einem Umzug (zum Leeren auf Wunsch) */
  old?: { target: StoreTarget; secret?: string }
}

interface Migration { from: StorageMode; projects: string[]; old: StoreTarget | null; enabled: boolean; at: string }

/** Was der Abgleich aus der SyncEngine braucht (dort private Bausteine, hier als Funktionen hereingereicht) */
export interface StoreHost {
  repo: Repo
  deviceName: string
  collab: CollabSync
  loadIdentity(): Promise<Identity>
  storeIdentity(id: Identity): Promise<void>
  privateSpaceId(): Promise<string>
  currentContentKey(row: ObjectRow): Promise<{ key: Uint8Array; version: number }>
  sealRecord(row: ObjectRow, r: AnyRecord, key: Uint8Array): Promise<{ id: string; body: string }>
  sealCrdt(row: ObjectRow, rec: CrdtRecord, update: Uint8Array, key: Uint8Array): Promise<{ id: string; body: string }>
  adoptObject(ob: ObjectWire): Promise<boolean>
  /** 'orphan': Projekt/Thread fehlt hier noch – Eintrag später erneut anwenden */
  applyEntry(e: FeedPage['entries'][number], own: string, touched: Touched): Promise<'orphan' | void>
  materializeCrdt(touched: Touched): Promise<void>
  /** Datensätze samt Kommentaren an abgeglichenen Docs/Designs */
  collectRecords(projectId: string): AnyRecord[]
  emitTouched(touched: Touched): void
  markKnown(objectId: string, r: AnyRecord): void
  /** Zeitpunkt für eine neue eigene Fassung (nie vor der hier bekannten, siehe clock.ts) */
  stampAt(objectId: string, r: AnyRecord): string
  uploadFiles(objectId: string, projectId: string): Promise<void>
  /** Fortschritt vieler Einträge (Anzeige ab einer Schwelle, siehe progress.ts) */
  progress?: SyncProgressTracker
  projectOf?(objectId: string): string | null
}

const fresh = (target: StoreTarget | null = null, intervalSec = DEFAULT_INTERVAL_SEC): StoreState => ({
  target, storeId: null, deviceId: null, head: START, snap: null, sinceSnap: 0, read: {}, announced: [], intervalSec, lastSyncAt: null, warnings: [], pendingSince: {}, otherDevices: 0
})

/** Gerätename; tragen mehrere Geräte denselben (gleicher Rechnername), mit dem Ende der Kennung unterscheidbar */
export function peerLabel(p: Peer, peers: Peer[]): string {
  return peers.some((o) => o.dev !== p.dev && o.name === p.name) ? `${p.name} (…${p.dev.slice(-4)})` : p.name
}

export function describeTarget(t: StoreTarget | null): string | null {
  if (!t) return null
  return t.kind === 'folder' ? t.path : `${t.bucket}${t.prefix ? '/' + t.prefix : ''} (${new URL(t.endpoint).host})`
}

/**
 * Meldung, wenn ein Speicher beim Verbinden die Probe (schreiben, lesen, löschen) nicht besteht: S3 liefert schon
 * Klartext (s3ErrorText); Rohtexte des Dateisystems (EACCES, ENOSPC …) gehen nur ins Log.
 */
export function storeConnectError(kind: StoreTarget['kind'], e: unknown): string {
  const code = typeof (e as { code?: unknown })?.code === 'string' ? (e as { code: string }).code : ''
  if (code === 'ENOSPC') return t('There is no space left in the storage – free up space and connect again')
  if (code) return kind === 'folder' ? t("{product} can't write to this folder – check the folder's write permissions", { product: PRODUCT_NAME }) : t("Couldn't connect to the storage – check the settings")
  const msg = e instanceof Error ? e.message : ''
  if (msg === 'not readable') return t('The storage accepts files but doesn\'t return them – check the read permissions')
  if (kind === 's3' && msg) return msg
  return t("{product} can't write to this storage – check the location and permissions", { product: PRODUCT_NAME })
}

/** Ordner-Ziel prüfen: absoluter Pfad, existiert, ist ein Ordner */
function normalizeFolder(path: string): string {
  const p = normalize(path.trim()).replace(/\/+$/, '')
  if (!p || !isAbsolute(p)) throw new Error(t('Please choose a complete folder path'))
  let st
  try {
    st = statSync(p)
  } catch {
    throw new Error(t('This folder doesn\'t exist'))
  }
  if (!st.isDirectory()) throw new Error(t('This is not a folder'))
  return p
}

export class StoreSync {
  /** Ab so vielen eigenen Segmenten seit der letzten Momentaufnahme wird verdichtet (Tests setzen kleiner) */
  compactAfter = 100
  private peers: Peer[] = []
  private pairing: NewDevicePairing | null = null
  private inspecting: OldDeviceInspect | null = null
  /** Für Anhänge: angekündigte Größe je Datei (POST …/blobs → …/complete) und wo eine Datei gefunden wurde */
  private blobSizes = new Map<string, { size: number; parts: number }>()
  private blobHomes = new Map<string, string>()

  constructor(private host: StoreHost) {}

  // ---------- Zustand ----------

  state(): StoreState {
    return { ...fresh(), ...this.host.repo.getSetting<Partial<StoreState>>(STATE_KEY, {}) }
  }

  private save(s: StoreState): void {
    this.host.repo.setSetting(STATE_KEY, s)
  }

  private patch(p: Partial<StoreState>): StoreState {
    const s = { ...this.state(), ...p }
    this.save(s)
    return s
  }

  private secrets(): StoreSecrets {
    const raw = vaultGet(this.host.repo, 'store')
    if (!raw) return {}
    try {
      return JSON.parse(raw) as StoreSecrets
    } catch {
      return {}
    }
  }

  private setSecrets(s: StoreSecrets): void {
    vaultSet(this.host.repo, 'store', Object.keys(s).length ? JSON.stringify(s) : null)
  }

  phase(): 'signed_out' | 'needs_setup' | 'needs_key' | 'ready' {
    const st = this.state()
    if (!st.target) return 'signed_out'
    if (st.storeId && st.deviceId && this.secrets().device?.id === st.deviceId && vaultGet(this.host.repo, 'identity')) return 'ready'
    return st.storeId ? 'needs_key' : 'needs_setup'
  }

  status(): StoreStatus {
    const st = this.state()
    return { target: st.target, intervalSec: st.intervalSec, otherDevices: st.otherDevices, warnings: st.warnings }
  }

  intervalMs(): number {
    return Math.max(10, this.state().intervalSec) * 1000
  }

  setInterval(sec: number): void {
    if (!Number.isFinite(sec)) throw new Error(t('Invalid interval'))
    this.patch({ intervalSec: Math.round(Math.min(3600, Math.max(10, sec))) })
  }

  lastSyncAt(): string | null {
    return this.state().lastSyncAt
  }

  /** Verbindung dieses Geräts lösen: Geräte-Schlüssel und Lesestände vergessen; der Speicher selbst bleibt unverändert */
  forget(): void {
    const sec = this.secrets()
    if (sec.device) wipe(unb64(sec.device.signSecret))
    this.setSecrets(sec.old ? { old: sec.old } : {})
    this.host.repo.deleteSetting(STATE_KEY)
    this.host.repo.deleteSetting(PARKED_KEY)
    this.pairCancel()
    this.inspecting = null
    this.peers = []
  }

  // ---------- Ziel ----------

  private backendFor(target: StoreTarget, secret?: string): StoreBackend {
    if (target.kind === 'folder') return folderBackend(target.path)
    if (!secret) throw new Error(t('Storage credentials are missing – please connect again'))
    return s3Backend(target, secret)
  }

  backend(): StoreBackend {
    const st = this.state()
    if (!st.target) throw new Error(t('No storage connected'))
    return this.backendFor(st.target, this.secrets().secret)
  }

  /** Ordner oder Bucket verbinden: Schreibzugriff prüfen, vorhandenen Speicher erkennen */
  async connect(input: StoreTargetInput): Promise<void> {
    let target: StoreTarget
    let secret: string | undefined
    if (input.kind === 'folder') target = { kind: 'folder', path: normalizeFolder(input.path) }
    else {
      target = { kind: 's3', ...normalizeS3Target(input) }
      secret = 'secretAccessKey' in input && input.secretAccessKey ? input.secretAccessKey : this.secrets().secret
      if (!secret) throw new Error(t('Please enter the secret access key'))
    }
    const b = this.backendFor(target, secret)
    // Schreiben, lesen, löschen: erst dann gilt der Ort als brauchbar
    const probe = `${STORE_DIR}/probe-${randomBytes(6).toString('hex')}`
    try {
      await b.put(probe, new Uint8Array([1]))
      if (!(await b.get(probe))) throw new Error('not readable')
      await b.delete(probe)
    } catch (e) {
      console.warn('[sync] Storage not usable when connecting:', e instanceof Error ? e.message : e)
      throw new Error(storeConnectError(target.kind, e))
    }
    const info = await DeviceStore.info(b)
    const prev = this.state()
    this.save({ ...fresh(target, prev.intervalSec), storeId: info?.store ?? null })
    const sec = this.secrets()
    this.setSecrets({ ...(secret ? { secret } : {}), ...(sec.old ? { old: sec.old } : {}) })
  }

  /** Erstes Gerät: Speicher anlegen (oder einen inzwischen angelegten erkennen) und dieses Gerät eintragen */
  async create(id: Identity): Promise<void> {
    const b = this.backend()
    const space = await privateSpaceOf(id)
    const listed = await b.list(STORE_DIR)
    const have = await DeviceStore.info(b)
    if (!have && listed.some((e) => e.name === 'store.json' || e.name === 'devices/'))
      throw new Error(t('The storage hasn\'t fully arrived in the folder yet – please try again in a moment'))
    const info = await DeviceStore.create(b, space.key)
    if (info.check !== (await storeCheckOf(space.key, info.store))) {
      this.patch({ storeId: info.store })
      throw new Error(t('There is already a storage here – please pair this device with the other one'))
    }
    this.patch({ storeId: info.store })
    await this.host.storeIdentity(id)
    await this.registerDevice(id, b, info.store)
  }

  /** Mit den 24 Wörtern: passen sie zu diesem Speicher? */
  async restore(id: Identity): Promise<void> {
    const b = this.backend()
    const info = await DeviceStore.info(b)
    if (!info) throw new Error(t('There\'s nothing in the storage (yet) – check the folder'))
    const space = await privateSpaceOf(id)
    if (info.check !== (await storeCheckOf(space.key, info.store))) throw new Error(t("These words don't belong to this storage"))
    this.patch({ storeId: info.store })
    await this.host.storeIdentity(id)
    await this.registerDevice(id, b, info.store)
  }

  private async storeKey(id: Identity, storeId: string): Promise<Uint8Array> {
    return storeKeyOf((await privateSpaceOf(id)).key, storeId)
  }

  private async registerDevice(id: Identity, b: StoreBackend, storeId: string): Promise<void> {
    const keys = await createDeviceKeys()
    const dev = await deviceIdOf(keys.signPublic)
    const cert = await certifyDevice(id, keys.signPublic, this.host.deviceName)
    const store = new DeviceStore(b, await this.storeKey(id, storeId), id.signPublic)
    await store.register({ id: dev, signPublic: keys.signPublic, signSecret: keys.signSecret }, cert)
    const sec = this.secrets()
    this.setSecrets({ ...sec, device: { id: dev, signPublic: b64(keys.signPublic), signSecret: b64(keys.signSecret) } })
    wipe(keys.signSecret)
    const st = this.state()
    this.save({ ...fresh(st.target, st.intervalSec), storeId, deviceId: dev })
  }

  private async ctx(): Promise<{ b: StoreBackend; store: DeviceStore; me: LocalDevice; id: Identity }> {
    const st = this.state()
    const dev = this.secrets().device
    if (!st.storeId || !dev || dev.id !== st.deviceId) throw new Error(t('This device isn\'t registered in the storage yet'))
    const id = await this.host.loadIdentity()
    const b = this.backend()
    return { b, id, store: new DeviceStore(b, await this.storeKey(id, st.storeId), id.signPublic), me: { id: dev.id, signPublic: unb64(dev.signPublic), signSecret: unb64(dev.signSecret) } }
  }

  // ---------- Kopplung ----------

  async pairStart(): Promise<string> {
    const st = this.state()
    if (!st.storeId) throw new Error(t('There\'s nothing in the storage (yet) – set it up on the other device first'))
    this.pairCancel()
    const p = await storePairStart(st.storeId)
    this.pairing = p.state
    return p.text
  }

  pairConfirm(): boolean {
    if (!this.pairing?.code) throw new Error(t('No code to compare yet'))
    this.pairing.confirmed = true
    return true
  }

  pairCancel(): void {
    storePairWipe(this.pairing)
    this.pairing = null
  }

  async pairPoll(): Promise<{ done: boolean; code: string | null }> {
    const p = this.pairing
    if (!p) return { done: false, code: null }
    const r = await storePairPoll(this.backend(), p)
    if (!r.identity) return { done: false, code: r.code }
    this.pairCancel()
    await this.restore(r.identity).catch((e) => {
      throw new Error(e instanceof Error && e.message === t("These words don't belong to this storage") ? t('The other device uses a different storage') : e instanceof Error ? e.message : String(e))
    })
    return { done: true, code: null }
  }

  async pairInspect(text: string): Promise<{ code: string | null; server: string }> {
    const st = this.state()
    if (!st.storeId) throw new Error(t('No storage connected'))
    this.inspecting = await storePairInspect(this.backend(), st.storeId, text, this.inspecting)
    return { code: this.inspecting.code, server: describeTarget(st.target) ?? '' }
  }

  async pairApprove(text: string): Promise<boolean> {
    const st = this.state()
    if (!st.storeId) throw new Error(t('No storage connected'))
    const ins = this.inspecting
    this.inspecting = null
    await storePairApprove(this.backend(), st.storeId, text, ins, await this.host.loadIdentity())
    return true
  }

  // ---------- Geräte ----------

  async devices(): Promise<SyncDevice[]> {
    const c = await this.ctx()
    this.peers = await c.store.peers()
    return this.peers.map((p) => ({ id: p.dev, name: peerLabel(p, this.peers), createdAt: p.createdAt, lastSeenAt: p.manifest?.at ?? null, current: p.dev === c.me.id }))
  }

  /** Gerät aus dem Speicher entfernen (sein Ordner wird gelöscht; ein noch laufendes Gerät kann ohne Server nicht ausgesperrt werden) */
  async removeDevice(dev: string): Promise<void> {
    const c = await this.ctx()
    if (dev === c.me.id) throw new Error(t('Disconnect this device with “Disconnect”'))
    await c.store.removeDevice(dev)
    const st = this.state()
    delete st.read[dev]
    this.save(st)
  }

  /** Projekt wieder eingeschaltet: alles noch einmal lesen (übersprungene Einträge kommen so nach; doppelt schadet nicht) */
  rereadAll(): void {
    this.patch({ read: {}, pendingSince: {} })
  }

  // ---------- Abgleich ----------

  /** Ein Durchgang: eigene Konfliktkopien weg, andere lesen, eigenes schreiben, verdichten, Lesestand ablegen */
  async sync(): Promise<{ wrote: boolean }> {
    let c = await this.ctx()
    await c.store.cleanupConflicts(c.me).catch((e) => console.warn('[sync] Conflict copies not removed:', e instanceof Error ? e.message : e))
    await pairCleanup(c.b).catch(() => undefined)
    let st = this.state()
    const own = await c.store.ownManifest(c.me)
    // Harter Abbruch zwischen Manifest und eigenem Stand: das Manifest ist das eigene – übernehmen (Einträge dieses
    // Segments gelten noch nicht als gesendet und gehen erneut mit; doppelt schadet nicht)
    if (st.appending) {
      if (own && own.head === st.appending.seq && own.hash === st.appending.hash) st = this.patch({ head: st.appending, sinceSnap: st.sinceSnap + 1 })
      st = this.patch({ appending: null })
    }
    let full = false
    // Eigene Kennung schreibt anderswo weiter (Datenordner kopiert) oder eigener Ordner ist verschwunden: als neues
    // Gerät mit dem vollen Stand weiterschreiben – nie zwei Ketten unter einer Kennung
    if ((own && (own.head > st.head.seq || own.hash !== st.head.hash)) || (!own && st.head.seq > 0)) {
      console.warn('[sync] Own log in the storage does not match this device – continuing as a new device')
      await this.registerDevice(c.id, c.b, st.storeId!)
      c = await this.ctx()
      full = true
    }
    const peers = await c.store.peers()
    this.peers = peers
    const readBefore = JSON.stringify(Object.fromEntries(Object.entries(this.state().read).map(([k, v]) => [k, v.seq])))
    const priv = await this.host.privateSpaceId()
    const active = this.activeRows(priv)
    // Eigene, noch nicht übernommene Doc-/Design-Änderungen zuerst ins Yjs-Dokument (wie beim Server)
    for (const o of active) this.host.collab.ingestProject(o.object_id, o.local_id, true)
    await this.pull(c, peers)
    if (full) await this.appendFull(c, priv)
    const wrote = (await this.push(c, priv)) || full
    st = this.state()
    if (st.sinceSnap >= this.compactAfter) {
      const snap = await c.store.snapshot(c.me, st.head, await this.fullState(priv))
      st = this.patch({ snap, sinceSnap: 0 })
    }
    await c.store.prune(c.me, st.snap, peers).catch((e) => console.warn('[sync] Cleanup skipped:', e instanceof Error ? e.message : e))
    const read = Object.fromEntries(Object.entries(this.state().read).map(([k, v]) => [k, v.seq]))
    if (JSON.stringify(read) !== readBefore || !peers.find((p) => p.dev === c.me.id)?.read) await c.store.writeRead(c.me, read)
    this.patch({ lastSyncAt: new Date().toISOString(), otherDevices: peers.filter((p) => p.dev !== c.me.id).length })
    return { wrote }
  }

  private activeRows(priv: string): ObjectRow[] {
    return (this.host.repo.db.prepare("SELECT * FROM sync_objects WHERE active = 1 AND local_kind = 'project'").all() as ObjectRow[]).filter((o) => o.space_id === priv)
  }

  /**
   * Andere Geräte lesen. Die Logs sind je Gerät geordnet, untereinander aber nicht: liest ein neues Gerät B vor A,
   * fehlt für Bs Nachrichten noch das Projekt aus As Log. Solche Einträge werden geparkt und nach dem Lesen aller
   * Geräte (und in späteren Durchgängen) erneut angewendet – sonst wären sie verloren, der Lesestand ist ja weiter.
   */
  private async pull(c: { store: DeviceStore; me: LocalDevice }, peers: Peer[]): Promise<void> {
    const warnings: string[] = []
    const parked = this.parked()
    const apply = async (dev: string, e: StoreEntryWire, touched: Touched): Promise<boolean> =>
      (await this.host.applyEntry({ seq: 0, object: e.object, id: e.id, body: e.body, device: dev, size: 0, at: '', keyVersion: typeof e.keyVersion === 'number' ? e.keyVersion : 1 }, c.me.id, touched)) !== 'orphan'
    const progress = this.host.progress
    for (const p of peers) {
      if (p.dev === c.me.id) continue
      const touched: Touched = new Map()
      const pos = this.state().read[p.dev] ?? START
      // Fortschritt: die Zahl der Einträge steht erst in den Segmenten – angezeigt wird, wie viele schon übernommen sind
      const pkey = `down:store:${p.dev}`
      const objects = new Set<string>()
      progress?.begin(pkey, null, 'down', null)
      const res = await c.store
        .pull<StorePayload>(
          p,
          pos,
          async (payload) => {
            if (!payload || !Array.isArray(payload.objects) || !Array.isArray(payload.entries)) return
            for (const ob of payload.objects) await this.host.adoptObject(ob).catch(() => false)
            for (const e of payload.entries) {
              if (!e || typeof e.object !== 'string' || typeof e.id !== 'string' || typeof e.body !== 'string') continue
              if (!(await apply(p.dev, e, touched))) parked.push({ dev: p.dev, object: e.object, id: e.id, body: e.body, keyVersion: e.keyVersion })
              objects.add(e.object)
            }
            if (progress) {
              progress.setProject(pkey, objects.size === 1 ? (this.host.projectOf?.([...objects][0]) ?? null) : null)
              progress.step(pkey, payload.entries.length)
            }
          },
          (np) => {
            const s = this.state()
            s.read[p.dev] = np
            this.save(s)
          }
        )
        .finally(() => progress?.end(pkey))
      await this.host.materializeCrdt(touched)
      this.host.emitTouched(touched)
      const w = this.warning(p, res.status, peers)
      if (w) warnings.push(w)
    }
    // Geparkte erneut versuchen, solange es vorangeht (ein Projekt kann einen Thread freischalten, der weitere Nachrichten)
    let rest = parked
    for (let round = 0; round < 5 && rest.length; round++) {
      const touched: Touched = new Map()
      const still: ParkedEntry[] = []
      for (const x of rest) if (!(await apply(x.dev, x, touched))) still.push(x)
      await this.host.materializeCrdt(touched)
      this.host.emitTouched(touched)
      const progressed = still.length < rest.length
      rest = still
      if (!progressed) break
    }
    this.setParked(rest)
    this.patch({ warnings })
  }

  private parked(): ParkedEntry[] {
    const v = this.host.repo.getSetting<ParkedEntry[]>(PARKED_KEY, [])
    return Array.isArray(v) ? v : []
  }

  private setParked(list: ParkedEntry[]): void {
    if (!list.length) this.host.repo.deleteSetting(PARKED_KEY)
    else this.host.repo.setSetting(PARKED_KEY, list.slice(-PARKED_MAX))
  }

  private warning(p: Peer, status: PeerStatus, peers: Peer[]): string | null {
    const st = this.state()
    const since = st.pendingSince[p.dev]
    if (status !== 'pending') {
      if (since) {
        delete st.pendingSince[p.dev]
        this.save(st)
      }
    } else if (!since) {
      st.pendingSince[p.dev] = new Date().toISOString()
      this.save(st)
    }
    const name = peerLabel(p, peers)
    switch (status) {
      case 'ok':
        return null
      case 'pending':
        return since && Date.now() - Date.parse(since) > PENDING_WARN_MS ? t('“{name}”: data hasn’t fully arrived in the storage yet – still trying', { name }) : null
      case 'rollback':
        return t('“{name}”: the state in the storage is older than what was already read (rolled back?) – ignored', { name })
      case 'fork':
      case 'invalid':
        return t('“{name}”: data in the storage has been modified or damaged – not applied', { name })
    }
  }

  private async announce(o: ObjectRow): Promise<ObjectWire> {
    const name = (this.host.repo.db.prepare('SELECT name FROM projects WHERE id = ?').get(o.local_id) as { name: string } | undefined)?.name ?? ''
    const { key } = await this.host.currentContentKey(o)
    return {
      id: o.object_id,
      space: o.space_id,
      kind: 'project',
      wrappedKey: o.wrapped_key,
      meta: await sealJson(key, { kind: 'project', localId: o.local_id, name }, `${o.object_id}/meta`),
      createdAt: o.created_at,
      deleted: false
    }
  }

  /** Eigene neue Fassungen als Segmente anhängen */
  private async push(c: { store: DeviceStore; me: LocalDevice }, priv: string): Promise<boolean> {
    const db = this.host.repo.db
    let wrote = false
    let objects: ObjectWire[] = []
    let entries: StoreEntryWire[] = []
    let after: ((seq: number) => void)[] = []
    let chars = 0
    const flush = async (): Promise<void> => {
      if (!objects.length && !entries.length) return
      const st = this.state()
      const head = await c.store.append(c.me, st.head, { objects, entries } satisfies StorePayload, st.snap, (h) => this.patch({ appending: h }))
      const ids = objects.map((o) => o.id)
      this.patch({ head, appending: null, sinceSnap: st.sinceSnap + 1, announced: [...new Set([...this.state().announced, ...ids])] })
      for (const f of after) f(head.seq)
      wrote = true
      objects = []
      entries = []
      after = []
      chars = 0
    }
    // Fortschritt je Projekt: gezählt wird, was in einem geschriebenen Segment steht
    const progress = this.host.progress
    const runs: string[] = []
    const add = async (e: StoreEntryWire, done: (seq: number) => void): Promise<void> => {
      entries.push(e)
      after.push(done)
      chars += e.body.length
      if (chars >= SEG_MAX_CHARS || entries.length >= SEG_MAX_ENTRIES) await flush()
    }
    try {
      for (const o of this.activeRows(priv)) {
        await this.host.uploadFiles(o.object_id, o.local_id).catch((e) => console.warn('[sync] Attachments not stored:', e instanceof Error ? e.message : e))
        if (!this.state().announced.includes(o.object_id)) objects.push(await this.announce(o))
        const known = new Map((db.prepare('SELECT record_id, hash FROM sync_pushed WHERE object_id = ?').all(o.object_id) as { record_id: string; hash: string }[]).map((r) => [r.record_id, r.hash]))
        const records = this.host.collectRecords(o.local_id).filter((r) => known.get(recordId(r)) !== recordHash(r))
        const { key, version } = await this.host.currentContentKey(o)
        const pkey = `up:store:${o.object_id}`
        progress?.begin(pkey, o.local_id, 'up', records.length)
        runs.push(pkey)
        for (const r of records) {
          r.at = this.host.stampAt(o.object_id, r)
          const s = await this.host.sealRecord(o, r, key)
          await add({ object: o.object_id, id: s.id, body: s.body, keyVersion: version }, () => {
            this.host.markKnown(o.object_id, r)
            progress?.step(pkey)
          })
        }
        this.host.collab.ingestProject(o.object_id, o.local_id)
        const outbox = this.host.collab.outbox(o.object_id)
        progress?.grow(pkey, outbox.length)
        for (const p of outbox) {
          if (p.update.length > MAX_UPDATE_BYTES) {
            console.warn(`[sync] Change to ${p.doc} is too large for one entry (${p.update.length} bytes) – not stored`)
            this.host.collab.drop(p.rowid)
            continue
          }
          const rec: CrdtRecord = { t: 'crdt', v: { project_id: o.local_id, doc: p.doc, u: b64(p.update) } }
          const s = await this.host.sealCrdt(o, rec, p.update, key)
          await add({ object: o.object_id, id: s.id, body: s.body, keyVersion: version }, (seq) => {
            this.host.collab.sent(o.object_id, [{ rowid: p.rowid, doc: p.doc, entryId: s.id, seq }])
            progress?.step(pkey)
          })
        }
      }
      await flush()
    } finally {
      for (const k of runs) progress?.end(k)
    }
    return wrote
  }

  /** Voller eigener Stand aller abgeglichenen Projekte (Momentaufnahme; neues Gerät nach Kennungswechsel) */
  private async fullState(priv: string): Promise<StorePayload> {
    const db = this.host.repo.db
    const objects: ObjectWire[] = []
    const entries: StoreEntryWire[] = []
    for (const o of this.activeRows(priv)) {
      objects.push(await this.announce(o))
      const { key, version } = await this.host.currentContentKey(o)
      const known = new Map((db.prepare('SELECT record_id, hash, at FROM sync_pushed WHERE object_id = ?').all(o.object_id) as { record_id: string; hash: string; at: string }[]).map((r) => [r.record_id, r]))
      for (const r of this.host.collectRecords(o.local_id)) {
        const k = known.get(recordId(r))
        // Nur Fassungen, die schon im Log stehen (mit ihrem Zeitpunkt); Ungesendetes geht mit dem nächsten Segment
        if (!k || k.hash !== recordHash(r)) continue
        r.at = k.at
        const s = await this.host.sealRecord(o, r, key)
        entries.push({ object: o.object_id, id: s.id, body: s.body, keyVersion: version })
      }
      for (const d of db.prepare('SELECT doc_key, state FROM sync_crdt WHERE object_id = ?').all(o.object_id) as { doc_key: CrdtRecord['v']['doc']; state: Buffer }[]) {
        const update = new Uint8Array(d.state)
        if (update.length > MAX_UPDATE_BYTES) continue
        const s = await this.host.sealCrdt(o, { t: 'crdt', v: { project_id: o.local_id, doc: d.doc_key, u: b64(update), snap: true } }, update, key)
        entries.push({ object: o.object_id, id: s.id, body: s.body, keyVersion: version })
      }
    }
    return { objects, entries }
  }

  private async appendFull(c: { store: DeviceStore; me: LocalDevice }, priv: string): Promise<void> {
    const payload = await this.fullState(priv)
    const st = this.state()
    const head = await c.store.append(c.me, st.head, payload, st.snap, (h) => this.patch({ appending: h }))
    this.patch({ head, appending: null, sinceSnap: st.sinceSnap + 1, announced: payload.objects.map((o) => o.id) })
  }

  // ---------- Anhänge ----------

  /** Anhänge über den Speicher: dieselben Aufrufe wie beim Server (FileSync), abgebildet auf Dateien im eigenen Ordner */
  blobApi(): BlobApi {
    const self = this
    const blobPath = /^\/v1\/blobs\/([A-Za-z0-9_-]{16,64})(?:\/(complete)|\/parts\/(\d{1,6}))?$/
    return {
      async req<T>(method: string, path: string, body?: unknown): Promise<T> {
        const c = await self.ctx()
        if (method === 'POST' && /^\/v1\/objects\/[^/]+\/blobs$/.test(path)) {
          const b = body as { id: string; size: number; parts: number }
          self.blobSizes.set(b.id, { size: b.size, parts: b.parts })
          const s = await c.store.blobState(c.me, b.id)
          return { id: b.id, object: '', size: b.size, parts: b.parts, complete: s.complete, uploaded: s.uploaded, createdAt: '' } as T
        }
        const m = blobPath.exec(path)
        if (!m) throw new SyncHttpError(t('Not available in the storage'), 404)
        const id = m[1]
        if (method === 'POST' && m[2] === 'complete') {
          const sz = self.blobSizes.get(id)
          if (!sz) throw new SyncHttpError(t('File not announced'), 409)
          await c.store.blobComplete(c.me, id, sz.size, sz.parts)
          return { id, object: '', size: sz.size, parts: sz.parts, complete: true, uploaded: [], createdAt: '' } as T
        }
        if (method === 'GET' && !m[2] && !m[3]) {
          if (!self.peers.length) self.peers = await c.store.peers()
          const found = await c.store.blobFind(id, self.peers)
          // noch nicht (vollständig) im Speicher: später erneut, ohne die übrigen Anhänge aufzuhalten
          if (!found) throw new SyncHttpError(t('File is not in the storage yet'), 409)
          self.blobHomes.set(id, found.dev)
          return { id, object: '', size: found.size, parts: found.parts, complete: true, uploaded: [], createdAt: '' } as T
        }
        if (method === 'DELETE' && !m[2] && !m[3]) {
          await c.store.blobDelete(c.me, id)
          return undefined as T
        }
        throw new SyncHttpError(t('Not available in the storage'), 404)
      },
      async putBytes(path: string, data: Uint8Array): Promise<void> {
        const m = blobPath.exec(path)
        if (!m || m[3] === undefined) throw new SyncHttpError(t('Invalid path'), 400)
        const c = await self.ctx()
        await c.store.blobPut(c.me, m[1], Number(m[3]), data)
      },
      async getBytes(path: string): Promise<Uint8Array> {
        const m = blobPath.exec(path)
        if (!m || m[3] === undefined) throw new SyncHttpError(t('Invalid path'), 400)
        const dev = self.blobHomes.get(m[1])
        const c = await self.ctx()
        const got = dev ? await c.store.blobGet(dev, m[1], Number(m[3])) : null
        if (!got) throw new SyncHttpError(t('Part is not in the storage yet'), 409)
        return got
      }
    }
  }

  // ---------- Umzug ----------

  /** Vor dem Wechsel weg von „Nur Speicher“: Ziel (und S3-Geheimnis) als „alten Speicher“ merken */
  rememberOld(): StoreTarget | null {
    const st = this.state()
    if (!st.target) return null
    const sec = this.secrets()
    // Nur einen Speicher, in dem dieses Gerät eingetragen war: wer nur den Ordner gewählt (und sich nie gekoppelt) hat,
    // darf die Daten der anderen Geräte dort nicht über „Alten Speicher leeren“ löschen können
    if (!st.storeId || !st.deviceId || sec.device?.id !== st.deviceId) return null
    this.setSecrets({ ...sec, old: { target: st.target, ...(sec.secret ? { secret: sec.secret } : {}) } })
    return st.target
  }

  /** Alten Speicher leeren (nur auf ausdrücklichen Wunsch); nie den gerade benutzten */
  async clearOld(current: StorageMode): Promise<void> {
    const old = this.secrets().old
    if (!old) throw new Error(t('There\'s no old storage to empty'))
    const st = this.state()
    if (current === 'storage' && st.target && JSON.stringify(st.target) === JSON.stringify(old.target)) throw new Error(t('This is the storage this device is currently using'))
    await this.backendFor(old.target, old.secret).deleteTree(STORE_DIR)
    this.dropOld()
  }

  dropOld(): void {
    const sec = this.secrets()
    delete sec.old
    this.setSecrets(sec)
  }

  hasOld(): boolean {
    return !!this.secrets().old
  }
}

// ---------- Umzug zwischen Speicherorten (in der Engine benutzt) ----------

export function readMigration(repo: Repo): Migration | null {
  return repo.getSetting<Migration | null>(MIGRATE_KEY, null)
}

export function writeMigration(repo: Repo, m: Migration | null): void {
  if (m) repo.setSetting(MIGRATE_KEY, m)
  else repo.deleteSetting(MIGRATE_KEY)
}

export function migrationView(m: Migration | null, canClearOld: boolean): StorageMigration | null {
  if (!m) return null
  return { from: m.from, projects: m.projects.length, canClearOld: canClearOld && !!m.old, oldLabel: describeTarget(m.old) }
}

export type { Migration }
