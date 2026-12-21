// Was von einem Projekt mitgeht und wie es am anderen Gerät ankommt. Reine Datenbank-Logik, ohne Netz.
// Nie dabei: Harness-Sitzungen, Sperren, Ergebnis-Dateien, Projektordner, Schlüssel. Ausdrücklich angehängte Dateien gehen
// nicht hier mit, sondern verschlüsselt als Blob (files.ts); die Nachricht trägt nur den Verweis in meta.files. In geteilten Bereichen fallen
// zusätzlich lokale Pfade und Befehlszeilen weg (sharedContent); zu den eigenen Geräten gehen sie mit.
import { sharedContent } from '@shared/attachments'
import { cleanFileRefs } from '@shared/synced-files'
import { INBOX_PROJECT_ID } from '@shared/types'
import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Repo } from '../db/repo'
import type { AuthorSigner } from './author-sig'
import { isCommentType, localComment, type CommentSyncRecord } from './comments'

/** piece: Hüll-Projekt eines einzeln geteilten Stücks (sync/pieces.ts); fehlt bei gewöhnlichen Projekten (Prüfsumme unverändert) */
export interface ProjectRecord { id: string; name: string; color: string; instructions: string; created_at: string; updated_at: string; piece?: PieceRecord }
export interface PieceRecord { kind: string; id: string; origin: string }

const PIECE_KINDS = new Set(['artifact', 'doc', 'thread'])
const PIECE_ID_RE = /^[A-Za-z0-9_-]{1,80}$/

/** Hülle eines einzeln geteilten Stücks, wie sie im Datensatz steht (undefined = gewöhnliches Projekt) */
export function pieceRecordOf(repo: Repo, projectId: string): PieceRecord | undefined {
  const r = repo.db.prepare('SELECT kind, item_id, origin_id FROM share_pieces WHERE project_id = ?').get(projectId) as { kind: string; item_id: string; origin_id: string } | undefined
  return r ? { kind: r.kind, id: r.item_id, origin: r.origin_id } : undefined
}

function projectRecord(repo: Repo, projectId: string): ProjectRecord | undefined {
  const p = repo.db.prepare('SELECT id, name, color, instructions, created_at, updated_at FROM projects WHERE id = ?').get(projectId) as ProjectRecord | undefined
  if (!p) return undefined
  const piece = pieceRecordOf(repo, projectId)
  return piece ? { ...p, piece } : p
}

/** Eingetroffene Hüllen-Angabe nur in fester Form */
function validPiece(v: unknown): PieceRecord | null {
  const o = v as Partial<PieceRecord> | null | undefined
  if (!o || typeof o !== 'object') return null
  if (typeof o.kind !== 'string' || !PIECE_KINDS.has(o.kind)) return null
  if (typeof o.id !== 'string' || !PIECE_ID_RE.test(o.id) || typeof o.origin !== 'string' || !PIECE_ID_RE.test(o.origin)) return null
  // Chats liegen nur ohne Projekt einzeln (sync/pieces.ts)
  if (o.kind === 'thread' && o.origin !== INBOX_PROJECT_ID) return null
  return { kind: o.kind, id: o.id, origin: o.origin }
}
export interface ThreadRecord {
  id: string; project_id: string; title: string; status: string; harness: string | null; model: string | null; effort: string | null
  task_kind: string | null; step_text: string | null; created_at: string; updated_at: string
}
export interface MessageRecord { id: string; project_id: string; thread_id: string | null; role: string; kind: string; content: string; meta: string; created_at: string }

/** at: wann das ändernde Gerät diese Fassung hochgeladen hat (Reihenfolge der Fassungen; nicht Teil der Prüfsumme) */
export type SyncRecord = ({ t: 'project'; v: ProjectRecord } | { t: 'thread'; v: ThreadRecord } | { t: 'message'; v: MessageRecord }) & { at?: string }
/** Alles, was als Datensatz (nicht Yjs) ins Log geht: dazu Kommentare an Docs/Designs (comments.ts, eigene Kennung) */
export type AnyRecord = SyncRecord | CommentSyncRecord

/** Der Status gehört zum Gerät, auf dem der Thread läuft (Phase 1): er geht nicht mit, ein neuer Thread kommt angehalten an */
const ARRIVED_STATUS = 'stopped'

