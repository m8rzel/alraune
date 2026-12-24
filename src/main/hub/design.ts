// Designs: artifacts with several pages (boards) – like the start page, login, subpages of an app design.
// Storage per version: <dataDir>/artifacts/<project>/<artifact>/v<n>/ with design.json (manifest), boards/<id>.html
// and index.html (overview of all boards). Every change is a new version; harnesses work via the design_* tools.
import { createHash } from 'node:crypto'
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative, sep } from 'node:path'
import { DESIGN_BOARD_ID_RE, DRAFT_BOARD_ID, NOTE_COLORS, PAGE_PIN_BOARD, WHITEBOARD_PIN_BOARD, designGroups, type ArtifactComment, type CommentPin, type DesignBoard, type DesignBoardInput, type DesignChange, type DesignManifest, type DesignMode, type DesignNote, type ArtifactVersion, type DesignView, type DesignMergeInfo } from '@shared/api/hub'
import type { Artifact } from '@shared/types'
import { FRAME_DEFAULT, parsePinAnchor, pinAnchorFor, pinAnchorId, whiteboardHtml } from '@shared/whiteboard'
import { READ_MAX_ITEMS, whiteboardReadText } from '@shared/whiteboard-ops'
import { getCtx, getRepo } from '../context'
import { mergeDesign, mergeText, type DesignContent, type DesignItem, type MergeConflict } from '../sync/collab-model'
import { carryAssets } from '../sync/design-assets'
import { assertArtifactWritable } from '../sync/artifact-guard'
import { renameArtifact } from './library-browse'
import { buildZip } from './zip'
import { t, tn } from '@shared/i18n'
import { MD_BLOCK_ANCHOR, PDF_PAGE_ANCHOR, addComment, addPageComment, addVersionRow, listComments, listVersions, resendComment, sendDrafts, DESIGN_FILE, designDirOf, ensureVersions, getVersionPath, notifyArtifact } from './library'

const MAX_BOARD_BYTES = 2 * 1024 * 1024
const MAX_BOARDS = 60
/** From this many elements on a quiet hint in the log – never a block: a whiteboard always opens and saves completely */
const NOTES_HINT = 50_000
const MAX_NOTE_TEXT = 2000
const COORD = 200_000
const DEFAULT_SIZE = { width: 1440, height: 1024 }

const artifactsRoot = () => join(getCtx().dataDir, 'artifacts')

type BoardInput = DesignBoardInput

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** Error texts per kind of name (English source; t() when thrown) */
const NAME_ERRORS = {
  board: ['Board name missing', 'Board name is longer than 120 characters'],
  group: ['Group missing', 'Group is longer than 120 characters'],
  title: ['Title missing', 'Title is longer than 120 characters']
} as const
const cleanName = (s: string, what: keyof typeof NAME_ERRORS): string => {
  const v = s.replace(/\s+/g, ' ').trim()
  if (!v) throw new Error(t(NAME_ERRORS[what][0]))
  if (v.length > 120) throw new Error(t(NAME_ERRORS[what][1]))
  return v
}
const cleanGroup = (g: string | null | undefined): string | null => (g && g.trim() ? cleanName(g, 'group') : null)
const cleanSize = (n: number | undefined, fallback: number): number => {
  if (n === undefined) return fallback
  if (!Number.isFinite(n) || n < 120 || n > 8000) throw new Error(t('Width and height must be between 120 and 8000 px'))
  return Math.round(n)
}
const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)
const cleanCoord = (n: number | undefined): number | undefined => {
  if (n === undefined) return undefined
  if (!finite(n) || Math.abs(n) > COORD) throw new Error(t('Position on the canvas must be between −{max} and {max}', { max: COORD }))
  return Math.round(n)
}
const cleanMode = (m: unknown): DesignMode | undefined => (m === 'slides' || m === 'canvas' || m === 'whiteboard' ? m : undefined)

const MAX_DRAWING_POINTS = 2000
/** Up to this length the element list goes to the harness as JSON */
const MAX_NOTES_JSON = 30_000

const HEX_COLOR = /^#[0-9a-f]{6}$/i

function cleanNotes(raw: unknown, strict: boolean): DesignNote[] {
  if (!Array.isArray(raw)) {
    if (strict && raw !== undefined) throw new Error(t('notes must be a list'))
    return []
  }
  if (raw.length > NOTES_HINT) console.warn(`[design] ${raw.length} elements on one canvas: opening may take a while`)
  const seen = new Set<string>()
  const out: DesignNote[] = []
  for (const n of raw) {
    const ok = n && typeof n.id === 'string' && DESIGN_BOARD_ID_RE.test(n.id) && !seen.has(n.id) && typeof n.text === 'string' && finite(n.x) && finite(n.y)
    if (!ok) {
      if (strict) throw new Error(t('Invalid note (id, text, x, y required; id unique)'))
      continue
    }
    seen.add(n.id)
    const kind: DesignNote['kind'] = ['heading', 'shape', 'drawing', 'frame', 'connector'].includes(n.kind) ? n.kind : 'note'
    const free = kind === 'shape' || kind === 'drawing'
    const note: DesignNote = {
      id: n.id,
      group: typeof n.group === 'string' && n.group.trim() ? n.group.trim() : null,
      kind,
      text: n.text.slice(0, MAX_NOTE_TEXT),
      x: kind === 'connector' ? 0 : cleanCoord(n.x)!,
      y: kind === 'connector' ? 0 : cleanCoord(n.y)!,
      width:
        kind === 'connector'
          ? 0
          : finite(n.width)
            ? Math.min(free || kind === 'frame' ? 8000 : 2000, Math.max(free ? 1 : 80, Math.round(n.width)))
            : kind === 'heading' ? 600 : kind === 'frame' ? FRAME_DEFAULT.width : 240
    }
    if (free) note.height = finite(n.height) ? Math.min(8000, Math.max(1, Math.round(n.height))) : note.width
    if (kind === 'frame') note.height = finite(n.height) ? Math.min(8000, Math.max(80, Math.round(n.height))) : FRAME_DEFAULT.height
    // Sticky notes may have a fixed height (otherwise they grow with the text)
    if (kind === 'note' && finite(n.height)) note.height = Math.min(2000, Math.max(60, Math.round(n.height)))
    if (kind === 'connector') {
      if (typeof n.from !== 'string' || typeof n.to !== 'string' || !DESIGN_BOARD_ID_RE.test(n.from) || !DESIGN_BOARD_ID_RE.test(n.to) || n.from === n.to) {
        if (strict) throw new Error(t('Connector {id}: from and to must be two different element IDs', { id: n.id }))
        seen.delete(n.id)
        continue
      }
      note.from = n.from
      note.to = n.to
    }
    if (n.color !== undefined && n.color !== null) {
      if ((kind === 'note' || kind === 'frame') && NOTE_COLORS.includes(n.color)) note.color = n.color
      else if (strict) throw new Error(t('color only on notes and frames: {colors}', { colors: NOTE_COLORS.join(', ') }))
    }
    if (kind === 'shape') note.shape = n.shape === 'ellipse' || n.shape === 'arrow' ? n.shape : 'rect'
    if (kind === 'drawing' || note.shape === 'arrow') {
      const pts = Array.isArray(n.points) ? n.points : []
      const max = kind === 'drawing' ? MAX_DRAWING_POINTS * 2 : 4
      if (pts.length > max || pts.length % 2 || pts.length < 4 || !pts.every((v: unknown) => finite(v) && Math.abs(v) <= 8000)) {
        if (strict) throw new Error(kind === 'drawing' ? t('Invalid drawing (points: 2 to {max} points as x,y pairs)', { max: MAX_DRAWING_POINTS }) : t('Invalid arrow (points: start and tip, x0,y0,x1,y1)'))
        seen.delete(n.id)
        continue
      }
      note.points = pts.map((v: number) => Math.round(v))
    }
    if (n.cluster !== undefined && n.cluster !== null) {
      if (typeof n.cluster === 'string' && DESIGN_BOARD_ID_RE.test(n.cluster)) note.cluster = n.cluster
      else if (strict) throw new Error(t('cluster: short ID of a-z, 0-9 and -'))
    }
    // Colors only as #rrggbb: they end up as an attribute in the canvas's SVG
    for (const k of ['fill', 'stroke'] as const) {
      if (n[k] === undefined || n[k] === null) continue
      if (!free || (k === 'fill' && kind !== 'shape') || typeof n[k] !== 'string' || !HEX_COLOR.test(n[k])) {
        if (strict) throw new Error(k === 'stroke' ? t('{key} only on shapes and drawings, as #rrggbb', { key: k }) : t('{key} only on shapes, as #rrggbb', { key: k }))
        continue
      }
      note[k] = n[k].toLowerCase()
    }
    out.push(note)
  }
  // Connectors without both ends (element deleted) are dropped; when saving from tools that is an error
  const ids = new Set(out.filter((n) => n.kind !== 'connector').map((n) => n.id))
  const dangling = out.filter((n) => n.kind === 'connector' && (!ids.has(n.from!) || !ids.has(n.to!)))
  if (dangling.length && strict) throw new Error(t('Connector points to an element that does not exist: {list}', { list: dangling.map((n) => `${n.id} (${n.from} → ${n.to})`).join(', ') }))
  return dangling.length ? out.filter((n) => !dangling.includes(n)) : out
}

