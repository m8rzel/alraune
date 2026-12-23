// Content of a read link next to the threads: Markdown docs and designs (manifest excerpt + board HTML).
// A board's own images (relative addresses next to the board) are embedded as data: addresses up to fixed limits,
// everything beyond that becomes a placeholder. Limits and rationale: docs/CRYPTO.md ("Read links").
// The web view shows board HTML only in <iframe sandbox> without scripts (server/web/board-frame.js).
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { LinkDesign, LinkDoc, LinkScope } from '@protocol'
import type { DesignBoard } from '@shared/api/hub'
import type { LinkTargetOption } from '@shared/api/share'
import { neutralizePaths } from '@shared/attachments'
import { whiteboardHtml } from '@shared/whiteboard'
import type { Repo } from '../db/repo'
import { parseManifest } from '../hub/design'
import { collectLinkFiles, LINK_FILE_EACH_MAX_BYTES, LINK_FILES_TOTAL_BYTES, type FileBudget } from './link-files'
import { t } from '@shared/i18n'

/**
 * Upper limit of the snapshot as JSON (before sealing). Sealed, it is base64 (×4/3) and must stay below the
 * server's field limit (MAX_ENTRY_BYTES, default 4 MiB) – 3 000 000 bytes sealed amount to just under 4 000 000.
 */
export const LINK_SNAPSHOT_MAX_BYTES = 3_000_000
/** Largest single image that gets embedded (raw bytes; base64 adds a third) */
export const LINK_IMAGE_MAX_BYTES = 256 * 1024
/** All embedded images of a link together (raw bytes) */
export const LINK_IMAGES_TOTAL_BYTES = 1024 * 1024

/** Placeholder for non-embedded images: grey area with "Image not in link" (data:, no loading) */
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

/** Remaining budget for embedded images across the whole link; images=false: placeholders only */
export interface ImageBudget {
  left: number
  /** largest single image (raw bytes) */
  each: number
  /** Server accepts large links: PDFs, images and captured states may also be larger */
  large: boolean
  images: boolean
}

/**
 * large: server accepts large links (SERVER_FEATURE_LINK_FILES) – then the limits of the link files apply (24 MB per image,
 * 30 MB in total) instead of 256 KB and 1 MB respectively.
 */
export const newImageBudget = (images = true, large = false): ImageBudget =>
  large
    ? { left: LINK_FILES_TOTAL_BYTES, each: LINK_FILE_EACH_MAX_BYTES, images, large }
    : { left: LINK_IMAGES_TOTAL_BYTES, each: LINK_IMAGE_MAX_BYTES, images, large }

/** Address with scheme (http:, data:, blob: …), protocol-relative or just an anchor: stays as it is */
const isForeignRef = (ref: string): boolean => /^[a-z][a-z0-9+.-]*:/i.test(ref) || ref.startsWith('//') || ref.startsWith('#') || ref === ''

/** Embedded script files of a page together (raw bytes) */
const SCRIPTS_TOTAL_BYTES = 1024 * 1024

/**
 * Embed own script files (<script src="relative.js">) – nothing loads later in the web view (as with the
 * stylesheets: only files in the version folder, no symlinks, at most SCRIPTS_TOTAL_BYTES together). Foreign
 * addresses (CDN) stay: the web view loads them like the app's preview (OPEN_CSP/FRAME_CSP). <base> is dropped.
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
      // </script> in the script would close the element prematurely
      return `<script${rest}>${js.toString('utf8').replace(/<\/script/gi, '<\\/script')}</script>`
    })
}

/** Does a page have scripts (element or event handler)? */
export const hasPageScripts = (html: string): boolean => /<script\b/i.test(html) || /\son[a-z]+\s*=/i.test(html)

/** Does file lie (after resolving symlinks) inside root? */
export function inside(root: string, file: string): boolean {
  try {
    const rel = relative(realpathSync(root), realpathSync(file))
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) && !rel.split(sep).includes('..')
  } catch {
    return false
  }
}

/**
 * Embed a board's relative image addresses. boardsDir: folder of the board HTML; root: version folder (nothing outside
 * is read, no symlinks). Returns the new HTML and the number of placeholders.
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
    // images only: scripts, styles, frames stay (they do not run in the web view anyway, sandbox + CSP)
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
    // srcset cannot be rewritten reliably: drop it, src stays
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

/** Folder of the current version of a design (null: not a design, but a single page or another file) */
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

