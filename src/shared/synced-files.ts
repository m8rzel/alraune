// Synced attachments: references to encrypted files on the sync server (src/main/sync/files.ts, docs/CRYPTO.md).
// A message carries them in meta.files (goes along with the project, so it lies sealed in the log); the receiving device
// stores the fetched file and records it only locally in meta.files_local (does not go along, not part of the checksum).

import { isImagePath, type FileAttachment, type MessageAttachment } from './attachments'

/** Reference to an encrypted file on the server (short fields, because they are in every version of the message) */
export interface SyncedFileRef {
  /** Blob ID on the server */
  b: string
  /** Key of the file (32 bytes, base64url) */
  k: string
  /** File name (without path) */
  n: string
  /** Size of the plaintext in bytes */
  s: number
  /** SHA-256 of the plaintext (hex) */
  h: string
  /** Plaintext bytes per part */
  p: number
}

/** Locally stored copy of a received file */
export interface SyncedFileLocal {
  b: string
  path: string
  name: string
}

export const SYNCED_FILES_MAX = 20
export const BLOB_ID_RE = /^[A-Za-z0-9_-]{16,64}$/
export const FILE_KEY_RE = /^[A-Za-z0-9_-]{43}$/
export const SHA256_RE = /^[0-9a-f]{64}$/
/** Limits for the part size a recipient accepts */
export const PART_MIN = 64 * 1024
export const PART_MAX = 8 * 1024 * 1024
/**
 * At most this many parts per file – technical limit of the server (MAX_PARTS in server/src/blob-routes.ts). There is no
 * fixed size limit; at 4 MB per part that gives a good 40 GB per file.
 */
export const BLOB_MAX_PARTS = 10_000

/** File name without path components, control characters and leading dots – never a way out of the target folder */
export function safeFileName(raw: string): string {
  const base = String(raw).split(/[/\\]/).pop() ?? ''
  const clean = base.replace(/[\u0000-\u001f\u007f:]/g, '_').replace(/^\.+/, '_').slice(-120).trim()
  return clean || 'anhang'
}

/** Number of parts of a file (empty file: one empty part) */
export const partsOf = (size: number, partSize: number): number => Math.max(1, Math.ceil(size / partSize))

/** Check references from a foreign source and bring them into a fixed form (otherwise the message checksum fluctuates); invalid ones are dropped */
export function cleanFileRefs(v: unknown): SyncedFileRef[] {
  if (!Array.isArray(v)) return []
  const out: SyncedFileRef[] = []
  const seen = new Set<string>()
  for (const x of v.slice(0, SYNCED_FILES_MAX)) {
    if (!x || typeof x !== 'object') continue
    const r = x as Record<string, unknown>
    if (typeof r.b !== 'string' || !BLOB_ID_RE.test(r.b) || seen.has(r.b)) continue
    if (typeof r.k !== 'string' || !FILE_KEY_RE.test(r.k)) continue
    if (typeof r.n !== 'string' || !r.n) continue
    if (!Number.isSafeInteger(r.s) || (r.s as number) < 0) continue
    if (typeof r.h !== 'string' || !SHA256_RE.test(r.h)) continue
    if (!Number.isSafeInteger(r.p) || (r.p as number) < PART_MIN || (r.p as number) > PART_MAX) continue
    // no fixed size limit, but never more parts than a server accepts (otherwise the recipient waits forever)
    if (partsOf(r.s as number, r.p as number) > BLOB_MAX_PARTS) continue
    seen.add(r.b)
    out.push({ b: r.b, k: r.k, n: safeFileName(r.n), s: r.s as number, h: r.h, p: r.p as number })
  }
  return out
}

/** Local copies from meta.files_local (written only by the own device) */
export function localFiles(meta: unknown): SyncedFileLocal[] {
  const list = meta && typeof meta === 'object' ? (meta as Record<string, unknown>).files_local : null
  if (!Array.isArray(list)) return []
  return list.filter(
    (x): x is SyncedFileLocal => !!x && typeof x === 'object' && typeof (x as SyncedFileLocal).path === 'string' && typeof (x as SyncedFileLocal).name === 'string'
  )
}

/**
 * Attachments for display: if this device fetched the files of a message via the server, they replace the
 * file attachments from the text (which hold paths of the other device or – when shared – none at all). Context texts stay.
 */
export function withSyncedFiles(list: MessageAttachment[], meta: unknown): MessageAttachment[] {
  const local = localFiles(meta)
  if (!local.length) return list
  const files: FileAttachment[] = local.map((f) => ({ kind: isImagePath(f.name) ? 'image' : 'file', path: f.path, name: f.name }))
  return [...files, ...list.filter((a) => a.kind === 'doc')]
}
