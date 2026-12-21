// Bibliothek (Block 5): Liste mit Vorschau-Angaben, Volltextsuche, Vorschaubilder, Umbenennen, Löschen, Export.
// Ohne Electron testbar; Bildverkleinerung und Zwischenablage hängt ipc.ts ein.
// Löschen entfernt nur den DB-Eintrag und den eigenen Ordner <dataDir>/artifacts/<projektId>/<artefaktId> – nie Projektdateien.
import { closeSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, isAbsolute, join, resolve, sep } from 'node:path'
import type { ArtifactDeleteResult, HubArtifact, LibraryItem, LibrarySearchHit } from '@shared/api/hub'
import { INBOX_PROJECT_ID, type Artifact } from '@shared/types'
import { isHull, listPieces } from '../sync/pieces'
import { emitUi } from '../bus'
import { getCtx, getRepo } from '../context'
import { newId } from '../db/db'
import { assertArtifactWritable } from '../sync/artifact-guard'
import { DESIGN_FILE, designDirOf, getHubArtifact, listHubArtifacts, listVersions } from './library'
import { forgetLibraryKeys } from './library-prefs'
import { displayTitle } from '@shared/notice-text'
import { t } from '@shared/i18n'

type Row = Record<string, any>
const db = () => getRepo().db
const artifactsRoot = () => resolve(getCtx().dataDir, 'artifacts')
const thumbsRoot = () => resolve(getCtx().dataDir, 'thumbs')

const TEXT_EXT = new Set(['.txt', '.json', '.csv', '.md', '.markdown', '.yaml', '.yml', '.xml', '.log', '.ts', '.js', '.css'])
const IMAGE_MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml' }
const EXCERPT_BYTES = 4096
const SEARCH_BYTES = 1024 * 1024
const MAX_TITLE = 200
/** IDs aus newId(): Buchstaben, Ziffern, _ und -. Alles andere wird beim Löschen nicht angefasst. */
const SAFE_ID = /^[A-Za-z0-9_-]+$/

/** Verkleinert ein Bild nach dest (PNG). false = nicht möglich. Wird in ipc.ts mit nativeImage gesetzt. */
export type ImageThumbnailer = (src: string, dest: string, width: number) => boolean
let thumbnailer: ImageThumbnailer | null = null
export function setImageThumbnailer(fn: ImageThumbnailer | null): void {
  thumbnailer = fn
}

function requireArtifact(id: string): Artifact {
  const a = getRepo().getArtifact(id)
  if (!a) throw new Error(t('Artifact not found'))
  return a
}

/** Absoluter Pfad der Hauptdatei, nur innerhalb des Artefakt-Ordners. */
function mainFile(a: Artifact): string | null {
  if (a.kind === 'link') return null
  const root = artifactsRoot()
  const f = resolve(root, a.path)
  return f.startsWith(root + sep) ? f : null
}

/** Absoluter Pfad der Hauptdatei eines Artefakts (nur innerhalb des Artefakt-Ordners), sonst null. */
export function artifactFilePath(id: string): string | null {
  const a = getRepo().getArtifact(id)
  const f = a ? mainFile(a) : null
  return f && existsSync(f) ? f : null
}

/** Bei Markdown liegt die .md-Quelle neben der HTML-Vorschau. */
function sourceFile(a: Artifact): string | null {
  const f = mainFile(a)
  if (!f) return null
  if (a.kind === 'markdown' && existsSync(dirname(f))) {
    const md = readdirSync(dirname(f)).find((n) => /\.(md|markdown)$/i.test(n))
    if (md) return join(dirname(f), md)
  }
  return f
}

function readHead(file: string, bytes: number): string {
  const fd = openSync(file, 'r')
  try {
    const buf = Buffer.alloc(bytes)
    const n = readSync(fd, buf, 0, bytes, 0)
    return buf.subarray(0, n).toString('utf8')
  } finally {
    closeSync(fd)
  }
}

/** Sichtbarer Text einer HTML-Seite (ohne Skripte, Stile, Tags). */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|noscript|template)[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
}

const isTextFile = (f: string) => TEXT_EXT.has(extname(f).toLowerCase())

