// Bibliothek / Artefakt-Hub: Import (Datei, HTML, Link), Quelle, Versionen, Kommentare → Thread oder Projekt-Chat.
// Ohne Electron testbar; Dateien liegen unter <dataDir>/artifacts/<projectId>/<artifactId>/v<n>/.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import type { ArtifactComment, ArtifactSource, ArtifactVersion, ArtifactVersionPreview, HubArtifact } from '@shared/api/hub'
import { ARTIFACT_SOURCE_LABELS } from '@shared/api/hub'
import type { Artifact } from '@shared/types'
import { emitUi } from '../bus'
import { getCtx, getRepo } from '../context'
import { newId, nowIso } from '../db/db'
import { getDispatcher } from './dispatch'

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

function toHub(a: Artifact): HubArtifact {
  const c = db().prepare('SELECT COUNT(*) AS n FROM hub_artifact_comments WHERE artifact_id = ?').get(a.id) as Row
  return { ...a, ...sourceFor(a), commentCount: c.n as number }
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
  return projects
    .flatMap((p) => repo.listArtifacts(p))
    .map(toHub)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

// ---------- Versionen ----------

/** Legt für Artefakte ohne Versionsliste (z. B. per MCP veröffentlicht) den aktuellen Stand als Version an. */
function ensureVersions(a: Artifact): void {
  const n = db().prepare('SELECT COUNT(*) AS n FROM hub_artifact_versions WHERE artifact_id = ?').get(a.id) as Row
  if ((n.n as number) > 0) return
  db()
    .prepare('INSERT INTO hub_artifact_versions (id, artifact_id, version, kind, path, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(newId('arv'), a.id, a.version, a.kind, a.path, null, a.createdAt)
}

const mapVersion = (r: Row): ArtifactVersion => ({
  id: r.id,
  artifactId: r.artifact_id,
  version: r.version,
  kind: r.kind,
  path: r.path,
  note: r.note ?? null,
  createdAt: r.created_at
})

export function listVersions(artifactId: string): ArtifactVersion[] {
  ensureVersions(requireArtifact(artifactId))
  return (db().prepare('SELECT * FROM hub_artifact_versions WHERE artifact_id = ? ORDER BY version DESC').all(artifactId) as Row[]).map(mapVersion)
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
    // Vorschau als einfache Textseite, wie beim Veröffentlichen per MCP
    const html = name === 'index.html' ? 'vorschau.html' : 'index.html'
    writeFileSync(join(dir, html), textPage(title, readFileSync(srcFile, 'utf8')))
    return { path: join(rel, html), kind }
  }
  return { path: join(rel, name), kind }
}

function addVersionRow(artifactId: string, version: number, kind: Artifact['kind'], path: string, note: string | null): void {
  db()
    .prepare('INSERT INTO hub_artifact_versions (id, artifact_id, version, kind, path, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(newId('arv'), artifactId, version, kind, path, note, nowIso())
  db().prepare('UPDATE artifacts SET version = ?, path = ?, kind = ? WHERE id = ?').run(version, path, kind, artifactId)
}

function notifyArtifact(a: Artifact): void {
  // Die Bibliothek lädt bei message.created/kind=artifact nach; für Versionen genügt ein Projekt-Hinweis.
  emitUi({ type: 'project.updated', projectId: a.projectId })
}

export function uploadVersion(artifactId: string, filePath: string, note?: string): HubArtifact {
  const a = requireArtifact(artifactId)
  if (a.kind === 'link') throw new Error('Ein Link hat keine Dateiversionen – lege den neuen Link als eigenes Artefakt an.')
  ensureVersions(a)
  const next = a.version + 1
  const stored = storeFile(a.projectId, a.id, next, filePath, a.title)
  addVersionRow(a.id, next, stored.kind, stored.path, note?.trim() || null)
  getRepo().addEvent('artifact.version', { artifactId: a.id, version: next }, a.projectId, a.threadId)
  notifyArtifact(a)
  return getHubArtifact(a.id)
}

/** Wiederherstellen = alte Version als neue, oberste Version übernehmen (Verlauf bleibt linear). */
export function restoreVersion(artifactId: string, version: number): HubArtifact {
  const a = requireArtifact(artifactId)
  const old = getVersion(artifactId, version)
  if (version === a.version) return getHubArtifact(a.id)
  const next = a.version + 1
  let path = old.path
  if (old.kind !== 'link') {
    const src = join(artifactsRoot(), old.path)
    if (!existsSync(src)) throw new Error('Die Dateien dieser Version fehlen')
    const rel = join(a.projectId, a.id, `v${next}`)
    const dir = join(artifactsRoot(), rel)
    mkdirSync(dir, { recursive: true })
    copyFileSync(src, join(dir, basename(src)))
    // Markdown-Quelle liegt neben der Vorschau
    if (old.kind === 'markdown') {
      for (const f of readdirSync(dirname(src))) {
        const side = join(dirname(src), f)
        if (/\.(md|markdown)$/i.test(f) && statSync(side).isFile()) copyFileSync(side, join(dir, f))
      }
    }
    path = join(rel, basename(src))
  }
  addVersionRow(a.id, next, old.kind, path, `Wiederhergestellt aus Version ${version}`)
  getRepo().addEvent('artifact.restored', { artifactId: a.id, from: version, version: next }, a.projectId, a.threadId)
  notifyArtifact(a)
  return getHubArtifact(a.id)
}

export function versionPreview(artifactId: string, version: number): ArtifactVersionPreview {
  const v = getVersion(artifactId, version)
  if (v.kind === 'link') return { kind: 'link', url: v.path }
  const file = join(artifactsRoot(), v.path)
  if (!file.startsWith(artifactsRoot())) throw new Error('Ungültiger Pfad')
  if (!existsSync(file)) throw new Error('Die Dateien dieser Version fehlen')
  const ext = extname(file).toLowerCase()
  if (v.kind === 'html' || v.kind === 'markdown') return { kind: v.kind, html: readFileSync(file, 'utf8') }
  if (v.kind === 'image' && IMAGE_MIME[ext]) return { kind: 'image', dataUrl: `data:${IMAGE_MIME[ext]};base64,${readFileSync(file).toString('base64')}` }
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

const mapComment = (r: Row): ArtifactComment => ({
  id: r.id,
  artifactId: r.artifact_id,
  version: r.version,
  body: r.body,
  deliveredTo: r.delivered_to ?? null,
  threadId: r.thread_id ?? null,
  error: r.error ?? null,
  createdAt: r.created_at
})

export function listComments(artifactId: string): ArtifactComment[] {
  return (db().prepare('SELECT * FROM hub_artifact_comments WHERE artifact_id = ? ORDER BY created_at ASC').all(artifactId) as Row[]).map(mapComment)
}

/** Text, der an Thread bzw. Koordinator geht. */
export function artifactCommentText(a: Pick<Artifact, 'title' | 'version'>, body: string, version = a.version): string {
  return `Kommentar zu Artefakt „${a.title}“ v${version}: ${body.trim()}`
}

/**
 * Kommentar speichern und weiterleiten: an den erzeugenden Thread, sonst in den Projekt-Chat.
 * Fehler beim Zustellen werden am Kommentar vermerkt, der Kommentar bleibt erhalten.
 */
export async function addComment(artifactId: string, body: string): Promise<ArtifactComment> {
  const a = requireArtifact(artifactId)
  const text = body.trim()
  if (!text) throw new Error('Kommentar ist leer')
  const thread = a.threadId ? getRepo().getThread(a.threadId) : null
  const id = newId('acm')
  const target: 'thread' | 'chat' = thread ? 'thread' : 'chat'
  db()
    .prepare('INSERT INTO hub_artifact_comments (id, artifact_id, version, body, delivered_to, thread_id, error, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, a.id, a.version, text, null, thread?.id ?? null, null, nowIso())
  const msg = artifactCommentText(a, text)
  try {
    if (thread) await getDispatcher().sendToThread(thread.id, msg)
    else await getDispatcher().sendChat(a.projectId, msg)
    db().prepare('UPDATE hub_artifact_comments SET delivered_to = ? WHERE id = ?').run(target, id)
  } catch (err) {
    const m = err instanceof Error ? err.message : String(err)
    db().prepare('UPDATE hub_artifact_comments SET error = ? WHERE id = ?').run(m, id)
  }
  getRepo().addEvent('artifact.comment', { artifactId: a.id, commentId: id, target }, a.projectId, thread?.id ?? null)
  return mapComment(db().prepare('SELECT * FROM hub_artifact_comments WHERE id = ?').get(id) as Row)
}
