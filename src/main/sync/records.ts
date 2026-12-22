// What goes along from a project and how it arrives on the other device. Pure database logic, without network.
// Never included: harness sessions, locks, result files, project folders, keys. Explicitly attached files do not go
// along here, but encrypted as a blob (files.ts); the message carries only the reference in meta.files. In shared spaces
// local paths and command lines are additionally dropped (sharedContent); they go along to one's own devices.
import { sharedContent } from '@shared/attachments'
import { cleanFileRefs } from '@shared/synced-files'
import { INBOX_PROJECT_ID } from '@shared/types'
import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Repo } from '../db/repo'
import type { AuthorSigner } from './author-sig'
import { isCommentType, localComment, type CommentSyncRecord } from './comments'

/** piece: wrapper project of an individually shared piece (sync/pieces.ts); missing for ordinary projects (checksum unchanged) */
export interface ProjectRecord { id: string; name: string; color: string; instructions: string; created_at: string; updated_at: string; piece?: PieceRecord }
export interface PieceRecord { kind: string; id: string; origin: string }

const PIECE_KINDS = new Set(['artifact', 'doc', 'thread'])
const PIECE_ID_RE = /^[A-Za-z0-9_-]{1,80}$/

/** Wrapper of an individually shared piece, as it appears in the record (undefined = ordinary project) */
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

/** Arriving wrapper info only in fixed form */
function validPiece(v: unknown): PieceRecord | null {
  const o = v as Partial<PieceRecord> | null | undefined
  if (!o || typeof o !== 'object') return null
  if (typeof o.kind !== 'string' || !PIECE_KINDS.has(o.kind)) return null
  if (typeof o.id !== 'string' || !PIECE_ID_RE.test(o.id) || typeof o.origin !== 'string' || !PIECE_ID_RE.test(o.origin)) return null
  // Chats live individually only without a project (sync/pieces.ts)
  if (o.kind === 'thread' && o.origin !== INBOX_PROJECT_ID) return null
  return { kind: o.kind, id: o.id, origin: o.origin }
}
export interface ThreadRecord {
  id: string; project_id: string; title: string; status: string; harness: string | null; model: string | null; effort: string | null
  task_kind: string | null; step_text: string | null; created_at: string; updated_at: string
}
export interface MessageRecord { id: string; project_id: string; thread_id: string | null; role: string; kind: string; content: string; meta: string; created_at: string }

/** at: when the changing device uploaded this version (order of versions; not part of the checksum) */
export type SyncRecord = ({ t: 'project'; v: ProjectRecord } | { t: 'thread'; v: ThreadRecord } | { t: 'message'; v: MessageRecord }) & { at?: string }
/** Everything that goes into the log as a record (not Yjs): plus comments on docs/designs (comments.ts, own ID) */
export type AnyRecord = SyncRecord | CommentSyncRecord

/** The status belongs to the device the thread runs on (phase 1): it does not go along, a new thread arrives paused */
const ARRIVED_STATUS = 'stopped'

/** Message kinds that go along; everything else carries paths or device references */
const SHARED_KINDS = new Set(['text', 'status', 'error', 'tool_use'])
/** From meta only these fields (the rest can contain commands with paths) */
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
  // References to encrypted attachments (checked, fixed form); files_local stays local
  const files = cleanFileRefs(o.files)
  if (files.length) out.files = files
  return JSON.stringify(out)
}

/** Identifier of the record independent of its version */
export const recordId = (r: AnyRecord): string => `${r.t}:${r.v.id}`

/**
 * Checksum of a version: changes with every content field (also renaming without a new timestamp, fully streamed text).
 * updated_at does not count: every new message pushes it forward for thread and project – that is not a change that
 * may overtake a rename on another device.
 */
export function recordHash(r: AnyRecord): string {
  const v = r.t === 'message' || isCommentType(r.t) ? r.v : { ...r.v, updated_at: undefined }
  return createHash('sha256').update(JSON.stringify({ t: r.t, v })).digest('base64url').slice(0, 22)
}

/** Checksum of the local version of the same record (null: does not exist here or is currently being streamed) */
/**
 * Received message in a shared space without a valid author (only a non-empty text is stored, see
 * cleanMeta): only mark locally as "unknown" – no META_KEY, so it does not go along. Applies to every role.
 */
export function markUnknownAuthor(repo: Repo, messageId: string): void {
  repo.db
    .prepare("UPDATE messages SET meta = json_set(COALESCE(NULLIF(meta, ''), '{}'), '$.author_unknown', json('true')) WHERE id = ? AND COALESCE(json_extract(meta, '$.author'), '') = ''")
    .run(messageId)
}