/** Position and behavior of a board on the canvas, so that the link view shows it like the app */
const boardPlace = (b: DesignBoard): Pick<LinkDesign['boards'][number], 'x' | 'y' | 'fill' | 'interactive'> => ({
  ...(b.x !== undefined && b.y !== undefined ? { x: b.x, y: b.y } : {}),
  ...(b.fill ? { fill: true as const } : {}),
  ...(b.interactive ? { interactive: true as const } : {})
})

/**
 * scripts: option "Run scripts" – boards with scripts run in the web view in the isolated frame (libraries
 * over the network as in the app). files: server takes files along (SERVER_FEATURE_LINK_FILES) – boards with scripts then go
 * into the link unchanged, plus all files of the version folder; the web view redirects relative addresses to them.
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
    // With files: boards as in the app (unchanged), the files of the version folder next to them – also without scripts
    // of their own: only the frame for pages with scripts may load web fonts and images over the network like the app
    if (scripts && files && m.mode !== 'whiteboard') {
      const own = new Set(m.boards.map((b) => `boards/${b.id}.html`))
      const f = collectLinkFiles(dir, files, own)
      const d: LinkDesign = {
        id: a.id,
        title: a.title || m.title,
        boards: m.boards.map((b, i) => ({
          id: b.id, name: b.name, group: b.group, width: b.width, height: b.height,
          ...boardPlace(b),
          html: raw[i].replace(/<base\b[^>]*>/gi, ''),
          path: `boards/${b.id}.html`
        })),
        scripts: true,
        files: f.files
      }
      if (m.mode) d.mode = m.mode
      if (m.notes?.length) d.notes = m.notes
      if (f.omitted) d.filesOmitted = f.omitted
      return d
    }
    const boards = m.boards.map((b, i) => {
      const html = raw[i]
      // With "Run scripts": embed the board's own script files (nothing loads later in the frame)
      const r = inlineBoardImages(scripts ? inlineScripts(html, boardsDir, dir) : html, boardsDir, dir, budget)
      omitted += r.omitted
      return {
        id: b.id, name: b.name, group: b.group, width: b.width, height: b.height,
        ...boardPlace(b),
        html: r.html
      }
    })
    const d: LinkDesign = { id: a.id, title: a.title || m.title, boards }
    if (m.mode) d.mode = m.mode
    if (m.notes?.length) d.notes = m.notes
    if (m.mode === 'whiteboard') {
      d.notes = m.notes ?? []
      d.whiteboard = whiteboardHtml(d.title, m.notes ?? [])
    }
    if (omitted) d.imagesOmitted = omitted
    if (scripts && boards.some((b) => hasPageScripts(b.html))) d.scripts = true
    return d
  })
}

// ---------- Selection in the share dialog ----------

/** What a link can show: threads, docs and designs of the project (the project itself is always possible) */
export function linkTargetOptions(repo: Repo, dataDir: string, projectId: string): LinkTargetOption[] {
  const threads = repo.db.prepare('SELECT id, title FROM threads WHERE project_id = ? ORDER BY created_at').all(projectId) as { id: string; title: string }[]
  const docs = repo.db.prepare('SELECT id, title FROM hub_docs WHERE project_id = ? ORDER BY created_at').all(projectId) as { id: string; title: string }[]
  return [
    ...threads.map((t) => ({ kind: 'thread' as const, id: t.id, title: t.title || 'Unterhaltung' })),
    ...docs.map((d) => ({ kind: 'doc' as const, id: d.id, title: d.title || 'Doc' })),
    ...designRows(repo, dataDir, projectId, null).map((a) => ({ kind: 'design' as const, id: a.id, title: a.title || 'Design' }))
  ]
}

/** Title of a link's target (null: deleted in the meantime) */
export function targetTitle(repo: Repo, kind: Exclude<LinkScope, 'project'>, id: string): string | null {
  const sql =
    kind === 'thread' ? 'SELECT title FROM threads WHERE id = ?' : kind === 'doc' ? 'SELECT title FROM hub_docs WHERE id = ?' : 'SELECT title FROM artifacts WHERE id = ?'
  return (repo.db.prepare(sql).get(id) as { title: string } | undefined)?.title ?? null
}
