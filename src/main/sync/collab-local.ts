// Gleichzeitiges Bearbeiten: lokalen Stand von Docs (hub_docs) und Designs (Artefakt-Ordner mit design.json) lesen und
// eingetroffene Stände als neue Version schreiben. Nur Repo und Datenordner, ohne globalen Kontext (Tests: zwei Geräte).
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DESIGN_BOARD_ID_RE } from '@shared/api/hub'
import { cleanAssetRefs } from '@shared/design-assets'
import { newId, nowIso } from '../db/db'
import type { Repo } from '../db/repo'
import type { CollabContent, DesignContent, DesignItem, DocContent } from './collab-model'
import { assetRefsFor, assetStamp, designVersionDir, recordAssets, stageAssets } from './design-assets'

/** doc:<hub_docs.id> oder design:<artifacts.id> */
export type DocKey = `doc:${string}` | `design:${string}`
export const DOC_KEY_RE = /^(doc|design):[A-Za-z0-9_-]{1,80}$/
const DESIGN_FILE = 'design.json'
const MAX_BOARD_BYTES = 2 * 1024 * 1024
const MAX_BOARDS = 60
const MAX_NOTES = 50_000
const MAX_TITLE = 200

export interface LocalDoc {
  key: DocKey
  projectId: string
  /** Billiger Fingerabdruck (Version, Zeitstempel, Dateigrößen): unverändert → Inhalt muss nicht gelesen werden */
  stamp: string
}

const artifactsRoot = (dataDir: string) => join(dataDir, 'artifacts')

interface ArtifactRow { id: string; project_id: string; title: string; kind: string; path: string; version: number }

function designDir(dataDir: string, a: Pick<ArtifactRow, 'kind' | 'path'>): string | null {
  return designVersionDir(dataDir, a.kind, a.path)
}

const statKey = (p: string): string => {
  try {
    const s = statSync(p)
    return `${s.size}:${Math.round(s.mtimeMs)}`
  } catch {
    return '-'
  }
}

/** Docs und Designs eines Projekts, die gemeinsam bearbeitet werden können */
export function listLocal(repo: Repo, dataDir: string, projectId: string): LocalDoc[] {
  const out: LocalDoc[] = []
  const docs = repo.db.prepare('SELECT id, version, updated_at FROM hub_docs WHERE project_id = ?').all(projectId) as { id: string; version: number; updated_at: string }[]
  for (const d of docs) if (DOC_KEY_RE.test(`doc:${d.id}`)) out.push({ key: `doc:${d.id}`, projectId, stamp: `${d.version}|${d.updated_at}` })
  const arts = repo.db.prepare("SELECT id, project_id, title, kind, path, version FROM artifacts WHERE project_id = ? AND kind = 'html'").all(projectId) as ArtifactRow[]
  for (const a of arts) {
    const dir = designDir(dataDir, a)
    if (!dir || !DOC_KEY_RE.test(`design:${a.id}`)) continue
    let boards = ''
    try {
      boards = readdirSync(join(dir, 'boards')).sort().map((f) => `${f}=${statKey(join(dir, 'boards', f))}`).join(',')
    } catch {
      /* noch keine Boards (Whiteboard) */
    }
    // Dateien (Bilder, Schriften …): hinzugekommen, verändert, gehasht oder noch erwartet → neuer Fingerabdruck
    out.push({ key: `design:${a.id}`, projectId, stamp: `${a.version}|${a.path}|${a.title}|${statKey(join(dir, DESIGN_FILE))}|${boards}|${assetStamp(repo, a.id, dir)}` })
  }
  return out
}