/** Textinhalt für Suche bzw. Auszug; null = kein Text (Bild, Binärdatei, Link). */
function textOf(a: Artifact, bytes: number): string | null {
  const f = sourceFile(a)
  if (!f || !existsSync(f) || !statSync(f).isFile()) return null
  // Design: Board-Namen und Text aller Boards statt der Übersichtsseite
  const design = designDirOf(a.kind, a.path)
  if (design) {
    const dir = join(design, 'boards')
    const parts = [readHead(join(design, DESIGN_FILE), bytes)]
    for (const b of existsSync(dir) ? readdirSync(dir) : []) if (b.endsWith('.html')) parts.push(htmlToText(readHead(join(dir, b), bytes)))
    return parts.join(' ').slice(0, bytes * 4)
  }
  if (a.kind === 'html') return htmlToText(readHead(f, bytes))
  if (a.kind === 'markdown' || isTextFile(f)) return readHead(f, bytes)
  return null
}

function excerptOf(a: Artifact): string | null {
  if (a.kind === 'html' || a.kind === 'image' || a.kind === 'link') return null
  const t = textOf(a, EXCERPT_BYTES)
  if (t === null) return null
  return t.replace(/\r\n/g, '\n').trim().slice(0, 600) || null
}

function toItem(a: HubArtifact, projectNames: Map<string, string>): LibraryItem {
  const t = a.threadId ? getRepo().getThread(a.threadId) : null
  const f = sourceFile(a)
  let excerpt: string | null = null
  try {
    excerpt = excerptOf(a)
  } catch {
    excerpt = null
  }
  return {
    ...a,
    projectName: projectNames.get(a.projectId) ?? '',
    threadTitle: t ? displayTitle(t.title) : null,
    threadHarness: t?.harness ?? null,
    fileName: f ? basename(f) : null,
    excerpt,
    missing: a.kind !== 'link' && (!f || !existsSync(f))
  }
}

export function listLibraryItems(): LibraryItem[] {
  // The built-in inbox keeps its stored name (INBOX_NAME) in the database; it is shown translated
  const inbox = t('No project')
  const names = new Map(getRepo().listProjects(false).map((p) => [p.id, p.id === INBOX_PROJECT_ID ? inbox : p.name]))
  // Einzeln geteilte Stücke: Name ihrer Stelle statt der Hülle
  for (const x of listPieces(getRepo())) names.set(x.projectId, x.shownIn === INBOX_PROJECT_ID ? inbox : (names.get(x.shownIn) ?? inbox))
  return listHubArtifacts(null).map((a) => toItem(a, names))
}

// ---------- Suche ----------

// Je Artefakt genau ein Eintrag (id → Version/mtime + Text), damit alte Stände nicht liegen bleiben
const searchCache = new Map<string, { key: string; text: string }>()
const SEARCH_CACHE_CHARS = 200_000

function searchTextOf(a: Artifact): string {
  const f = sourceFile(a)
  let key = `${a.version}`
  if (f && existsSync(f)) key += ':' + statSync(f).mtimeMs
  const hit = searchCache.get(a.id)
  if (hit && hit.key === key) return hit.text
  let text = ''
  try {
    text = (a.kind === 'link' ? a.path : textOf(a, SEARCH_BYTES)) ?? ''
  } catch {
    text = ''
  }
  text = text.slice(0, SEARCH_CACHE_CHARS)
  searchCache.set(a.id, { key, text })
  return text
}

/** Ausschnitt um die Fundstelle, an Wortgrenzen gekürzt. */
export function snippetAround(text: string, index: number, length: number, radius = 60): string {
  const flat = text.replace(/\s+/g, ' ')
  // Index im zusammengezogenen Text neu bestimmen
  const needle = text.slice(index, index + length).replace(/\s+/g, ' ').toLowerCase()
  const i = Math.max(0, flat.toLowerCase().indexOf(needle))
  const start = Math.max(0, i - radius)
  const end = Math.min(flat.length, i + needle.length + radius)
  return (start > 0 ? '…' : '') + flat.slice(start, end).trim() + (end < flat.length ? '…' : '')
}

/** Inhaltstreffer (ohne Titel – den filtert die Oberfläche selbst). Mindestens zwei Zeichen. */
export function searchLibraryText(query: string): LibrarySearchHit[] {
  const q = query.trim().toLowerCase()
  if (q.length < 2) return []
  const out: LibrarySearchHit[] = []
  for (const a of listHubArtifacts(null)) {
    const text = searchTextOf(a)
    const i = text.toLowerCase().indexOf(q)
    if (i >= 0) out.push({ artifactId: a.id, snippet: snippetAround(text, i, q.length) })
  }
  return out
}