/**
 * Received version that carries the own account as author: treat as own only with a valid own signature over the shared
 * version. Otherwise (forged identifier or someone else's change to an own message) locally "unknown".
 * A later valid version lifts the mark again.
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

/** shared: like collectProject – hash of the version that is sent in this space */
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

/** Stable entry ID: same version of a record → same ID (the server accepts it only once) */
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

/** All records of a project in their current version, oldest first. Which of them are new is decided by the caller via the checksum. Still running responses wait until they are done. */
/** shared: version for other people (shared spaces) – without local paths and command lines, see sharedContent */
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
 * In shared spaces every message carries its author (account and email) in meta, so it does not appear as their own
 * to other people. Stamping happens locally before sending; whatever already has an author stays.
 * In the private space nothing happens (checksums from phase 1 stay the same).
 * With signer every own message additionally carries author_sig (Ed25519 over message, project, account and content). If
 * the signature of an own message no longer matches (content changed later, older message without signature), it is re-signed –
 * but only if the message was edited locally here (meta.author_resign, set by repo.updateMessage; receiving clears
 * the flag). Versions received from others are never re-signed, otherwise the author's device would confirm someone else's
 * change with its key.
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
      // Only re-sign own messages; others' keep their signature (if it does not match, the UI shows that)
      if (!signer || o.author !== author.account || o.author_resign !== true) continue
      // Edited and re-signed locally: own message again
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

/** Thread was deleted on this device (table deleted_threads) */
export function isDeletedThread(repo: Repo, threadId: string): boolean {
  return !!repo.db.prepare('SELECT 1 FROM deleted_threads WHERE id = ?').get(threadId)
}

/** Folder for projects that come from another device (the real folder stays there) */
export function syncedProjectDir(dataDir: string, projectId: string): string {
  return join(dataDir, 'geteilt', projectId)
}

/**
 * Take over a record (which version wins is decided by the caller via the upload time). Messages
 * take over finished text and metadata. A thread's status stays per device: new threads arrive paused. Returns what
 * changed, so the UI reloads.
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
      // Wrapper of an individually shared piece: only taken over on creation – a later version cannot turn an ordinary
      // project into a wrapper afterwards (and thus hide it from the other members). The origin only counts
      // from my own space (ownSpace); it still stays verbatim so the checksum stays the same.
      const piece = validPiece(v.piece)
      if (piece)
        db.prepare('INSERT OR IGNORE INTO share_pieces (project_id, kind, item_id, origin_id, created_at, trusted) VALUES (?, ?, ?, ?, ?, ?)').run(v.id, piece.kind, piece.id, piece.origin, v.created_at, opts.ownSpace ? 1 : 0)
      return { projectId: v.id, changed: true }
    }
    // updated_at only orders lists and is not in the checksum: the later value stays
    const up = v.updated_at > cur.updated_at ? v.updated_at : cur.updated_at
    const res = db
      .prepare('UPDATE projects SET name = ?, color = ?, instructions = ?, updated_at = ? WHERE id = ? AND NOT (name IS ? AND color IS ? AND instructions IS ? AND updated_at IS ?)')
      .run(v.name, v.color, v.instructions, up, v.id, v.name, v.color, v.instructions, up)
    return { projectId: v.id, changed: res.changes > 0 }
  }
  if (r.t === 'thread') {
    const v = r.v
    if (!db.prepare('SELECT 1 FROM projects WHERE id = ?').get(v.project_id)) return { projectId: v.project_id, changed: false, orphan: true }
    // Deleted here (threads/delete-thread): do not bring it back from another device's log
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
    // Own fields (reactions, read state) stay, only the shared fields are added
    let own: Record<string, unknown> = {}
    try {
      own = JSON.parse(cur.meta || '{}') as Record<string, unknown>
    } catch {
      own = {}
    }
    // An already known author stays: another member cannot attribute a message to someone else afterwards
    // The signature only comes along if it is from the same author (they changed the content and re-signed)
    const incoming = JSON.parse(meta) as Record<string, unknown>
    const keep =
      typeof own.author === 'string'
        ? { author: own.author, author_email: own.author_email, ...(incoming.author === own.author ? {} : { author_sig: own.author_sig }) }
        : {}
    // A received version replaces a local edit: no re-signing of this version
    delete own.author_resign
    db.prepare('UPDATE messages SET content = ?, meta = ? WHERE id = ?').run(v.content, JSON.stringify({ ...own, ...incoming, ...keep, streaming: false }), v.id)
    return { projectId: v.project_id, threadId: v.thread_id ?? undefined, changed: true }
  }
  db.prepare('INSERT INTO messages (id, project_id, thread_id, role, kind, content, meta, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
    v.id, v.project_id, v.thread_id, v.role, v.kind, v.content, meta, v.created_at
  )
  return { projectId: v.project_id, threadId: v.thread_id ?? undefined, changed: true }
}