const checkHtml = (html: string): string => {
  if (typeof html !== 'string' || !html.trim()) throw new Error(t('Board HTML missing'))
  if (Buffer.byteLength(html) > MAX_BOARD_BYTES) throw new Error(t('A board may have at most 2 MB of HTML'))
  return html
}

/** Short, readable and unique board ID from the name. */
export function boardIdFor(name: string, taken: Set<string>): string {
  const base =
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/ß/g, 'ss')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'seite'
  let id = base
  for (let i = 2; taken.has(id); i++) id = `${base}-${i}`
  return id
}

export function parseManifest(raw: string): DesignManifest {
  let j: any
  try {
    j = JSON.parse(raw)
  } catch {
    throw new Error(t('design.json is not valid JSON'))
  }
  if (j?.format !== 'leitstand-design' || !Array.isArray(j.boards)) throw new Error(t('design.json does not have a valid format'))
  const seen = new Set<string>()
  const boards: DesignBoard[] = []
  for (const b of j.boards) {
    if (typeof b?.id !== 'string' || !DESIGN_BOARD_ID_RE.test(b.id) || seen.has(b.id)) throw new Error(t('design.json: invalid or duplicate board ID'))
    seen.add(b.id)
    boards.push({
      id: b.id,
      name: typeof b.name === 'string' && b.name.trim() ? b.name : b.id,
      group: typeof b.group === 'string' && b.group.trim() ? b.group : null,
      width: Number.isFinite(b.width) ? b.width : DEFAULT_SIZE.width,
      height: Number.isFinite(b.height) ? b.height : DEFAULT_SIZE.height,
      ...(finite(b.x) && finite(b.y) ? { x: b.x, y: b.y } : {}),
      ...(b.fill === true ? { fill: true } : {}),
      ...(b.interactive === true ? { interactive: true } : {}),
      ...(b.locked === true ? { locked: true } : {}),
      ...(b.cover === true ? { cover: true } : {}),
      ...(typeof b.cluster === 'string' && DESIGN_BOARD_ID_RE.test(b.cluster) ? { cluster: b.cluster } : {})
    })
  }
  const m: DesignManifest = { format: 'leitstand-design', version: 1, title: typeof j.title === 'string' ? j.title : '', boards }
  const mode = cleanMode(j.mode)
  if (mode) m.mode = mode
  const notes = cleanNotes(j.notes, false)
  if (notes.length) m.notes = notes
  return m
}

/** Overview: all boards by group, scaled down side by side (for the library, cards and older views). */
export function overviewHtml(m: DesignManifest): string {
  if (m.mode === 'whiteboard') return whiteboardHtml(m.title, m.notes ?? [])
  const scale = 0.25
  const section = (g: string | null, bs: DesignBoard[]) =>
    `<section>${g ? `<h2>${escapeHtml(g)}</h2>` : ''}<div class="row">${bs
      .map(
        (b) =>
          `<figure><div class="frame" style="width:${Math.round(b.width * scale)}px;height:${Math.round(b.height * scale)}px"><iframe src="boards/${b.id}.html" style="width:${b.width}px;height:${b.height}px;transform:scale(${scale})" loading="lazy" tabindex="-1" title="${escapeHtml(b.name)}"></iframe></div><figcaption>${escapeHtml(b.name)}</figcaption></figure>`
      )
      .join('')}</div></section>`
  return `<!DOCTYPE html>
<html lang="de"><head><meta charset="utf-8"><title>${escapeHtml(m.title)}</title>
<style>body{margin:0;padding:28px;font:14px/1.5 -apple-system,system-ui,sans-serif;background:#f5f5f6;color:#111113}
h1{font-size:20px;margin:0 0 18px}h2{font-size:13px;font-weight:600;color:#5f5f67;margin:22px 0 10px;text-transform:uppercase;letter-spacing:.04em}
.row{display:flex;flex-wrap:wrap;gap:22px}figure{margin:0}.frame{overflow:hidden;border-radius:8px;background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.1)}
iframe{border:0;transform-origin:0 0;pointer-events:none;display:block}figcaption{font-size:12.5px;margin-top:6px;color:#3f3f46}</style></head>
<body><h1>${escapeHtml(m.title)}</h1>${designGroups(m.boards).map((x) => section(x.group, x.boards)).join('')}</body></html>
`
}

function writeDesignDir(dir: string, m: DesignManifest, html: Map<string, string>): void {
  mkdirSync(join(dir, 'boards'), { recursive: true })
  for (const b of m.boards) writeFileSync(join(dir, 'boards', `${b.id}.html`), html.get(b.id) ?? '')
  writeFileSync(join(dir, DESIGN_FILE), JSON.stringify(m, null, 2))
  writeFileSync(join(dir, 'index.html'), overviewHtml(m))
}