/** Nachrichtenarten, die mitgehen; alles andere trägt Pfade oder Gerätebezug */
const SHARED_KINDS = new Set(['text', 'status', 'error', 'tool_use'])
/** Aus meta nur diese Felder (der Rest kann Befehle mit Pfaden enthalten) */
const META_KEYS = ['harness', 'model', 'name', 'author', 'author_email', 'author_sig']

export function cleanMeta(meta: string): string {
  let o: Record<string, unknown> = {}
  try {
    o = JSON.parse(meta || '{}') as Record<string, unknown>
  } catch {
    return '{}'
  }
  const out: Record<string, unknown> = {}
  for (const k of META_KEYS) if (typeof o[k] === 'string') out[k] = o[k]
  // Verweise auf verschlüsselte Anhänge (geprüft, feste Form); files_local bleibt lokal
  const files = cleanFileRefs(o.files)
  if (files.length) out.files = files
  return JSON.stringify(out)
}

/** Kennung des Datensatzes unabhängig von seiner Fassung */
export const recordId = (r: AnyRecord): string => `${r.t}:${r.v.id}`

/**
 * Prüfsumme einer Fassung: ändert sich mit jedem Inhaltsfeld (auch Umbenennen ohne neuen Zeitstempel, fertig gestreamter Text).
 * updated_at zählt nicht: jede neue Nachricht schiebt es bei Thread und Projekt weiter – das ist keine Änderung, die eine
 * Umbenennung auf einem anderen Gerät überholen darf.
 */
export function recordHash(r: AnyRecord): string {
  const v = r.t === 'message' || isCommentType(r.t) ? r.v : { ...r.v, updated_at: undefined }
  return createHash('sha256').update(JSON.stringify({ t: r.t, v })).digest('base64url').slice(0, 22)
}

/** Prüfsumme der hiesigen Fassung desselben Datensatzes (null: gibt es hier nicht oder wird gerade gestreamt) */
/**
 * Empfangene Nachricht in einem geteilten Bereich ohne gültigen Autor (gespeichert wird nur ein nicht-leerer Text, siehe
 * cleanMeta): nur lokal als „unbekannt“ markieren – kein META_KEY, geht also nicht mit. Gilt für jede Rolle.
 */
export function markUnknownAuthor(repo: Repo, messageId: string): void {
  repo.db
    .prepare("UPDATE messages SET meta = json_set(COALESCE(NULLIF(meta, ''), '{}'), '$.author_unknown', json('true')) WHERE id = ? AND COALESCE(json_extract(meta, '$.author'), '') = ''")
    .run(messageId)
}

/**
 * Empfangene Fassung, die das eigene Konto als Autor trägt: nur mit gültiger eigener Signatur über die geteilte Fassung
 * als eigene behandeln. Sonst (gefälschte Kennung oder fremde Änderung an einer eigenen Nachricht) lokal „unbekannt“.
 * Eine spätere gültige Fassung hebt die Markierung wieder auf.
 */
export function checkOwnAuthor(repo: Repo, messageId: string, account: string, valid: (m: MessageRecord, sig: unknown) => boolean): void {
  const m = repo.db.prepare('SELECT id, project_id, thread_id, role, kind, content, meta, created_at FROM messages WHERE id = ?').get(messageId) as MessageRecord | undefined
  if (!m) return
  let o: Record<string, unknown>
  try {
    o = JSON.parse(m.meta || '{}') as Record<string, unknown>
  } catch {
    return
  }
  if (o.author !== account) return
  const ok = valid(m, o.author_sig)
  if (ok === (o.author_unknown !== true)) return
  const { author_unknown: _u, ...rest } = o
  void _u
  repo.db.prepare('UPDATE messages SET meta = ? WHERE id = ?').run(JSON.stringify(ok ? rest : { ...rest, author_unknown: true }), messageId)
}

