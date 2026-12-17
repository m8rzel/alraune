// Anhänge: Kopie im Datenordner, Infos für die Kacheln, Vorschau und sicheres Öffnen.
import { protocol, shell } from 'electron'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { copyFile, open, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, resolve, sep } from 'node:path'
import type { AttachmentImport, AttachmentInfo, AttachmentPreview } from '@shared/api/ui'
import { ATTACHMENT_MAX_BYTES, splitAttachments } from '@shared/attachments'
import { getCtx, getRepo } from '../context'
import { handle } from './handle'

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.heic', '.svg', '.bmp', '.tif', '.tiff'])
const TEXT_EXT = new Set(['.txt', '.md', '.csv', '.tsv', '.json', '.yaml', '.yml', '.xml', '.log', '.ts', '.tsx', '.js', '.jsx', '.py', '.go', '.rs', '.java', '.css', '.html', '.sql', '.toml', '.ini', '.sh'])
/** Typen, die „Öffnen“ an das Standardprogramm geben darf: Dokumente und Bilder, nie Programme, Skripte oder Bundles. */
const OPENABLE_EXT = new Set([...IMAGE_EXT, '.pdf', '.txt', '.md', '.csv', '.tsv', '.json', '.log', '.rtf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.key', '.pages', '.numbers', '.mp3', '.m4a', '.wav', '.mp4', '.mov'])
const MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.bmp': 'image/bmp' }
const PREVIEW_IMAGE_MAX = 12 * 1024 * 1024
const PREVIEW_TEXT_MAX = 200_000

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
  if (size <= 50 * 1024 * 1024) pages = pdfPagesFrom(await readFile(path, 'latin1').catch(() => ''))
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

async function importOne(source: string, projectId?: string | null): Promise<AttachmentImport> {
  const name = basename(source)
  try {
    if (!isAbsolute(source) || !existsSync(source)) return { source, name, error: 'Datei nicht gefunden' }
    const st = await stat(source)
    if (!st.isFile()) return { source, name, error: 'Ordner lassen sich nicht anhängen' }
    if (st.size > ATTACHMENT_MAX_BYTES) return { source, name, size: st.size, error: `Zu groß (höchstens ${Math.round(ATTACHMENT_MAX_BYTES / 1024 / 1024)} MB)` }
    const dest = storedPath(name, projectId)
    await copyFile(source, dest)
    return { source, name, path: dest, size: st.size }
  } catch (err) {
    return { source, name, error: `Nicht lesbar (${(err as Error).message})` }
  }
}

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
    const body = await readFile(path).catch(() => null)
    if (!body) return new Response('Nicht gefunden', { status: 404 })
    return new Response(body, { status: 200, headers: { 'Content-Type': 'application/pdf', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'" } })
  })
}

export function registerAttachmentsIpc(): void {
  // Importieren darf jeden Pfad lesen: der Nutzer hat die Datei selbst gewählt, gezogen oder eingefügt
  handle('attachments.import', async (paths, projectId) => {
    const pid = typeof projectId === 'string' ? projectId : null
    const out: AttachmentImport[] = []
    for (const p of Array.isArray(paths) ? paths.slice(0, 20) : []) out.push(typeof p === 'string' ? await importOne(p, pid) : { source: '', name: '', error: 'Ungültig' })
    return out
  })

  handle('attachments.saveData', async (name, base64, projectId) => {
    const buf = Buffer.from(String(base64), 'base64')
    const n = basename(String(name || 'eingefuegt.png'))
    if (buf.length > ATTACHMENT_MAX_BYTES) return { source: n, name: n, size: buf.length, error: `Zu groß (höchstens ${Math.round(ATTACHMENT_MAX_BYTES / 1024 / 1024)} MB)` }
    const dest = storedPath(n, typeof projectId === 'string' ? projectId : null)
    await writeFile(dest, buf, { mode: 0o600 })
    return { source: n, name: n, path: dest, size: buf.length }
  })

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
    if (!OPENABLE_EXT.has(extname(path).toLowerCase())) return false
    return (await shell.openPath(path)) === ''
  })
}