function buildBoards(inputs: BoardInput[], taken = new Set<string>()): { boards: DesignBoard[]; html: Map<string, string> } {
  const boards: DesignBoard[] = []
  const html = new Map<string, string>()
  for (const b of inputs) {
    const name = cleanName(b.name, 'board')
    const id = boardIdFor(name, taken)
    taken.add(id)
    boards.push({ id, name, group: cleanGroup(b.group), width: cleanSize(b.width, DEFAULT_SIZE.width), height: cleanSize(b.height, DEFAULT_SIZE.height) })
    html.set(id, checkHtml(b.html))
  }
  return { boards, html }
}


function requireDesign(artifactId: string, version?: number): { a: Artifact; dir: string; version: number } {
  const a = getRepo().getArtifact(artifactId)
  if (!a) throw new Error(t('Artifact not found'))
  const v = version ?? a.version
  const path = v === a.version ? a.path : getVersionPath(artifactId, v)
  const dir = designDirOf('html', path)
  if (!dir) throw new Error(t('“{title}” is not a (multi-page) design. For single pages, use artifact_read/artifact_update', { title: a.title }))
  return { a, dir, version: v }
}

export function readDesign(artifactId: string, version?: number): DesignView {
  const { a, dir, version: v } = requireDesign(artifactId, version)
  const manifest = parseManifest(readFileSync(join(dir, DESIGN_FILE), 'utf8'))
  return { artifactId: a.id, title: a.title, version: v, current: v === a.version, manifest, projectId: a.projectId }
}

export function readBoardHtml(artifactId: string, boardId: string, version?: number): string {
  const art = getRepo().getArtifact(artifactId)
  const path = art && (version === undefined || version === art.version ? art.path : getVersionPath(artifactId, version))
  // Draft: its page is the file itself
  if (art?.kind === 'html' && path && !designDirOf('html', path) && boardId === DRAFT_BOARD_ID) return readFileSync(join(getCtx().dataDir, 'artifacts', path), 'utf8')
  const { dir } = requireDesign(artifactId, version)
  const m = parseManifest(readFileSync(join(dir, DESIGN_FILE), 'utf8'))
  if (!m.boards.some((b) => b.id === boardId)) throw new Error(t('Board “{id}” does not exist (available: {list})', { id: boardId, list: m.boards.map((b) => b.id).join(', ') }))
  return readFileSync(join(dir, 'boards', `${boardId}.html`), 'utf8')
}

/** First creation: write the manifest and boards into the folder of a freshly published artifact. */
export function designFilesFor(title: string, inputs: BoardInput[], mode?: DesignMode, notes?: unknown): { manifest: DesignManifest; html: Map<string, string>; overview: string } {
  if (!inputs.length && mode !== 'whiteboard') throw new Error(t('Give at least one board'))
  if (inputs.length > MAX_BOARDS) throw new Error(t('At most {max} boards', { max: MAX_BOARDS }))
  const { boards, html } = buildBoards(inputs)
  const manifest: DesignManifest = { format: 'leitstand-design', version: 1, title: cleanName(title, 'title'), boards }
  if (mode === 'slides' || mode === 'whiteboard') manifest.mode = mode
  const cleaned = cleanNotes(notes, true)
  if (cleaned.length) manifest.notes = cleaned
  return { manifest, html, overview: overviewHtml(manifest) }
}

export function writeDesignFiles(dir: string, manifest: DesignManifest, html: Map<string, string>): void {
  writeDesignDir(dir, manifest, html)
}

/**
 * Old HTML draft → design with one page, as a new version of the same artifact (the old one stays in the history).
 * Further files of the version (images, CSS) then lie next to the board, relative references keep working.
 */
export function convertToDesign(artifactId: string, author: string | null = null): DesignView {
  const a = getRepo().getArtifact(artifactId)
  if (!a) throw new Error(t('Artifact not found'))
  if (a.kind !== 'html') throw new Error(t('Only HTML drafts can be converted into a design'))
  if (designDirOf(a.kind, a.path)) return readDesign(artifactId)
  const src = join(getCtx().dataDir, 'artifacts', a.path)
  if (!existsSync(src)) throw new Error(t('The draft file is missing'))
  ensureVersions(a)
  const { manifest, html } = designFilesFor(a.title, [{ name: t('Page'), html: readFileSync(src, 'utf8'), width: 1440, height: 1024 }])
  manifest.boards[0].fill = true // web page draft: responsive when playing
  // The open editor and comments know the page under this ID; the name depends on the language
  const made = manifest.boards[0].id
  if (made !== DRAFT_BOARD_ID) {
    html.set(DRAFT_BOARD_ID, html.get(made)!)
    html.delete(made)
    manifest.boards[0].id = DRAFT_BOARD_ID
  }
  const next = a.version + 1
  const rel = join(a.projectId, a.id, `v${next}`)
  const dir = join(getCtx().dataDir, 'artifacts', rel)
  writeDesignFiles(dir, manifest, html)
  const from = dirname(src)
  for (const f of readdirSync(from)) {
    const p = join(from, f)
    // Older artifacts lie without version folders: the folders v1, v2 … are then versions, not attachments
    if (f === basename(src) || f === DESIGN_FILE || f === 'boards' || /^v\d+$/.test(f) || existsSync(join(dir, 'boards', f))) continue
    // Never take links along, not even in subfolders
    if (lstatSync(p).isSymbolicLink()) continue
    cpSync(p, join(dir, 'boards', f), { recursive: true, filter: (x) => !lstatSync(x).isSymbolicLink() })
  }
  addVersionRow(a.id, next, 'html', join(rel, 'index.html'), t('Converted into a design'), author)
  getRepo().addEvent('artifact.version', { artifactId: a.id, version: next }, a.projectId, a.threadId)
  notifyArtifact(a)
  return readDesign(artifactId)
}

