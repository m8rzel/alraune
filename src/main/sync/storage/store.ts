// Geräte-Logs im Speicher („Nur Speicher“): eigenes Log anhängen, die Logs der anderen eigenen Geräte prüfen und lesen,
// Momentaufnahmen schreiben, gelesene Segmente aufräumen, Konfliktkopien entfernen, Anhänge und Kopplung ablegen.
// Was die Einträge bedeuten (Projekte, Nachrichten, Yjs), weiß nur die SyncEngine; hier geht es um Dateien und Prüfung.
import { randomBytes } from 'node:crypto'
import { fromUtf8, utf8, type DeviceCertificate } from '@protocol'
import type { StoreBackend } from './backend'
import {
  DEVICE_RE, GENESIS, SEG_RE, SNAP_RE, STORE_DIR, decodeDevice, decodeManifest, decodeRead, decodeSegment, devDir, encodeDevice, encodeManifest, encodeRead,
  encodeSegment, isConflictCopy, parseStoreInfo, segPath, snapPath, storeCheckOf, type ChainPos, type Manifest, type SegKind, type StoreInfo
} from './format'
import { t } from '@shared/i18n'

export interface LocalDevice { id: string; signPublic: Uint8Array; signSecret: Uint8Array }

export interface Peer {
  dev: string
  name: string
  createdAt: string
  signPublic: Uint8Array
  manifest: Manifest | null
  /** Lesestände dieses Geräts (Gerät → gelesen bis Nummer); null: noch keine */
  read: Record<string, number> | null
}

/** ok: aktuell · pending: Daten fehlen noch (Cloud-Ordner lädt nach) · rollback/fork/invalid: verändert oder zurückgesetzt */
export type PeerStatus = 'ok' | 'pending' | 'rollback' | 'fork' | 'invalid'

export const START: ChainPos = { seq: 0, hash: GENESIS }
const STORE_JSON = `${STORE_DIR}/store.json`
const BLOB_PART_RE = /^(\d{1,6})\.part$/

export class DeviceStore {
  constructor(
    readonly backend: StoreBackend,
    private readonly storeKey: Uint8Array,
    private readonly personSign: Uint8Array
  ) {}

  static async info(b: StoreBackend): Promise<StoreInfo | null> {
    return parseStoreInfo(await b.get(STORE_JSON))
  }

  /** Neuen Speicher anlegen (nur wenn dort noch keiner liegt) */
  static async create(b: StoreBackend, spaceKey: Uint8Array): Promise<StoreInfo> {
    const have = await DeviceStore.info(b)
    if (have) return have
    const store = randomBytes(16).toString('base64url')
    const info: StoreInfo = { v: 1, store, check: await storeCheckOf(spaceKey, store) }
    await b.put(STORE_JSON, utf8(JSON.stringify(info)))
    return info
  }

  async register(me: LocalDevice, cert: DeviceCertificate): Promise<void> {
    await this.backend.put(`${devDir(me.id)}/device.json`, await encodeDevice(this.storeKey, me.id, cert))
  }

  /** Alle Geräte mit gültigem Zertifikat dieser Person (Ordner ohne gültiges Zertifikat zählen nicht) */
  async peers(): Promise<Peer[]> {
    const out: Peer[] = []
    for (const e of await this.backend.list(`${STORE_DIR}/devices`)) {
      const dev = e.name.replace(/\/$/, '')
      if (!e.name.endsWith('/') || !DEVICE_RE.test(dev)) continue
      const d = await decodeDevice(this.storeKey, dev, this.personSign, await this.backend.get(`${devDir(dev)}/device.json`))
      if (!d) continue
      const manifest = await decodeManifest(await this.backend.get(`${devDir(dev)}/manifest.json`), dev, d.signPublic)
      const read = await decodeRead(await this.backend.get(`${devDir(dev)}/read.json`), dev, d.signPublic)
      out.push({ dev, name: d.cert.name, createdAt: d.cert.createdAt, signPublic: d.signPublic, manifest, read })
    }
    return out
  }

