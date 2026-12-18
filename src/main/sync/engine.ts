// Sync-Kern: Speicherort, Anmeldung, Schlüssel, Kopplung und Abgleich der Projekte mit dem eigenen Server.
// „Nur lokal“ (Standard): keine Verbindung, kein Timer, kein Schlüssel-Dialog. Aufbau: docs/KRYPTO.md.
import { randomBytes } from 'node:crypto'
import {
  b64, certifyDevice, createDeviceKeys, createRecovery, decodeOffer, deriveIdentity, exportIdentity, identityId, importIdentity,
  newKey, open, openJson, openPairing, pairingCode, pairingNonce, privateSpaceOf, recoveryToEntropy, sealForPerson, sealJson, sealPairing,
  seal, startPairing, verifyReveal, wipe, normalizeWords, sodium, deviceBindProof, unb64,
  type Account, type AuthPending, type AuthSession, type DeviceWire, type FeedPage, type Identity, type LiveMessage, type ObjectWire,
  type PairingAnswer, type PairingNonce, type PairingOffer, type PairingSecret, type SpaceWire
} from '@protocol'
import { PRODUCT_NAME } from '@shared/brand'
import type { Repo } from '../db/repo'
import type { StorageSetting, SyncDevice, SyncPhase, SyncStatus } from '@shared/api/sync'
import { SyncClient, SyncHttpError, normalizeServerUrl } from './client'
import { applyRecord, collectProject, localHash, recordHash, recordId, recordKey, type SyncRecord } from './records'
import { vaultGet, vaultSet } from './vault'

const STORAGE_KEY = 'sync.storage'
const ACCOUNT_KEY = 'sync.account'
const CURSOR_KEY = 'sync.cursor'
const PUSH_CHUNK = 200

interface StoredAccount { id: string; email: string; server: string; identityId: string | null; deviceId: string | null; lastSyncAt: string | null }
interface ObjectRow { object_id: string; space_id: string; local_kind: string; local_id: string; wrapped_key: string; active: number }
interface ObjectMeta { kind: 'project'; localId: string; name: string }

export interface SyncEngineDeps {
  repo: Repo
  dataDir: string
  deviceName: string
  /** Oberfläche neu laden lassen (Status) */
  emitStatus(): void
  /** Daten eines Projekts kamen an */
  emitApplied(projectId: string, threadIds: string[], newProject: boolean): void
  /** Adresse der gehosteten Cloud, falls es den Dienst schon gibt */
  cloudUrl?: string | null
}

/** Nur ISO-Zeitpunkte; was mehr als 5 Minuten in der Zukunft liegt (falsch gehende Uhr), zählt als jetzt */
function normalizeAt(at: unknown): string {
  const raw = typeof at === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(at) ? at : ''
  return raw > new Date(Date.now() + 5 * 60_000).toISOString() ? new Date().toISOString() : raw
}

export class SyncEngine {
  private client: SyncClient | null = null
  private pending: { pending: string; email: string } | null = null
  private recovery: { entropy: Uint8Array; words: string } | null = null
  private pairing: { secret: PairingSecret; offer: PairingOffer; code: string | null; confirmed: boolean } | null = null
  /** Altes Gerät während einer Kopplung: gesendete Zufallszahl und (nach dem Aufdecken) der Code */
  private inspecting: { offer: PairingOffer; nonce: string; code: string | null } | null = null
  private identity: Identity | null = null
  private spaceCache: { id: string; key: Uint8Array } | null = null
  private keys = new Map<string, Uint8Array>()
  private error: string | null = null
  private online = false
  private socket: WebSocket | null = null
  private timer: NodeJS.Timeout | null = null
  private pushTimer: NodeJS.Timeout | null = null
  private chain: Promise<unknown> = Promise.resolve()
  private stopped = false