/** shared: wie collectProject – Hash der Fassung, die in diesem Bereich gesendet wird */
export function localHash(repo: Repo, r: AnyRecord, shared = false): string | null {
  const db = repo.db
  if (isCommentType(r.t)) {
    const c = localComment(repo, r as CommentSyncRecord)
    return c ? recordHash(c) : null
  }
  if (r.t === 'project') {
    const p = projectRecord(repo, r.v.id)
    return p ? recordHash({ t: 'project', v: p }) : null
  }
  if (r.t === 'thread') {
    const t = db.prepare('SELECT id, project_id, title, status, harness, model, effort, task_kind, step_text, created_at, updated_at FROM threads WHERE id = ?').get(r.v.id) as ThreadRecord | undefined
    return t ? recordHash({ t: 'thread', v: { ...t, status: '' } }) : null
  }
  const m = db.prepare('SELECT id, project_id, thread_id, role, kind, content, meta, created_at FROM messages WHERE id = ?').get(r.v.id) as MessageRecord | undefined
  return m && !streaming(m.meta) ? recordHash({ t: 'message', v: { ...m, content: shared ? sharedContent(m.kind, m.content) : m.content, meta: cleanMeta(m.meta) } }) : null
}

/** Stabile Eintrags-Kennung: gleiche Fassung eines Datensatzes → gleiche Kennung (Server nimmt sie nur einmal) */
export function recordKey(r: AnyRecord): string {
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
/** shared: Fassung für andere Personen (geteilte Bereiche) – ohne lokale Pfade und Befehlszeilen, siehe sharedContent */
export function collectProject(repo: Repo, projectId: string, shared = false): SyncRecord[] {
  const db = repo.db
  const out: SyncRecord[] = []
  const p = projectRecord(repo, projectId)
  if (p) out.push({ t: 'project', v: p })
  const threads = db
    .prepare('SELECT id, project_id, title, status, harness, model, effort, task_kind, step_text, created_at, updated_at FROM threads WHERE project_id = ? ORDER BY created_at')
    .all(projectId) as ThreadRecord[]
  for (const t of threads) out.push({ t: 'thread', v: { ...t, status: '' } })
  const msgs = db
    .prepare(`SELECT id, project_id, thread_id, role, kind, content, meta, created_at FROM messages WHERE project_id = ? AND kind IN (${[...SHARED_KINDS].map(() => '?').join(',')}) ORDER BY created_at`)
    .all(projectId, ...SHARED_KINDS) as MessageRecord[]
  for (const m of msgs) if (!streaming(m.meta)) out.push({ t: 'message', v: { ...m, content: shared ? sharedContent(m.kind, m.content) : m.content, meta: cleanMeta(m.meta) } })
  return out
}

/**
 * In geteilten Bereichen trägt jede Nachricht ihren Autor (Konto und E-Mail) in meta, damit sie bei anderen Personen
 * nicht als deren eigene erscheint. Gestempelt wird lokal, bevor gesendet wird; was schon einen Autor hat, bleibt.
 * Im privaten Bereich passiert nichts (Prüfsummen aus Phase 1 bleiben gleich).
 * Mit signer trägt jede eigene Nachricht zusätzlich author_sig (Ed25519 über Nachricht, Projekt, Konto und Inhalt). Passt
 * die Signatur einer eigenen Nachricht nicht mehr (Inhalt später geändert, ältere Nachricht ohne Signatur), wird neu signiert –
 * aber nur, wenn die Nachricht hier lokal bearbeitet wurde (meta.author_resign, setzt repo.updateMessage; ein Empfang löscht
 * das Merkmal). Von anderen empfangene Fassungen werden nie neu signiert, sonst würde das Gerät des Autors eine fremde
 * Änderung mit seinem Schlüssel bestätigen.
 */
export function stampAuthors(
  repo: Repo,
  projectId: string,
  author: { account: string; email: string },
  include: (messageId: string) => boolean = () => true,
  signer?: AuthorSigner
): number {
  const rows = repo.db
    .prepare(`SELECT id, project_id, kind, content, meta FROM messages WHERE project_id = ? AND kind IN (${[...SHARED_KINDS].map(() => '?').join(',')})`)
    .all(projectId, ...SHARED_KINDS) as { id: string; project_id: string; kind: string; content: string; meta: string }[]
  const upd = repo.db.prepare('UPDATE messages SET meta = ? WHERE id = ?')
  let n = 0
  for (const r of rows) {
    let o: Record<string, unknown>
    try {
      o = JSON.parse(r.meta || '{}') as Record<string, unknown>
    } catch {
      o = {}
    }
    if (o.streaming === true) continue
    if (typeof o.author === 'string') {
      // Nur eigene Nachrichten neu signieren; fremde behalten ihre Signatur (passt sie nicht, zeigt die Oberfläche das)
      if (!signer || o.author !== author.account || o.author_resign !== true) continue
      // Lokal neu bearbeitet und neu signiert: wieder eigene Nachricht
      const { author_resign: _done, author_unknown: _unk, ...rest } = o
      void _done
      void _unk
      const content = sharedContent(r.kind, r.content)
      upd.run(JSON.stringify(signer.valid(r.id, r.project_id, content, o.author_sig) ? rest : { ...rest, author_sig: signer.sign(r.id, r.project_id, content) }), r.id)
      n++
      continue
    }
    if (!include(r.id)) continue
    const sig = signer ? { author_sig: signer.sign(r.id, r.project_id, sharedContent(r.kind, r.content)) } : {}
    const { author_resign: _r, ...first } = o
    void _r
    upd.run(JSON.stringify({ ...first, author: author.account, author_email: author.email, ...sig }), r.id)
    n++
  }
  return n
}

/** Thread wurde auf diesem Gerät gelöscht (Tabelle deleted_threads) */
export function isDeletedThread(repo: Repo, threadId: string): boolean {
  return !!repo.db.prepare('SELECT 1 FROM deleted_threads WHERE id = ?').get(threadId)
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
export function applyRecord(repo: Repo, dataDir: string, r: SyncRecord, opts: { ownSpace?: boolean } = {}): { projectId: string; threadId?: string; changed: boolean; orphan?: true } {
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
      // Hülle eines einzeln geteilten Stücks: nur beim Anlegen übernommen – eine spätere Fassung kann ein gewöhnliches
      // Projekt nicht nachträglich zur Hülle machen (und so vor den anderen Mitgliedern verstecken). Die Herkunft gilt nur
      // aus meinem eigenen Bereich (ownSpace); sie bleibt trotzdem wörtlich stehen, damit die Prüfsumme gleich bleibt.
      const piece = validPiece(v.piece)
      if (piece)
        db.prepare('INSERT OR IGNORE INTO share_pieces (project_id, kind, item_id, origin_id, created_at, trusted) VALUES (?, ?, ?, ?, ?, ?)').run(v.id, piece.kind, piece.id, piece.origin, v.created_at, opts.ownSpace ? 1 : 0)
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
    // Hier gelöscht (threads/delete-thread): nicht aus dem Log eines anderen Geräts zurückholen
    if (isDeletedThread(repo, v.id)) return { projectId: v.project_id, changed: false }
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
  if (v.thread_id && isDeletedThread(repo, v.thread_id)) return { projectId: v.project_id, changed: false }
  if (repo.db.prepare('SELECT 1 FROM deleted_messages WHERE id = ?').get(v.id)) return { projectId: v.project_id, changed: false }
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
    // Die Signatur kommt nur mit, wenn sie vom selben Autor stammt (er hat den Inhalt geändert und neu signiert)
    const incoming = JSON.parse(meta) as Record<string, unknown>
    const keep =
      typeof own.author === 'string'
        ? { author: own.author, author_email: own.author_email, ...(incoming.author === own.author ? {} : { author_sig: own.author_sig }) }
        : {}
    // Empfangene Fassung ersetzt eine lokale Bearbeitung: kein Neu-Signieren dieser Fassung
    delete own.author_resign
    db.prepare('UPDATE messages SET content = ?, meta = ? WHERE id = ?').run(v.content, JSON.stringify({ ...own, ...incoming, ...keep, streaming: false }), v.id)
    return { projectId: v.project_id, threadId: v.thread_id ?? undefined, changed: true }
  }
  db.prepare('INSERT INTO messages (id, project_id, thread_id, role, kind, content, meta, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
    v.id, v.project_id, v.thread_id, v.role, v.kind, v.content, meta, v.created_at
  )
  return { projectId: v.project_id, threadId: v.thread_id ?? undefined, changed: true }
}