  /** Eigenes Manifest, wie es gerade im Speicher liegt */
  async ownManifest(me: LocalDevice): Promise<Manifest | null> {
    return decodeManifest(await this.backend.get(`${devDir(me.id)}/manifest.json`), me.id, me.signPublic)
  }

  /**
   * Segment anhängen: erst das Segment, dann das Manifest (Leser finden nie ein Manifest ohne sein Segment vor).
   * beforeManifest: das Gerät merkt sich den neuen Stand, bevor er gilt – bricht die App danach hart ab, erkennt es beim
   * nächsten Start das Manifest als eigenes wieder (statt als fremde Kette unter der eigenen Kennung).
   */
  async append<T>(me: LocalDevice, pos: ChainPos, payload: T, snap: ChainPos | null, beforeManifest?: (head: ChainPos) => void): Promise<ChainPos> {
    const seq = pos.seq + 1
    const s = await encodeSegment({ t: 'seg', dev: me.id, seq, prev: pos.hash, payload, storeKey: this.storeKey, signSecret: me.signSecret })
    await this.backend.put(segPath(me.id, seq), s.bytes)
    const head = { seq, hash: s.hash }
    beforeManifest?.(head)
    await this.writeManifest(me, head, snap)
    return head
  }

  async writeManifest(me: LocalDevice, head: ChainPos, snap: ChainPos | null): Promise<void> {
    await this.backend.put(`${devDir(me.id)}/manifest.json`, await encodeManifest(me.id, head, snap, me.signSecret))
  }

  /** Momentaufnahme bis `head` schreiben; ältere Momentaufnahmen danach entfernen */
  async snapshot<T>(me: LocalDevice, head: ChainPos, payload: T): Promise<ChainPos> {
    const s = await encodeSegment({ t: 'snap', dev: me.id, seq: head.seq, prev: head.hash, payload, storeKey: this.storeKey, signSecret: me.signSecret })
    await this.backend.put(snapPath(me.id, head.seq), s.bytes)
    await this.writeManifest(me, head, head)
    for (const e of await this.backend.list(`${devDir(me.id)}/snap`)) {
      const m = SNAP_RE.exec(e.name)
      if (m && Number(m[1]) < head.seq) await this.backend.delete(`${devDir(me.id)}/snap/${e.name}`)
    }
    return head
  }

