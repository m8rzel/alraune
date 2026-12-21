// Dateiformat von „Nur Speicher“ (docs/CRYPTO.md, Abschnitt „Nur Speicher“). Alles, was im Speicher liegt, ist
// verschlüsselt (Speicher-Schlüssel, aus dem Personen-Schlüssel abgeleitet) oder enthält nur Zufallskennungen,
// Nummern und Prüfwerte. Jedes Gerät schreibt nur in seinen eigenen Ordner:
//
//   alraune-store-v1/store.json                       { v, store, check }   – Kennung des Speichers + Prüfwert der Wörter
//   alraune-store-v1/devices/<dev>/device.json        { v, dev, ct }        – Geräte-Zertifikat (verschlüsselt)
//   alraune-store-v1/devices/<dev>/manifest.json      signiert: höchste Nummer, Kettenwert, Momentaufnahme
//   alraune-store-v1/devices/<dev>/read.json          signiert: bis wohin dieses Gerät die anderen gelesen hat
//   alraune-store-v1/devices/<dev>/seg/<nr>.seg       Segment: verschlüsselt, signiert, Nummer + Vorgänger-Hash
//   alraune-store-v1/devices/<dev>/snap/<nr>.snap     Momentaufnahme (gleiches Format, ersetzt Segmente bis <nr>)
//   alraune-store-v1/devices/<dev>/blobs/<id>/…        Anhänge (je Teil verschlüsselt, siehe files.ts)
//   alraune-store-v1/pairing/<id>/…                    Kopplung eines neuen Geräts (kurzlebig, nur Verschlossenes)
//
// Geräte-Kennung = Hash des Geräte-Signaturschlüssels: der Ordnername ist an den Schlüssel gebunden.
import { b64, fromUtf8, open, seal, sodium, unb64, utf8, type DeviceCertificate, verifyDeviceCertificate } from '@protocol'

export const STORE_DIR = 'alraune-store-v1'
/** Vorgänger des ersten Segments */
export const GENESIS = 'genesis'
export const DEVICE_RE = /^d[A-Za-z0-9_-]{16}$/
export const SEG_RE = /^(\d{12})\.seg$/
export const SNAP_RE = /^(\d{12})\.snap$/
const HASH_RE = /^[A-Za-z0-9_-]{43}$/

export const seqName = (n: number): string => String(n).padStart(12, '0')
export const devDir = (dev: string): string => `${STORE_DIR}/devices/${dev}`
export const segPath = (dev: string, seq: number): string => `${devDir(dev)}/seg/${seqName(seq)}.seg`
export const snapPath = (dev: string, seq: number): string => `${devDir(dev)}/snap/${seqName(seq)}.snap`

/** Speicher-Schlüssel: aus dem (abgeleiteten) Schlüssel des privaten Bereichs und der Kennung des Speichers */
export async function storeKeyOf(spaceKey: Uint8Array, storeId: string): Promise<Uint8Array> {
  return (await sodium()).crypto_generichash(32, utf8(`alraune-store-key-v1\n${storeId}`), spaceKey)
}

/** Prüfwert in store.json: passen die Wörter zu diesem Speicher? (verrät ohne die Wörter nichts) */
export async function storeCheckOf(spaceKey: Uint8Array, storeId: string): Promise<string> {
  return b64((await sodium()).crypto_generichash(32, utf8(`alraune-store-check-v1\n${storeId}`), spaceKey))
}

export async function deviceIdOf(signPublic: Uint8Array): Promise<string> {
  return 'd' + b64((await sodium()).crypto_generichash(12, signPublic, utf8('alraune-store-device-v1')))
}

export interface StoreInfo { v: 1; store: string; check: string }

export function parseStoreInfo(bytes: Uint8Array | null): StoreInfo | null {
  if (!bytes) return null
  try {
    const j = JSON.parse(fromUtf8(bytes)) as StoreInfo
    if (j.v !== 1 || typeof j.store !== 'string' || !/^[A-Za-z0-9_-]{16,32}$/.test(j.store) || typeof j.check !== 'string' || !HASH_RE.test(j.check)) return null
    return j
  } catch {
    return null
  }
}

// ---------- Geräte ----------

export interface DeviceFile { v: 1; dev: string; ct: string }

export async function encodeDevice(storeKey: Uint8Array, dev: string, cert: DeviceCertificate): Promise<Uint8Array> {
  const f: DeviceFile = { v: 1, dev, ct: await seal(storeKey, utf8(JSON.stringify(cert)), `alraune-store/device/${dev}`) }
  return utf8(JSON.stringify(f))
}

