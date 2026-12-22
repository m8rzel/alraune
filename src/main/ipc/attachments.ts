// Attachments: copy in the data folder, info for the tiles, preview and safe opening.
import { protocol, shell } from 'electron'
import { randomBytes } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, realpathSync, statSync } from 'node:fs'
import { copyFile, open, readFile, rm, stat, type FileHandle } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, resolve, sep } from 'node:path'
import { Readable } from 'node:stream'
import type { AttachmentImport, AttachmentInfo, AttachmentPreview } from '@shared/api/ui'
import { ATTACHMENT_DATA_CHUNK, splitAttachments } from '@shared/attachments'
import { getCtx, getRepo } from '../context'
import { handle } from './handle'
import { isOpenable } from '@shared/result-files'
import { t } from '@shared/i18n'

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.heic', '.svg', '.bmp', '.tif', '.tiff'])
const TEXT_EXT = new Set(['.txt', '.md', '.csv', '.tsv', '.json', '.yaml', '.yml', '.xml', '.log', '.ts', '.tsx', '.js', '.jsx', '.py', '.go', '.rs', '.java', '.css', '.html', '.sql', '.toml', '.ini', '.sh'])
const MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.bmp': 'image/bmp' }
/**
 * Limits only for the preview, not for attaching: an image goes into the preview as a data URL (Base64, entirely in the
 * memory of the main and UI processes) – above that there is no preview, but the file can be opened. Text is
 * only read as an excerpt. PDFs go as a stream via the own protocol and have no limit.
 */
const PREVIEW_IMAGE_MAX = 12 * 1024 * 1024
const PREVIEW_TEXT_MAX = 200_000
/** Page count only from PDFs up to this size (the file is read entirely for it); larger ones show no page count */
const PDF_PAGES_MAX = 50 * 1024 * 1024

/** Storage: <dataDir>/attachments/<project>/<YYYY-MM>; without a project "_". The project takes them along on a device switch. */
export function attachmentsDir(projectId?: string | null): string {
  const now = new Date()
  const pid = projectId && /^[A-Za-z0-9_-]{1,80}$/.test(projectId) ? projectId : '_'
  const dir = join(getCtx().dataDir, 'attachments', pid, `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`)
  mkdirSync(dir, { recursive: true })
  return dir
}

/** Storage path: own random folder against collisions, containing the original name (without path parts and control characters) – so the tile shows the real name. */
export function storedPath(name: string, projectId?: string | null): string {
  const clean = basename(name).replace(/[\u0000-\u001f/\\:]/g, '_').slice(-120) || 'anhang'
  const dir = join(attachmentsDir(projectId), randomBytes(6).toString('hex'))
  mkdirSync(dir, { recursive: true })
  return join(dir, clean)
}

function typeOf(path: string): AttachmentInfo['type'] {
  const ext = extname(path).toLowerCase()
  if (IMAGE_EXT.has(ext)) return 'image'
  if (ext === '.pdf') return 'pdf'
  if (TEXT_EXT.has(ext)) return 'text'
  return 'file'
}

/** Page count from the PDF content (page tree, otherwise count page objects); null if not recognizable. */
export function pdfPagesFrom(s: string): number | null {
  const counts = [...s.matchAll(/\/Type\s*\/Pages\b[^>]*?\/Count\s+(\d+)/g)].map((m) => Number(m[1]))
  if (counts.length) return Math.max(...counts)
  const n = (s.match(/\/Type\s*\/Page\b(?!s)/g) ?? []).length
  return n || null
}

/** Page counts per path and modification time: the tiles ask again on every mount. */
const pageCache = new Map<string, number | null>()
async function pdfPages(path: string, size: number, mtimeMs: number): Promise<number | null> {
  const key = `${path}|${mtimeMs}`
  if (pageCache.has(key)) return pageCache.get(key)!
  let pages: number | null = null
  if (size <= PDF_PAGES_MAX) pages = pdfPagesFrom(await readFile(path, 'latin1').catch(() => ''))
  if (pageCache.size > 500) pageCache.clear()
  pageCache.set(key, pages)
  return pages
}

/**
 * Only files Leitstand knows as attachments: copies in the attachment folder or paths that appear as an attachment in a
 * stored message (older messages refer to the original). Otherwise the UI could read
 * arbitrary files on the disk.
 */
