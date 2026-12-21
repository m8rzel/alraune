// Abgeglichene Anhänge: Verweise auf verschlüsselte Dateien beim Sync-Server (src/main/sync/files.ts, docs/CRYPTO.md).
// Eine Nachricht trägt sie in meta.files (geht mit dem Projekt mit, liegt also verschlossen im Log); das empfangende Gerät
// legt die geholte Datei ab und vermerkt sie nur lokal in meta.files_local (geht nicht mit, zählt nicht zur Prüfsumme).

import { isImagePath, type FileAttachment, type MessageAttachment } from './attachments'

/** Verweis auf eine verschlüsselte Datei beim Server (Felder kurz, weil sie in jeder Fassung der Nachricht stehen) */
export interface SyncedFileRef {
  /** Blob-Kennung beim Server */
  b: string
  /** Schlüssel der Datei (32 Byte, base64url) */
  k: string
  /** Dateiname (ohne Pfad) */
  n: string
  /** Größe des Klartexts in Byte */
  s: number
  /** SHA-256 des Klartexts (hex) */
  h: string
  /** Klartext-Bytes je Teil */
  p: number
}

/** Lokal abgelegte Kopie einer empfangenen Datei */
export interface SyncedFileLocal {
  b: string
  path: string
  name: string
}

export const SYNCED_FILES_MAX = 20
export const BLOB_ID_RE = /^[A-Za-z0-9_-]{16,64}$/
export const FILE_KEY_RE = /^[A-Za-z0-9_-]{43}$/
export const SHA256_RE = /^[0-9a-f]{64}$/
/** Grenzen für die Teilgröße, die ein Empfänger annimmt */
export const PART_MIN = 64 * 1024
export const PART_MAX = 8 * 1024 * 1024
/**
 * Höchstens so viele Teile je Datei – technische Grenze des Servers (MAX_PARTS in server/src/blob-routes.ts). Eine feste
 * Größengrenze gibt es nicht; bei 4 MB je Teil ergibt das gut 40 GB je Datei.
 */
export const BLOB_MAX_PARTS = 10_000

/** Dateiname ohne Pfadanteile, Steuerzeichen und führende Punkte – nie ein Weg aus dem Zielordner */
export function safeFileName(raw: string): string {
  const base = String(raw).split(/[/\\]/).pop() ?? ''
  const clean = base.replace(/[\u0000-\u001f\u007f:]/g, '_').replace(/^\.+/, '_').slice(-120).trim()
  return clean || 'anhang'
}

/** Anzahl der Teile einer Datei (leere Datei: ein leeres Teil) */
export const partsOf = (size: number, partSize: number): number => Math.max(1, Math.ceil(size / partSize))

/** Verweise aus fremder Hand prüfen und in feste Form bringen (sonst schwankt die Prüfsumme der Nachricht); ungültige fallen weg */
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
    // keine feste Größengrenze, aber nie mehr Teile, als ein Server annimmt (sonst wartet der Empfänger ewig)
    if (partsOf(r.s as number, r.p as number) > BLOB_MAX_PARTS) continue
    seen.add(r.b)
    out.push({ b: r.b, k: r.k, n: safeFileName(r.n), s: r.s as number, h: r.h, p: r.p as number })
  }
  return out
}

/** Lokale Kopien aus meta.files_local (nur vom eigenen Gerät geschrieben) */
export function localFiles(meta: unknown): SyncedFileLocal[] {
  const list = meta && typeof meta === 'object' ? (meta as Record<string, unknown>).files_local : null
  if (!Array.isArray(list)) return []
  return list.filter(
    (x): x is SyncedFileLocal => !!x && typeof x === 'object' && typeof (x as SyncedFileLocal).path === 'string' && typeof (x as SyncedFileLocal).name === 'string'
  )
}

/**
 * Anhänge für die Anzeige: Hat dieses Gerät die Dateien einer Nachricht über den Server geholt, ersetzen sie die
 * Datei-Anhänge aus dem Text (dort stehen Pfade des anderen Geräts oder – geteilt – gar keine). Kontext-Texte bleiben.
 */
export function withSyncedFiles(list: MessageAttachment[], meta: unknown): MessageAttachment[] {
  const local = localFiles(meta)
  if (!local.length) return list
  const files: FileAttachment[] = local.map((f) => ({ kind: isImagePath(f.name) ? 'image' : 'file', path: f.path, name: f.name }))
  return [...files, ...list.filter((a) => a.kind === 'doc')]
}