/** Zertifikat öffnen und prüfen: von dieser Person signiert, Ordnername passt zum Geräte-Schlüssel */
export async function decodeDevice(storeKey: Uint8Array, dev: string, personSign: Uint8Array, bytes: Uint8Array | null): Promise<{ cert: DeviceCertificate; signPublic: Uint8Array } | null> {
  if (!bytes) return null
  try {
    const f = JSON.parse(fromUtf8(bytes)) as DeviceFile
    if (f.v !== 1 || f.dev !== dev || typeof f.ct !== 'string') return null
    const cert = JSON.parse(fromUtf8(await open(storeKey, f.ct, `alraune-store/device/${dev}`))) as DeviceCertificate
    if (!(await verifyDeviceCertificate(cert)) || cert.person !== b64(personSign)) return null
    const signPublic = unb64(cert.device)
    if ((await deviceIdOf(signPublic)) !== dev) return null
    return { cert, signPublic }
  } catch {
    return null
  }
}

// ---------- Segmente und Momentaufnahmen ----------

export type SegKind = 'seg' | 'snap'

export interface SegmentFile { v: 1; t: SegKind; dev: string; seq: number; prev: string; ct: string; sig: string }

async function ctHash(ct: string): Promise<string> {
  return b64((await sodium()).crypto_generichash(32, utf8(ct), null))
}

const headerBytes = (t: SegKind, dev: string, seq: number, prev: string, h: string): Uint8Array => utf8(`alraune-store-seg-v1\n${t}\n${dev}\n${seq}\n${prev}\n${h}`)

/** Kettenwert eines Segments: Hash über den signierten Kopf (Art, Gerät, Nummer, Vorgänger, Inhalts-Hash) */
async function chainOf(header: Uint8Array): Promise<string> {
  return b64((await sodium()).crypto_generichash(32, header, null))
}

export async function encodeSegment(o: { t: SegKind; dev: string; seq: number; prev: string; payload: unknown; storeKey: Uint8Array; signSecret: Uint8Array }): Promise<{ bytes: Uint8Array; hash: string }> {
  const s = await sodium()
  const ct = await seal(o.storeKey, utf8(JSON.stringify(o.payload)), `alraune-store/${o.t}/${o.dev}/${o.seq}`)
  const header = headerBytes(o.t, o.dev, o.seq, o.prev, await ctHash(ct))
  const f: SegmentFile = { v: 1, t: o.t, dev: o.dev, seq: o.seq, prev: o.prev, ct, sig: b64(s.crypto_sign_detached(header, o.signSecret)) }
  // Momentaufnahme: ihr „Kettenwert“ ist der des Segments, das sie abschließt (prev) – das nächste Segment hängt daran
  return { bytes: utf8(JSON.stringify(f)), hash: o.t === 'snap' ? o.prev : await chainOf(header) }
}

/**
 * incomplete: halb geschrieben/noch nicht ganz synchronisiert (später erneut) · invalid: Signatur oder Inhalt passt nicht
 * (verändert oder fremd) · seq: Nummer/Gerät passt nicht zum Platz (umsortiert, zurückgespielt) · chain: Vorgänger passt
 * nicht (weggelassen, ausgetauscht)
 */
export type SegmentResult<T> = { ok: true; payload: T; hash: string; prev: string } | { ok: false; reason: 'incomplete' | 'invalid' | 'seq' | 'chain' }

export async function decodeSegment<T>(
  bytes: Uint8Array | null,
  want: { t: SegKind; dev: string; seq: number; prev: string | null; storeKey: Uint8Array; signPublic: Uint8Array }
): Promise<SegmentResult<T>> {
  if (!bytes || !bytes.length) return { ok: false, reason: 'incomplete' }
  let f: SegmentFile
  try {
    f = JSON.parse(fromUtf8(bytes)) as SegmentFile
  } catch {
    return { ok: false, reason: 'incomplete' }
  }
  if (!f || f.v !== 1 || typeof f.ct !== 'string' || typeof f.sig !== 'string' || typeof f.prev !== 'string' || typeof f.seq !== 'number') return { ok: false, reason: 'incomplete' }
  const header = headerBytes(f.t, f.dev, f.seq, f.prev, await ctHash(f.ct))
  const s = await sodium()
  let sigOk = false
  try {
    sigOk = s.crypto_sign_verify_detached(unb64(f.sig), header, want.signPublic)
  } catch {
    sigOk = false
  }
  if (!sigOk) return { ok: false, reason: 'invalid' }
  if (f.t !== want.t || f.dev !== want.dev || f.seq !== want.seq) return { ok: false, reason: 'seq' }
  if (want.prev !== null && f.prev !== want.prev) return { ok: false, reason: 'chain' }
  let payload: T
  try {
    payload = JSON.parse(fromUtf8(await open(want.storeKey, f.ct, `alraune-store/${f.t}/${f.dev}/${f.seq}`))) as T
  } catch {
    return { ok: false, reason: 'invalid' }
  }
  return { ok: true, payload, hash: f.t === 'snap' ? f.prev : await chainOf(header), prev: f.prev }
}