const knownCache = new Map<string, boolean>()
export function isKnownAttachment(path: string): boolean {
  if (typeof path !== 'string' || !isAbsolute(path) || path.includes('\0')) return false
  const p = resolve(path)
  if (p !== path) return false // no ../ tricks
  const root = join(getCtx().dataDir, 'attachments') + sep
  if (p.startsWith(root)) return true
  const cached = knownCache.get(p)
  if (cached !== undefined) return cached
  let ok = false
  try {
    // Only the user's messages: outputs of a harness or the coordinator could be steered via prompt injection.
    // Check matches exactly (otherwise "/x/.env.local" would also unlock "/x/.env").
    const rows = getRepo().db.prepare("SELECT content FROM messages WHERE role = 'user' AND instr(content, ?) > 0 LIMIT 20").all(`\n- ${p}`) as { content: string }[]
    ok = rows.some((r) => splitAttachments(r.content).attachments.some((a) => a.kind !== 'doc' && a.path === p))
  } catch {
    ok = false
  }
  if (knownCache.size > 1000) knownCache.clear()
  knownCache.set(p, ok)
  return ok
}

export async function importOne(source: string, projectId?: string | null): Promise<AttachmentImport> {
  const name = basename(source)
  try {
    if (!isAbsolute(source) || !existsSync(source)) return { source, name, error: t('File not found') }
    const st = await stat(source)
    if (!st.isFile()) return { source, name, error: t('Folders cannot be attached') }
    // no size limit: copyFile copies within the operating system (APFS: clone), none of it ends up in the app's memory
    const dest = storedPath(name, projectId)
    try {
      await copyFile(source, dest)
    } catch (err) {
      await rm(dirname(dest), { recursive: true, force: true })
      if ((err as NodeJS.ErrnoException).code === 'ENOSPC') return { source, name, size: st.size, error: t('Not enough space on the device') }
      throw err
    }
    return { source, name, path: dest, size: st.size }
  } catch (err) {
    return { source, name, error: `Nicht lesbar (${(err as Error).message})` }
  }
}

/**
 * Data without a path (paste from the clipboard, drag from the browser) arrives in chunks (ATTACHMENT_DATA_CHUNK)
 * and is written directly to storage – no size limit, never the whole file in memory.
 */
interface DataUpload {
  path: string
  name: string
  fh: FileHandle
  size: number
  touched: number
}
const dataUploads = new Map<string, DataUpload>()
/** concurrently open write operations and how long one may stay open without a new chunk */
const DATA_UPLOADS_MAX = 20
const DATA_UPLOAD_IDLE_MS = 10 * 60_000

async function dropUpload(id: string, removeFile: boolean): Promise<void> {
  const u = dataUploads.get(id)
  if (!u) return
  dataUploads.delete(id)
  await u.fh.close().catch(() => undefined)
  if (removeFile) await rm(dirname(u.path), { recursive: true, force: true })
}

let sweepTimer: NodeJS.Timeout | null = null

async function sweepUploads(): Promise<void> {
  const now = Date.now()
  for (const [id, u] of [...dataUploads]) if (now - u.touched > DATA_UPLOAD_IDLE_MS) await dropUpload(id, true)
}

export async function dataStart(name: unknown, projectId: unknown): Promise<{ id: string } | { error: string }> {
  await sweepUploads()
  if (dataUploads.size >= DATA_UPLOADS_MAX) return { error: t('Too many files at once – please paste them one after another') }
  const n = basename(String(name || 'eingefuegt.png'))
  const path = storedPath(n, typeof projectId === 'string' ? projectId : null)
  let fh: FileHandle
  try {
    fh = await open(path, 'wx', 0o600)
  } catch (err) {
    // do not leave the empty random folder of storedPath behind
    await rm(dirname(path), { recursive: true, force: true })
    throw err
  }
  // Clean up even without a new paste (e.g. window reloaded in the middle of pasting)
  if (!sweepTimer) {
    sweepTimer = setInterval(() => {
      void sweepUploads().catch(() => undefined).then(() => {
        if (dataUploads.size === 0 && sweepTimer) {
          clearInterval(sweepTimer)
          sweepTimer = null
        }
      })
    }, 60_000)
    sweepTimer.unref()
  }
  const id = randomBytes(12).toString('base64url')
  dataUploads.set(id, { path, name: n, fh, size: 0, touched: Date.now() })
  return { id }
}

export async function dataAppend(id: unknown, chunk: unknown): Promise<boolean> {
  const u = typeof id === 'string' ? dataUploads.get(id) : undefined
  if (!u) return false
  if (!(chunk instanceof Uint8Array) || chunk.length > ATTACHMENT_DATA_CHUNK) {
    await dropUpload(id as string, true)
    return false
  }
  try {
    await u.fh.write(chunk, 0, chunk.length, u.size)
  } catch (err) {
    await dropUpload(id as string, true)
    throw (err as NodeJS.ErrnoException).code === 'ENOSPC' ? new Error(t('Not enough space on the device')) : err
  }
  u.size += chunk.length
  u.touched = Date.now()
  return true
}

export async function dataFinish(id: unknown): Promise<AttachmentImport> {
  const u = typeof id === 'string' ? dataUploads.get(id) : undefined
  if (!u) return { source: '', name: '', error: t('Transfer not found') }
  dataUploads.delete(id as string)
  await u.fh.close()
  return { source: u.name, name: u.name, path: u.path, size: u.size }
}

