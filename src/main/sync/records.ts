// Was von einem Projekt mitgeht und wie es am anderen Gerät ankommt. Reine Datenbank-Logik, ohne Netz.
// Nie dabei: lokale Pfade, Harness-Sitzungen, Sperren, Anhänge und Ergebnis-Dateien (Pfade), Schlüssel.
import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Repo } from '../db/repo'

export interface ProjectRecord { id: string; name: string; color: string; instructions: string; created_at: string; updated_at: string }
export interface ThreadRecord {
  id: string; project_id: string; title: string; status: string; harness: string | null; model: string | null; effort: string | null
  task_kind: string | null; step_text: string | null; created_at: string; updated_at: string
}
export interface MessageRecord { id: string; project_id: string; thread_id: string | null; role: string; kind: string; content: string; meta: string; created_at: string }

/** at: wann das ändernde Gerät diese Fassung hochgeladen hat (Reihenfolge der Fassungen; nicht Teil der Prüfsumme) */
export type SyncRecord = ({ t: 'project'; v: ProjectRecord } | { t: 'thread'; v: ThreadRecord } | { t: 'message'; v: MessageRecord }) & { at?: string }

/** Der Status gehört zum Gerät, auf dem der Thread läuft (Phase 1): er geht nicht mit, ein neuer Thread kommt angehalten an */
const ARRIVED_STATUS = 'stopped'

/** Nachrichtenarten, die mitgehen; alles andere trägt Pfade oder Gerätebezug */
const SHARED_KINDS = new Set(['text', 'status', 'error', 'tool_use'])
/** Aus meta nur diese Felder (der Rest kann Befehle mit Pfaden enthalten) */
const META_KEYS = ['harness', 'model', 'name', 'author', 'author_email']

export function cleanMeta(meta: string): string {
  let o: Record<string, unknown> = {}
  try {
    o = JSON.parse(meta || '{}') as Record<string, unknown>
  } catch {
    return '{}'
  }
  const out: Record<string, unknown> = {}
  for (const k of META_KEYS) if (typeof o[k] === 'string') out[k] = o[k]
  return JSON.stringify(out)
}

/** Kennung des Datensatzes unabhängig von seiner Fassung */
export const recordId = (r: SyncRecord): string => `${r.t}:${r.v.id}`

/**
 * Prüfsumme einer Fassung: ändert sich mit jedem Inhaltsfeld (auch Umbenennen ohne neuen Zeitstempel, fertig gestreamter Text).
 * updated_at zählt nicht: jede neue Nachricht schiebt es bei Thread und Projekt weiter – das ist keine Änderung, die eine
 * Umbenennung auf einem anderen Gerät überholen darf.
 */
export function recordHash(r: SyncRecord): string {
  const v = r.t === 'message' ? r.v : { ...r.v, updated_at: undefined }
  return createHash('sha256').update(JSON.stringify({ t: r.t, v })).digest('base64url').slice(0, 22)
}

/** Prüfsumme der hiesigen Fassung desselben Datensatzes (null: gibt es hier nicht oder wird gerade gestreamt) */
export function localHash(repo: Repo, r: SyncRecord): string | null {
  const db = repo.db
  if (r.t === 'project') {
    const p = db.prepare('SELECT id, name, color, instructions, created_at, updated_at FROM projects WHERE id = ?').get(r.v.id) as ProjectRecord | undefined
    return p ? recordHash({ t: 'project', v: p }) : null
  }
  if (r.t === 'thread') {
    const t = db.prepare('SELECT id, project_id, title, status, harness, model, effort, task_kind, step_text, created_at, updated_at FROM threads WHERE id = ?').get(r.v.id) as ThreadRecord | undefined
    return t ? recordHash({ t: 'thread', v: { ...t, status: '' } }) : null
  }
  const m = db.prepare('SELECT id, project_id, thread_id, role, kind, content, meta, created_at FROM messages WHERE id = ?').get(r.v.id) as MessageRecord | undefined
  return m && !streaming(m.meta) ? recordHash({ t: 'message', v: { ...m, meta: cleanMeta(m.meta) } }) : null
}

/** Stabile Eintrags-Kennung: gleiche Fassung eines Datensatzes → gleiche Kennung (Server nimmt sie nur einmal) */
export function recordKey(r: SyncRecord): string {
  return `${recordId(r)}:${recordHash(r)}`
}

