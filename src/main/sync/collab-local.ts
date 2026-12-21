// Gleichzeitiges Bearbeiten: lokalen Stand von Docs (hub_docs) und Designs (Artefakt-Ordner mit design.json) lesen und
// eingetroffene Stände als neue Version schreiben. Nur Repo und Datenordner, ohne globalen Kontext (Tests: zwei Geräte).
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { DESIGN_BOARD_ID_RE } from '@shared/api/hub'
import { cleanAssetPath, cleanAssetRefs } from '@shared/design-assets'
import { newId, nowIso } from '../db/db'
import type { Repo } from '../db/repo'
import { STORE_LIMITS } from '../runtime/store-model'
import { createHash } from 'node:crypto'
import type { StoreRecord } from '@shared/api/runtime'
import type { StoreVerdict } from './store-sig'
import type { CollabContent, DesignContent, DesignItem, DocContent, PageContent, StoreContent } from './collab-model'
import { assetRefsFor, assetStamp, designVersionDir, pdfVersionDir, recordAssets, stageAssets } from './design-assets'
import { t } from '@shared/i18n'

/** doc:<hub_docs.id>, design:<artifacts.id> oder Speicher einer Live-Seite: store:<artifacts.id> / storeadmin:<artifacts.id> */
export type DocKey = `doc:${string}` | `design:${string}` | `store:${string}` | `storeadmin:${string}`
export const DOC_KEY_RE = /^(doc|design|store|storeadmin):[A-Za-z0-9_-]{1,80}$/
const isStoreKey = (k: string): k is `store:${string}` | `storeadmin:${string}` => k.startsWith('store:') || k.startsWith('storeadmin:')

/** Benachrichtigung „Speicher einer Seite geändert“ (setzt runtime/datastore.ts; Tests ohne). */
let storeChanged: (artifactId: string) => void = () => undefined
export function setStoreChangeListener(fn: ((artifactId: string) => void) | null): void {
  storeChanged = fn ?? (() => undefined)
}

/**
 * Bereich je Pfad nach den Regeln der aktuellen Fassung, einmal je Artefakt aufgelöst (setzt runtime/datastore.ts;
 * ohne oder null: keine Prüfung).
 */
let storeScopeOf: ((artifactId: string) => ((path: string) => { scope: 'store' | 'storeadmin'; write: string }) | null) | null = null
export function setStoreScopeCheck(fn: typeof storeScopeOf): void {
  storeScopeOf = fn
}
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

/** Größte Seite (Markdown/HTML), die als Text mitgeht – wie ein Board */
const MAX_PAGE_BYTES = MAX_BOARD_BYTES

/**
 * Einfaches Artefakt, das als Seite mitgeht: Format, Ordner und Quelldatei. null: geht nicht mit (Design, Bild, Link,
 * sonstige Datei, keine Quelle, Verknüpfung, zu groß). HTML-Seiten gehen ohne Nebendateien mit (nur die Seite selbst).
 */
export function pageSource(dataDir: string, a: Pick<ArtifactRow, 'kind' | 'path'>): { format: PageContent['format']; dir: string; file: string } | null {
  const file = join(artifactsRoot(dataDir), a.path)
  const dir = dirname(file)
  const plain = (f: string, max: number): boolean => {
    try {
      const st = lstatSync(f)
      return st.isFile() && st.size <= max
    } catch {
      return false
    }
  }
  if (a.kind === 'html') {
    if (designDir(dataDir, a) || !/\.html?$/i.test(file)) return null
    return plain(file, MAX_PAGE_BYTES) ? { format: 'html', dir, file } : null
  }
  if (a.kind === 'markdown') {
    let md: string | undefined
    try {
      md = readdirSync(dir).filter((f) => /\.(md|markdown)$/i.test(f)).sort()[0]
    } catch {
      return null
    }
    return md && plain(join(dir, md), MAX_PAGE_BYTES) ? { format: 'markdown', dir, file: join(dir, md) } : null
  }
  const pdf = pdfVersionDir(dataDir, a.kind, a.path)
  // Die PDF-Datei darf (beim Empfänger) noch fehlen: sie wird geholt und danach abgelegt
  if (!pdf || !cleanAssetPath(basename(file)) || (existsSync(file) && !plain(file, Number.MAX_SAFE_INTEGER))) return null
  return { format: 'pdf', dir: pdf, file }
}

