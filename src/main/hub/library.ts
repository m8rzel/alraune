// Bibliothek / Artefakt-Hub: Import (Datei, HTML, Link), Quelle, Versionen, Kommentare → Thread oder Projekt-Chat.
// Ohne Electron testbar; Dateien liegen unter <dataDir>/artifacts/<projectId>/<artifactId>/v<n>/.
import { createHash } from 'node:crypto'
import { closeSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, join, sep } from 'node:path'
import type { ArtifactComment, CommentPin, ArtifactSource, ArtifactVersion, ArtifactVersionPreview, HubArtifact, WorkdirArtifactFile } from '@shared/api/hub'
import { ARTIFACT_SOURCE_LABELS, PAGE_PIN_BOARD, WHITEBOARD_PIN_BOARD } from '@shared/api/hub'
import { pinAnchorId } from '@shared/whiteboard'
import { HARNESS_LABELS, type Artifact } from '@shared/types'
import { emitUi } from '../bus'
import { getCtx, getRepo } from '../context'
import { newId, nowIso } from '../db/db'
import { assertArtifactWritable, assertCanComment, commentAuthority, ownComment } from '../sync/artifact-guard'
import { deleteCommentLocal } from '../sync/comments'
import { getDispatcher } from './dispatch'
import { PRODUCT_NAME } from '@shared/brand'
import { RUNTIME_MANIFEST_FILE } from '@shared/api/runtime'
import { markdownPage } from './markdown-page'
import { piecesShownIn } from '../sync/pieces'

type Row = Record<string, any>
const MAX_FILE_BYTES = 50 * 1024 * 1024
const db = () => getRepo().db
const artifactsRoot = () => join(getCtx().dataDir, 'artifacts')

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg'])
const TEXT_EXT = new Set(['.txt', '.json', '.csv', '.md', '.markdown', '.yaml', '.yml', '.xml', '.log', '.ts', '.js', '.css'])
const IMAGE_MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml' }

export function kindForFile(file: string): Artifact['kind'] {
  const ext = extname(file).toLowerCase()
  if (ext === '.html' || ext === '.htm') return 'html'
  if (ext === '.md' || ext === '.markdown') return 'markdown'
  if (IMAGE_EXT.has(ext)) return 'image'
  return 'file'
}

