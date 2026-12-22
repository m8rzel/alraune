// Inhalt eines Lese-Links neben den Threads: Markdown-Docs und Designs (Manifest-Auszug + Board-HTML).
// Eigene Bilder eines Boards (relative Adressen neben dem Board) werden bis zu festen Grenzen als data:-Adresse
// eingebettet, alles darüber hinaus wird ein Platzhalter. Grenzen und Begründung: docs/CRYPTO.md („Lese-Links“).
// Die Web-Ansicht zeigt Board-HTML nur in <iframe sandbox> ohne Skripte (server/web/board-frame.js).
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { LinkDesign, LinkDoc, LinkScope } from '@protocol'
import type { LinkTargetOption } from '@shared/api/share'
import { neutralizePaths } from '@shared/attachments'
import { whiteboardHtml } from '@shared/whiteboard'
import type { Repo } from '../db/repo'
import { parseManifest } from '../hub/design'
import { collectLinkFiles, LINK_FILE_EACH_MAX_BYTES, LINK_FILES_TOTAL_BYTES, type FileBudget } from './link-files'
import { t } from '@shared/i18n'

/**
 * Obergrenze der Momentaufnahme als JSON (vor dem Verschließen). Verschlossen wird sie base64 (×4/3) und muss unter der
 * Feldgrenze des Servers bleiben (MAX_ENTRY_BYTES, Standard 4 MiB) – 3 000 000 Byte ergeben verschlossen knapp 4 000 000.
 */
export const LINK_SNAPSHOT_MAX_BYTES = 3_000_000
/** Größtes einzelnes Bild, das eingebettet wird (Rohbytes; base64 kommt ein Drittel dazu) */
export const LINK_IMAGE_MAX_BYTES = 256 * 1024
/** Alle eingebetteten Bilder eines Links zusammen (Rohbytes) */
export const LINK_IMAGES_TOTAL_BYTES = 1024 * 1024

/** Platzhalter für nicht eingebettete Bilder: graue Fläche mit „Bild nicht im Link“ (data:, kein Nachladen) */
export function imagePlaceholder(): string {
  const label = t('Image not in link').replace(/[<>&"]/g, (c) => `&#${c.charCodeAt(0)};`)
  return (
    'data:image/svg+xml,' +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200" viewBox="0 0 320 200"><rect width="320" height="200" fill="#e4e4e8"/>' +
        `<text x="160" y="105" font-family="sans-serif" font-size="14" fill="#6e6e73" text-anchor="middle">${label}</text></svg>`
    )
  )
}

const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml'
}

/** Restbudget für eingebettete Bilder über den ganzen Link; images=false: nur Platzhalter */
export interface ImageBudget {
  left: number
  /** größtes einzelnes Bild (Rohbytes) */
  each: number
  /** Server nimmt große Links an: auch PDFs, Bilder und erfasste Stände dürfen größer sein */
  large: boolean
  images: boolean
}

/**
 * large: Server nimmt große Links an (SERVER_FEATURE_LINK_FILES) – dann gelten die Grenzen der Link-Dateien (24 MB je Bild,
 * 30 MB zusammen) statt 256 KB bzw. 1 MB.
 */
export const newImageBudget = (images = true, large = false): ImageBudget =>
  large
    ? { left: LINK_FILES_TOTAL_BYTES, each: LINK_FILE_EACH_MAX_BYTES, images, large }
    : { left: LINK_IMAGES_TOTAL_BYTES, each: LINK_IMAGE_MAX_BYTES, images, large }

/** Adresse mit Schema (http:, data:, blob: …), protokoll-relativ oder nur Sprungmarke: bleibt, wie sie ist */
const isForeignRef = (ref: string): boolean => /^[a-z][a-z0-9+.-]*:/i.test(ref) || ref.startsWith('//') || ref.startsWith('#') || ref === ''