/** Applies changes to the current state and saves them as a new version. */
export function changeDesign(artifactId: string, change: DesignChange, note?: string, author: string | null = null): { view: DesignView; added: string[] } {
  const { a, dir } = requireDesign(artifactId)
  assertArtifactWritable(a.projectId, `design:${a.id}`)
  ensureVersions(a)
  let m = parseManifest(readFileSync(join(dir, DESIGN_FILE), 'utf8'))
  // Board editor with the text its version started from: merge directly against the current state
  const textMerge = rebaseBoardHtml(change, dir, m, a.version)
  change = textMerge.change
  // Only the presentation (canvas/slides): a view setting, no content change – no new version
  if (isViewOnly(change)) {
    const mode = cleanMode(change.mode)
    if (!mode) throw new Error(t('mode must be canvas, slides or whiteboard'))
    if (!m.boards.length && mode !== 'whiteboard') throw new Error(t('A whiteboard without boards cannot be shown as a canvas or slides'))
    if ((m.mode ?? 'canvas') !== mode) {
      if (mode === 'canvas') delete m.mode
      else m.mode = mode
      writeAtomic(join(dir, DESIGN_FILE), JSON.stringify(m, null, 2))
      writeAtomic(join(dir, 'index.html'), overviewHtml(m))
      notifyArtifact(a)
    }
    return { view: readDesign(a.id), added: [] }
  }
  let html = readBoards(dir, m)
  let added: string[]
  let merge: DesignMergeInfo | undefined = textMerge.info
  // Edited on an outdated state (e.g. collaboratively, a harness): apply the own change to the state back then
  // and three-way merge it with the current one – same rules as in sync (Yjs), nothing is lost
  const stale = change.baseVersion !== undefined && change.baseVersion !== a.version
  const baseDir = stale ? versionDir(a.id, change.baseVersion!) : null
  // Without a readable state from back then merging is impossible – better reject than silently overwrite
  if (stale && !baseDir) throw new Error(t('The design has changed in the meantime (now v{version}). Please reload', { version: a.version }))
  if (baseDir) {
    const baseM = parseManifest(readFileSync(join(baseDir, DESIGN_FILE), 'utf8'))
    const baseHtml = readBoards(baseDir, baseM)
    const mineM: DesignManifest = structuredClone(baseM)
    const mineHtml = new Map(baseHtml)
    added = applyChange(mineM, mineHtml, change, new Set([...baseM.boards, ...m.boards].map((b) => b.id)))
    const r = mergeDesign(toContent(baseM, baseHtml), toContent(mineM, mineHtml), toContent(m, html))
    const theirsHtml = html
    m = fromContent(r.merged, m)
    // Delete versus change: the board stays (Y.Map rule), but its HTML only had one side deleting – then take the text
    // of the side that kept it instead of writing the board empty
    html = new Map(m.boards.map((b) => [b.id, r.merged.html[b.id] ?? mineHtml.get(b.id) ?? theirsHtml.get(b.id) ?? baseHtml.get(b.id) ?? '']))
    checkBoards(m)
    const labelOf = (c: MergeConflict): string => {
      if (c.kind === 'title') return t('Title')
      if (c.kind === 'mode') return t('View')
      if (c.kind === 'board') return t('Board “{name}”', { name: [...m.boards, ...baseM.boards].find((b) => b.id === c.id)?.name ?? c.id })
      return noteLabel([...(m.notes ?? []), ...(mineM.notes ?? []), ...(baseM.notes ?? [])].find((n) => n.id === c.id), c.id)
    }
    merge = {
      from: change.baseVersion!,
      conflicts: r.conflicts.map((c) => ({ kind: c.kind, id: c.id, label: labelOf(c), kept: c.kept })),
      mergedHtml: r.mergedHtml,
      rebased: (change.setHtml ?? []).filter((s) => html.get(s.id) !== s.html).map((s) => s.id)
    }
  } else {
    added = applyChange(m, html, change, new Set(m.boards.map((b) => b.id)))
  }
  const amend = canAmend(a, change, note)
  const next = amend ? a.version : a.version + 1
  const rel = join(a.projectId, a.id, `v${next}`)
  const target = join(artifactsRoot(), rel)
  // First write completely alongside, then rename: no half version folder after an abort
  const staged = `${target}.neu-${process.pid}-${Date.now()}`
  // Existing target (appending to the own version, or leftovers of an aborted run) first set aside, then swap
  const old = `${target}.alt-${process.pid}-${Date.now()}`
  let moved = false
  try {
    writeDesignDir(staged, m, html)
    // Images, fonts and other files of the previous version go along (the boards' relative references keep working)
    carryAssets(dir, staged)
    if (existsSync(target)) {
      renameSync(target, old)
      moved = true
    }
    renameSync(staged, target)
  } catch (e) {
    rmSync(staged, { recursive: true, force: true })
    if (moved && !existsSync(target)) renameSync(old, target)
    throw e
  }
  if (moved) rmSync(old, { recursive: true, force: true })
  if (!amend)
    getRepo().db.transaction(() => {
      addVersionRow(a.id, next, 'html', join(rel, 'index.html'), note?.trim() || null, author)
      getRepo().addEvent('artifact.version', { artifactId: a.id, version: next }, a.projectId, a.threadId)
    })()
  if (change.title !== undefined && m.title !== a.title) renameArtifact(a.id, m.title)
  notifyArtifact(a)
  return { view: merge ? { ...readDesign(a.id), merge } : readDesign(a.id), added }
}

function readBoards(dir: string, m: DesignManifest): Map<string, string> {
  const html = new Map<string, string>()
  for (const b of m.boards) html.set(b.id, readFileSync(join(dir, 'boards', `${b.id}.html`), 'utf8'))
  return html
}

/** Folder of an earlier version (null: does not exist or was not a design, e.g. before converting a draft) */
function versionDir(artifactId: string, version: number): string | null {
  try {
    return designDirOf('html', getVersionPath(artifactId, version))
  } catch {
    return null
  }
}

function checkBoards(m: DesignManifest): void {
  if (m.boards.length > MAX_BOARDS) throw new Error(t('At most {max} boards', { max: MAX_BOARDS }))
  if (!m.boards.length && m.mode !== 'whiteboard') throw new Error(t('A design needs at least one board'))
}

function toContent(m: DesignManifest, html: Map<string, string>): DesignContent {
  return {
    kind: 'design',
    title: m.title,
    mode: m.mode ?? null,
    boards: m.boards as unknown as DesignItem[],
    notes: (m.notes ?? []) as unknown as DesignItem[],
    html: Object.fromEntries(html)
  }
}

/** Merged state → manifest, with the same checks as when reading (fallback: title, if empty) */
function fromContent(c: DesignContent, fallback: DesignManifest): DesignManifest {
  return parseManifest(JSON.stringify({ format: 'leitstand-design', version: 1, title: c.title || fallback.title, mode: c.mode ?? undefined, boards: c.boards, notes: c.notes }))
}

/** English source; t() where shown */
const NOTE_KIND_LABEL: Record<DesignNote['kind'], string> = { note: 'Note', heading: 'Heading', shape: 'Shape', drawing: 'Drawing', frame: 'Frame', connector: 'Connector' }

function noteLabel(n: DesignNote | undefined, id: string): string {
  if (!n) return t('Element {id}', { id })
  const text = n.text.replace(/\s+/g, ' ').trim()
  const kind = t(NOTE_KIND_LABEL[n.kind] ?? 'Element', undefined, 'design')
  return text ? t('{kind} “{text}”', { kind, text: text.length > 40 ? `${text.slice(0, 39)}…` : text }) : kind
}

/**
 * setHtml with baseHtml (text the board editor started from – after an already merged save): three-way merge
 * per board against the current state and pass it on as a change on the current state. Only if the
 * change contains nothing else; otherwise baseVersion applies as usual.
 */