export const dataAbort = (id: unknown): Promise<void> => (typeof id === 'string' ? dropUpload(id, true) : Promise.resolve())

export const ATTACHMENT_SCHEME = 'leitstand-attachment'

/** URL for the PDF preview in the iframe (Chromium's PDF viewer). */
export function attachmentUrl(path: string): string {
  // Path encoded in the first segment, file name last – the PDF viewer shows that as the title (not the whole path)
  return `${ATTACHMENT_SCHEME}://file/${Buffer.from(path, 'utf8').toString('base64url')}/${encodeURIComponent(basename(path))}`
}

/** Only serves known attachments, only PDFs, without scripts – target of the iframe in the preview. */
export function handleAttachmentProtocol(): void {
  protocol.handle(ATTACHMENT_SCHEME, async (req) => {
    let path = ''
    try {
      const u = new URL(req.url)
      const seg = u.pathname.split('/').filter(Boolean)[0] ?? ''
      path = u.hostname === 'file' && seg ? Buffer.from(seg, 'base64url').toString('utf8') : ''
    } catch {
      /* invalid */
    }
    if (!path || extname(path).toLowerCase() !== '.pdf' || !isKnownAttachment(path)) return new Response('Nicht gefunden', { status: 404 })
    const st = await stat(path).catch(() => null)
    if (!st?.isFile()) return new Response('Nicht gefunden', { status: 404 })
    // as a stream: even very large PDFs never end up entirely in memory
    const body = Readable.toWeb(createReadStream(path)) as ReadableStream<Uint8Array>
    return new Response(body, {
      status: 200,
      headers: { 'Content-Type': 'application/pdf', 'Content-Length': String(st.size), 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'" }
    })
  })
}

export function registerAttachmentsIpc(): void {
  // Importing may read any path: the user chose, dragged or pasted the file themselves
  handle('attachments.import', async (paths, projectId) => {
    const pid = typeof projectId === 'string' ? projectId : null
    const out: AttachmentImport[] = []
    for (const p of Array.isArray(paths) ? paths.slice(0, 20) : []) out.push(typeof p === 'string' ? await importOne(p, pid) : { source: '', name: '', error: t('Invalid') })
    return out
  })

  handle('attachments.dataStart', (name, projectId) => dataStart(name, projectId))
  handle('attachments.dataAppend', (id, chunk) => dataAppend(id, chunk))
  handle('attachments.dataFinish', (id) => dataFinish(id))
  handle('attachments.dataAbort', (id) => dataAbort(id))

  handle('attachments.info', async (paths) => {
    const out: AttachmentInfo[] = []
    for (const p of Array.isArray(paths) ? paths.slice(0, 50) : []) {
      const path = String(p)
      const type = typeOf(path)
      const missing = { path, exists: false, size: null, type, pages: null }
      if (!isKnownAttachment(path)) {
        out.push(missing)
        continue
      }
      const st = await stat(path).catch(() => null)
      if (!st?.isFile()) out.push(missing)
      else out.push({ path, exists: true, size: st.size, type, pages: type === 'pdf' ? await pdfPages(path, st.size, st.mtimeMs) : null })
    }
    return out
  })

  handle('attachments.preview', async (path): Promise<AttachmentPreview | null> => {
    if (!isKnownAttachment(path)) return null
    const st = await stat(path).catch(() => null)
    if (!st?.isFile()) return null
    const ext = extname(path).toLowerCase()
    const t = typeOf(path)
    if (ext === '.pdf') return { type: 'pdf', url: attachmentUrl(path) }
    if (t === 'image' && MIME[ext] && st.size <= PREVIEW_IMAGE_MAX) return { type: 'image', dataUrl: `data:${MIME[ext]};base64,${(await readFile(path)).toString('base64')}` }
    if (t === 'text') {
      const len = Math.min(st.size, PREVIEW_TEXT_MAX)
      const buf = Buffer.alloc(len)
      const fh = await open(path, 'r')
      try {
        await fh.read(buf, 0, len, 0)
      } finally {
        await fh.close()
      }
      return { type: 'text', text: buf.toString('utf8'), truncated: st.size > PREVIEW_TEXT_MAX }
    }
    return null
  })

  handle('attachments.reveal', (path) => {
    if (!isKnownAttachment(path) || !existsSync(path) || !statSync(path).isFile()) return false
    shell.showItemInFolder(path)
    return true
  })

  handle('attachments.open', async (path) => {
    if (!isKnownAttachment(path) || !existsSync(path) || !statSync(path).isFile()) return false
    // The extension of the link and of the target counts (shared list with the result files)
    const real = realpathSync(path)
    if (!isOpenable(path) || !isOpenable(real)) return false
    return (await shell.openPath(real)) === ''
  })
}
