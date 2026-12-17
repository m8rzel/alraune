// Designs: Artefakte mit mehreren Seiten (Boards) – wie Startseite, Login, Unterseiten eines App-Designs.
// Ablage je Version: <dataDir>/artifacts/<projekt>/<artefakt>/v<n>/ mit design.json (Manifest), boards/<id>.html
// und index.html (Übersicht aller Boards). Jede Änderung ist eine neue Version; Harnesses arbeiten über die design_*-Werkzeuge.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DESIGN_BOARD_ID_RE, designGroups, type ArtifactComment, type DesignBoard, type DesignBoardInput, type DesignChange, type DesignManifest, type DesignView } from '@shared/api/hub'
import type { Artifact } from '@shared/types'
import { getCtx, getRepo } from '../context'
import { renameArtifact } from './library-browse'
import { addComment, addVersionRow, DESIGN_FILE, designDirOf, ensureVersions, getVersionPath, notifyArtifact } from './library'

const MAX_BOARD_BYTES = 2 * 1024 * 1024
const MAX_BOARDS = 60
const DEFAULT_SIZE = { width: 1440, height: 1024 }

const artifactsRoot = () => join(getCtx().dataDir, 'artifacts')

type BoardInput = DesignBoardInput

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

const cleanName = (s: string, what: string): string => {
  const t = s.replace(/\s+/g, ' ').trim()
  if (!t) throw new Error(`${what} fehlt`)
  if (t.length > 120) throw new Error(`${what} ist länger als 120 Zeichen`)
  return t
}
const cleanGroup = (g: string | null | undefined): string | null => (g && g.trim() ? cleanName(g, 'Gruppe') : null)
const cleanSize = (n: number | undefined, fallback: number): number => {
  if (n === undefined) return fallback
  if (!Number.isFinite(n) || n < 120 || n > 8000) throw new Error('Breite und Höhe müssen zwischen 120 und 8000 px liegen')
  return Math.round(n)
}
const checkHtml = (html: string): string => {
  if (typeof html !== 'string' || !html.trim()) throw new Error('HTML des Boards fehlt')
  if (Buffer.byteLength(html) > MAX_BOARD_BYTES) throw new Error('Ein Board darf höchstens 2 MB HTML haben')
  return html
}

/** Kurze, lesbare und eindeutige Board-ID aus dem Namen. */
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
    throw new Error('design.json ist kein gültiges JSON')
  }
  if (j?.format !== 'leitstand-design' || !Array.isArray(j.boards)) throw new Error('design.json hat kein gültiges Format')
  const seen = new Set<string>()
  const boards: DesignBoard[] = []
  for (const b of j.boards) {
    if (typeof b?.id !== 'string' || !DESIGN_BOARD_ID_RE.test(b.id) || seen.has(b.id)) throw new Error('design.json: ungültige oder doppelte Board-ID')
    seen.add(b.id)
    boards.push({
      id: b.id,
      name: typeof b.name === 'string' && b.name.trim() ? b.name : b.id,
      group: typeof b.group === 'string' && b.group.trim() ? b.group : null,
      width: Number.isFinite(b.width) ? b.width : DEFAULT_SIZE.width,
      height: Number.isFinite(b.height) ? b.height : DEFAULT_SIZE.height
    })
  }
  return { format: 'leitstand-design', version: 1, title: typeof j.title === 'string' ? j.title : '', boards }
}