const streaming = (meta: string): boolean => {
  try {
    return (JSON.parse(meta || '{}') as { streaming?: unknown }).streaming === true
  } catch {
    return false
  }
}

/** Alle Datensätze eines Projekts in ihrer jetzigen Fassung, älteste zuerst. Was davon neu ist, entscheidet der Aufrufer über die Prüfsumme. Noch laufende Antworten warten, bis sie fertig sind. */
export function collectProject(repo: Repo, projectId: string): SyncRecord[] {
  const db = repo.db
  const out: SyncRecord[] = []
  const p = db.prepare('SELECT id, name, color, instructions, created_at, updated_at FROM projects WHERE id = ?').get(projectId) as ProjectRecord | undefined
  if (p) out.push({ t: 'project', v: p })
  const threads = db
    .prepare('SELECT id, project_id, title, status, harness, model, effort, task_kind, step_text, created_at, updated_at FROM threads WHERE project_id = ? ORDER BY created_at')
    .all(projectId) as ThreadRecord[]
  for (const t of threads) out.push({ t: 'thread', v: { ...t, status: '' } })
  const msgs = db
    .prepare(`SELECT id, project_id, thread_id, role, kind, content, meta, created_at FROM messages WHERE project_id = ? AND kind IN (${[...SHARED_KINDS].map(() => '?').join(',')}) ORDER BY created_at`)
    .all(projectId, ...SHARED_KINDS) as MessageRecord[]
  for (const m of msgs) if (!streaming(m.meta)) out.push({ t: 'message', v: { ...m, meta: cleanMeta(m.meta) } })
  return out
}

/**
 * In geteilten Bereichen trägt jede Nachricht ihren Autor (Konto und E-Mail) in meta, damit sie bei anderen Personen
 * nicht als deren eigene erscheint. Gestempelt wird lokal, bevor gesendet wird; was schon einen Autor hat, bleibt.
 * Im privaten Bereich passiert nichts (Prüfsummen aus Phase 1 bleiben gleich).
 */
export function stampAuthors(repo: Repo, projectId: string, author: { account: string; email: string }, include: (messageId: string) => boolean = () => true): number {
  const rows = repo.db
    .prepare(`SELECT id, meta FROM messages WHERE project_id = ? AND kind IN (${[...SHARED_KINDS].map(() => '?').join(',')})`)
    .all(projectId, ...SHARED_KINDS) as { id: string; meta: string }[]
  const upd = repo.db.prepare('UPDATE messages SET meta = ? WHERE id = ?')
  let n = 0
  for (const r of rows) {
    let o: Record<string, unknown>
    try {
      o = JSON.parse(r.meta || '{}') as Record<string, unknown>
    } catch {
      o = {}
    }
    if (o.streaming === true || typeof o.author === 'string' || !include(r.id)) continue
    upd.run(JSON.stringify({ ...o, author: author.account, author_email: author.email }), r.id)
    n++
  }
  return n
}

/** Ordner für Projekte, die von einem anderen Gerät kommen (der echte Ordner bleibt dort) */
export function syncedProjectDir(dataDir: string, projectId: string): string {
  return join(dataDir, 'geteilt', projectId)
}

/**
 * Datensatz übernehmen (welche Fassung gewinnt, entscheidet der Aufrufer über den Zeitpunkt des Hochladens). Nachrichten
 * übernehmen fertigen Text und Metadaten. Der Status eines Threads bleibt je Gerät: neue Threads kommen angehalten an. Gibt zurück, was sich
 * geändert hat, damit die Oberfläche neu lädt.
 */
