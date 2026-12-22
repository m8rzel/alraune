// Images from tool results (e.g. screenshot tool of an MCP server): stored as a file in the thread's data folder
// and shown in the history like result files. Only the path goes into the DB message, never the Base64.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, rmSync, rmdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ResultFile } from '@shared/result-files'
import type { ToolImage } from '../harness/types'

/** Largest image file (decoded); larger ones are discarded */
export const TOOL_IMAGE_MAX_BYTES = 10 * 1024 * 1024
/** At most this many images per tool result */
export const TOOL_IMAGES_PER_RESULT = 8

/** Allowed image types → file extension (explicitly not SVG: may contain script) */
const ALLOWED: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }

/** Type by file header; null = not an allowed image */
export function sniffImageType(buf: Buffer): keyof typeof ALLOWED | null {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg'
  if (buf.length >= 6 && /^GIF8[79]a$/.test(buf.subarray(0, 6).toString('latin1'))) return 'image/gif'
  if (buf.length >= 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp'
  return null
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/

/**
 * Checks an image: the stated type (if given) and the file header must be an allowed image type, Base64 valid,
 * size within limits. Returns the bytes and the type by file header, otherwise a reason.
 */
export function decodeToolImage(img: ToolImage): { bytes: Buffer; mediaType: string } | { error: string } {
  const declared = (img.mediaType || '').toLowerCase().split(';')[0].trim()
  if (declared && !ALLOWED[declared]) return { error: `image type not allowed (${declared.slice(0, 40)})` }
  const data = typeof img.data === 'string' ? img.data.replace(/\s+/g, '') : ''
  if (!data) return { error: 'empty image' }
  // Estimate before decoding (3 bytes per 4 characters) so huge blocks don't even get into memory
  if (Math.floor((data.length * 3) / 4) > TOOL_IMAGE_MAX_BYTES + 3) return { error: 'image too large' }
  if (data.length % 4 !== 0 || !BASE64.test(data)) return { error: 'not valid Base64' }
  const bytes = Buffer.from(data, 'base64')
  if (bytes.length > TOOL_IMAGE_MAX_BYTES) return { error: 'image too large' }
  const sniffed = sniffImageType(bytes)
  if (!sniffed) return { error: 'not a PNG/JPEG/GIF/WebP' }
  return { bytes, mediaType: sniffed }
}

const safePart = (s: string, max = 64) => s.replace(/[^A-Za-z0-9_-]/g, '').slice(0, max) || '_'

/** Storage: <data folder>/tool-images/<project>/<thread> (only [A-Za-z0-9_-] from the IDs) */
export function toolImagesDir(dataDir: string, projectId: string, threadId: string): string {
  return join(dataDir, 'tool-images', safePart(projectId), safePart(threadId))
}

/**
 * When deleting a project: remove the images of its threads. Searched per thread ID under all project folders,
 * because a moved thread (projects/move-thread) keeps its images in the old project's folder. Folders of other
 * threads stay untouched; the project folder only disappears if it is empty afterwards. Returns the number of
 * removed thread folders.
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
      // rmSync follows no symlink: a link would only remove itself
      rmSync(join(base, project.name, thread.name), { recursive: true, force: true })
      removed++
    }
  }
  const own = join(base, safePart(projectId))
  if (existsSync(own) && readdirSync(own).length === 0) rmdirSync(own)
  return removed
}

/**
 * Stores the images of a tool result. Alraune generates file names itself (tool ID + content hash),
 * never from harness input; identical images are not written twice.
 */
export function saveToolImages(dir: string, toolId: string, images: ToolImage[]): { files: ResultFile[]; rejected: string[] } {
  const files: ResultFile[] = []
  const rejected: string[] = []
  const list = images.slice(0, TOOL_IMAGES_PER_RESULT)
  if (images.length > list.length) rejected.push(`${images.length - list.length} more images skipped`)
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