/** Übersicht: alle Boards nach Gruppen, verkleinert nebeneinander (für Bibliothek, Karten und ältere Ansichten). */
export function overviewHtml(m: DesignManifest): string {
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
<style>body{margin:0;padding:28px;font:14px/1.5 -apple-system,system-ui,sans-serif;background:#f4f3ef;color:#1f1e1d}
h1{font-size:20px;margin:0 0 18px}h2{font-size:13px;font-weight:600;color:#6b6a66;margin:22px 0 10px;text-transform:uppercase;letter-spacing:.04em}
.row{display:flex;flex-wrap:wrap;gap:22px}figure{margin:0}.frame{overflow:hidden;border-radius:8px;background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.1)}
iframe{border:0;transform-origin:0 0;pointer-events:none;display:block}figcaption{font-size:12.5px;margin-top:6px;color:#3d3c39}</style></head>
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
    const name = cleanName(b.name, 'Name des Boards')
    const id = boardIdFor(name, taken)
    taken.add(id)
    boards.push({ id, name, group: cleanGroup(b.group), width: cleanSize(b.width, DEFAULT_SIZE.width), height: cleanSize(b.height, DEFAULT_SIZE.height) })
    html.set(id, checkHtml(b.html))
  }
  return { boards, html }
}


function requireDesign(artifactId: string, version?: number): { a: Artifact; dir: string; version: number } {
  const a = getRepo().getArtifact(artifactId)
  if (!a) throw new Error('Artefakt nicht gefunden')
  const v = version ?? a.version
  const path = v === a.version ? a.path : getVersionPath(artifactId, v)
  const dir = designDirOf('html', path)
  if (!dir) throw new Error(`„${a.title}“ ist kein Design (mehrseitig) – für einzelne Seiten artifact_read/artifact_update`)
  return { a, dir, version: v }
}

export function readDesign(artifactId: string, version?: number): DesignView {
  const { a, dir, version: v } = requireDesign(artifactId, version)
  const manifest = parseManifest(readFileSync(join(dir, DESIGN_FILE), 'utf8'))
  return { artifactId: a.id, title: a.title, version: v, current: v === a.version, manifest }
}

export function readBoardHtml(artifactId: string, boardId: string, version?: number): string {
  const { dir } = requireDesign(artifactId, version)
  const m = parseManifest(readFileSync(join(dir, DESIGN_FILE), 'utf8'))
  if (!m.boards.some((b) => b.id === boardId)) throw new Error(`Board „${boardId}“ gibt es nicht (vorhanden: ${m.boards.map((b) => b.id).join(', ')})`)
  return readFileSync(join(dir, 'boards', `${boardId}.html`), 'utf8')
}

/** Erstes Anlegen: Manifest und Boards in den Ordner eines frisch veröffentlichten Artefakts schreiben. */
export function designFilesFor(title: string, inputs: BoardInput[]): { manifest: DesignManifest; html: Map<string, string>; overview: string } {
  if (!inputs.length) throw new Error('Mindestens ein Board angeben')
  if (inputs.length > MAX_BOARDS) throw new Error(`Höchstens ${MAX_BOARDS} Boards`)
  const { boards, html } = buildBoards(inputs)
  const manifest: DesignManifest = { format: 'leitstand-design', version: 1, title: cleanName(title, 'Titel'), boards }
  return { manifest, html, overview: overviewHtml(manifest) }
}

export function writeDesignFiles(dir: string, manifest: DesignManifest, html: Map<string, string>): void {
  writeDesignDir(dir, manifest, html)
}

/** Wendet Änderungen auf den aktuellen Stand an und speichert sie als neue Version. */
export function changeDesign(artifactId: string, change: DesignChange, note?: string): { view: DesignView; added: string[] } {
  const { a, dir } = requireDesign(artifactId)
  ensureVersions(a)
  const m = parseManifest(readFileSync(join(dir, DESIGN_FILE), 'utf8'))
  const html = new Map<string, string>()
  for (const b of m.boards) html.set(b.id, readFileSync(join(dir, 'boards', `${b.id}.html`), 'utf8'))
  const byId = (id: string) => {
    const b = m.boards.find((x) => x.id === id)
    if (!b) throw new Error(`Board „${id}“ gibt es nicht (vorhanden: ${m.boards.map((x) => x.id).join(', ') || 'keine'})`)
    return b
  }
  const added: string[] = []
  const taken = new Set(m.boards.map((b) => b.id))

  for (const s of change.setHtml ?? []) html.set(byId(s.id).id, checkHtml(s.html))
  for (const u of change.update ?? []) {
    const b = byId(u.id)
    if (u.name !== undefined) b.name = cleanName(u.name, 'Name des Boards')
    if (u.group !== undefined) b.group = cleanGroup(u.group)
    if (u.width !== undefined) b.width = cleanSize(u.width, b.width)
    if (u.height !== undefined) b.height = cleanSize(u.height, b.height)
  }
  for (const d of change.duplicate ?? []) {
    const src = byId(d.id)
    const name = cleanName(d.name ?? `${src.name} Kopie`, 'Name des Boards')
    const id = boardIdFor(name, taken)
    taken.add(id)
    m.boards.splice(m.boards.indexOf(src) + 1, 0, { ...src, id, name })
    html.set(id, html.get(src.id)!)
    added.push(id)
  }
  for (const n of change.add ?? []) {
    const built = buildBoards([n], taken)
    const b = built.boards[0]
    const at = n.after ? m.boards.indexOf(byId(n.after)) + 1 : m.boards.length
    m.boards.splice(at, 0, b)
    html.set(b.id, built.html.get(b.id)!)
    added.push(b.id)
  }
  if (change.remove?.length) {
    for (const id of change.remove) byId(id)
    m.boards = m.boards.filter((b) => !change.remove!.includes(b.id))
    if (!m.boards.length) throw new Error('Ein Design braucht mindestens ein Board')
  }
  if (change.order?.length) {
    const first = change.order.map(byId)
    if (new Set(first).size !== first.length) throw new Error('Reihenfolge nennt ein Board doppelt')
    m.boards = [...first, ...m.boards.filter((b) => !first.includes(b))]
  }
  if (change.title !== undefined) m.title = cleanName(change.title, 'Titel')
  if (m.boards.length > MAX_BOARDS) throw new Error(`Höchstens ${MAX_BOARDS} Boards`)

  const next = a.version + 1
  const rel = join(a.projectId, a.id, `v${next}`)
  const target = join(artifactsRoot(), rel)
  // Erst vollständig daneben schreiben, dann umbenennen: kein halber Versionsordner nach einem Abbruch
  const staged = `${target}.neu-${process.pid}-${Date.now()}`
  try {
    writeDesignDir(staged, m, html)
    if (existsSync(target)) rmSync(target, { recursive: true, force: true }) // Rest eines abgebrochenen Laufs ohne DB-Zeile
    renameSync(staged, target)
  } catch (e) {
    rmSync(staged, { recursive: true, force: true })
    throw e
  }
  getRepo().db.transaction(() => {
    addVersionRow(a.id, next, 'html', join(rel, 'index.html'), note?.trim() || null)
    getRepo().addEvent('artifact.version', { artifactId: a.id, version: next }, a.projectId, a.threadId)
  })()
  if (change.title !== undefined && m.title !== a.title) renameArtifact(a.id, m.title)
  notifyArtifact(a)
  return { view: readDesign(a.id), added }
}

/** Kurzbeschreibung für Harnesses (design_read ohne Board). */
export function designSummaryText(v: DesignView): string {
  const lines = [`# ${v.title} (${v.artifactId}) – Design, Version ${v.version}${v.current ? '' : ' (nicht die aktuelle)'}`, '', 'Boards (id · Name · Gruppe · Größe):']
  for (const b of v.manifest.boards) lines.push(`- ${b.id} · ${b.name} · ${b.group ?? '–'} · ${b.width}×${b.height}`)
  lines.push('', 'Inhalt eines Boards: design_read mit board_id. Ändern: design_set_board, design_add_board, design_update.')
  return lines.join('\n')
}

/** Für die Oberfläche: Design dieser Version oder null, wenn das Artefakt keins ist. */
export function getDesignOrNull(artifactId: string, version?: number): DesignView | null {
  const a = getRepo().getArtifact(artifactId)
  if (!a) throw new Error('Artefakt nicht gefunden')
  if (a.kind === 'link') return null
  const path = version === undefined || version === a.version ? a.path : getVersionPath(artifactId, version)
  return designDirOf('html', path) ? readDesign(artifactId, version) : null
}

/** Auftrag „neue Seite“ an den Thread des Designs bzw. den Projekt-Chat (wie ein Kommentar). */
export function requestBoard(artifactId: string, input: { name: string; group: string | null; brief: string }): Promise<ArtifactComment> {
  const name = input.name.replace(/\s+/g, ' ').trim()
  if (!name) throw new Error('Name der Seite fehlt')
  const where = input.group?.trim() ? ` in der Gruppe „${input.group.trim()}“` : ''
  const brief = input.brief.trim()
  return addComment(artifactId, `Bitte eine neue Seite „${name}“${where} anlegen (design_add_board, passend zum Stil der übrigen Boards).${brief ? ` Inhalt: ${brief}` : ''}`)
}