  /**
   * Log eines anderen Geräts ab `pos` lesen. Jedes Segment muss vom Gerät signiert sein, die erwartete Nummer tragen und
   * an den Kettenwert des Vorgängers anschließen. Fehlt ein Segment, das laut Manifest da sein müsste (Cloud-Ordner lädt
   * noch), wird später weitergelesen. Sind Segmente nach dem Verdichten gelöscht, gilt die Momentaufnahme.
   */
  async pull<T>(peer: Peer, pos: ChainPos, apply: (payload: T, kind: SegKind, seq: number) => Promise<void>, onPos: (p: ChainPos) => void, max = 200): Promise<{ pos: ChainPos; status: PeerStatus }> {
    const m = peer.manifest
    if (!m) return { pos, status: 'pending' }
    if (m.head < pos.seq) return { pos, status: 'rollback' }
    if (m.head === pos.seq) return { pos, status: pos.seq === 0 || m.hash === pos.hash ? 'ok' : 'fork' }
    const listing = await this.backend.list(`${devDir(peer.dev)}/seg`)
    const present = new Set<number>()
    const pending = new Set<number>()
    for (const e of listing) {
      const x = SEG_RE.exec(e.name)
      if (!x) continue
      if (e.pending) pending.add(Number(x[1]))
      else present.add(Number(x[1]))
    }
    let cur = pos
    for (let n = 0; n < max && cur.seq < m.head; n++) {
      const next = cur.seq + 1
      if (!present.has(next)) {
        if (m.snap && m.snap.seq >= next && !pending.has(next)) {
          const snap = await decodeSegment<T>(await this.backend.get(snapPath(peer.dev, m.snap.seq)), {
            t: 'snap', dev: peer.dev, seq: m.snap.seq, prev: m.snap.hash, storeKey: this.storeKey, signPublic: peer.signPublic
          })
          if (!snap.ok) return { pos: cur, status: snap.reason === 'incomplete' ? 'pending' : 'invalid' }
          await apply(snap.payload, 'snap', m.snap.seq)
          cur = { seq: m.snap.seq, hash: m.snap.hash }
          onPos(cur)
          continue
        }
        return { pos: cur, status: 'pending' }
      }
      const r = await decodeSegment<T>(await this.backend.get(segPath(peer.dev, next)), {
        t: 'seg', dev: peer.dev, seq: next, prev: cur.hash, storeKey: this.storeKey, signPublic: peer.signPublic
      })
      if (!r.ok) return { pos: cur, status: r.reason === 'incomplete' ? 'pending' : 'invalid' }
      // Das signierte Manifest bestätigt den Kettenwert am Ende – vor dem Übernehmen: so fällt auch ein zweites,
      // gültig signiertes Segment derselben Nummer auf (kopierter Datenordner schreibt unter derselben Kennung)
      if (next === m.head && r.hash !== m.hash) return { pos: cur, status: 'invalid' }
      await apply(r.payload, 'seg', next)
      cur = { seq: next, hash: r.hash }
      onPos(cur)
    }
    return { pos: cur, status: cur.seq >= m.head ? 'ok' : 'pending' }
  }

  async writeRead(me: LocalDevice, read: Record<string, number>): Promise<void> {
    await this.backend.put(`${devDir(me.id)}/read.json`, await encodeRead(me.id, read, me.signSecret))
  }

  /**
   * Eigene Segmente löschen, die durch die Momentaufnahme ersetzt sind UND die alle bekannten Geräte gelesen haben.
   * Ein Gerät ohne Lesestand hält alles fest (lange offline: es liest später die Segmente, nicht nur die Momentaufnahme).
   */
  async prune(me: LocalDevice, snap: ChainPos | null, peers: Peer[]): Promise<number> {
    if (!snap) return 0
    let upTo = snap.seq
    for (const p of peers) if (p.dev !== me.id) upTo = Math.min(upTo, p.read?.[me.id] ?? 0)
    if (upTo <= 0) return 0
    let n = 0
    for (const e of await this.backend.list(`${devDir(me.id)}/seg`)) {
      const x = SEG_RE.exec(e.name)
      if (x && Number(x[1]) <= upTo) {
        await this.backend.delete(`${devDir(me.id)}/seg/${e.name}`)
        n++
      }
    }
    return n
  }

  /** Konfliktkopien im eigenen Ordner entfernen (nur dort: fremde Ordner fasst dieses Gerät nie an) */
  async cleanupConflicts(me: LocalDevice): Promise<number> {
    let n = 0
    for (const sub of ['', '/seg', '/snap']) {
      for (const e of await this.backend.list(`${devDir(me.id)}${sub}`)) {
        if (!e.pending && isConflictCopy(e.name)) {
          await this.backend.delete(`${devDir(me.id)}${sub}/${e.name}`)
          n++
        }
      }
    }
    return n
  }

  async removeDevice(dev: string): Promise<void> {
    if (!DEVICE_RE.test(dev)) throw new Error(t('Unknown device'))
    await this.backend.deleteTree(devDir(dev))
  }

  /** Ganzen Speicher leeren (nur auf ausdrücklichen Wunsch, z. B. nach dem Umzug) */
  async wipeAll(): Promise<void> {
    await this.backend.deleteTree(STORE_DIR)
  }

  // ---------- Anhänge (verschlüsselte Teile, siehe files.ts) ----------