/** Docs, Designs und einfache Seiten (Markdown, HTML, PDF) eines Projekts, die gemeinsam bearbeitet werden können */
export function listLocal(repo: Repo, dataDir: string, projectId: string): LocalDoc[] {
  const out: LocalDoc[] = []
  const docs = repo.db.prepare('SELECT id, version, updated_at FROM hub_docs WHERE project_id = ?').all(projectId) as { id: string; version: number; updated_at: string }[]
  for (const d of docs) if (DOC_KEY_RE.test(`doc:${d.id}`)) out.push({ key: `doc:${d.id}`, projectId, stamp: `${d.version}|${d.updated_at}` })
  const arts = repo.db.prepare("SELECT id, project_id, title, kind, path, version FROM artifacts WHERE project_id = ? AND kind IN ('html', 'markdown', 'file')").all(projectId) as ArtifactRow[]
  for (const a of arts) {
    if (!DOC_KEY_RE.test(`design:${a.id}`)) continue
    const dir = designDir(dataDir, a)
    if (!dir) {
      const page = pageSource(dataDir, a)
      if (page) out.push({ key: `design:${a.id}`, projectId, stamp: `page|${a.version}|${a.path}|${a.title}|${statKey(page.file)}${page.format === 'pdf' ? `|${assetStamp(repo, a.id, page.dir)}` : ''}` })
      continue
    }
    let boards = ''
    try {
      boards = readdirSync(join(dir, 'boards')).sort().map((f) => `${f}=${statKey(join(dir, 'boards', f))}`).join(',')
    } catch {
      /* noch keine Boards (Whiteboard) */
    }
    // Dateien (Bilder, Schriften …): hinzugekommen, verändert, gehasht oder noch erwartet → neuer Fingerabdruck
    out.push({ key: `design:${a.id}`, projectId, stamp: `${a.version}|${a.path}|${a.title}|${statKey(join(dir, DESIGN_FILE))}|${boards}|${assetStamp(repo, a.id, dir)}` })
  }
  // Speicher der Live-Seiten (je Bereich ein Yjs-Dokument)
  const stores = repo.db
    .prepare(
      `SELECT s.artifact_id AS id, s.scope AS scope, COUNT(*) AS n, MAX(s.updated_at) AS at, SUM(LENGTH(s.value)) AS size
       FROM artifact_store s JOIN artifacts a ON a.id = s.artifact_id WHERE a.project_id = ? GROUP BY s.artifact_id, s.scope`
    )
    .all(projectId) as { id: string; scope: string; n: number; at: string; size: number }[]
  for (const r of stores) {
    const key = `${r.scope}:${r.id}`
    if ((r.scope === 'store' || r.scope === 'storeadmin') && DOC_KEY_RE.test(key)) out.push({ key: key as DocKey, projectId, stamp: `store|${r.n}|${r.at}|${r.size}` })
  }
  return out
}

function readStore(repo: Repo, key: `store:${string}` | `storeadmin:${string}`, projectId: string): StoreContent | null {
  const scope = key.slice(0, key.indexOf(':'))
  const id = key.slice(key.indexOf(':') + 1)
  if (!repo.db.prepare('SELECT 1 FROM artifacts WHERE id = ? AND project_id = ?').get(id, projectId)) return null
  const rows = repo.db.prepare('SELECT path, value FROM artifact_store WHERE artifact_id = ? AND scope = ?').all(id, scope) as { path: string; value: string }[]
  const records: Record<string, string> = {}
  for (const r of rows) records[r.path] = r.value
  return { kind: 'store', title: '', records }
}

const STORE_PATH_RE = /^[A-Za-z0-9_-]{1,64}(\/[A-Za-z0-9_-]{1,64}){1,7}$/

/** Prüfung eingetroffener Einträge in geteilten Bereichen (Engine: Signatur, Rolle, owner; sync/store-sig.ts) */
export type StoreIncomingCheck = (artifactId: string, scope: string, path: string, rule: string | null, next: StoreRecord, prev: StoreRecord | null) => StoreVerdict

