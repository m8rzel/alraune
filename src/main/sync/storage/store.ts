// Device logs in the storage ("Storage only"): append own log, verify and read the logs of the other own devices,
// write snapshots, clean up read segments, remove conflict copies, store attachments and pairing.
// Only the SyncEngine knows what the entries mean (projects, messages, Yjs); this is about files and verification.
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
  /** Read positions of this device (device → read up to number); null: none yet */
  read: Record<string, number> | null
}

/** ok: current · pending: data still missing (cloud folder is downloading) · rollback/fork/invalid: modified or reset */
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

  /** Create a new storage (only if none exists there yet) */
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

  /** All devices with a valid certificate of this person (folders without a valid certificate do not count) */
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

  /** Own manifest, as it currently lies in the storage */
  async ownManifest(me: LocalDevice): Promise<Manifest | null> {
    return decodeManifest(await this.backend.get(`${devDir(me.id)}/manifest.json`), me.id, me.signPublic)
  }

  /**
   * Append a segment: first the segment, then the manifest (readers never find a manifest without its segment).
   * beforeManifest: the device remembers the new state before it applies – if the app then hard-aborts, it recognizes
   * the manifest as its own on the next start (instead of as a foreign chain under its own ID).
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

  /** Write a snapshot up to `head`; remove older snapshots afterwards */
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
   * Read another device's log from `pos`. Every segment must be signed by the device, carry the expected number and
   * connect to the predecessor's chain value. If a segment is missing that should be there according to the manifest (cloud folder is still
   * downloading), reading continues later. If segments were deleted after compaction, the snapshot applies.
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
      // The signed manifest confirms the chain value at the end – before taking over: this way a second,
      // validly signed segment with the same number is also noticed (copied data folder writes under the same ID)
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
   * Delete own segments that are replaced by the snapshot AND that all known devices have read.
   * A device without a read position holds on to everything (long offline: it later reads the segments, not just the snapshot).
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

  /** Remove conflict copies in the own folder (only there: this device never touches foreign folders) */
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

  /** Empty the whole storage (only on explicit request, e.g. after moving) */
  async wipeAll(): Promise<void> {
    await this.backend.deleteTree(STORE_DIR)
  }

  // ---------- Attachments (encrypted parts, see files.ts) ----------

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

  /** Find a completed attachment at any own device */
  async blobFind(id: string, peers: Peer[]): Promise<{ dev: string; size: number; parts: number } | null> {
    for (const p of peers) {
      const raw = await this.backend.get(`${this.blobDir(p.dev, id)}/done.json`)
      if (!raw) continue
      try {
        const d = JSON.parse(fromUtf8(raw)) as { size: number; parts: number }
        if (Number.isSafeInteger(d.size) && Number.isSafeInteger(d.parts)) return { dev: p.dev, size: d.size, parts: d.parts }
      } catch {
        /* half written: later */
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

// ---------- Pairing via the storage (short-lived files, only random numbers and sealed data) ----------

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

/** Remove leftover pairings (older than an hour) */
export async function pairCleanup(b: StoreBackend, maxAgeMs = 60 * 60_000): Promise<void> {
  for (const e of await b.list(`${STORE_DIR}/pairing`)) {
    const id = e.name.replace(/\/$/, '')
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(id)) continue
    const files = await Promise.all((['challenge', 'reveal', 'answer'] as const).map((f) => pairGet(b, id, f)))
    const at = Math.max(0, ...files.map((x) => (x?.at ? Date.parse(x.at) || 0 : 0)))
    if (at && Date.now() - at > maxAgeMs) await pairDelete(b, id).catch(() => undefined)
  }
}
