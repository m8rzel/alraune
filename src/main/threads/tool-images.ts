// Bilder aus Werkzeug-Ergebnissen (z. B. Screenshot-Werkzeug eines MCP-Servers): als Datei im Datenordner des Threads
// ablegen und wie Ergebnis-Dateien im Verlauf zeigen. In die DB-Nachricht kommt nur der Pfad, nie das Base64.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, rmSync, rmdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ResultFile } from '@shared/result-files'
import type { ToolImage } from '../harness/types'

/** Größte Bilddatei (dekodiert); größere werden verworfen */
export const TOOL_IMAGE_MAX_BYTES = 10 * 1024 * 1024
/** Höchstens so viele Bilder je Werkzeug-Ergebnis */
export const TOOL_IMAGES_PER_RESULT = 8

/** Erlaubte Bildtypen → Dateiendung (SVG ausdrücklich nicht: kann Skript enthalten) */
const ALLOWED: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }

/** Typ nach Dateikopf; null = kein erlaubtes Bild */
export function sniffImageType(buf: Buffer): keyof typeof ALLOWED | null {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg'
  if (buf.length >= 6 && /^GIF8[79]a$/.test(buf.subarray(0, 6).toString('latin1'))) return 'image/gif'
  if (buf.length >= 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp'
  return null
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/

/**
 * Prüft ein Bild: angegebener Typ (falls genannt) und Dateikopf müssen ein erlaubter Bildtyp sein, Base64 gültig,
 * Größe im Rahmen. Liefert die Bytes und den Typ nach Dateikopf, sonst einen Grund.
 */
export function decodeToolImage(img: ToolImage): { bytes: Buffer; mediaType: string } | { error: string } {
  const declared = (img.mediaType || '').toLowerCase().split(';')[0].trim()
  if (declared && !ALLOWED[declared]) return { error: `Bildtyp nicht erlaubt (${declared.slice(0, 40)})` }
  const data = typeof img.data === 'string' ? img.data.replace(/\s+/g, '') : ''
  if (!data) return { error: 'leeres Bild' }
  // Vor dem Dekodieren abschätzen (3 Byte je 4 Zeichen), damit riesige Blöcke gar nicht erst in den Speicher kommen
  if (Math.floor((data.length * 3) / 4) > TOOL_IMAGE_MAX_BYTES + 3) return { error: 'Bild zu groß' }
  if (data.length % 4 !== 0 || !BASE64.test(data)) return { error: 'kein gültiges Base64' }
  const bytes = Buffer.from(data, 'base64')
  if (bytes.length > TOOL_IMAGE_MAX_BYTES) return { error: 'Bild zu groß' }
  const sniffed = sniffImageType(bytes)
  if (!sniffed) return { error: 'kein PNG/JPEG/GIF/WebP' }
  return { bytes, mediaType: sniffed }
}

const safePart = (s: string, max = 64) => s.replace(/[^A-Za-z0-9_-]/g, '').slice(0, max) || '_'

/** Ablage: <Datenordner>/tool-images/<Projekt>/<Thread> (nur [A-Za-z0-9_-] aus den IDs) */
export function toolImagesDir(dataDir: string, projectId: string, threadId: string): string {
  return join(dataDir, 'tool-images', safePart(projectId), safePart(threadId))
}

/**
 * Beim Löschen eines Projekts: Bilder seiner Threads entfernen. Gesucht wird je Thread-ID unter allen Projektordnern,
 * weil ein verschobener Thread (projects/move-thread) seine Bilder im Ordner des alten Projekts behält. Ordner anderer
 * Threads bleiben unangetastet; der Projektordner verschwindet nur, wenn er danach leer ist. Liefert die Zahl der
 * entfernten Thread-Ordner.
 */
export function removeToolImages(dataDir: string, projectId: string, threadIds: readonly string[]): number {
  const base = join(dataDir, 'tool-images')
  if (!existsSync(base)) return 0
  const wanted = new Set(threadIds.map((id) => safePart(id)))
  let removed = 0
  for (const project of readdirSync(base, { withFileTypes: true })) {
    if (!project.isDirectory()) continue
    for (const thread of readdirSync(join(base, project.name), { withFileTypes: true })) {
      if (!wanted.has(thread.name)) continue
      // rmSync folgt keinem Symlink: ein Link würde nur selbst entfernt
      rmSync(join(base, project.name, thread.name), { recursive: true, force: true })
      removed++
    }
  }
  const own = join(base, safePart(projectId))
  if (existsSync(own) && readdirSync(own).length === 0) rmdirSync(own)
  return removed
}

/**
 * Speichert die Bilder eines Werkzeug-Ergebnisses. Dateinamen erzeugt Alraune selbst (Werkzeug-ID + Inhalts-Hash),
 * nie aus Angaben der Harness; gleiche Bilder werden nicht doppelt geschrieben.
 */
export function saveToolImages(dir: string, toolId: string, images: ToolImage[]): { files: ResultFile[]; rejected: string[] } {
  const files: ResultFile[] = []
  const rejected: string[] = []
  const list = images.slice(0, TOOL_IMAGES_PER_RESULT)
  if (images.length > list.length) rejected.push(`${images.length - list.length} weitere Bilder ausgelassen`)
  for (const [i, img] of list.entries()) {
    const res = decodeToolImage(img)
    if ('error' in res) {
      rejected.push(res.error)
      continue
    }
    const hash = createHash('sha256').update(res.bytes).digest('hex').slice(0, 12)
    const path = join(dir, `bild-${safePart(toolId, 40)}-${i + 1}-${hash}.${ALLOWED[res.mediaType]}`)
    mkdirSync(dir, { recursive: true })
    if (!existsSync(path)) writeFileSync(path, res.bytes, { mode: 0o600 })
    files.push({ path, kind: 'image', size: res.bytes.length, mtime: Date.now() })
  }
  return { files, rejected }
}