const STORE_MAX_RECORDS = STORE_LIMITS.maxRecords
const STORE_MAX_BYTES = STORE_LIMITS.maxArtifactBytes

/**
 * Pfade, deren Fassung im gemeinsamen Dokument dieses Gerät verworfen hat (Prüfung): Beim nächsten eigenen Schreiben
 * gewinnt dort der lokale Stand – sonst ließe sich ein Pfad mit einem ungültigen Eintrag (Zeit in der Zukunft, fremde
 * Rechte) für alle einfrieren. Gemerkt in den Einstellungen (übersteht einen Neustart), je Dokument höchstens 1000.
 */
const REJECTED_KEY = 'sync.storeRejected'
/** Fingerabdruck einer Fassung (gemerkt wird die verworfene Fassung, nicht nur der Pfad: Neueres gilt wieder normal) */
export const storeValueHash = (v: string): string => createHash('sha256').update(v).digest('base64url').slice(0, 22)
export function storeRejected(repo: Repo, key: string): Map<string, string> {
  return new Map(Object.entries(repo.getSetting<Record<string, Record<string, string>>>(REJECTED_KEY, {})[key] ?? {}))
}
function setStoreRejected(repo: Repo, key: string, add: [string, string][], remove: string[]): void {
  const all = repo.getSetting<Record<string, Record<string, string>>>(REJECTED_KEY, {})
  const m = new Map(Object.entries(all[key] ?? {}))
  let changed = false
  for (const p of remove) changed = m.delete(p) || changed
  for (const [p, h] of add) {
    if (m.get(p) === h) continue
    m.delete(p)
    m.set(p, h)
    changed = true
  }
  if (!changed) return
  if (m.size) all[key] = Object.fromEntries([...m].slice(-1000))
  else delete all[key]
  repo.setSetting(REJECTED_KEY, all)
}

/**
 * Eingetroffenen Speicher-Stand übernehmen. Nur hinzufügen und ändern, nie wegen Fehlens löschen (Löschen kommt als
 * Grabstein, deleted: true) – so gibt ein Gerät, das etwas nicht übernommen hat, es beim eigenen Schreiben nicht als
 * gelöscht weiter. Übernommen wird nur Gültiges aus dem richtigen Bereich, in geteilten Bereichen nur, was die Prüfung
 * annimmt, und Neues nur bis zu den Grenzen (älteste zuerst, auf allen Geräten gleich). false: Seite fehlt noch oder
 * ein Schlüssel ist unbekannt – später erneut.
 */
