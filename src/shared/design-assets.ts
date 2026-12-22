// Files of a design (images, fonts, styles …) that travel along during collaborative editing: path rules, limits and
// the check of foreign references. Pure logic; storage, sync and transfer: src/main/sync/design-assets.ts.
// The Yjs content of a design holds only references (path → blob, key, size, checksum), never the content itself.
import { BLOB_ID_RE, FILE_KEY_RE, PART_MAX, PART_MIN, SHA256_RE } from './synced-files'

/** Reference to an encrypted file on the server (like SyncedFileRef, the name is the path in the version folder) */
export interface DesignAssetRef {
  /** Blob ID on the server */
  b: string
  /** Key of the file (32 bytes, base64url) */
  k: string
  /** Size of the plaintext in bytes */
  s: number
  /** SHA-256 of the plaintext (hex) */
  h: string
  /** Plaintext bytes per part */
  p: number
}

/**
 * Largest single file of a design. A limit specific to designs (together with count and total per design): a design
 * is fully synced on every version, images in it are part of the page – not attachments, which no longer have a
 * fixed limit.
 */
export const DESIGN_ASSET_MAX_BYTES = 30 * 1024 * 1024
/** At most this many files per design */
export const DESIGN_ASSETS_MAX_FILES = 200
/** At most this many bytes per design (total) */
export const DESIGN_ASSETS_MAX_TOTAL = 200 * 1024 * 1024
/** Depth in the version folder (e.g. boards/img/icons/x.svg = 4) */
export const DESIGN_ASSET_MAX_DEPTH = 6

/**
 * Allowed extensions. No HTML (boards go through the Yjs text, a foreign reference must never overwrite a board),
 * nothing executable outside the sandboxed preview.
 */
export const DESIGN_ASSET_EXTS: ReadonlySet<string> = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.svg', '.ico', '.bmp',
  '.woff', '.woff2', '.ttf', '.otf',
  '.css', '.js', '.mjs', '.json', '.csv', '.txt', '.md', '.pdf',
  '.mp4', '.webm', '.mp3', '.wav', '.ogg'
])

/** Images: for these the preview shows a placeholder while the file is still being fetched */
export const DESIGN_IMAGE_EXTS: ReadonlySet<string> = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.svg', '.ico', '.bmp'])

/** Files of the design itself – never an asset */
const RESERVED = new Set(['design.json', 'index.html'])
/** A path segment: starts with a letter or digit (so never ".", ".." or hidden), then common characters */
const SEGMENT_RE = /^[\p{L}\p{N}][\p{L}\p{N} ._()+@,-]{0,119}$/u

export const assetExt = (path: string): string => {
  const base = path.slice(path.lastIndexOf('/') + 1)
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(dot).toLowerCase() : ''
}

/**
 * Check the path of an asset relative to the version folder (from own storage as well as from a foreign reference). null: invalid –
 * absolute, with ".."/".", backslash, colon, control characters, hidden segments, too deep, too long, not
 * normalized, disallowed extension or a file of the design itself.
 */
export function cleanAssetPath(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw || raw.length > 240) return null
  if (raw.normalize('NFC') !== raw) return null
  if (raw.startsWith('/') || /[\\:\u0000-\u001f\u007f]/.test(raw)) return null
  const segs = raw.split('/')
  if (segs.length > DESIGN_ASSET_MAX_DEPTH) return null
  for (const s of segs) if (!SEGMENT_RE.test(s) || s.endsWith(' ') || s.endsWith('.')) return null
  if (RESERVED.has(raw.toLowerCase())) return null
  if (!DESIGN_ASSET_EXTS.has(assetExt(raw))) return null
  return raw
}

/** A reference from a foreign source: all fields well-formed, otherwise null */
export function cleanAssetRef(v: unknown): DesignAssetRef | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const r = v as Record<string, unknown>
  if (typeof r.b !== 'string' || !BLOB_ID_RE.test(r.b)) return null
  if (typeof r.k !== 'string' || !FILE_KEY_RE.test(r.k)) return null
  if (!Number.isSafeInteger(r.s) || (r.s as number) < 0 || (r.s as number) > DESIGN_ASSET_MAX_BYTES) return null
  if (typeof r.h !== 'string' || !SHA256_RE.test(r.h)) return null
  if (!Number.isSafeInteger(r.p) || (r.p as number) < PART_MIN || (r.p as number) > PART_MAX) return null
  return { b: r.b, k: r.k, s: r.s as number, h: r.h, p: r.p as number }
}

/**
 * References (path → reference) from a foreign source: invalid paths and references are dropped, as are paths that differ
 * only in upper/lower case (they would hit the same file on macOS). Limits: count and total – whatever exceeds them
 * is dropped in a fixed order (by path), so all devices get the same result.
 */
export function cleanAssetRefs(v: unknown): Record<string, DesignAssetRef> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
  const out: Record<string, DesignAssetRef> = {}
  const lower = new Set<string>()
  let total = 0
  let n = 0
  for (const key of Object.keys(v as object).sort()) {
    const path = cleanAssetPath(key)
    const ref = path ? cleanAssetRef((v as Record<string, unknown>)[key]) : null
    if (!path || !ref || lower.has(path.toLowerCase())) continue
    if (n >= DESIGN_ASSETS_MAX_FILES || total + ref.s > DESIGN_ASSETS_MAX_TOTAL) continue
    lower.add(path.toLowerCase())
    total += ref.s
    n++
    out[path] = ref
  }
  return out
}