// ---------- Vorschaubilder ----------

/** data-URL eines verkleinerten Vorschaubilds (Cache: <dataDir>/thumbs/<id>-v<version>.png). */
export function artifactThumbnail(id: string): string | null {
  const a = requireArtifact(id)
  if (a.kind !== 'image' || !SAFE_ID.test(a.id)) return null
  const f = mainFile(a)
  if (!f || !existsSync(f)) return null
  const ext = extname(f).toLowerCase()
  const mime = IMAGE_MIME[ext]
  if (!mime) return null
  // SVG als Bild (<img>) führt keine Skripte aus; nur die Größe begrenzen
  if (ext === '.svg') return statSync(f).size <= 1024 * 1024 ? `data:${mime};base64,${readFileSync(f).toString('base64')}` : null
  const cached = join(thumbsRoot(), `${a.id}-v${a.version}.png`)
  if (existsSync(cached)) return `data:image/png;base64,${readFileSync(cached).toString('base64')}`
  // Große Bilder nicht im Hauptprozess dekodieren (Speicher), dann Typ-Symbol statt Vorschau
  if (thumbnailer && statSync(f).size <= 15 * 1024 * 1024) {
    try {
      if (thumbnailer(f, cached, 480) && existsSync(cached)) return `data:image/png;base64,${readFileSync(cached).toString('base64')}`
    } catch {
      /* fällt auf das Original zurück */
    }
  }
  return statSync(f).size <= 2 * 1024 * 1024 ? `data:${mime};base64,${readFileSync(f).toString('base64')}` : null
}

export function thumbnailCachePath(id: string, version: number, changed = false): string {
  return join(thumbsRoot(), `${id}-v${version}${changed ? '-changed' : ''}.png`)
}

// ---------- Umbenennen ----------

export function renameArtifact(id: string, title: string): HubArtifact {
  const a = requireArtifact(id)
  assertArtifactWritable(a.projectId, `design:${a.id}`)
  const name = title.replace(/\s+/g, ' ').trim()
  if (!name) throw new Error(t('The title is empty'))
  if (name.length > MAX_TITLE) throw new Error(t('The title is longer than {max} characters', { max: MAX_TITLE }))
  db().prepare('UPDATE artifacts SET title = ? WHERE id = ?').run(name, a.id)
  getRepo().addEvent('artifact.renamed', { artifactId: a.id, from: a.title, to: name }, a.projectId, a.threadId)
  emitUi({ type: 'project.updated', projectId: a.projectId })
  return getHubArtifact(a.id)
}

// ---------- Löschen ----------

/** Eigener Ordner des Artefakts im Datenordner oder null, wenn die IDs dafür nicht taugen. */
export function ownArtifactDir(a: Pick<Artifact, 'id' | 'projectId'>): string | null {
  if (!SAFE_ID.test(a.id) || !SAFE_ID.test(a.projectId)) return null
  const root = artifactsRoot()
  const dir = resolve(root, a.projectId, a.id)
  return dir.startsWith(root + sep) ? dir : null
}