export function isValidSource(s: unknown): s is ArtifactSource {
  return typeof s === 'string' && s in ARTIFACT_SOURCE_LABELS
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function textPage(title: string, text: string): string {
  return `<!DOCTYPE html>
<html lang="de"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>body{font:15px/1.6 -apple-system,system-ui,sans-serif;max-width:760px;margin:40px auto;padding:0 20px;color:#1f1f1f}
pre{white-space:pre-wrap;word-wrap:break-word;font:inherit}</style></head>
<body><pre>${escapeHtml(text)}</pre></body></html>
`
}

/** Sicherer Dateiname ohne Pfadanteile. */
function safeName(file: string): string {
  const b = basename(file).replace(/[^\w.\- ]+/g, '_').trim()
  return b && b !== '.' && b !== '..' ? b : 'datei'
}

// ---------- Lesen ----------

function sourceFor(a: Artifact): { source: ArtifactSource; originUrl: string | null } {
  const m = db().prepare('SELECT source, origin_url FROM hub_artifact_meta WHERE artifact_id = ?').get(a.id) as Row | undefined
  if (m && isValidSource(m.source)) return { source: m.source, originUrl: m.origin_url ?? null }
  return { source: a.threadId ? 'thread' : 'coordinator', originUrl: null }
}

/** Designs (mehrseitig, siehe design.ts) erkennt man am Manifest neben der Übersichtsseite. */
export const DESIGN_FILE = 'design.json'
export function designDirOf(kind: Artifact['kind'], path: string): string | null {
  if (kind !== 'html') return null
  const dir = join(artifactsRoot(), dirname(path))
  return existsSync(join(dir, DESIGN_FILE)) ? dir : null
}

function toHub(a: Artifact): HubArtifact {
  // Nur offene Kommentare zählen (wie bei Docs)
  const c = db().prepare('SELECT COUNT(*) AS n FROM hub_artifact_comments WHERE artifact_id = ? AND resolved_at IS NULL AND parent_id IS NULL AND draft = 0').get(a.id) as Row
  return { ...a, ...sourceFor(a), commentCount: c.n as number, isDesign: designDirOf(a.kind, a.path) !== null }
}

function requireArtifact(id: string): Artifact {
  const a = getRepo().getArtifact(id)
  if (!a) throw new Error('Artefakt nicht gefunden')
  return a
}

export function getHubArtifact(id: string): HubArtifact {
  return toHub(requireArtifact(id))
}

/** Alle Artefakte eines Projekts oder aller (nicht archivierten) Projekte, neueste zuerst. */
export function listHubArtifacts(projectId: string | null): HubArtifact[] {
  const repo = getRepo()
  const projects = projectId ? [projectId] : repo.listProjects(false).map((p) => p.id)
  // Für ein Projekt dazu die einzeln geteilten Artefakte, die von dort kamen (sync/pieces.ts)
  const loose = projectId ? piecesShownIn(repo, projectId, 'artifact').flatMap((x) => repo.listArtifacts(x.hull).filter((a) => a.id === x.itemId)) : []
  return projects
    .flatMap((p) => repo.listArtifacts(p))
    .concat(loose)
    .map(toHub)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

// ---------- Versionen ----------

/** Legt für Artefakte ohne Versionsliste (z. B. per MCP veröffentlicht) den aktuellen Stand als Version an. */
export function ensureVersions(a: Artifact): void {
  const n = db().prepare('SELECT COUNT(*) AS n FROM hub_artifact_versions WHERE artifact_id = ?').get(a.id) as Row
  if ((n.n as number) > 0) return
  db()
    .prepare('INSERT INTO hub_artifact_versions (id, artifact_id, version, kind, path, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(newId('arv'), a.id, a.version, a.kind, a.path, null, a.createdAt)
}

const RESTORED_RE = /^Wiederhergestellt aus Version (\d+)$/

const mapVersion = (r: Row): ArtifactVersion => {
  const from = RESTORED_RE.exec(r.note ?? '')
  return {
    id: r.id,
    artifactId: r.artifact_id,
    version: r.version,
    kind: r.kind,
    path: r.path,
    note: r.note ?? null,
    createdAt: r.created_at,
    author: r.author ?? null,
    summary: from ? `Wiederhergestellt aus Version ${from[1]}` : (r.note ?? null),
    restoredFrom: from ? Number(from[1]) : null
  }
}

export function listVersions(artifactId: string): ArtifactVersion[] {
  ensureVersions(requireArtifact(artifactId))
  return (db().prepare('SELECT * FROM hub_artifact_versions WHERE artifact_id = ? ORDER BY version DESC').all(artifactId) as Row[]).map(mapVersion)
}

/** Pfad der Hauptdatei einer Version (relativ zum Artefakt-Ordner). */
export function getVersionPath(artifactId: string, version: number): string {
  return getVersion(artifactId, version).path
}

function getVersion(artifactId: string, version: number): ArtifactVersion {
  ensureVersions(requireArtifact(artifactId))
  const r = db().prepare('SELECT * FROM hub_artifact_versions WHERE artifact_id = ? AND version = ?').get(artifactId, version) as Row | undefined
  if (!r) throw new Error(`Version ${version} gibt es nicht`)
  return mapVersion(r)
}

/** Schreibt eine Datei als Version n ins Artefakt-Verzeichnis. Liefert den relativen Pfad der Hauptdatei und die Art. */
function storeFile(projectId: string, artifactId: string, version: number, srcFile: string, title: string): { path: string; kind: Artifact['kind'] } {
  if (!existsSync(srcFile) || !statSync(srcFile).isFile()) throw new Error('Datei nicht gefunden')
  if (statSync(srcFile).size > MAX_FILE_BYTES) throw new Error('Datei ist größer als 50 MB')
  const kind = kindForFile(srcFile)
  const rel = join(projectId, artifactId, `v${version}`)
  const dir = join(artifactsRoot(), rel)
  mkdirSync(dir, { recursive: true })
  const name = safeName(srcFile)
  copyFileSync(srcFile, join(dir, name))
  if (kind === 'markdown') {
    // Vorschau als gerenderte Seite, wie beim Veröffentlichen per MCP
    const html = name === 'index.html' ? 'vorschau.html' : 'index.html'
    writeFileSync(join(dir, html), markdownPage(title, readFileSync(srcFile, 'utf8')))
    return { path: join(rel, html), kind }
  }
  return { path: join(rel, name), kind }
}

export function addVersionRow(artifactId: string, version: number, kind: Artifact['kind'], path: string, note: string | null, author: string | null = null): void {
  db()
    .prepare('INSERT INTO hub_artifact_versions (id, artifact_id, version, kind, path, note, author, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(newId('arv'), artifactId, version, kind, path, note, author, nowIso())
  db().prepare('UPDATE artifacts SET version = ?, path = ?, kind = ? WHERE id = ?').run(version, path, kind, artifactId)
}

export function notifyArtifact(a: Artifact): void {
  // Die Bibliothek lädt bei message.created/kind=artifact nach; für Versionen genügt ein Projekt-Hinweis.
  emitUi({ type: 'project.updated', projectId: a.projectId })
}

export function uploadVersion(artifactId: string, filePath: string, note?: string, author: string | null = null, sidecars: Record<string, string> = {}): HubArtifact {
  const a = requireArtifact(artifactId)
  assertArtifactWritable(a.projectId, `design:${a.id}`)
  if (a.kind === 'link') throw new Error('Ein Link hat keine Dateiversionen – lege den neuen Link als eigenes Artefakt an.')
  // Eine einzelne Datei würde Manifest und Boards ersetzen
  if (designDirOf(a.kind, a.path)) throw new Error(`„${a.title}“ ist ein Design mit mehreren Boards – ändern mit design_set_board, design_add_board oder design_update`)
  ensureVersions(a)
  const next = a.version + 1
  const stored = storeFile(a.projectId, a.id, next, filePath, a.title)
  // Begleitdateien (z. B. alraune.json einer Live-Seite) liegen schon da, bevor die Version sichtbar wird
  for (const [name, text] of Object.entries(sidecars)) {
    if (!/^[\w.-]{1,64}$/.test(name) || name === basename(stored.path)) throw new Error(`Ungültiger Dateiname „${name}“`)
    writeFileSync(join(artifactsRoot(), dirname(stored.path), name), text)
  }
  addVersionRow(a.id, next, stored.kind, stored.path, note?.trim() || null, author)
  getRepo().addEvent('artifact.version', { artifactId: a.id, version: next }, a.projectId, a.threadId)
  notifyArtifact(a)
  return getHubArtifact(a.id)
}

/** Übernimmt die Darstellung (mode) des aktuellen Design-Manifests in ein wiederhergestelltes; Fehler ändern nichts. */
function keepViewMode(currentPath: string, targetManifest: string): void {
  try {
    const curDir = designDirOf('html', currentPath)
    if (!curDir) return
    const cur = JSON.parse(readFileSync(join(curDir, DESIGN_FILE), 'utf8')) as { mode?: string }
    const next = JSON.parse(readFileSync(targetManifest, 'utf8')) as { mode?: string }
    if (cur.mode === next.mode) return
    if (cur.mode) next.mode = cur.mode
    else delete next.mode
    writeFileSync(targetManifest, JSON.stringify(next, null, 2))
  } catch {
    /* altes Manifest unlesbar: Stand der Version bleibt */
  }
}

/** Wiederherstellen = alte Version als neue, oberste Version übernehmen (Verlauf bleibt linear). */
export function restoreVersion(artifactId: string, version: number, author: string | null = null): HubArtifact {
  const a = requireArtifact(artifactId)
  assertArtifactWritable(a.projectId, `design:${a.id}`)
  const old = getVersion(artifactId, version)
  if (version === a.version) return getHubArtifact(a.id)
  // Kein neuer Eintrag, wenn der aktuelle Stand schon genau dieser Inhalt ist (zweimal dieselbe Quelle, inhaltsgleich)
  if (sameVersionContent(getVersion(artifactId, a.version), old)) return getHubArtifact(a.id)
  const next = a.version + 1
  let path = old.path
  if (old.kind !== 'link') {
    const src = join(artifactsRoot(), old.path)
    if (!existsSync(src)) throw new Error('Die Dateien dieser Version fehlen')
    const rel = join(a.projectId, a.id, `v${next}`)
    const dir = join(artifactsRoot(), rel)
    mkdirSync(dir, { recursive: true })
    copyFileSync(src, join(dir, basename(src)))
    // Live-Seite: ihr Manifest kommt mit (neue Version, gleiche Prüfsumme – die Zustimmung gilt weiter)
    const live = join(dirname(src), RUNTIME_MANIFEST_FILE)
    if (/^v\d+$/.test(basename(dirname(src))) && existsSync(live)) copyFileSync(live, join(dir, RUNTIME_MANIFEST_FILE))
    // Design: ganzer Ordner (Manifest und Boards)
    if (designDirOf(old.kind, old.path)) {
      cpSync(dirname(src), dir, { recursive: true })
      // Darstellung (Leinwand/Folien) ist eine Ansichts-Einstellung: die aktuelle bleibt, auch beim Zurückgehen
      keepViewMode(a.path, join(dir, DESIGN_FILE))
    }
    // Markdown-Quelle liegt neben der Vorschau
    if (old.kind === 'markdown') {
      for (const f of readdirSync(dirname(src))) {
        const side = join(dirname(src), f)
        if (/\.(md|markdown)$/i.test(f) && statSync(side).isFile()) copyFileSync(side, join(dir, f))
      }
    }
    path = join(rel, basename(src))
  }
  addVersionRow(a.id, next, old.kind, path, `Wiederhergestellt aus Version ${version}`, author)
  getRepo().addEvent('artifact.restored', { artifactId: a.id, from: version, version: next }, a.projectId, a.threadId)
  notifyArtifact(a)
  return getHubArtifact(a.id)
}

/** Fingerabdruck einer Version: alle Dateien ihres Ordners (Design: Manifest und Boards) bzw. die URL. */
function versionFingerprint(v: ArtifactVersion): string {
  if (v.kind === 'link') return `link:${v.path}`
  const main = join(artifactsRoot(), v.path)
  if (!existsSync(main)) return `fehlt:${v.path}`
  const h = createHash('sha256')
  // Nur Versionsordner (…/vN/) ganz vergleichen; ältere Ablagen ohne eigenen Ordner nur über die Hauptdatei
  if (!/^v\d+$/.test(basename(dirname(main)))) return h.update(readFileSync(main)).digest('hex')
  const dir = dirname(main)
  const walk = (d: string, rel: string): void => {
    for (const f of readdirSync(d).sort()) {
      const abs = join(d, f)
      const st = statSync(abs)
      if (st.isDirectory()) walk(abs, `${rel}${f}/`)
      else if (st.isFile()) h.update(`${rel}${f}\0`).update(readFileSync(abs)).update('\0')
    }
  }
  walk(dir, '')
  return h.digest('hex')
}

function sameVersionContent(a: ArtifactVersion, b: ArtifactVersion): boolean {
  if (a.kind !== b.kind) return false
  try {
    return versionFingerprint(a) === versionFingerprint(b)
  } catch {
    return false
  }
}

const CSV_PREVIEW_BYTES = 4 * 1024 * 1024

/** Anfang einer CSV für die Tabellen-Vorschau; bei großen Dateien bis zur letzten vollständigen Zeile. */
function readCsvHead(file: string): { csv: string; csvTruncated: boolean } {
  const size = statSync(file).size
  if (size <= CSV_PREVIEW_BYTES) return { csv: readFileSync(file, 'utf8'), csvTruncated: false }
  const buf = Buffer.alloc(CSV_PREVIEW_BYTES)
  const fd = openSync(file, 'r')
  try {
    readSync(fd, buf, 0, CSV_PREVIEW_BYTES, 0)
  } finally {
    closeSync(fd)
  }
  const text = buf.toString('utf8')
  const cut = text.lastIndexOf('\n')
  return { csv: cut > 0 ? text.slice(0, cut) : text, csvTruncated: true }
}

const PDF_MAX_BYTES = 64 * 1024 * 1024

/** Bytes eines PDF-Artefakts (aktuelle oder bestimmte Version) für die Ansicht mit Kommentar-Pins. */
export function pdfData(artifactId: string, version?: number): Uint8Array {
  const v = getVersion(artifactId, version ?? requireArtifact(artifactId).version)
  const file = join(artifactsRoot(), v.path)
  if (!file.startsWith(artifactsRoot()) || extname(file).toLowerCase() !== '.pdf') throw new Error('Kein PDF')
  if (!existsSync(file)) throw new Error('Die Dateien dieser Version fehlen')
  if (statSync(file).size > PDF_MAX_BYTES) throw new Error('PDF ist zu groß für die Kommentar-Ansicht (höchstens 64 MB)')
  return new Uint8Array(readFileSync(file))
}

/** Seiten-Pin eines PDFs: Seite steht im Anker („page:3“), x/y sind PDF-Punkte von oben links. */
export const PDF_PAGE_ANCHOR = /^page:([1-9]\d{0,4})$/
/** Stelle im Markdown: Index des Blocks (Überschrift, Absatz, Listenpunkt …), y gilt ab dessen Oberkante. */
export const MD_BLOCK_ANCHOR = /^block:(\d{1,5})$/

export function versionPreview(artifactId: string, version: number): ArtifactVersionPreview {
  const v = getVersion(artifactId, version)
  if (v.kind === 'link') return { kind: 'link', url: v.path }
  const file = join(artifactsRoot(), v.path)
  if (!file.startsWith(artifactsRoot())) throw new Error('Ungültiger Pfad')
  if (!existsSync(file)) throw new Error('Die Dateien dieser Version fehlen')
  const ext = extname(file).toLowerCase()
  if (designDirOf(v.kind, v.path)) return { kind: 'html', designUrl: `leitstand-artifact://${artifactId}/@v${version}/` }
  if (v.kind === 'markdown') {
    // Quelltext liegt neben der erzeugten Vorschauseite (siehe Ablage oben)
    const md = readdirSync(dirname(file)).find((f) => /\.(md|markdown)$/i.test(f))
    const src = md ? join(dirname(file), md) : null
    return { kind: v.kind, html: readFileSync(file, 'utf8'), ...(src && statSync(src).size < 2 * 1024 * 1024 ? { markdown: readFileSync(src, 'utf8') } : {}) }
  }
  if (v.kind === 'html') return { kind: v.kind, html: readFileSync(file, 'utf8') }
  if (v.kind === 'image' && IMAGE_MIME[ext]) return { kind: 'image', dataUrl: `data:${IMAGE_MIME[ext]};base64,${readFileSync(file).toString('base64')}` }
  if (ext === '.csv' || ext === '.tsv') return { kind: v.kind, ...readCsvHead(file) }
  if (TEXT_EXT.has(ext) && statSync(file).size < 2 * 1024 * 1024) return { kind: v.kind, html: textPage(basename(file), readFileSync(file, 'utf8')) }
  return { kind: v.kind, fileName: basename(file) }
}

// ---------- Import ----------

function setMeta(artifactId: string, source: ArtifactSource, originUrl: string | null): void {
  db()
    .prepare('INSERT INTO hub_artifact_meta (artifact_id, source, origin_url) VALUES (?, ?, ?) ON CONFLICT(artifact_id) DO UPDATE SET source = excluded.source, origin_url = excluded.origin_url')
    .run(artifactId, source, originUrl)
}

function requireProject(projectId: string): void {
  if (!getRepo().getProject(projectId)) throw new Error('Projekt nicht gefunden')
}

export function importFile(input: { projectId: string; filePath: string; title?: string; source?: ArtifactSource }): HubArtifact {
  requireProject(input.projectId)
  const source = input.source && isValidSource(input.source) ? input.source : 'upload'
  if (source === 'thread' || source === 'coordinator') throw new Error('Diese Quelle ist für Importe nicht wählbar')
  const id = newId('art')
  const title = input.title?.trim() || basename(input.filePath).replace(/\.[^.]+$/, '') || 'Import'
  const stored = storeFile(input.projectId, id, 1, input.filePath, title)
  const repo = getRepo()
  const art = repo.addArtifact({ id, projectId: input.projectId, threadId: null, title, kind: stored.kind, path: stored.path, version: 1 })
  setMeta(id, source, null)
  ensureVersions(art)
  repo.addEvent('artifact.imported', { artifactId: id, title, source }, input.projectId)
  notifyArtifact(art)
  return getHubArtifact(id)
}

export function normalizeUrl(raw: string): string {
  let u: URL
  try {
    u = new URL(raw.trim())
  } catch {
    throw new Error('Das ist keine gültige Adresse')
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Nur http- und https-Links sind erlaubt')
  return u.toString()
}

export function importLink(input: { projectId: string; url: string; title?: string; source?: ArtifactSource }): HubArtifact {
  requireProject(input.projectId)
  const url = normalizeUrl(input.url)
  const source = input.source && isValidSource(input.source) ? input.source : 'link'
  if (source === 'thread' || source === 'coordinator') throw new Error('Diese Quelle ist für Importe nicht wählbar')
  const title = input.title?.trim() || new URL(url).hostname
  const repo = getRepo()
  const art = repo.addArtifact({ projectId: input.projectId, threadId: null, title, kind: 'link', path: url, version: 1 })
  setMeta(art.id, source, url)
  ensureVersions(art)
  repo.addEvent('artifact.imported', { artifactId: art.id, title, source }, input.projectId)
  notifyArtifact(art)
  return getHubArtifact(art.id)
}

export function setSource(artifactId: string, source: ArtifactSource): HubArtifact {
  const a = requireArtifact(artifactId)
  if (!isValidSource(source)) throw new Error('Unbekannte Quelle')
  const cur = sourceFor(a)
  // In Leitstand erzeugte Artefakte behalten ihre Herkunft
  if (cur.source === 'thread' || cur.source === 'coordinator') throw new Error('Die Quelle von Thread-Artefakten lässt sich nicht ändern')
  if (source === 'thread' || source === 'coordinator') throw new Error('Diese Quelle ist für Importe nicht wählbar')
  setMeta(a.id, source, cur.originUrl)
  return getHubArtifact(a.id)
}

// ---------- Kommentare ----------

const mapComment = (r: Row, who: { me: string | null; moderator: boolean } = { me: null, moderator: true }): ArtifactComment => ({
  id: r.id,
  artifactId: r.artifact_id,
  version: r.version,
  body: r.body,
  deliveredTo: r.delivered_to ?? null,
  threadId: r.thread_id ?? null,
  error: r.error ?? null,
  createdAt: r.created_at,
  pin: r.board_id ? { board: r.board_id, x: r.x ?? 0, y: r.y ?? 0, anchor: r.anchor ?? null, target: r.target ?? null } : null,
  resolvedAt: r.resolved_at ?? null,
  resolution: r.resolution ?? null,
  parentId: r.parent_id ?? null,
  author: r.author === 'harness' ? 'harness' : 'user',
  draft: !!r.draft,
  by: r.author_account ? { account: r.author_account, email: r.author_email ?? null } : null,
  own: ownComment(r.author_account, who.me),
  canDelete: ownComment(r.author_account, who.me) || who.moderator,
  editedAt: r.edited_at ?? null
})
const projectOfArtifact = (artifactId: string): string | null => (db().prepare('SELECT project_id FROM artifacts WHERE id = ?').get(artifactId) as Row | undefined)?.project_id ?? null
const getComment = (id: string): ArtifactComment => {
  const r = db().prepare('SELECT * FROM hub_artifact_comments WHERE id = ?').get(id) as Row | undefined
  if (!r) throw new Error('Diesen Kommentar gibt es nicht mehr')
  return mapComment(r, commentAuthority(projectOfArtifact(r.artifact_id)))
}

export function listComments(artifactId: string): ArtifactComment[] {
  const who = commentAuthority(projectOfArtifact(artifactId))
  return (db().prepare('SELECT * FROM hub_artifact_comments WHERE artifact_id = ? ORDER BY created_at ASC').all(artifactId) as Row[]).map((r) => mapComment(r, who))
}

/** Text, der an Thread bzw. Koordinator geht. */
export function artifactCommentText(
  a: Pick<Artifact, 'title' | 'version'> & { id?: string; kind?: Artifact['kind']; path?: string },
  body: string,
  version = a.version,
  pinned?: { id: string; pin: CommentPin; boardName: string }
): string {
  // Hinweis auf die harness-neutralen Werkzeuge, damit jede Harness dasselbe Artefakt fortschreibt statt neu anzulegen
  const design = a.id && 'path' in a && typeof a.path === 'string' && a.kind ? designDirOf(a.kind, a.path) !== null : false
  const how = design
    ? ` (Design mit mehreren Boards, id ${a.id}; mit design_read lesen, Boards mit design_set_board, design_add_board oder design_update ändern – nicht artifact_update)`
    : a.id && a.kind && a.kind !== 'link'
      ? ` (id ${a.id}; mit artifact_read lesen, Änderung mit artifact_update als neue Version speichern)`
      : ''
  if (pinned && pinned.pin.board === PAGE_PIN_BOARD) {
    const { pin } = pinned
    const page = PDF_PAGE_ANCHOR.exec(pin.anchor ?? '')
    const where = page
      ? `Seite ${page[1]} des PDFs, Stelle x ${Math.round(pin.x)} / y ${Math.round(pin.y)} pt von oben links`
      : a.kind === 'markdown'
        ? `Stelle im Text${pin.target ? ` bei ${pin.target}` : ''}`
        : `Stelle x ${Math.round(pin.x)} / y ${Math.round(pin.y)} px auf der Seite${pin.target ? `, am Element ${pin.target}` : ''}`
    return (
      `Kommentar ${pinned.id} zu Artefakt „${a.title}“ v${version}${how}, ${where}: ${body.trim()}\n` +
      `Wenn umgesetzt: design_resolve_comment (gilt auch für Seiten) mit artifact_id ${a.id}, comment_id ${pinned.id} und kurzer Notiz. Rückfragen am Pin: design_reply_comment.`
    )
  }
  if (pinned && pinned.pin.board === WHITEBOARD_PIN_BOARD) {
    const { pin } = pinned
    const el = pin.target ? `, am Element „${pin.target}“${pin.anchor ? ` (id ${pinAnchorId(pin.anchor)} in notes)` : ''}` : ''
    return (
      `Kommentar ${pinned.id} zu Whiteboard „${a.title}“ v${version}${how}${el}, Stelle x ${Math.round(pin.x)} / y ${Math.round(pin.y)} auf der Leinwand: ${body.trim()}\n` +
      `Wenn umgesetzt: design_resolve_comment mit artifact_id ${a.id}, comment_id ${pinned.id} und einer kurzen Notiz. Rückfragen am Pin: design_reply_comment.`
    )
  }
  if (pinned) {
    const { pin } = pinned
    const el = pin.target ? `, am Element ${pin.target}${pin.anchor ? ` (data-ls-id="${pin.anchor}", falls noch vorhanden)` : ''}` : ''
    return (
      `Kommentar ${pinned.id} zu Artefakt „${a.title}“ v${version}${how}, Board „${pinned.boardName}“ (board_id ${pin.board})${el}, ` +
      `Stelle x ${Math.round(pin.x)} / y ${Math.round(pin.y)} px im Board: ${body.trim()}\n` +
      `Wenn umgesetzt: design_resolve_comment mit artifact_id ${a.id}, comment_id ${pinned.id} und einer kurzen Notiz, was du geändert hast. Rückfragen am Pin: design_reply_comment.`
    )
  }
  return `Kommentar zu Artefakt „${a.title}“ v${version}${how}: ${body.trim()}`
}

/**
 * Kommentar speichern und weiterleiten: an den erzeugenden Thread, sonst in den Projekt-Chat.
 * Fehler beim Zustellen werden am Kommentar vermerkt, der Kommentar bleibt erhalten.
 */
export async function addComment(artifactId: string, body: string, pinned?: { pin: CommentPin; boardName: string }, opts?: { draft?: boolean }): Promise<ArtifactComment> {
  const a = requireArtifact(artifactId)
  assertCanComment(a.projectId, `design:${a.id}`)
  const text = body.trim()
  if (!text) throw new Error('Kommentar ist leer')
  if (text.length > 4000) throw new Error('Kommentar ist zu lang (höchstens 4000 Zeichen)')
  const thread = a.threadId ? getRepo().getThread(a.threadId) : null
  const id = newId('acm')
  const p = pinned?.pin
  db()
    .prepare(
      'INSERT INTO hub_artifact_comments (id, artifact_id, version, body, delivered_to, thread_id, error, created_at, board_id, anchor, target, x, y, draft) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )
    .run(id, a.id, a.version, text, null, thread?.id ?? null, null, nowIso(), p?.board ?? null, p?.anchor ?? null, p?.target ?? null, p?.x ?? null, p?.y ?? null, opts?.draft ? 1 : 0)
  if (opts?.draft) {
    notifyArtifact(a)
    return getComment(id)
  }
  return deliverComment(a, id, pinned?.boardName)
}

/** Kommentar an einer Stelle einer einfachen HTML-Seite (kein Design) */
export async function addPageComment(artifactId: string, body: string, pin: CommentPin, opts?: { draft?: boolean }): Promise<ArtifactComment> {
  const a = requireArtifact(artifactId)
  const pdf = a.kind === 'file' && extname(a.path).toLowerCase() === '.pdf'
  if (!((a.kind === 'html' && !designDirOf(a.kind, a.path)) || a.kind === 'markdown' || pdf)) throw new Error('Pins gibt es nur auf HTML-Seiten, Markdown, PDFs und Design-Boards')
  if (!Number.isFinite(pin.x) || !Number.isFinite(pin.y)) throw new Error('Stelle des Kommentars fehlt')
  const target = typeof pin.target === 'string' ? pin.target.replace(/\s+/g, ' ').trim().slice(0, 160) || null : null
  // PDF: die Seite steht im Anker; Markdown: der Block; HTML-Seiten haben keinen
  const anchor = typeof pin.anchor === 'string' && ((pdf && PDF_PAGE_ANCHOR.test(pin.anchor)) || (a.kind === 'markdown' && MD_BLOCK_ANCHOR.test(pin.anchor))) ? pin.anchor : null
  if (pdf && !anchor) throw new Error('Seite des Kommentars fehlt')
  const clean: CommentPin = { board: PAGE_PIN_BOARD, x: Math.round(Math.max(0, Math.min(100_000, pin.x))), y: Math.round(Math.max(0, Math.min(100_000, pin.y))), anchor, target }
  return addComment(artifactId, body, { pin: clean, boardName: 'Seite' }, opts)
}

/** Wohin Kommentare dieses Artefakts gehen: Thread des Artefakts, falls es ihn noch gibt, sonst Projekt-Chat */
async function sendToHarness(a: Artifact, msg: string): Promise<{ target: 'thread' | 'chat'; threadId: string | null }> {
  const thread = a.threadId ? getRepo().getThread(a.threadId) : null
  if (thread) await getDispatcher().sendToThread(thread.id, msg)
  else await getDispatcher().sendChat(a.projectId, msg)
  return { target: thread ? 'thread' : 'chat', threadId: thread?.id ?? null }
}

/** Gesammelte Kommentare in einer Nachricht senden. boardNames: Namen der Boards (für Designs). */
const sendingDrafts = new Set<string>()
export async function sendDrafts(artifactId: string, boardNames: Map<string, string> = new Map()): Promise<{ sent: number; error: string | null }> {
  const a = requireArtifact(artifactId)
  if (sendingDrafts.has(a.id)) throw new Error('Wird gerade gesendet')
  const drafts = listComments(a.id).filter((c) => c.draft)
  if (!drafts.length) return { sent: 0, error: null }
  sendingDrafts.add(a.id)
  try {
    const parts = drafts.map((c, i) => `${i + 1}. ${artifactCommentText(a, c.body, c.version, c.pin ? { id: c.id, pin: c.pin, boardName: boardNames.get(c.pin.board) ?? c.pin.board } : undefined)}`)
    const msg = `${drafts.length} gesammelte Kommentare zu „${a.title}“ – bitte alle umsetzen und jeden einzeln erledigen (design_resolve_comment; Rückfragen mit design_reply_comment):\n\n${parts.join('\n\n')}`
    const ids = drafts.map((c) => c.id)
    const mark = (sql: string, ...args: unknown[]) => {
      const st = db().prepare(sql)
      db().transaction(() => ids.forEach((id) => st.run(...args, id)))()
    }
    try {
      const { target, threadId } = await sendToHarness(a, msg)
      mark('UPDATE hub_artifact_comments SET draft = 0, delivered_to = ?, thread_id = ?, error = NULL WHERE id = ?', target, threadId)
      getRepo().addEvent('artifact.comment', { artifactId: a.id, commentIds: ids, target }, a.projectId, threadId)
    } catch (err) {
      // Bleiben gesammelt: „Alle senden“ versucht es später noch einmal als eine Nachricht
      notifyArtifact(a)
      return { sent: 0, error: err instanceof Error ? err.message : String(err) }
    }
    notifyArtifact(a)
    return { sent: ids.length, error: null }
  } finally {
    sendingDrafts.delete(a.id)
  }
}

export function discardDraft(commentId: string): void {
  const c = getComment(commentId)
  if (!c.draft) throw new Error('Nur gesammelte, noch nicht gesendete Kommentare lassen sich verwerfen')
  db().prepare('DELETE FROM hub_artifact_comments WHERE id = ?').run(commentId)
  notifyArtifact(requireArtifact(c.artifactId))
}

/** Antwort im Faden: vom Nutzer (geht an die Harness) oder von der Harness (bleibt am Pin). */
export async function replyComment(commentId: string, body: string, author: 'user' | 'harness' = 'user'): Promise<ArtifactComment> {
  const root = getComment(commentId)
  if (root.parentId) throw new Error('Antworten bitte auf den Kommentar selbst, nicht auf eine Antwort')
  if (root.draft) throw new Error('Der Kommentar ist noch nicht gesendet')
  const a = requireArtifact(root.artifactId)
  assertCanComment(a.projectId, `design:${a.id}`)
  const text = body.trim()
  if (!text) throw new Error('Antwort ist leer')
  if (text.length > 4000) throw new Error('Antwort ist zu lang (höchstens 4000 Zeichen)')
  const id = newId('acm')
  db()
    .prepare('INSERT INTO hub_artifact_comments (id, artifact_id, version, body, delivered_to, thread_id, error, created_at, parent_id, author) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, a.id, a.version, text, null, null, null, nowIso(), root.id, author)
  // Wer im Faden antwortet, öffnet den Kommentar wieder
  if (author === 'user' && root.resolvedAt) db().prepare('UPDATE hub_artifact_comments SET resolved_at = NULL, resolution = NULL, state_at = ?, state_by = NULL, state_sig = NULL WHERE id = ?').run(nowIso(), root.id)
  if (author === 'harness') {
    notifyArtifact(a)
    return getComment(id)
  }
  const msg =
    `Antwort zu Kommentar ${root.id} an „${a.title}“ („${root.body.replace(/\s+/g, ' ').slice(0, 160)}“): ${text}\n` +
    `Antworten kannst du mit design_reply_comment (artifact_id ${a.id}, comment_id ${root.id}); wenn umgesetzt: design_resolve_comment.`
  try {
    const { target, threadId } = await sendToHarness(a, msg)
    db().prepare('UPDATE hub_artifact_comments SET delivered_to = ?, thread_id = ? WHERE id = ?').run(target, threadId, id)
  } catch (err) {
    db().prepare('UPDATE hub_artifact_comments SET error = ? WHERE id = ?').run(err instanceof Error ? err.message : String(err), id)
  }
  notifyArtifact(a)
  return getComment(id)
}

/** Kommentar an den erzeugenden Thread schicken, sonst in den Projekt-Chat; Fehler stehen am Kommentar. */
async function deliverComment(a: Artifact, id: string, boardName?: string): Promise<ArtifactComment> {
  const c = getComment(id)
  const msg = artifactCommentText(a, c.body, c.version, c.pin ? { id, pin: c.pin, boardName: boardName ?? c.pin.board } : undefined)
  try {
    const { target, threadId } = await sendToHarness(a, msg)
    db().prepare('UPDATE hub_artifact_comments SET delivered_to = ?, thread_id = ?, error = NULL WHERE id = ?').run(target, threadId, id)
    getRepo().addEvent('artifact.comment', { artifactId: a.id, commentId: id, target }, a.projectId, threadId)
  } catch (err) {
    const m = err instanceof Error ? err.message : String(err)
    db().prepare('UPDATE hub_artifact_comments SET error = ? WHERE id = ?').run(m, id)
  }
  notifyArtifact(a)
  return getComment(id)
}

const resending = new Set<string>()
export async function resendComment(commentId: string, boardName?: string): Promise<ArtifactComment> {
  const c = getComment(commentId)
  if (c.deliveredTo && !c.error) throw new Error('Dieser Kommentar ist schon zugestellt')
  if (resending.has(commentId)) throw new Error('Wird gerade gesendet')
  resending.add(commentId)
  try {
    return await deliverComment(requireArtifact(c.artifactId), commentId, boardName)
  } finally {
    resending.delete(commentId)
  }
}

/** Erledigt setzen oder wieder öffnen. resolution: Notiz der Harness, was sie umgesetzt hat. */
export function resolveComment(commentId: string, resolved: boolean, resolution?: string | null): ArtifactComment {
  const c = getComment(commentId)
  const a = requireArtifact(c.artifactId)
  assertCanComment(a.projectId, `design:${a.id}`)
  const note = resolution?.trim().slice(0, 2000) || null
  // state_*: wer es gesetzt hat, stempelt der Abgleich (sync/comments.ts)
  db()
    .prepare('UPDATE hub_artifact_comments SET resolved_at = ?, resolution = ?, state_at = ?, state_by = NULL, state_sig = NULL WHERE id = ?')
    .run(resolved ? nowIso() : null, resolved ? (note ?? c.resolution) : null, nowIso(), commentId)
  notifyArtifact(a)
  return getComment(commentId)
}

/** Eigenen Kommentar (oder eigene Antwort) ändern; geht nicht erneut an die Harness. Die Signatur erneuert der Abgleich. */
export function editComment(commentId: string, body: string): ArtifactComment {
  const c = getComment(commentId)
  const a = requireArtifact(c.artifactId)
  assertCanComment(a.projectId, `design:${a.id}`)
  if (!c.own || c.author === 'harness') throw new Error('Nur der Autor kann einen Kommentar ändern')
  const text = body.trim()
  if (!text) throw new Error('Kommentar ist leer')
  if (text.length > 4000) throw new Error('Kommentar ist zu lang (höchstens 4000 Zeichen)')
  db().prepare('UPDATE hub_artifact_comments SET body = ?, edited_at = ?, author_sig = NULL WHERE id = ?').run(text, nowIso(), commentId)
  notifyArtifact(a)
  return getComment(commentId)
}

/** Kommentar samt Antworten löschen: Autor, in geteilten Projekten auch Besitzer/Admin (Löschvermerk geht in den Abgleich) */
export function deleteComment(commentId: string): void {
  const c = getComment(commentId)
  const a = requireArtifact(c.artifactId)
  assertCanComment(a.projectId, `design:${a.id}`)
  if (!c.canDelete) throw new Error('Fremde Kommentare löschen nur Besitzer und Admins des Projekts')
  deleteCommentLocal(getRepo(), commentId)
  notifyArtifact(a)
}

// ---------- Harness-neutral: Inhalt lesen, fortschreiben, aus dem Arbeitsordner übernehmen ----------
// Artefakte gehören dem Projekt im Leitstand, nicht einem Anbieter-Konto: jede Harness liest und schreibt sie über die
// MCP-Werkzeuge (artifact_list/read/update), Harnesses ohne MCP legen Dateien unter .leitstand/artifacts/ ab.

const MAX_TEXT_BYTES = 1024 * 1024
/** Ablage im Arbeitsordner eines Threads für Harnesses ohne Leitstand-Werkzeuge. */
export const WORKDIR_ARTIFACTS_DIR = join('.leitstand', 'artifacts')

export interface ArtifactText {
  id: string
  title: string
  version: number
  format: 'html' | 'markdown' | 'text'
  text: string
  truncated: boolean
}

/** Quelltext einer Version (Markdown-Quelle statt Vorschauseite); Bilder und Binärdateien haben keinen. */
export function readArtifactText(artifactId: string, version?: number): ArtifactText {
  const a = requireArtifact(artifactId)
  const v = getVersion(artifactId, version ?? a.version)
  if (v.kind === 'link') throw new Error(`Ein Link hat keinen Inhalt in ${PRODUCT_NAME}`)
  if (designDirOf(v.kind, v.path)) throw new Error(`„${a.title}“ ist ein Design mit mehreren Boards – mit design_read lesen`)
  const file = join(artifactsRoot(), v.path)
  if (!file.startsWith(artifactsRoot()) || !existsSync(file)) throw new Error('Die Dateien dieser Version fehlen')
  let src = file
  let format: ArtifactText['format'] = v.kind === 'html' ? 'html' : 'text'
  if (v.kind === 'markdown') {
    const md = readdirSync(dirname(file)).find((f) => /\.(md|markdown)$/i.test(f))
    if (md) src = join(dirname(file), md)
    format = md ? 'markdown' : 'html'
  } else if (v.kind !== 'html' && !TEXT_EXT.has(extname(file).toLowerCase())) {
    throw new Error(`Version ${v.version} ist ${v.kind === 'image' ? 'ein Bild' : 'eine Binärdatei'} – kein Text lesbar`)
  }
  const buf = readFileSync(src)
  const truncated = buf.length > MAX_TEXT_BYTES
  return { id: a.id, title: a.title, version: v.version, format, text: buf.subarray(0, MAX_TEXT_BYTES).toString('utf8'), truncated }
}

/** Neue Version aus Text (HTML oder Markdown), z. B. von einer Harness über artifact_update. */
export function addVersionFromText(artifactId: string, input: { html?: string; markdown?: string }, note?: string, author: string | null = null, sidecars: Record<string, string> = {}): HubArtifact {
  if (!input.html && !input.markdown) throw new Error('html oder markdown angeben')
  const tmp = mkdtempSync(join(tmpdir(), 'leitstand-art-'))
  try {
    const file = join(tmp, input.html ? 'index.html' : 'index.md')
    writeFileSync(file, input.html ?? input.markdown!)
    return uploadVersion(artifactId, file, note, author, sidecars)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

const originKey = (threadId: string, relPath: string) => `workdir:${threadId}/${relPath.split('\\').join('/')}`

function threadWorkdir(threadId: string): string {
  const t = getRepo().getThread(threadId)
  if (!t) throw new Error('Thread nicht gefunden')
  const project = getRepo().getProject(t.projectId)
  // SSH: der Arbeitsordner liegt auf dem Ziel – gleicher Pfad hier wäre die falsche Kopie (Docker-Worktrees liegen lokal)
  if ((project?.location ?? '').startsWith('ssh:')) throw new Error('Ablage am SSH-Ziel: über workdir-remote.ts lesen')
  const dir = t.worktreePath ?? project?.path
  if (!dir) throw new Error('Der Thread hat keinen Arbeitsordner')
  return dir
}

/** Ablage-Ordner nur, wenn .leitstand und artifacts echte Ordner im Arbeitsordner sind (kein Symlink nach außen). */
function workdirArtifactsRoot(workdir: string): string | null {
  const dot = join(workdir, '.leitstand')
  const root = join(workdir, WORKDIR_ARTIFACTS_DIR)
  if (!existsSync(root)) return null
  if (!lstatSync(dot).isDirectory() || !lstatSync(root).isDirectory()) return null
  return realpathSync(root).startsWith(realpathSync(workdir) + sep) ? root : null
}

// Hash je Datei nach Größe und Änderungszeit merken: die Liste läuft bei jedem Thread-Update
const hashCache = new Map<string, { key: string; hash: string }>()
function fileHash(file: string): string {
  const st = statSync(file)
  const key = `${st.size}:${st.mtimeMs}`
  const hit = hashCache.get(file)
  if (hit?.key === key) return hit.hash
  const hash = createHash('sha1').update(readFileSync(file)).digest('hex')
  hashCache.set(file, { key, hash })
  return hash
}

function sameContent(a: string, b: string): boolean {
  if (!existsSync(a) || !existsSync(b)) return false
  if (statSync(a).size !== statSync(b).size) return false
  return fileHash(a) === fileHash(b)
}

/** Stand der übernommenen Datei in der aktuellen Version (gleicher sicherer Name im Versionsordner). */
function storedCopy(a: Artifact, relPath: string): string {
  return join(artifactsRoot(), dirname(a.path), safeName(relPath))
}

/** Dateien unter .leitstand/artifacts/ im Arbeitsordner eines Threads (nur lokale Orte), mit Übernahme-Stand. */
export function listWorkdirArtifacts(threadId: string): WorkdirArtifactFile[] {
  let root: string | null
  try {
    root = workdirArtifactsRoot(threadWorkdir(threadId))
  } catch {
    return []
  }
  if (!root) return []
  const out: WorkdirArtifactFile[] = []
  for (const name of readdirSync(root)) {
    const abs = join(root, name)
    // lstat: Symlinks (z. B. auf ~/.ssh) werden nie angeboten
    const st = lstatSync(abs)
    if (!st.isFile() || name.startsWith('.') || st.size > MAX_FILE_BYTES) continue
    const relPath = join(WORKDIR_ARTIFACTS_DIR, name)
    const m = db().prepare('SELECT artifact_id FROM hub_artifact_meta WHERE origin_url = ?').get(originKey(threadId, relPath)) as Row | undefined
    const art = m ? getRepo().getArtifact(m.artifact_id) : undefined
    out.push({ relPath, size: st.size, modifiedAt: st.mtime.toISOString(), artifactId: art?.id ?? null, upToDate: !!art && sameContent(abs, storedCopy(art, relPath)) })
  }
  return out.sort((x, y) => y.modifiedAt.localeCompare(x.modifiedAt))
}

/** Datei aus .leitstand/artifacts/ als Artefakt übernehmen; schon übernommen → neue Version. */
export function adoptWorkdirArtifact(threadId: string, relPath: string): HubArtifact {
  const name = basename(relPath)
  const root = workdirArtifactsRoot(threadWorkdir(threadId))
  if (!root) throw new Error('Keine Ablage .leitstand/artifacts/ im Arbeitsordner (oder sie zeigt per Verknüpfung nach außen)')
  const abs = join(root, name)
  if (join(WORKDIR_ARTIFACTS_DIR, name) !== join(relPath)) throw new Error('Nur Dateien direkt unter .leitstand/artifacts/')
  if (!existsSync(abs) || !lstatSync(abs).isFile()) throw new Error('Datei nicht gefunden (Verknüpfungen werden nicht übernommen)')
  return adoptFromFile(threadId, name, abs)
}

/** Übernahme einer schon lokal vorliegenden Datei (aus der lokalen Ablage oder vom SSH-Ziel geholt). */
export function adoptFromFile(threadId: string, name: string, abs: string): HubArtifact {
  const relPath = join(WORKDIR_ARTIFACTS_DIR, name)
  const t = getRepo().getThread(threadId)
  if (!t) throw new Error('Thread nicht gefunden')
  const key = originKey(threadId, join(WORKDIR_ARTIFACTS_DIR, name))
  const m = db().prepare('SELECT artifact_id FROM hub_artifact_meta WHERE origin_url = ?').get(key) as Row | undefined
  const existing = m ? getRepo().getArtifact(m.artifact_id) : undefined
  if (existing) return uploadVersion(existing.id, abs, `Aus ${relPath} übernommen`, HARNESS_LABELS[t.harness])
  const id = newId('art')
  const title = name.replace(/\.[^.]+$/, '') || 'Artefakt'
  const stored = storeFile(t.projectId, id, 1, abs, title)
  const repo = getRepo()
  const art = repo.addArtifact({ id, projectId: t.projectId, threadId, title, kind: stored.kind, path: stored.path, version: 1 })
  setMeta(id, 'thread', key)
  ensureVersions(art)
  repo.addEvent('artifact.published', { artifactId: id, title, from: relPath }, t.projectId, threadId)
  notifyArtifact(art)
  return getHubArtifact(id)
}

/** Für die SSH-Variante: übernommenes Artefakt zu einer Ablage-Datei und Hash seiner gespeicherten Kopie. */
export function workdirOrigin(threadId: string, name: string): { artifactId: string | null; storedHash: string | null } {
  const relPath = join(WORKDIR_ARTIFACTS_DIR, name)
  const m = db().prepare('SELECT artifact_id FROM hub_artifact_meta WHERE origin_url = ?').get(originKey(threadId, relPath)) as Row | undefined
  const art = m ? getRepo().getArtifact(m.artifact_id) : undefined
  if (!art) return { artifactId: null, storedHash: null }
  const copy = storedCopy(art, relPath)
  return { artifactId: art.id, storedHash: existsSync(copy) ? fileHash(copy) : null }
}

/** SSH-Ort des Threads (Host und Arbeitsordner am Ziel) oder null bei lokalen/Docker-Orten. */
export function sshWorkdir(threadId: string): { host: string; dir: string; status: string } | null {
  const t = getRepo().getThread(threadId)
  if (!t) throw new Error('Thread nicht gefunden')
  const project = getRepo().getProject(t.projectId)
  const loc = project?.location ?? ''
  if (!loc.startsWith('ssh:')) return null
  const dir = t.worktreePath ?? project?.path
  if (!dir) throw new Error('Der Thread hat keinen Arbeitsordner')
  return { host: loc.slice(4), dir, status: t.status }
}