/** Lokaler Inhalt (null: gibt es hier nicht, gehört zu einem anderen Projekt oder ist kein Design) */
export function readLocal(repo: Repo, dataDir: string, key: DocKey, projectId: string): CollabContent | null {
  const id = key.slice(key.indexOf(':') + 1)
  if (key.startsWith('doc:')) {
    const d = repo.db.prepare('SELECT title, content FROM hub_docs WHERE id = ? AND project_id = ?').get(id, projectId) as { title: string; content: string } | undefined
    return d ? ({ kind: 'doc', title: d.title, text: d.content } satisfies DocContent) : null
  }
  const a = repo.db.prepare('SELECT id, project_id, title, kind, path, version FROM artifacts WHERE id = ? AND project_id = ?').get(id, projectId) as ArtifactRow | undefined
  const dir = a ? designDir(dataDir, a) : null
  if (!a || !dir) return null
  let m: Record<string, unknown>
  try {
    m = JSON.parse(readFileSync(join(dir, DESIGN_FILE), 'utf8')) as Record<string, unknown>
  } catch {
    return null
  }
  const items = (v: unknown): DesignItem[] => (Array.isArray(v) ? v.filter((x): x is DesignItem => !!x && typeof x === 'object' && typeof (x as DesignItem).id === 'string') : [])
  const boards = items(m.boards)
  const html: Record<string, string> = {}
  for (const b of boards) {
    if (!DESIGN_BOARD_ID_RE.test(b.id)) continue
    try {
      html[b.id] = readFileSync(join(dir, 'boards', `${b.id}.html`), 'utf8')
    } catch {
      html[b.id] = ''
    }
  }
  const out: DesignContent = {
    kind: 'design',
    title: typeof m.title === 'string' && m.title ? m.title : a.title,
    mode: typeof m.mode === 'string' ? m.mode : null,
    boards,
    notes: items(m.notes),
    html
  }
  const assets = assetRefsFor(repo, a.id, dir)
  if (assets) out.assets = assets
  return out
}

/** Eingetroffenen Stand bereinigen: nur gültige, eindeutige IDs (sie werden zu Dateinamen), Größen begrenzt */
export function cleanDesign(c: DesignContent): DesignContent {
  const seen = new Set<string>()
  const boards: DesignItem[] = []
  for (const b of c.boards) {
    if (!DESIGN_BOARD_ID_RE.test(b.id) || seen.has(b.id) || boards.length >= MAX_BOARDS) continue
    seen.add(b.id)
    boards.push(b)
  }
  const html: Record<string, string> = {}
  for (const b of boards) {
    const h = typeof c.html[b.id] === 'string' ? c.html[b.id] : ''
    html[b.id] = Buffer.byteLength(h, 'utf8') > MAX_BOARD_BYTES ? '' : h
  }
  const noteIds = new Set<string>()
  const notes = c.notes.filter((n) => DESIGN_BOARD_ID_RE.test(n.id) && !noteIds.has(n.id) && noteIds.add(n.id) && noteIds.size <= MAX_NOTES)
  const out: DesignContent = { ...c, title: c.title.slice(0, MAX_TITLE), boards, notes, html }
  // Verweise auf Dateien: Pfade werden zu Dateien im Versionsordner – nur, was die Pfadregeln erlauben
  const assets = cleanAssetRefs(c.assets)
  if (Object.keys(assets).length) out.assets = assets
  else delete out.assets
  return out
}