export function deleteArtifact(id: string): ArtifactDeleteResult {
  const a = requireArtifact(id)
  const root = artifactsRoot()
  const own = ownArtifactDir(a)
  // Dateien aller Versionen, die außerhalb des eigenen Ordners lägen, werden nicht gelöscht, nur gemeldet
  const kept = new Set<string>()
  if (a.kind !== 'link') {
    const rows = db().prepare("SELECT path FROM hub_artifact_versions WHERE artifact_id = ? AND kind != 'link'").all(a.id) as Row[]
    for (const p of [a.path, ...rows.map((r) => String(r.path))]) {
      const abs = resolve(root, p)
      if ((!own || !abs.startsWith(own + sep)) && existsSync(abs)) kept.add(abs)
    }
  }
  // Erst die Datenbank (Versionen, Kommentare, Quelle hängen per ON DELETE CASCADE dran), dann die Dateien
  db().transaction(() => {
    db().prepare('DELETE FROM artifacts WHERE id = ?').run(a.id)
    getRepo().addEvent('artifact.deleted', { artifactId: a.id, title: a.title }, a.projectId, a.threadId)
  })()
  let removedFiles = false
  if (a.kind !== 'link' && own && existsSync(own)) {
    const st = lstatSync(own)
    if (st.isDirectory() && !st.isSymbolicLink()) {
      try {
        rmSync(own, { recursive: true, force: true })
        removedFiles = true
      } catch {
        kept.add(own)
      }
    } else kept.add(own)
  }
  // Gecachte Vorschaubilder
  const thumbs = thumbsRoot()
  if (existsSync(thumbs) && SAFE_ID.test(a.id)) {
    let names: string[] = []
    try {
      names = readdirSync(thumbs)
    } catch {
      /* Cache nicht lesbar – die Löschung ist trotzdem erfolgt */
    }
    for (const n of names) {
      if (!n.startsWith(`${a.id}-v`) || !n.endsWith('.png')) continue
      try {
        unlinkSync(join(thumbs, n))
      } catch {
        /* Cache – ein Rest stört nicht, die Löschung ist schon erfolgt */
      }
    }
  }
  searchCache.delete(a.id)
  forgetLibraryKeys(a.id)
  emitUi({ type: 'project.updated', projectId: a.projectId })
  return { removedFiles, keptPaths: [...kept] }
}

// ---------- Export und Zwischenablage ----------

