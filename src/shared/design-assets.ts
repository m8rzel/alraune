// Dateien eines Designs (Bilder, Schriften, Stile …), die beim gemeinsamen Bearbeiten mitgehen: Pfadregeln, Grenzen und
// die Prüfung fremder Verweise. Reine Logik; Ablage, Abgleich und Übertragung: src/main/sync/design-assets.ts.
// Im Yjs-Inhalt eines Designs stehen nur Verweise (Pfad → Blob, Schlüssel, Größe, Prüfsumme), nie der Inhalt selbst.
import { BLOB_ID_RE, FILE_KEY_RE, PART_MAX, PART_MIN, SHA256_RE } from './synced-files'

/** Verweis auf eine verschlüsselte Datei beim Server (wie SyncedFileRef, der Name ist der Pfad im Versionsordner) */
export interface DesignAssetRef {
  /** Blob-Kennung beim Server */
  b: string
  /** Schlüssel der Datei (32 Byte, base64url) */
  k: string
  /** Größe des Klartexts in Byte */
  s: number
  /** SHA-256 des Klartexts (hex) */
  h: string
  /** Klartext-Bytes je Teil */
  p: number
}

/**
 * Größte einzelne Datei eines Designs. Eigene Grenze der Designs (zusammen mit Anzahl und Summe je Design): Ein Design
 * wird bei jeder Fassung vollständig abgeglichen, Bilder darin sind Teil der Seite – keine Anhänge, für die es keine
 * feste Grenze mehr gibt.
 */
export const DESIGN_ASSET_MAX_BYTES = 30 * 1024 * 1024
/** Höchstens so viele Dateien je Design */
export const DESIGN_ASSETS_MAX_FILES = 200
/** Höchstens so viele Byte je Design (Summe) */
export const DESIGN_ASSETS_MAX_TOTAL = 200 * 1024 * 1024
/** Tiefe im Versionsordner (z. B. boards/img/icons/x.svg = 4) */
export const DESIGN_ASSET_MAX_DEPTH = 6

/**
 * Erlaubte Endungen. Kein HTML (Boards gehen über den Yjs-Text, ein fremder Verweis darf nie ein Board überschreiben),
 * nichts Ausführbares außerhalb der abgeschotteten Vorschau.
 */
export const DESIGN_ASSET_EXTS: ReadonlySet<string> = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.svg', '.ico', '.bmp',
  '.woff', '.woff2', '.ttf', '.otf',
  '.css', '.js', '.mjs', '.json', '.csv', '.txt', '.md', '.pdf',
  '.mp4', '.webm', '.mp3', '.wav', '.ogg'
])

/** Bilder: für sie zeigt die Vorschau einen Platzhalter, solange die Datei noch geholt wird */
export const DESIGN_IMAGE_EXTS: ReadonlySet<string> = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.svg', '.ico', '.bmp'])

/** Dateien des Designs selbst – nie ein Asset */
const RESERVED = new Set(['design.json', 'index.html'])
/** Ein Pfadteil: beginnt mit Buchstabe oder Ziffer (also nie „.“, „..“ oder versteckt), danach übliche Zeichen */
const SEGMENT_RE = /^[\p{L}\p{N}][\p{L}\p{N} ._()+@,-]{0,119}$/u

export const assetExt = (path: string): string => {
  const base = path.slice(path.lastIndexOf('/') + 1)
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(dot).toLowerCase() : ''
}

/**
 * Pfad eines Assets relativ zum Versionsordner prüfen (aus eigener Ablage wie aus fremdem Verweis). null: ungültig –
 * absolut, mit „..“/„.“, Rückwärtsstrich, Doppelpunkt, Steuerzeichen, versteckten Teilen, zu tief, zu lang, nicht
 * normalisiert, unerlaubte Endung oder eine Datei des Designs selbst.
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

/** Ein Verweis aus fremder Hand: alle Felder in Form, sonst null */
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
 * Verweise (Pfad → Verweis) aus fremder Hand: ungültige Pfade und Verweise fallen weg, ebenso Pfade, die sich nur in
 * Groß-/Kleinschreibung unterscheiden (würden auf macOS dieselbe Datei treffen). Grenzen: Anzahl und Summe – was darüber
 * hinausgeht, fällt in fester Reihenfolge (nach Pfad) weg, damit alle Geräte dasselbe Ergebnis haben.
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