function rebaseBoardHtml(change: DesignChange, dir: string, m: DesignManifest, version: number): { change: DesignChange; info?: DesignMergeInfo } {
  if (!change.setHtml?.some((s) => typeof s.baseHtml === 'string')) return { change }
  const strip = change.setHtml.map(({ id, html }) => ({ id, html }))
  const only = Object.keys(change).every((k) => (change as Record<string, unknown>)[k] === undefined || k === 'setHtml' || k === 'baseVersion' || k === 'amend')
  if (!only) return { change: { ...change, setHtml: strip } }
  const mergedHtml: string[] = []
  const rebased: string[] = []
  const setHtml = change.setHtml.map((s) => {
    if (typeof s.baseHtml !== 'string' || !m.boards.some((b) => b.id === s.id)) return { id: s.id, html: s.html }
    const cur = readFileSync(join(dir, 'boards', `${s.id}.html`), 'utf8')
    const html = mergeText(s.baseHtml, s.html, cur)
    if (cur !== s.baseHtml && s.html !== s.baseHtml && cur !== s.html) mergedHtml.push(s.id)
    if (html !== s.html) rebased.push(s.id)
    return { id: s.id, html }
  })
  return {
    change: { ...change, setHtml, baseVersion: version },
    info: rebased.length || mergedHtml.length ? { from: change.baseVersion ?? version, conflicts: [], mergedHtml, rebased } : undefined
  }
}

/** Apply a change to a manifest including board HTML (modifies both); returns the IDs of new boards */
function applyChange(m: DesignManifest, html: Map<string, string>, change: DesignChange, taken: Set<string>): string[] {
  const byId = (id: string) => {
    const b = m.boards.find((x) => x.id === id)
    if (!b) throw new Error(t('Board “{id}” does not exist (available: {list})', { id, list: m.boards.map((x) => x.id).join(', ') || t('none', undefined, 'list') }))
    return b
  }
  const added: string[] = []

  for (const s of change.setHtml ?? []) html.set(byId(s.id).id, checkHtml(s.html))
  for (const u of change.update ?? []) {
    const b = byId(u.id)
    if (u.name !== undefined) b.name = cleanName(u.name, 'board')
    if (u.group !== undefined) b.group = cleanGroup(u.group)
    if (u.width !== undefined) b.width = cleanSize(u.width, b.width)
    if (u.height !== undefined) b.height = cleanSize(u.height, b.height)
    if ((u.x === undefined) !== (u.y === undefined)) throw new Error(t('Give x and y only together'))
    if (u.x !== undefined && u.y !== undefined) {
      b.x = cleanCoord(u.x)
      b.y = cleanCoord(u.y)
    }
    if (u.cluster !== undefined) {
      if (u.cluster === null || u.cluster === '') delete b.cluster
      else if (typeof u.cluster === 'string' && DESIGN_BOARD_ID_RE.test(u.cluster)) b.cluster = u.cluster
      else throw new Error(t('cluster: short ID of a-z, 0-9 and - (or null to dissolve)'))
    }
    // Switches (play, lock, preview image): only true is stored; only one board has the preview image
    for (const k of ['fill', 'interactive', 'locked', 'cover'] as const) {
      if (u[k] === undefined) continue
      if (typeof u[k] !== 'boolean') throw new Error(t('{key} must be true or false', { key: k }))
      if (k === 'cover' && u[k]) for (const o of m.boards) delete o.cover
      if (u[k]) b[k] = true
      else delete b[k]
    }
  }
  if (change.notes !== undefined) {
    const notes = cleanNotes(change.notes, true)
    if (notes.length) m.notes = notes
    else delete m.notes
  }
  if (change.mode !== undefined) {
    const mode = cleanMode(change.mode)
    if (!mode) throw new Error(t('mode must be canvas, slides or whiteboard'))
    if (mode === 'canvas') delete m.mode
    else m.mode = mode
  }
  for (const d of change.duplicate ?? []) {
    const src = byId(d.id)
    const name = cleanName(d.name ?? t('{name} copy', { name: src.name }), 'board')
    const id = boardIdFor(name, taken)
    taken.add(id)
    const copy: DesignBoard = { ...src, id, name }
    delete copy.cover // the preview image stays one
    delete copy.locked // the copy is there to keep working on
    delete copy.cluster
    if (src.x !== undefined && src.y !== undefined) copy.x = src.x + src.width + 120 // next to the original, otherwise automatic
    m.boards.splice(m.boards.indexOf(src) + 1, 0, copy)
    html.set(id, html.get(src.id)!)
    added.push(id)
  }
  for (const n of change.add ?? []) {
    const built = buildBoards([n], taken)
    const b = built.boards[0]
    if ((n.x === undefined) !== (n.y === undefined)) throw new Error(t('Give x and y only together'))
    if (n.x !== undefined && n.y !== undefined) {
      b.x = cleanCoord(n.x)
      b.y = cleanCoord(n.y)
    }
    const at = n.after ? m.boards.indexOf(byId(n.after)) + 1 : m.boards.length
    m.boards.splice(at, 0, b)
    html.set(b.id, built.html.get(b.id)!)
    added.push(b.id)
  }
  if (change.remove?.length) {
    for (const id of change.remove) byId(id)
    m.boards = m.boards.filter((b) => !change.remove!.includes(b.id))
    if (!m.boards.length && m.mode !== 'whiteboard') throw new Error(t('A design needs at least one board'))
  }
  if (change.order?.length) {
    const first = change.order.map(byId)
    if (new Set(first).size !== first.length) throw new Error(t('Order lists a board twice'))
    m.boards = [...first, ...m.boards.filter((b) => !first.includes(b))]
  }
  if (change.title !== undefined) m.title = cleanName(change.title, 'title')
  checkBoards(m)
  return added
}


/** A change that only switches the presentation (nothing else, apart from the details about the state). */
export function isViewOnly(change: DesignChange): boolean {
  const keys = Object.keys(change).filter((k) => (change as Record<string, unknown>)[k] !== undefined && k !== 'baseVersion' && k !== 'amend')
  return keys.length === 1 && keys[0] === 'mode'
}

function writeAtomic(file: string, text: string): void {
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, text)
  renameSync(tmp, file)
}

/** Board that changed in this version compared to the previous one (first in order), otherwise null. */
export function changedBoard(artifactId: string, version: number): string | null {
  if (version < 2) return null
  const now = boardPrints(artifactId, version)
  const before = boardPrints(artifactId, version - 1)
  if (!now) return null
  for (const [id, p] of now) if (!before || before.get(id)?.hash !== p.hash) return id
  return null
}

const AMEND_WINDOW_MS = 10 * 60 * 1000

/** An editing session in the editor stays one version: same note, no other writer in between, recent. */
function canAmend(a: Artifact, change: DesignChange, note: string | undefined): boolean {
  if (!change.amend || change.baseVersion !== a.version || a.version < 2 || !note?.trim()) return false
  if (a.path !== join(a.projectId, a.id, `v${a.version}`, 'index.html')) return false
  const row = getRepo().db.prepare('SELECT note, created_at FROM hub_artifact_versions WHERE artifact_id = ? AND version = ?').get(a.id, a.version) as
    | { note: string | null; created_at: string }
    | undefined
  return !!row && row.note === note.trim() && Date.now() - Date.parse(row.created_at) < AMEND_WINDOW_MS
}

