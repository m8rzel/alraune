// Anhänge: Kopie im Datenordner, Infos für die Kacheln, Vorschau und sicheres Öffnen.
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
 * Grenzen nur für die Vorschau, nicht fürs Anhängen: Ein Bild geht als data-URL (Base64, ganz im Speicher von Haupt-
 * und Oberflächenprozess) in die Vorschau – darüber gibt es keine Vorschau, die Datei lässt sich aber öffnen. Text wird
 * nur als Auszug gelesen. PDFs gehen als Strom über das eigene Protokoll und haben keine Grenze.
 */
const PREVIEW_IMAGE_MAX = 12 * 1024 * 1024
const PREVIEW_TEXT_MAX = 200_000
/** Seitenzahl nur aus PDFs bis zu dieser Größe (die Datei wird dafür ganz gelesen); größere zeigen keine Seitenzahl */
const PDF_PAGES_MAX = 50 * 1024 * 1024

/** Ablage: <dataDir>/attachments/<projekt>/<JJJJ-MM>; ohne Projekt „_“. Das Projekt nimmt sie beim Gerätewechsel mit. */
export function attachmentsDir(projectId?: string | null): string {
  const now = new Date()
  const pid = projectId && /^[A-Za-z0-9_-]{1,80}$/.test(projectId) ? projectId : '_'
  const dir = join(getCtx().dataDir, 'attachments', pid, `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`)
  mkdirSync(dir, { recursive: true })
  return dir
}

/** Ablagepfad: eigener Zufallsordner gegen Kollisionen, darin der Originalname (ohne Pfadanteile und Steuerzeichen) – so zeigt die Kachel den echten Namen. */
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

/** Seitenzahl aus dem PDF-Inhalt (Seitenbaum, sonst Seitenobjekte zählen); null, wenn nicht erkennbar. */
export function pdfPagesFrom(s: string): number | null {
  const counts = [...s.matchAll(/\/Type\s*\/Pages\b[^>]*?\/Count\s+(\d+)/g)].map((m) => Number(m[1]))
  if (counts.length) return Math.max(...counts)
  const n = (s.match(/\/Type\s*\/Page\b(?!s)/g) ?? []).length
  return n || null
}

/** Seitenzahlen je Pfad und Änderungszeit: die Kacheln fragen bei jedem Einhängen neu. */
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
 * Nur Dateien, die Leitstand als Anhang kennt: Kopien im Anhang-Ordner oder Pfade, die in einer gespeicherten
 * Nachricht als Anhang stehen (ältere Nachrichten verweisen auf das Original). Sonst könnte die Oberfläche
 * beliebige Dateien der Platte lesen.
 */
const knownCache = new Map<string, boolean>()
export function isKnownAttachment(path: string): boolean {
  if (typeof path !== 'string' || !isAbsolute(path) || path.includes('\0')) return false
  const p = resolve(path)
  if (p !== path) return false // keine ../-Tricks
  const root = join(getCtx().dataDir, 'attachments') + sep
  if (p.startsWith(root)) return true
  const cached = knownCache.get(p)
  if (cached !== undefined) return cached
  let ok = false
  try {
    // Nur Nachrichten des Nutzers: Ausgaben von Harness oder Koordinator ließen sich per Prompt-Injection steuern.
    // Treffer exakt prüfen (sonst gäbe „/x/.env.local“ auch „/x/.env“ frei).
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
    // keine Größengrenze: copyFile kopiert im Betriebssystem (APFS: Klon), nichts davon landet im Speicher der App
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
 * Daten ohne Pfad (Einfügen aus der Zwischenablage, Ziehen aus dem Browser) kommen in Stücken (ATTACHMENT_DATA_CHUNK)
 * und werden direkt in die Ablage geschrieben – keine Größengrenze, nie die ganze Datei im Speicher.
 */
interface DataUpload {
  path: string
  name: string
  fh: FileHandle
  size: number
  touched: number
}
const dataUploads = new Map<string, DataUpload>()
/** gleichzeitig offene Schreibvorgänge und wie lange einer ohne neues Stück offen bleiben darf */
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
    // leeren Zufallsordner von storedPath nicht liegen lassen
    await rm(dirname(path), { recursive: true, force: true })
    throw err
  }
  // Aufräumen auch ohne neues Einfügen (z. B. Fenster mitten im Einfügen neu geladen)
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

/** URL für die PDF-Vorschau im iframe (Chromiums PDF-Betrachter). */
export function attachmentUrl(path: string): string {
  // Pfad kodiert im ersten Segment, Dateiname zuletzt – den zeigt der PDF-Betrachter als Titel (nicht den ganzen Pfad)
  return `${ATTACHMENT_SCHEME}://file/${Buffer.from(path, 'utf8').toString('base64url')}/${encodeURIComponent(basename(path))}`
}

/** Liefert nur bekannte Anhänge, nur PDFs, ohne Skripte – Ziel des iframes in der Vorschau. */
export function handleAttachmentProtocol(): void {
  protocol.handle(ATTACHMENT_SCHEME, async (req) => {
    let path = ''
    try {
      const u = new URL(req.url)
      const seg = u.pathname.split('/').filter(Boolean)[0] ?? ''
      path = u.hostname === 'file' && seg ? Buffer.from(seg, 'base64url').toString('utf8') : ''
    } catch {
      /* ungültig */
    }
    if (!path || extname(path).toLowerCase() !== '.pdf' || !isKnownAttachment(path)) return new Response('Nicht gefunden', { status: 404 })
    const st = await stat(path).catch(() => null)
    if (!st?.isFile()) return new Response('Nicht gefunden', { status: 404 })
    // als Strom: auch sehr große PDFs landen nie ganz im Speicher
    const body = Readable.toWeb(createReadStream(path)) as ReadableStream<Uint8Array>
    return new Response(body, {
      status: 200,
      headers: { 'Content-Type': 'application/pdf', 'Content-Length': String(st.size), 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'" }
    })
  })
}

export function registerAttachmentsIpc(): void {
  // Importieren darf jeden Pfad lesen: der Nutzer hat die Datei selbst gewählt, gezogen oder eingefügt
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
    // Endung von Link und Ziel zählt (gemeinsame Liste mit den Ergebnis-Dateien)
    const real = realpathSync(path)
    if (!isOpenable(path) || !isOpenable(real)) return false
    return (await shell.openPath(real)) === ''
  })
}