export function applyRecord(repo: Repo, dataDir: string, r: SyncRecord): { projectId: string; threadId?: string; changed: boolean; orphan?: true } {
  const db = repo.db
  if (r.t === 'project') {
    const v = r.v
    const cur = db.prepare('SELECT updated_at FROM projects WHERE id = ?').get(v.id) as { updated_at: string } | undefined
    if (!cur) {
      const dir = syncedProjectDir(dataDir, v.id)
      mkdirSync(dir, { recursive: true })
      db.prepare("INSERT INTO projects (id, name, path, color, instructions, location, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'local', ?, ?)").run(
        v.id, v.name, dir, v.color, v.instructions, v.created_at, v.updated_at
      )
      return { projectId: v.id, changed: true }
    }
    // updated_at ordnet nur Listen und steckt nicht in der Prüfsumme: der spätere Wert bleibt
    const up = v.updated_at > cur.updated_at ? v.updated_at : cur.updated_at
    const res = db
      .prepare('UPDATE projects SET name = ?, color = ?, instructions = ?, updated_at = ? WHERE id = ? AND NOT (name IS ? AND color IS ? AND instructions IS ? AND updated_at IS ?)')
      .run(v.name, v.color, v.instructions, up, v.id, v.name, v.color, v.instructions, up)
    return { projectId: v.id, changed: res.changes > 0 }
  }
  if (r.t === 'thread') {
    const v = r.v
    if (!db.prepare('SELECT 1 FROM projects WHERE id = ?').get(v.project_id)) return { projectId: v.project_id, changed: false, orphan: true }
    const cur = db.prepare('SELECT updated_at FROM threads WHERE id = ?').get(v.id) as { updated_at: string } | undefined
    if (!cur) {
      db.prepare(
        'INSERT INTO threads (id, project_id, title, status, harness, model, effort, task_kind, step_text, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(v.id, v.project_id, v.title, ARRIVED_STATUS, v.harness, v.model, v.effort, v.task_kind, v.step_text, v.created_at, v.updated_at)
      return { projectId: v.project_id, threadId: v.id, changed: true }
    }
    const vals = [v.title, v.harness, v.model, v.effort, v.task_kind, v.step_text, v.updated_at > cur.updated_at ? v.updated_at : cur.updated_at]
    const res = db
      .prepare(
        'UPDATE threads SET title = ?, harness = ?, model = ?, effort = ?, task_kind = ?, step_text = ?, updated_at = ? WHERE id = ? AND project_id = ? AND NOT (title IS ? AND harness IS ? AND model IS ? AND effort IS ? AND task_kind IS ? AND step_text IS ? AND updated_at IS ?)'
      )
      .run(...vals, v.id, v.project_id, ...vals)
    return { projectId: v.project_id, threadId: v.id, changed: res.changes > 0 }
  }
  const v = r.v
  if (!SHARED_KINDS.has(v.kind)) return { projectId: v.project_id, changed: false }
  if (!db.prepare('SELECT 1 FROM projects WHERE id = ?').get(v.project_id)) return { projectId: v.project_id, changed: false, orphan: true }
  if (v.thread_id && !db.prepare('SELECT 1 FROM threads WHERE id = ? AND project_id = ?').get(v.thread_id, v.project_id)) return { projectId: v.project_id, changed: false, orphan: true }
  const meta = cleanMeta(v.meta)
  const cur = db.prepare('SELECT project_id, content, meta FROM messages WHERE id = ?').get(v.id) as { project_id: string; content: string; meta: string } | undefined
  if (cur) {
    if (cur.project_id !== v.project_id || (cur.content === v.content && cleanMeta(cur.meta) === meta)) return { projectId: v.project_id, threadId: v.thread_id ?? undefined, changed: false }
    // Eigene Felder (Reaktionen, Lesestand) bleiben, nur die geteilten Felder kommen dazu
    let own: Record<string, unknown> = {}
    try {
      own = JSON.parse(cur.meta || '{}') as Record<string, unknown>
    } catch {
      own = {}
    }
    // Ein schon bekannter Autor bleibt: ein anderes Mitglied kann eine Nachricht nicht nachträglich jemand anderem zuschreiben
    const keep = typeof own.author === 'string' ? { author: own.author, author_email: own.author_email } : {}
    db.prepare('UPDATE messages SET content = ?, meta = ? WHERE id = ?').run(v.content, JSON.stringify({ ...own, ...(JSON.parse(meta) as object), ...keep, streaming: false }), v.id)
    return { projectId: v.project_id, threadId: v.thread_id ?? undefined, changed: true }
  }
  db.prepare('INSERT INTO messages (id, project_id, thread_id, role, kind, content, meta, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
    v.id, v.project_id, v.thread_id, v.role, v.kind, v.content, meta, v.created_at
  )
  return { projectId: v.project_id, threadId: v.thread_id ?? undefined, changed: true }
}