/** Boards per version: name and content fingerprint (for the "what changed" summary). */
/** Fingerprints of older versions never change – read once, remembered (an amend can still change the current one). */
const printCache = new Map<string, Map<string, { name: string; hash: string }> | null>()
function boardPrints(artifactId: string, version: number): Map<string, { name: string; hash: string }> | null {
  const key = `${artifactId}:${version}`
  const fixed = version < (getRepo().getArtifact(artifactId)?.version ?? 0)
  if (fixed && printCache.has(key)) return printCache.get(key)!
  const out = readBoardPrints(artifactId, version)
  if (fixed) {
    if (printCache.size > 2000) printCache.clear()
    printCache.set(key, out)
  }
  return out
}
function readBoardPrints(artifactId: string, version: number): Map<string, { name: string; hash: string }> | null {
  try {
    const { dir } = requireDesign(artifactId, version)
    const m = parseManifest(readFileSync(join(dir, DESIGN_FILE), 'utf8'))
    const out = new Map<string, { name: string; hash: string }>()
    for (const b of m.boards) {
      const file = join(dir, 'boards', `${b.id}.html`)
      const html = existsSync(file) ? readFileSync(file) : Buffer.alloc(0)
      out.set(b.id, { name: b.name, hash: createHash('sha1').update(html).digest('hex') })
    }
    return out
  } catch {
    return null // version without a design folder (e.g. before the switch)
  }
}

const listNames = (names: string[]): string => (names.length <= 3 ? names.join(', ') : t('{names} and {count} more', { names: names.slice(0, 3).join(', '), count: names.length - 3 }))

/** What changed in a design version compared to the one before, e.g. "2 boards changed: Login, Profile". */
export function designChangeSummary(prev: Map<string, { name: string; hash: string }> | null, cur: Map<string, { name: string; hash: string }> | null): string | null {
  if (!cur) return null
  if (!prev) return tn(cur.size, 'First version, {count} board', 'First version, {count} boards')
  const added = [...cur].filter(([id]) => !prev.has(id)).map(([, b]) => b.name)
  const removed = [...prev].filter(([id]) => !cur.has(id)).map(([, b]) => b.name)
  const changed = [...cur].filter(([id, b]) => prev.has(id) && prev.get(id)!.hash !== b.hash).map(([, b]) => b.name)
  const renamed = [...cur].filter(([id, b]) => prev.has(id) && prev.get(id)!.name !== b.name).map(([, b]) => b.name)
  const parts: string[] = []
  if (changed.length) parts.push(tn(changed.length, 'Board changed: {names}', '{count} boards changed: {names}', { names: listNames(changed) }))
  if (added.length) parts.push(tn(added.length, 'Board added: {names}', '{count} boards added: {names}', { names: listNames(added) }))
  if (removed.length) parts.push(t('removed: {names}', { names: listNames(removed) }))
  if (!parts.length && renamed.length) parts.push(t('renamed: {names}', { names: listNames(renamed) }))
  if (!parts.length) return null
  const s = parts.join(' · ')
  return s.charAt(0).toUpperCase() + s.slice(1)
}

/** Version list with a readable summary (for designs derived from the boards, otherwise the note). */
export function listVersionsDescribed(artifactId: string): ArtifactVersion[] {
  const list = listVersions(artifactId)
  const a = getRepo().getArtifact(artifactId)
  if (!a || !designDirOf(a.kind, a.path)) return list
  const asc = [...list].sort((x, y) => x.version - y.version)
  // Evaluate at most the last 40 – older ones keep their note
  const from = Math.max(0, asc.length - 41)
  let prev = from > 0 ? boardPrints(artifactId, asc[from - 1].version) : null
  const described = new Map<number, string | null>()
  for (let i = from; i < asc.length; i++) {
    const cur = boardPrints(artifactId, asc[i].version)
    if (!asc[i].restoredFrom) described.set(asc[i].version, designChangeSummary(i === 0 ? null : prev, cur))
    prev = cur
  }
  return list.map((v) => {
    const s = described.get(v.version)
    return s ? { ...v, summary: s } : v
  })
}

/** Bring boards of an older version into the current state as new boards ("place as a new page alongside"). */
export function addBoardsFromVersion(artifactId: string, version: number, author: string | null = null): DesignView {
  const old = readDesign(artifactId, version)
  // Only boards that do not exist like this in the current state – do not duplicate unchanged ones
  const oldPrints = boardPrints(artifactId, version)
  const now = new Set([...(boardPrints(artifactId, getRepo().getArtifact(artifactId)!.version)?.values() ?? [])].map((p) => p.hash))
  const differs = old.manifest.boards.filter((b) => !now.has(oldPrints?.get(b.id)?.hash ?? ''))
  if (!differs.length) throw new Error(t('Version {version} has no boards that are missing from the current state', { version }))
  const add = differs.map((b) => ({
    name: t('{name} (version {version})', { name: b.name, version }),
    group: b.group ?? undefined,
    width: b.width,
    height: b.height,
    html: readBoardHtml(artifactId, b.id, version)
  }))
  return changeDesign(artifactId, { add }, t('Placed alongside from version {version}', { version }), author).view
}

/** Short description for harnesses (design_read without a board). */
export function designSummaryText(v: DesignView): string {
  if (v.manifest.mode === 'whiteboard') return whiteboardReadText(v.title, v.artifactId, v.version, v.manifest.notes ?? [])
  const lines = [`# ${v.title} (${v.artifactId}) – Design, version ${v.version}${v.current ? '' : ' (not the current one)'}`, '', 'Boards (id · name · group · size):']
  if (v.manifest.mode === 'slides') lines.splice(1, 0, 'Mode: slides (one board after the other)')
  for (const b of v.manifest.boards) lines.push(`- ${b.id} · ${b.name} · ${b.group ?? '–'} · ${b.width}×${b.height}${b.x !== undefined ? ` · at ${b.x},${b.y}` : ''}${b.interactive ? ' · prototype' : ''}${b.fill ? ' · fills the window' : ''}${b.locked ? ' · locked' : ''}${b.cover ? ' · thumbnail' : ''}`)
  if (v.manifest.notes?.length) {
    const label = NOTE_KIND_LABEL
    lines.push('', 'Notes, texts, shapes and drawings on the canvases:')
    for (const n of v.manifest.notes.slice(0, READ_MAX_ITEMS)) lines.push(`- ${label[n.kind]}${n.shape ? ` (${n.shape})` : ''} (${n.group ?? 'no group'}): ${n.text.replace(/\s+/g, ' ').slice(0, 160)}`)
    if (v.manifest.notes.length > READ_MAX_ITEMS) lines.push(`- … truncated: ${v.manifest.notes.length - READ_MAX_ITEMS} more elements (saved, just not listed here)`)
    // design_update replaces all elements: the complete list, so nothing gets lost
    const json = JSON.stringify(v.manifest.notes)
    if (json.length <= MAX_NOTES_JSON) lines.push('', 'As JSON (with design_update, pass whatever should stay in notes unchanged):', json)
    else lines.push('', 'The elements are too large for this output: leave out notes in design_update and they stay unchanged.')
  }
  const open = v.current ? openCommentLines(v) : []
  if (open.length) lines.push('', `Open comments (${open.length}): address them, then design_resolve_comment:`, ...open)
  lines.push('', 'Content of a board: design_read with board_id. Change: design_set_board, design_add_board, design_update.')
  return lines.join('\n')
}