  constructor(private deps: SyncEngineDeps) {}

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
    return {
      storage: this.storage(),
      phase,
      cloudAvailable: !!this.deps.cloudUrl,
      email: phase === 'off' ? null : (a?.email ?? this.pending?.email ?? null),
      identityId: phase === 'ready' ? (a?.identityId ?? null) : null,
      deviceName: this.deps.deviceName,
      online: phase === 'ready' && this.online,
      lastSyncAt: a?.lastSyncAt ?? null,
      error: this.error,
      projects: phase === 'ready' ? projects : []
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
    if (!this.client || this.client.base !== url) this.client = new SyncClient(url)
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
      return e instanceof Error ? e.message : 'Server nicht erreichbar'
    }
  }

  async setStorage(next: StorageSetting): Promise<SyncStatus> {
    const s: StorageSetting = next.mode === 'server' ? { mode: 'server', url: next.url ? normalizeServerUrl(next.url) : null } : { mode: next.mode, url: null }
    if (s.mode === 'server' && !s.url) throw new Error('Bitte die Adresse des Servers eintragen')
    if (s.mode === 'cloud' && !this.deps.cloudUrl) throw new Error(`${PRODUCT_NAME} Cloud ist noch nicht verfügbar`)
    if (s.mode === 'server') await new SyncClient(s.url!, null, null, 8000).info().catch((e) => this.fail(e))
    const before = this.serverUrl()
    const nextUrl = s.mode === 'server' ? s.url : s.mode === 'cloud' ? (this.deps.cloudUrl ?? null) : null
    // Wechsel weg vom bisherigen Server: dort die Anmeldung beenden (nur bei dieser bewussten Aktion, nie beim Start)
    if (before && nextUrl !== before) await this.endSession()
    this.deps.repo.setSetting(STORAGE_KEY, s)
    // Anderer Server: Anmeldung gilt nicht mehr (Daten auf diesem Gerät bleiben vollständig)
    if (this.serverUrl() !== before) this.disconnect()
    this.error = null
    this.start()
    this.changed()
    return this.status()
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
    const p = await startPairing(this.serverUrl()!)
    await this.api().req('POST', '/v1/pairing', { pairingId: p.offer.pairingId }).catch((x) => this.fail(x))
    this.pairCancel()
    this.pairing = { secret: p.secret, offer: p.offer, code: null, confirmed: false }
    return { text: p.text }
  }

  /** Neues Gerät: Mensch hat den Code auf beiden Geräten verglichen */
  pairConfirm(): boolean {
    if (!this.pairing?.code) throw new Error('Noch kein Code zum Vergleichen')
    this.pairing.confirmed = true
    return true
  }

  pairCancel(): void {
    if (this.pairing) wipe(this.pairing.secret.secretKey, this.pairing.secret.nonce)
    this.pairing = null
  }

  /** Neues Gerät: erst Zufallszahl des alten Geräts abwarten und eigene aufdecken (→ Code), dann die Antwort */
  async pairPoll(): Promise<{ done: boolean; code: string | null }> {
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
    const list = await this.api().req<DeviceWire[]>('GET', '/v1/devices').catch((x) => this.fail(x))
    const own = this.account()?.deviceId
    return list.map((d) => ({ id: d.id, name: d.name, createdAt: d.createdAt, lastSeenAt: d.lastSeenAt, current: d.id === own }))
  }

  async removeDevice(id: string): Promise<boolean> {
    if (id === this.account()?.deviceId) throw new Error('Dieses Gerät meldest du über „Abmelden“ ab')
    await this.api().req('DELETE', `/v1/devices/${encodeURIComponent(id)}`).catch((x) => this.fail(x))
    this.changed()
    return true
  }

  async signOut(): Promise<SyncStatus> {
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
    for (const k of ['token', 'identity', 'device'] as const) vaultSet(this.deps.repo, k, null)
    this.setAccount(null)
    this.deps.repo.deleteSetting(CURSOR_KEY)
    this.deps.repo.db.prepare('DELETE FROM sync_objects').run()
    this.deps.repo.db.prepare('DELETE FROM sync_pushed').run()
    this.pending = null
    this.cancelKey()
    this.pairCancel()
    this.forgetKeys()
  }

  private forgetKeys(): void {
    if (this.identity) wipe(this.identity.boxSecret, this.identity.signSecret)
    this.identity = null
    if (this.spaceCache) wipe(this.spaceCache.key)
    this.spaceCache = null
    for (const k of this.keys.values()) wipe(k)
    this.keys.clear()
  }

  // ---------- Bereiche und Objekte ----------

  private async privateSpace(): Promise<{ id: string; key: Uint8Array }> {
    if (this.spaceCache) return this.spaceCache
    const id = await this.loadIdentity()
    const own = await privateSpaceOf(id)
    // Was der Server als Schlüssel liefert, zählt nicht: nur ob der abgeleitete Bereich dort schon angelegt ist
    const spaces = await this.api().req<SpaceWire[]>('GET', '/v1/spaces')
    if (!spaces.some((x) => x.id === own.id && x.kind === 'private')) {
      await this.api().req('POST', '/v1/spaces', { id: own.id, kind: 'private', sealedKey: await sealForPerson(id.boxPublic, own.key) }).catch((x) => this.fail(x))
    }
    this.spaceCache = own
    return own
  }

  private async spaceKey(spaceId: string): Promise<Uint8Array> {
    const p = await this.privateSpace()
    if (p.id === spaceId) return p.key
    throw new Error('Unbekannter Bereich')
  }

  private async contentKey(objectId: string, spaceId: string, wrapped: string): Promise<Uint8Array> {
    const k = this.keys.get(objectId)
    if (k) return k
    const key = await open(await this.spaceKey(spaceId), wrapped, `${objectId}/key`)
    this.keys.set(objectId, key)
    return key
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
    if (row) {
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
        await this.api().req('POST', `/v1/spaces/${space.id}/objects`, { id: objectId, kind: 'project', wrappedKey, meta }).catch((x) => this.fail(x))
        this.keys.set(objectId, key)
        db.prepare("INSERT INTO sync_objects (object_id, space_id, local_kind, local_id, wrapped_key, active, created_at) VALUES (?, ?, 'project', ?, ?, 1, ?)").run(
          objectId, space.id, projectId, wrappedKey, new Date().toISOString()
        )
      })
    }
    this.changed()
    await this.syncNow().catch(() => undefined)
    return this.status()
  }

  // ---------- Abgleich ----------

  async syncNow(): Promise<SyncStatus> {
    if (this.phase() !== 'ready') return this.status()
    await this.serial(async () => {
      try {
        // Erst holen, dann senden: eine Änderung vom anderen Gerät kommt an, bevor die eigene (ältere) Fassung sie überholt
        await this.pull()
        await this.push()
        this.error = null
        this.online = true
        const a = this.account()
        if (a) this.setAccount({ ...a, lastSyncAt: new Date().toISOString() })
      } catch (e) {
        this.online = false
        // Nur Meldungen des Servers zeigen; Rohtexte aus Krypto oder Datenbank gehen ins Log
        if (e instanceof SyncHttpError) this.error = e.status === 401 ? 'Anmeldung abgelaufen – bitte neu anmelden' : e.message
        else {
          console.warn('[sync] Abgleich fehlgeschlagen:', e instanceof Error ? e.message : e)
          this.error = 'Abgleich fehlgeschlagen – der Server ist nicht erreichbar oder die Daten passen nicht'
        }
      }
    })
    this.changed()
    return this.status()
  }

  /** Eintrags-Kennung mit dem Inhalts-Schlüssel verschlüsselt gehasht: der Server kann keine Vermutung über Inhalte bestätigen */
  private async entryId(r: SyncRecord, key: Uint8Array): Promise<string> {
    const s = await sodium()
    return b64(s.crypto_generichash(16, recordKey(r), key))
  }

  private async push(): Promise<void> {
    const db = this.deps.repo.db
    const rows = db.prepare("SELECT * FROM sync_objects WHERE active = 1 AND local_kind = 'project'").all() as ObjectRow[]
    for (const o of rows) {
      const known = new Map(
        (db.prepare('SELECT record_id, hash FROM sync_pushed WHERE object_id = ?').all(o.object_id) as { record_id: string; hash: string }[]).map((r) => [r.record_id, r.hash])
      )
      // Nur, was der Server in dieser Fassung noch nicht hat (neu, geändert, fertig gestreamt, umbenannt)
      const records = collectProject(this.deps.repo, o.local_id).filter((r) => known.get(recordId(r)) !== recordHash(r))
      if (!records.length) continue
      const key = await this.contentKey(o.object_id, o.space_id, o.wrapped_key)
      // Zeitpunkt dieser Fassung: bei konkurrierenden Änderungen gewinnt überall die zuletzt hochgeladene
      const at = new Date().toISOString()
      for (const r of records) r.at = at
      for (let i = 0; i < records.length; i += PUSH_CHUNK) {
        const part = records.slice(i, i + PUSH_CHUNK)
        const entries = await Promise.all(
          part.map(async (r) => {
            const id = await this.entryId(r, key)
            return { id, body: await sealJson(key, r, `${o.object_id}/${id}`) }
          })
        )
        await this.api().req('POST', `/v1/objects/${o.object_id}/log`, { entries })
        for (const r of part) this.markKnown(o.object_id, r)
      }
    }
  }

  private markKnown(objectId: string, r: SyncRecord): void {
    this.deps.repo.db
      .prepare('INSERT INTO sync_pushed (object_id, record_id, hash, at) VALUES (?, ?, ?, ?) ON CONFLICT(object_id, record_id) DO UPDATE SET hash = excluded.hash, at = excluded.at')
      .run(objectId, recordId(r), recordHash(r), normalizeAt(r.at))
  }

  private hasUnsentChange(objectId: string, r: SyncRecord): boolean {
    const mine = localHash(this.deps.repo, r)
    if (mine === null || mine === recordHash(r)) return false
    const kn = this.deps.repo.db.prepare('SELECT hash FROM sync_pushed WHERE object_id = ? AND record_id = ?').get(objectId, recordId(r)) as { hash: string } | undefined
    return !!kn && kn.hash !== mine
  }

  /** Ist die geholte Fassung jünger als die, die dieses Gerät zuletzt hochgeladen oder geholt hat? (gleich alt: feste Reihenfolge über die Prüfsumme) */
  private isNewer(objectId: string, r: SyncRecord): boolean {
    const kn = this.deps.repo.db.prepare('SELECT hash, at FROM sync_pushed WHERE object_id = ? AND record_id = ?').get(objectId, recordId(r)) as { hash: string; at: string } | undefined
    if (!kn) return true
    const at = normalizeAt(r.at)
    return at > kn.at || (at === kn.at && recordHash(r) > kn.hash)
  }

  private async pull(): Promise<void> {
    const db = this.deps.repo.db
    const own = this.account()?.deviceId ?? null
    for (let guard = 0; guard < 1000; guard++) {
      const after = this.deps.repo.getSetting<number>(CURSOR_KEY, 0)
      const page = await this.api().req<FeedPage>('GET', `/v1/feed?after=${after}&limit=500`)
      for (const ob of page.objects) await this.adoptObject(ob)
      const touched = new Map<string, { threads: Set<string>; created: boolean }>()
      for (const e of page.entries) {
        if (own && e.device === own) continue
        const row = db.prepare('SELECT * FROM sync_objects WHERE object_id = ?').get(e.object) as ObjectRow | undefined
        if (!row || !row.active) continue
        const key = await this.contentKey(row.object_id, row.space_id, row.wrapped_key)
        let rec: SyncRecord
        try {
          rec = await openJson<SyncRecord>(key, e.body, `${e.object}/${e.id}`)
        } catch {
          continue // verändert oder fremd: überspringen statt anwenden
        }
        if (rec.t !== 'project' && rec.v.project_id !== row.local_id) continue
        if (rec.t === 'project' && rec.v.id !== row.local_id) continue
        // Ältere Fassung (z. B. eine Umbenennung, die hier schon überholt ist): nicht zurückdrehen
        if (!this.isNewer(row.object_id, rec)) continue
        // Hier gibt es eine eigene, noch nicht hochgeladene Änderung: sie bleibt und geht beim nächsten Senden mit neuerem Zeitpunkt hinaus
        if (this.hasUnsentChange(row.object_id, rec)) continue
        const res = applyRecord(this.deps.repo, this.deps.dataDir, rec)
        // Geholte Fassung gilt als bekannt: wird nicht als Echo zurückgeschickt
        this.markKnown(row.object_id, rec)
        if (!res.changed) continue
        const t = touched.get(res.projectId) ?? { threads: new Set<string>(), created: false }
        if (res.threadId) t.threads.add(res.threadId)
        if (rec.t === 'project') t.created = true
        touched.set(res.projectId, t)
      }
      this.deps.repo.setSetting(CURSOR_KEY, page.last)
      for (const [pid, t] of touched) this.deps.emitApplied(pid, [...t.threads], t.created)
      if (!page.more) break
    }
  }

  /** Objekt von einem anderen Gerät übernehmen (Zuordnung anlegen) */
  private async adoptObject(ob: ObjectWire): Promise<void> {
    const db = this.deps.repo.db
    if (ob.deleted || ob.kind !== 'project') return
    if (db.prepare('SELECT 1 FROM sync_objects WHERE object_id = ?').get(ob.id)) return
    // Nur Objekte im eigenen (abgeleiteten) privaten Bereich; fremde Bereiche kommen erst mit dem Teilen (Phase 2)
    if (ob.space !== (await this.privateSpace()).id) return
    let meta: ObjectMeta
    try {
      const key = await this.contentKey(ob.id, ob.space, ob.wrappedKey)
      meta = await openJson<ObjectMeta>(key, ob.meta, `${ob.id}/meta`)
    } catch {
      return
    }
    if (meta.kind !== 'project' || !/^[A-Za-z0-9_-]{1,80}$/.test(meta.localId)) return
    // Ein Projekt mit derselben Kennung hat hier schon eine Zuordnung (z. B. nach erneutem Anmelden): nicht doppeln
    if (db.prepare("SELECT 1 FROM sync_objects WHERE local_kind = 'project' AND local_id = ?").get(meta.localId)) return
    db.prepare("INSERT INTO sync_objects (object_id, space_id, local_kind, local_id, wrapped_key, active, created_at) VALUES (?, ?, 'project', ?, ?, 1, ?)").run(
      ob.id, ob.space, meta.localId, ob.wrappedKey, new Date().toISOString()
    )
  }

  // ---------- Hintergrund ----------

  /** Ein lokales Ereignis betrifft ein Projekt: bald hochladen, wenn es abgeglichen wird */
  touched(projectId: string): void {
    if (this.phase() !== 'ready' || this.stopped) return
    const on = this.deps.repo.db.prepare("SELECT 1 FROM sync_objects WHERE local_kind = 'project' AND local_id = ? AND active = 1").get(projectId)
    if (!on) return
    if (this.pushTimer) clearTimeout(this.pushTimer)
    this.pushTimer = setTimeout(() => void this.syncNow(), 1500)
  }

  /** Abgleich im Hintergrund starten (nur wenn eingerichtet); bei „Nur lokal“ passiert nichts */
  start(): void {
    this.stopped = false
    if (this.phase() !== 'ready') return
    if (!this.timer) this.timer = setInterval(() => void this.syncNow(), 60_000)
    this.connectLive()
    void this.syncNow()
  }

  stop(): void {
    this.stopped = true
    if (this.timer) clearInterval(this.timer)
    if (this.pushTimer) clearTimeout(this.pushTimer)
    this.timer = this.pushTimer = null
    this.socket?.close()
    this.socket = null
    this.online = false
  }

  private connectLive(): void {
    if (this.socket || typeof WebSocket === 'undefined') return
    const url = this.serverUrl()
    const token = vaultGet(this.deps.repo, 'token')
    if (!url || !token) return
    const ws = new WebSocket(url.replace(/^http/, 'ws') + '/v1/live')
    this.socket = ws
    ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', token }))
    ws.onmessage = (ev) => {
      let m: LiveMessage
      try {
        m = JSON.parse(String(ev.data)) as LiveMessage
      } catch {
        return
      }
      if (m.type === 'feed' && m.last > this.deps.repo.getSetting<number>(CURSOR_KEY, 0)) void this.syncNow()
    }
    ws.onclose = () => {
      if (this.socket === ws) this.socket = null
      // Neu verbinden, solange eingerichtet (der Minuten-Abgleich läuft unabhängig weiter)
      if (!this.stopped && this.phase() === 'ready') setTimeout(() => this.connectLive(), 10_000).unref?.()
    }
    ws.onerror = () => undefined
  }
}