export interface WriteOpts {
  /** Übersichtsseite (index.html) eines Designs; fehlt sie, entsteht eine schlichte Liste */
  overview?: (manifest: Record<string, unknown>) => string
  author?: string | null
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/**
 * Stand als neue Version schreiben. Nie über Projektgrenzen: ein Doc/Design mit derselben ID in einem anderen Projekt
 * (oder ein Artefakt, das kein Design ist) bleibt unberührt → false.
 */
export function writeLocal(repo: Repo, dataDir: string, key: DocKey, projectId: string, c: CollabContent, opts: WriteOpts = {}): boolean {
  if (!DOC_KEY_RE.test(key) || !/^[A-Za-z0-9_-]{1,80}$/.test(projectId)) return false
  const id = key.slice(key.indexOf(':') + 1)
  const db = repo.db
  if (!db.prepare('SELECT 1 FROM projects WHERE id = ?').get(projectId)) return false
  const author = opts.author ?? 'Abgleich'
  if (key.startsWith('doc:')) {
    if (c.kind !== 'doc') return false
    const title = c.title.trim().slice(0, MAX_TITLE) || 'Neues Doc'
    const cur = db.prepare('SELECT project_id, title, content, version FROM hub_docs WHERE id = ?').get(id) as { project_id: string; title: string; content: string; version: number } | undefined
    if (cur && cur.project_id !== projectId) return false
    if (cur && cur.title === title && cur.content === c.text) return true
    const now = nowIso()
    const next = cur ? cur.version + 1 : 1
    db.transaction(() => {
      if (cur) db.prepare('UPDATE hub_docs SET title = ?, content = ?, version = ?, updated_at = ? WHERE id = ?').run(title, c.text, next, now, id)
      else db.prepare('INSERT INTO hub_docs (id, project_id, title, content, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, projectId, title, c.text, next, now, now)
      db.prepare('INSERT INTO hub_doc_versions (id, doc_id, version, title, content, author, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(newId('dv'), id, next, title, c.text, author, now)
    })()
    return true
  }
  if (c.kind !== 'design') return false
  const d = cleanDesign(c)
  const cur = db.prepare('SELECT id, project_id, title, kind, path, version FROM artifacts WHERE id = ?').get(id) as ArtifactRow | undefined
  if (cur && (cur.project_id !== projectId || !designDir(dataDir, cur))) return false
  const title = d.title.trim() || cur?.title || 'Design'
  const manifest: Record<string, unknown> = { format: 'leitstand-design', version: 1, title, boards: d.boards }
  if (d.mode) manifest.mode = d.mode
  if (d.notes.length) manifest.notes = d.notes
  const next = cur ? cur.version + 1 : 1
  const rel = join(projectId, id, `v${next}`)
  const target = join(artifactsRoot(dataDir), rel)
  // Erst vollständig daneben schreiben, dann umbenennen (wie design.ts): kein halber Versionsordner nach einem Abbruch
  const staged = `${target}.abgleich-${process.pid}-${Date.now()}`
  mkdirSync(join(staged, 'boards'), { recursive: true })
  try {
    for (const b of d.boards) writeFileSync(join(staged, 'boards', `${b.id}.html`), d.html[b.id] ?? '')
    writeFileSync(join(staged, DESIGN_FILE), JSON.stringify(manifest, null, 2))
    const overview = opts.overview
      ? opts.overview(manifest)
      : `<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head><body><h1>${escapeHtml(title)}</h1><ul>${d.boards
          .map((b) => `<li><a href="boards/${b.id}.html">${escapeHtml(typeof b.name === 'string' ? b.name : b.id)}</a></li>`)
          .join('')}</ul></body></html>\n`
    writeFileSync(join(staged, 'index.html'), overview)
    // Bilder, Schriften …: aus dem Zwischenspeicher bzw. der bisherigen Version; Fehlendes wird danach geholt
    stageAssets(repo, dataDir, projectId, id, cur ? designDir(dataDir, cur) : null, staged, d.assets ?? {})
    // Ein vorhandener (verwaister) Ordner dieser Nummer weicht; Verknüpfungen werden nie verfolgt
    if (existsSync(target)) {
      if (lstatSync(target).isSymbolicLink()) throw new Error('Versionsordner ist eine Verknüpfung')
      rmSync(target, { recursive: true, force: true })
    }
    renameSync(staged, target)
  } catch (e) {
    rmSync(staged, { recursive: true, force: true })
    throw e
  }
  recordAssets(repo, dataDir, projectId, id, target, d.assets ?? {})
  const path = join(rel, 'index.html')
  const now = nowIso()
  db.transaction(() => {
    if (cur) {
      // Artefakte ohne Versionsliste: bisherigen Stand zuerst als Version festhalten (wie ensureVersions)
      const n = db.prepare('SELECT COUNT(*) AS n FROM hub_artifact_versions WHERE artifact_id = ?').get(id) as { n: number }
      if (!n.n) db.prepare('INSERT INTO hub_artifact_versions (id, artifact_id, version, kind, path, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(newId('arv'), id, cur.version, cur.kind, cur.path, null, now)
      db.prepare('UPDATE artifacts SET version = ?, path = ?, kind = ?, title = ? WHERE id = ?').run(next, path, 'html', title, id)
    } else {
      db.prepare('INSERT INTO artifacts (id, project_id, thread_id, title, kind, path, version, created_at) VALUES (?, ?, NULL, ?, ?, ?, ?, ?)').run(id, projectId, title, 'html', path, next, now)
    }
    db.prepare('INSERT INTO hub_artifact_versions (id, artifact_id, version, kind, path, note, author, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(newId('arv'), id, next, 'html', path, 'Gemeinsam bearbeitet', author, now)
  })()
  return true
}