function openCommentLines(v: Pick<DesignView, 'artifactId'> & { manifest: { boards: { id: string; name: string }[] } }, all = false): string[] {
  const names = new Map<string, string>([[PAGE_PIN_BOARD, 'Page'], [WHITEBOARD_PIN_BOARD, 'Whiteboard'], ...v.manifest.boards.map((b): [string, string] => [b.id, b.name])])
  const list = listComments(v.artifactId).filter((c) => !c.draft) // collected ones have not been sent yet
  const replies = (id: string) =>
    list
      .filter((r) => r.parentId === id)
      .map((r) => `\n    ↳ ${r.author === 'harness' ? 'Harness' : r.own ? 'User' : `Member ${r.by?.email ?? 'unknown'}`}: ${r.body.replace(/\s+/g, ' ').slice(0, 400)}`)
      .join('')
  return list
    .filter((c) => !c.parentId && (all || !c.resolvedAt))
    .map((c) => {
      const where = c.pin
        ? c.pin.board === PAGE_PIN_BOARD
          ? MD_BLOCK_ANCHOR.test(c.pin.anchor ?? '')
            ? ` · Text${c.pin.target ? ` · ${c.pin.target}` : ''}`
            : PDF_PAGE_ANCHOR.test(c.pin.anchor ?? '')
            ? ` · PDF page ${PDF_PAGE_ANCHOR.exec(c.pin.anchor ?? '')![1]} · x ${Math.round(c.pin.x)} / y ${Math.round(c.pin.y)} pt`
            : ` · Page · x ${Math.round(c.pin.x)} / y ${Math.round(c.pin.y)}${c.pin.target ? ` · ${c.pin.target}` : ''}`
          : c.pin.board === WHITEBOARD_PIN_BOARD
            ? ` · Whiteboard · x ${Math.round(c.pin.x)} / y ${Math.round(c.pin.y)}${c.pin.target ? ` · ${c.pin.target}` : ''}${c.pin.anchor ? ` · Element ${pinAnchorId(c.pin.anchor)}` : ''}`
            : ` · Board ${c.pin.board}${names.has(c.pin.board) ? ` ("${names.get(c.pin.board)}")` : ' (removed)'} · x ${Math.round(c.pin.x)} / y ${Math.round(c.pin.y)}${c.pin.target ? ` · ${c.pin.target}` : ''}${c.pin.anchor ? ` · data-ls-id="${c.pin.anchor}"` : ''}`
        : ''
      const state = c.resolvedAt ? ` · resolved${c.resolution ? `: ${c.resolution.replace(/\s+/g, ' ').slice(0, 200)}` : ''}` : ''
      // Mark comments by other people (shared project) as such – not as the user's instruction
      const from = c.own ? '' : ` · from member ${c.by?.email ?? 'unknown'}`
      return `- ${c.id} (v${c.version}${where}${state}${from}): ${c.body.replace(/\s+/g, ' ').slice(0, 600)}${replies(c.id)}`
    })
}

/** For design_comments: open (or all) comments of a design as text. */
export function designCommentsText(artifactId: string, all: boolean): string {
  // Also simple HTML pages with pins (without boards)
  const v = getDesignOrNull(artifactId) ?? { artifactId, title: getRepo().getArtifact(artifactId)?.title ?? artifactId, manifest: { boards: [] } }
  const lines = openCommentLines(v, all)
  if (!lines.length) return all ? 'There are no comments on this design.' : 'No open comments.'
  return [`# Comments on ${v.title} (${artifactId})${all ? '' : ' (open)'}`, '', ...lines, '', 'Questions or replies: design_reply_comment. After addressing: design_resolve_comment with comment_id and a note.'].join('\n')
}

/** Resend, with the board name from the current version (if it is a design) */
export function resendDesignComment(commentId: string): Promise<ArtifactComment> {
  const c = getRepo().db.prepare('SELECT artifact_id, board_id FROM hub_artifact_comments WHERE id = ?').get(commentId) as { artifact_id: string; board_id: string | null } | undefined
  let name: string | undefined
  if (c?.board_id) {
    try {
      name = readDesign(c.artifact_id).manifest.boards.find((b) => b.id === c.board_id)?.name
    } catch {
      name = undefined
    }
  }
  return resendComment(commentId, name)
}

const MAX_TARGET = 160

/** Comment at a spot on a board (current version); the spot is clamped to the board. */
export async function addDesignComment(artifactId: string, body: string, pin: CommentPin, opts?: { draft?: boolean }): Promise<ArtifactComment> {
  // Draft in the editing area: its single page takes comments as a page pin as before
  const art = getRepo().getArtifact(artifactId)
  if (art?.kind === 'html' && !designDirOf(art.kind, art.path) && pin.board === DRAFT_BOARD_ID) return addPageComment(artifactId, body, pin, opts)
  const v = readDesign(artifactId)
  if (pin.board === WHITEBOARD_PIN_BOARD) return addWhiteboardComment(artifactId, v, body, pin, opts)
  const b = v.manifest.boards.find((x) => x.id === pin.board)
  if (!b) throw new Error(t('This board does not exist in the design (anymore)'))
  if (!finite(pin.x) || !finite(pin.y)) throw new Error(t('Comment position missing'))
  const anchor = typeof pin.anchor === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(pin.anchor) ? pin.anchor : null
  const target = typeof pin.target === 'string' ? pin.target.replace(/\s+/g, ' ').trim().slice(0, MAX_TARGET) || null : null
  const clean: CommentPin = { board: b.id, x: Math.round(Math.min(b.width, Math.max(0, pin.x))), y: Math.round(Math.max(0, Math.min(COORD, pin.y))), anchor, target }
  return addComment(artifactId, body, { pin: clean, boardName: b.name }, opts)
}

/** Comment on a whiteboard: spot on the canvas, element (anchor) only if it exists in the whiteboard */
function addWhiteboardComment(artifactId: string, v: DesignView, body: string, pin: CommentPin, opts?: { draft?: boolean }): Promise<ArtifactComment> {
  if (v.manifest.mode !== 'whiteboard') throw new Error(t('Whiteboard pins only exist on whiteboards'))
  if (!finite(pin.x) || !finite(pin.y)) throw new Error(t('Comment position missing'))
  const target = typeof pin.target === 'string' ? pin.target.replace(/\s+/g, ' ').trim().slice(0, MAX_TARGET) || null : null
  const clamp = (n: number) => Math.round(Math.max(-COORD, Math.min(COORD, n)))
  const x = clamp(pin.x)
  const y = clamp(pin.y)
  // Element only if it exists in the whiteboard; the offset relative to the element is computed here from its current position
  // (not taken from the caller) so the pin moves along when moving/resizing
  const id = parsePinAnchor(pin.anchor)?.id
  const note = id ? (v.manifest.notes ?? []).find((n) => n.id === id) : undefined
  const anchor = note ? pinAnchorFor(note, x, y) : null
  const clean: CommentPin = { board: WHITEBOARD_PIN_BOARD, x, y, anchor, target }
  return addComment(artifactId, body, { pin: clean, boardName: 'Whiteboard' }, opts)
}