// ---------- Manifest ----------

export interface ChainPos { seq: number; hash: string }

export interface Manifest { v: 1; dev: string; head: number; hash: string; snap: ChainPos | null; at: string; sig: string }

const manifestBytes = (m: Omit<Manifest, 'sig'>): Uint8Array =>
  utf8(`alraune-store-manifest-v1\n${m.dev}\n${m.head}\n${m.hash}\n${m.snap ? `${m.snap.seq}:${m.snap.hash}` : '-'}\n${m.at}`)

export async function encodeManifest(dev: string, head: ChainPos, snap: ChainPos | null, signSecret: Uint8Array, at = new Date().toISOString()): Promise<Uint8Array> {
  const m = { v: 1 as const, dev, head: head.seq, hash: head.hash, snap, at }
  const sig = b64((await sodium()).crypto_sign_detached(manifestBytes(m), signSecret))
  return utf8(JSON.stringify({ ...m, sig }))
}

export async function decodeManifest(bytes: Uint8Array | null, dev: string, signPublic: Uint8Array): Promise<Manifest | null> {
  if (!bytes) return null
  try {
    const m = JSON.parse(fromUtf8(bytes)) as Manifest
    if (m.v !== 1 || m.dev !== dev || !Number.isSafeInteger(m.head) || m.head < 0 || typeof m.hash !== 'string' || typeof m.at !== 'string') return null
    if (m.snap !== null && (!m.snap || !Number.isSafeInteger(m.snap.seq) || typeof m.snap.hash !== 'string' || m.snap.seq > m.head)) return null
    const ok = (await sodium()).crypto_sign_verify_detached(unb64(m.sig), manifestBytes(m), signPublic)
    return ok ? m : null
  } catch {
    return null
  }
}

// ---------- Lesestände ----------

export interface ReadFile { v: 1; dev: string; read: Record<string, number>; at: string; sig: string }

const readBytes = (dev: string, read: Record<string, number>, at: string): Uint8Array =>
  utf8(`alraune-store-read-v1\n${dev}\n${JSON.stringify(Object.entries(read).sort(([a], [b]) => (a < b ? -1 : 1)))}\n${at}`)

export async function encodeRead(dev: string, read: Record<string, number>, signSecret: Uint8Array, at = new Date().toISOString()): Promise<Uint8Array> {
  const sig = b64((await sodium()).crypto_sign_detached(readBytes(dev, read, at), signSecret))
  return utf8(JSON.stringify({ v: 1, dev, read, at, sig } satisfies ReadFile))
}

export async function decodeRead(bytes: Uint8Array | null, dev: string, signPublic: Uint8Array): Promise<Record<string, number> | null> {
  if (!bytes) return null
  try {
    const r = JSON.parse(fromUtf8(bytes)) as ReadFile
    if (r.v !== 1 || r.dev !== dev || !r.read || typeof r.read !== 'object') return null
    for (const [k, v] of Object.entries(r.read)) if (!DEVICE_RE.test(k) || !Number.isSafeInteger(v) || v < 0) return null
    const ok = (await sodium()).crypto_sign_verify_detached(unb64(r.sig), readBytes(dev, r.read, r.at), signPublic)
    return ok ? r.read : null
  } catch {
    return null
  }
}

/** Konfliktkopien von Cloud-Ordnern („000001 (1).seg“, „… (conflicted copy …)“, „000001 2.seg“, „… (Konflikt …)“) */
export function isConflictCopy(name: string): boolean {
  if (name.endsWith('/')) return false
  return /(\s\(\d+\)|\s\d+|conflicted copy|Konflikt|Kopie|copy)/i.test(name) && !SEG_RE.test(name) && !SNAP_RE.test(name)
}