function writeStore(repo: Repo, key: `store:${string}` | `storeadmin:${string}`, projectId: string, c: StoreContent, check?: StoreIncomingCheck): boolean {
  const scope = key.slice(0, key.indexOf(':'))
  const id = key.slice(key.indexOf(':') + 1)
  // Seite noch nicht da (Reihenfolge im Abgleich) oder gehört zu einem anderen Projekt: später erneut
  if (!repo.db.prepare('SELECT 1 FROM artifacts WHERE id = ? AND project_id = ?').get(id, projectId)) return false
  const rulesOf = storeScopeOf?.(id) ?? null
  const db = repo.db
  // Private Daten (users/…) bleiben auf dem Gerät: zählen hier nicht und kommen nie aus dem Abgleich
  const rows = db.prepare("SELECT path, scope, value FROM artifact_store WHERE artifact_id = ? AND scope <> 'private'").all(id) as { path: string; scope: string; value: string }[]
  const local = new Map(rows.map((r) => [r.path, r.value]))
  const localScope = new Map(rows.map((r) => [r.path, r.scope]))
  const parse = (v: string): StoreRecord | null => {
    try {
      const r = JSON.parse(v) as StoreRecord
      return r && typeof r === 'object' && typeof r.owner === 'string' && typeof r.at === 'string' && !!r.data && typeof r.data === 'object' && !Array.isArray(r.data) ? r : null
    } catch {
      return null
    }
  }
  let later = false
  const rejected: [string, string][] = []
  const take: { path: string; value: string; rec: StoreRecord }[] = []
  for (const [p, v] of Object.entries(c.records)) {
    if (typeof v !== 'string' || (local.get(p) === v && localScope.get(p) === scope)) continue
    if (!STORE_PATH_RE.test(p) || p.split('/').length % 2 !== 0 || v.length > 70 * 1024 || p.startsWith('users/')) continue
    const rec = parse(v)
    if (!rec || Number.isNaN(Date.parse(rec.at))) continue
    const r = rulesOf?.(p) ?? null
    // Admin-Sammlungen nur aus storeadmin:, die übrigen nur aus store: – sonst ließe sich die Trennung umgehen
    if (r && r.scope !== scope) continue
    const prevText = local.get(p)
    const prev = prevText ? parse(prevText) : null
    // Gleicher Wert, nur der Bereich wechselt (Regeländerung): ohne erneute Prüfung
    if (check && prevText !== v) {
      const verdict = check(id, scope, p, r?.write ?? null, rec, prev)
      if (verdict === 'later') later = true
      if (verdict === 'reject') rejected.push([p, storeValueHash(v)])
      if (verdict !== 'accept') continue
    }
    take.push({ path: p, value: v, rec })
  }
  // Grenzen: älteste zuerst (ein Gerät, das viel schickt, verdrängt keinen Bestand); Grabsteine zählen nur zur Größe.
  // Änderungen bestehender Einträge zählen mit ihrem Größenzuwachs.
  const dead = (v: string | undefined): boolean => !!v && parse(v)?.deleted === true
  let count = [...local.values()].filter((v) => !dead(v)).length
  let size = [...local.values()].reduce((n, v) => n + v.length, 0)
  const ordered = [...take].sort((a, b) => a.rec.at.localeCompare(b.rec.at) || (a.path < b.path ? -1 : 1))
  const allowed = new Set<string>()
  for (const t of ordered) {
    const prevText = local.get(t.path)
    const dCount = (t.rec.deleted ? 0 : 1) - (prevText !== undefined && !dead(prevText) ? 1 : 0)
    const dSize = t.value.length - (prevText?.length ?? 0)
    if ((dCount > 0 && count + dCount > STORE_MAX_RECORDS) || (dSize > 0 && size + dSize > STORE_MAX_BYTES)) continue
    count += dCount
    size += dSize
    allowed.add(t.path)
  }
  const up = db.prepare(
    'INSERT INTO artifact_store (artifact_id, path, scope, value, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(artifact_id, path) DO UPDATE SET scope = excluded.scope, value = excluded.value, updated_at = excluded.updated_at'
  )
  db.transaction(() => {
    for (const t of take) if (allowed.has(t.path)) up.run(id, t.path, scope, t.value, t.rec.at)
  })()
  setStoreRejected(repo, key, rejected, [...allowed])
  storeChanged(id)
  return !later
}