/** Eingebettete Skriptdateien einer Seite zusammen (Rohbytes) */
const SCRIPTS_TOTAL_BYTES = 1024 * 1024

/**
 * Eigene Skriptdateien (<script src="relativ.js">) einbetten – in der Web-Ansicht lädt nichts nach (wie bei den
 * Stylesheets: nur Dateien im Versionsordner, keine Verknüpfungen, zusammen höchstens SCRIPTS_TOTAL_BYTES). Fremde
 * Adressen (CDN) bleiben stehen: die Web-Ansicht lädt sie wie die Vorschau der App (OPEN_CSP/FRAME_CSP). <base> fällt weg.
 */
export function inlineScripts(html: string, dir: string, root: string): string {
  let left = SCRIPTS_TOTAL_BYTES
  return html
    .replace(/<base\b[^>]*>/gi, '')
    .replace(/<script\b([^>]*)>\s*<\/script\s*>/gi, (tag, attrs: string) => {
      const src = /\bsrc\s*=\s*(["'])([^"']*)\1/i.exec(attrs)?.[2] ?? /\bsrc\s*=\s*([^\s>]+)/i.exec(attrs)?.[1]
      if (!src || /^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith('//')) return tag
      let clean: string
      try {
        clean = decodeURIComponent(src.split(/[?#]/)[0])
      } catch {
        return ''
      }
      const file = isAbsolute(clean) ? null : resolve(dir, clean)
      if (!file || !existsSync(file) || lstatSync(file).isSymbolicLink() || !inside(root, file)) return ''
      const js = readFileSync(file)
      if (js.length > left) return ''
      left -= js.length
      const rest = attrs.replace(/\s*\bsrc\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/i, '')
      // </script> im Skript würde das Element vorzeitig schließen
      return `<script${rest}>${js.toString('utf8').replace(/<\/script/gi, '<\\/script')}</script>`
    })
}

/** Hat eine Seite Skripte (Element oder Event-Handler)? */
export const hasPageScripts = (html: string): boolean => /<script\b/i.test(html) || /\son[a-z]+\s*=/i.test(html)

/** Liegt file (nach Verknüpfungen) innerhalb von root? */
export function inside(root: string, file: string): boolean {
  try {
    const rel = relative(realpathSync(root), realpathSync(file))
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) && !rel.split(sep).includes('..')
  } catch {
    return false
  }
}

/**
 * Relative Bildadressen eines Boards einbetten. boardsDir: Ordner des Board-HTML; root: Versionsordner (nichts außerhalb
 * wird gelesen, keine Verknüpfungen). Gibt das neue HTML und die Zahl der Platzhalter zurück.
 */
export function inlineBoardImages(html: string, boardsDir: string, root: string, budget: ImageBudget): { html: string; omitted: number } {
  let omitted = 0
  const placeholder = imagePlaceholder()
  const cache = new Map<string, string>()
  let realRoot: string
  try {
    realRoot = realpathSync(root)
  } catch {
    realRoot = resolve(root)
  }
  const embed = (raw: string): string => {
    const ref = raw.trim()
    if (isForeignRef(ref)) return raw
    const hit = cache.get(ref)
    if (hit) return hit
    let clean: string
    try {
      clean = decodeURIComponent(ref.split(/[?#]/)[0])
    } catch {
      return raw
    }
    const type = IMAGE_TYPES[extname(clean).toLowerCase()]
    // nur Bilder: Skripte, Stile, Rahmen bleiben stehen (laufen in der Web-Ansicht ohnehin nicht, sandbox + CSP)
    if (!type) return raw
    let out = placeholder
    try {
      const file = isAbsolute(clean) ? null : resolve(boardsDir, clean)
      const rel = file ? relative(realRoot, realpathSync(file)) : '..'
      const inside = file !== null && rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) && !rel.split(sep).includes('..')
      if (budget.images && inside && existsSync(file!) && !lstatSync(file!).isSymbolicLink()) {
        const data = readFileSync(file!)
        if (data.length <= budget.each && data.length <= budget.left) {
          budget.left -= data.length
          out = `data:${type};base64,${data.toString('base64')}`
        }
      }
    } catch {
      out = placeholder
    }
    if (out === placeholder) omitted++
    cache.set(ref, out)
    return out
  }
  const next = html
    .replace(/(\bsrc\s*=\s*)(["'])([^"']*)\2/gi, (_m, pre: string, q: string, ref: string) => `${pre}${q}${embed(ref)}${q}`)
    .replace(/(\bsrc\s*=\s*)([^\s"'>]+)/gi, (m, pre: string, ref: string) => (ref.startsWith('data:') ? m : `${pre}"${embed(ref)}"`))
    .replace(/url\(\s*(["']?)([^"')]*)\1\s*\)/gi, (_m, q: string, ref: string) => `url(${q || '"'}${embed(ref)}${q || '"'})`)
    // srcset ließe sich nicht verlässlich umschreiben: weg damit, src bleibt
    .replace(/\s\bsrcset\s*=\s*(["'])[^"']*\1/gi, '')
  return { html: next, omitted }
}

// ---------- Docs ----------

export function docsFor(repo: Repo, projectId: string, docId: string | null = null): LinkDoc[] {
  const rows = (
    docId
      ? repo.db.prepare('SELECT id, title, content, updated_at FROM hub_docs WHERE project_id = ? AND id = ?').all(projectId, docId)
      : repo.db.prepare('SELECT id, title, content, updated_at FROM hub_docs WHERE project_id = ? ORDER BY created_at').all(projectId)
  ) as { id: string; title: string; content: string; updated_at: string }[]
  if (docId && !rows.length) throw new Error(t('Doc not found'))
  return rows.map((r) => ({ id: r.id, title: r.title, markdown: neutralizePaths(r.content), updatedAt: r.updated_at }))
}

// ---------- Designs ----------

interface DesignRow {
  id: string
  title: string
  kind: string
  path: string
}

/** Ordner der aktuellen Version eines Designs (null: kein Design, sondern einzelne Seite oder andere Datei) */
export function designDir(dataDir: string, a: Pick<DesignRow, 'kind' | 'path'>): string | null {
  if (a.kind !== 'html' || !dataDir) return null
  const dir = join(dataDir, 'artifacts', dirname(a.path))
  return existsSync(join(dir, 'design.json')) ? dir : null
}

function designRows(repo: Repo, dataDir: string, projectId: string, artifactId: string | null): DesignRow[] {
  const rows = (
    artifactId
      ? repo.db.prepare("SELECT id, title, kind, path FROM artifacts WHERE project_id = ? AND id = ? AND kind = 'html'").all(projectId, artifactId)
      : repo.db.prepare("SELECT id, title, kind, path FROM artifacts WHERE project_id = ? AND kind = 'html' ORDER BY created_at").all(projectId)
  ) as DesignRow[]
  return rows.filter((r) => designDir(dataDir, r) !== null)
}

/**
 * scripts: Option „Skripte ausführen“ – Boards mit Skripten laufen in der Web-Ansicht im abgeschotteten Rahmen (Bibliotheken
 * übers Netz wie in der App). files: Server nimmt Dateien mit (SERVER_FEATURE_LINK_FILES) – Boards mit Skripten kommen dann
 * unverändert in den Link, dazu alle Dateien des Versionsordners; die Web-Ansicht lenkt relative Adressen darauf.
 */
export function designsFor(
  repo: Repo,
  dataDir: string,
  projectId: string,
  artifactId: string | null,
  budget: ImageBudget,
  scripts = false,
  files: FileBudget | null = null
): LinkDesign[] {
  const rows = designRows(repo, dataDir, projectId, artifactId)
  if (artifactId && !rows.length) throw new Error(t('Design not found'))
  return rows.map((a) => {
    const dir = designDir(dataDir, a)!
    const m = parseManifest(readFileSync(join(dir, 'design.json'), 'utf8'))
    const boardsDir = join(dir, 'boards')
    let omitted = 0
    const raw = m.boards.map((b) => {
      try {
        return readFileSync(join(boardsDir, `${b.id}.html`), 'utf8')
      } catch {
        return ''
      }
    })
    // Mit Dateien: Boards wie in der App (unverändert), die Dateien des Versionsordners daneben
    if (scripts && files && m.mode !== 'whiteboard' && raw.some(hasPageScripts)) {
      const own = new Set(m.boards.map((b) => `boards/${b.id}.html`))
      const f = collectLinkFiles(dir, files, own)
      const d: LinkDesign = {
        id: a.id,
        title: a.title || m.title,
        boards: m.boards.map((b, i) => ({
          id: b.id, name: b.name, group: b.group, width: b.width, height: b.height,
          ...(b.x !== undefined && b.y !== undefined ? { x: b.x, y: b.y } : {}),
          html: raw[i].replace(/<base\b[^>]*>/gi, ''),
          path: `boards/${b.id}.html`
        })),
        scripts: true,
        files: f.files
      }
      if (m.mode) d.mode = m.mode
      if (f.omitted) d.filesOmitted = f.omitted
      return d
    }
    const boards = m.boards.map((b, i) => {
      const html = raw[i]
      // Mit „Skripte ausführen“: eigene Skriptdateien des Boards einbetten (im Rahmen lädt nichts nach)
      const r = inlineBoardImages(scripts ? inlineScripts(html, boardsDir, dir) : html, boardsDir, dir, budget)
      omitted += r.omitted
      return {
        id: b.id, name: b.name, group: b.group, width: b.width, height: b.height,
        ...(b.x !== undefined && b.y !== undefined ? { x: b.x, y: b.y } : {}),
        html: r.html
      }
    })
    const d: LinkDesign = { id: a.id, title: a.title || m.title, boards }
    if (m.mode) d.mode = m.mode
    if (m.mode === 'whiteboard') {
      d.notes = m.notes ?? []
      d.whiteboard = whiteboardHtml(d.title, m.notes ?? [])
    }
    if (omitted) d.imagesOmitted = omitted
    if (scripts && boards.some((b) => hasPageScripts(b.html))) d.scripts = true
    return d
  })
}

// ---------- Auswahl im Teilen-Dialog ----------

/** Was ein Link zeigen kann: Threads, Docs und Designs des Projekts (Projekt selbst ist immer möglich) */
export function linkTargetOptions(repo: Repo, dataDir: string, projectId: string): LinkTargetOption[] {
  const threads = repo.db.prepare('SELECT id, title FROM threads WHERE project_id = ? ORDER BY created_at').all(projectId) as { id: string; title: string }[]
  const docs = repo.db.prepare('SELECT id, title FROM hub_docs WHERE project_id = ? ORDER BY created_at').all(projectId) as { id: string; title: string }[]
  return [
    ...threads.map((t) => ({ kind: 'thread' as const, id: t.id, title: t.title || 'Unterhaltung' })),
    ...docs.map((d) => ({ kind: 'doc' as const, id: d.id, title: d.title || 'Doc' })),
    ...designRows(repo, dataDir, projectId, null).map((a) => ({ kind: 'design' as const, id: a.id, title: a.title || 'Design' }))
  ]
}

/** Titel des Ziels eines Links (null: inzwischen gelöscht) */
export function targetTitle(repo: Repo, kind: Exclude<LinkScope, 'project'>, id: string): string | null {
  const sql =
    kind === 'thread' ? 'SELECT title FROM threads WHERE id = ?' : kind === 'doc' ? 'SELECT title FROM hub_docs WHERE id = ?' : 'SELECT title FROM artifacts WHERE id = ?'
  return (repo.db.prepare(sql).get(id) as { title: string } | undefined)?.title ?? null
}