  private blobDir(dev: string, id: string): string {
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(id)) throw new Error(t('Invalid file ID'))
    return `${devDir(dev)}/blobs/${id}`
  }

  async blobState(me: LocalDevice, id: string): Promise<{ uploaded: number[]; complete: boolean }> {
    const uploaded: number[] = []
    let complete = false
    for (const e of await this.backend.list(this.blobDir(me.id, id))) {
      const x = BLOB_PART_RE.exec(e.name)
      if (x && !e.pending) uploaded.push(Number(x[1]))
      if (e.name === 'done.json') complete = true
    }
    return { uploaded: uploaded.sort((a, b) => a - b), complete }
  }

  async blobPut(me: LocalDevice, id: string, idx: number, data: Uint8Array): Promise<void> {
    await this.backend.put(`${this.blobDir(me.id, id)}/${idx}.part`, data)
  }

  async blobComplete(me: LocalDevice, id: string, size: number, parts: number): Promise<void> {
    await this.backend.put(`${this.blobDir(me.id, id)}/done.json`, utf8(JSON.stringify({ size, parts })))
  }

  /** Abgeschlossenen Anhang bei irgendeinem eigenen Gerät finden */
  async blobFind(id: string, peers: Peer[]): Promise<{ dev: string; size: number; parts: number } | null> {
    for (const p of peers) {
      const raw = await this.backend.get(`${this.blobDir(p.dev, id)}/done.json`)
      if (!raw) continue
      try {
        const d = JSON.parse(fromUtf8(raw)) as { size: number; parts: number }
        if (Number.isSafeInteger(d.size) && Number.isSafeInteger(d.parts)) return { dev: p.dev, size: d.size, parts: d.parts }
      } catch {
        /* halb geschrieben: später */
      }
    }
    return null
  }

  blobGet(dev: string, id: string, idx: number): Promise<Uint8Array | null> {
    return this.backend.get(`${this.blobDir(dev, id)}/${idx}.part`)
  }

  async blobDelete(me: LocalDevice, id: string): Promise<void> {
    await this.backend.deleteTree(this.blobDir(me.id, id))
  }
}

// ---------- Kopplung über den Speicher (kurzlebige Dateien, nur Zufallszahlen und Verschlossenes) ----------

export type PairFile = 'challenge' | 'reveal' | 'answer'
const pairDir = (id: string): string => {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(id)) throw new Error(t('Invalid pairing'))
  return `${STORE_DIR}/pairing/${id}`
}

export async function pairPut(b: StoreBackend, id: string, f: PairFile, value: Record<string, string>): Promise<void> {
  await b.put(`${pairDir(id)}/${f}.json`, utf8(JSON.stringify({ ...value, at: new Date().toISOString() })))
}

export async function pairGet(b: StoreBackend, id: string, f: PairFile): Promise<Record<string, string> | null> {
  const raw = await b.get(`${pairDir(id)}/${f}.json`)
  if (!raw) return null
  try {
    const v = JSON.parse(fromUtf8(raw)) as Record<string, string>
    return v && typeof v === 'object' ? v : null
  } catch {
    return null
  }
}

export async function pairDelete(b: StoreBackend, id: string): Promise<void> {
  await b.deleteTree(pairDir(id))
}

/** Liegengebliebene Kopplungen (älter als eine Stunde) entfernen */
export async function pairCleanup(b: StoreBackend, maxAgeMs = 60 * 60_000): Promise<void> {
  for (const e of await b.list(`${STORE_DIR}/pairing`)) {
    const id = e.name.replace(/\/$/, '')
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(id)) continue
    const files = await Promise.all((['challenge', 'reveal', 'answer'] as const).map((f) => pairGet(b, id, f)))
    const at = Math.max(0, ...files.map((x) => (x?.at ? Date.parse(x.at) || 0 : 0)))
    if (at && Date.now() - at > maxAgeMs) await pairDelete(b, id).catch(() => undefined)
  }
}