/** Lokaler Inhalt (null: gibt es hier nicht, gehört zu einem anderen Projekt oder ist kein Design) */
export function readLocal(repo: Repo, dataDir: string, key: DocKey, projectId: string): CollabContent | null {
  if (isStoreKey(key)) return readStore(repo, key, projectId)
  const id = key.slice(key.indexOf(':') + 1)
  if (key.startsWith('doc:')) {
    const d = repo.db.prepare('SELECT title, content FROM hub_docs WHERE id = ? AND project_id = ?').get(id, projectId) as { title: string; content: string } | undefined
    return d ? ({ kind: 'doc', title: d.title, text: d.content } satisfies DocContent) : null
  }
  const a = repo.db.prepare('SELECT id, project_id, title, kind, path, version FROM artifacts WHERE id = ? AND project_id = ?').get(id, projectId) as ArtifactRow | undefined
  const dir = a ? designDir(dataDir, a) : null
  if (a && !dir) return readPage(repo, dataDir, a)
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

/** Einfache Seite lesen. PDF: erst, wenn die Datei gehasht ist und einen Verweis hat (sonst null – nächstes Mal) */
function readPage(repo: Repo, dataDir: string, a: ArtifactRow): PageContent | null {
  const src = pageSource(dataDir, a)
  if (!src) return null
  if (src.format === 'pdf') {
    const name = basename(src.file)
    const ref = assetRefsFor(repo, a.id, src.dir)?.[name]
    return ref ? { kind: 'page', title: a.title, format: 'pdf', text: '', assets: { [name]: ref } } : null
  }
  try {
    return { kind: 'page', title: a.title, format: src.format, text: readFileSync(src.file, 'utf8') }
  } catch {
    return null
  }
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
  /** geteilte Bereiche: eingetroffene Speicher-Einträge prüfen */
  storeCheck?: StoreIncomingCheck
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
  if (isStoreKey(key)) return c.kind === 'store' && writeStore(repo, key, projectId, c, opts.storeCheck)
  if (c.kind === 'store') return false
  const author = opts.author ?? 'Abgleich'
  if (key.startsWith('doc:')) {
    if (c.kind !== 'doc') return false
    const title = c.title.trim().slice(0, MAX_TITLE) || t('New doc')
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
  if (c.kind === 'page') return writePage(repo, dataDir, id, projectId, c, author)
  if (c.kind !== 'design') return false
  const d = cleanDesign(c)
  const cur = db.prepare('SELECT id, project_id, title, kind, path, version FROM artifacts WHERE id = ?').get(id) as ArtifactRow | undefined
  // Eine einfache HTML-Seite darf anderswo zum Design umgewandelt worden sein; alles andere bleibt unberührt
  if (cur && (cur.project_id !== projectId || (!designDir(dataDir, cur) && !(cur.kind === 'html' && pageSource(dataDir, cur)?.format === 'html')))) return false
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
      if (lstatSync(target).isSymbolicLink()) throw new Error(t('Version folder is a symbolic link'))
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

/** Schlichte Vorschau einer Markdown-Seite (wie beim Import): der Text, nicht gerendert */
function markdownPreview(title: string, md: string): string {
  return `<!DOCTYPE html>
<html lang="de"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>body{font:15px/1.6 -apple-system,system-ui,sans-serif;max-width:760px;margin:40px auto;padding:0 20px;color:#1f1f1f}
pre{white-space:pre-wrap;word-wrap:break-word;font:inherit}</style></head>
<body><pre>${escapeHtml(md)}</pre></body></html>
`
}

/** Höchstens so viel an Nebendateien je Version mitnehmen; darüber bleibt die neue Version ohne (lieber kaputte Bilder als
 *  eine volle Platte, die Dateien liegen ja weiter in der alten Version) */
const MAX_SIDE_BYTES = 50 * 1024 * 1024

function dirBytes(dir: string, limit: number): number {
  let total = 0
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isSymbolicLink()) continue
    const p = join(dir, e.name)
    total += e.isDirectory() ? dirBytes(p, limit - total) : e.isFile() ? statSync(p).size : 0
    if (total > limit) return total
  }
  return total
}

/** Dateien neben der Hauptdatei einer HTML-Seite in die neue Version kopieren (ohne Verknüpfungen, ohne die Hauptdatei) */
function carrySideFiles(fromDir: string, toDir: string, mainFile: string): void {
  if (dirBytes(fromDir, MAX_SIDE_BYTES) > MAX_SIDE_BYTES) {
    console.warn('[sync] Supporting files of the page too large – new version without them')
    return
  }
  cpSync(fromDir, toDir, {
    recursive: true,
    filter: (from: string) => {
      const st = lstatSync(from)
      if (st.isSymbolicLink()) return false
      return !(from === join(fromDir, mainFile))
    }
  })
}

/**
 * Eingetroffene Seite als neue Version schreiben. Nie über Projekt- oder Artgrenzen: ein Artefakt mit derselben ID, das
 * hier etwas anderes ist (Design, Bild, anderes Format), bleibt unberührt → false.
 */
function writePage(repo: Repo, dataDir: string, id: string, projectId: string, c: PageContent, author: string): boolean {
  const db = repo.db
  const cur = db.prepare('SELECT id, project_id, title, kind, path, version FROM artifacts WHERE id = ?').get(id) as ArtifactRow | undefined
  if (cur && cur.project_id !== projectId) return false
  const src = cur ? pageSource(dataDir, cur) : null
  if (cur && (!src || src.format !== c.format)) return false
  const title = c.title.trim().slice(0, MAX_TITLE) || cur?.title || 'Seite'
  let pdfName: string | null = null
  if (c.format === 'pdf') {
    const names = Object.keys(c.assets ?? {})
    if (names.length !== 1 || cleanAssetPath(names[0]) !== names[0] || !/\.pdf$/i.test(names[0]) || names[0].includes('/')) return false
    pdfName = names[0]
    const ref = c.assets![pdfName]
    const had = cur && src ? assetRefsFor(repo, id, src.dir)?.[basename(src.file)] : undefined
    if (cur && src && basename(src.file) === pdfName && had?.h === ref.h && cur.title === title) return true
  } else {
    if (Buffer.byteLength(c.text, 'utf8') > MAX_PAGE_BYTES) return false
    if (cur && src && cur.title === title) {
      try {
        if (readFileSync(src.file, 'utf8') === c.text) return true
      } catch {
        /* neu schreiben */
      }
    }
  }
  const next = cur ? cur.version + 1 : 1
  const rel = join(projectId, id, `v${next}`)
  const target = join(artifactsRoot(dataDir), rel)
  const staged = `${target}.abgleich-${process.pid}-${Date.now()}`
  mkdirSync(staged, { recursive: true })
  let main: string
  try {
    if (c.format === 'html') {
      // Nebendateien (Bilder, CSS) der bisherigen Version hier behalten – sonst wäre die Seite auf dem Gerät, das sie
      // mitgebracht hat, nach einer Änderung von anderswo kaputt (beim Empfänger gibt es sie ohnehin nicht)
      // nur aus einem echten Versionsordner (v<n>) – Seiten ohne (z. B. per MCP veröffentlicht) liegen im Artefakt-Ordner
      // selbst, der auch die Versionen enthält; daneben gibt es dort ohnehin keine Nebendateien zu retten
      if (src && src.format === 'html' && /^v\d{1,6}$/.test(basename(src.dir))) carrySideFiles(src.dir, staged, basename(src.file))
      writeFileSync(join(staged, 'index.html'), c.text)
      main = 'index.html'
    } else if (c.format === 'markdown') {
      writeFileSync(join(staged, 'index.md'), c.text)
      writeFileSync(join(staged, 'index.html'), markdownPreview(title, c.text))
      main = 'index.html'
    } else {
      // PDF: aus dem Zwischenspeicher oder der bisherigen Version; fehlt sie noch, wird sie geholt und danach abgelegt
      stageAssets(repo, dataDir, projectId, id, src && src.format === 'pdf' ? src.dir : null, staged, c.assets ?? {})
      main = pdfName!
    }
    if (existsSync(target)) {
      if (lstatSync(target).isSymbolicLink()) throw new Error(t('Version folder is a symbolic link'))
      rmSync(target, { recursive: true, force: true })
    }
    renameSync(staged, target)
  } catch (e) {
    rmSync(staged, { recursive: true, force: true })
    throw e
  }
  if (c.format === 'pdf') recordAssets(repo, dataDir, projectId, id, target, c.assets ?? {})
  const kind = c.format === 'pdf' ? 'file' : c.format
  const path = join(rel, main)
  const now = nowIso()
  db.transaction(() => {
    if (cur) {
      const n = db.prepare('SELECT COUNT(*) AS n FROM hub_artifact_versions WHERE artifact_id = ?').get(id) as { n: number }
      if (!n.n) db.prepare('INSERT INTO hub_artifact_versions (id, artifact_id, version, kind, path, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(newId('arv'), id, cur.version, cur.kind, cur.path, null, now)
      db.prepare('UPDATE artifacts SET version = ?, path = ?, kind = ?, title = ? WHERE id = ?').run(next, path, kind, title, id)
    } else {
      db.prepare('INSERT INTO artifacts (id, project_id, thread_id, title, kind, path, version, created_at) VALUES (?, ?, NULL, ?, ?, ?, ?, ?)').run(id, projectId, title, kind, path, next, now)
    }
    db.prepare('INSERT INTO hub_artifact_versions (id, artifact_id, version, kind, path, note, author, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(newId('arv'), id, next, kind, path, 'Gemeinsam bearbeitet', author, now)
  })()
  return true
}