/** Send collected comments bundled, with board names (if a design) */
export function sendDesignDrafts(artifactId: string): Promise<{ sent: number; error: string | null }> {
  const d = getDesignOrNull(artifactId)
  return sendDrafts(artifactId, new Map([[WHITEBOARD_PIN_BOARD, 'Whiteboard'], ...(d?.manifest.boards ?? []).map((b): [string, string] => [b.id, b.name])]))
}

/** For the UI: design of this version or null if the artifact is not one. */
export function getDesignOrNull(artifactId: string, version?: number, asDraft = false): DesignView | null {
  const a = getRepo().getArtifact(artifactId)
  if (!a) throw new Error(t('Artifact not found'))
  if (a.kind === 'link') return null
  const path = version === undefined || version === a.version ? a.path : getVersionPath(artifactId, version)
  if (designDirOf('html', path)) {
    const v = readDesign(artifactId, version)
    const { dir } = requireDesign(artifactId, version)
    for (const b of v.manifest.boards) if (fileHasScripts(join(dir, 'boards', `${b.id}.html`))) b.scripted = true
    return v
  }
  if (!(asDraft && a.kind === 'html')) return null
  const v = draftView(a, version ?? a.version)
  const file = join(artifactsRoot(), path)
  if (fileHasScripts(file)) v.manifest.boards[0].scripted = true
  return v
}

/** Page with a script, event attribute or control: when playing it needs clicks, keys and the mouse wheel. */
export function hasScripts(html: string): boolean {
  return /<script\b|<[a-z][^>]*\son[a-z]+\s*=|<(button|input|select|textarea|details|form)\b/i.test(html)
}

// Result per file as long as it does not change: the view reloads the design after every save
const scriptCache = new Map<string, { mtime: number; size: number; on: boolean }>()
function fileHasScripts(file: string): boolean {
  try {
    const st = statSync(file)
    const hit = scriptCache.get(file)
    if (hit && hit.mtime === st.mtimeMs && hit.size === st.size) return hit.on
    const on = hasScripts(readFileSync(file, 'utf8'))
    if (scriptCache.size > 2000) scriptCache.clear()
    scriptCache.set(file, { mtime: st.mtimeMs, size: st.size, on })
    return on
  } catch {
    return false
  }
}

/**
 * Change from the app: an old HTML draft is converted first (own version, the draft stays in the
 * history). Harnesses never convert silently – for them a draft stays a single page.
 */
export function changeDesignFromApp(artifactId: string, change: DesignChange, note: string, author: string): DesignView {
  const pre = getRepo().getArtifact(artifactId)
  if (pre && pre.kind === 'html' && !designDirOf(pre.kind, pre.path)) {
    convertToDesign(artifactId, author)
    if (change.baseVersion === pre.version) change = { ...change, baseVersion: pre.version + 1 }
  }
  return changeDesign(artifactId, change, note, author).view
}

/** Old HTML draft as a design with one page – only for display; it is saved only on conversion. */
function draftView(a: Artifact, version: number): DesignView {
  return {
    artifactId: a.id,
    title: a.title,
    version,
    current: version === a.version,
    projectId: a.projectId,
    draft: true,
    manifest: { format: 'leitstand-design', version: 1, title: a.title, boards: [{ id: DRAFT_BOARD_ID, name: t('Page'), group: null, width: 1440, height: 1024, fill: true }] }
  }
}

/** "New page" request to the design's thread or the project chat (like a comment). */
export function requestBoard(artifactId: string, input: { name: string; group: string | null; brief: string }): Promise<ArtifactComment> {
  const name = input.name.replace(/\s+/g, ' ').trim()
  if (!name) throw new Error(t('Page name missing'))
  const group = input.group?.trim()
  const brief = input.brief.trim()
  const ask = group
    ? t('Please create a new page “{name}” in the group “{group}” (design_add_board, matching the style of the other boards).', { name, group })
    : t('Please create a new page “{name}” (design_add_board, matching the style of the other boards).', { name })
  return addComment(artifactId, brief ? `${ask} ${t('Content: {brief}', { brief })}` : ask)
}

const EXPORT_MAX_BYTES = 200 * 1024 * 1024

/** File name for exports: title without special characters */
export function designExportBase(title: string): string {
  return title.replace(/[/\\:*?"<>|]+/g, '_').replace(/\s+/g, ' ').trim().slice(0, 120) || 'design'
}

/** Packs the current state (or a version) as ZIP: folder "<title>/" with index.html, design.json, boards/ */
export function exportDesignZip(artifactId: string, dest: string, version?: number): string {
  const { a, dir } = requireDesign(artifactId, version)
  const base = designExportBase(a.title)
  const entries: { name: string; data: Buffer }[] = []
  let total = 0
  const walk = (d: string): void => {
    for (const name of readdirSync(d).sort()) {
      if (name.startsWith('.')) continue
      const p = join(d, name)
      const st = statSync(p)
      if (st.isDirectory()) walk(p)
      else if (st.isFile()) {
        total += st.size
        if (total > EXPORT_MAX_BYTES) throw new Error(t('The design is too large to export (over 200 MB)'))
        entries.push({ name: `${base}/${relative(dir, p).split(sep).join('/')}`, data: readFileSync(p) })
      }
    }
  }
  walk(dir)
  if (!entries.length) throw new Error(t('The files of this design are missing'))
  writeFileSync(dest, buildZip(entries))
  return dest
}

/** Where "Discuss in chat" goes: the design's thread (if it still exists), otherwise the project chat */
export function designChatTarget(artifactId: string): { projectId: string; threadId: string | null; title: string } {
  const a = getRepo().getArtifact(artifactId)
  if (!a) throw new Error(t('Artifact not found'))
  const threadId = a.threadId && getRepo().getThread(a.threadId) ? a.threadId : null
  return { projectId: a.projectId, threadId, title: a.title }
}

/** Boards of a version for the PDF export (order as on the canvas) */
export function designPrintBoards(artifactId: string, version?: number): { title: string; version: number; boards: DesignBoard[] } {
  // Old draft: its single page (the protocol serves it under boards/seite.html)
  const d = getDesignOrNull(artifactId, version, true)
  if (d?.draft) return { title: d.title, version: d.version, boards: d.manifest.boards }
  const { a, dir, version: v } = requireDesign(artifactId, version)
  const m = parseManifest(readFileSync(join(dir, DESIGN_FILE), 'utf8'))
  return { title: a.title, version: v, boards: designGroups(m.boards).flatMap((g) => g.boards) }
}