/** Vorgeschlagener Dateiname für den Speichern-Dialog. */
export function exportFileName(id: string): string {
  const a = requireArtifact(id)
  const src = sourceFile(a)
  const ext = a.kind === 'link' ? '.txt' : src ? extname(src) : ''
  const base = a.title.replace(/[/\\:*?"<>|]+/g, '_').replace(/\s+/g, ' ').trim().slice(0, 120) || 'artefakt'
  return base.toLowerCase().endsWith(ext.toLowerCase()) ? base : base + ext
}

/** Kopiert die aktuelle Version nach dest (Markdown: die .md-Quelle; Link: die Adresse als Text). */
export function exportArtifact(id: string, dest: string): string {
  const a = requireArtifact(id)
  if (a.kind === 'link') {
    writeFileSync(dest, a.path + '\n')
    return dest
  }
  const src = sourceFile(a)
  if (!src || !existsSync(src)) throw new Error(t('The files of this artifact are missing'))
  if (resolve(dest) === resolve(src)) throw new Error(t('Target and source are the same file'))
  copyFileSync(src, dest)
  return dest
}

export type ClipboardPayload = { kind: 'text'; text: string } | { kind: 'link'; text: string } | { kind: 'image'; file: string }

export function clipboardPayload(id: string): ClipboardPayload {
  const a = requireArtifact(id)
  if (a.kind === 'link') return { kind: 'link', text: a.path }
  const src = sourceFile(a)
  if (!src || !existsSync(src)) throw new Error(t('The files of this artifact are missing'))
  const ext = extname(src).toLowerCase()
  if (a.kind === 'image' && ext !== '.svg') return { kind: 'image', file: src }
  if (a.kind === 'html' || a.kind === 'markdown' || isTextFile(src) || ext === '.svg') {
    if (statSync(src).size > 5 * 1024 * 1024) throw new Error(t('Too large for the clipboard. Use Export'))
    return { kind: 'text', text: readFileSync(src, 'utf8') }
  }
  throw new Error(t('This file cannot be copied. Use Export'))
}

// ---------- Im Finder zeigen, Verschieben, Duplizieren ----------

/** Datei der aktuellen Version (Markdown: die .md-Quelle) für „Im Finder zeigen“. */
export function revealPath(id: string): string {
  const a = requireArtifact(id)
  if (a.kind === 'link') throw new Error(t('A link is not a file. Open it in the browser'))
  const f = sourceFile(a)
  if (!f || !existsSync(f)) throw new Error(t('The files of this artifact are missing'))
  return f
}

const noSymlinks = (p: string) => !lstatSync(p).isSymbolicLink()
const isRealDir = (p: string) => {
  const st = lstatSync(p)
  return st.isDirectory() && !st.isSymbolicLink()
}

/** Quelle (und Ursprung) festschreiben, bevor thread_id wegfällt; Ablage-Verweise auf einen Thread-Ordner nicht übernehmen. */
function writeMeta(artifactId: string, source: string, originUrl: string | null): void {
  const origin = originUrl?.startsWith('workdir:') ? null : originUrl
  db()
    .prepare('INSERT INTO hub_artifact_meta (artifact_id, source, origin_url) VALUES (?, ?, ?) ON CONFLICT(artifact_id) DO UPDATE SET source = excluded.source, origin_url = excluded.origin_url')
    .run(artifactId, source, origin)
}

/**
 * Verschiebt ein Artefakt in ein anderes Projekt. Der eigene Ordner <artifacts>/<projekt>/<id> zieht mit:
 * erst kopieren, dann die Datenbank (Projekt, Pfade aller Versionen), erst danach den alten Ordner entfernen.
 * Die Thread-Bindung entfällt (der Thread gehört zum alten Projekt), die Quelle bleibt erhalten;
 * Kommentare gehen danach in den Projekt-Chat des neuen Projekts. Pin und Ordner bleiben (Schlüssel = ID).
 */
/**
 * piece: Umzug in die eigene Hülle eines einzeln geteilten Stücks und zurück (sync/pieces.ts) – nur dann ist eine Hülle
 * als Ziel erlaubt, und die Bindung an den Thread, aus dem das Artefakt kam, bleibt.
 */
export function moveArtifact(id: string, projectId: string, opts: { piece?: boolean } = {}): HubArtifact {
  const a = requireArtifact(id)
  const target = getRepo().getProject(projectId)
  if (!target) throw new Error(t('Project not found'))
  if (!opts.piece && isHull(getRepo(), projectId)) throw new Error(t('Project not found'))
  if (a.projectId === projectId) return getHubArtifact(a.id)
  // Läuft ein Projekt gerade auf einem anderen Gerät, würde das Zurückholen die Verschiebung überschreiben
  for (const p of [getRepo().getProject(a.projectId), target])
    if (p?.lockedByDevice) throw new Error(t('“{name}” is currently running on {device}. Bring it back first, then move it.', { name: p.name, device: p.lockedByDevice }))
  const hub = getHubArtifact(a.id)
  listVersions(a.id) // legt fehlende Versionszeilen an, damit alle Pfade umgeschrieben werden
  const from = ownArtifactDir(a)
  const to = ownArtifactDir({ id: a.id, projectId })
  if (!from || !to) throw new Error(t('Invalid ID: the artifact cannot be moved'))
  const hasDir = existsSync(from)
  if (hasDir && !isRealDir(from)) throw new Error(t('The artifact folder is a link: the artifact cannot be moved'))
  if (existsSync(to)) throw new Error(t('The target project already has a folder with this artifact ID'))
  const fromRel = join(a.projectId, a.id) + sep
  const toRel = join(projectId, a.id) + sep
  // Nur Pfade im eigenen Ordner; ältere Ablagen außerhalb (oder absolute Pfade) bleiben, wo sie sind
  const rewrite = (p: string) => (!isAbsolute(p) && p.startsWith(fromRel) ? toRel + p.slice(fromRel.length) : p)
  if (hasDir) {
    mkdirSync(dirname(to), { recursive: true })
    try {
      cpSync(from, to, { recursive: true, filter: noSymlinks })
    } catch (err) {
      rmSync(to, { recursive: true, force: true })
      throw new Error(t('Files could not be copied: {error}', { error: err instanceof Error ? err.message : String(err) }))
    }
  }
  try {
    db().transaction(() => {
      db().prepare(`UPDATE artifacts SET project_id = ?, ${opts.piece ? '' : 'thread_id = NULL, '}path = ? WHERE id = ?`).run(projectId, a.kind === 'link' ? a.path : rewrite(a.path), a.id)
      if (a.kind !== 'link') {
        const rows = db().prepare("SELECT id, path FROM hub_artifact_versions WHERE artifact_id = ? AND kind != 'link'").all(a.id) as Row[]
        const upd = db().prepare('UPDATE hub_artifact_versions SET path = ? WHERE id = ?')
        for (const r of rows) upd.run(rewrite(String(r.path)), r.id)
      }
      writeMeta(a.id, hub.source, hub.originUrl)
      getRepo().addEvent('artifact.moved', { artifactId: a.id, title: a.title, from: a.projectId, to: projectId }, projectId, null)
    })()
  } catch (err) {
    if (hasDir) rmSync(to, { recursive: true, force: true })
    throw err
  }
  if (hasDir) {
    try {
      rmSync(from, { recursive: true, force: true })
    } catch {
      /* Rest im alten Ordner stört nicht – die Datenbank zeigt schon auf die Kopie */
    }
  }
  searchCache.delete(a.id)
  emitUi({ type: 'project.updated', projectId: a.projectId })
  emitUi({ type: 'project.updated', projectId })
  return getHubArtifact(a.id)
}

/**
 * Dateien einer Version nach dest kopieren. Liegt die Datei in einem eigenen Versionsordner, geht er ganz mit
 * (HTML mit Nachbardateien, Markdown-Quelle); direkt im Artefakt-Ordner (per MCP veröffentlicht) nur die Dateien
 * dieser Ebene; außerhalb nur die Datei selbst (bei Markdown samt .md-Quelle daneben).
 */
function copyVersionFiles(src: string, dest: string, own: string | null, markdown: boolean): void {
  const dir = dirname(src)
  mkdirSync(dest, { recursive: true })
  if (own && (dir === own || dir.startsWith(own + sep)) && isRealDir(dir)) {
    if (dir !== own) {
      cpSync(dir, dest, { recursive: true, filter: noSymlinks })
      return
    }
    for (const n of readdirSync(dir)) {
      const st = lstatSync(join(dir, n))
      if (st.isFile()) copyFileSync(join(dir, n), join(dest, n))
    }
    return
  }
  copyFileSync(src, join(dest, basename(src)))
  // Nur die eine .md-Quelle (wie sourceFile), nicht README/CLAUDE.md eines fremden Ordners
  if (markdown && !/\.(md|markdown)$/i.test(src)) {
    const n = readdirSync(dir).find((x) => /\.(md|markdown)$/i.test(x))
    if (n && lstatSync(join(dir, n)).isFile()) copyFileSync(join(dir, n), join(dest, n))
  }
}

/**
 * Kopie mit allen Versionen (Nummern, Notizen, Zeitpunkte bleiben) und allen Dateien je Version, gleiches Projekt,
 * gleiche Quelle und Thread-Bindung. Kommentare, Pin und Ordner werden nicht übernommen.
 */
export function duplicateArtifact(id: string): HubArtifact {
  const a = requireArtifact(id)
  const hub = getHubArtifact(a.id)
  const versions = listVersions(a.id)
  const copyId = newId('art')
  const own = ownArtifactDir(a)
  const copyDir = ownArtifactDir({ id: copyId, projectId: a.projectId })
  if (!copyDir) throw new Error(t('Invalid ID: the artifact cannot be duplicated'))
  const root = artifactsRoot()
  const title = t('{title} (copy)', { title: a.title }).slice(0, MAX_TITLE)
  try {
    const rows = versions.map((v) => {
      if (v.kind === 'link') return { ...v }
      const src = resolve(root, v.path)
      const rel = join(a.projectId, copyId, `v${v.version}`)
      const present = existsSync(src) && lstatSync(src).isFile()
      if (!present && v.version === a.version) throw new Error(t('The files of the current version are missing'))
      // Ältere Version ohne Dateien: Eintrag bleibt (wie im Original), Dateien fehlen auch in der Kopie
      if (present) copyVersionFiles(src, join(root, rel), own, v.kind === 'markdown')
      return { ...v, path: join(rel, basename(src)) }
    })
    const current = rows.find((v) => v.version === a.version)
    db().transaction(() => {
      getRepo().addArtifact({ id: copyId, projectId: a.projectId, threadId: a.threadId, title, kind: current?.kind ?? a.kind, path: current?.path ?? a.path, version: a.version })
      writeMeta(copyId, hub.source, hub.originUrl)
      const ins = db().prepare('INSERT INTO hub_artifact_versions (id, artifact_id, version, kind, path, note, author, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      for (const v of rows) ins.run(newId('arv'), copyId, v.version, v.kind, v.path, v.note, v.author, v.createdAt)
      getRepo().addEvent('artifact.duplicated', { artifactId: copyId, from: a.id, title }, a.projectId, a.threadId)
    })()
  } catch (err) {
    if (existsSync(copyDir)) rmSync(copyDir, { recursive: true, force: true })
    throw err
  }
  emitUi({ type: 'project.updated', projectId: a.projectId })
  return getHubArtifact(copyId)
}
